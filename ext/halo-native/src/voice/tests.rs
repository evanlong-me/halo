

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
}
