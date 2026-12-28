#![allow(unused_imports)]
use super::bindings::*;
use super::core_utils::*;
use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

/// Posts a tagged `kCGEventMouseMoved` at `(x, y)` using our private event source so
/// macOS WindowServer immediately invokes `cursorUpdate:` for whatever window sits beneath
/// the user's real physical pointer (clearing any leaked I-beam/edit cursor shape!).
use super::mouse_glide::*;

pub fn mouse_trace_annotation_strokes<A, D, T, C>(
    anchor_x: f64,
    anchor_y: f64,
    strokes: &[Vec<(f64, f64)>],
    approach_ms: u64,
    draw_ms: u64,
    mut on_approach_step: A,
    on_pen_down: D,
    mut on_trace_point: T,
    mut is_cancelled: C,
) -> (bool, f64, f64)
where
    A: FnMut(f64, f64),
    D: FnOnce(),
    T: FnMut(f64, f64, bool, f64),
    C: FnMut() -> bool,
{
    stop_hover_keep_alive();
    let non_empty: Vec<&[(f64, f64)]> = strokes
        .iter()
        .filter(|s| s.len() >= 2)
        .map(Vec::as_slice)
        .collect();
    if non_empty.is_empty() {
        return (true, anchor_x, anchor_y);
    }

    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
    let (start_x, start_y) = non_empty[0][0];

    // 1. Natural wrist-arc approach from current real cursor position to stroke start
    if !stream_real_pointer_glide(
        src_ptr,
        anchor_x,
        anchor_y,
        start_x,
        start_y,
        approach_ms,
        &mut on_approach_step,
        &mut is_cancelled,
    ) {
        let (cx, cy) = cursor_location();
        return (false, cx, cy);
    }
    if is_cancelled() {
        return (false, start_x, start_y);
    }

    // Precompute cumulative arc lengths per stroke for uniform natural drawing speed
    let mut stroke_cums: Vec<Vec<f64>> = Vec::with_capacity(non_empty.len());
    let mut stroke_lens: Vec<f64> = Vec::with_capacity(non_empty.len());
    let mut total_arc = 0.0_f64;
    for pts in &non_empty {
        let mut cum = Vec::with_capacity(pts.len());
        cum.push(0.0);
        let mut acc = 0.0_f64;
        for w in pts.windows(2) {
            acc += (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1);
            cum.push(acc);
        }
        stroke_lens.push(acc.max(1.0));
        total_arc += acc.max(1.0);
        stroke_cums.push(cum);
    }
    let safe_total_arc = total_arc.max(1.0);

    // 2. Pen touchdown callback (initializes overlay & plays subtle tactile point SFX)
    on_pen_down();

    const FRAME_MS: u64 = 8; // ~125Hz lockstep cursor + ink tracing
    let mut cur_x = start_x;
    let mut cur_y = start_y;
    let mut completed_arc = 0.0_f64;

    for (stroke_idx, pts) in non_empty.iter().enumerate() {
        if is_cancelled() {
            return (false, cur_x, cur_y);
        }
        let (sx, sy) = pts[0];

        // Pen-up smooth hop between disconnected strokes (e.g. left '[' -> right ']', arrow wings)
        if stroke_idx > 0 {
            let hop_dist = (sx - cur_x).hypot(sy - cur_y);
            if hop_dist > 3.5 {
                let hop_ms = (55.0 + hop_dist * 0.16).clamp(65.0, 135.0).round() as u64;
                if !stream_real_pointer_glide(
                    src_ptr,
                    cur_x,
                    cur_y,
                    sx,
                    sy,
                    hop_ms,
                    &mut on_approach_step,
                    &mut is_cancelled,
                ) {
                    let (cx, cy) = cursor_location();
                    return (false, cx, cy);
                }
                cur_x = sx;
                cur_y = sy;
            }
        }

        let s_len = stroke_lens[stroke_idx];
        let s_ms = (((s_len / safe_total_arc) * (draw_ms as f64)).max(90.0))
            .min(1200.0)
            .round() as u64;
        let s_dur = Duration::from_millis(s_ms);
        let t0 = Instant::now();

        // Emit initial vertex of this stroke
        warp_cursor(sx, sy);
        post_tagged_mouse_moved_delta(src_ptr, sx, sy, sx - cur_x, sy - cur_y);
        cur_x = sx;
        cur_y = sy;
        let start_prog = (completed_arc / safe_total_arc).clamp(0.01, 0.99);
        on_trace_point(sx, sy, true, start_prog);

        let mut frame_idx: u64 = 1;
        loop {
            if is_cancelled() {
                return (false, cur_x, cur_y);
            }
            let target_t = Duration::from_millis(frame_idx.saturating_mul(FRAME_MS));
            let sleep_target = if target_t < s_dur { target_t } else { s_dur };
            let now_elapsed = t0.elapsed();
            if sleep_target > now_elapsed {
                thread::sleep(sleep_target - now_elapsed);
            }
            if is_cancelled() {
                return (false, cur_x, cur_y);
            }
            let elapsed = t0.elapsed();
            let raw_t = (elapsed.as_secs_f64() / s_dur.as_secs_f64()).clamp(0.0, 1.0);
            let done = raw_t >= 1.0 || sleep_target >= s_dur;
            // Natural hand-drawing velocity: gentle ease-in/out blended with steady mid-stroke flow
            let eased = if done {
                1.0
            } else {
                0.35 * raw_t + 0.65 * crate::macos_tools::ease_in_out_natural(raw_t)
            };
            let (px, py) = if done {
                *pts.last().unwrap_or(&(sx, sy))
            } else {
                sample_polyline_at_arc(pts, &stroke_cums[stroke_idx], eased * s_len)
            };
            let dx = px - cur_x;
            let dy = py - cur_y;
            cur_x = px;
            cur_y = py;
            warp_cursor(px, py);
            post_tagged_mouse_moved_delta(src_ptr, px, py, dx, dy);
            let global_prog = ((completed_arc + eased * s_len) / safe_total_arc).clamp(0.02, 1.0);
            on_trace_point(px, py, false, global_prog);
            if done {
                break;
            }
            frame_idx += 1;
        }
        completed_arc += s_len;
    }

    (true, cur_x, cur_y)
}

