#![allow(unused_imports)]
use std::io::Write;
use super::process::*;

#[allow(clippy::too_many_arguments)]

use super::process::*;
use super::commands::*;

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
        crate::macos_tools::cancel_active_input();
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
