use super::bindings::*;
use super::core_utils::*;
use super::mouse_glide::*;
use std::ptr;
use std::thread;
use std::time::{Duration, Instant};

/// Glides the real macOS OS pointer & Halo's virtual cursor at 120Hz to `(to_x, to_y)`,
/// executes the click cleanly, and keeps the cursor parked at `(to_x, to_y)` for fluid
/// continuous multi-step operations (never warping back to trigger accidental `mouseleave`).
#[allow(clippy::too_many_arguments)]
pub fn mouse_click_with_cb<G, F, E, C>(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    glide_ms: u64,
    button: MouseButton,
    clicks: u32,
    modifiers: u64,
    on_glide_step: G,
    mut on_click: F,
    mut on_finish: E,
    mut is_cancelled: C,
) -> bool
where
    G: FnMut(f64, f64),
    F: FnMut(u32),
    E: FnMut(),
    C: FnMut() -> bool,
{
    stop_hover_keep_alive();
    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
    if !stream_real_pointer_glide(
        src_ptr,
        from_x,
        from_y,
        to_x,
        to_y,
        glide_ms,
        on_glide_step,
        &mut is_cancelled,
    ) {
        on_finish();
        return false;
    }
    if is_cancelled() {
        on_finish();
        return false;
    }

    let (down_type, up_type, btn) = match button {
        MouseButton::Right => (kCGEventRightMouseDown, kCGEventRightMouseUp, kCGMouseButtonRight),
        MouseButton::Middle => (kCGEventOtherMouseDown, kCGEventOtherMouseUp, kCGMouseButtonCenter),
        MouseButton::Left => (kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGMouseButtonLeft),
    };
    let pt = CGPoint { x: to_x, y: to_y };
    let count = clicks.clamp(1, 3);
    unsafe {
        warp_cursor(to_x, to_y);
        post_tagged_mouse_moved(src_ptr, to_x, to_y);
        thread::sleep(Duration::from_millis(6));
        if is_cancelled() {
            on_finish();
            return false;
        }
        for state in 1..=count {
            on_click(state);
            if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, down_type, pt, btn)) {
                tag_event(down.0);
                CGEventSetFlags(down.0, modifiers);
                CGEventSetIntegerValueField(down.0, kCGMouseEventClickState, state as i64);
                CGEventPost(kCGHIDEventTap, down.0);
            }
            thread::sleep(Duration::from_millis(12));
            if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, up_type, pt, btn)) {
                tag_event(up.0);
                CGEventSetFlags(up.0, modifiers);
                CGEventSetIntegerValueField(up.0, kCGMouseEventClickState, state as i64);
                CGEventPost(kCGHIDEventTap, up.0);
            }
            if state < count {
                thread::sleep(Duration::from_millis(32));
            }
        }
    }
    thread::sleep(Duration::from_millis(4));
    on_finish();
    true
}

