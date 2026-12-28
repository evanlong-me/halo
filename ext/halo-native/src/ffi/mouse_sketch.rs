#![allow(unused_imports)]
use super::bindings::*;
use super::mouse_actions::apply_native_pressure;
use super::core_utils::*;
use super::mouse_glide::*;
use std::ptr;
use std::thread;
use std::time::{Duration, Instant};

/// Glides the real macOS OS pointer & Halo's virtual cursor at 120Hz to `(to_x, to_y)`,
/// executes the click cleanly, and keeps the cursor parked at `(to_x, to_y)` for fluid
/// continuous multi-step operations (never warping back to trigger accidental `mouseleave`).
#[allow(clippy::too_many_arguments)]

pub fn mouse_sketch_strokes<A, S, D, E, C, F>(
    anchor_x: f64,
    anchor_y: f64,
    strokes: &[crate::macos_tools::PlannedCanvasStroke],
    speed_opt: Option<&str>,
    right_button: bool,
    modifiers: u64,
    mut on_approach_step: A,
    mut on_drag_start: S,
    mut on_drag_step: D,
    mut on_drag_end: E,
    mut is_cancelled: C,
    mut is_soft_finish: F,
) -> bool
where
    A: FnMut(f64, f64),
    S: FnMut(f64, f64),
    D: FnMut(f64, f64),
    E: FnMut(f64, f64),
    C: FnMut() -> bool,
    F: FnMut() -> bool,
{
    if strokes.is_empty() {
        return true;
    }
    stop_hover_keep_alive();
    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);

    let (down_type, drag_type, up_type, btn) = if right_button {
        (
            kCGEventRightMouseDown,
            kCGEventRightMouseDragged,
            kCGEventRightMouseUp,
            kCGMouseButtonRight,
        )
    } else {
        (
            kCGEventLeftMouseDown,
            kCGEventLeftMouseDragged,
            kCGEventLeftMouseUp,
            kCGMouseButtonLeft,
        )
    };

    let mut cur_x = anchor_x;
    let mut cur_y = anchor_y;

    for (stroke_idx, stroke) in strokes.iter().enumerate() {
        if is_cancelled() || is_soft_finish() {
            on_drag_end(cur_x, cur_y);
            return !is_cancelled();
        }
        let Some(first_sample) = stroke.samples.first() else {
            continue;
        };
        let start_x = first_sample.x;
        let start_y = first_sample.y;
        let start_pressure = first_sample.pressure;

        let use_aim_hover =
            stroke.pre_aim_ms >= 55 && stroke.aim_offset.0.hypot(stroke.aim_offset.1) >= 1.5;
        let approach_x = if use_aim_hover {
            start_x + stroke.aim_offset.0
        } else {
            start_x
        };
        let approach_y = if use_aim_hover {
            start_y + stroke.aim_offset.1
        } else {
            start_y
        };

        let glide_ms = crate::macos_tools::compute_glide_duration_ms_with_speed(
            cur_x,
            cur_y,
            approach_x,
            approach_y,
            speed_opt,
        )
        .max(if stroke_idx == 0 { 110 } else { 150 });

        if !stream_real_pointer_glide(
            src_ptr,
            cur_x,
            cur_y,
            approach_x,
            approach_y,
            glide_ms,
            &mut on_approach_step,
            &mut || is_cancelled() || is_soft_finish(),
        ) {
            on_drag_end(cur_x, cur_y);
            return !is_cancelled();
        }
        cur_x = approach_x;
        cur_y = approach_y;

        // Gentle pre-landing hover/aim settle onto the exact stroke start ("落笔前瞄准")
        if stroke.pre_aim_ms > 0 {
            let aim_dur = Duration::from_millis(stroke.pre_aim_ms);
            let aim_t0 = Instant::now();
            const AIM_FRAME_MS: u64 = 10;
            let mut aim_idx: u64 = 1;
            loop {
                if is_cancelled() || is_soft_finish() {
                    on_drag_end(cur_x, cur_y);
                    return !is_cancelled();
                }
                let target = Duration::from_millis(aim_idx.saturating_mul(AIM_FRAME_MS));
                let sleep_to = if target < aim_dur { target } else { aim_dur };
                let elapsed = aim_t0.elapsed();
                if sleep_to > elapsed {
                    thread::sleep(sleep_to - elapsed);
                }
                if is_cancelled() || is_soft_finish() {
                    on_drag_end(cur_x, cur_y);
                    return !is_cancelled();
                }
                let frac = (aim_t0.elapsed().as_secs_f64() / aim_dur.as_secs_f64()).clamp(0.0, 1.0);
                let u = crate::macos_tools::ease_in_out_natural(frac);
                let hx = approach_x + (start_x - approach_x) * u;
                let hy = approach_y + (start_y - approach_y) * u;
                warp_cursor(hx, hy);
                post_tagged_mouse_moved(src_ptr, hx, hy);
                on_approach_step(hx, hy);
                cur_x = hx;
                cur_y = hy;
                if frac >= 1.0 || sleep_to >= aim_dur {
                    break;
                }
                aim_idx += 1;
            }
        }

        let start_pt = CGPoint { x: start_x, y: start_y };
        let mut last_pt = start_pt;
        let mut stroke_completed = true;
        let mut soft_lifted = false;

        unsafe {
            warp_cursor(start_x, start_y);
            post_tagged_mouse_moved(src_ptr, start_x, start_y);
            thread::sleep(Duration::from_millis(10));
            if is_cancelled() || is_soft_finish() {
                on_drag_end(start_x, start_y);
                return !is_cancelled();
            }
            on_drag_start(start_x, start_y);
            if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, down_type, start_pt, btn)) {
                tag_event(down.0);
                CGEventSetFlags(down.0, modifiers);
                apply_native_pressure(down.0, start_pressure);
                CGEventPost(kCGHIDEventTap, down.0);
            }
            thread::sleep(Duration::from_millis(stroke.entry_dwell_ms.clamp(8, 65)));

            const FRAME_MS: u64 = 8; // ~125Hz continuous 4D curved brushstroke cadence
            let total_dur = Duration::from_millis(stroke.total_ms.max(90));
            let total_ms_f = stroke.total_ms.max(90) as f64;
            let t0 = Instant::now();
            let mut prev_x = start_x;
            let mut prev_y = start_y;
            let mut frame_idx: u64 = 1;
            let mut soft_taper_remaining: u8 = 0;

            loop {
                if is_cancelled() {
                    stroke_completed = false;
                    break;
                }
                if soft_taper_remaining == 0 && is_soft_finish() {
                    // Graceful 8-frame (~64ms) feather lift-off instead of abrupt freeze
                    soft_taper_remaining = 8;
                    soft_lifted = true;
                }
                let target_t = Duration::from_millis(frame_idx.saturating_mul(FRAME_MS));
                let sleep_target = if target_t < total_dur { target_t } else { total_dur };
                let now_elapsed = t0.elapsed();
                if sleep_target > now_elapsed {
                    thread::sleep(sleep_target - now_elapsed);
                }
                if is_cancelled() {
                    stroke_completed = false;
                    break;
                }
                let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
                let done = elapsed_ms >= total_ms_f || sleep_target >= total_dur;
                let (px, py, base_p) = if done {
                    crate::macos_tools::sample_planned_canvas_stroke_4d(stroke, total_ms_f + 1.0)
                } else {
                    crate::macos_tools::sample_planned_canvas_stroke_4d(stroke, elapsed_ms)
                };
                let eff_p = if soft_taper_remaining > 0 {
                    let frac = (soft_taper_remaining as f64) / 8.0;
                    (base_p * frac).max(0.08)
                } else {
                    base_p
                };
                let dx = px - prev_x;
                let dy = py - prev_y;
                prev_x = px;
                prev_y = py;
                let pt = CGPoint { x: px, y: py };
                last_pt = pt;
                warp_cursor(px, py);
                if let Some(drag) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, drag_type, pt, btn)) {
                    tag_event(drag.0);
                    CGEventSetFlags(drag.0, modifiers);
                    apply_native_pressure(drag.0, eff_p);
                    let idx = dx.round() as i64;
                    let idy = dy.round() as i64;
                    if idx != 0 || idy != 0 {
                        CGEventSetIntegerValueField(drag.0, kCGMouseEventDeltaX, idx);
                        CGEventSetIntegerValueField(drag.0, kCGMouseEventDeltaY, idy);
                    }
                    CGEventPost(kCGHIDEventTap, drag.0);
                }
                on_drag_step(px, py);
                if soft_taper_remaining > 0 {
                    soft_taper_remaining -= 1;
                    if soft_taper_remaining == 0 {
                        break;
                    }
                }
                if done {
                    break;
                }
                frame_idx += 1;
            }

            if stroke_completed && !soft_lifted {
                thread::sleep(Duration::from_millis(stroke.exit_dwell_ms.clamp(8, 50)));
            }
            // ALWAYS release mouse button cleanly even if cancelled or soft-lifted mid-stroke!
            if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, up_type, last_pt, btn)) {
                tag_event(up.0);
                CGEventSetFlags(up.0, modifiers);
                apply_native_pressure(up.0, 0.05);
                CGEventPost(kCGHIDEventTap, up.0);
            }
            thread::sleep(Duration::from_millis(10));
        }

        cur_x = last_pt.x;
        cur_y = last_pt.y;
        on_drag_end(cur_x, cur_y);

        if !stroke_completed {
            return false;
        }
        if soft_lifted {
            return true;
        }

        // Inter-stroke "抬笔看一眼 / 边画边想" viewing pause before gliding to the next contour
        if stroke_idx + 1 < strokes.len() && stroke.post_think_ms > 0 {
            let think_dur = Duration::from_millis(stroke.post_think_ms);
            let think_t0 = Instant::now();
            while think_t0.elapsed() < think_dur {
                if is_cancelled() {
                    return false;
                }
                if is_soft_finish() {
                    return true;
                }
                let rem = think_dur.saturating_sub(think_t0.elapsed());
                thread::sleep(rem.min(Duration::from_millis(16)));
            }
        }
    }

    true
}

