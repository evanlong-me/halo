

#[cfg(test)]
mod tests {
    use super::super::types::*;
    use super::super::asr::*;
    
    

    #[test]
    fn asr_fast_model_specs_and_status_exposed() {
        let (_, specs, mirrors) = model_specs("asr_fast").expect("asr_fast specs exist");
        assert!(specs.iter().any(|f| f.name == "model.int8.onnx"));
        assert!(specs.iter().any(|f| f.name == "tokens.txt"));
        assert!(!mirrors.is_empty());
        let status = get_status();
        assert_eq!(status.asr_fast.id, "asr_fast");
        assert_eq!(status.asr.id, "asr");
        assert_eq!(status.tts.id, "tts");
        // Short PCM (< 200ms) returns empty without requiring any downloaded model
        let res = transcribe_pcm_base64("", 16_000, Some("sensevoice"))
            .expect("empty pcm should succeed with empty text");
        assert!(res.text.is_empty());
        assert_eq!(res.engine, None);
    }

    #[test]
    fn clean_sensevoice_text_strips_tags_and_normalizes_whitespace() {
        use super::super::sensevoice::clean_sensevoice_text;
        let raw = "<|zh|><|NEUTRAL|><|Speech|><|withitn|>  你好，  世界！ <|EMO_UNKNOWN|> ";
        assert_eq!(clean_sensevoice_text(raw), "你好， 世界！");
        assert_eq!(clean_sensevoice_text(""), "");
        assert_eq!(clean_sensevoice_text("unclosed <|tag text"), "unclosed <|tag text");
    }

    #[test]
    fn sensevoice_native_loads_local_model_when_installed() {
        if !is_model_ready("asr_fast") {
            return;
        }
        use base64::Engine as _;
        // 0.5s @ 16kHz PCM16 silence (8000 samples * 2 bytes)
        let pcm = vec![0u8; 16_000];
        let b64 = base64::engine::general_purpose::STANDARD.encode(&pcm);
        let res = transcribe_pcm_base64(&b64, 16_000, Some("sensevoice"))
            .expect("native sensevoice should load and transcribe without Python");
        assert!(res.ok);
        assert_eq!(res.engine.as_deref(), Some("sensevoice"));
    }

    #[test]
    fn trim_pcm16_silence_strips_dead_air_while_preserving_breath_margins() {
        // Build 1.6s @ 16kHz PCM16: 600ms silence + 400ms speech (amplitude 2000) + 600ms silence
        let sr = 16_000usize;
        let sil_samples = sr * 600 / 1000;
        let speech_samples = sr * 400 / 1000;
        let mut pcm = Vec::with_capacity((sil_samples * 2 + speech_samples) * 2);
        for _ in 0..sil_samples {
            pcm.extend_from_slice(&0i16.to_le_bytes());
        }
        for i in 0..speech_samples {
            let v: i16 = if i % 2 == 0 { 2000 } else { -2000 };
            pcm.extend_from_slice(&v.to_le_bytes());
        }
        for _ in 0..sil_samples {
            pcm.extend_from_slice(&0i16.to_le_bytes());
        }
        let trimmed = trim_pcm16_silence(&pcm, 16_000);
        // Should trim significantly (< 900ms) while retaining >= 600ms (400ms speech + 2x140ms breath margins)
        let trimmed_ms = (trimmed.len() / 2) * 1000 / sr;
        assert!(trimmed_ms >= 600 && trimmed_ms <= 850, "trimmed_ms={trimmed_ms}");
    }

