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
static HOVER_KEEPALIVE_GEN: AtomicU64 = AtomicU64::new(0);

/// Stops any active hover keep-alive micro-jiggle thread immediately.
pub fn stop_hover_keep_alive() {
    HOVER_KEEPALIVE_GEN.fetch_add(1, Ordering::SeqCst);
}

/// Keeps macOS / Chromium / WebKit video player hover controls & progress bars awake while
/// Halo thinks or speaks between steps. Checks real cursor position before every tick and
/// immediately yields if the user moves their physical mouse (>10pt) or a new action begins.
pub fn start_hover_keep_alive(x: f64, y: f64, duration_ms: u64) {
    if cfg!(test) || duration_ms == 0 {
        return;
    }
    let my_gen = HOVER_KEEPALIVE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let clamped_ms = duration_ms.clamp(800, 15_000);
    thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_millis(clamped_ms);
        let mut phase = false;
        while Instant::now() < deadline {
            // Sleep in short slices so cancellation/new-action stops promptly
            let slice_end = (Instant::now() + Duration::from_millis(620)).min(deadline);
            while Instant::now() < slice_end {
                if HOVER_KEEPALIVE_GEN.load(Ordering::SeqCst) != my_gen {
                    return;
                }
                thread::sleep(Duration::from_millis(60));
            }
            if HOVER_KEEPALIVE_GEN.load(Ordering::SeqCst) != my_gen {
                return;
            }
            let (cx, cy) = cursor_location();
            if (cx - x).hypot(cy - y) > 10.0 {
                // User moved physical mouse — immediately yield without touching cursor
                return;
            }
            let src = private_event_source();
            let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
            let offset = if phase { 0.5 } else { -0.5 };
            phase = !phase;
            post_tagged_mouse_moved_delta(src_ptr, x + offset, y, offset * 2.0, 0.0);
            thread::sleep(Duration::from_millis(8));
            if HOVER_KEEPALIVE_GEN.load(Ordering::SeqCst) != my_gen {
                return;
            }
            post_tagged_mouse_moved_delta(src_ptr, x, y, -offset * 2.0, 0.0);
        }
    });
}


pub(super) fn post_tagged_mouse_moved_delta(src_ptr: *const c_void, x: f64, y: f64, dx: f64, dy: f64) {
    unsafe {
        if let Some(ev) = CfOwned::new(CGEventCreateMouseEvent(
            src_ptr,
            kCGEventMouseMoved,
            CGPoint { x, y },
            kCGMouseButtonLeft,
        )) {
            tag_event(ev.0);
            let idx = dx.round() as i64;
            let idy = dy.round() as i64;
            if idx != 0 || idy != 0 {
                CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaX, idx);
                CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaY, idy);
            }
            CGEventPost(kCGHIDEventTap, ev.0);
        }
    }
}

#[inline]
unsafe fn stamp_target_window(ev: CGEventRef, pid: i32, window_number: i64) {
    unsafe {
        if pid > 0 {
            CGEventSetIntegerValueField(ev, kCGEventTargetUnixProcessID, pid as i64);
        }
        if window_number > 0 {
            CGEventSetIntegerValueField(ev, kCGEventWindowUnderMousePointerLegacy, window_number);
            CGEventSetIntegerValueField(ev, kCGMouseEventWindowUnderMousePointer, window_number);
            CGEventSetIntegerValueField(
                ev,
                kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent,
                window_number,
            );
        }
    }
}

pub(super) fn post_tagged_mouse_moved_to_pid(
    src_ptr: *const c_void,
    pid: i32,
    window_number: i64,
    x: f64,
    y: f64,
    dx: f64,
    dy: f64,
) {
    if pid <= 0 {
        return;
    }
    unsafe {
        if let Some(ev) = CfOwned::new(CGEventCreateMouseEvent(
            src_ptr,
            kCGEventMouseMoved,
            CGPoint { x, y },
            kCGMouseButtonLeft,
        )) {
            tag_event(ev.0);
            stamp_target_window(ev.0, pid, window_number);
            let idx = dx.round() as i64;
            let idy = dy.round() as i64;
            if idx != 0 || idy != 0 {
                CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaX, idx);
                CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaY, idy);
            }
            CGEventPostToPid(pid, ev.0);
        }
    }
}

pub(super) fn post_tagged_mouse_moved(src_ptr: *const c_void, x: f64, y: f64) {
    post_tagged_mouse_moved_delta(src_ptr, x, y, 0.0, 0.0);
}

/// Re-syncs the user's real physical cursor shape at its current location when it is
/// parked away from the simulated cursor's editing target. Uses a sub-pixel MouseMoved
/// pair so WindowServer always refreshes cursor rects instead of deduplicating a 0-delta move.
pub fn refresh_real_cursor_shape_away_from(sim_x: f64, sim_y: f64) {
    let (rx, ry) = cursor_location();
    if (rx - sim_x).hypot(ry - sim_y) < 18.0 {
        return;
    }
    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
    post_tagged_mouse_moved(src_ptr, rx + 0.5, ry);
    post_tagged_mouse_moved(src_ptr, rx, ry);
}

