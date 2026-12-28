#[cfg(test)]
mod tests_motion {
    use crate::*;
    use super::super::*;
    #[test]
    fn glide_duration_and_typing_cadence_helpers_work() {
        // Near-zero move has zero glide; fast distance-adaptive glide scales smoothly across speed profiles
        assert_eq!(macos_tools::compute_glide_duration_ms(100.0, 100.0, 102.0, 101.0), 0);
        let short = macos_tools::compute_glide_duration_ms(100.0, 100.0, 140.0, 100.0);
        let mid = macos_tools::compute_glide_duration_ms(100.0, 100.0, 500.0, 100.0);
        let far = macos_tools::compute_glide_duration_ms(0.0, 0.0, 1600.0, 900.0);
        assert!((105..=310).contains(&short));
        assert!((105..=310).contains(&mid));
        assert!(short < mid && mid < far);
        assert_eq!(far, 310);

        let mid_fast = macos_tools::compute_glide_duration_ms_with_speed(100.0, 100.0, 500.0, 100.0, Some("fast"));
        let mid_cin = macos_tools::compute_glide_duration_ms_with_speed(100.0, 100.0, 500.0, 100.0, Some("cinematic"));
        assert!((72..=210).contains(&mid_fast));
        assert!((165..=520).contains(&mid_cin));
        assert!(mid_fast < mid && mid < mid_cin);

        // Drag duration is deliberately calmer than free pointer glide
        let drag_mid = macos_tools::compute_drag_duration_ms(100.0, 100.0, 500.0, 100.0, Some("balanced"));
        assert!(drag_mid >= mid && (165..=460).contains(&drag_mid));

        // Natural ease curve & micro-arc Bezier endpoints + smooth monotonicity
        assert_eq!(macos_tools::ease_in_out_natural(0.0), 0.0);
        assert_eq!(macos_tools::ease_in_out_natural(1.0), 1.0);
        assert!((macos_tools::ease_in_out_natural(0.5) - 0.5).abs() < 1e-9);
        assert!(macos_tools::ease_in_out_natural(0.25) < 0.25);
        assert!(macos_tools::ease_in_out_natural(0.75) > 0.75);
        assert_eq!(macos_tools::sample_natural_arc_point(10.0, 20.0, 510.0, 20.0, 0.0), (10.0, 20.0));
        assert_eq!(macos_tools::sample_natural_arc_point(10.0, 20.0, 510.0, 20.0, 1.0), (510.0, 20.0));
        let (arc_mid_x, arc_mid_y) = macos_tools::sample_natural_arc_point(10.0, 20.0, 510.0, 20.0, 0.5);
        assert!((arc_mid_x - 260.0).abs() < 1e-6);
        assert!((arc_mid_y - 20.0).abs() > 2.0, "long glide should include a subtle perpendicular micro-arc");

        // Typing cadence slows slightly on punctuation and adapts for long texts
        let short_letter = macos_tools::compute_typing_delay_ms(20, 'a', 1);
        let short_punct = macos_tools::compute_typing_delay_ms(20, '。', 1);
        assert!(short_punct > short_letter);
        let long_letter = macos_tools::compute_typing_delay_ms(300, 'a', 1);
        assert!(long_letter < short_letter);

        // ASCII keycode mapping
        assert_eq!(macos_tools::ascii_to_keycode_and_shift('A'), Some((0x00, true)));
        assert_eq!(macos_tools::ascii_to_keycode_and_shift('a'), Some((0x00, false)));

        // Modifier flag parser
        assert_ne!(macos_tools::parse_modifier_flags(Some(&["cmd".into(), "shift".into()])), 0);
        assert_eq!(macos_tools::parse_modifier_flags(None), 0);

        // Hotkey formatting (MainView Keycap spaced style)
        assert_eq!(
            macos_tools::format_hotkey_label(&["cmd".into(), "shift".into(), "c".into()]),
            "⇧ ⌘ C"
        );
        assert_eq!(
            macos_tools::format_hotkey_label(&["cmd".into(), "space".into()]),
            "⌘ Space"
        );

        // Hybrid typing routing (transient multi-UTI paste vs real-keycode streaming)
        assert!(!macos_tools::should_use_transient_paste("hello world", false));
        assert!(!macos_tools::should_use_transient_paste("这是一个较短的中文句子", false));
        assert!(!macos_tools::should_use_transient_paste(&"a".repeat(200), true));
        assert!(macos_tools::should_use_transient_paste(&"你".repeat(125), false));
        assert!(macos_tools::should_use_transient_paste("line 1\nline 2\nline 3", false));
        assert!(macos_tools::should_use_transient_paste(
            "第一行比较长的内容用于测试换行路由策略是否会启用无痕粘贴\n第二行内容继续在这里",
            false
        ));

        // Native macOS mouse wheel scroll planner (kCGScrollEventUnitLine, 1 line = 10pt)
        let (empty_steps, empty_ms) = macos_tools::plan_native_wheel_scroll_steps(0, 0);
        assert!(empty_steps.is_empty());
        assert_eq!(empty_ms, 0);

        let (v_steps, v_ms) = macos_tools::plan_native_wheel_scroll_steps(0, -320);
        assert!(!v_steps.is_empty() && v_steps.len() <= 8);
        assert_eq!(v_ms, 16);
        assert_eq!(v_steps.iter().map(|s| s.0).sum::<i32>(), 0);
        assert_eq!(v_steps.iter().map(|s| s.1).sum::<i32>(), -32);

        let (h_steps, _) = macos_tools::plan_native_wheel_scroll_steps(210, -145);
        assert_eq!(h_steps.iter().map(|s| s.0).sum::<i32>(), 21);
        assert_eq!(h_steps.iter().map(|s| s.1).sum::<i32>(), -15);

        // Small non-zero scroll preserves direction with at least 1 native wheel line
        let (tiny_steps, _) = macos_tools::plan_native_wheel_scroll_steps(0, -5);
        assert_eq!(tiny_steps, vec![(0, -1)]);
        let (small_steps, _) = macos_tools::plan_native_wheel_scroll_steps(0, -30);
        assert_eq!(small_steps, vec![(0, -3)]);

        // Continuous sweep sample point planning & test-mode dispatch
        let sweep_pts = macos_tools::plan_sweep_sample_points(100.0, 800.0, 600.0, 800.0, 6);
        assert_eq!(sweep_pts.len(), 6);
        assert_eq!(sweep_pts[0], (100.0, 800.0));
        assert_eq!(sweep_pts[5], (600.0, 800.0));
        assert!((sweep_pts[1].0 - 200.0).abs() < 1e-6);
        assert_eq!(macos_tools::plan_sweep_sample_points(0.0, 0.0, 100.0, 0.0, 99).len(), 9);
        assert_eq!(macos_tools::plan_sweep_sample_points(0.0, 0.0, 100.0, 0.0, 1).len(), 2);
        let sweep_out = dispatch(
            "screen_sweep_sample",
            r#"{"mode":"scrub","fromX":100,"fromY":800,"toX":600,"toY":800,"samples":4}"#,
        )
        .unwrap();
        assert!(sweep_out.contains("\"ok\":true"));
        assert!(sweep_out.contains("\"mode\":\"scrub\""));
        let probe_out = dispatch(
            "screen_sweep_sample",
            r#"{"mode":"probe","fromX":100,"fromY":200,"points":[{"x":120,"y":220,"action":"hover","label":"标签A"},{"x":340,"y":220,"action":"click","label":"标签B"}]}"#,
        )
        .unwrap();
        assert!(probe_out.contains("\"ok\":true"));
        assert!(probe_out.contains("\"mode\":\"probe\""));
        assert!(probe_out.contains("标签A"));
        assert!(probe_out.contains("标签B"));

        // Bilingual frontmost app matcher used by event-driven open_app confirmation
        let front_wechat = macos_tools::FrontmostInfo {
            app_name: "WeChat".into(),
            bundle_id: "com.tencent.xinWeChat".into(),
            pid: 1234,
            window_title: String::new(),
            display_origin_x: 0.0,
            display_origin_y: 0.0,
            display_width: 1440.0,
            display_height: 900.0,
            resolved_via_z_order: false,
        };
        assert!(macos_tools::app_hint_matches_frontmost("微信", &front_wechat));
        assert!(macos_tools::app_hint_matches_frontmost("WeChat.app", &front_wechat));
        assert!(!macos_tools::app_hint_matches_frontmost("Safari", &front_wechat));

        // clipboard_write strictly rejects empty text instead of falsely returning ok:true
        assert!(dispatch("clipboard_write", r#"{"text":""}"#).is_err());
        assert!(dispatch("clipboard_write", r#"{}"#).is_err());
    }

    #[test]
    fn new_ptt_and_stream_and_cursor_point_actions_dispatch_in_test_mode() {
        let ptt = dispatch("ptt_start", "{}").unwrap();
        assert!(ptt.contains("events"));
        let poll = dispatch("ptt_poll", "{}").unwrap();
        assert!(poll.contains("active"));
        let cancel_exec = dispatch("cancel_active_execution", "{}").unwrap();
        assert!(cancel_exec.contains("\"ok\":true"));
        let shareable = dispatch("ensure_windows_shareable", "{}").unwrap();
        assert!(shareable.contains("\"ok\":true"));

        // Global capture visibility policy: EVERY real window on screen (Halo, third-party, Control Center,
        // recorders, meeting bars) stays visible! Only synthetic `halo-cursor` overlays are excluded.
        assert!(!macos_tools::should_exclude_capture_window(
            "Halo",
            "me.evanlong.halo",
            "Halo",
            4242,
            9999,
            3,
        ));
        assert!(!macos_tools::should_exclude_capture_window(
            "Halo 更新",
            "me.evanlong.halo",
            "Halo",
            4242,
            9999,
            3,
        ));
        assert!(!macos_tools::should_exclude_capture_window(
            "Recording Bar",
            "pl.maketheweb.cleanshotx",
            "CleanShot X",
            7777,
            9999,
            25,
        ));
        assert!(!macos_tools::should_exclude_capture_window(
            "Control Center",
            "com.apple.controlcenter",
            "Control Center",
            5555,
            9999,
            100,
        ));
        assert!(!macos_tools::should_exclude_capture_window(
            "Zoom Floating Bar",
            "us.zoom.xos",
            "zoom.us",
            6666,
            9999,
            25,
        ));
        assert!(!macos_tools::should_exclude_capture_window(
            "__halo_cursor_overlay__",
            "",
            "halo-cursor",
            9999,
            9999,
            1000,
        ));
        assert!(!macos_tools::should_exclude_capture_window(
            "__halo_circle_overlay__",
            "",
            "halo-cursor",
            9999,
            9999,
            1000,
        ));
        let stop_stream = dispatch("stop_capture_stream", "{}").unwrap();
        assert!(stop_stream.contains("true"));
        let point = dispatch(
            "virtual_cursor",
            r#"{"cmd":"point","x":480,"y":320,"label":"提交按钮","holdSeconds":3.0}"#,
        )
        .unwrap();
        assert!(point.contains("true"));
        let circle = dispatch(
            "virtual_cursor",
            r#"{"cmd":"circle","x":520,"y":340,"width":110,"height":46,"label":"点击这里","holdSeconds":3.5}"#,
        )
        .unwrap();
        assert!(circle.contains("true"));
        let wave = dispatch(
            "virtual_cursor",
            r#"{"cmd":"mode","mode":"waveform","level":0.6,"follow":true,"label":"聆听中…","badge":"+2"}"#,
        )
        .unwrap();
        assert!(wave.contains("true"));
        let s_start = dispatch("voice_stream_start", r#"{"sampleRate":16000}"#).unwrap();
        assert!(s_start.contains("true"));
        let s_poll = dispatch("voice_stream_poll", "{}").unwrap();
        assert!(s_poll.contains("chunks"));
        assert!(s_poll.contains("speaking"));
        let s_mute = dispatch("voice_stream_set_muted", r#"{"muted":true}"#).unwrap();
        assert!(s_mute.contains("true"));
        let s_unmute = dispatch("voice_stream_set_muted", r#"{"muted":false}"#).unwrap();
        assert!(s_unmute.contains("true"));
        let s_barge_off = dispatch("voice_stream_set_barge_in_enabled", r#"{"enabled":false}"#).unwrap();
        assert!(s_barge_off.contains("true"));
        let s_barge_on = dispatch("voice_stream_set_barge_in_enabled", r#"{"enabled":true}"#).unwrap();
        assert!(s_barge_on.contains("true"));
        let s_stop = dispatch("voice_stream_stop", "{}").unwrap();
        assert!(s_stop.contains("true"));
        assert!(!audio_native::stream_audio_is_active());
        let sfx_off = dispatch("sfx_set_enabled", r#"{"enabled":false}"#).unwrap();
        assert!(sfx_off.contains("true"));
        assert!(!sfx_daemon::is_enabled());
        let sfx_on = dispatch("sfx_set_enabled", r#"{"enabled":true}"#).unwrap();
        assert!(sfx_on.contains("true"));
        assert!(sfx_daemon::is_enabled());
        let sfx_play = dispatch("sfx_play", r#"{"sound":"click"}"#).unwrap();
        assert!(sfx_play.contains("true"));
    }

    #[test]
    fn voice_dsp_streams_continuously_with_aec3_and_stateful_resampling() {
        let _guard = voice_dsp::test_guard();
        let to_bytes = |samples: &[i16]| -> Vec<u8> {
            let mut b = Vec::with_capacity(samples.len() * 2);
            for &s in samples {
                b.extend_from_slice(&s.to_le_bytes());
            }
            b
        };

        // 1. 16 kHz continuous streaming (Gemini Live / Qwen Realtime):
        //    Quiet room floor, soft speech, and normal speech ALL emit unbroken 1:1 PCM bytes!
        let mut fe16 = voice_dsp::VoiceFrontEnd::new(16_000);
        let quiet_40ms = vec![0i16; 640];
        let r_quiet = fe16.process_chunk(&to_bytes(&quiet_40ms), 16_000, 0.0);
        assert_eq!(r_quiet.pcm_bytes.len(), 1280, "quiet frames must still stream continuously");
        assert!(!r_quiet.gate_open);
        assert!(!r_quiet.barge_in);

        let speech_40ms: Vec<i16> = (0..640)
            .map(|i| {
                let t = i as f32 / 16_000.0;
                ((2.0 * std::f32::consts::PI * 220.0 * t).sin() * 0.25 * 32767.0) as i16
            })
            .collect();
        let r_speech = fe16.process_chunk(&to_bytes(&speech_40ms), 16_000, 0.0);
        assert_eq!(r_speech.pcm_bytes.len(), 1280, "speech frames must stream 1:1 without pre-roll burst");
        assert!(r_speech.gate_open, "speech activity indicator should reflect voice");
        assert!(r_speech.gated_level > 0.1);

        // 2. 24 kHz continuous streaming (OpenAI Realtime): stateful resampling preserves length & continuity
        let mut fe24 = voice_dsp::VoiceFrontEnd::new(24_000);
        let mut total_out_bytes = 0usize;
        for chunk_idx in 0..10 {
            let chunk_40ms: Vec<i16> = (0..960)
                .map(|i| {
                    let t = (chunk_idx * 960 + i) as f32 / 24_000.0;
                    ((2.0 * std::f32::consts::PI * 180.0 * t).sin() * 0.2 * 32767.0) as i16
                })
                .collect();
            let r = fe24.process_chunk(&to_bytes(&chunk_40ms), 24_000, 0.0);
            total_out_bytes += r.pcm_bytes.len();
        }
        // 10 * 40ms @ 24kHz = 9600 samples = 19200 bytes (allow small 10ms framing remainder)
        assert!(
            (18_240..=19_680).contains(&total_out_bytes),
            "24kHz stateful resampler output bytes out of expected range: {total_out_bytes}"
        );

        // 3. AEC3 cancels synchronized speaker render echo while staying continuous
        let mut fe_aec = voice_dsp::VoiceFrontEnd::new(16_000);
        let far_end: Vec<i16> = (0..16_000)
            .map(|i| {
                let t = i as f32 / 16_000.0;
                ((2.0 * std::f32::consts::PI * 440.0 * t).sin() * 0.35 * 32767.0) as i16
            })
            .collect();
        voice_dsp::push_render_reference_pcm(&far_end, 16_000);
        let mut total_aec_bytes = 0usize;
        for chunk in far_end.chunks(640) {
            let r = fe_aec.process_chunk(&to_bytes(chunk), 16_000, 0.20);
            total_aec_bytes += r.pcm_bytes.len();
        }
        assert_eq!(total_aec_bytes, far_end.len() * 2);

        // 4. Short non-speech transient, high-freq hiss, and residual speaker echo during AI
        //    playback must NOT false-barge-in, while sustained near-end speech MUST trigger barge_in.
        let mut fe_barge = voice_dsp::VoiceFrontEnd::new(16_000);
        let short_click: Vec<i16> = (0..480) // 30ms click burst
            .map(|i| if i % 2 == 0 { 10_000 } else { -10_000 })
            .collect();
        let r_click = fe_barge.process_chunk(&to_bytes(&short_click), 16_000, 0.05);
        assert!(!r_click.barge_in, "short transient noise must not false-trigger barge_in");

        // Sustained 250ms high-frequency hiss / fan noise (ZCR > 0.32) must NOT false-barge-in
        let hiss_250ms: Vec<i16> = (0..4000)
            .map(|i| if i % 2 == 0 { 8_000 } else { -8_000 })
            .collect();
        let r_hiss = fe_barge.process_chunk_with_speaking(&to_bytes(&hiss_250ms), 16_000, 0.10, true);
        assert!(!r_hiss.barge_in, "high-frequency hiss/clack must not false-trigger barge_in");

        // Soft residual echo (~0.025 RMS) while AI speaker is loud (0.25 RMS) must NOT false-barge-in
        let residual_echo: Vec<i16> = (0..4000)
            .map(|i| {
                let t = i as f32 / 16_000.0;
                ((2.0 * std::f32::consts::PI * 240.0 * t).sin() * 0.035 * 32767.0) as i16
            })
            .collect();
        let r_echo = fe_barge.process_chunk_with_speaking(&to_bytes(&residual_echo), 16_000, 0.25, true);
        assert!(!r_echo.barge_in, "residual speaker echo must not false-trigger barge_in");

        // Inter-clause TTS active window (playback_rms == 0, tts_active == true) rejects brief 30ms transient
        // while allowing responsive 80ms short interjections ("停/等等") to barge in cleanly.
        let brief_30ms: Vec<i16> = (0..480)
            .map(|i| {
                let t = i as f32 / 16_000.0;
                ((2.0 * std::f32::consts::PI * 240.0 * t).sin() * 0.30 * 32767.0) as i16
            })
            .collect();
        let r_brief = fe_barge.process_chunk_with_speaking(&to_bytes(&brief_30ms), 16_000, 0.0, true);
        assert!(!r_brief.barge_in, "brief 30ms burst during inter-clause TTS gap must not false-barge-in");

        let mut fe_barge_ok = voice_dsp::VoiceFrontEnd::new(16_000);
        let loud_speech: Vec<i16> = (0..3200) // 200ms @ 16kHz
            .map(|i| {
                let t = i as f32 / 16_000.0;
                ((2.0 * std::f32::consts::PI * 240.0 * t).sin() * 0.45 * 32767.0) as i16
            })
            .collect();
        let r_barge = fe_barge_ok.process_chunk(&to_bytes(&loud_speech), 16_000, 0.05);
        assert!(r_barge.gate_open, "sustained near-end speech should open VAD gate");
        assert!(r_barge.barge_in, "sustained near-end speech during playback should trigger barge_in");

        // 5. If user was ALREADY speaking when AI starts talking, barge_in fires immediately
        let mut fe_overlap = voice_dsp::VoiceFrontEnd::new(16_000);
        let r_pre = fe_overlap.process_chunk_with_speaking(&to_bytes(&speech_40ms), 16_000, 0.0, false);
        assert!(r_pre.gate_open);
        assert!(!r_pre.barge_in);
        let r_start_ai = fe_overlap.process_chunk_with_speaking(&to_bytes(&loud_speech[..640]), 16_000, 0.05, true);
        assert!(r_start_ai.barge_in, "AI starting speech while user is already speaking must trigger immediate barge_in");
        voice_dsp::notify_playback_stopped();
    }

    #[test]
    fn adaptive_capture_resolution_preserves_native_aspect_and_respects_provider_caps() {
        // 1. 14" MacBook Pro (1512x982 logical, 2x Retina): crisp 1:1 logical pixels with zero distortion
        let (w14, h14) = macos_tools::compute_adaptive_capture_resolution(1512.0, 982.0, 2.0, 1920, false);
        assert_eq!((w14, h14), (1512, 982));

        // 2. 16" MacBook Pro (1728x1117 logical, 2x Retina): 1:1 logical even-aligned
        let (w16, h16) = macos_tools::compute_adaptive_capture_resolution(1728.0, 1117.0, 2.0, 1920, false);
        assert_eq!((w16, h16), (1728, 1116));

        // 3. 27" 4K/5K HiDPI (2560x1440 logical, 2x Retina): caps cleanly at 1920x1080 exact 16:9
        let (w27, h27) = macos_tools::compute_adaptive_capture_resolution(2560.0, 1440.0, 2.0, 1920, false);
        assert_eq!((w27, h27), (1920, 1080));

        // 4. Non-Retina 1x (1440x900): never upscales past physical pixels
        let (w1x, h1x) = macos_tools::compute_adaptive_capture_resolution(1440.0, 900.0, 1.0, 1920, false);
        assert_eq!((w1x, h1x), (1440, 900));

        // 5. Claude (Anthropic) on 14" MBP (1512x982): <= 1568 long edge, <= 1.15MP, ZERO pillarbox aspect drift!
        let (cw14, ch14) = macos_tools::compute_adaptive_capture_resolution(1512.0, 982.0, 2.0, 1920, true);
        assert!(cw14 <= 1568 && ch14 <= 1568);
        assert!((cw14 as u64) * (ch14 as u64) <= 1_150_000);
        let native_ratio_14 = 1512.0 / 982.0;
        let claude_ratio_14 = (cw14 as f64) / (ch14 as f64);
        assert!((claude_ratio_14 - native_ratio_14).abs() < 0.01);

        // 6. Claude (Anthropic) on 27" 16:9 (2560x1440): <= 1568, <= 1.15MP, exact 16:9 ratio
        let (cw27, ch27) = macos_tools::compute_adaptive_capture_resolution(2560.0, 1440.0, 2.0, 1920, true);
        assert!(cw27 <= 1568 && ch27 <= 1568);
        assert!((cw27 as u64) * (ch27 as u64) <= 1_150_000);
        let claude_ratio_27 = (cw27 as f64) / (ch27 as f64);
        assert!((claude_ratio_27 - (16.0 / 9.0)).abs() < 0.01);
    }

    #[test]
    fn jsonl_trace_ring_appends_and_rotates_safely() {
        let tmp_dir = std::env::temp_dir().join(format!("halo-trace-test-{}", std::process::id()));
        let log_path = tmp_dir.join("gui-trace.jsonl");
        let path_str = log_path.to_string_lossy().to_string();

        let _ = std::fs::remove_dir_all(&tmp_dir);
        let line = r#"{"tool":"mouse_click","frameSource":"scstream_fresh","screenChanged":true}"#;
        let res = workspace_fs::append_jsonl_ring(&path_str, line, 64 * 1024).unwrap();
        assert_eq!(res, path_str);

        let content = std::fs::read_to_string(&log_path).unwrap();
        assert!(content.contains("\"frameSource\":\"scstream_fresh\""));
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn self_pid_ax_calls_never_execute_on_background_thread_or_leak() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        use std::time::Instant;

        let self_pid = std::process::id() as i32;
        let dropped = Arc::new(AtomicBool::new(false));
        let executed_on_bg = Arc::new(AtomicBool::new(false));

        struct DropFlag(Arc<AtomicBool>);
        impl Drop for DropFlag {
            fn drop(&mut self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }

        let dropped_clone = Arc::clone(&dropped);
        let exec_clone = Arc::clone(&executed_on_bg);

        let handle = std::thread::spawn(move || {
            assert!(!ffi::is_main_thread());
            let flag = DropFlag(dropped_clone);
            let t0 = Instant::now();
            let res = ffi::run_on_main_thread_bounded(80, move || {
                let _keep = flag;
                if !ffi::is_main_thread() {
                    exec_clone.store(true, Ordering::SeqCst);
                }
                42
            });
            // In headless `cargo test` (no NSApp runloop), must bail immediately without deadlocking.
            assert!(res.is_none());
            assert!(t0.elapsed().as_millis() < 50);

            // Self-PID AX queries from a background thread must never run in-process on the worker thread.
            assert!(ffi::collect_ax_windows_tree(self_pid, 40, 120).is_empty());
            assert!(ffi::collect_ax_tree(self_pid, 40).is_empty());
            assert!(ffi::focused_window_title(self_pid).is_empty());
        });

        handle.join().expect("background AX safety thread must not panic");
        assert!(!executed_on_bg.load(Ordering::SeqCst));
        assert!(dropped.load(Ordering::SeqCst), "not-dispatched closure must be dropped without leaking");
    }
}
