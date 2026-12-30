//! Chunked streaming autoregressive synthesis loop for pure-Rust Qwen3-TTS (Candle + Metal).

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use candle_core::{DType, IndexOp, Tensor};
use qwen_tts::nn::generation_options::GenerationOptions;
use qwen_tts::nn::kv_cache::KVCache;
use qwen_tts::nn::sampling::sample_token;

use super::qwen_tts_weights::LoadedQwenTts;
use super::types::{TTS_SYNTH_UPDATED_MS, now_epoch_ms};

pub(super) const STREAM_LEFT_CONTEXT_FRAMES: usize = 24;
pub(super) const FIRST_CHUNK_FRAMES: usize = 6;
pub(super) const CONT_CHUNK_FRAMES: usize = 9;
/// 12Hz codec = 83.33ms/frame real-time; <= 72ms/frame gives safe headroom for vocoder decode.
pub(super) const REALTIME_STREAM_MS_PER_FRAME_MAX: f64 = 72.0;
pub(super) const SLOW_GPU_SEGMENT_MAX_CHARS: usize = 28;
pub(super) const FAST_GPU_SEGMENT_MAX_CHARS: usize = 130;

pub(super) struct SynthSegmentOutcome {
    pub(super) emitted: bool,
    pub(super) ms_per_frame: Option<f64>,
}

pub(super) fn should_stream_chunks(
    prior_ema_ms_per_frame: Option<f64>,
    observed_ms_per_frame: f64,
) -> bool {
    if let Some(ema) = prior_ema_ms_per_frame {
        return ema <= REALTIME_STREAM_MS_PER_FRAME_MAX;
    }
    observed_ms_per_frame <= REALTIME_STREAM_MS_PER_FRAME_MAX
}

pub(super) fn choose_segment_char_limit(ema_ms_per_frame: Option<f64>) -> usize {
    if ema_ms_per_frame.is_some_and(|v| v <= REALTIME_STREAM_MS_PER_FRAME_MAX) {
        FAST_GPU_SEGMENT_MAX_CHARS
    } else {
        SLOW_GPU_SEGMENT_MAX_CHARS
    }
}