    #[test]
    fn tts_turn_router_prevents_crosstalk_and_never_silences_after_barge_in() {
        let mut r = TtsTurnRouter::new();
        // Turn 101 starts -> audio_gen 1
        assert_eq!(r.resolve_js_turn(101, 0), Some((1, true)));
        // Same turn clause 2 -> reuses audio_gen 1 (no cutoff)
        assert_eq!(r.resolve_js_turn(101, 0), Some((1, false)));
        // User barges in on audio_gen 1 -> late clause 3 of 101 must be dropped!
        assert_eq!(r.resolve_js_turn(101, 1), None);
        // Standalone speak() after barge-in must get audio_gen > 1 (never silenced!)
        let standalone = r.alloc_standalone(1);
        assert!(standalone > 1);
        // Stale turn 100 or 101 arriving late is still dropped
        assert_eq!(r.resolve_js_turn(100, standalone), None);
        assert_eq!(r.resolve_js_turn(101, standalone), None);
        // New turn 102 after barge-in at `standalone` gets strictly fresh audio_gen > standalone
        let (gen102, is_new) = r.resolve_js_turn(102, standalone).expect("turn 102 admitted");
        assert!(is_new);
        assert!(gen102 > standalone);
        // Second clause of turn 102 reuses gen102 seamlessly
        assert_eq!(r.resolve_js_turn(102, standalone), Some((gen102, false)));
        // Explicit cancel_active drops late clauses of 102, while admitting 103
        r.cancel_active();
        assert_eq!(r.resolve_js_turn(102, gen102), None);
        let (gen103, is_new_103) = r.resolve_js_turn(103, gen102).expect("turn 103 admitted");
        assert!(is_new_103);
        assert!(gen103 > gen102);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mlx_affine_u8_dequantize_and_text_helpers_work() {
        use super::super::qwen_tts_engine::{detect_language, split_sentences};
        use super::super::qwen_tts_weights::{
            bf16_bytes_to_f32, dequantize_mlx_affine_u8, dequantize_mlx_affine_u8_to_bf16_bytes,
        };

        // 1 row, 1 packed U32 (4 cols), group_size = 4, scale = 0.5, bias = -1.0
        let packed = [2u8, 4u8, 6u8, 10u8];
        let got = dequantize_mlx_affine_u8(&packed, &[0.5], &[-1.0], 1, 1, 4)
            .expect("dequantize should succeed");
        assert_eq!(got, vec![0.0, 1.0, 2.0, 4.0]);

        let bf16_bytes = dequantize_mlx_affine_u8_to_bf16_bytes(&packed, &[0.5], &[-1.0], 1, 1, 4)
            .expect("bf16 dequantize should succeed");
        assert_eq!(bf16_bytes_to_f32(&bf16_bytes), vec![0.0, 1.0, 2.0, 4.0]);

        assert_eq!(detect_language("你好世界"), "chinese");
        assert_eq!(detect_language("こんにちは"), "japanese");
        assert_eq!(detect_language("안녕하세요"), "korean");
        assert_eq!(detect_language("Hello world"), "english");
        assert_eq!(detect_language("12345"), "auto");

        let long = "第一句话有点长，但是应该可以完整保留。第二句话也很清晰！短尾";
        let segs = split_sentences(long, 18);
        assert!(segs.len() >= 2, "segs={segs:?}");
        assert!(segs.last().unwrap().contains("短尾"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn qwen_tts_native_synthesizes_local_model_when_installed() {
        if !is_model_ready("tts") {
            return;
        }
        let assert_non_silent_24k = |pcm: &[u8], sr: u32, label: &str| {
            assert_eq!(sr, 24_000, "{label}: sample rate mismatch");
            assert!(
                pcm.len() >= 4800,
                "{label}: expected >= 100ms @ 24kHz PCM16, got {} bytes",
                pcm.len()
            );
            let mut sum_sq = 0.0_f64;
            let samples = pcm.len() / 2;
            for c in pcm.chunks_exact(2) {
                let v = i16::from_le_bytes([c[0], c[1]]) as f64 / 32768.0;
                assert!(v.is_finite(), "{label}: non-finite sample");
                sum_sq += v * v;
            }
            let rms = (sum_sq / samples as f64).sqrt();
            assert!(rms > 0.002, "{label}: synthesized audio RMS unexpectedly silent: {rms}");
        };

        let (pcm, sr) = {
            let s = super::super::qwen_tts_engine::synthesize_segment_pcm16_bench_for_test(
                "你好",
                "Vivian",
                None,
            )
            .expect("pure-Rust Qwen3-TTS should synthesize locally on Metal without Python");
            println!(
                "[bench] Vivian: load={}ms frames={} prefill={:.1}ms decode={:.1}ms total={:.1}ms ms/frame={:?}",
                s.load_ms, s.frames, s.prefill_ms, s.decode_ms, s.total_ms, s.ms_per_frame
            );
            (s.pcm, s.sample_rate)
        };
        assert_non_silent_24k(&pcm, sr, "Vivian/no-instruct");

        let (pcm_dylan, sr_dylan) = {
            let s = super::super::qwen_tts_engine::synthesize_segment_pcm16_bench_for_test(
                "你好，今天下午过得挺轻松的。",
                "Dylan",
                Some("用自然亲切、轻松平实的口语节奏说。"),
            )
            .expect("pure-Rust Qwen3-TTS should synthesize Dylan with instruct on Metal");
            let audio_ms = (s.pcm.len() as f64 / 2.0) * 1000.0 / (s.sample_rate as f64);
            let rtf = s.total_ms / audio_ms.max(1.0);
            println!(
                "[bench] Dylan: load={}ms frames={} audio={:.1}ms prefill={:.1}ms decode={:.1}ms total={:.1}ms rtf={:.2}x ms/frame={:?}",
                s.load_ms, s.frames, audio_ms, s.prefill_ms, s.decode_ms, s.total_ms, rtf, s.ms_per_frame
            );
            assert!(
                s.ms_per_frame.unwrap_or(0.0) * (s.frames as f64) >= s.decode_ms * 0.95,
                "ms_per_frame must include vocoder decode time: ms_per_frame={:?} frames={} decode_ms={}",
                s.ms_per_frame,
                s.frames,
                s.decode_ms
            );
            (s.pcm, s.sample_rate)
        };
        assert_non_silent_24k(&pcm_dylan, sr_dylan, "Dylan/with-instruct");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn qwen_asr_audio_compact_silence_and_mel_spectrogram_work() {
        use super::super::qwen_asr_audio::{N_MEL, SAMPLE_RATE, compact_silence, mel_spectrogram};

        // 0.3s silence + 0.3s 440Hz tone + 2.0s silence + 0.3s 440Hz tone + 0.3s silence
        let mut sig = vec![0.0_f32; SAMPLE_RATE * 3 / 10];
        let tone = (0..(SAMPLE_RATE * 3 / 10))
            .map(|i| 0.3 * (2.0 * std::f32::consts::PI * 440.0 * i as f32 / SAMPLE_RATE as f32).sin())
            .collect::<Vec<_>>();
        sig.extend_from_slice(&tone);
        sig.extend(std::iter::repeat_n(0.0_f32, SAMPLE_RATE * 2));
        sig.extend_from_slice(&tone);
        sig.extend(std::iter::repeat_n(0.0_f32, SAMPLE_RATE * 3 / 10));

        let compacted = compact_silence(&sig);
        assert!(
            compacted.len() < sig.len() * 3 / 4,
            "expected long silence to be compacted: {} vs {}",
            compacted.len(),
            sig.len()
        );
        assert!(
            compacted.len() > tone.len() * 2,
            "expected both tone segments + edge margins to survive: {}",
            compacted.len()
        );

        // 1.0s 1000 Hz sine wave -> 100 mel frames; Slaney mel bin for 1000 Hz over 0..8000 Hz is 42
        let sine: Vec<f32> = (0..SAMPLE_RATE)
            .map(|i| 0.5 * (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / SAMPLE_RATE as f32).sin())
            .collect();
        let (mel, n_frames) = mel_spectrogram(&sine).expect("mel_spectrogram should succeed");
        assert_eq!(n_frames, 100);
        assert_eq!(mel.len(), N_MEL * n_frames);
        for &v in &mel {
            assert!(v.is_finite(), "non-finite mel value: {v}");
            assert!((-1.0..=2.5).contains(&v), "mel value out of range: {v}");
        }
        let mut best_bin = 0;
        let mut best_energy = f32::NEG_INFINITY;
        for m in 0..N_MEL {
            let energy = mel[m * n_frames + 50];
            if energy > best_energy {
                best_energy = energy;
                best_bin = m;
            }
        }
        assert!(
            (40..=44).contains(&best_bin),
            "expected 1000Hz peak in Slaney mel bins 40..=44, got {best_bin}"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn qwen_asr_encoder_and_decoder_tiny_synthetic_forward_pass() {
        use std::collections::HashMap;
        use candle_core::{DType, Device, Tensor};
        use candle_nn::VarBuilder;
        use super::super::qwen_asr_audio::N_MEL;
        use super::super::qwen_asr_decoder::{DecoderKvCache, QwenAsrDecoder};
        use super::super::qwen_asr_encoder::{QwenAsrConfig, QwenAsrEncoder, conv_out_len};
        use super::super::qwen_asr_engine::QwenAsrVocab;

        let cfg = QwenAsrConfig {
            enc_d_model: 16,
            enc_layers: 1,
            enc_heads: 2,
            enc_head_dim: 8,
            enc_ffn_dim: 32,
            enc_output_dim: 16,
            enc_n_window_infer: 100,
            enc_chunk_size: 100,
            conv_hidden: 4,
            dec_hidden: 16,
            dec_layers: 1,
            dec_heads: 4,
            dec_kv_heads: 2,
            dec_head_dim: 4,
            dec_intermediate: 32,
            vocab_size: 64,
            dec_rms_norm_eps: 1e-6,
            dec_rope_theta: 1_000_000.0,
        };
        let device = Device::Cpu;
        let mut t: HashMap<String, Tensor> = HashMap::new();
        let make = |shape: &[usize], seed: u32| -> Tensor {
            let n: usize = shape.iter().product();
            let vals: Vec<f32> = (0..n)
                .map(|i| (((i as u32).wrapping_mul(37).wrapping_add(seed)) % 19) as f32 * 0.02 - 0.18)
                .collect();
            Tensor::from_vec(vals, shape, &device).unwrap()
        };
        let ones = |shape: &[usize]| Tensor::ones(shape, DType::F32, &device).unwrap();
        let zeros = |shape: &[usize]| Tensor::zeros(shape, DType::F32, &device).unwrap();

        // Encoder weights
        let ep = "thinker.audio_tower";
        t.insert(format!("{ep}.conv2d1.weight"), make(&[4, 1, 3, 3], 1));
        t.insert(format!("{ep}.conv2d1.bias"), zeros(&[4]));
        t.insert(format!("{ep}.conv2d2.weight"), make(&[4, 4, 3, 3], 2));
        t.insert(format!("{ep}.conv2d2.bias"), zeros(&[4]));
        t.insert(format!("{ep}.conv2d3.weight"), make(&[4, 4, 3, 3], 3));
        t.insert(format!("{ep}.conv2d3.bias"), zeros(&[4]));
        t.insert(format!("{ep}.conv_out.weight"), make(&[16, 4 * 16], 4));
        let el = format!("{ep}.layers.0");
        t.insert(format!("{el}.self_attn_layer_norm.weight"), ones(&[16]));
        t.insert(format!("{el}.self_attn_layer_norm.bias"), zeros(&[16]));
        for proj in ["q_proj", "k_proj", "v_proj", "out_proj"] {
            t.insert(format!("{el}.self_attn.{proj}.weight"), make(&[16, 16], 5));
            t.insert(format!("{el}.self_attn.{proj}.bias"), zeros(&[16]));
        }
        t.insert(format!("{el}.final_layer_norm.weight"), ones(&[16]));
        t.insert(format!("{el}.final_layer_norm.bias"), zeros(&[16]));
        t.insert(format!("{el}.fc1.weight"), make(&[32, 16], 6));
        t.insert(format!("{el}.fc1.bias"), zeros(&[32]));
        t.insert(format!("{el}.fc2.weight"), make(&[16, 32], 7));
        t.insert(format!("{el}.fc2.bias"), zeros(&[16]));
        t.insert(format!("{ep}.ln_post.weight"), ones(&[16]));
        t.insert(format!("{ep}.ln_post.bias"), zeros(&[16]));
        t.insert(format!("{ep}.proj1.weight"), make(&[16, 16], 8));
        t.insert(format!("{ep}.proj1.bias"), zeros(&[16]));
        t.insert(format!("{ep}.proj2.weight"), make(&[16, 16], 9));
        t.insert(format!("{ep}.proj2.bias"), zeros(&[16]));

        // Decoder weights
        let dp = "thinker.model";
        t.insert(format!("{dp}.embed_tokens.weight"), make(&[64, 16], 10));
        let dl = format!("{dp}.layers.0");
        t.insert(format!("{dl}.input_layernorm.weight"), ones(&[16]));
        t.insert(format!("{dl}.self_attn.q_proj.weight"), make(&[16, 16], 11));
        t.insert(format!("{dl}.self_attn.k_proj.weight"), make(&[8, 16], 12));
        t.insert(format!("{dl}.self_attn.v_proj.weight"), make(&[8, 16], 13));
        t.insert(format!("{dl}.self_attn.o_proj.weight"), make(&[16, 16], 14));
        t.insert(format!("{dl}.self_attn.q_norm.weight"), ones(&[4]));
        t.insert(format!("{dl}.self_attn.k_norm.weight"), ones(&[4]));
        t.insert(format!("{dl}.post_attention_layernorm.weight"), ones(&[16]));
        t.insert(format!("{dl}.mlp.gate_proj.weight"), make(&[32, 16], 15));
        t.insert(format!("{dl}.mlp.up_proj.weight"), make(&[32, 16], 16));
        t.insert(format!("{dl}.mlp.down_proj.weight"), make(&[16, 32], 17));
        t.insert(format!("{dp}.norm.weight"), ones(&[16]));

        let vb = VarBuilder::from_tensors(t, DType::F32, &device);
        let encoder = QwenAsrEncoder::load(&cfg, vb.clone(), device.clone()).expect("load encoder");
        let decoder = QwenAsrDecoder::load(&cfg, vb, device, DType::F32).expect("load decoder");

        // 120-frame mel tests 2 chunks: conv_out_len(100) + conv_out_len(20) = 13 + 3 = 16
        let mel = vec![0.1_f32; N_MEL * 120];
        let enc_out = encoder.forward(&mel, 120).expect("encoder forward");
        assert_eq!(enc_out.dims(), &[conv_out_len(100) + conv_out_len(20), 16]);
        let enc_vals: Vec<f32> = enc_out.flatten_all().unwrap().to_vec1().unwrap();
        assert!(enc_vals.iter().all(|v| v.is_finite()));

        // Decoder prefill (6 tokens) + 2 incremental decode steps
        let mut cache = DecoderKvCache::new(1);
        let prefill = decoder.embed_tokens(&[1, 2, 3, 4, 5, 6]).expect("embed");
        let h_pre = decoder.forward_embeds(&prefill, &mut cache).expect("prefill");
        assert_eq!(h_pre.dims(), &[6, 16]);
        assert_eq!(cache.pos, 6);

        let mut next = decoder.next_token_greedy(&h_pre.narrow(0, 5, 1).unwrap()).expect("greedy 1");
        assert!(next < 64);
        for step in 0..2 {
            let emb = decoder.embed_tokens(&[next]).expect("embed step");
            let h = decoder.forward_embeds(&emb, &mut cache).expect("decode step");
            assert_eq!(h.dims(), &[1, 16]);
            assert_eq!(cache.pos, 7 + step);
            next = decoder.next_token_greedy(&h).expect("greedy step");
            assert!(next < 64);
        }

        // Verify GPT-2 byte-level vocab decoding including split multi-byte UTF-8 ("你" = E4 BD A0)
        // GPT-2 maps 0xE4(228)->'ä', 0xBD(189)->'½', 0xA0(160)->U+0142('ł')
        let vocab_json = r#"{"ä½": 1, "ł": 2, "Ġhi": 3}"#;
        let vocab = QwenAsrVocab::from_json_str(vocab_json).expect("vocab parse");
        assert_eq!(vocab.decode(&[1, 2, 3]), "你 hi");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn qwen_asr_native_transcribes_local_model_when_installed() {
        if !is_model_ready("asr") {
            return;
        }
        use base64::Engine as _;
        let pcm = vec![0u8; 16_000];
        let b64 = base64::engine::general_purpose::STANDARD.encode(&pcm);
        let res = transcribe_pcm_base64(&b64, 16_000, Some("qwen"))
            .expect("pure-Rust Qwen3-ASR should load and transcribe without C/clang");
        assert!(res.ok);
        assert_eq!(res.engine.as_deref(), Some("qwen"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn adaptive_tts_streaming_buffers_whole_clause_when_slower_than_realtime() {
        use crate::voice::qwen_tts_synth::{
            FAST_GPU_SEGMENT_MAX_CHARS, SLOW_GPU_SEGMENT_MAX_CHARS, choose_segment_char_limit,
            should_stream_chunks,
        };

        // Cold start: decide purely from live observed ms/frame
        assert!(!should_stream_chunks(None, 190.0));
        assert!(!should_stream_chunks(None, 78.0));
        assert!(should_stream_chunks(None, 45.0));
        assert_eq!(choose_segment_char_limit(None), SLOW_GPU_SEGMENT_MAX_CHARS);

        // Slow GPU (e.g. M1 Pro ~190ms/frame vs 83.3ms real-time): buffer whole short clause
        assert!(!should_stream_chunks(Some(190.0), 40.0));
        assert_eq!(
            choose_segment_char_limit(Some(190.0)),
            SLOW_GPU_SEGMENT_MAX_CHARS
        );

        // Fast GPU (~45ms/frame): stream chunks immediately with wide coalescing window
        assert!(should_stream_chunks(Some(45.0), 190.0));
        assert_eq!(
            choose_segment_char_limit(Some(45.0)),
            FAST_GPU_SEGMENT_MAX_CHARS
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mlx_affine_u8_to_q8_0_roundtrip_matches_dequantize() {
        use super::super::qwen_tts_weights::{
            Q8_0_BLOCK_BYTES, Q8_0_BLOCK_SIZE, dequantize_mlx_affine_u8, f16_to_f32,
            mlx_affine_u8_to_q8_0_bytes,
        };

        let rows = 2usize;
        let cols = 64usize;
        let packed_cols = cols / 4;
        let group_size = 64usize;
        let packed: Vec<u8> = (0..(rows * cols)).map(|i| ((i * 7 + 13) % 256) as u8).collect();
        let scales = vec![0.02_f32, 0.015_f32];
        let biases = vec![-2.5_f32, -1.9_f32];

        let reference = dequantize_mlx_affine_u8(&packed, &scales, &biases, rows, packed_cols, group_size)
            .expect("dequantize reference should succeed");
        let q8 = mlx_affine_u8_to_q8_0_bytes(&packed, &scales, &biases, rows, packed_cols, group_size)
            .expect("q8_0 conversion should succeed");
        let blocks = (rows * cols) / Q8_0_BLOCK_SIZE;
        assert_eq!(q8.len(), blocks * Q8_0_BLOCK_BYTES);

        let mut max_err = 0.0_f32;
        for b in 0..blocks {
            let blk = &q8[b * Q8_0_BLOCK_BYTES..(b + 1) * Q8_0_BLOCK_BYTES];
            let d = f16_to_f32(u16::from_le_bytes([blk[0], blk[1]]));
            for i in 0..Q8_0_BLOCK_SIZE {
                let got = (blk[2 + i] as i8) as f32 * d;
                let expected = reference[b * Q8_0_BLOCK_SIZE + i];
                let err = (got - expected).abs();
                if err > max_err {
                    max_err = err;
                }
            }
        }
        assert!(max_err < 0.02, "max Q8_0 roundtrip error too high: {max_err}");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn fast_sampler_respects_greedy_suppress_min_tokens_and_top_k() {
        use candle_core::{Device, Tensor};
        use qwen_tts::nn::sampling::SamplingConfig;
        use super::super::qwen_tts_talker::{FastRng, sample_logits_fast};

        let dev = Device::Cpu;
        let mut rng = FastRng::from_clock();

        // Greedy + EOS suppression before min_new_tokens
        let logits = Tensor::from_vec(vec![0.5_f32, 3.0, 2.0, 1.0], 4, &dev).unwrap();
        let mut greedy = SamplingConfig::greedy();
        greedy.eos_token_id = Some(1);
        greedy.min_new_tokens = 2;
        assert_eq!(sample_logits_fast(&logits, &greedy, &[], 0, &mut rng).unwrap(), 2);
        assert_eq!(sample_logits_fast(&logits, &greedy, &[2, 3], 2, &mut rng).unwrap(), 1);

        // Explicit suppress_tokens + repetition penalty
        greedy.min_new_tokens = 0;
        greedy.suppress_tokens = vec![1, 2];
        assert_eq!(sample_logits_fast(&logits, &greedy, &[], 0, &mut rng).unwrap(), 3);

        let logits_rep = Tensor::from_vec(vec![1.0_f32, 2.2, 2.0], 3, &dev).unwrap();
        greedy.suppress_tokens.clear();
        greedy.repetition_penalty = 1.5;
        assert_eq!(sample_logits_fast(&logits_rep, &greedy, &[1], 1, &mut rng).unwrap(), 2);

        // Top-k = 1 always picks argmax even when sampling
        let mut samp = SamplingConfig::default();
        samp.do_sample = true;
        samp.top_k = 1;
        samp.repetition_penalty = 1.0;
        for _ in 0..8 {
            assert_eq!(sample_logits_fast(&logits, &samp, &[], 0, &mut rng).unwrap(), 1);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn fast_convnext_and_vocoder_blocks_match_reference_numerically() {
        use std::collections::HashMap;
        use candle_core::{DType, Device, Module, Tensor};
        use candle_nn::VarBuilder;
        use qwen_tts::audio::decoder::config::TokenizerV2DecoderConfig;
        use qwen_tts::audio::decoder::residual_unit::DecoderResidualUnit;
        use qwen_tts::audio::tokenizer::v2::config::TokenizerV2Config;
        use qwen_tts::audio::tokenizer::v2::convnext::ConvNeXtBlock;
        use qwen_tts::audio::tokenizer::v2::transformer::TokenizerV2DecoderTransformer;
        use super::super::qwen_tts_vocoder::{
            FastAudioDecoder, FastConvNeXtBlock, FastDecoderResidualUnit, FastDecoderTransformer,
        };

        let dev = Device::Cpu;
        let make = |shape: &[usize], seed: u32, scale: f32| -> Tensor {
            let n: usize = shape.iter().product();
            let vals: Vec<f32> = (0..n)
                .map(|i| (((i as u32).wrapping_mul(31).wrapping_add(seed)) % 23) as f32 * scale - scale * 11.0)
                .collect();
            Tensor::from_vec(vals, shape, &dev).unwrap()
        };
        let assert_close = |a: &Tensor, b: &Tensor, label: &str, tol: f32| {
            assert_eq!(a.dims(), b.dims(), "{label}: shape mismatch");
            let va: Vec<f32> = a.flatten_all().unwrap().to_vec1().unwrap();
            let vb: Vec<f32> = b.flatten_all().unwrap().to_vec1().unwrap();
            let mut max_diff = 0.0_f32;
            for (x, y) in va.iter().zip(&vb) {
                let d = (x - y).abs();
                if d > max_diff {
                    max_diff = d;
                }
            }
            assert!(max_diff < tol, "{label}: max abs diff {max_diff} >= {tol}");
        };

        // 1. FastConvNeXtBlock vs upstream ConvNeXtBlock (dim=16, len=19)
        let dim = 16usize;
        let mut cn_t: HashMap<String, Tensor> = HashMap::new();
        cn_t.insert("dwconv.conv.weight".into(), make(&[dim, 1, 7], 3, 0.05));
        cn_t.insert("dwconv.conv.bias".into(), make(&[dim], 5, 0.02));
        cn_t.insert("norm.weight".into(), make(&[dim], 7, 0.04));
        cn_t.insert("norm.bias".into(), make(&[dim], 11, 0.02));
        cn_t.insert("pwconv1.weight".into(), make(&[dim * 4, dim], 13, 0.03));
        cn_t.insert("pwconv1.bias".into(), make(&[dim * 4], 17, 0.01));
        cn_t.insert("pwconv2.weight".into(), make(&[dim, dim * 4], 19, 0.03));
        cn_t.insert("pwconv2.bias".into(), make(&[dim], 23, 0.01));
        cn_t.insert("gamma".into(), make(&[dim], 29, 0.02));
        let cn_vb = VarBuilder::from_tensors(cn_t, DType::F32, &dev);
        let ref_cn = ConvNeXtBlock::new(dim, cn_vb.clone()).expect("ref ConvNeXtBlock");
        let fast_cn = FastConvNeXtBlock::new(dim, cn_vb).expect("fast ConvNeXtBlock");
        let cn_in = make(&[1, dim, 19], 31, 0.08);
        assert_close(
            &fast_cn.forward(&cn_in).expect("fast cn forward"),
            &ref_cn.forward(&cn_in).expect("ref cn forward"),
            "FastConvNeXtBlock",
            1e-5,
        );

        // 2. FastDecoderResidualUnit vs upstream DecoderResidualUnit (dim=16, dilation=3, len=19)
        let mut ru_t: HashMap<String, Tensor> = HashMap::new();
        ru_t.insert("act1.alpha".into(), make(&[dim], 37, 0.05));
        ru_t.insert("act1.beta".into(), make(&[dim], 41, 0.05));
        ru_t.insert("conv1.conv.weight".into(), make(&[dim, dim, 7], 43, 0.03));
        ru_t.insert("conv1.conv.bias".into(), make(&[dim], 47, 0.01));
        ru_t.insert("act2.alpha".into(), make(&[dim], 53, 0.05));
        ru_t.insert("act2.beta".into(), make(&[dim], 59, 0.05));
        ru_t.insert("conv2.conv.weight".into(), make(&[dim, dim, 1], 61, 0.04));
        ru_t.insert("conv2.conv.bias".into(), make(&[dim], 67, 0.01));
        let ru_vb = VarBuilder::from_tensors(ru_t, DType::F32, &dev);
        let ref_ru = DecoderResidualUnit::new(dim, 3, ru_vb.clone()).expect("ref DecoderResidualUnit");
        let fast_ru = FastDecoderResidualUnit::new(dim, 3, ru_vb).expect("fast DecoderResidualUnit");
        let ru_in = make(&[1, dim, 19], 71, 0.06);
        assert_close(
            &fast_ru.forward(&ru_in).expect("fast ru forward"),
            &ref_ru.forward(&ru_in).expect("ref ru forward"),
            "FastDecoderResidualUnit",
            1e-5,
        );

        // 3. FastDecoderTransformer vs upstream TokenizerV2DecoderTransformer (sliding_window=6, seq_len=15)
        let tr_cfg = TokenizerV2DecoderConfig {
            attention_bias: false,
            latent_dim: 16,
            codebook_dim: 16,
            codebook_size: 16,
            decoder_dim: 32,
            hidden_size: 16,
            intermediate_size: 32,
            layer_scale_initial_scale: 0.01,
            max_position_embeddings: 256,
            head_dim: Some(8),
            num_attention_heads: 2,
            num_hidden_layers: 2,
            num_key_value_heads: 2,
            num_quantizers: 4,
            rms_norm_eps: 1e-5,
            rope_theta: 10000.0,
            sliding_window: 6,
            upsample_rates: vec![4, 3],
            upsampling_ratios: vec![2, 2],
            ..Default::default()
        };
        let mut tr_t: HashMap<String, Tensor> = HashMap::new();
        let insert_transformer = |t: &mut HashMap<String, Tensor>, prefix: &str, cfg: &TokenizerV2DecoderConfig| {
            let p = |k: &str| if prefix.is_empty() { k.to_string() } else { format!("{prefix}.{k}") };
            t.insert(p("input_proj.weight"), make(&[cfg.hidden_size, cfg.latent_dim], 101, 0.03));
            t.insert(p("input_proj.bias"), make(&[cfg.hidden_size], 103, 0.01));
            t.insert(p("output_proj.weight"), make(&[cfg.latent_dim, cfg.hidden_size], 107, 0.03));
            t.insert(p("output_proj.bias"), make(&[cfg.latent_dim], 109, 0.01));
            t.insert(p("norm.weight"), make(&[cfg.hidden_size], 113, 0.05));
            for i in 0..cfg.num_hidden_layers {
                let s = 127 + (i as u32) * 41;
                let lp = p(&format!("layers.{i}"));
                t.insert(format!("{lp}.input_layernorm.weight"), make(&[cfg.hidden_size], s, 0.05));
                t.insert(format!("{lp}.post_attention_layernorm.weight"), make(&[cfg.hidden_size], s + 1, 0.05));
                t.insert(format!("{lp}.self_attn_layer_scale.scale"), make(&[cfg.hidden_size], s + 2, 0.02));
                t.insert(format!("{lp}.mlp_layer_scale.scale"), make(&[cfg.hidden_size], s + 3, 0.02));
                let qd = cfg.num_attention_heads * cfg.head_dim.unwrap();
                let kvd = cfg.num_key_value_heads * cfg.head_dim.unwrap();
                t.insert(format!("{lp}.self_attn.q_proj.weight"), make(&[qd, cfg.hidden_size], s + 5, 0.03));
                t.insert(format!("{lp}.self_attn.k_proj.weight"), make(&[kvd, cfg.hidden_size], s + 7, 0.03));
                t.insert(format!("{lp}.self_attn.v_proj.weight"), make(&[kvd, cfg.hidden_size], s + 11, 0.03));
                t.insert(format!("{lp}.self_attn.o_proj.weight"), make(&[cfg.hidden_size, qd], s + 13, 0.03));
                t.insert(format!("{lp}.mlp.gate_proj.weight"), make(&[cfg.intermediate_size, cfg.hidden_size], s + 17, 0.03));
                t.insert(format!("{lp}.mlp.up_proj.weight"), make(&[cfg.intermediate_size, cfg.hidden_size], s + 19, 0.03));
                t.insert(format!("{lp}.mlp.down_proj.weight"), make(&[cfg.hidden_size, cfg.intermediate_size], s + 23, 0.03));
            }
        };
        insert_transformer(&mut tr_t, "", &tr_cfg);
        let tr_vb = VarBuilder::from_tensors(tr_t, DType::F32, &dev);
        let ref_tr = TokenizerV2DecoderTransformer::new(&tr_cfg, false, tr_vb.clone()).expect("ref transformer");
        let fast_tr = FastDecoderTransformer::new(&tr_cfg, tr_vb).expect("fast transformer");
        let tr_in = make(&[1, 15, tr_cfg.latent_dim], 211, 0.08);
        assert_close(
            &fast_tr.forward(&tr_in).expect("fast tr forward"),
            &ref_tr.forward(&tr_in).expect("ref tr forward"),
            "FastDecoderTransformer",
            1e-5,
        );

        // 4. Full FastAudioDecoder stateful streaming equivalence (3 + 4 + 5 + 1 = 13 frames vs single-shot)
        let mut dec_cfg = tr_cfg;
        dec_cfg.sliding_window = 5;
        let tok_cfg = TokenizerV2Config {
            decode_upsample_rate: 48,
            decoder_config: dec_cfg.clone(),
            ..Default::default()
        };
        let mut dt: HashMap<String, Tensor> = HashMap::new();
        let insert_vq = |t: &mut HashMap<String, Tensor>, prefix: &str, n_layers: usize, seed: u32| {
            t.insert(format!("{prefix}.input_proj.weight"), make(&[8, 16, 1], seed, 0.03));
            t.insert(format!("{prefix}.output_proj.weight"), make(&[16, 8, 1], seed + 1, 0.03));
            for i in 0..n_layers {
                let lp = format!("{prefix}.vq.layers.{i}");
                let s = seed + 10 + (i as u32) * 7;
                t.insert(format!("{lp}.project_in.weight"), make(&[8, 8], s, 0.03));
                t.insert(format!("{lp}.project_out.weight"), make(&[8, 8], s + 1, 0.03));
                t.insert(format!("{lp}._codebook.cluster_usage"), Tensor::ones(&[16], DType::F32, &dev).unwrap());
                t.insert(format!("{lp}._codebook.embedding_sum"), make(&[16, 8], s + 2, 0.06));
            }
        };
        insert_vq(&mut dt, "decoder.quantizer.rvq_first", 1, 301);
        insert_vq(&mut dt, "decoder.quantizer.rvq_rest", 3, 353);
        dt.insert("decoder.pre_conv.conv.weight".into(), make(&[16, 16, 3], 401, 0.03));
        dt.insert("decoder.pre_conv.conv.bias".into(), make(&[16], 409, 0.01));
        insert_transformer(&mut dt, "decoder.pre_transformer", &dec_cfg);
        for (i, &factor) in dec_cfg.upsampling_ratios.iter().enumerate() {
            let s = 457 + (i as u32) * 31;
            dt.insert(format!("decoder.upsample.{i}.0.conv.weight"), make(&[16, 16, factor], s, 0.03));
            dt.insert(format!("decoder.upsample.{i}.0.conv.bias"), make(&[16], s + 1, 0.01));
            let cp = format!("decoder.upsample.{i}.1");
            dt.insert(format!("{cp}.dwconv.conv.weight"), make(&[16, 1, 7], s + 2, 0.04));
            dt.insert(format!("{cp}.dwconv.conv.bias"), make(&[16], s + 3, 0.01));
            dt.insert(format!("{cp}.norm.weight"), make(&[16], s + 4, 0.04));
            dt.insert(format!("{cp}.norm.bias"), make(&[16], s + 5, 0.01));
            dt.insert(format!("{cp}.pwconv1.weight"), make(&[64, 16], s + 6, 0.03));
            dt.insert(format!("{cp}.pwconv1.bias"), make(&[64], s + 7, 0.01));
            dt.insert(format!("{cp}.pwconv2.weight"), make(&[16, 64], s + 8, 0.03));
            dt.insert(format!("{cp}.pwconv2.bias"), make(&[16], s + 9, 0.01));
            dt.insert(format!("{cp}.gamma"), make(&[16], s + 10, 0.02));
        }
        dt.insert("decoder.decoder.0.conv.weight".into(), make(&[32, 16, 7], 541, 0.03));
        dt.insert("decoder.decoder.0.conv.bias".into(), make(&[32], 547, 0.01));
        let mut cur_dim = dec_cfg.decoder_dim;
        for (i, &rate) in dec_cfg.upsample_rates.iter().enumerate() {
            let next_dim = cur_dim / 2;
            let bp = format!("decoder.decoder.{}", i + 1);
            let s = 563 + (i as u32) * 53;
            dt.insert(format!("{bp}.block.0.alpha"), make(&[cur_dim], s, 0.05));
            dt.insert(format!("{bp}.block.0.beta"), make(&[cur_dim], s + 1, 0.05));
            dt.insert(format!("{bp}.block.1.conv.weight"), make(&[cur_dim, next_dim, 2 * rate], s + 2, 0.03));
            dt.insert(format!("{bp}.block.1.conv.bias"), make(&[next_dim], s + 3, 0.01));
            for j in 0..3 {
                let rp = format!("{bp}.block.{}", j + 2);
                let rs = s + 11 + (j as u32) * 13;
                dt.insert(format!("{rp}.act1.alpha"), make(&[next_dim], rs, 0.05));
                dt.insert(format!("{rp}.act1.beta"), make(&[next_dim], rs + 1, 0.05));
                dt.insert(format!("{rp}.conv1.conv.weight"), make(&[next_dim, next_dim, 7], rs + 2, 0.03));
                dt.insert(format!("{rp}.conv1.conv.bias"), make(&[next_dim], rs + 3, 0.01));
                dt.insert(format!("{rp}.act2.alpha"), make(&[next_dim], rs + 4, 0.05));
                dt.insert(format!("{rp}.act2.beta"), make(&[next_dim], rs + 5, 0.05));
                dt.insert(format!("{rp}.conv2.conv.weight"), make(&[next_dim, next_dim, 1], rs + 6, 0.03));
                dt.insert(format!("{rp}.conv2.conv.bias"), make(&[next_dim], rs + 7, 0.01));
            }
            cur_dim = next_dim;
        }
        let out_idx = dec_cfg.upsample_rates.len() + 1;
        dt.insert(format!("decoder.decoder.{out_idx}.alpha"), make(&[cur_dim], 701, 0.05));
        dt.insert(format!("decoder.decoder.{out_idx}.beta"), make(&[cur_dim], 709, 0.05));
        dt.insert(format!("decoder.decoder.{}.conv.weight", out_idx + 1), make(&[1, cur_dim, 7], 719, 0.04));
        dt.insert(format!("decoder.decoder.{}.conv.bias", out_idx + 1), make(&[1], 727, 0.01));

        let dec_vb = VarBuilder::from_tensors(dt, DType::F32, &dev);
        let fast_dec = FastAudioDecoder::new(tok_cfg, dec_vb).expect("FastAudioDecoder");
        let code_vals: Vec<u32> = (0..(13 * 4)).map(|i| ((i * 5 + 3) % 16) as u32).collect();
        let full_codes = Tensor::from_vec(code_vals, (1, 13, 4), &dev).unwrap();
        let full_wav = fast_dec.decode(&full_codes).expect("single-shot decode");
        assert_eq!(full_wav.dims(), &[1, 13 * 48]);

        let mut st = fast_dec.new_stream_state();
        let mut chunks = Vec::new();
        let mut off = 0usize;
        for len in [3usize, 4, 5, 1] {
            let sub = full_codes.narrow(1, off, len).unwrap();
            off += len;
            chunks.push(fast_dec.streaming_step(&sub, &mut st).expect("streaming_step"));
        }
        let refs: Vec<&Tensor> = chunks.iter().collect();
        let streamed_wav = Tensor::cat(&refs, 1).expect("cat streamed wav");
        assert_eq!(streamed_wav.dims(), &[1, 624]);
        assert_close(
            &streamed_wav,
            &full_wav,
            "FastAudioDecoder streaming_step vs decode",
            1e-4,
        );
    }

    #[test]
    fn tts_speak_cancel_race_never_clears_new_turn_in_flight() {
        use std::sync::atomic::Ordering;
        use super::super::types::{
            CURRENT_TTS_TURN, TTS_SYNTH_IN_FLIGHT, dec_tts_synth_in_flight_for_turn,
        };

        let prev_turn = CURRENT_TTS_TURN.load(Ordering::SeqCst);
        let prev_inflight = TTS_SYNTH_IN_FLIGHT.load(Ordering::SeqCst);

        CURRENT_TTS_TURN.store(200, Ordering::SeqCst);
        TTS_SYNTH_IN_FLIGHT.store(1, Ordering::SeqCst);
        // Cancelled old turn (199) finishing late must NOT decrement turn 200's in-flight counter
        dec_tts_synth_in_flight_for_turn(199);
        assert_eq!(TTS_SYNTH_IN_FLIGHT.load(Ordering::SeqCst), 1);
        // Current turn (200) finishing DOES decrement cleanly
        dec_tts_synth_in_flight_for_turn(200);
        assert_eq!(TTS_SYNTH_IN_FLIGHT.load(Ordering::SeqCst), 0);

        CURRENT_TTS_TURN.store(prev_turn, Ordering::SeqCst);
        TTS_SYNTH_IN_FLIGHT.store(prev_inflight, Ordering::SeqCst);
    }
}
