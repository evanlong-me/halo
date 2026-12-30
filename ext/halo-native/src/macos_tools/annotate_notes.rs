#![allow(unused_imports, dead_code)]
use super::mouse_math::compute_glide_duration_ms_with_speed;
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
use super::annotate_plan::*;
use super::capture::*;
use super::state::*;

pub(super) fn weighted_note_len(s: &str) -> f64 {
    s.chars()
        .map(|ch| {
            if ch.is_whitespace() {
                0.35
            } else if ch.is_ascii() {
                0.55
            } else {
                1.0
            }
        })
        .sum()
}

pub(super) fn split_long_note_segment(seg: &str, max_weighted: f64) -> Vec<String> {
    let trimmed = seg.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if weighted_note_len(trimmed) <= max_weighted {
        return vec![trimmed.to_string()];
    }

    let chars: Vec<char> = trimmed.chars().collect();
    let mut out: Vec<String> = Vec::new();
    let mut start = 0usize;

    while start < chars.len() {
        // Advance while under budget, tracking best natural break points
        let mut acc = 0.0f64;
        let mut idx = start;
        let mut last_sentence_break: Option<usize> = None;
        let mut last_clause_break: Option<usize> = None;

        while idx < chars.len() {
            let ch = chars[idx];
            let w = if ch.is_whitespace() {
                0.35
            } else if ch.is_ascii() {
                0.55
            } else {
                1.0
            };
            if acc + w > max_weighted && idx > start {
                break;
            }
            acc += w;
            idx += 1;
            let is_sentence = matches!(ch, '。' | '！' | '？' | '!' | '?' | '；' | ';')
                || (ch == '.'
                    && (idx >= chars.len()
                        || chars[idx].is_whitespace()
                        || !chars[idx].is_ascii_alphanumeric()));
            let is_clause = matches!(ch, '，' | ',' | '、' | '：' | ':' | ' ');
            if acc >= max_weighted * 0.35 {
                if is_sentence {
                    last_sentence_break = Some(idx);
                } else if is_clause {
                    last_clause_break = Some(idx);
                }
            }
        }

        let cut = if idx >= chars.len() {
            chars.len()
        } else if let Some(b) = last_sentence_break {
            b
        } else if let Some(b) = last_clause_break {
            b
        } else {
            idx.max(start + 1)
        };

        let chunk: String = chars[start..cut].iter().collect();
        let chunk_trimmed = chunk.trim();
        if !chunk_trimmed.is_empty() {
            out.push(chunk_trimmed.to_string());
        }
        start = cut;
        while start < chars.len() && chars[start].is_whitespace() {
            start += 1;
        }
    }

    out
}

/// Splits long on-screen text into clean, readable multi-card chunks along paragraph,
/// list-item, and sentence boundaries so nothing is ever truncated or clipped.
pub fn split_screen_note_cards(
    raw: &str,
    max_weighted_chars: f64,
    max_lines: usize,
    max_cards: usize,
) -> Vec<String> {
    let budget = max_weighted_chars.clamp(60.0, 260.0);
    let line_cap = max_lines.clamp(2, 12);
    let card_cap = max_cards.clamp(1, 12);

    let normalized = raw.replace("\r\n", "\n");
    let raw_lines: Vec<&str> = normalized
        .split('\n')
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if raw_lines.is_empty() {
        return Vec::new();
    }

    let mut pieces: Vec<String> = Vec::new();
    for line in raw_lines {
        pieces.extend(split_long_note_segment(line, budget));
    }
    if pieces.is_empty() {
        return Vec::new();
    }

    let mut cards: Vec<String> = Vec::new();
    let mut cur_lines: Vec<String> = Vec::new();
    let mut cur_weight = 0.0f64;

    for piece in pieces {
        let pw = weighted_note_len(&piece);
        let would_exceed = !cur_lines.is_empty()
            && (cur_lines.len() >= line_cap || (cur_weight + pw + 2.0) > budget);
        if would_exceed {
            cards.push(cur_lines.join("\n"));
            cur_lines.clear();
            cur_weight = 0.0;
        }
        cur_lines.push(piece);
        cur_weight += pw + 2.0;
    }
    if !cur_lines.is_empty() {
        cards.push(cur_lines.join("\n"));
    }

    // Merge tiny orphan trailing card into previous card if comfortable
    if cards.len() >= 2 {
        let last_w = weighted_note_len(cards.last().unwrap());
        let prev_w = weighted_note_len(&cards[cards.len() - 2]);
        let prev_lines = cards[cards.len() - 2].lines().count();
        if last_w < 16.0 && prev_w + last_w <= budget * 1.24 && prev_lines < line_cap + 1 {
            let tail = cards.pop().unwrap();
            if let Some(prev) = cards.last_mut() {
                prev.push('\n');
                prev.push_str(&tail);
            }
        }
    }

    // If genuinely huge (> card_cap), fold remaining tail cleanly into the final card
    if cards.len() > card_cap {
        let tail = cards.split_off(card_cap - 1).join("\n");
        cards.push(tail);
    }

    cards
}