#[allow(clippy::too_many_arguments)]
pub fn mouse_drag<A, S, D, E, C>(
    anchor_x: f64,
    anchor_y: f64,
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    approach_ms: u64,
    drag_ms: u64,
    right_button: bool,
    modifiers: u64,
    on_approach_step: A,
    mut on_drag_start: S,
    mut on_drag_step: D,
    mut on_drag_end: E,
    mut is_cancelled: C,
) -> bool
where
    A: FnMut(f64, f64),
    S: FnMut(f64, f64),
    D: FnMut(f64, f64),
    E: FnMut(f64, f64),
    C: FnMut() -> bool,
{
    stop_hover_keep_alive();
    let src = private_event_source();
    let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
    if !stream_real_pointer_glide(
        src_ptr,
        anchor_x,
        anchor_y,
        from_x,
        from_y,
        approach_ms,
        on_approach_step,
        &mut is_cancelled,
    ) {
        on_drag_end(anchor_x, anchor_y);
        return false;
    }
    if is_cancelled() {
        on_drag_end(from_x, from_y);
        return false;
    }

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
    let start = CGPoint { x: from_x, y: from_y };
    let mut last_pt = start;
    let mut completed = true;

    unsafe {
        warp_cursor(from_x, from_y);
        post_tagged_mouse_moved(src_ptr, from_x, from_y);
        thread::sleep(Duration::from_millis(14));
        if is_cancelled() {
            on_drag_end(from_x, from_y);
            return false;
        }
        on_drag_start(from_x, from_y);
        if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, down_type, start, btn)) {
            tag_event(down.0);
            CGEventSetFlags(down.0, modifiers);
            CGEventPost(kCGHIDEventTap, down.0);
        }
        // Hold briefly so macOS apps, window borders, sliders & drag sessions reliably engage
        thread::sleep(Duration::from_millis(24));

        const FRAME_MS: u64 = 8; // ~125Hz continuous native MouseDragged cadence
        let total_dur = Duration::from_millis(drag_ms.max(80));
        let t0 = Instant::now();
        let mut prev_x = from_x;
        let mut prev_y = from_y;
        let mut frame_idx: u64 = 1;

        loop {
            if is_cancelled() {
                completed = false;
                break;
            }
            let target_t = Duration::from_millis(frame_idx.saturating_mul(FRAME_MS));
            let sleep_target = if target_t < total_dur { target_t } else { total_dur };
            let now_elapsed = t0.elapsed();
            if sleep_target > now_elapsed {
                thread::sleep(sleep_target - now_elapsed);
            }
            if is_cancelled() {
                completed = false;
                break;
            }
            let elapsed = t0.elapsed();
            let raw_t = (elapsed.as_secs_f64() / total_dur.as_secs_f64()).clamp(0.0, 1.0);
            let done = raw_t >= 1.0 || sleep_target >= total_dur;
            let u = if done {
                1.0
            } else {
                crate::macos_tools::ease_in_out_natural(raw_t)
            };
            let px = from_x + (to_x - from_x) * u;
            let py = from_y + (to_y - from_y) * u;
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
                let idx = dx.round() as i64;
                let idy = dy.round() as i64;
                if idx != 0 || idy != 0 {
                    CGEventSetIntegerValueField(drag.0, kCGMouseEventDeltaX, idx);
                    CGEventSetIntegerValueField(drag.0, kCGMouseEventDeltaY, idy);
                }
                CGEventPost(kCGHIDEventTap, drag.0);
            }
            on_drag_step(px, py);
            if done {
                break;
            }
            frame_idx += 1;
        }

        if completed {
            thread::sleep(Duration::from_millis(18));
        }
        // ALWAYS release mouse button cleanly even if cancelled mid-drag, leaving pointer parked at drop point!
        if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, up_type, last_pt, btn)) {
            tag_event(up.0);
            CGEventSetFlags(up.0, modifiers);
            CGEventPost(kCGHIDEventTap, up.0);
        }
        thread::sleep(Duration::from_millis(10));
    }

    on_drag_end(last_pt.x, last_pt.y);
    completed
}

/// Attaches native macOS TabletPoint pressure fields (`[0.08, 1.0]`) onto a mouse event so
/// pressure-aware apps & web canvases (`PointerEvent.pressure`, Photoshop, Krita, PaintMoo,
/// Freeform, etc.) respond directly to Halo's light/medium/heavy brush force.
pub(super) unsafe fn apply_native_pressure(ev: CGEventRef, pressure: f64) {
    let p = pressure.clamp(0.05, 1.0);
    unsafe {
        CGEventSetIntegerValueField(ev, kCGMouseEventSubtype, kCGEventMouseSubtypeTabletPoint);
        CGEventSetDoubleValueField(ev, kCGMouseEventPressure, p);
        CGEventSetDoubleValueField(ev, kCGTabletEventPointPressure, p);
    }
}

/// Executes one or more continuous, human-paced 4D curved brush strokes on a real canvas/drawing
/// app (`PaintMoo`, `Excalidraw`, `Freeform`, `Figma`, `Photoshop`, etc.) at ~125Hz:
/// - Curved wrist-arc air approach + gentle pre-landing aim settle ("落笔前瞄一眼")
/// - Smooth centripetal Catmull-Rom curves with Two-Thirds Power Law bend slowdown ("绕弯儿")
/// - Native 4D macOS TabletPoint pressure + light/medium/heavy velocity-dwell coupling ("重笔轻笔")
/// - Graceful ~64ms soft-lift taper on `is_soft_finish()` (no abrupt mid-canvas freeze)
/// - Guaranteed clean `MouseUp` release even if cancelled mid-stroke.
#[allow(clippy::too_many_arguments)]

pub use super::mouse_sketch::*;
