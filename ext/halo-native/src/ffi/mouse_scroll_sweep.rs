use super::bindings::*;
use super::core_utils::*;
use super::mouse_glide::*;
use std::ffi::c_void;
use std::ptr;
use std::thread;
use std::time::{Duration, Instant};

/// Posts a pure native macOS hardware mouse scroll-wheel event (`kCGScrollEventUnitLine`)
/// directly via `CGEventPost(kCGHIDEventTap, ...)` at the real macOS cursor position.
/// Zero synthetic trackpad touch/momentum phases and zero manual FixedPtDelta overrides —
/// CoreGraphics populates `DeltaAxis`, `FixedPtDeltaAxis`, `PointDeltaAxis`, `IsContinuous=0`,
/// `ScrollPhase=0`, and `MomentumPhase=0` identically to a physical mouse wheel.
pub(super) fn post_native_wheel_scroll_event(
    src_ptr: *const c_void,
    pt: CGPoint,
    lines_x: i32,
    lines_y: i32,
) {
    if lines_x == 0 && lines_y == 0 {
        return;
    }
    unsafe {
        if let Some(ev) = CfOwned::new(CGEventCreateScrollWheelEvent(
            src_ptr,
            kCGScrollEventUnitLine,
            2,
            lines_y,
            lines_x,
        )) {
            tag_event(ev.0);
            CGEventSetLocation(ev.0, pt);
            CGEventPost(kCGHIDEventTap, ev.0);
        }
    }
}

/// Glides the real macOS OS pointer smoothly to `(x, y)` and emits native macOS mouse wheel
/// scroll events (`kCGScrollEventUnitLine`) directly through `kCGHIDEventTap`.
#[allow(clippy::too_many_arguments)]
pub fn mouse_scroll<G, S, E, C>(
    anchor_x: f64,
    anchor_y: f64,
    x: f64,
    y: f64,
    glide_ms: u64,
    dx: i32,
    dy: i32,
    on_glide_step: G,
    mut on_scroll_start: S,
    mut on_scroll_end: E,
    mut is_cancelled: C,
) -> bool
where
    G: FnMut(f64, f64),
    S: FnMut(),
    E: FnMut(),
    C: FnMut() -> bool,
{
    stop_hover_keep_alive();
    let (steps, interval_ms) = crate::macos_tools::plan_native_wheel_scroll_steps(dx, dy);
    if steps.is_empty() {
        return true;
    }
    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
    if !stream_real_pointer_glide(
        src_ptr,
        anchor_x,
        anchor_y,
        x,
        y,
        glide_ms,
        on_glide_step,
        &mut is_cancelled,
    ) {
        on_scroll_end();
        return false;
    }
    if is_cancelled() {
        on_scroll_end();
        return false;
    }

    warp_cursor(x, y);
    post_tagged_mouse_moved(src_ptr, x, y);

    let pt = CGPoint { x, y };
    on_scroll_start();

    let mut cancelled = false;
    let step_ms = interval_ms.max(8);
    for (idx, &(lines_x, lines_y)) in steps.iter().enumerate() {
        if is_cancelled() {
            cancelled = true;
            break;
        }
        post_native_wheel_scroll_event(src_ptr, pt, lines_x, lines_y);
        if idx + 1 < steps.len() {
            thread::sleep(Duration::from_millis(step_ms));
        }
    }

    on_scroll_end();
    !cancelled
}