/// Computes comfortable human reading hold time (seconds) based on total text length & card count.
pub fn compute_screen_note_hold_seconds(text: &str, card_count: usize) -> f64 {
    let reading_units: f64 = text
        .chars()
        .map(|ch| {
            if ch.is_whitespace() {
                0.2
            } else if ch.is_ascii() {
                0.45
            } else {
                1.0
            }
        })
        .sum();
    let extra_cards = card_count.saturating_sub(1) as f64;
    (5.5 + reading_units / 6.5 + extra_cards * 1.8).clamp(8.0, 45.0)
}

#[cfg(target_os = "macos")]
pub(super) fn estimate_note_card_height(card_text: &str, card_w: f64, font_size: f64) -> f64 {
    let inner_w = (card_w - 32.0).max(100.0);
    let line_h = font_size * 1.44;
    let mut total_lines = 0usize;
    for raw_line in card_text.split('\n') {
        if raw_line.is_empty() {
            total_lines += 1;
            continue;
        }
        let mut col_px = 0.0f64;
        let mut lines_here = 1usize;
        for ch in raw_line.chars() {
            let adv = if ch.is_ascii() {
                font_size * 0.56
            } else {
                font_size * 1.0
            };
            if col_px + adv > inner_w {
                col_px = adv;
                lines_here += 1;
            } else {
                col_px += adv;
            }
        }
        total_lines += lines_here;
    }
    (total_lines.max(1) as f64) * line_h + 32.0
}

/// Matches `ext/halo-cursor/src/controller/tick.rs` typewriter cadence (`18ms` per tick,
/// `step_scalars = 1/2/3`) plus a brief `220ms` inter-card breath so multi-card notes reveal
/// one card at a time instead of dumping together.
pub fn compute_auto_animate_card_ms(text: &str) -> u64 {
    let total_u16 = text.encode_utf16().count();
    if total_u16 == 0 {
        return 260;
    }
    let step_scalars = if total_u16 > 80 {
        3
    } else if total_u16 > 36 {
        2
    } else {
        1
    };
    let ticks = total_u16.div_ceil(step_scalars) as u64;
    (ticks * 18 + 220).clamp(260, 2_200)
}

