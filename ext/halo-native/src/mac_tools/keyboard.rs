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
use super::bridge::*;
use super::capture::*;
use super::mouse_helpers::*;
use super::state::*;

pub fn key_name_to_keycode(name: &str) -> Option<u16> {
    match name.trim().to_ascii_lowercase().as_str() {
        "a" => Some(0x00),
        "s" => Some(0x01),
        "d" => Some(0x02),
        "f" => Some(0x03),
        "h" => Some(0x04),
        "g" => Some(0x05),
        "z" => Some(0x06),
        "x" => Some(0x07),
        "c" => Some(0x08),
        "v" => Some(0x09),
        "b" => Some(0x0b),
        "q" => Some(0x0c),
        "w" => Some(0x0d),
        "e" => Some(0x0e),
        "r" => Some(0x0f),
        "y" => Some(0x10),
        "t" => Some(0x11),
        "1" => Some(0x12),
        "2" => Some(0x13),
        "3" => Some(0x14),
        "4" => Some(0x15),
        "6" => Some(0x16),
        "5" => Some(0x17),
        "=" | "equal" => Some(0x18),
        "9" => Some(0x19),
        "7" => Some(0x1a),
        "-" | "minus" => Some(0x1b),
        "8" => Some(0x1c),
        "0" => Some(0x1d),
        "]" => Some(0x1e),
        "o" => Some(0x1f),
        "u" => Some(0x20),
        "[" => Some(0x21),
        "i" => Some(0x22),
        "p" => Some(0x23),
        "return" | "enter" => Some(0x24),
        "l" => Some(0x25),
        "j" => Some(0x26),
        "'" => Some(0x27),
        "k" => Some(0x28),
        ";" => Some(0x29),
        "\\" => Some(0x2a),
        "," => Some(0x2b),
        "/" => Some(0x2c),
        "n" => Some(0x2d),
        "m" => Some(0x2e),
        "." => Some(0x2f),
        "tab" => Some(0x30),
        "space" => Some(0x31),
        "`" | "grave" => Some(0x32),
        "delete" | "backspace" => Some(0x33),
        "escape" | "esc" => Some(0x35),
        "f17" => Some(0x40),
        "f18" => Some(0x4f),
        "f19" => Some(0x50),
        "f20" => Some(0x5a),
        "f5" => Some(0x60),
        "f6" => Some(0x61),
        "f7" => Some(0x62),
        "f3" => Some(0x63),
        "f8" => Some(0x64),
        "f9" => Some(0x65),
        "f11" => Some(0x67),
        "f13" => Some(0x69),
        "f16" => Some(0x6a),
        "f14" => Some(0x6b),
        "f10" => Some(0x6d),
        "f12" => Some(0x6f),
        "f15" => Some(0x71),
        "home" => Some(0x73),
        "pageup" => Some(0x74),
        "forwarddelete" => Some(0x75),
        "f4" => Some(0x76),
        "end" => Some(0x77),
        "f2" => Some(0x78),
        "pagedown" => Some(0x79),
        "f1" => Some(0x7a),
        "left" | "arrowleft" => Some(0x7b),
        "right" | "arrowright" => Some(0x7c),
        "down" | "arrowdown" => Some(0x7d),
        "up" | "arrowup" => Some(0x7e),
        _ => None,
    }
}

pub fn parse_modifier_flags(modifiers: Option<&[String]>) -> u64 {
    let Some(list) = modifiers else {
        return 0;
    };
    #[cfg(target_os = "macos")]
    let (flag_cmd, flag_ctrl, flag_alt, flag_shift, flag_fn) = (
        ffi::kCGEventFlagMaskCommand,
        ffi::kCGEventFlagMaskControl,
        ffi::kCGEventFlagMaskAlternate,
        ffi::kCGEventFlagMaskShift,
        ffi::kCGEventFlagMaskSecondaryFn,
    );
    #[cfg(not(target_os = "macos"))]
    let (flag_cmd, flag_ctrl, flag_alt, flag_shift, flag_fn) = (
        0x0010_0000_u64,
        0x0004_0000_u64,
        0x0008_0000_u64,
        0x0002_0000_u64,
        0x0080_0000_u64,
    );
    let mut flags = 0_u64;
    for raw in list {
        match raw.trim().to_ascii_lowercase().as_str() {
            "cmd" | "command" | "meta" | "super" => flags |= flag_cmd,
            "ctrl" | "control" => flags |= flag_ctrl,
            "opt" | "option" | "alt" => flags |= flag_alt,
            "shift" => flags |= flag_shift,
            "fn" => flags |= flag_fn,
            _ => {}
        }
    }
    flags
}