/// Continuous 120Hz scrub sweep (dragging or hover-previewing across a slider/timeline/progress bar)
/// using real macOS pointer movement so video player hover bars wake naturally and STAY visible
/// after release (never warping away to trigger accidental `mouseleave`).
#[allow(clippy::too_many_arguments)]
pub fn mouse_sweep_scrub<A, S, D, M, E, C>(
    anchor_x: f64,
    anchor_y: f64,
    points: &[(f64, f64)],
    approach_ms: u64,
    segment_ms: u64,
    hold_button: bool,
    wake_hover_ms: u64,
    mut on_approach_step: A,
    mut on_drag_start: S,
    mut on_move_step: D,
    mut on_sample: M,
    mut on_end: E,
    mut is_cancelled: C,
) -> bool
where
    A: FnMut(f64, f64),
    S: FnMut(f64, f64),
    D: FnMut(f64, f64),
    M: FnMut(usize, f64, f64) -> bool,
    E: FnMut(f64, f64),
    C: FnMut() -> bool,
{
    stop_hover_keep_alive();
    if points.is_empty() {
        return true;
    }
    let (first_x, first_y) = points[0];
    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);

    if !stream_real_pointer_glide(
        src_ptr,
        anchor_x,
        anchor_y,
        first_x,
        first_y,
        approach_ms,
        &mut on_approach_step,
        &mut is_cancelled,
    ) {
        on_end(anchor_x, anchor_y);
        return false;
    }
    if is_cancelled() {
        on_end(first_x, first_y);
        return false;
    }

    let mut last_pt = CGPoint { x: first_x, y: first_y };
    let mut button_down = false;
    let mut completed = true;

    unsafe {
        warp_cursor(first_x, first_y);
        post_tagged_mouse_moved(src_ptr, first_x, first_y);
        // Optional hover wake dwell: lets auto-hidden video player controls & progress bar
        // fade in BEFORE left-mouse-down engages the scrubber in ONE seamless turn.
        if wake_hover_ms > 0 {
            let wake_deadline = Instant::now() + Duration::from_millis(wake_hover_ms.min(400));
            post_tagged_mouse_moved_delta(src_ptr, first_x + 1.0, first_y, 1.0, 0.0);
            while Instant::now() < wake_deadline {
                if is_cancelled() {
                    on_end(first_x, first_y);
                    return false;
                }
                thread::sleep(Duration::from_millis(12));
            }
            post_tagged_mouse_moved_delta(src_ptr, first_x, first_y, -1.0, 0.0);
        } else {
            thread::sleep(Duration::from_millis(16));
        }
        if is_cancelled() {
            on_end(first_x, first_y);
            return false;
        }
        if hold_button {
            on_drag_start(first_x, first_y);
            if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(
                src_ptr,
                kCGEventLeftMouseDown,
                last_pt,
                kCGMouseButtonLeft,
            )) {
                tag_event(down.0);
                CGEventPost(kCGHIDEventTap, down.0);
                button_down = true;
            }
            thread::sleep(Duration::from_millis(24));
        }

        if !on_sample(0, first_x, first_y) {
            completed = !is_cancelled();
        } else {
            const FRAME_MS: u64 = 8;
            let seg_dur = Duration::from_millis(segment_ms.clamp(48, 260));
            let mut cur_x = first_x;
            let mut cur_y = first_y;

            for (idx, &(tx, ty)) in points.iter().enumerate().skip(1) {
                if is_cancelled() {
                    completed = false;
                    break;
                }
                let t0 = Instant::now();
                let mut prev_x = cur_x;
                let mut prev_y = cur_y;
                let mut frame_idx: u64 = 1;
                loop {
                    if is_cancelled() {
                        completed = false;
                        break;
                    }
                    let target_t = Duration::from_millis(frame_idx.saturating_mul(FRAME_MS));
                    let sleep_target = if target_t < seg_dur { target_t } else { seg_dur };
                    let elapsed = t0.elapsed();
                    if sleep_target > elapsed {
                        thread::sleep(sleep_target - elapsed);
                    }
                    if is_cancelled() {
                        completed = false;
                        break;
                    }
                    let raw_t = (t0.elapsed().as_secs_f64() / seg_dur.as_secs_f64()).clamp(0.0, 1.0);
                    let done = raw_t >= 1.0 || sleep_target >= seg_dur;
                    let u = if done {
                        1.0
                    } else {
                        crate::macos_tools::ease_in_out_natural(raw_t)
                    };
                    let px = cur_x + (tx - cur_x) * u;
                    let py = cur_y + (ty - cur_y) * u;
                    let dx = px - prev_x;
                    let dy = py - prev_y;
                    prev_x = px;
                    prev_y = py;
                    let pt = CGPoint { x: px, y: py };
                    last_pt = pt;
                    warp_cursor(px, py);
                    let ev_type = if button_down {
                        kCGEventLeftMouseDragged
                    } else {
                        kCGEventMouseMoved
                    };
                    if let Some(ev) = CfOwned::new(CGEventCreateMouseEvent(
                        src_ptr,
                        ev_type,
                        pt,
                        kCGMouseButtonLeft,
                    )) {
                        tag_event(ev.0);
                        let idx_i = dx.round() as i64;
                        let idy_i = dy.round() as i64;
                        if idx_i != 0 || idy_i != 0 {
                            CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaX, idx_i);
                            CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaY, idy_i);
                        }
                        CGEventPost(kCGHIDEventTap, ev.0);
                    }
                    on_move_step(px, py);
                    if done {
                        break;
                    }
                    frame_idx += 1;
                }
                if !completed {
                    break;
                }
                cur_x = tx;
                cur_y = ty;
                if !on_sample(idx, tx, ty) {
                    break;
                }
            }
        }

        if button_down {
            thread::sleep(Duration::from_millis(16));
            if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(
                src_ptr,
                kCGEventLeftMouseUp,
                last_pt,
                kCGMouseButtonLeft,
            )) {
                tag_event(up.0);
                CGEventPost(kCGHIDEventTap, up.0);
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    on_end(last_pt.x, last_pt.y);
    completed
}

