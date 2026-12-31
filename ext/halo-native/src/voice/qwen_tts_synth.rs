//! Chunked streaming autoregressive synthesis loop for pure-Rust Qwen3-TTS (`Q8_0` Metal).

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use candle_core::{DType, IndexOp, Tensor};

use super::qwen_tts_talker::{FastKvCache, FastRng, sample_logits_fast};
use super::qwen_tts_vocoder::FastAudioStreamState;
use super::qwen_tts_weights::LoadedQwenTts;
use super::types::{TTS_SYNTH_UPDATED_MS, now_epoch_ms};

pub(super) const FIRST_CHUNK_FRAMES: usize = 8;
pub(super) const CONT_CHUNK_FRAMES: usize = 12;
pub(super) const CONT_CHUNK_MAX_FRAMES: usize = 28;
/// 12.5Hz codec = 80.0ms/frame real-time; <= 68ms/frame end-to-end leaves safe headroom.
pub(super) const REALTIME_STREAM_MS_PER_FRAME_MAX: f64 = 68.0;
pub(super) const SLOW_GPU_FIRST_SEGMENT_MAX_CHARS: usize = 16;
pub(super) const SLOW_GPU_SEGMENT_MAX_CHARS: usize = 26;
pub(super) const FAST_GPU_SEGMENT_MAX_CHARS: usize = 76;

pub(super) struct SynthSegmentOutcome {
    pub(super) emitted: bool,
    pub(super) ms_per_frame: Option<f64>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) frames: usize,
    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) prefill_ms: f64,
    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) decode_ms: f64,
    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) total_ms: f64,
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

pub(super) fn choose_first_segment_char_limit(ema_ms_per_frame: Option<f64>) -> usize {
    if ema_ms_per_frame.is_some_and(|v| v <= REALTIME_STREAM_MS_PER_FRAME_MAX) {
        FAST_GPU_SEGMENT_MAX_CHARS
    } else {
        SLOW_GPU_FIRST_SEGMENT_MAX_CHARS
    }
}