/// Maps printable US-ANSI ASCII characters to `(virtual_keycode, shift_required)` so Halo can
/// emit genuine hardware keycodes through the active macOS keyboard layout / IME.
pub fn ascii_to_keycode_and_shift(ch: char) -> Option<(u16, bool)> {
    let pair = match ch {
        'a' => (0x00, false), 'A' => (0x00, true),
        's' => (0x01, false), 'S' => (0x01, true),
        'd' => (0x02, false), 'D' => (0x02, true),
        'f' => (0x03, false), 'F' => (0x03, true),
        'h' => (0x04, false), 'H' => (0x04, true),
        'g' => (0x05, false), 'G' => (0x05, true),
        'z' => (0x06, false), 'Z' => (0x06, true),
        'x' => (0x07, false), 'X' => (0x07, true),
        'c' => (0x08, false), 'C' => (0x08, true),
        'v' => (0x09, false), 'V' => (0x09, true),
        'b' => (0x0b, false), 'B' => (0x0b, true),
        'q' => (0x0c, false), 'Q' => (0x0c, true),
        'w' => (0x0d, false), 'W' => (0x0d, true),
        'e' => (0x0e, false), 'E' => (0x0e, true),
        'r' => (0x0f, false), 'R' => (0x0f, true),
        'y' => (0x10, false), 'Y' => (0x10, true),
        't' => (0x11, false), 'T' => (0x11, true),
        '1' => (0x12, false), '!' => (0x12, true),
        '2' => (0x13, false), '@' => (0x13, true),
        '3' => (0x14, false), '#' => (0x14, true),
        '4' => (0x15, false), '$' => (0x15, true),
        '6' => (0x16, false), '^' => (0x16, true),
        '5' => (0x17, false), '%' => (0x17, true),
        '=' => (0x18, false), '+' => (0x18, true),
        '9' => (0x19, false), '(' => (0x19, true),
        '7' => (0x1a, false), '&' => (0x1a, true),
        '-' => (0x1b, false), '_' => (0x1b, true),
        '8' => (0x1c, false), '*' => (0x1c, true),
        '0' => (0x1d, false), ')' => (0x1d, true),
        ']' => (0x1e, false), '}' => (0x1e, true),
        'o' => (0x1f, false), 'O' => (0x1f, true),
        'u' => (0x20, false), 'U' => (0x20, true),
        '[' => (0x21, false), '{' => (0x21, true),
        'i' => (0x22, false), 'I' => (0x22, true),
        'p' => (0x23, false), 'P' => (0x23, true),
        'l' => (0x25, false), 'L' => (0x25, true),
        'j' => (0x26, false), 'J' => (0x26, true),
        '\'' => (0x27, false), '"' => (0x27, true),
        'k' => (0x28, false), 'K' => (0x28, true),
        ';' => (0x29, false), ':' => (0x29, true),
        '\\' => (0x2a, false), '|' => (0x2a, true),
        ',' => (0x2b, false), '<' => (0x2b, true),
        '/' => (0x2c, false), '?' => (0x2c, true),
        'n' => (0x2d, false), 'N' => (0x2d, true),
        'm' => (0x2e, false), 'M' => (0x2e, true),
        '.' => (0x2f, false), '>' => (0x2f, true),
        ' ' => (0x31, false),
        '`' => (0x32, false), '~' => (0x32, true),
        _ => return None,
    };
    Some(pair)
}

