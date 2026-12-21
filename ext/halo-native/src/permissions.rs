//! Minimal macOS TCC permission probing, single-prompt authorization (no Settings conflict),
//! and System Settings deep-linking.
//!
//! Halo requests ONLY the 4 genuinely required permissions:
//!   1. Accessibility   — mouse/keyboard automation, AX UI tree, and global Push-to-Talk CGEventTap
//!   2. Screen Recording — ScreenCaptureKit multi-screen capture & realtime 1 FPS stream
//!   3. Microphone       — Push-to-Talk (Qwen3-ASR) & Full-Duplex Realtime voice calls
//!   4. Automation       — AppleScript / System Events window & app automation

use serde::Serialize;
use std::collections::HashSet;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
use crate::ffi;

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn halo_automation_check_system_events(ask_user_if_needed: i32) -> i32;
}

const PRIVACY_BASE: &str = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension";

static PROMPTED_PERMS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static AUTOMATION_CACHE: OnceLock<Mutex<Option<(Instant, String)>>> = OnceLock::new();
static SYSTEM_EVENTS_WAKE_LAST: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();

fn invalidate_automation_cache() {
    if let Some(m) = AUTOMATION_CACHE.get()
        && let Ok(mut guard) = m.lock()
    {
        *guard = None;
    }
}

