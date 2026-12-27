use serde::{Deserialize, Serialize};
use crate::{mac_tools, mcp_stdio, ptt_daemon, voice};
mod desktop;
mod system;
#[path = "voice.rs"]
mod voice_dispatch;
mod workspace;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct KeychainAccountArgs {

    account: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct KeychainSetArgs {
    account: String,
    value: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VerifyLicenseArgs {
    canonical: String,
    signature: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct OAuthLoopbackStartArgs {
    port: Option<u16>,
    path: Option<String>,
    timeout_secs: Option<u64>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct OAuthLoopbackPollArgs {
    session_id: Option<u64>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct CaptureArgs {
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
pub(super) struct PttStartArgs {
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
pub(super) struct PttCaptureArgs {
    target: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct StreamMicArgs {
    sample_rate: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StreamMicBargeInArgs {
    enabled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VoiceTranscribePcmArgs {
    base64_pcm: String,
    sample_rate: Option<u32>,
    engine: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VoiceTtsEnqueueArgs {
    turn_gen: u64,
    text: String,
    voice: Option<String>,
    instruct: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StreamMicMuteArgs {
    muted: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SfxPlayArgs {
    sound: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SfxToggleArgs {
    enabled: bool,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct UiTreeArgs {
    max_nodes: Option<usize>,
    include_system_overlays: Option<bool>,
    target_app: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct PermissionIdArgs {
    id: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct SettingsUrlArgs {
    url: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct TakeoverArgs {
    threshold_px: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct KeyboardTypeArgs {
    text: String,
    press_enter: Option<bool>,
    use_active_ime: Option<bool>,
    speed: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HotkeyArgs {
    keys: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ShellArgs {
    command: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct OpenArgs {
    app: Option<String>,
    url: Option<String>,
    path: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct ClipboardWriteArgs {
    text: Option<String>,
    image_path: Option<String>,
    file_paths: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PathArgs {
    path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FsReadArgs {
    path: String,
    max_bytes: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FsWriteArgs {
    path: String,
    content: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct DiscoverSkillsArgs {
    extra_dirs: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorkspaceWatchStartArgs {
    extra_skill_dirs: Option<Vec<String>>,
    knowledge_external_dirs: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorkspaceWatchNextArgs {
    after_seq: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReadSkillArgs {
    skill_md_path: String,
    relative_file: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct McpStdioCallArgs {
    config: mcp_stdio::McpStdioConfig,
    tool_name: String,
    arguments: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct McpStopArgs {
    id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FsAppendLineArgs {
    path: String,
    line: String,
    max_bytes: Option<u64>,
}

pub(super) fn parse_or_default<T: for<'de> Deserialize<'de> + Default>(payload: &str) -> Result<T, String> {
    let trimmed = payload.trim();
    if trimmed.is_empty() || trimmed == "{}" {
        Ok(T::default())
    } else {
        serde_json::from_str(trimmed).map_err(|e| format!("Invalid JSON payload: {e}"))
    }
}

pub(super) fn to_json<T: serde::Serialize>(val: &T) -> Result<String, String> {
    serde_json::to_string(val).map_err(|e| format!("JSON serialize error: {e}"))
}


pub fn dispatch(action: &str, payload: &str) -> Result<String, String> {
    if let Some(res) = desktop::try_dispatch(action, payload) { return res; }
    if let Some(res) = voice_dispatch::try_dispatch(action, payload) { return res; }
    if let Some(res) = workspace::try_dispatch(action, payload) { return res; }
    if let Some(res) = system::try_dispatch(action, payload) { return res; }
    Err(format!("Unknown MacBridge action: {action}"))
}

#[cfg(test)]
mod tests_motion;