fn decode_and_emit_chunk(
    loaded: &LoadedQwenTts,
    all_codes: &[Vec<u32>],
    emitted_frames: usize,
    stream_state: &mut FastAudioStreamState,
    emit: &mut impl FnMut(&[u8], u32) -> Result<(), String>,
) -> Result<(usize, usize), String> {
    let total_frames = all_codes.len();
    if total_frames <= emitted_frames {
        return Ok((emitted_frames, 0));
    }
    let new_frames = total_frames - emitted_frames;
    let n_groups = all_codes[emitted_frames].len();
    let mut flat = Vec::with_capacity(new_frames * n_groups);
    for frame in &all_codes[emitted_frames..total_frames] {
        flat.extend_from_slice(frame);
    }
    let chunk_codes = Tensor::from_vec(flat, (1, new_frames, n_groups), &loaded.device)
        .map_err(|e| format!("build codes chunk failed: {e}"))?;
    let wav = loaded
        .audio_tokenizer
        .streaming_step(&chunk_codes, stream_state)
        .map_err(|e| format!("tokenizer streaming_step failed: {e}"))?;
    let wav_f32 = wav
        .to_dtype(DType::F32)
        .and_then(|t| t.flatten_all())
        .and_then(|t| t.to_vec1::<f32>())
        .map_err(|e| format!("waveform extract failed: {e}"))?;
    let mut pcm = Vec::with_capacity(wav_f32.len() * 2);
    for &s in &wav_f32 {
        let clamped = (s * 32767.0).clamp(-32768.0, 32767.0) as i16;
        pcm.extend_from_slice(&clamped.to_le_bytes());
    }
    if !pcm.is_empty() {
        emit(&pcm, loaded.sample_rate)?;
    }
    Ok((total_frames, new_frames))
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
    let total_started = Instant::now();
    let token_ids = loaded.text_processor.tokenize_for_tts(text);
    if token_ids.is_empty() {
        return Ok(SynthSegmentOutcome {
            emitted: false,
            ms_per_frame: None,
            frames: 0,
            prefill_ms: 0.0,
            decode_ms: 0.0,
            total_ms: 0.0,
        });
    }
    let instruct_ids = instruct
        .filter(|s| !s.trim().is_empty())
        .map(|inst| loaded.text_processor.tokenize_instruct(inst))
        .filter(|ids| !ids.is_empty());

    let mut sampling = loaded
        .generate_config
        .merge(None, None, None, None, None, None, None, None, None);
    let (eos_id, _bos_id, _pad_id) = loaded.talker.special_tokens();
    let vocab_size = loaded.config.talker_config.vocab_size;
    sampling.eos_token_id = Some(eos_id);
    sampling.suppress_tokens = (vocab_size.saturating_sub(1024)..vocab_size)
        .filter(|&i| i != eos_id)
        .collect();
    let sub_sampling = sampling.for_subtalker();

    let (prompt_embeds, trailing_text_hidden, tts_pad_embed) = loaded
        .talker
        .build_prompt(&token_ids, instruct_ids.as_deref(), language, Some(speaker))
        .map_err(|e| format!("build_prompt failed: {e}"))?;
    let mut cache = FastKvCache::new(loaded.talker.num_layers());

    let (mut logits, mut hidden) = loaded
        .talker
        .forward_with_cache(&prompt_embeds, 0, &mut cache)
        .map_err(|e| format!("prefill forward failed: {e}"))?;
    let prefill_ms = total_started.elapsed().as_secs_f64() * 1000.0;

    let frame_audio_ms = ((loaded.audio_tokenizer.decode_upsample_rate() as f64) * 1000.0)
        / (loaded.sample_rate.max(1) as f64);
    let start_buffered_ms = crate::audio_native::stream_audio_buffered_ms();
    let mut sim_buffered_ms = start_buffered_ms as f64;
    let mut last_sim_tick: Option<Instant> = if start_buffered_ms > 0 {
        Some(Instant::now())
    } else {
        None
    };
    let mut stream_state = loaded.audio_tokenizer.new_stream_state();
    let mut rng = FastRng::from_clock();
    let mut gen_code0: Vec<i64> = Vec::with_capacity(max_new_tokens);
    let mut all_codes: Vec<Vec<u32>> = Vec::with_capacity(max_new_tokens);
    let mut emitted_frames = 0usize;
    let mut next_chunk_target = if prior_ema_ms_per_frame
        .is_some_and(|ema| ema > REALTIME_STREAM_MS_PER_FRAME_MAX)
    {
        usize::MAX
    } else if start_buffered_ms >= 900 {
        first_chunk_frames.max(18)
    } else {
        first_chunk_frames.max(6)
    };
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
                frames: all_codes.len(),
                prefill_ms,
                decode_ms: decode_elapsed_ms,
                total_ms: total_started.elapsed().as_secs_f64() * 1000.0,
            });
        }
        let seq_d = logits.dim(1).map_err(|e| format!("logits dim failed: {e}"))?;
        let last_logits = logits
            .i((0, seq_d - 1, ..))
            .map_err(|e| format!("slice logits failed: {e}"))?;
        let tok0 = sample_logits_fast(&last_logits, &sampling, &gen_code0, gen_code0.len(), &mut rng)
            .map_err(|e| format!("sample code0 failed: {e}"))?;
        gen_code0.push(tok0);
        if tok0 as usize == eos_id {
            break;
        }

        let last_h = hidden
            .i((.., seq_d - 1, ..))
            .and_then(|t| t.unsqueeze(1))
            .map_err(|e| format!("last_h failed: {e}"))?;
        let rem = loaded
            .talker
            .predict_subcodes(&last_h, tok0 as u32, &sub_sampling, &mut rng)
            .map_err(|e| format!("code_predictor failed: {e}"))?;
        let mut frame = Vec::with_capacity(1 + rem.len());
        frame.push(tok0 as u32);
        frame.extend_from_slice(&rem);

        let mut next_emb = loaded
            .talker
            .sum_code_embeddings(&frame)
            .map_err(|e| format!("sum_code_embeddings failed: {e}"))?;
        all_codes.push(frame);

        // Heartbeat every generated frame so the watchdog never fires during healthy synthesis.
        TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);

        if all_codes.len() >= next_chunk_target {
            let talker_only_ms =
                (gen_started.elapsed().as_secs_f64() * 1000.0 - decode_elapsed_ms).max(1.0);
            let talker_ms_per_frame = talker_only_ms / (all_codes.len() as f64);
            if streaming_allowed.is_none() {
                let est_ms = if prior_ema_ms_per_frame.is_some() {
                    talker_ms_per_frame
                } else {
                    talker_ms_per_frame + 10.0
                };
                streaming_allowed = Some(should_stream_chunks(prior_ema_ms_per_frame, est_ms));
            }
            if streaming_allowed == Some(true) {
                let t_dec = Instant::now();
                let (new_emitted, emitted_new_frames) = decode_and_emit_chunk(
                    loaded,
                    &all_codes,
                    emitted_frames,
                    &mut stream_state,
                    &mut emit,
                )?;
                let chunk_dec_ms = t_dec.elapsed().as_secs_f64() * 1000.0;
                decode_elapsed_ms += chunk_dec_ms;
                emitted_frames = new_emitted;
                emitted_any = true;

                let now_inst = Instant::now();
                if let Some(prev_inst) = last_sim_tick {
                    let drained = prev_inst.elapsed().as_secs_f64() * 1000.0;
                    sim_buffered_ms = (sim_buffered_ms - drained).max(0.0);
                }
                sim_buffered_ms += (emitted_new_frames as f64) * frame_audio_ms;
                last_sim_tick = Some(now_inst);

                let effective_elapsed_ms =
                    prefill_ms.min(180.0) + gen_started.elapsed().as_secs_f64() * 1000.0;
                let effective_ms_per_frame = effective_elapsed_ms / (emitted_frames.max(1) as f64);
                let hw_buf_ms = crate::audio_native::stream_audio_buffered_ms() as f64;
                let runway_ms = if hw_buf_ms > 0.0 {
                    hw_buf_ms
                } else {
                    sim_buffered_ms
                };
                if effective_ms_per_frame > REALTIME_STREAM_MS_PER_FRAME_MAX && runway_ms < 640.0 {
                    streaming_allowed = Some(false);
                    next_chunk_target = usize::MAX;
                } else {
                    let voc_ms_per_frame =
                        (chunk_dec_ms / (emitted_new_frames.max(1) as f64)).max(0.5);
                    let est_next_voc_ms = voc_ms_per_frame * (CONT_CHUNK_FRAMES as f64);
                    let budget_ms = (runway_ms - 180.0 - est_next_voc_ms).max(0.0);
                    let safe_step = ((budget_ms / talker_ms_per_frame.max(15.0)).floor() as usize)
                        .clamp(FIRST_CHUNK_FRAMES, CONT_CHUNK_MAX_FRAMES);
                    next_chunk_target = emitted_frames + safe_step;
                }
            } else {
                next_chunk_target = usize::MAX;
            }
        }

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

        let offset = cache.seq_len;
        let out = loaded
            .talker
            .forward_with_cache(&next_emb, offset, &mut cache)
            .map_err(|e| format!("step forward failed: {e}"))?;
        logits = out.0;
        hidden = out.1;
    }

    if !cancel_flag.load(Ordering::Relaxed) && all_codes.len() > emitted_frames {
        let t_dec = Instant::now();
        let _ = decode_and_emit_chunk(
            loaded,
            &all_codes,
            emitted_frames,
            &mut stream_state,
            &mut emit,
        )?;
        decode_elapsed_ms += t_dec.elapsed().as_secs_f64() * 1000.0;
        emitted_any = true;
    }
    let total_ms = total_started.elapsed().as_secs_f64() * 1000.0;
    let ms_per_frame = if all_codes.len() >= 4 && !cancel_flag.load(Ordering::Relaxed) {
        let effective_total_ms = (total_ms - prefill_ms).max(0.0) + prefill_ms.min(180.0);
        Some(effective_total_ms / (all_codes.len() as f64))
    } else {
        None
    };
    Ok(SynthSegmentOutcome {
        emitted: emitted_any,
        ms_per_frame,
        frames: all_codes.len(),
        prefill_ms,
        decode_ms: decode_elapsed_ms,
        total_ms,
    })
}