fn mark_and_check_already_prompted(id: &str) -> bool {
    let set = PROMPTED_PERMS.get_or_init(|| Mutex::new(HashSet::new()));
    if let Ok(mut guard) = set.lock() {
        !guard.insert(id.to_string())
    } else {
        true
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionItem {
    pub id: String,
    pub name: String,
    pub category: String,
    pub status: String, // "granted" | "denied" | "unknown"
    pub required: bool,
    pub can_prompt: bool,
    pub settings_url: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeIdentity {
    pub executable: String,
    pub bundle_path: Option<String>,
    pub is_bundled: bool,
    pub pid: u32,
}

pub fn runtime_identity() -> RuntimeIdentity {
    let exe = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    let bundle_path = std::env::current_exe().ok().and_then(|p| {
        p.ancestors()
            .find(|a| a.extension().is_some_and(|e| e == "app"))
            .map(|a| a.display().to_string())
    });
    RuntimeIdentity {
        executable: exe,
        is_bundled: bundle_path.is_some(),
        bundle_path,
        pid: std::process::id(),
    }
}

/// Reveals Halo.app (or the running executable) directly in Finder so users can drag it
/// into Accessibility / Screen Recording if macOS does not auto-list it.
pub fn reveal_app_in_finder() -> Result<(), String> {
    let identity = runtime_identity();
    let target = identity.bundle_path.unwrap_or(identity.executable);
    if target.is_empty() {
        return Err("Unable to determine Halo bundle path".into());
    }
    let status = Command::new("/usr/bin/open")
        .args(["-R", &target])
        .status()
        .map_err(|e| format!("Failed to reveal in Finder: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("open -R exited with status {status}"))
    }
}

fn map_ae_permission_code(code: i32) -> Option<&'static str> {
    match code {
        1 => Some("granted"),
        0 => Some("denied"),
        -1 => Some("unknown"),
        _ => None, // -2 = procNotFound (-600) / target unavailable
    }
}

/// Inspects `ps -o pid=,state=` output lines to find any stopped (`T` state) PIDs.
/// macOS RunningBoard occasionally leaves `System Events` wedged in `STAT=T`, which causes
/// both `AEDeterminePermissionToAutomateTarget` and `osascript` to fail with `-600` even
/// when Automation permission is already granted in System Settings.
fn parse_stopped_pids(ps_output: &str) -> Vec<u32> {
    let mut stopped = Vec::new();
    for line in ps_output.lines() {
        let mut parts = line.split_whitespace();
        let Some(pid_str) = parts.next() else {
            continue;
        };
        let Some(state) = parts.next() else {
            continue;
        };
        if state.starts_with('T')
            && let Ok(pid) = pid_str.parse::<u32>()
            && pid > 1
        {
            stopped.push(pid);
        }
    }
    stopped
}

/// Ensures `System Events` is alive and responsive (recovering it if macOS left it wedged in
/// stopped `T` state) so `AEDeterminePermissionToAutomateTarget` can query TCC accurately.
#[cfg(target_os = "macos")]
fn wake_or_recover_system_events(force: bool) {
    if !force {
        let gate = SYSTEM_EVENTS_WAKE_LAST.get_or_init(|| Mutex::new(None));
        if let Ok(mut guard) = gate.lock() {
            if let Some(last) = *guard
                && last.elapsed() < Duration::from_secs(10)
            {
                return;
            }
            *guard = Some(Instant::now());
        }
    }

    // 1. If a `System Events` instance exists in stopped (`T`) state, terminate the wedged copy
    //    so LaunchServices spawns a healthy instance instead of returning -600 forever.
    if let Ok(pgrep) = Command::new("/usr/bin/pgrep")
        .args(["-x", "System Events"])
        .output()
        && pgrep.status.success()
    {
        let pids: Vec<String> = String::from_utf8_lossy(&pgrep.stdout)
            .split_whitespace()
            .filter(|s| s.chars().all(|c| c.is_ascii_digit()))
            .map(String::from)
            .collect();
        if !pids.is_empty() {
            let pid_csv = pids.join(",");
            if let Ok(ps) = Command::new("/bin/ps")
                .args(["-o", "pid=,state=", "-p", &pid_csv])
                .output()
            {
                let ps_text = String::from_utf8_lossy(&ps.stdout);
                for stopped_pid in parse_stopped_pids(&ps_text) {
                    let _ = Command::new("/bin/kill")
                        .args(["-9", &stopped_pid.to_string()])
                        .status();
                }
            }
        }
    }

    // 2. Launch `System Events` quietly in the background without activating or flashing UI.
    let _ = Command::new("/usr/bin/open")
        .args(["-g", "-j", "-b", "com.apple.systemevents"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[cfg(target_os = "macos")]
fn check_automation_system_events(ask_user_if_needed: bool, force_refresh: bool) -> String {
    if !force_refresh && !ask_user_if_needed {
        let cache = AUTOMATION_CACHE.get_or_init(|| Mutex::new(None));
        if let Ok(guard) = cache.lock()
            && let Some((at, ref status)) = *guard
            && at.elapsed() < Duration::from_secs(2)
        {
            return status.clone();
        }
    }

    let ask_flag = if ask_user_if_needed { 1 } else { 0 };
    let first_code = unsafe { halo_automation_check_system_events(ask_flag) };
    let result = if let Some(mapped) = map_ae_permission_code(first_code) {
        mapped.to_string()
    } else {
        // `-2` (`procNotFound` / `-600`): System Events is not running or stuck in `T` state.
        // Wake or recover it quietly and re-probe with Apple's native TCC API.
        wake_or_recover_system_events(force_refresh || ask_user_if_needed);
        let mut resolved: Option<&'static str> = None;
        for delay_ms in [120u64, 240u64, 360u64] {
            std::thread::sleep(Duration::from_millis(delay_ms));
            let retry_code = unsafe { halo_automation_check_system_events(ask_flag) };
            if let Some(mapped) = map_ae_permission_code(retry_code) {
                resolved = Some(mapped);
                break;
            }
        }
        // Never falsely report `"denied"` when the target simply wasn't reachable (`-600`).
        resolved.unwrap_or("unknown").to_string()
    };

    let cache = AUTOMATION_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), result.clone()));
    }
    result
}

#[cfg(not(target_os = "macos"))]
fn check_automation_system_events(_ask_user_if_needed: bool, _force_refresh: bool) -> String {
    "unknown".to_string()
}

pub fn check_all_permissions() -> Vec<PermissionItem> {
    #[cfg(target_os = "macos")]
    {
        // Probe all 4 TCC permissions concurrently using direct in-process macOS APIs.
        let (ax, screen, mic, automation) = std::thread::scope(|s| {
            let auto_h = s.spawn(|| check_automation_system_events(false, false));
            let mic_h = s.spawn(crate::audio_native::check_microphone_auth);
            let ax_res = if ffi::is_accessibility_trusted() {
                "granted"
            } else {
                "denied"
            };
            let screen_res = if ffi::preflight_screen_capture() {
                "granted"
            } else {
                "denied"
            };
            let mic_res = mic_h.join().unwrap_or_else(|_| "unknown".into());
            let auto_res = auto_h.join().unwrap_or_else(|_| "unknown".into());
            (ax_res, screen_res, mic_res, auto_res)
        });

        vec![
            PermissionItem {
                id: "accessibility".into(),
                name: "辅助功能 (Accessibility)".into(),
                category: "core".into(),
                status: ax.into(),
                required: true,
                can_prompt: true,
                settings_url: format!("{PRIVACY_BASE}?Privacy_Accessibility"),
                detail: "控制键鼠、读取界面 UI 树与全局按住说话热键".into(),
            },
            PermissionItem {
                id: "screen_recording".into(),
                name: "屏幕录制 (Screen Recording)".into(),
                category: "core".into(),
                status: screen.into(),
                required: true,
                can_prompt: true,
                settings_url: format!("{PRIVACY_BASE}?Privacy_ScreenCapture"),
                detail: "无痕观察屏幕内容，支撑实时语音与桌面操控".into(),
            },
            PermissionItem {
                id: "microphone".into(),
                name: "麦克风 (Microphone)".into(),
                category: "core".into(),
                status: mic,
                required: true,
                can_prompt: true,
                settings_url: format!("{PRIVACY_BASE}?Privacy_Microphone"),
                detail: "全局按住说话（本地听写）与全双工实时语音通话".into(),
            },
            PermissionItem {
                id: "automation".into(),
                name: "自动化 (Automation / AppleEvents)".into(),
                category: "core".into(),
                status: automation,
                required: true,
                can_prompt: true,
                settings_url: format!("{PRIVACY_BASE}?Privacy_Automation"),
                detail: "获取前台窗口标题并通过 AppleScript 操控 macOS 应用".into(),
            },
        ]
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

fn is_system_settings_running() -> bool {
    Command::new("/usr/bin/pgrep")
        .args(["-x", "System Settings"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

pub fn open_system_settings(url: &str) -> Result<(), String> {
    if !url.starts_with("x-apple.systempreferences:") {
        return Err("Invalid system settings URL".into());
    }

    let was_running = is_system_settings_running();

    let status = Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|e| format!("Failed to open System Settings: {e}"))?;

    if !status.success() {
        return Err(format!("open exited with status {status}"));
    }

    if !was_running {
        let target = url.to_string();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(650));
            let _ = Command::new("/usr/bin/open").arg(&target).status();
        });
    }

    Ok(())
}

/// Strictly single-path permission request:
/// - 1st click: invokes ONLY macOS's native permission prompt (which already includes its own
///   "Open System Settings" / "Allow" button — NEVER opens System Settings simultaneously!).
/// - 2nd click (if still not granted): opens the matching System Settings pane directly so
///   the user can toggle it manually when macOS suppresses repeat prompts.
pub fn request_permission(id: &str) -> Result<Vec<PermissionItem>, String> {
    #[cfg(target_os = "macos")]
    {
        match id {
            "accessibility" => {
                if !ffi::is_accessibility_trusted() {
                    if !mark_and_check_already_prompted("accessibility") {
                        let _ = ffi::request_accessibility_prompt();
                    } else {
                        open_system_settings(&format!("{PRIVACY_BASE}?Privacy_Accessibility"))?;
                    }
                }
            }
            "screen_recording" => {
                if !ffi::preflight_screen_capture() {
                    if !mark_and_check_already_prompted("screen_recording") {
                        let _ = ffi::request_screen_capture();
                    } else {
                        open_system_settings(&format!("{PRIVACY_BASE}?Privacy_ScreenCapture"))?;
                    }
                }
            }
            "microphone" => {
                let status = crate::audio_native::check_microphone_auth();
                if status != "granted" {
                    if status == "unknown" && !mark_and_check_already_prompted("microphone") {
                        std::thread::spawn(|| {
                            crate::audio_native::request_microphone_auth();
                        });
                    } else {
                        open_system_settings(&format!("{PRIVACY_BASE}?Privacy_Microphone"))?;
                    }
                }
            }
            "automation" => {
                invalidate_automation_cache();
                let current = check_automation_system_events(false, true);
                if current != "granted" {
                    if current == "unknown" && !mark_and_check_already_prompted("automation") {
                        // Must invoke AEDeterminePermissionToAutomateTarget(..., askUserIfNeeded=true)
                        // on a non-main thread per Apple documentation.
                        std::thread::spawn(|| {
                            let _ = check_automation_system_events(true, true);
                        });
                    } else {
                        open_system_settings(&format!("{PRIVACY_BASE}?Privacy_Automation"))?;
                    }
                }
            }
            other => {
                let items = check_all_permissions();
                if let Some(item) = items.into_iter().find(|p| p.id == other) {
                    open_system_settings(&item.settings_url)?;
                }
            }
        }
    }
    let _ = id;
    Ok(check_all_permissions())
}

/// Triggers ONLY the first ungranted core permission's native prompt (one at a time,
/// never opening System Settings at the same time to avoid dialog/window focus conflict).
pub fn request_all_core_permissions() -> Result<Vec<PermissionItem>, String> {
    #[cfg(target_os = "macos")]
    {
        let current = check_all_permissions();
        if let Some(pending) = current
            .iter()
            .find(|p| p.category == "core" && p.status != "granted")
        {
            return request_permission(&pending.id);
        }
        return Ok(current);
    }
    #[cfg(not(target_os = "macos"))]
    Ok(check_all_permissions())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_ae_permission_codes_and_detects_stopped_system_events_pids() {
        assert_eq!(map_ae_permission_code(1), Some("granted"));
        assert_eq!(map_ae_permission_code(0), Some("denied"));
        assert_eq!(map_ae_permission_code(-1), Some("unknown"));
        assert_eq!(map_ae_permission_code(-2), None);

        let sample = "54816 T\n56943 S\n58100 T+\n1 T\n";
        assert_eq!(parse_stopped_pids(sample), vec![54816, 58100]);
    }
}
