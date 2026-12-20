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
const HELPER_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-cursor"));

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
struct WireCommand<'a> {
    cmd: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dx: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dy: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    level: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    follow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    force_follow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resume_from_last: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hold_seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shape: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    style: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ime: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    badge: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fps: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mirror_system_cursor: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    new_stroke: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    progress: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    keep_existing: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_highlighter: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    visible_chars: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    font_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_animate: Option<bool>,
}

impl<'a> WireCommand<'a> {
    fn minimal(cmd: &'a str) -> Self {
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
struct CursorState {
    child: Option<Child>,
    last_x: f64,
    last_y: f64,
    detached: bool,
    resume_pos: Option<(f64, f64)>,
}

#[cfg(target_os = "macos")]
static DAEMON: Mutex<Option<CursorState>> = Mutex::new(None);

#[cfg(not(target_os = "macos"))]
static _DUMMY: Mutex<()> = Mutex::new(());

#[cfg(target_os = "macos")]
fn ensure_helper_binary() -> Result<PathBuf, String> {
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
fn spawn_helper() -> Result<Child, String> {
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

#[allow(clippy::too_many_arguments)]
pub fn send_ex(
    cmd: &str,
    x: Option<f64>,
    y: Option<f64>,
    label: Option<&str>,
    mode: Option<&str>,
    level: Option<f64>,
    follow: Option<bool>,
    hold_seconds: Option<f64>,
) -> Result<(), String> {
    send_full(
        cmd,
        x,
        y,
        None,
        None,
        None,
        None,
        None,
        label,
        mode,
        level,
        follow,
        None,
        None,
        hold_seconds,
        None,
        None,
        None,
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn send_full(
    cmd: &str,
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    dx: Option<f64>,
    dy: Option<f64>,
    duration: Option<f64>,
    label: Option<&str>,
    mode: Option<&str>,
    level: Option<f64>,
    _follow: Option<bool>,
    force_follow: Option<bool>,
    resume_from_last: Option<bool>,
    hold_seconds: Option<f64>,
    shape: Option<&str>,
    style: Option<&str>,
    ime: Option<&str>,
    badge: Option<&str>,
    mirror_system_cursor: Option<bool>,
) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (
            cmd,
            x,
            y,
            width,
            height,
            dx,
            dy,
            duration,
            label,
            mode,
            level,
            _follow,
            force_follow,
            resume_from_last,
            hold_seconds,
            shape,
            style,
            ime,
            badge,
            mirror_system_cursor,
        );
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            return Ok(());
        }

        let mut guard = DAEMON
            .lock()
            .map_err(|_| "cursor daemon mutex poisoned".to_string())?;

        let is_clear_cmd = matches!(cmd, "hide" | "clear_circle" | "clear_all");
        let is_passive_cmd = is_clear_cmd || cmd == "audio_level" || cmd == "refresh_circle_hold";
        if is_passive_cmd && guard.is_none() {
            return Ok(());
        }

        let state = guard.get_or_insert_with(|| {
            let (lw, lh) = crate::ffi::main_display_bounds();
            CursorState {
                child: None,
                last_x: lw * 0.5,
                last_y: lh * 0.44,
                detached: false,
                resume_pos: None,
            }
        });

        let needs_spawn = match state.child.as_mut() {
            Some(c) => matches!(c.try_wait(), Ok(Some(_)) | Err(_)),
            None => true,
        };
        if needs_spawn {
            if is_passive_cmd {
                if cmd == "clear_all" {
                    state.resume_pos = None;
                }
                if is_clear_cmd {
                    state.detached = false;
                }
                return Ok(());
            }
            state.child = Some(spawn_helper()?);
            state.detached = false;
        }

        // Companion HUD always tracks the real macOS system pointer (no detached simulated cursor).
        state.detached = false;
        state.resume_pos = None;
        if let (Some(nx), Some(ny)) = (x, y) {
            state.last_x = nx;
            state.last_y = ny;
        }
        let effective_follow = Some(true);
        let send_coords = x.is_some() && y.is_some();
        let safe_label_owned: Option<String> = label.map(|s| {
            let single_line: String = s
                .replace(['\r', '\n', '\t'], " ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if single_line.chars().count() > 28 {
                let mut truncated: String = single_line.chars().take(27).collect();
                truncated.push('…');
                truncated
            } else {
                single_line
            }
        });
        let safe_badge_owned: Option<String> = badge.map(|b| {
            b.replace(['\r', '\n', '\t'], " ")
                .trim()
                .chars()
                .take(8)
                .collect()
        });
        let wire = WireCommand {
            cmd,
            x: if send_coords { x } else { None },
            y: if send_coords { y } else { None },
            width,
            height,
            dx,
            dy,
            duration,
            label: safe_label_owned.as_deref(),
            mode,
            level,
            follow: effective_follow,
            force_follow,
            resume_from_last,
            hold_seconds,
            shape,
            style,
            ime,
            badge: safe_badge_owned.as_deref(),
            fps: None,
            mirror_system_cursor,
            new_stroke: None,
            progress: None,
            color: None,
            keep_existing: None,
            is_highlighter: None,
            text: None,
            visible_chars: None,
            font_size: None,
            auto_animate: None,
        };
        let mut line = serde_json::to_string(&wire)
            .map_err(|e| format!("serialize cursor command failed: {e}"))?;
        line.push('\n');

        if let Some(child) = state.child.as_mut()
            && let Some(stdin) = child.stdin.as_mut()
            && stdin.write_all(line.as_bytes()).is_err()
        {
            if !is_clear_cmd {
                state.child = Some(spawn_helper()?);
                if let Some(c2) = state.child.as_mut()
                    && let Some(s2) = c2.stdin.as_mut()
                {
                    let _ = s2.write_all(line.as_bytes());
                    let _ = s2.flush();
                }
            }
        } else if let Some(child) = state.child.as_mut()
            && let Some(stdin) = child.stdin.as_mut()
        {
            let _ = stdin.flush();
        }

        Ok(())
    }
}

pub fn send(cmd: &str, x: Option<f64>, y: Option<f64>, label: Option<&str>) -> Result<(), String> {
    send_ex(cmd, x, y, label, None, None, None, None)
}

#[allow(dead_code)]
pub fn send_move(x: f64, y: f64, duration_sec: f64, label: Option<&str>, shape: Option<&str>) -> Result<(), String> {
    send_full(
        "move",
        Some(x),
        Some(y),
        None,
        None,
        None,
        None,
        Some(duration_sec),
        label,
        None,
        None,
        None,
        None,
        None,
        None,
        shape,
        None,
        None,
        None,
        None,
    )
}

/// Lockstep 120Hz glide frame driven directly by Rust's native continuous `CGEvent` stream.
pub fn send_glide_step(
    x: f64,
    y: f64,
    label: Option<&str>,
    shape: Option<&str>,
    mirror_system_cursor: bool,
) -> Result<(), String> {
    send_full(
        "glide_step",
        Some(x),
        Some(y),
        None,
        None,
        None,
        None,
        None,
        label,
        None,
        None,
        None,
        None,
        None,
        None,
        shape,
        None,
        None,
        None,
        Some(mirror_system_cursor),
    )
}

#[allow(dead_code)]
pub fn send_with_shape(
    cmd: &str,
    x: Option<f64>,
    y: Option<f64>,
    label: Option<&str>,
    shape: Option<&str>,
) -> Result<(), String> {
    send_full(
        cmd, x, y, None, None, None, None, None, label, None, None, None, None, None, None, shape,
        None, None, None, None,
    )
}

pub fn send_with_shape_and_mirror(
    cmd: &str,
    x: Option<f64>,
    y: Option<f64>,
    label: Option<&str>,
    shape: Option<&str>,
    mirror_system_cursor: Option<bool>,
) -> Result<(), String> {
    send_full(
        cmd,
        x,
        y,
        None,
        None,
        None,
        None,
        None,
        label,
        None,
        None,
        None,
        None,
        None,
        None,
        shape,
        None,
        None,
        None,
        mirror_system_cursor,
    )
}

#[allow(dead_code)]
pub fn send_scroll(
    x: f64,
    y: f64,
    dx: f64,
    dy: f64,
    duration_sec: Option<f64>,
    label: Option<&str>,
) -> Result<(), String> {
    send_scroll_ex(x, y, dx, dy, duration_sec, label, None)
}

pub fn send_scroll_ex(
    x: f64,
    y: f64,
    dx: f64,
    dy: f64,
    duration_sec: Option<f64>,
    label: Option<&str>,
    mirror_system_cursor: Option<bool>,
) -> Result<(), String> {
    send_full(
        "scroll",
        Some(x),
        Some(y),
        None,
        None,
        Some(dx),
        Some(dy),
        duration_sec,
        label,
        None,
        None,
        None,
        None,
        None,
        None,
        Some("arrow"),
        None,
        None,
        None,
        mirror_system_cursor,
    )
}

pub fn send_typing(label: Option<&str>, ime: Option<&str>) -> Result<(), String> {
    send_full(
        "typing",
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        label,
        None,
        None,
        None,
        None,
        None,
        None,
        Some("ibeam"),
        None,
        ime,
        None,
        Some(false),
    )
}

pub fn send_hotkey(label: Option<&str>) -> Result<(), String> {
    send("hotkey", None, None, label)
}

/// No-op retained for compatibility: minimalist cursor HUD no longer renders audio-level animations.
#[allow(dead_code)]
pub fn send_audio_level(_level: f64) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "macos")]
fn write_wire_command(wire: &WireCommand<'_>, spawn_if_missing: bool) -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    let mut guard = DAEMON
        .lock()
        .map_err(|_| "cursor daemon mutex poisoned".to_string())?;
    if !spawn_if_missing && guard.is_none() {
        return Ok(());
    }
    let state = guard.get_or_insert_with(|| {
        let (lw, lh) = crate::ffi::main_display_bounds();
        CursorState {
            child: None,
            last_x: lw * 0.5,
            last_y: lh * 0.44,
            detached: false,
            resume_pos: None,
        }
    });
    let needs_spawn = match state.child.as_mut() {
        Some(c) => matches!(c.try_wait(), Ok(Some(_)) | Err(_)),
        None => true,
    };
    if needs_spawn {
        if !spawn_if_missing {
            return Ok(());
        }
        state.child = Some(spawn_helper()?);
    }
    if let (Some(nx), Some(ny)) = (wire.x, wire.y) {
        state.last_x = nx;
        state.last_y = ny;
    }
    let mut line = serde_json::to_string(wire)
        .map_err(|e| format!("serialize wire command failed: {e}"))?;
    line.push('\n');
    if let Some(child) = state.child.as_mut()
        && let Some(stdin) = child.stdin.as_mut()
    {
        if stdin.write_all(line.as_bytes()).is_err() && spawn_if_missing {
            state.child = Some(spawn_helper()?);
            if let Some(c2) = state.child.as_mut()
                && let Some(s2) = c2.stdin.as_mut()
            {
                let _ = s2.write_all(line.as_bytes());
                let _ = s2.flush();
            }
        } else {
            let _ = stdin.flush();
        }
    }
    Ok(())
}

/// Starts a live 120Hz real-cursor-traced screen annotation stroke on `halo-cursor`'s overlay.
#[allow(clippy::too_many_arguments)]
pub fn send_annotate_start_ex(
    cx: f64,
    cy: f64,
    width: f64,
    height: f64,
    style: &str,
    label: Option<&str>,
    color: Option<&str>,
    keep_existing: bool,
    is_highlighter: bool,
    hold_seconds: f64,
) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (cx, cy, width, height, style, label, color, keep_existing, is_highlighter, hold_seconds);
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut wire = WireCommand::minimal("annotate_start");
        wire.x = Some(cx);
        wire.y = Some(cy);
        wire.width = Some(width);
        wire.height = Some(height);
        wire.style = Some(style);
        wire.label = label;
        wire.color = color;
        wire.keep_existing = Some(keep_existing);
        wire.is_highlighter = Some(is_highlighter);
        wire.hold_seconds = Some(hold_seconds);
        write_wire_command(&wire, true)
    }
}