fn decode_and_emit_chunk(
    loaded: &LoadedQwenTts,
    all_codes: &[Tensor],
    emitted_frames: usize,
    emit: &mut impl FnMut(&[u8], u32) -> Result<(), String>,
) -> Result<usize, String> {
    let total_frames = all_codes.len();
    if total_frames <= emitted_frames {
        return Ok(emitted_frames);
    }
    let ctx_frames = emitted_frames.min(STREAM_LEFT_CONTEXT_FRAMES);
    let start = emitted_frames - ctx_frames;
    let slice_refs: Vec<&Tensor> = all_codes[start..total_frames].iter().collect();
    let window = Tensor::stack(&slice_refs, 1)
        .map_err(|e| format!("stack codes window failed: {e}"))?;
    let wav = loaded
        .audio_tokenizer
        .decode(&window)
        .map_err(|e| format!("tokenizer decode failed: {e}"))?;
    let wav_f32 = wav
        .to_dtype(DType::F32)
        .and_then(|t| t.flatten_all())
        .and_then(|t| t.to_vec1::<f32>())
        .map_err(|e| format!("waveform extract failed: {e}"))?;
    let skip_samples = ctx_frames * loaded.audio_tokenizer.decode_upsample_rate();
    if skip_samples >= wav_f32.len() {
        return Ok(total_frames);
    }
    let mut pcm = Vec::with_capacity((wav_f32.len() - skip_samples) * 2);
    for &s in &wav_f32[skip_samples..] {
        let clamped = (s * 32767.0).clamp(-32768.0, 32767.0) as i16;
        pcm.extend_from_slice(&clamped.to_le_bytes());
    }
    if !pcm.is_empty() {
        emit(&pcm, loaded.sample_rate)?;
    }
    Ok(total_frames)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn synthesize_segment_streaming<F>(
    loaded: &LoadedQwenTts,
    text: &str,
    speaker: &str,
    language: &str,
    instruct: Option<&str>,
    max_new_tokens: usize,
    cancel_flag: &AtomicBool,
    first_chunk_frames: usize,
    prior_ema_ms_per_frame: Option<f64>,
    mut emit: F,
) -> Result<SynthSegmentOutcome, String>
where
    F: FnMut(&[u8], u32) -> Result<(), String>,
{
    let token_ids = loaded.text_processor.tokenize_for_tts(text);
    if token_ids.is_empty() {
        return Ok(SynthSegmentOutcome {
            emitted: false,
            ms_per_frame: None,
        });
    }
    let text_ids = Tensor::from_vec(token_ids.clone(), (1, token_ids.len()), &loaded.device)
        .map_err(|e| format!("text_ids tensor failed: {e}"))?;
    let instruct_ids = match instruct.filter(|s| !s.trim().is_empty()) {
        Some(inst) => {
            let ids = loaded.text_processor.tokenize_instruct(inst);
            if ids.is_empty() {
                None
            } else {
                Some(
                    Tensor::new(ids.as_slice(), &loaded.device)
                        .and_then(|t| t.unsqueeze(0))
                        .map_err(|e| format!("instruct_ids tensor failed: {e}"))?,
                )
            }
        }
        None => None,
    };

    let options = GenerationOptions {
        language: language.to_string(),
        speaker: Some(speaker.to_lowercase()),
        instruct: instruct.map(str::to_string),
        instruct_ids,
        non_streaming_mode: true,
        speaker_embed: None,
        ref_codes: None,
        ref_text_ids: None,
        x_vector_only_mode: false,
    };

    let mut sampling = loaded
        .generate_config
        .merge(None, None, None, None, None, None, None, None, None);
    let talker = loaded.model.get_talker();
    let (eos_id, _bos_id, _pad_id) = talker.get_special_tokens();
    let vocab_size = loaded.model.get_config().talker_config.vocab_size;
    sampling.eos_token_id = Some(eos_id);
    sampling.suppress_tokens = (vocab_size.saturating_sub(1024)..vocab_size)
        .filter(|&i| i != eos_id)
        .collect();
    let sub_sampling = sampling.for_subtalker();

    let (prompt_embeds, trailing_text_hidden, tts_pad_embed) = loaded
        .model
        .build_prompt(&text_ids, &options)
        .map_err(|e| format!("build_prompt failed: {e}"))?;
    let dtype = prompt_embeds.dtype();
    let init_len = prompt_embeds.dim(1).map_err(|e| format!("dim failed: {e}"))?;
    let mut cache = KVCache::with_num_layers(talker.num_layers());

    let pos_ids = loaded
        .model
        .create_position_ids(init_len, 1)
        .map_err(|e| format!("pos_ids failed: {e}"))?;
    let attn_mask = loaded
        .model
        .create_causal_mask(init_len, dtype)
        .map_err(|e| format!("causal_mask failed: {e}"))?;
    let (mut logits, mut hidden) = talker
        .forward_with_cache(&prompt_embeds, &pos_ids, Some(&attn_mask), &mut cache)
        .map_err(|e| format!("prefill forward failed: {e}"))?;

    let mut gen_code0: Vec<i64> = Vec::with_capacity(max_new_tokens);
    let mut all_codes: Vec<Tensor> = Vec::with_capacity(max_new_tokens);
    let mut emitted_frames = 0usize;
    let mut next_chunk_target = first_chunk_frames.max(4);
    let mut emitted_any = false;
    let mut streaming_allowed: Option<bool> =
        prior_ema_ms_per_frame.map(|ema| ema <= REALTIME_STREAM_MS_PER_FRAME_MAX);
    let gen_started = Instant::now();
    let mut decode_elapsed_ms = 0.0_f64;

    for step in 0..max_new_tokens {
        if cancel_flag.load(Ordering::Relaxed) {
            return Ok(SynthSegmentOutcome {
                emitted: emitted_any,
                ms_per_frame: None,
            });
        }
        let seq_d = logits.dim(1).map_err(|e| format!("logits dim failed: {e}"))?;
        let last_logits = logits
            .i((0, seq_d - 1, ..))
            .map_err(|e| format!("slice logits failed: {e}"))?;
        let tok0 = sample_token(&last_logits, &sampling, &gen_code0)
            .map_err(|e| format!("sample code0 failed: {e}"))?;
        gen_code0.push(tok0);
        if tok0 as usize == eos_id {
            break;
        }

        let code0_t = Tensor::from_vec(vec![tok0], 1, &loaded.device)
            .map_err(|e| format!("code0 tensor failed: {e}"))?;
        let last_h = hidden
            .i((.., seq_d - 1, ..))
            .and_then(|t| t.unsqueeze(1))
            .map_err(|e| format!("last_h failed: {e}"))?;
        let c0_emb = talker
            .embed_code(&code0_t.unsqueeze(1).map_err(|e| format!("unsq failed: {e}"))?)
            .map_err(|e| format!("embed_code failed: {e}"))?;
        let pred_in = Tensor::cat(&[&last_h, &c0_emb], 1)
            .map_err(|e| format!("cat pred_in failed: {e}"))?;
        let rem = talker
            .get_code_predictor()
            .generate_with_cache(&pred_in, None, &sub_sampling)
            .map_err(|e| format!("code_predictor failed: {e}"))?;
        let c0_u32 = code0_t
            .to_dtype(DType::U32)
            .and_then(|t| t.unsqueeze(1))
            .map_err(|e| format!("c0_u32 failed: {e}"))?;
        let codes = Tensor::cat(&[&c0_u32, &rem], 1)
            .map_err(|e| format!("cat codes failed: {e}"))?;
        all_codes.push(codes.clone());

        if all_codes.len() % 6 == 0 {
            TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
        }

        if all_codes.len() >= next_chunk_target {
            if streaming_allowed.is_none() {
                let gen_ms = (gen_started.elapsed().as_secs_f64() * 1000.0 - decode_elapsed_ms)
                    .max(0.0);
                let observed_ms = gen_ms / (all_codes.len() as f64);
                streaming_allowed = Some(should_stream_chunks(prior_ema_ms_per_frame, observed_ms));
            }
            if streaming_allowed == Some(true) {
                let t_dec = Instant::now();
                emitted_frames =
                    decode_and_emit_chunk(loaded, &all_codes, emitted_frames, &mut emit)?;
                decode_elapsed_ms += t_dec.elapsed().as_secs_f64() * 1000.0;
                emitted_any = true;
                next_chunk_target = emitted_frames + CONT_CHUNK_FRAMES;
            } else {
                // Slower than real-time: buffer the entire short clause and decode once at EOS
                // to eliminate mid-clause pauses and redundant 24-frame left-context re-decodes.
                next_chunk_target = usize::MAX;
            }
        }

        let mut next_emb = talker
            .sum_code_embeddings(&codes)
            .and_then(|t| t.unsqueeze(1))
            .map_err(|e| format!("sum_code_embeddings failed: {e}"))?;
        if let Some(ref trailing) = trailing_text_hidden {
            let t_len = trailing.dim(1).unwrap_or(0);
            if step < t_len {
                let ts = trailing
                    .i((.., step..(step + 1), ..))
                    .map_err(|e| format!("trailing slice failed: {e}"))?;
                next_emb = (&next_emb + &ts).map_err(|e| format!("add trailing failed: {e}"))?;
            } else {
                next_emb =
                    (&next_emb + &tts_pad_embed).map_err(|e| format!("add pad failed: {e}"))?;
            }
        }

        let cache_len = cache.seq_len();
        let next_pos = loaded
            .model
            .create_position_ids_range(cache_len, 1, 1)
            .map_err(|e| format!("next_pos failed: {e}"))?;
        let next_mask = loaded
            .model
            .create_causal_mask_cached(cache_len, 1, dtype)
            .map_err(|e| format!("next_mask failed: {e}"))?;
        let out = talker
            .forward_with_cache(&next_emb, &next_pos, Some(&next_mask), &mut cache)
            .map_err(|e| format!("step forward failed: {e}"))?;
        logits = out.0;
        hidden = out.1;
    }

    let ms_per_frame = if all_codes.len() >= 4 {
        let gen_ms =
            (gen_started.elapsed().as_secs_f64() * 1000.0 - decode_elapsed_ms).max(0.0);
        Some(gen_ms / (all_codes.len() as f64))
    } else {
        None
    };

    if !cancel_flag.load(Ordering::Relaxed) && all_codes.len() > emitted_frames {
        let _ = decode_and_emit_chunk(loaded, &all_codes, emitted_frames, &mut emit)?;
        emitted_any = true;
    }
    Ok(SynthSegmentOutcome {
        emitted: emitted_any,
        ms_per_frame,
    })
}
