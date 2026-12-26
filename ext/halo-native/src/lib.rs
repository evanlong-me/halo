//! Native macOS system bridge for Halo (NSH mixed app).

mod audio_native;
mod cursor_daemon;
mod ffi;
mod mac_tools;
mod mcp_stdio;
mod network;
mod oauth;
mod permissions;
mod ptt_daemon;
mod security;
mod sfx_daemon;
mod voice;
mod voice_dsp;
mod workspace_fs;
mod workspace_watcher;

use nsh_core::prelude::*;
use serde::Deserialize;
use std::sync::Once;

static LEGACY_LOCAL_BRAIN_CLEANUP: Once = Once::new();

/// One-shot cleanup for users rolling back from v0.1.45–v0.1.47: if an orphaned `vllm-mlx`
/// server recorded in `local-brain.pid` is still running in the background, terminate it
/// cleanly so it does not keep holding unified memory after the local brain is removed.
fn cleanup_legacy_local_brain_daemon_once() {
    if cfg!(test) {
        return;
    }
    LEGACY_LOCAL_BRAIN_CLEANUP.call_once(|| {
        #[cfg(target_os = "macos")]
        std::thread::spawn(|| {
            let Some(home) = std::env::var_os("HOME") else {
                return;
            };
            let pid_path = std::path::PathBuf::from(home)
                .join("Library/Application Support/me.evanlong.halo/local-brain.pid");
            let Ok(raw) = std::fs::read_to_string(&pid_path) else {
                return;
            };
            let _ = std::fs::remove_file(&pid_path);
            let Ok(pid) = raw.trim().parse::<u32>() else {
                return;
            };
            if pid <= 1 {
                return;
            }
            if let Ok(out) = std::process::Command::new("/bin/ps")
                .args(["-o", "command=", "-p", &pid.to_string()])
                .output()
            {
                let cmd = String::from_utf8_lossy(&out.stdout);
                if cmd.contains("vllm-mlx") || cmd.contains("vllm_mlx") {
                    let _ = std::process::Command::new("/bin/kill")
                        .args(["-TERM", &pid.to_string()])
                        .status();
                }
            }
        });
    });
}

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
        cleanup_legacy_local_brain_daemon_once();
        blocking(move || dispatch(&action, &payload))
            .await
            .map_err(|e| format!("Task join error: {e}"))?
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeychainAccountArgs {
    account: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeychainSetArgs {
    account: String,
    value: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VerifyLicenseArgs {
    canonical: String,
    signature: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct OAuthLoopbackStartArgs {
    port: Option<u16>,
    path: Option<String>,
    timeout_secs: Option<u64>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct OAuthLoopbackPollArgs {
    session_id: Option<u64>,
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
    require_fresh_after_action: Option<bool>,
    fresh_wait_budget_ms: Option<u32>,
    max_frame_age_ms: Option<u32>,
    compose_multi_display: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PttStartArgs {
    config: Option<ptt_daemon::PttHotkeyConfig>,
    ptt_enabled: Option<bool>,
    live_toggle_config: Option<ptt_daemon::PttHotkeyConfig>,
    live_toggle_enabled: Option<bool>,
    window_toggle_config: Option<ptt_daemon::PttHotkeyConfig>,
    window_toggle_enabled: Option<bool>,
    stop_back_config: Option<ptt_daemon::PttHotkeyConfig>,
    stop_back_enabled: Option<bool>,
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
struct StreamMicBargeInArgs {
    enabled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoiceTranscribePcmArgs {
    base64_pcm: String,
    sample_rate: Option<u32>,
    engine: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoiceTtsEnqueueArgs {
    turn_gen: u64,
    text: String,
    voice: Option<String>,
    instruct: Option<String>,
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

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ClipboardWriteArgs {
    text: Option<String>,
    image_path: Option<String>,
    file_paths: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PathArgs {
    path: String,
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

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WorkspaceWatchStartArgs {
    extra_skill_dirs: Option<Vec<String>>,
    knowledge_external_dirs: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WorkspaceWatchNextArgs {
    after_seq: Option<u64>,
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FsAppendLineArgs {
    path: String,
    line: String,
    max_bytes: Option<u64>,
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
        "ensure_windows_shareable" => {
            let ok = mac_tools::ensure_windows_shareable();
            to_json(&serde_json::json!({ "ok": ok }))
        }
        "cancel_active_execution" => {
            mac_tools::cancel_active_execution();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "soft_finish_active_stroke" => {
            mac_tools::soft_finish_active_input();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "stop_capture_stream" => {
            mac_tools::stop_capture_stream();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "screen_stream_pulse" => to_json(&mac_tools::screen_stream_pulse()),
        "screen_stream_mark_baseline" => {
            mac_tools::screen_stream_mark_baseline();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "capture_screen" => {
            let args: CaptureArgs = parse_or_default(payload)?;
            let prev_hash = args
                .prev_frame_hash
                .as_deref()
                .and_then(|s| s.trim().parse::<u64>().ok());
            let res = mac_tools::capture_screen(
                args.max_width.unwrap_or(1920),
                args.show_cursor.unwrap_or(true),
                args.cursor_only.unwrap_or(false),
                args.aspect_align.unwrap_or(false),
                args.quality,
                args.use_stream_cache.unwrap_or(true),
                prev_hash,
                false,
                args.require_fresh_after_action.unwrap_or(false),
                args.fresh_wait_budget_ms,
                args.max_frame_age_ms,
                false,
            )?;
            to_json(&res)
        }
        "get_frontmost_info" => to_json(&mac_tools::get_frontmost_info()),
        "mouse_action" => {
            let args: mac_tools::MouseActionPayload =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let res = mac_tools::mouse_action(args)?;
            to_json(&res)
        }
        "annotate_screen" => {
            let args: mac_tools::AnnotateScreenPayload =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let res = mac_tools::annotate_screen(args)?;
            to_json(&res)
        }
        "screen_sweep_sample" => {
            let args: mac_tools::ScreenSweepSamplePayload =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let res = mac_tools::screen_sweep_sample(args)?;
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
            let res = mac_tools::keyboard_type(
                &args.text,
                args.press_enter.unwrap_or(false),
                args.use_active_ime.unwrap_or(true),
                args.speed.as_deref(),
            )?;
            to_json(&res)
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
        "voice_prewarm" => {
            voice::prewarm_voice_engines_async();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_transcribe_pcm" => {
            let args: VoiceTranscribePcmArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&voice::transcribe_pcm_base64(
                &args.base64_pcm,
                args.sample_rate.unwrap_or(16_000),
                args.engine.as_deref(),
            )?)
        }
        "voice_tts_enqueue" => {
            let args: VoiceTtsEnqueueArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let accepted = voice::tts_stream_enqueue(
                args.turn_gen,
                &args.text,
                args.voice.as_deref(),
                args.instruct.as_deref(),
            )?;
            Ok(format!(r#"{{"ok":true,"accepted":{accepted}}}"#))
        }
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
        "voice_stop_speak" => {
            voice::stop_speaking();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_start" => {
            let args: StreamMicArgs = parse_or_default(payload)?;
            audio_native::stream_mic_start(args.sample_rate.unwrap_or(16_000))?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_poll" => to_json(&audio_native::stream_mic_poll()),
        "voice_stream_set_muted" => {
            let args: StreamMicMuteArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            audio_native::stream_mic_set_muted(args.muted);
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_set_barge_in_enabled" => {
            let args: StreamMicBargeInArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            audio_native::stream_mic_set_barge_in_enabled(args.enabled);
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_stop" => {
            audio_native::stream_mic_stop()?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "ptt_start" => {
            let args: PttStartArgs = parse_or_default(payload)?;
            to_json(&ptt_daemon::start(
                args.config,
                args.ptt_enabled,
                args.live_toggle_config,
                args.live_toggle_enabled,
                args.window_toggle_config,
                args.window_toggle_enabled,
                args.stop_back_config,
                args.stop_back_enabled,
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
        "network_set_config" => {
            let args: network::NetworkConfig = parse_or_default(payload)?;
            to_json(&network::set_network_config(args))
        }
        "network_get_system_proxy" => network::get_system_proxy_json(),
        "http_request_start" => {
            let args: network::HttpRequestStartArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            network::http_request_start(args)
        }
        "http_request_poll" => {
            let args: network::HttpRequestPollArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            network::http_request_poll(args)
        }
        "http_request_abort" => {
            let args: network::HttpRequestAbortArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            network::http_request_abort(args.request_id);
            Ok(r#"{"ok":true}"#.to_string())
        }
        "clipboard_read" => {
            let text = mac_tools::clipboard_read()?;
            to_json(&serde_json::json!({ "text": text }))
        }
        "clipboard_write" => {
            let args: ClipboardWriteArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            if args.image_path.as_deref().is_some_and(|s| !s.trim().is_empty())
                || args.file_paths.as_ref().is_some_and(|v| !v.is_empty())
            {
                mac_tools::clipboard_write_media(
                    args.image_path.as_deref(),
                    args.file_paths.as_deref(),
                )?;
                Ok(r#"{"ok":true,"verified":true}"#.to_string())
            } else if let Some(text) = args.text {
                if text.is_empty() {
                    return Err("Clipboard text cannot be empty".into());
                }
                mac_tools::clipboard_write(&text)?;
                to_json(&serde_json::json!({
                    "ok": true,
                    "verified": true,
                    "length": text.chars().count(),
                }))
            } else {
                Err("Provide text, imagePath, or filePaths".into())
            }
        }
        "quicklook_preview" => {
            let args: PathArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            mac_tools::quicklook_preview(&args.path)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "reveal_path_in_finder" => {
            let args: PathArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            mac_tools::reveal_in_finder(&args.path)?;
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
        "fs_append_jsonl" => {
            let args: FsAppendLineArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let path = workspace_fs::append_jsonl_ring(
                &args.path,
                &args.line,
                args.max_bytes.unwrap_or(2 * 1024 * 1024),
            )?;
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
        "workspace_watch_start" => {
            let args: WorkspaceWatchStartArgs = parse_or_default(payload)?;
            to_json(&workspace_watcher::start_watch(
                &args.extra_skill_dirs.unwrap_or_default(),
                &args.knowledge_external_dirs.unwrap_or_default(),
            ))
        }
        "workspace_watch_next" => {
            let args: WorkspaceWatchNextArgs = parse_or_default(payload)?;
            to_json(&workspace_watcher::wait_next_event(
                args.after_seq.unwrap_or(0),
            ))
        }
        "workspace_watch_stop" => {
            workspace_watcher::stop_watch();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "security_device_identity" => to_json(&security::device_identity()),
        "security_runtime_integrity" => to_json(&security::check_runtime_integrity()),
        "security_verify_license" => {
            let args: VerifyLicenseArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&security::verify_license(&args.canonical, &args.signature))
        }
        "security_keychain_get" => {
            let args: KeychainAccountArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let val = security::keychain_get(&args.account)?;
            to_json(&serde_json::json!({ "value": val }))
        }
        "security_keychain_set" => {
            let args: KeychainSetArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            security::keychain_set(&args.account, &args.value)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "security_keychain_delete" => {
            let args: KeychainAccountArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            security::keychain_delete(&args.account)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "oauth_pkce_generate" => to_json(&oauth::generate_pkce_pair()),
        "oauth_loopback_start" => {
            let args: OAuthLoopbackStartArgs = parse_or_default(payload)?;
            to_json(&oauth::start_loopback(
                args.port.unwrap_or(1455),
                args.path.as_deref().unwrap_or("/auth/callback"),
                args.timeout_secs.unwrap_or(300),
            ))
        }
        "oauth_loopback_poll" => {
            let args: OAuthLoopbackPollArgs = parse_or_default(payload)?;
            to_json(&oauth::poll_loopback(args.session_id))
        }
        "oauth_loopback_cancel" => {
            oauth::cancel_loopback();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "oauth_read_codex_auth" => to_json(&oauth::read_codex_local_auth()),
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
    fn annotation_trajectory_planner_and_dispatch_work_for_all_styles() {
        for style in [
            "circle",
            "underline",
            "box",
            "arrow",
            "bracket",
            "line",
            "highlight",
            "check",
            "cross",
            "star",
        ] {
            let strokes = mac_tools::plan_annotation_strokes(
                style, 720.0, 450.0, 140.0, 56.0, 0.0, 0.0, 1440.0, 900.0, 1.2,
            );
            assert!(!strokes.is_empty(), "style {style} should produce strokes");
            for s in &strokes {
                assert!(s.len() >= 10, "style {style} stroke should be dense for 120Hz cursor tracing");
                for &(x, y) in s {
                    assert!((12.0..=1428.0).contains(&x), "x={x} out of screen bounds for {style}");
                    assert!((12.0..=888.0).contains(&y), "y={y} out of screen bounds for {style}");
                }
            }
        }
        // Explicit endpoint arrow and freehand polyline produce smooth dense strokes
        let explicit_arrow = mac_tools::plan_annotation_strokes_ex(
            "arrow",
            220.0,
            240.0,
            Some(640.0),
            Some(420.0),
            None,
            80.0,
            40.0,
            0.0,
            0.0,
            1440.0,
            900.0,
            0.4,
        );
        assert_eq!(explicit_arrow.len(), 3);
        let freehand_pts = [(100.0, 100.0), (260.0, 180.0), (420.0, 120.0)];
        let freehand = mac_tools::plan_annotation_strokes_ex(
            "freehand",
            100.0,
            100.0,
            None,
            None,
            Some(&freehand_pts),
            80.0,
            40.0,
            0.0,
            0.0,
            1440.0,
            900.0,
            0.4,
        );
        assert_eq!(freehand.len(), 1);
        assert!(freehand[0].len() >= 20);

        // Multi-stroke styles emit separate subpaths for natural pen-up hops
        assert_eq!(
            mac_tools::plan_annotation_strokes("underline", 720.0, 450.0, 260.0, 36.0, 0.0, 0.0, 1440.0, 900.0, 0.5).len(),
            2
        );
        assert_eq!(
            mac_tools::plan_annotation_strokes("bracket", 720.0, 450.0, 80.0, 220.0, 0.0, 0.0, 1440.0, 900.0, 0.5).len(),
            2
        );
        assert_eq!(
            mac_tools::plan_annotation_strokes("cross", 720.0, 450.0, 64.0, 64.0, 0.0, 0.0, 1440.0, 900.0, 0.5).len(),
            2
        );
        assert_eq!(
            mac_tools::plan_annotation_strokes("arrow", 720.0, 450.0, 36.0, 36.0, 0.0, 0.0, 1440.0, 900.0, 0.5).len(),
            3
        );
        let fast = mac_tools::compute_annotation_draw_duration_ms(400.0, Some("fast"));
        let bal = mac_tools::compute_annotation_draw_duration_ms(400.0, Some("balanced"));
        let slow = mac_tools::compute_annotation_draw_duration_ms(400.0, Some("cinematic"));
        assert!(fast < bal && bal < slow);

        let res = dispatch(
            "annotate_screen",
            r#"{"x":640,"y":360,"width":120,"height":48,"style":"circle","label":"设置入口","holdSeconds":5.0,"speed":"balanced"}"#,
        )
        .unwrap();
        assert!(res.contains(r#""ok":true"#));
        assert!(res.contains(r#""style":"circle""#));

        let text_res = dispatch(
            "annotate_screen",
            r#"{"x":320,"y":200,"style":"text","text":"第一步：点击这里","color":"sky","keepExisting":true}"#,
        )
        .unwrap();
        assert!(text_res.contains(r#""ok":true"#));
        assert!(text_res.contains(r#""style":"text""#));

        let clear_res = dispatch("annotate_screen", r#"{"style":"clear"}"#).unwrap();
        assert!(clear_res.contains(r#""ok":true"#));
        assert!(clear_res.contains(r#""style":"clear""#));
    }

    #[test]
    fn canvas_sketch_planner_curves_slows_at_bends_and_preserves_endpoints() {
        // Multi-point curving horse-neck contour with a sharp bend
        let curved_input = vec![vec![
            (300.0, 420.0, None),
            (340.0, 320.0, None),
            (430.0, 290.0, Some(90)),
            (520.0, 360.0, None),
            (610.0, 330.0, None),
        ]];
        let planned_sketch = mac_tools::plan_canvas_sketch_strokes(
            &curved_input,
            Some("sketch"),
            Some("thoughtful"),
            Some("balanced"),
        );
        assert_eq!(planned_sketch.len(), 1);
        let st = &planned_sketch[0];
        assert!(st.samples.len() >= 40, "curved stroke should be densely sampled");

        // Exact start and end anchor points are preserved (sin(pi*u) contour envelope = 0 at endpoints)
        let first = st.samples.first().unwrap();
        let last = st.samples.last().unwrap();
        assert!((first.x - 300.0).abs() < 0.01 && (first.y - 420.0).abs() < 0.01);
        assert!((last.x - 610.0).abs() < 0.01 && (last.y - 330.0).abs() < 0.01);

        // Monotonic timestamps and smooth time interpolation
        for w in st.samples.windows(2) {
            assert!(w[1].t_ms >= w[0].t_ms);
        }
        let mid_pt = mac_tools::sample_planned_canvas_stroke(st, (st.total_ms as f64) * 0.5);
        assert!(mid_pt.0 > 320.0 && mid_pt.0 < 590.0);

        // Thoughtful sketching has genuine thinking pauses & slower pace than expressive
        let planned_expressive = mac_tools::plan_canvas_sketch_strokes(
            &curved_input,
            Some("sketch"),
            Some("expressive"),
            Some("balanced"),
        );
        assert!(st.total_ms > planned_expressive[0].total_ms);
        assert!(st.pre_aim_ms > planned_expressive[0].pre_aim_ms);
        assert!(st.post_think_ms > planned_expressive[0].post_think_ms);

        // 2-point stroke in "sketch" mode bows organically off the ruler line, while "precise" stays collinear
        let two_pt = vec![vec![(200.0, 300.0, None), (500.0, 300.0, None)]];
        let sketch_2pt = mac_tools::plan_canvas_sketch_strokes(&two_pt, Some("sketch"), Some("thoughtful"), None);
        let precise_2pt = mac_tools::plan_canvas_sketch_strokes(&two_pt, Some("precise"), Some("thoughtful"), None);
        let max_sketch_dev = sketch_2pt[0]
            .samples
            .iter()
            .map(|s| (s.y - 300.0).abs())
            .fold(0.0_f64, f64::max);
        let max_precise_dev = precise_2pt[0]
            .samples
            .iter()
            .map(|s| (s.y - 300.0).abs())
            .fold(0.0_f64, f64::max);
        assert!(max_sketch_dev >= 2.0, "sketch 2-pt stroke should have subtle organic bow");
        assert!(max_precise_dev < 0.05, "precise 2-pt stroke should stay strictly straight");

        // Tight bend slows down relative to a straight stroke of similar length
        let sharp_turn = vec![vec![
            (200.0, 400.0, None),
            (350.0, 400.0, None),
            (280.0, 260.0, None),
            (420.0, 260.0, None),
        ]];
        let straight_same_len = vec![vec![(200.0, 400.0, None), (650.0, 400.0, None)]];
        let p_turn = mac_tools::plan_canvas_sketch_strokes(&sharp_turn, Some("sketch"), Some("thoughtful"), None);
        let p_straight =
            mac_tools::plan_canvas_sketch_strokes(&straight_same_len, Some("sketch"), Some("thoughtful"), None);
        assert!(
            p_turn[0].total_ms > p_straight[0].total_ms,
            "sharp-bend contour ({}ms) should savor turns slower than straight line ({}ms)",
            p_turn[0].total_ms,
            p_straight[0].total_ms
        );
    }

    #[test]
    fn canvas_sketch_4d_pressure_differentiates_light_medium_heavy_and_soft_lift_dispatches() {
        let base_curve = vec![vec![
            (200.0, 400.0, None, None),
            (320.0, 320.0, None, None),
            (460.0, 350.0, None, None),
            (580.0, 300.0, None, None),
        ]];
        let light = mac_tools::plan_canvas_sketch_strokes_ex(
            &base_curve,
            Some("sketch"),
            Some("thoughtful"),
            Some("light"),
            None,
            None,
        );
        let medium = mac_tools::plan_canvas_sketch_strokes_ex(
            &base_curve,
            Some("sketch"),
            Some("thoughtful"),
            Some("medium"),
            None,
            None,
        );
        let heavy = mac_tools::plan_canvas_sketch_strokes_ex(
            &base_curve,
            Some("sketch"),
            Some("thoughtful"),
            Some("heavy"),
            None,
            None,
        );

        let (_, _, p_light_mid) =
            mac_tools::sample_planned_canvas_stroke_4d(&light[0], (light[0].total_ms as f64) * 0.5);
        let (_, _, p_med_mid) =
            mac_tools::sample_planned_canvas_stroke_4d(&medium[0], (medium[0].total_ms as f64) * 0.5);
        let (_, _, p_heavy_mid) =
            mac_tools::sample_planned_canvas_stroke_4d(&heavy[0], (heavy[0].total_ms as f64) * 0.5);

        assert!(p_light_mid < 0.42 && p_med_mid > p_light_mid + 0.15 && p_heavy_mid > p_med_mid + 0.15);
        assert!(light[0].entry_dwell_ms < medium[0].entry_dwell_ms && medium[0].entry_dwell_ms < heavy[0].entry_dwell_ms);
        assert!(light[0].total_ms < heavy[0].total_ms, "heavy brushwork should feel more deliberate than light sweep");

        // Entry taper (轻入锋) & exit lift-off taper (轻提收锋) are lighter than mid-stroke body
        let (_, _, p_entry) = mac_tools::sample_planned_canvas_stroke_4d(&medium[0], 0.0);
        let (_, _, p_exit) =
            mac_tools::sample_planned_canvas_stroke_4d(&medium[0], medium[0].total_ms as f64);
        assert!(p_entry < p_med_mid && p_exit < p_med_mid);

        // Explicit per-waypoint pressure curve (light -> heavy -> light) interpolates smoothly
        let sculpted = vec![vec![
            (200.0, 400.0, None, Some(0.20)),
            (350.0, 340.0, None, Some(0.95)),
            (500.0, 400.0, None, Some(0.18)),
        ]];
        let p_sculpted = mac_tools::plan_canvas_sketch_strokes_ex(
            &sculpted,
            Some("fluid"),
            Some("thoughtful"),
            Some("medium"),
            None,
            None,
        );
        let (_, _, ps_mid) = mac_tools::sample_planned_canvas_stroke_4d(
            &p_sculpted[0],
            (p_sculpted[0].total_ms as f64) * 0.5,
        );
        let (_, _, ps_end) = mac_tools::sample_planned_canvas_stroke_4d(
            &p_sculpted[0],
            p_sculpted[0].total_ms as f64,
        );
        assert!(ps_mid > 0.70 && ps_end < 0.25);

        let soft_res = dispatch("soft_finish_active_stroke", "{}").unwrap();
        assert!(soft_res.contains(r#""ok":true"#));
    }

    #[test]
    fn glide_duration_and_typing_cadence_helpers_work() {
        // Near-zero move has zero glide; fast distance-adaptive glide scales smoothly across speed profiles
        assert_eq!(mac_tools::compute_glide_duration_ms(100.0, 100.0, 102.0, 101.0), 0);
        let short = mac_tools::compute_glide_duration_ms(100.0, 100.0, 140.0, 100.0);
        let mid = mac_tools::compute_glide_duration_ms(100.0, 100.0, 500.0, 100.0);
        let far = mac_tools::compute_glide_duration_ms(0.0, 0.0, 1600.0, 900.0);
        assert!((105..=310).contains(&short));
        assert!((105..=310).contains(&mid));
        assert!(short < mid && mid < far);
        assert_eq!(far, 310);

        let mid_fast = mac_tools::compute_glide_duration_ms_with_speed(100.0, 100.0, 500.0, 100.0, Some("fast"));
        let mid_cin = mac_tools::compute_glide_duration_ms_with_speed(100.0, 100.0, 500.0, 100.0, Some("cinematic"));
        assert!((72..=210).contains(&mid_fast));
        assert!((165..=520).contains(&mid_cin));
        assert!(mid_fast < mid && mid < mid_cin);

        // Drag duration is deliberately calmer than free pointer glide
        let drag_mid = mac_tools::compute_drag_duration_ms(100.0, 100.0, 500.0, 100.0, Some("balanced"));
        assert!(drag_mid >= mid && (165..=460).contains(&drag_mid));

        // Natural ease curve & micro-arc Bezier endpoints + smooth monotonicity
        assert_eq!(mac_tools::ease_in_out_natural(0.0), 0.0);
        assert_eq!(mac_tools::ease_in_out_natural(1.0), 1.0);
        assert!((mac_tools::ease_in_out_natural(0.5) - 0.5).abs() < 1e-9);
        assert!(mac_tools::ease_in_out_natural(0.25) < 0.25);
        assert!(mac_tools::ease_in_out_natural(0.75) > 0.75);
        assert_eq!(mac_tools::sample_natural_arc_point(10.0, 20.0, 510.0, 20.0, 0.0), (10.0, 20.0));
        assert_eq!(mac_tools::sample_natural_arc_point(10.0, 20.0, 510.0, 20.0, 1.0), (510.0, 20.0));
        let (arc_mid_x, arc_mid_y) = mac_tools::sample_natural_arc_point(10.0, 20.0, 510.0, 20.0, 0.5);
        assert!((arc_mid_x - 260.0).abs() < 1e-6);
        assert!((arc_mid_y - 20.0).abs() > 2.0, "long glide should include a subtle perpendicular micro-arc");

        // Typing cadence slows slightly on punctuation and adapts for long texts
        let short_letter = mac_tools::compute_typing_delay_ms(20, 'a', 1);
        let short_punct = mac_tools::compute_typing_delay_ms(20, '。', 1);
        assert!(short_punct > short_letter);
        let long_letter = mac_tools::compute_typing_delay_ms(300, 'a', 1);
        assert!(long_letter < short_letter);

        // ASCII keycode mapping
        assert_eq!(mac_tools::ascii_to_keycode_and_shift('A'), Some((0x00, true)));
        assert_eq!(mac_tools::ascii_to_keycode_and_shift('a'), Some((0x00, false)));

        // Modifier flag parser
        assert_ne!(mac_tools::parse_modifier_flags(Some(&["cmd".into(), "shift".into()])), 0);
        assert_eq!(mac_tools::parse_modifier_flags(None), 0);

        // Hotkey formatting (MainView Keycap spaced style)
        assert_eq!(
            mac_tools::format_hotkey_label(&["cmd".into(), "shift".into(), "c".into()]),
            "⇧ ⌘ C"
        );
        assert_eq!(
            mac_tools::format_hotkey_label(&["cmd".into(), "space".into()]),
            "⌘ Space"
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

        // Native macOS mouse wheel scroll planner (kCGScrollEventUnitLine, 1 line = 10pt)
        let (empty_steps, empty_ms) = mac_tools::plan_native_wheel_scroll_steps(0, 0);
        assert!(empty_steps.is_empty());
        assert_eq!(empty_ms, 0);

        let (v_steps, v_ms) = mac_tools::plan_native_wheel_scroll_steps(0, -320);
        assert!(!v_steps.is_empty() && v_steps.len() <= 8);
        assert_eq!(v_ms, 16);
        assert_eq!(v_steps.iter().map(|s| s.0).sum::<i32>(), 0);
        assert_eq!(v_steps.iter().map(|s| s.1).sum::<i32>(), -32);

        let (h_steps, _) = mac_tools::plan_native_wheel_scroll_steps(210, -145);
        assert_eq!(h_steps.iter().map(|s| s.0).sum::<i32>(), 21);
        assert_eq!(h_steps.iter().map(|s| s.1).sum::<i32>(), -15);

        // Small non-zero scroll preserves direction with at least 1 native wheel line
        let (tiny_steps, _) = mac_tools::plan_native_wheel_scroll_steps(0, -5);
        assert_eq!(tiny_steps, vec![(0, -1)]);
        let (small_steps, _) = mac_tools::plan_native_wheel_scroll_steps(0, -30);
        assert_eq!(small_steps, vec![(0, -3)]);

        // Continuous sweep sample point planning & test-mode dispatch
        let sweep_pts = mac_tools::plan_sweep_sample_points(100.0, 800.0, 600.0, 800.0, 6);
        assert_eq!(sweep_pts.len(), 6);
        assert_eq!(sweep_pts[0], (100.0, 800.0));
        assert_eq!(sweep_pts[5], (600.0, 800.0));
        assert!((sweep_pts[1].0 - 200.0).abs() < 1e-6);
        assert_eq!(mac_tools::plan_sweep_sample_points(0.0, 0.0, 100.0, 0.0, 99).len(), 9);
        assert_eq!(mac_tools::plan_sweep_sample_points(0.0, 0.0, 100.0, 0.0, 1).len(), 2);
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
        let front_wechat = mac_tools::FrontmostInfo {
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
        assert!(mac_tools::app_hint_matches_frontmost("微信", &front_wechat));
        assert!(mac_tools::app_hint_matches_frontmost("WeChat.app", &front_wechat));
        assert!(!mac_tools::app_hint_matches_frontmost("Safari", &front_wechat));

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
        assert!(!mac_tools::should_exclude_capture_window(
            "Halo",
            "me.evanlong.halo",
            "Halo",
            4242,
            9999,
            3,
        ));
        assert!(!mac_tools::should_exclude_capture_window(
            "Halo 更新",
            "me.evanlong.halo",
            "Halo",
            4242,
            9999,
            3,
        ));
        assert!(!mac_tools::should_exclude_capture_window(
            "Recording Bar",
            "pl.maketheweb.cleanshotx",
            "CleanShot X",
            7777,
            9999,
            25,
        ));
        assert!(!mac_tools::should_exclude_capture_window(
            "Control Center",
            "com.apple.controlcenter",
            "Control Center",
            5555,
            9999,
            100,
        ));
        assert!(!mac_tools::should_exclude_capture_window(
            "Zoom Floating Bar",
            "us.zoom.xos",
            "zoom.us",
            6666,
            9999,
            25,
        ));
        assert!(!mac_tools::should_exclude_capture_window(
            "__halo_cursor_overlay__",
            "",
            "halo-cursor",
            9999,
            9999,
            1000,
        ));
        assert!(!mac_tools::should_exclude_capture_window(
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
        let (w14, h14) = mac_tools::compute_adaptive_capture_resolution(1512.0, 982.0, 2.0, 1920, false);
        assert_eq!((w14, h14), (1512, 982));

        // 2. 16" MacBook Pro (1728x1117 logical, 2x Retina): 1:1 logical even-aligned
        let (w16, h16) = mac_tools::compute_adaptive_capture_resolution(1728.0, 1117.0, 2.0, 1920, false);
        assert_eq!((w16, h16), (1728, 1116));

        // 3. 27" 4K/5K HiDPI (2560x1440 logical, 2x Retina): caps cleanly at 1920x1080 exact 16:9
        let (w27, h27) = mac_tools::compute_adaptive_capture_resolution(2560.0, 1440.0, 2.0, 1920, false);
        assert_eq!((w27, h27), (1920, 1080));

        // 4. Non-Retina 1x (1440x900): never upscales past physical pixels
        let (w1x, h1x) = mac_tools::compute_adaptive_capture_resolution(1440.0, 900.0, 1.0, 1920, false);
        assert_eq!((w1x, h1x), (1440, 900));

        // 5. Claude (Anthropic) on 14" MBP (1512x982): <= 1568 long edge, <= 1.15MP, ZERO pillarbox aspect drift!
        let (cw14, ch14) = mac_tools::compute_adaptive_capture_resolution(1512.0, 982.0, 2.0, 1920, true);
        assert!(cw14 <= 1568 && ch14 <= 1568);
        assert!((cw14 as u64) * (ch14 as u64) <= 1_150_000);
        let native_ratio_14 = 1512.0 / 982.0;
        let claude_ratio_14 = (cw14 as f64) / (ch14 as f64);
        assert!((claude_ratio_14 - native_ratio_14).abs() < 0.01);

        // 6. Claude (Anthropic) on 27" 16:9 (2560x1440): <= 1568, <= 1.15MP, exact 16:9 ratio
        let (cw27, ch27) = mac_tools::compute_adaptive_capture_resolution(2560.0, 1440.0, 2.0, 1920, true);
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