/// Uses non-intrusive `halo-cursor` auto-animation (no real mouse hijacking) whenever
/// Accessibility permission is missing or Execution Mode requests `"instant"` / `"execution"` speed.
pub fn should_use_non_intrusive_note_animation(
    accessibility_trusted: bool,
    speed: Option<&str>,
) -> bool {
    !accessibility_trusted
        || matches!(
            speed.map(|s| s.trim().to_ascii_lowercase()).as_deref(),
            Some("instant") | Some("execution")
        )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run_single_progressive_card(
    text: &str,
    card_x: f64,
    card_y: f64,
    clamped_w: f64,
    font_size: f64,
    color: Option<&str>,
    keep_existing: bool,
    hold_sec: f64,
    speed: Option<&str>,
    is_multi_card: bool,
    is_last_card: bool,
    origin_x: f64,
    origin_y: f64,
    screen_w: f64,
    screen_h: f64,
    my_gen: u64,
) -> (bool, f64, f64) {
    let trusted = ffi::is_accessibility_trusted();
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return (true, card_x, card_y);
    }

    // Crisp, calm per-card reveal pace (snappier in multi-card batches so all cards appear cleanly)
    let base_per_char_ms: f64 = match speed.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("fast") | Some("instant") | Some("execution") => 18.0,
        Some("cinematic") | Some("slow") => 36.0,
        _ => if is_multi_card { 20.0 } else { 26.0 },
    };
    let max_card_ms = if is_multi_card { 1100.0 } else { 1800.0 };
    let target_total_ms = ((chars.len() as f64) * base_per_char_ms).clamp(180.0, max_card_ms);
    let step_chars = if chars.len() > 80 {
        3usize
    } else if chars.len() > 40 {
        2usize
    } else {
        1usize
    };
    let total_steps = chars.len().div_ceil(step_chars).max(1);
    let per_step_ms = (target_total_ms / (total_steps as f64)).clamp(12.0, 40.0).round() as u64;

    if should_use_non_intrusive_note_animation(trusted, speed) {
        if !keep_existing {
            let _ = crate::sfx_daemon::play("point");
        }
        let _ = cursor_daemon::send_annotate_text_start(
            card_x,
            card_y,
            text,
            color,
            clamped_w,
            font_size,
            keep_existing,
            hold_sec,
            true,
        );
        if !is_last_card {
            let wait_ms = compute_auto_animate_card_ms(text);
            let start = Instant::now();
            while start.elapsed().as_millis() < wait_ms as u128 {
                if INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                    return (false, card_x, card_y);
                }
                std::thread::sleep(Duration::from_millis(16));
            }
        }
        return (true, card_x, card_y);
    }

    // Approach writing start point smoothly with the real macOS cursor
    let (cur_x, cur_y) = cursor_daemon::current_anchor_position();
    let pen_start_x = card_x + 18.0;
    let pen_start_y = card_y + font_size * 0.9 + 12.0;
    let approach_ms = compute_glide_duration_ms_with_speed(cur_x, cur_y, pen_start_x, pen_start_y, speed);
    let approached = ffi::mouse_move_continuous(
        cur_x,
        cur_y,
        pen_start_x,
        pen_start_y,
        approach_ms,
        0,
        0,
        |px, py| {
            let _ = cursor_daemon::send_glide_step(px, py, Some("写字中…"), Some("ibeam"), false);
        },
        |_, _| {},
        || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
    );
    if !approached || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
        return (false, cur_x, cur_y);
    }

    let _ = crate::sfx_daemon::play("point");
    let _ = cursor_daemon::send_annotate_text_start(
        card_x,
        card_y,
        text,
        color,
        clamped_w,
        font_size,
        keep_existing,
        hold_sec,
        false,
    );

    let inner_w = (clamped_w - 32.0).max(120.0);
    let line_h = font_size * 1.44;
    let mut col_px = 0.0f64;
    let mut line_idx = 0usize;
    let mut prev_pen_x = pen_start_x;
    let mut prev_pen_y = pen_start_y;
    let mut utf16_count = 0usize;

    let mut i = 0usize;
    while i < chars.len() {
        if INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
            return (false, prev_pen_x, prev_pen_y);
        }
        let end = (i + step_chars).min(chars.len());
        for &ch in &chars[i..end] {
            utf16_count += ch.len_utf16();
            if ch == '\n' {
                col_px = 0.0;
                line_idx += 1;
            } else {
                let adv = if ch.is_ascii() {
                    font_size * 0.56
                } else {
                    font_size * 0.98
                };
                if col_px + adv > inner_w {
                    col_px = adv;
                    line_idx += 1;
                } else {
                    col_px += adv;
                }
            }
        }
        let pen_x = (card_x + 18.0 + col_px).clamp(origin_x + 12.0, origin_x + screen_w - 12.0);
        let pen_y = (card_y + 13.0 + font_size * 0.8 + (line_idx as f64) * line_h)
            .clamp(origin_y + 12.0, origin_y + screen_h - 12.0);
        let _ = cursor_daemon::send_annotate_text_step(utf16_count, pen_x, pen_y);
        let ok = ffi::mouse_write_step(
            prev_pen_x,
            prev_pen_y,
            pen_x,
            pen_y,
            per_step_ms,
            || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
        );
        prev_pen_x = pen_x;
        prev_pen_y = pen_y;
        if !ok {
            return (false, prev_pen_x, prev_pen_y);
        }
        i = end;
    }

    let _ = cursor_daemon::send_annotate_text_finish(hold_sec);
    (true, prev_pen_x, prev_pen_y)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run_progressive_screen_writing(
    text: &str,
    anchor_x: f64,
    anchor_y: f64,
    max_width: f64,
    font_size: f64,
    color: Option<&str>,
    keep_existing: bool,
    hold_sec: f64,
    speed: Option<&str>,
    origin_x: f64,
    origin_y: f64,
    screen_w: f64,
    screen_h: f64,
    my_gen: u64,
) -> (bool, f64, f64) {
    let clamped_w = max_width.clamp(180.0, (screen_w - 48.0).max(200.0));
    let safe_min_x = origin_x + 20.0;
    let safe_max_x = (origin_x + screen_w - clamped_w - 20.0).max(safe_min_x);
    let safe_min_y = origin_y + 44.0;
    let safe_max_y = (origin_y + screen_h - 48.0).max(safe_min_y + 120.0);

    let cards = split_screen_note_cards(text, 145.0, 5, 8);
    if cards.is_empty() {
        return (true, anchor_x.clamp(safe_min_x, safe_max_x), anchor_y.clamp(safe_min_y, safe_max_y));
    }

    let effective_hold = hold_sec
        .max(compute_screen_note_hold_seconds(text, cards.len()))
        .clamp(2.0, 60.0);
    let is_multi = cards.len() > 1;

    // Plan clean multi-card column flow so cursor traces directly onto each glass card's slot
    let gap = 12.0;
    let col_step = clamped_w + gap;
    let base_x = anchor_x.clamp(safe_min_x, safe_max_x);
    let base_y = anchor_y.clamp(safe_min_y, (safe_max_y - 80.0).max(safe_min_y));
    let prefer_left = (base_x + clamped_w * 0.5) > (origin_x + screen_w * 0.5);

    let mut cur_x = base_x;
    let mut cur_y = base_y;
    let mut col_idx = 0usize;
    let mut last_x = cur_x;
    let mut last_y = cur_y;

    for (idx, card_text) in cards.iter().enumerate() {
        let est_h = estimate_note_card_height(card_text, clamped_w, font_size);
        if idx > 0 && (cur_y + est_h > safe_max_y) {
            col_idx += 1;
            let shift = col_step * (col_idx as f64);
            let next_x = if prefer_left {
                if base_x - shift >= safe_min_x - 2.0 {
                    (base_x - shift).max(safe_min_x)
                } else {
                    (base_x + col_step).min(safe_max_x)
                }
            } else if base_x + shift <= safe_max_x + 2.0 {
                (base_x + shift).min(safe_max_x)
            } else {
                (base_x - col_step).max(safe_min_x)
            };
            cur_x = next_x;
            cur_y = base_y.min((safe_max_y - est_h).max(safe_min_y));
        }

        let card_keep = keep_existing || idx > 0;
        let is_last_card = idx + 1 == cards.len();
        let (ok, ex, ey) = run_single_progressive_card(
            card_text,
            cur_x,
            cur_y,
            clamped_w,
            font_size,
            color,
            card_keep,
            effective_hold,
            speed,
            is_multi,
            is_last_card,
            origin_x,
            origin_y,
            screen_w,
            screen_h,
            my_gen,
        );
        last_x = ex;
        last_y = ey;
        if !ok {
            return (false, last_x, last_y);
        }
        cur_y += est_h + gap;
    }

    (true, last_x, last_y)
}

