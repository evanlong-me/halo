//! Independent macOS virtual cursor process controller.
//! Embeds the native `halo-cursor` Mach-O helper compiled in `build.rs`, extracts it
//! once to `~/Library/Application Support/me.evanlong.halo/halo-cursor`, and drives it
//! via stdin JSON lines so Halo's virtual pointer runs as an isolated OS process.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;

#[cfg(target_os = "macos")]
use std::io::Write;
#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt;
#[cfg(target_os = "macos")]
use std::path::PathBuf;
#[cfg(target_os = "macos")]
use std::process::{Child, Command, Stdio};

#[cfg(target_os = "macos")]
pub(super) const HELPER_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-cursor"));

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualCursorPayload {
    pub cmd: String, // "move" | "glide_step" | "click" | "right_click" | "drag_start" | "drag_move" | "drag_end" | "scroll" | "typing" | "hotkey" | "status" | "hide" | "point" | "circle" | "mode" | "clear_circle" | "clear_all"
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub dx: Option<f64>,
    pub dy: Option<f64>,
    pub duration: Option<f64>,
    pub label: Option<String>,
    pub mode: Option<String>, // "pointer" | "waveform" | "spinner" | "live"
    pub level: Option<f64>,
    pub follow: Option<bool>,
    pub force_follow: Option<bool>,
    pub resume_from_last: Option<bool>,
    pub hold_seconds: Option<f64>,
    pub shape: Option<String>, // "arrow" | "hand" | "open_hand" | "closed_hand" | "grab" | "ibeam" | "ibeam_vertical" | "crosshair" | "resize_ew" | "resize_ns" | "resize_nwse" | "resize_nesw" | "not_allowed" | "busy" | "drag_copy" | "drag_link" | "context_menu" | "zoom_in" | "zoom_out"
    pub style: Option<String>, // "auto" | "circle" | "underline" | "box" | "arrow" | "bracket"
    pub ime: Option<String>,
    pub badge: Option<String>,
    pub mirror_system_cursor: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireCommand<'a> {
    pub(super) cmd: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) height: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) dx: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) dy: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) label: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) mode: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) level: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) follow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) force_follow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) resume_from_last: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) hold_seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) shape: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) style: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) ime: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) badge: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) fps: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) mirror_system_cursor: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) new_stroke: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) progress: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) color: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) keep_existing: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) is_highlighter: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) text: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) visible_chars: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) font_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) auto_animate: Option<bool>,
}

impl<'a> WireCommand<'a> {
    pub(super) fn minimal(cmd: &'a str) -> Self {
        Self {
            cmd,
            x: None,
            y: None,
            width: None,
            height: None,
            dx: None,
            dy: None,
            duration: None,
            label: None,
            mode: None,
            level: None,
            follow: None,
            force_follow: None,
            resume_from_last: None,
            hold_seconds: None,
            shape: None,
            style: None,
            ime: None,
            badge: None,
            fps: None,
            mirror_system_cursor: None,
            new_stroke: None,
            progress: None,
            color: None,
            keep_existing: None,
            is_highlighter: None,
            text: None,
            visible_chars: None,
            font_size: None,
            auto_animate: None,
        }
    }
}

#[cfg(target_os = "macos")]
pub(super) struct CursorState {
    pub(super) child: Option<Child>,
    pub(super) last_x: f64,
    pub(super) last_y: f64,
    pub(super) detached: bool,
    pub(super) resume_pos: Option<(f64, f64)>,
}

#[cfg(target_os = "macos")]
pub(super) static DAEMON: Mutex<Option<CursorState>> = Mutex::new(None);

#[cfg(not(target_os = "macos"))]
pub(super) static _DUMMY: Mutex<()> = Mutex::new(());

#[cfg(target_os = "macos")]
pub(super) fn ensure_helper_binary() -> Result<PathBuf, String> {
    let base = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Application Support/me.evanlong.halo");
    std::fs::create_dir_all(&base).map_err(|e| format!("create helper dir failed: {e}"))?;
    let bin_path = base.join("halo-cursor");

    let needs_write = match std::fs::read(&bin_path) {
        Ok(existing) => existing != HELPER_BYTES,
        Err(_) => true,
    };

    if needs_write {
        let tmp_path = base.join(format!("halo-cursor.tmp.{}", std::process::id()));
        std::fs::write(&tmp_path, HELPER_BYTES)
            .map_err(|e| format!("write halo-cursor helper failed: {e}"))?;
        let mut perms = std::fs::metadata(&tmp_path)
            .map_err(|e| format!("metadata failed: {e}"))?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&tmp_path, perms)
            .map_err(|e| format!("chmod helper failed: {e}"))?;
        std::fs::rename(&tmp_path, &bin_path)
            .map_err(|e| format!("rename helper failed: {e}"))?;
    }

    Ok(bin_path)
}

#[cfg(target_os = "macos")]
pub(super) fn spawn_helper() -> Result<Child, String> {
    let bin = ensure_helper_binary()?;
    Command::new(bin)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("spawn halo-cursor failed: {e}"))
}

/// Returns the OS PID of the currently running `halo-cursor` overlay helper process, if spawned.
/// Used by ScreenCaptureKit window filtering so Halo's own screen recognition strictly excludes
/// the virtual cursor & circle overlay windows while keeping them visible to external screen recorders.
pub fn helper_pid() -> Option<i32> {
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            return None;
        }
        let guard = DAEMON.lock().ok()?;
        let state = guard.as_ref()?;
        let child = state.child.as_ref()?;
        Some(child.id() as i32)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// Adjusts the virtual cursor overlay's animation cadence (e.g. 60Hz during concurrent screen
/// recording vs 120Hz normally) without waking a hidden cursor.
pub fn set_recording_cadence(recording_active: bool) {
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            return;
        }
        let fps = if recording_active { 60 } else { 120 };
        if let Ok(mut guard) = DAEMON.lock()
            && let Some(state) = guard.as_mut()
            && let Some(child) = state.child.as_mut()
            && let Some(stdin) = child.stdin.as_mut()
        {
            let line = format!(r#"{{"cmd":"set_fps","fps":{fps}}}"#) + "\n";
            let _ = stdin.write_all(line.as_bytes());
            let _ = stdin.flush();
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = recording_active;
    }
}

/// Always returns the live macOS real system cursor position (simulated cursor removed).
pub fn current_anchor_position() -> (f64, f64) {
    #[cfg(target_os = "macos")]
    {
        crate::ffi::cursor_location()
    }
    #[cfg(not(target_os = "macos"))]
    {
        (0.0, 0.0)
    }
}