/// Streams a single 120Hz real-cursor vertex directly into `halo-cursor`'s live annotation path.
pub fn send_annotate_point(x: f64, y: f64, new_stroke: bool, progress: f64) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (x, y, new_stroke, progress);
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut wire = WireCommand::minimal("annotate_point");
        wire.x = Some(x);
        wire.y = Some(y);
        wire.new_stroke = Some(new_stroke);
        wire.progress = Some(progress.clamp(0.0, 1.0));
        write_wire_command(&wire, false)
    }
}

/// Starts a progressive on-screen text writing block (initially 0 visible chars).
#[allow(clippy::too_many_arguments)]
pub fn send_annotate_text_start(
    x: f64,
    y: f64,
    text: &str,
    color: Option<&str>,
    max_width: f64,
    font_size: f64,
    keep_existing: bool,
    hold_seconds: f64,
    auto_animate: bool,
) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (x, y, text, color, max_width, font_size, keep_existing, hold_seconds, auto_animate);
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut wire = WireCommand::minimal("annotate_text_start");
        wire.x = Some(x);
        wire.y = Some(y);
        wire.width = Some(max_width);
        wire.text = Some(text);
        wire.color = color;
        wire.font_size = Some(font_size);
        wire.keep_existing = Some(keep_existing);
        wire.hold_seconds = Some(hold_seconds);
        wire.auto_animate = Some(auto_animate);
        write_wire_command(&wire, true)
    }
}