pub fn parse_modifiers_and_key(keys: &[String]) -> Result<(u16, u64), String> {
    #[cfg(target_os = "macos")]
    let (flag_cmd, flag_ctrl, flag_alt, flag_shift, flag_fn) = (
        ffi::kCGEventFlagMaskCommand,
        ffi::kCGEventFlagMaskControl,
        ffi::kCGEventFlagMaskAlternate,
        ffi::kCGEventFlagMaskShift,
        ffi::kCGEventFlagMaskSecondaryFn,
    );
    #[cfg(not(target_os = "macos"))]
    let (flag_cmd, flag_ctrl, flag_alt, flag_shift, flag_fn) = (
        0x0010_0000_u64,
        0x0004_0000_u64,
        0x0008_0000_u64,
        0x0002_0000_u64,
        0x0080_0000_u64,
    );

    let mut flags: u64 = 0;
    let mut main_key: Option<u16> = None;

    for raw in keys {
        let lower = raw.trim().to_ascii_lowercase();
        match lower.as_str() {
            "cmd" | "command" | "meta" | "super" => flags |= flag_cmd,
            "ctrl" | "control" => flags |= flag_ctrl,
            "opt" | "option" | "alt" => flags |= flag_alt,
            "shift" => flags |= flag_shift,
            "fn" => flags |= flag_fn,
            _ => {
                let code = key_name_to_keycode(&lower)
                    .ok_or_else(|| format!("Unsupported key name: {raw}"))?;
                main_key = Some(code);
            }
        }
    }

    let keycode = main_key.ok_or_else(|| "No non-modifier key provided".to_string())?;
    Ok((keycode, flags))
}