/// Glides the real macOS OS pointer AND Halo's virtual cursor in 1:1 120Hz lockstep along a
/// natural eased micro-arc curve so native `:hover`, video player controls, tooltips, and
/// cursor rects respond identically to a real Mac mouse.
/// Returns `true` if completed, or `false` if interrupted by `is_cancelled`.
#[allow(clippy::too_many_arguments)]
pub(super) fn stream_real_pointer_glide<F, C>(
    src_ptr: *const c_void,
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    duration_ms: u64,
    mut on_step: F,
    mut is_cancelled: C,
) -> bool
where
    F: FnMut(f64, f64),
    C: FnMut() -> bool,
{
    if is_cancelled() {
        return false;
    }
    let _mouse_op_guard = crate::mac_tools::AgentMouseOpGuard::enter();
    if duration_ms == 0 {
        warp_cursor(to_x, to_y);
        crate::mac_tools::record_agent_cursor(to_x, to_y);
        post_tagged_mouse_moved_delta(src_ptr, to_x, to_y, to_x - from_x, to_y - from_y);
        on_step(to_x, to_y);
        return true;
    }

    const FRAME_MS: u64 = 8; // ~125Hz smooth continuous native pointer glide
    let total_dur = Duration::from_millis(duration_ms);
    let t0 = Instant::now();
    let mut prev_x = from_x;
    let mut prev_y = from_y;

    warp_cursor(from_x, from_y);
    crate::mac_tools::record_agent_cursor(from_x, from_y);
    post_tagged_mouse_moved_delta(src_ptr, from_x, from_y, 0.0, 0.0);
    on_step(from_x, from_y);

    let mut frame_idx: u64 = 1;
    loop {
        if is_cancelled() {
            return false;
        }
        let target_t = Duration::from_millis(frame_idx.saturating_mul(FRAME_MS));
        let sleep_target = if target_t < total_dur { target_t } else { total_dur };
        let now_elapsed = t0.elapsed();
        if sleep_target > now_elapsed {
            thread::sleep(sleep_target - now_elapsed);
        }
        if is_cancelled() {
            return false;
        }
        let elapsed = t0.elapsed();
        let raw_t = (elapsed.as_secs_f64() / total_dur.as_secs_f64()).clamp(0.0, 1.0);
        let done = raw_t >= 1.0 || sleep_target >= total_dur;
        let (px, py) = if done {
            (to_x, to_y)
        } else {
            crate::mac_tools::sample_natural_arc_point(from_x, from_y, to_x, to_y, raw_t)
        };
        let dx = px - prev_x;
        let dy = py - prev_y;
        prev_x = px;
        prev_y = py;
        warp_cursor(px, py);
        crate::mac_tools::record_agent_cursor(px, py);
        post_tagged_mouse_moved_delta(src_ptr, px, py, dx, dy);
        on_step(px, py);
        if done {
            return true;
        }
        frame_idx += 1;
    }
}

/// Glides the real macOS OS pointer & Halo's virtual cursor at 120Hz to `(to_x, to_y)` and
/// stays parked natively on target so hover controls, video progress bars, and tooltips stay visible!
#[allow(clippy::too_many_arguments)]
pub fn mouse_move_continuous<F, A, C>(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    glide_ms: u64,
    target_pid: i32,
    target_window: i64,
    on_step: F,
    mut on_arrived: A,
    is_cancelled: C,
) -> bool
where
    F: FnMut(f64, f64),
    A: FnMut(f64, f64),
    C: FnMut() -> bool,
{
    stop_hover_keep_alive();
    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
    let completed = stream_real_pointer_glide(
        src_ptr,
        from_x,
        from_y,
        to_x,
        to_y,
        glide_ms,
        on_step,
        is_cancelled,
    );
    if completed {
        // Reinforce arrival hover directly on target window too (helps unfocused Chromium/Electron windows)
        if target_pid > 0 && target_window > 0 {
            post_tagged_mouse_moved_to_pid(
                src_ptr,
                target_pid,
                target_window,
                to_x,
                to_y,
                0.5,
                0.0,
            );
        }
        on_arrived(to_x, to_y);
    }
    completed
}

/// Glides the real macOS cursor smoothly across a short writing step (e.g., character-by-character
/// on-screen writing) without stopping hover or emitting clicks.
pub fn mouse_write_step<C>(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    step_ms: u64,
    is_cancelled: C,
) -> bool
where
    C: FnMut() -> bool,
{
    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
    stream_real_pointer_glide(
        src_ptr,
        from_x,
        from_y,
        to_x,
        to_y,
        step_ms.max(8),
        |_, _| {},
        is_cancelled,
    )
}

pub(super) fn sample_polyline_at_arc(pts: &[(f64, f64)], cum: &[f64], target_arc: f64) -> (f64, f64) {
    if pts.is_empty() {
        return (0.0, 0.0);
    }
    if pts.len() == 1 || target_arc <= 0.0 {
        return pts[0];
    }
    let total = *cum.last().unwrap_or(&0.0);
    if total <= 1e-6 || target_arc >= total {
        return *pts.last().unwrap_or(&pts[0]);
    }
    let mut lo = 0usize;
    let mut hi = cum.len().saturating_sub(1);
    while lo + 1 < hi {
        let mid = (lo + hi) / 2;
        if cum[mid] <= target_arc {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let seg_len = (cum[hi] - cum[lo]).max(1e-6);
    let frac = ((target_arc - cum[lo]) / seg_len).clamp(0.0, 1.0);
    let (x0, y0) = pts[lo];
    let (x1, y1) = pts[hi];
    (x0 + (x1 - x0) * frac, y0 + (y1 - y0) * frac)
}

/// Glides the real macOS OS pointer smoothly to the start of `strokes[0]`, then traces EVERY
/// stroke at ~125Hz while moving the real hardware cursor and emitting lockstep vertices to
/// `on_trace_point(px, py, new_stroke, progress)` so the annotation ink appears frame-by-frame
/// right underneath the real cursor tip.
/// Returns `(completed, end_x, end_y)`.
#[allow(clippy::too_many_arguments)]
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
                0.35 * raw_t + 0.65 * crate::mac_tools::ease_in_out_natural(raw_t)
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

