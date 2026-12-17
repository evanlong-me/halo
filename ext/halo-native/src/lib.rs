//! Native macOS system bridge for Halo (NSH mixed app).

mod audio_native;
mod cursor_daemon;
mod ffi;
mod mac_tools;
mod mcp_stdio;
mod permissions;
mod ptt_daemon;
mod sfx_daemon;
mod speaker_id;
mod voice;
mod voice_dsp;
mod workspace_fs;

use nsh_core::prelude::*;
use serde::Deserialize;

#[native_module("halo-native")]
fn native(registry: &mut Registry) {
    registry.module::<MacBridge>();
}

/// Native macOS automation, TCC permission, and system bridge.
#[module]
pub struct MacBridge;

#[module]
impl MacBridge {
    /// Executes a native macOS bridge action with a JSON payload and returns JSON.
    pub async fn call(action: String, payload: String) -> Result<String, String> {
        blocking(move || dispatch(&action, &payload))
            .await
            .map_err(|e| format!("Task join error: {e}"))?
    }
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CaptureArgs {
    max_width: Option<u32>,
    show_cursor: Option<bool>,
    cursor_only: Option<bool>,
    aspect_align: Option<bool>,
    quality: Option<f64>,
    use_stream_cache: Option<bool>,
    prev_frame_hash: Option<String>,
    skip_if_unchanged: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PttStartArgs {
    config: Option<ptt_daemon::PttHotkeyConfig>,
    ptt_enabled: Option<bool>,
    live_toggle_config: Option<ptt_daemon::PttHotkeyConfig>,
    live_toggle_enabled: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PttCaptureArgs {
    target: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StreamMicArgs {
    sample_rate: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StreamMicMuteArgs {
    muted: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SfxPlayArgs {
    sound: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SfxToggleArgs {
    enabled: bool,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct UiTreeArgs {
    max_nodes: Option<usize>,
    include_system_overlays: Option<bool>,
    target_app: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PermissionIdArgs {
    id: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SettingsUrlArgs {
    url: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TakeoverArgs {
    threshold_px: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeyboardTypeArgs {
    text: String,
    press_enter: Option<bool>,
    use_active_ime: Option<bool>,
    speed: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HotkeyArgs {
    keys: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShellArgs {
    command: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct OpenArgs {
    app: Option<String>,
    url: Option<String>,
    path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardWriteArgs {
    text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FsReadArgs {
    path: String,
    max_bytes: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FsWriteArgs {
    path: String,
    content: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DiscoverSkillsArgs {
    extra_dirs: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadSkillArgs {
    skill_md_path: String,
    relative_file: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpStdioCallArgs {
    config: mcp_stdio::McpStdioConfig,
    tool_name: String,
    arguments: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpStopArgs {
    id: String,
}

fn parse_or_default<T: for<'de> Deserialize<'de> + Default>(payload: &str) -> Result<T, String> {
    let trimmed = payload.trim();
    if trimmed.is_empty() || trimmed == "{}" {
        Ok(T::default())
    } else {
        serde_json::from_str(trimmed).map_err(|e| format!("Invalid JSON payload: {e}"))
    }
}

fn to_json<T: serde::Serialize>(val: &T) -> Result<String, String> {
    serde_json::to_string(val).map_err(|e| format!("JSON serialize error: {e}"))
}

pub fn dispatch(action: &str, payload: &str) -> Result<String, String> {
    match action {
        "runtime_identity" => to_json(&permissions::runtime_identity()),
        "check_permissions" => to_json(&permissions::check_all_permissions()),
        "request_permission" => {
            let args: PermissionIdArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let list = permissions::request_permission(&args.id)?;
            to_json(&list)
        }
        "request_all_core_permissions" => {
            let list = permissions::request_all_core_permissions()?;
            to_json(&list)
        }
        "open_system_settings" => {
            let args: SettingsUrlArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            permissions::open_system_settings(&args.url)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "reveal_app_in_finder" => {
            permissions::reveal_app_in_finder()?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "probe_screen_content" => to_json(&mac_tools::probe_screen_content()),
        "stop_capture_stream" => {
            mac_tools::stop_capture_stream();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "capture_screen" => {
            let args: CaptureArgs = parse_or_default(payload)?;
            let prev_hash = args
                .prev_frame_hash
                .as_deref()
                .and_then(|s| s.trim().parse::<u64>().ok());
            let res = mac_tools::capture_screen(
                args.max_width.unwrap_or(1280),
                args.show_cursor.unwrap_or(true),
                args.cursor_only.unwrap_or(false),
                args.aspect_align.unwrap_or(false),
                args.quality,
                args.use_stream_cache.unwrap_or(false),
                prev_hash,
                args.skip_if_unchanged.unwrap_or(false),
            )?;
            to_json(&res)
        }
        "get_frontmost_info" => to_json(&mac_tools::get_frontmost_info()),
        "get_ui_tree" => {
            let args: UiTreeArgs = parse_or_default(payload)?;
            to_json(&mac_tools::get_ui_tree(
                args.max_nodes.unwrap_or(100),
                args.include_system_overlays.unwrap_or(true),
                args.target_app.as_deref(),
            ))
        }
        "mouse_action" => {
            let args: mac_tools::MouseActionPayload =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let res = mac_tools::mouse_action(args)?;
            to_json(&res)
        }
        "check_human_takeover" => {
            let args: TakeoverArgs = parse_or_default(payload)?;
            to_json(&mac_tools::check_human_takeover(args.threshold_px.unwrap_or(65.0)))
        }
        "reset_cursor_tracking" => {
            mac_tools::reset_agent_cursor();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "keyboard_type" => {
            let args: KeyboardTypeArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            mac_tools::keyboard_type(
                &args.text,
                args.press_enter.unwrap_or(false),
                args.use_active_ime.unwrap_or(true),
                args.speed.as_deref(),
            )?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "keyboard_hotkey" => {
            let args: HotkeyArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            mac_tools::keyboard_hotkey(&args.keys)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "run_shell" => {
            let args: ShellArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let res = mac_tools::run_shell(
                &args.command,
                args.cwd.as_deref(),
                args.timeout_ms.unwrap_or(30_000),
            )?;
            to_json(&res)
        }
        "open_target" => {
            let args: OpenArgs = parse_or_default(payload)?;
            mac_tools::open_target(
                args.app.as_deref(),
                args.url.as_deref(),
                args.path.as_deref(),
            )?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "virtual_cursor" => {
            let args: cursor_daemon::VirtualCursorPayload =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            cursor_daemon::handle_payload(args)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_status" => to_json(&voice::get_status()),
        "voice_download" => {
            let args: voice::VoiceModelArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&voice::start_download(&args.model)?)
        }
        "voice_cancel_download" => {
            let args: voice::VoiceModelArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&voice::cancel_download(&args.model)?)
        }
        "voice_delete_model" => {
            let args: voice::VoiceModelArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&voice::delete_model(&args.model)?)
        }
        "voice_record_start" => {
            voice::record_start()?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_record_cancel" => {
            voice::record_cancel()?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_record_stop" => to_json(&voice::record_stop_and_transcribe()?),
        "voice_speak" => {
            let args: voice::VoiceSpeakArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            voice::speak(
                &args.text,
                args.voice.as_deref(),
                args.instruct.as_deref(),
                args.allow_system_fallback.unwrap_or(false),
            )?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_play_pcm" => {
            let args: voice::PlayPcmArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            voice::play_pcm_base64(&args.base64_pcm, args.sample_rate.unwrap_or(24_000))?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stop_speak" => {
            voice::stop_speaking();
            voice::stream_audio_stop();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_start" => {
            let args: StreamMicArgs = parse_or_default(payload)?;
            // Pre-warm neural CAM++ engine if present so first live speech verify has 0ms cold-start
            if voice_dsp::status().lock_enabled {
                let _ = speaker_id::get_loaded_engine();
            }
            voice::stream_mic_start(args.sample_rate.unwrap_or(16_000))?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_poll" => to_json(&voice::stream_mic_poll()),
        "voice_stream_set_muted" => {
            let args: StreamMicMuteArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            voice::stream_mic_set_muted(args.muted);
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_stop" => {
            voice::stream_mic_stop()?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_play_pcm" => {
            let args: voice::PlayPcmArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            voice::stream_audio_play_with_gen(
                &args.base64_pcm,
                args.sample_rate.unwrap_or(24_000),
                args.turn_gen.unwrap_or(0),
            )?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_stop_audio" => {
            voice::stream_audio_stop();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_front_end_config" => {
            let cfg: voice_dsp::VoiceFrontEndConfig = parse_or_default(payload)?;
            voice_dsp::set_config(cfg);
            to_json(&voice_dsp::status())
        }
        "voiceprint_status" => to_json(&voice_dsp::status()),
        "voiceprint_enroll_start" => {
            voice_dsp::prepare_neural_engine_for_enrollment()?;
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let wav_path =
                std::env::temp_dir().join(format!("halo_vp_{}_{ts}.wav", std::process::id()));
            audio_native::wav_record_start(wav_path)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voiceprint_enroll_poll" => to_json(&audio_native::wav_record_poll_enroll()),
        "voiceprint_enroll_finish" => {
            let Some(wav_path) = audio_native::wav_record_stop() else {
                return Err("声纹录音未启动或已取消".to_string());
            };
            let _ = cursor_daemon::send("hide", None, None, None);
            let res = voice_dsp::enroll_from_wav_and_save(&wav_path);
            let _ = std::fs::remove_file(&wav_path);
            to_json(&res?)
        }
        "voiceprint_delete" => to_json(&voice_dsp::delete_voiceprint()?),
        "ptt_start" => {
            let args: PttStartArgs = parse_or_default(payload)?;
            to_json(&ptt_daemon::start(
                args.config,
                args.ptt_enabled,
                args.live_toggle_config,
                args.live_toggle_enabled,
            )?)
        }
        "ptt_poll" => to_json(&ptt_daemon::poll()),
        "ptt_capture_start" => {
            let args: PttCaptureArgs = parse_or_default(payload)?;
            let ok = ptt_daemon::begin_capture(args.target)?;
            to_json(&serde_json::json!({ "ok": ok }))
        }
        "ptt_capture_cancel" => {
            ptt_daemon::cancel_capture()?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "sfx_play" => {
            let args: SfxPlayArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            sfx_daemon::play(&args.sound)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "sfx_set_enabled" => {
            let args: SfxToggleArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            sfx_daemon::set_enabled(args.enabled);
            Ok(r#"{"ok":true}"#.to_string())
        }
        "clipboard_read" => {
            let text = mac_tools::clipboard_read()?;
            to_json(&serde_json::json!({ "text": text }))
        }
        "clipboard_write" => {
            let args: ClipboardWriteArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            mac_tools::clipboard_write(&args.text)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "fs_home_dir" => {
            let home = workspace_fs::home_dir();
            let halo = workspace_fs::halo_home_dir();
            to_json(&serde_json::json!({
                "homeDir": home.to_string_lossy(),
                "haloDir": halo.to_string_lossy(),
            }))
        }
        "fs_read_text" => {
            let args: FsReadArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&workspace_fs::read_text_file(
                &args.path,
                args.max_bytes.unwrap_or(512 * 1024),
            ))
        }
        "fs_write_text" => {
            let args: FsWriteArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let path = workspace_fs::write_text_file(&args.path, &args.content)?;
            to_json(&serde_json::json!({ "ok": true, "path": path }))
        }
        "skills_discover" => {
            let args: DiscoverSkillsArgs = parse_or_default(payload)?;
            let extra = args.extra_dirs.unwrap_or_default();
            to_json(&workspace_fs::discover_skills(&extra))
        }
        "skills_read" => {
            let args: ReadSkillArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&workspace_fs::read_skill_content(
                &args.skill_md_path,
                args.relative_file.as_deref(),
            ))
        }
        "mcp_discover_external" => to_json(&workspace_fs::discover_external_mcp_configs()),
        "mcp_stdio_list_tools" => {
            let cfg: mcp_stdio::McpStdioConfig =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&mcp_stdio::list_tools(&cfg))
        }
        "mcp_stdio_call_tool" => {
            let args: McpStdioCallArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let tool_args = args.arguments.unwrap_or_else(|| serde_json::json!({}));
            to_json(&mcp_stdio::call_tool(&args.config, &args.tool_name, tool_args))
        }
        "mcp_stdio_stop" => {
            let args: McpStopArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            mcp_stdio::stop_server(&args.id);
            Ok(r#"{"ok":true}"#.to_string())
        }
        "mcp_stdio_stop_all" => {
            mcp_stdio::stop_all_servers();
            Ok(r#"{"ok":true}"#.to_string())
        }
        other => Err(format!("Unknown MacBridge action: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coordinate_scaling_maps_retina_and_1x() {
        // 1280x800 screenshot on 1512x982 logical display
        let (x, y) = mac_tools::scale_point(640.0, 400.0, 1280.0, 800.0, 1512.0, 982.0);
        assert!((x - 756.0).abs() < 0.01);
        assert!((y - 491.0).abs() < 0.01);

        // Clamps out-of-bounds values cleanly
        let (cx, cy) = mac_tools::scale_point(9999.0, -20.0, 1280.0, 800.0, 1440.0, 900.0);
        assert_eq!(cx, 1440.0);
        assert_eq!(cy, 0.0);
    }

    #[test]
    fn parses_hotkeys_and_modifiers() {
        let (code, flags) =
            mac_tools::parse_modifiers_and_key(&["cmd".into(), "shift".into(), "4".into()]).unwrap();
        assert_eq!(code, 0x15);
        assert_ne!(flags, 0);

        let (space_code, ctrl_flags) =
            mac_tools::parse_modifiers_and_key(&["ctrl".into(), "space".into()]).unwrap();
        assert_eq!(space_code, 0x31);
        assert_ne!(ctrl_flags, 0);

        assert!(mac_tools::parse_modifiers_and_key(&["cmd".into()]).is_err());
        assert!(mac_tools::parse_modifiers_and_key(&["unknown_key_xyz".into()]).is_err());
    }

    #[test]
    fn permissions_probe_does_not_panic() {
        let perms = permissions::check_all_permissions();
        assert_eq!(perms.len(), 4);
        assert!(perms.iter().any(|p| p.id == "accessibility"));
        assert!(perms.iter().any(|p| p.id == "screen_recording"));
        assert!(perms.iter().any(|p| p.id == "microphone"));
        assert!(perms.iter().any(|p| p.id == "automation"));
        assert!(!perms.iter().any(|p| p.id == "full_disk_access"));
        assert!(!perms.iter().any(|p| p.id == "input_monitoring"));
        assert!(!perms.iter().any(|p| p.id == "camera"));
    }

    #[test]
    fn shell_exec_and_timeout_work() {
        let ok = mac_tools::run_shell("echo halo_ok", None, 5_000).unwrap();
        assert_eq!(ok.exit_code, 0);
        assert!(!ok.timed_out);
        assert!(ok.stdout.contains("halo_ok"));

        let timed = mac_tools::run_shell("sleep 2", None, 500).unwrap();
        assert!(timed.timed_out);

        // Grandchild background process holding stdout must be killed via process group without hanging
        let start = std::time::Instant::now();
        let pg_timed = mac_tools::run_shell("sleep 10 & wait", None, 500).unwrap();
        assert!(pg_timed.timed_out);
        assert!(start.elapsed() < std::time::Duration::from_secs(3));
    }

    #[test]
    fn frontmost_info_probe_does_not_panic() {
        let info = mac_tools::get_frontmost_info();
        assert!(info.pid >= 0);
        #[cfg(target_os = "macos")]
        {
            assert!(info.display_width > 0.0);
            assert!(info.display_height > 0.0);
        }
    }

    #[test]
    fn dispatch_rejects_unknown_action() {
        let err = dispatch("no_such_action", "{}").unwrap_err();
        assert!(err.contains("Unknown MacBridge action"));
    }

    #[test]
    fn virtual_cursor_dispatch_works_in_test_mode() {
        let ok = dispatch(
            "virtual_cursor",
            r#"{"cmd":"status","x":640,"y":360,"label":"思考中…"}"#,
        )
        .unwrap();
        assert!(ok.contains("true"));
        let mv = dispatch(
            "virtual_cursor",
            r#"{"cmd":"move","x":400,"y":280,"duration":0.36,"label":"点击按钮"}"#,
        )
        .unwrap();
        assert!(mv.contains("true"));
        let sc = dispatch(
            "virtual_cursor",
            r#"{"cmd":"scroll","x":400,"y":280,"dx":0,"dy":-240,"label":"向下滚动…"}"#,
        )
        .unwrap();
        assert!(sc.contains("true"));
        let hide = dispatch("virtual_cursor", r#"{"cmd":"hide"}"#).unwrap();
        assert!(hide.contains("true"));
        let clear = dispatch("virtual_cursor", r#"{"cmd":"clear_all"}"#).unwrap();
        assert!(clear.contains("true"));
        assert!(!audio_native::stream_audio_is_active());
    }

    #[test]
    fn glide_duration_and_typing_cadence_helpers_work() {
        // Near-zero move has zero visual glide; cross-screen visual glide adapts cleanly (65..=155ms)
        assert_eq!(mac_tools::compute_glide_duration_ms(100.0, 100.0, 102.0, 101.0), 0);
        let mid = mac_tools::compute_glide_duration_ms(100.0, 100.0, 500.0, 100.0);
        assert!((65..=155).contains(&mid));
        let far = mac_tools::compute_glide_duration_ms(0.0, 0.0, 1600.0, 900.0);
        assert_eq!(far, 155);

        // Typing cadence slows slightly on punctuation and adapts for long texts
        let short_letter = mac_tools::compute_typing_delay_ms(20, 'a', 1);
        let short_punct = mac_tools::compute_typing_delay_ms(20, '。', 1);
        assert!(short_punct > short_letter);
        let long_letter = mac_tools::compute_typing_delay_ms(300, 'a', 1);
        assert!(long_letter < short_letter);

        // IME segmentation, UTF-16 replacement, and ASCII keycode mapping
        let segs = mac_tools::split_ime_segments("你好Halo世界！");
        assert_eq!(
            segs,
            vec![
                mac_tools::ImeSegment::Hanzi("你好".into()),
                mac_tools::ImeSegment::Other("Halo".into()),
                mac_tools::ImeSegment::Hanzi("世界".into()),
                mac_tools::ImeSegment::Other("！".into()),
            ]
        );
        assert_eq!(mac_tools::apply_utf16_replacement("ab👋cd", 4, 1, "你好"), "ab👋你好d");
        assert_eq!(mac_tools::ascii_to_keycode_and_shift('A'), Some((0x00, true)));
        assert_eq!(mac_tools::ascii_to_keycode_and_shift('a'), Some((0x00, false)));
        assert_eq!(mac_tools::format_ime_badge("简体拼音 (SCIM)"), Some("简体拼音".into()));
        #[cfg(target_os = "macos")]
        {
            assert_eq!(mac_tools::hanzi_to_pinyin("你好").as_deref(), Some("nihao"));
            assert_eq!(mac_tools::hanzi_to_pinyin("绿色").as_deref(), Some("lvse"));
        }

        // Modifier flag parser
        assert_ne!(mac_tools::parse_modifier_flags(Some(&["cmd".into(), "shift".into()])), 0);
        assert_eq!(mac_tools::parse_modifier_flags(None), 0);

        // Hotkey formatting (MainView Keycap spaced style) & fixed typing label
        assert_eq!(
            mac_tools::format_hotkey_label(&["cmd".into(), "shift".into(), "c".into()]),
            "⇧ ⌘ C"
        );
        assert_eq!(
            mac_tools::format_hotkey_label(&["cmd".into(), "space".into()]),
            "⌘ Space"
        );
        assert_eq!(mac_tools::format_live_typing_preview("你好世界"), "输入中");
        assert_eq!(
            mac_tools::format_live_typing_preview("这是一段非常非常长的实时输入测试预览文本"),
            "输入中"
        );

        // Hybrid typing routing (transient multi-UTI paste vs real-keycode streaming)
        assert!(!mac_tools::should_use_transient_paste("hello world", false));
        assert!(!mac_tools::should_use_transient_paste("这是一个较短的中文句子", false));
        assert!(!mac_tools::should_use_transient_paste(&"a".repeat(200), true));
        assert!(mac_tools::should_use_transient_paste(&"你".repeat(125), false));
        assert!(mac_tools::should_use_transient_paste("line 1\nline 2\nline 3", false));
        assert!(mac_tools::should_use_transient_paste(
            "第一行比较长的内容用于测试换行路由策略是否会启用无痕粘贴\n第二行内容继续在这里",
            false
        ));
    }

    #[test]
    fn voice_status_reports_both_models_without_auto_download() {
        let raw = dispatch("voice_status", "{}").unwrap();
        let val: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(val["asr"]["name"], "Qwen3-ASR 0.6B");
        assert_eq!(val["tts"]["name"], "Qwen3-TTS 1.7B CustomVoice 8-bit");
        assert_ne!(val["asr"]["status"], "downloading");
        assert_ne!(val["tts"]["status"], "downloading");
        let voices = val["voices"].as_array().unwrap();
        if val["tts"]["status"] == "ready" {
            assert!(!voices.is_empty());
        } else {
            assert!(voices.is_empty());
        }
    }

    #[test]
    fn clean_text_for_speech_strips_markdown() {
        let cleaned = voice::clean_text_for_speech("### 完成\n- **PR** 已 `review`\n```bash\necho hi\n```");
        assert!(cleaned.contains("完成"));
        assert!(cleaned.contains("PR 已 review"));
        assert!(!cleaned.contains("echo hi"));
    }

    #[test]
    fn parses_content_range_total_for_chunked_acceleration() {
        let headers = "HTTP/1.1 302 Found\r\nContent-Length: 374\r\n\r\nHTTP/1.1 206 Partial Content\r\nAccept-Ranges: bytes\r\nContent-Range: bytes 0-0/2393308931\r\n";
        assert_eq!(voice::parse_content_range_total(headers), Some(2_393_308_931));
    }

    #[test]
    fn new_ptt_and_stream_and_cursor_point_actions_dispatch_in_test_mode() {
        let ptt = dispatch("ptt_start", "{}").unwrap();
        assert!(ptt.contains("events"));
        let poll = dispatch("ptt_poll", "{}").unwrap();
        assert!(poll.contains("active"));
        let probe = dispatch("probe_screen_content", "{}").unwrap();
        assert!(probe.contains("\"ok\":true"));
        assert!(probe.contains("\"recordingActive\""));
        assert!(probe.contains("\"excludedWindowCount\""));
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
            r#"{"cmd":"mode","mode":"waveform","level":0.6,"follow":true,"label":"聆听中…"}"#,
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
        let s_stop = dispatch("voice_stream_stop", "{}").unwrap();
        assert!(s_stop.contains("true"));
        let sfx_off = dispatch("sfx_set_enabled", r#"{"enabled":false}"#).unwrap();
        assert!(sfx_off.contains("true"));
        assert!(!sfx_daemon::is_enabled());
        let sfx_on = dispatch("sfx_set_enabled", r#"{"enabled":true}"#).unwrap();
        assert!(sfx_on.contains("true"));
        assert!(sfx_daemon::is_enabled());
        let sfx_play = dispatch("sfx_play", r#"{"sound":"click"}"#).unwrap();
        assert!(sfx_play.contains("true"));
        let vp_st = dispatch("voiceprint_status", "{}").unwrap();
        assert!(vp_st.contains("enrolled"));
        let vp_cfg = dispatch(
            "voice_front_end_config",
            r#"{"noiseSuppression":true,"voiceprintLock":false,"strictness":"standard"}"#,
        )
        .unwrap();
        assert!(vp_cfg.contains("noiseSuppression"));
    }

    #[test]
    fn voice_dsp_blocks_noise_and_echo_and_verifies_owner_voiceprint() {
        let sr = 16_000_u32;
        // Speech-like modulated harmonic vocal synthesizer (syllabic envelope + vibrato + formant sweep)
        // so both neural VAD (Earshot/RNNoise) and neural speaker verification (CAM++) see realistic dynamics.
        let synth_voice = |f0: f32, dur_sec: f32, amp: f32, seed: f32| -> Vec<i16> {
            let n = (sr as f32 * dur_sec) as usize;
            let mut phase = 0.0_f32;
            (0..n)
                .map(|i| {
                    let t = i as f32 / sr as f32;
                    let syll = 0.45 + 0.55 * (2.0 * std::f32::consts::PI * 3.8 * t + seed).sin().abs();
                    let inst_f0 = f0 * (1.0 + 0.09 * (2.0 * std::f32::consts::PI * 2.4 * t + seed).sin());
                    phase += 2.0 * std::f32::consts::PI * inst_f0 / sr as f32;
                    let formant_tilt = 0.65 + 0.35 * (2.0 * std::f32::consts::PI * 1.9 * t + seed * 1.7).cos();
                    let sig = 0.52 * phase.sin()
                        + 0.32 * formant_tilt * (phase * 2.0 + 0.3).sin()
                        + 0.20 * (phase * 3.0 + 0.9).sin()
                        + 0.14 * (1.2 - formant_tilt) * (phase * 5.0).sin()
                        + 0.08 * (phase * 7.0 + 0.5).sin();
                    (sig * syll * amp * 32767.0).clamp(-32768.0, 32767.0) as i16
                })
                .collect()
        };
        let to_bytes = |samples: &[i16]| -> Vec<u8> {
            let mut b = Vec::with_capacity(samples.len() * 2);
            for &s in samples {
                b.extend_from_slice(&s.to_le_bytes());
            }
            b
        };

        // 1. Enroll owner voiceprint (135 Hz modulated voice)
        let owner_enroll = synth_voice(135.0, 1.8, 0.28, 0.0);
        let profile = voice_dsp::build_voiceprint_from_pcm(&owner_enroll, sr).unwrap();
        assert!(profile.voiced_frames >= 12);

        let cfg = voice_dsp::VoiceFrontEndConfig {
            noise_suppression: true,
            voiceprint_lock: true,
            strictness: "standard".to_string(),
            speaking_mute_mic: false,
        };

        // 2. Low-level ambient noise & sharp keyboard impulse clicks MUST stay gated closed
        let mut fe = voice_dsp::VoiceFrontEnd::new(sr);
        let mut noise = vec![0i16; 6400];
        let mut lcg: u32 = 12345;
        for s in &mut noise {
            lcg = lcg.wrapping_mul(1664525).wrapping_add(1013904223);
            *s = (((lcg >> 16) as i16) / 60) as i16;
        }
        for spike_idx in [200, 900, 1700, 2500, 4100] {
            noise[spike_idx] = 26000;
            noise[spike_idx + 1] = -24000;
        }
        let res_noise = fe.process_chunk(&to_bytes(&noise), sr, 0.0, &cfg, Some(&profile));
        assert!(!res_noise.gate_open);
        assert!(res_noise.pcm_bytes.is_empty());

        // 3. Strict half-duplex speaking_mute_mic blocks even loud owner speech while AI is speaking
        let mut cfg_mute = cfg.clone();
        cfg_mute.speaking_mute_mic = true;
        let loud_owner = synth_voice(135.0, 0.6, 0.45, 0.4);
        let res_muted = fe.process_chunk(&to_bytes(&loud_owner), sr, 0.08, &cfg_mute, Some(&profile));
        assert!(!res_muted.gate_open);
        assert!(res_muted.pcm_bytes.is_empty());

        // 4. Real human neural speech verification when /tmp/halo_real_vp fixtures are present
        let enroll_wav = std::path::Path::new("/tmp/halo_real_vp/owner_enroll.wav");
        let short_wav = std::path::Path::new("/tmp/halo_real_vp/owner_short.wav");
        let live_wav = std::path::Path::new("/tmp/halo_real_vp/owner_cmd.wav");
        let fem_wav = std::path::Path::new("/tmp/halo_real_vp/other_female.wav");
        let male_wav = std::path::Path::new("/tmp/halo_real_vp/other_male.wav");
        if enroll_wav.exists() && live_wav.exists() && fem_wav.exists() && male_wav.exists() {
            let real_prof = voice_dsp::enroll_from_wav_file(enroll_wav).expect("real enroll");
            let read_pcm = |p: &std::path::Path| -> Vec<u8> {
                let raw = std::fs::read(p).unwrap();
                let (_sr, samples) = voice_dsp::parse_wav_pcm(&raw).unwrap();
                to_bytes(&samples)
            };
            let run_stream = |pcm: &[u8], pb_rms: f32| -> (bool, bool, f32) {
                let mut fe_s = voice_dsp::VoiceFrontEnd::new(sr);
                let mut opened = false;
                let mut barge = false;
                for chunk in pcm.chunks(1280) {
                    let r = fe_s.process_chunk(chunk, sr, pb_rms, &cfg, Some(&real_prof));
                    if r.gate_open {
                        opened = true;
                    }
                    if r.barge_in {
                        barge = true;
                    }
                }
                (opened, barge, fe_s.last_similarity())
            };
            let (cmd_open, cmd_barge, _cmd_sim) = run_stream(&read_pcm(live_wav), 0.06);
            let (fem_open, _, _fem_sim) = run_stream(&read_pcm(fem_wav), 0.0);
            let (male_open, _, _male_sim) = run_stream(&read_pcm(male_wav), 0.0);
            let _ = short_wav;
            assert!(cmd_open && cmd_barge, "owner command must unlock & barge in");
            assert!(!fem_open, "other female speaker must be blocked");
            assert!(!male_open, "other male speaker must be blocked");
        }

        // 5. Synthetic impostor (310 Hz) vs owner (135 Hz)
        let mut fe_impostor = voice_dsp::VoiceFrontEnd::new(sr);
        let impostor = synth_voice(310.0, 0.7, 0.28, 1.3);
        let res_imp = fe_impostor.process_chunk(&to_bytes(&impostor), sr, 0.0, &cfg, Some(&profile));
        assert!(!res_imp.gate_open);

        let mut fe_owner = voice_dsp::VoiceFrontEnd::new(sr);
        let owner_live = synth_voice(135.0, 0.7, 0.28, 0.6);
        let res_owner = fe_owner.process_chunk(&to_bytes(&owner_live), sr, 0.0, &cfg, Some(&profile));
        assert!(res_owner.gate_open);
        assert!(fe_owner.last_similarity() > fe_impostor.last_similarity());
        assert!(!res_owner.pcm_bytes.is_empty());
        assert!(profile.f0_mean_hz > 95.0 && profile.f0_mean_hz < 180.0);

        // 6. Barge-in during loud AI speaker playback (playback_rms = 0.25) with normal desk-distance voice:
        //    both WITH voiceprint lock and WITHOUT voiceprint lock MUST open gate & fire barge_in!
        let desk_owner = synth_voice(135.0, 0.65, 0.10, 0.9);
        let mut fe_barge_locked = voice_dsp::VoiceFrontEnd::new(sr);
        let mut locked_opened = false;
        let mut locked_barge = false;
        for chunk in to_bytes(&desk_owner).chunks(1280) {
            let r = fe_barge_locked.process_chunk(chunk, sr, 0.25, &cfg, Some(&profile));
            locked_opened |= r.gate_open;
            locked_barge |= r.barge_in;
        }
        assert!(
            locked_opened && locked_barge,
            "normal desk-distance owner speech must barge in over loud AI playback with voiceprint lock"
        );

        let mut cfg_unlocked = cfg.clone();
        cfg_unlocked.voiceprint_lock = false;
        let mut fe_barge_unlocked = voice_dsp::VoiceFrontEnd::new(sr);
        let mut unlocked_opened = false;
        let mut unlocked_barge = false;
        for chunk in to_bytes(&desk_owner).chunks(1280) {
            // Simulate active AEC3 render reference frames during playback
            fe_barge_unlocked.feed_render_frame_16k(&[0.0; 160]);
            let r = fe_barge_unlocked.process_chunk(chunk, sr, 0.25, &cfg_unlocked, None);
            unlocked_opened |= r.gate_open;
            unlocked_barge |= r.barge_in;
        }
        assert!(
            unlocked_opened && unlocked_barge,
            "normal desk-distance speech must barge in over loud AI playback without voiceprint lock"
        );

        // 7. Already-open gate when AI starts speaking must ALSO trigger barge-in when owner keeps speaking
        let mut fe_already_open = voice_dsp::VoiceFrontEnd::new(sr);
        let pre_speech = synth_voice(135.0, 0.45, 0.16, 0.2);
        let r_pre = fe_already_open.process_chunk(&to_bytes(&pre_speech), sr, 0.0, &cfg, Some(&profile));
        assert!(r_pre.gate_open);
        let mut continued_barge = false;
        for chunk in to_bytes(&desk_owner).chunks(1280) {
            let r = fe_already_open.process_chunk(chunk, sr, 0.22, &cfg, Some(&profile));
            continued_barge |= r.barge_in;
        }
        assert!(
            continued_barge,
            "owner speaking while gate was already open must still trigger barge-in when AI speaks"
        );

        // 8. Regression: when AI starts speaking right after owner finishes (still in hangover)
        //    and residual AI speaker echo leaks into mic, `ai_speaking` rising edge MUST close
        //    hangover immediately and stale owner speech in `speech_ring_16k` MUST NOT trigger
        //    false self-barge-in!
        let mut fe_no_self = voice_dsp::VoiceFrontEnd::new(sr);
        let owner_turn = synth_voice(135.0, 0.7, 0.24, 0.5);
        let r_turn = fe_no_self.process_chunk(&to_bytes(&owner_turn), sr, 0.0, &cfg, Some(&profile));
        assert!(r_turn.gate_open);
        // 120ms quiet pause (still inside 520ms hangover)
        let quiet_120ms = vec![0i16; (sr as usize * 12) / 100];
        let r_hang = fe_no_self.process_chunk(&to_bytes(&quiet_120ms), sr, 0.0, &cfg, Some(&profile));
        assert!(r_hang.gate_open);
        // AI starts speaking (residual speaker echo while playback_rms = 0.22): MUST close hangover
        // immediately on chunk 0 and MUST NOT self-barge-in across the whole reply!
        let ai_echo = synth_voice(310.0, 0.65, 0.05, 0.9);
        let mut false_self_barge = false;
        let mut barge_chunk_idx = 0usize;
        let mut barge_sim = 0.0_f32;
        for (idx, chunk) in to_bytes(&ai_echo).chunks(1280).enumerate() {
            let r = fe_no_self.process_chunk(chunk, sr, 0.22, &cfg, Some(&profile));
            if idx == 0 {
                assert!(!r.gate_open, "ai_speaking rising edge must close stale hangover immediately");
            }
            if r.barge_in && !false_self_barge {
                false_self_barge = true;
                barge_chunk_idx = idx;
                barge_sim = fe_no_self.last_similarity();
            }
        }
        assert!(
            !false_self_barge,
            "stale owner voice in hangover MUST NOT self-barge-in when AI begins speaking (chunk={barge_chunk_idx}, sim={barge_sim:.3})"
        );

        // 9. Regression: consecutive multi-turn barge-ins with voiceprint lock ON (1st + 2nd + 3rd)
        //    even when AI echo leaks before the 2nd interruption, ring eviction keeps barge-in responsive!
        let mut fe_multi = voice_dsp::VoiceFrontEnd::new(sr);
        let quiet_700ms = vec![0i16; (sr as usize * 70) / 100];
        let ai_leak_400ms = synth_voice(310.0, 0.40, 0.12, 0.3);
        let owner_interrupt = synth_voice(135.0, 0.70, 0.14, 1.1);
        for round in 1..=3 {
            // Optional AI echo leak before owner speaks on rounds 2 & 3
            if round >= 2 {
                for chunk in to_bytes(&ai_leak_400ms).chunks(1280) {
                    let _ = fe_multi.process_chunk(chunk, sr, 0.22, &cfg, Some(&profile));
                }
            }
            let mut barged = false;
            for chunk in to_bytes(&owner_interrupt).chunks(1280) {
                let r = fe_multi.process_chunk(chunk, sr, 0.22, &cfg, Some(&profile));
                barged |= r.barge_in;
            }
            assert!(
                barged,
                "consecutive barge-in round {round} failed with voiceprint lock enabled"
            );
            // User finishes interrupting and stays quiet before AI starts next turn
            for chunk in to_bytes(&quiet_700ms).chunks(1280) {
                let _ = fe_multi.process_chunk(chunk, sr, 0.0, &cfg, Some(&profile));
            }
        }
    }
}