/// Advances progressive on-screen text writing to `visible_chars` UTF-16 code units with live pen position.
pub fn send_annotate_text_step(visible_chars: usize, pen_x: f64, pen_y: f64) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (visible_chars, pen_x, pen_y);
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut wire = WireCommand::minimal("annotate_text_step");
        wire.visible_chars = Some(visible_chars);
        wire.x = Some(pen_x);
        wire.y = Some(pen_y);
        write_wire_command(&wire, false)
    }
}

/// Finishes progressive on-screen text writing and transitions smoothly to hold + fade.
pub fn send_annotate_text_finish(hold_seconds: f64) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = hold_seconds;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut wire = WireCommand::minimal("annotate_text_finish");
        wire.hold_seconds = Some(hold_seconds);
        write_wire_command(&wire, false)
    }
}

/// Finishes a live traced annotation and transitions it cleanly into the breathing hold + fade state.
pub fn send_annotate_finish(hold_seconds: f64, label: Option<&str>) -> Result<(), String> {
    send_full(
        "annotate_finish",
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        label,
        None,
        None,
        None,
        None,
        None,
        Some(hold_seconds),
        None,
        None,
        None,
        None,
        None,
    )
}

pub fn handle_payload(p: VirtualCursorPayload) -> Result<(), String> {
    if p.cmd == "clear_all" || p.cmd == "clear_circle" {
        crate::mac_tools::cancel_active_input();
    } else if p.cmd == "hide" {
        #[cfg(target_os = "macos")]
        crate::ffi::stop_hover_keep_alive();
    }
    if p.cmd == "point" || p.cmd == "circle" {
        let _ = crate::sfx_daemon::play("point");
    }
    send_full(
        &p.cmd,
        p.x,
        p.y,
        p.width,
        p.height,
        p.dx,
        p.dy,
        p.duration,
        p.label.as_deref(),
        p.mode.as_deref(),
        p.level,
        p.follow,
        p.force_follow,
        p.resume_from_last,
        p.hold_seconds,
        p.shape.as_deref(),
        p.style.as_deref(),
        p.ime.as_deref(),
        p.badge.as_deref(),
        p.mirror_system_cursor,
    )
}