/// Continuous multi-point exploratory probe ("看一眼 A 不行立刻切去 B 再看"):
/// Glides smoothly along 2..=6 candidate points using real 120Hz OS pointer movement,
/// optionally clicking to peek each tab/item/hover menu, and sampling a fresh frame at every
/// stop into ONE contact-sheet grid without 4-5s LLM pauses in between!
#[allow(clippy::too_many_arguments)]
pub fn mouse_sweep_probe<G, K, M, E, C>(
    anchor_x: f64,
    anchor_y: f64,
    targets: &[(f64, f64, bool)], // (logical_x, logical_y, should_click)
    speed: Option<&str>,
    mut on_glide_step: G,
    mut on_click: K,
    mut on_sample: M,
    mut on_end: E,
    mut is_cancelled: C,
) -> bool
where
    G: FnMut(f64, f64, usize),
    K: FnMut(f64, f64, usize),
    M: FnMut(usize, f64, f64) -> bool,
    E: FnMut(f64, f64),
    C: FnMut() -> bool,
{
    stop_hover_keep_alive();
    if targets.is_empty() {
        return true;
    }
    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
    let mut cur_x = anchor_x;
    let mut cur_y = anchor_y;
    let mut completed = true;

    for (idx, &(tx, ty, should_click)) in targets.iter().enumerate() {
        if is_cancelled() {
            completed = false;
            break;
        }
        let glide_ms = crate::macos_tools::compute_glide_duration_ms_with_speed(
            cur_x,
            cur_y,
            tx,
            ty,
            speed.or(Some("fast")),
        );
        if !stream_real_pointer_glide(
            src_ptr,
            cur_x,
            cur_y,
            tx,
            ty,
            glide_ms,
            |px, py| on_glide_step(px, py, idx),
            &mut is_cancelled,
        ) {
            completed = false;
            break;
        }
        cur_x = tx;
        cur_y = ty;
        if is_cancelled() {
            completed = false;
            break;
        }
        if should_click {
            let pt = CGPoint { x: tx, y: ty };
            on_click(tx, ty, idx);
            unsafe {
                if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(
                    src_ptr,
                    kCGEventLeftMouseDown,
                    pt,
                    kCGMouseButtonLeft,
                )) {
                    tag_event(down.0);
                    CGEventSetIntegerValueField(down.0, kCGMouseEventClickState, 1);
                    CGEventPost(kCGHIDEventTap, down.0);
                }
                thread::sleep(Duration::from_millis(12));
                if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(
                    src_ptr,
                    kCGEventLeftMouseUp,
                    pt,
                    kCGMouseButtonLeft,
                )) {
                    tag_event(up.0);
                    CGEventSetIntegerValueField(up.0, kCGMouseEventClickState, 1);
                    CGEventPost(kCGHIDEventTap, up.0);
                }
            }
            thread::sleep(Duration::from_millis(16));
        } else {
            // Trigger subtle hover entry so tooltips/menus/video controls respond promptly
            post_tagged_mouse_moved_delta(src_ptr, tx + 0.5, ty, 1.0, 0.0);
            thread::sleep(Duration::from_millis(12));
            post_tagged_mouse_moved_delta(src_ptr, tx, ty, -1.0, 0.0);
        }
        if !on_sample(idx, tx, ty) {
            completed = !is_cancelled();
            break;
        }
    }

    on_end(cur_x, cur_y);
    completed
}

/// Continuous multi-page native mouse wheel scroll sweep using genuine OS pointer approach.
#[allow(clippy::too_many_arguments)]
pub fn mouse_sweep_scroll<G, S, M, E, C>(
    anchor_x: f64,
    anchor_y: f64,
    x: f64,
    y: f64,
    glide_ms: u64,
    step_dx: i32,
    step_dy: i32,
    samples: usize,
    mut on_glide_step: G,
    mut on_scroll_step: S,
    mut on_sample: M,
    mut on_end: E,
    mut is_cancelled: C,
) -> bool
where
    G: FnMut(f64, f64),
    S: FnMut(),
    M: FnMut(usize) -> bool,
    E: FnMut(),
    C: FnMut() -> bool,
{
    stop_hover_keep_alive();
    let (steps, interval_ms) = crate::macos_tools::plan_native_wheel_scroll_steps(step_dx, step_dy);
    if samples == 0 || steps.is_empty() {
        return true;
    }
    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
    if !stream_real_pointer_glide(
        src_ptr,
        anchor_x,
        anchor_y,
        x,
        y,
        glide_ms,
        &mut on_glide_step,
        &mut is_cancelled,
    ) {
        on_end();
        return false;
    }
    if is_cancelled() {
        on_end();
        return false;
    }

    warp_cursor(x, y);
    post_tagged_mouse_moved(src_ptr, x, y);

    let pt = CGPoint { x, y };
    let mut cancelled = false;
    let step_ms = interval_ms.max(8);

    for sample_idx in 0..samples {
        if is_cancelled() {
            cancelled = true;
            break;
        }
        on_scroll_step();
        for (idx, &(lines_x, lines_y)) in steps.iter().enumerate() {
            if is_cancelled() {
                cancelled = true;
                break;
            }
            post_native_wheel_scroll_event(src_ptr, pt, lines_x, lines_y);
            if idx + 1 < steps.len() {
                thread::sleep(Duration::from_millis(step_ms));
            }
        }
        if cancelled {
            break;
        }
        if !on_sample(sample_idx) {
            break;
        }
    }

    on_end();
    !cancelled
}