pub fn keyboard_hotkey(keys: &[String]) -> Result<(), String> {
    let (keycode, flags) = parse_modifiers_and_key(keys)?;
    #[cfg(target_os = "macos")]
    {
        if !ffi::is_accessibility_trusted() {
            return Err("Accessibility permission is not granted".into());
        }
        let _action_epoch = GuiActionEpochGuard::begin(false);
        let badge = format_hotkey_label(keys);
        if !badge.is_empty() {
            let _ = cursor_daemon::send_hotkey(Some(&badge));
        }
        let _ = crate::sfx_daemon::play("key");
        ffi::keyboard_hotkey(keycode, flags);
        std::thread::sleep(Duration::from_millis(12));
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (keycode, flags);
        Err("keyboard_hotkey is only supported on macOS".into())
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardTypeResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focused_role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focused_editable: Option<bool>,
}

pub fn keyboard_type(
    text: &str,
    press_enter: bool,
    use_active_ime: bool,
    speed: Option<&str>,
) -> Result<KeyboardTypeResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (text, press_enter, use_active_ime, speed);
        return Err("keyboard_type is only supported on macOS".into());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = use_active_ime;
        let is_instant = matches!(
            speed.map(|s| s.trim().to_ascii_lowercase()).as_deref(),
            Some("instant") | Some("execution")
        );
        if !ffi::is_accessibility_trusted() {
            return Err("Accessibility permission is not granted".into());
        }

        let focused_role: Option<String> = None;
        let focused_editable: Option<bool> = None;

        let clean_text: String = text.chars().filter(|&c| c != '\r').collect();
        let chars: Vec<char> = clean_text.chars().collect();
        let total = chars.len();
        if total == 0 && !press_enter {
            return Ok(KeyboardTypeResult {
                ok: true,
                focused_role,
                focused_editable,
            });
        }
        let _action_epoch = GuiActionEpochGuard::begin(false);
        let my_gen = INPUT_CANCEL_GEN.load(Ordering::SeqCst);
        let (anchor_x, anchor_y) = cursor_daemon::current_anchor_position();

        // Keep the user's real cursor shape isolated when parked away from the virtual cursor
        ffi::refresh_real_cursor_shape_away_from(anchor_x, anchor_y);

        // Fixed status copy during text input: stays cleanly on "输入中" (zero width jitter/flicker).
        if total > 0 {
            let _ = cursor_daemon::send_typing(Some("输入中"), None);
        }

        // Pure CGEvent / transient pasteboard routing with zero AX element probing:
        //  1) Long/multiline text (or >=6 chars / CJK in instant Execution Mode) -> lossless transient NSPasteboard + ⌘V.
        //  2) Short text -> direct CGEvent keystrokes / Unicode CJK input.
        let is_secure = false;
        let mut pasted_ok = false;
        if total > 0 && should_use_transient_paste_for_speed(&clean_text, is_secure, speed) {
            if let Some(_pb_guard) = ffi::TransientPasteboardGuard::begin(&clean_text) {
                let pre_paste_ms = if is_instant { 8 } else { 16 };
                let post_paste_ms = if is_instant { 85 } else { 140 };
                if sleep_cancellable(pre_paste_ms, my_gen) {
                    let _ = crate::sfx_daemon::play("key");
                    ffi::keyboard_hotkey(0x09, ffi::kCGEventFlagMaskCommand);
                    // Wait for target app (including Electron/Chromium) to read pasteboard before RAII restore
                    let _ = sleep_cancellable(post_paste_ms, my_gen);
                    pasted_ok = true;
                } else {
                    return Ok(KeyboardTypeResult {
                        ok: false,
                        focused_role,
                        focused_editable,
                    });
                }
            }
        }

        if total > 0 && !pasted_ok {
            let burst_size = if is_instant {
                4
            } else if total <= 60 {
                1
            } else if total <= 160 {
                2
            } else {
                3
            };

            let mut last_sfx = Instant::now() - Duration::from_millis(100);
            let mut sfx_cycle: usize = 0;
            const KEY_SOUNDS: [&str; 3] = ["key", "key2", "key3"];

            let mut i = 0usize;
            while i < total {
                if INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                    return Ok(KeyboardTypeResult {
                        ok: false,
                        focused_role,
                        focused_editable,
                    });
                }

                let end = (i + burst_size).min(total);
                let mut last_ch = ' ';
                let mut has_surrogate = false;
                for (offset, &ch) in chars[i..end].iter().enumerate() {
                    let idx = i + offset;
                    let hold_ms = if is_instant {
                        2
                    } else {
                        // Deterministic organic press-hold variance (4..=10ms) to avoid robotic uniform timing
                        4 + (((idx.wrapping_mul(31) ^ (ch as usize)) % 7) as u64)
                    };
                    if ch == '\n' {
                        // Safe Shift+Return newline so chat apps don't prematurely send mid-paragraph
                        ffi::keyboard_type_unicode_char_ex('\n', 0x24, true, hold_ms);
                    } else if ch == '\t' {
                        ffi::keyboard_type_unicode_char_ex('\t', 0x30, false, hold_ms);
                    } else if let Some((kc, needs_shift)) = ascii_to_keycode_and_shift(ch) {
                        // Real macOS hardware keycode + Shift flag paired with Unicode override
                        // (authentic event.code/keyCode while 100% immune to active Chinese IME hijacking)
                        ffi::keyboard_type_unicode_char_ex(ch, kc, needs_shift, hold_ms);
                    } else {
                        if ch.len_utf16() == 2 {
                            has_surrogate = true;
                        }
                        ffi::keyboard_type_unicode_char_ex(ch, 0, false, hold_ms);
                    }
                    last_ch = ch;
                }

                // Crisp rhythmic keystroke SFX synced with streaming generation
                if !last_ch.is_whitespace() && last_sfx.elapsed() >= Duration::from_millis(44) {
                    let _ = crate::sfx_daemon::play(KEY_SOUNDS[sfx_cycle % KEY_SOUNDS.len()]);
                    sfx_cycle = sfx_cycle.wrapping_add(1);
                    last_sfx = Instant::now();
                }

                let base_delay = if is_instant {
                    2
                } else if total <= 60 {
                    compute_typing_delay_ms(total, last_ch, i).clamp(6, 16)
                } else {
                    8
                };
                let delay = if has_surrogate { base_delay + 10 } else { base_delay };
                i = end;
                if i < total && !sleep_cancellable(delay, my_gen) {
                    return Ok(KeyboardTypeResult {
                        ok: false,
                        focused_role,
                        focused_editable,
                    });
                }
            }
        }

        if INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
            return Ok(KeyboardTypeResult {
                ok: false,
                focused_role,
                focused_editable,
            });
        }

        if press_enter {
            // Allow autocomplete / IME / Electron input buffers to settle before submitting
            let enter_settle_ms = if is_instant { 24 } else { 50 };
            if !sleep_cancellable(enter_settle_ms, my_gen) {
                return Ok(KeyboardTypeResult {
                    ok: false,
                    focused_role,
                    focused_editable,
                });
            }
            let _ = cursor_daemon::send_hotkey(Some("↵"));
            let _ = crate::sfx_daemon::play("key2");
            ffi::keyboard_hotkey(0x24, 0);
        }
        Ok(KeyboardTypeResult {
            ok: true,
            focused_role,
            focused_editable,
        })
    }
}

