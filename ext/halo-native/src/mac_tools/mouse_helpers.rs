#![allow(unused_imports, dead_code)]
#[cfg(target_os = "macos")]
use crate::cursor_daemon;
#[cfg(target_os = "macos")]
use crate::ffi;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use super::mouse_math::*;
use super::mouse_canvas::*;

/// Computes deliberate, distance-adaptive drag duration (in ms) so sliders, selections,
/// window borders, and drag-and-drop targets track continuously without slipping.
pub fn compute_drag_duration_ms(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    speed: Option<&str>,
) -> u64 {
    let dist = ((to_x - from_x).powi(2) + (to_y - from_y).powi(2)).sqrt();
    let base = (130.0 + dist.sqrt() * 9.2 + dist * 0.065).clamp(165.0, 460.0);
    let (scale, lo, hi) = match speed.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("fast") => (0.74, 125.0, 350.0),
        Some("cinematic") | Some("slow") => (1.45, 240.0, 680.0),
        _ => (1.0, 165.0, 460.0),
    };
    (base * scale).clamp(lo, hi).round() as u64
}

/// Converts a requested scroll delta in pixels `(dx, dy)` into native macOS mouse wheel
/// `kCGScrollEventUnitLine` detent steps (`1 line = 10pt`, matching CoreGraphics's native
/// line-to-point mapping) with ZERO synthetic trackpad touch/momentum phases.
/// Returns `(steps, interval_ms)` where each `(lines_x, lines_y)` is posted as a native
/// hardware mouse-wheel notch via `CGEventPost(kCGHIDEventTap, ...)` and sums exactly to
/// the target line counts.
pub fn plan_native_wheel_scroll_steps(dx: i32, dy: i32) -> (Vec<(i32, i32)>, u64) {
    const INTERVAL_MS: u64 = 16;
    if dx == 0 && dy == 0 {
        return (Vec::new(), 0);
    }

    let to_lines = |px: i32| -> i32 {
        if px == 0 {
            return 0;
        }
        let rounded = (f64::from(px) / 10.0).round() as i32;
        if rounded == 0 {
            px.signum()
        } else {
            rounded
        }
    };

    let total_lx = to_lines(dx);
    let total_ly = to_lines(dy);
    let max_abs = total_lx.abs().max(total_ly.abs());
    // Aim for natural physical wheel notches (~4 lines per detent), capped to 1..=8 ticks
    let tick_count = ((max_abs + 3) / 4).clamp(1, 8) as usize;

    let mut steps = Vec::with_capacity(tick_count);
    let mut emitted_x = 0_i32;
    let mut emitted_y = 0_i32;
    for i in 1..=tick_count {
        let frac = (i as f64) / (tick_count as f64);
        let target_x = if i == tick_count {
            total_lx
        } else {
            (f64::from(total_lx) * frac).round() as i32
        };
        let target_y = if i == tick_count {
            total_ly
        } else {
            (f64::from(total_ly) * frac).round() as i32
        };
        let sx = target_x - emitted_x;
        let sy = target_y - emitted_y;
        emitted_x = target_x;
        emitted_y = target_y;
        if sx != 0 || sy != 0 {
            steps.push((sx, sy));
        }
    }

    if steps.is_empty() {
        steps.push((total_lx, total_ly));
    }

    (steps, INTERVAL_MS)
}

/// Computes ultra-snappy, adaptive per-character streaming cadence (in milliseconds) for typing.
pub fn compute_typing_delay_ms(total_chars: usize, ch: char, index: usize) -> u64 {
    let base: f64 = if total_chars <= 45 {
        4.0
    } else if total_chars <= 140 {
        2.5
    } else {
        1.5
    };
    let rhythm: f64 = match ch {
        '\n' => 6.0,
        '.' | ',' | '!' | '?' | ';' | ':' | '。' | '，' | '！' | '？' | '；' | '：' | '、' => 3.0,
        _ => 0.0,
    };
    let jitter: f64 = ((index.wrapping_mul(7) % 3) as f64) * 0.5;
    (base + rhythm + jitter).clamp(1.0, 12.0).round() as u64
}

/// Formats a shortcut key array into a clean canonical macOS keycap badge label (e.g. `⇧⌘C`, `⌘Space`).
pub fn format_hotkey_label(keys: &[String]) -> String {
    let mut has_ctrl = false;
    let mut has_opt = false;
    let mut has_shift = false;
    let mut has_cmd = false;
    let mut has_fn = false;
    let mut main = String::new();
    for raw in keys {
        let lower = raw.trim().to_ascii_lowercase();
        match lower.as_str() {
            "ctrl" | "control" => has_ctrl = true,
            "opt" | "option" | "alt" => has_opt = true,
            "shift" => has_shift = true,
            "cmd" | "command" | "meta" | "super" => has_cmd = true,
            "fn" => has_fn = true,
            "return" | "enter" => main = "↵".to_string(),
            "escape" | "esc" => main = "Esc".to_string(),
            "space" => main = "Space".to_string(),
            "tab" => main = "⇥".to_string(),
            "delete" | "backspace" => main = "⌫".to_string(),
            "up" | "arrowup" => main = "↑".to_string(),
            "down" | "arrowdown" => main = "↓".to_string(),
            "left" | "arrowleft" => main = "←".to_string(),
            "right" | "arrowright" => main = "→".to_string(),
            _ => {
                let t = raw.trim();
                if t.len() == 1 {
                    main = t.to_ascii_uppercase();
                } else {
                    main = t.to_string();
                }
            }
        }
    }
    let mut tokens: Vec<&str> = Vec::with_capacity(6);
    if has_fn {
        tokens.push("fn");
    }
    if has_ctrl {
        tokens.push("⌃");
    }
    if has_opt {
        tokens.push("⌥");
    }
    if has_shift {
        tokens.push("⇧");
    }
    if has_cmd {
        tokens.push("⌘");
    }
    if !main.is_empty() {
        tokens.push(&main);
    }
    tokens.join(" ")
}

/// Decides whether `keyboard_type` should route through lossless transient multi-UTI clipboard
/// paste (fast, exact multiline/formatting preservation, low synthetic-keystroke footprint)
/// vs. hybrid real-keycode ASCII + `CGEvent` Unicode streaming.
pub fn should_use_transient_paste(clean_text: &str, is_secure_field: bool) -> bool {
    if is_secure_field || clean_text.is_empty() {
        return false;
    }
    let char_count = clean_text.chars().count();
    let newline_count = clean_text.chars().filter(|&c| c == '\n').count();
    char_count > 120 || newline_count >= 2 || (char_count > 32 && newline_count >= 1)
}

pub fn should_use_transient_paste_for_speed(
    clean_text: &str,
    is_secure_field: bool,
    speed: Option<&str>,
) -> bool {
    if is_secure_field || clean_text.is_empty() {
        return false;
    }
    if matches!(
        speed.map(|s| s.trim().to_ascii_lowercase()).as_deref(),
        Some("instant") | Some("execution")
    ) {
        return clean_text.chars().count() >= 6
            || clean_text.contains('\n')
            || !clean_text.is_ascii();
    }
    should_use_transient_paste(clean_text, is_secure_field)
}

