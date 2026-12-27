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

pub(super) static LAST_AGENT_CURSOR: Mutex<Option<(f64, f64)>> = Mutex::new(None);
/// Ref-counted guard indicating Halo itself is currently gliding/warping the real OS pointer.
/// While > 0, `check_human_takeover` suppresses false positives caused by Halo's own pointer motion.
pub(super) static AGENT_MOUSE_OP_DEPTH: AtomicUsize = AtomicUsize::new(0);
/// Monotonic epoch-ms timestamp recorded right when `AgentMouseOpGuard` finishes, giving macOS
/// WindowServer a brief settle window so async `CGWarpMouseCursorPosition` updates never trigger
/// false human-takeover pauses right at the end of a circle/write/drag stroke.
pub(super) static LAST_AGENT_OP_ENDED_MS: AtomicU64 = AtomicU64::new(0);
pub(super) const AGENT_MOUSE_OP_SETTLE_GRACE_MS: u64 = 400;
pub(super) static BASELINE_PHYSICAL_MOVE_SEQ: AtomicU64 = AtomicU64::new(0);
pub(super) static BASELINE_PHYSICAL_INTENT_SEQ: AtomicU64 = AtomicU64::new(0);
pub(super) static INPUT_CANCEL_GEN: AtomicU64 = AtomicU64::new(0);
/// Monotonic counter incremented when `HandMotorBus` requests a graceful mid-stroke soft-lift
/// (smoothly tapering pressure to 0 over ~64ms and lifting MouseUp cleanly without leaving a hard cut).
pub(super) static INPUT_SOFT_FINISH_GEN: AtomicU64 = AtomicU64::new(0);
pub(super) static SHELL_CANCEL_GEN: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "macos")]
pub(super) static LAST_RECORDING_ACTIVE: AtomicBool = AtomicBool::new(false);

/// Gracefully tapers & lifts any active curved brush stroke (`mouse_sketch`) over ~64ms so
/// mid-task visual shifts or live voice steers never leave an abrupt frozen stroke.
pub fn soft_finish_active_input() {
    INPUT_SOFT_FINISH_GEN.fetch_add(1, Ordering::SeqCst);
}

/// Immediately cancels any in-progress multi-step typing, drag, or smooth scroll loop
/// (invoked when the user clicks Stop or interrupts a task).
pub fn cancel_active_input() {
    INPUT_CANCEL_GEN.fetch_add(1, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    ffi::stop_hover_keep_alive();
}

/// Cancels BOTH in-progress native input (typing/drag/scroll) AND any running `run_shell` child
/// process group immediately so interrupts never hang waiting for a 120s shell timeout.
pub fn cancel_active_execution() {
    INPUT_CANCEL_GEN.fetch_add(1, Ordering::SeqCst);
    SHELL_CANCEL_GEN.fetch_add(1, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        ffi::stop_hover_keep_alive();
        if !cfg!(test) {
            unsafe {
                halo_capture_reset_action_epoch();
            }
        }
    }
}

/// Pure mirror of `halo_bridge.m::pickAlignedResolution`:
/// Computes the sharpest adaptive macOS capture resolution without letterboxing/aspect distortion:
/// - Strictly preserves native logical aspect ratio (`logical_w / logical_h`)
/// - Targets 1:1 macOS logical pixels up to `max_dim`, never upscaling past real physical pixels
/// - When `anthropic_cap` is true (Claude), caps to long edge <= 1568px and total area <= 1.15MP.
#[cfg_attr(not(test), allow(dead_code))]
pub fn compute_adaptive_capture_resolution(
    logical_w: f64,
    logical_h: f64,
    backing_scale: f64,
    max_dim: u32,
    anthropic_cap: bool,
) -> (u32, u32) {
    let w = logical_w.max(1.0);
    let h = logical_h.max(1.0);
    let scale = backing_scale.max(1.0);
    let ratio = w / h;
    let phys_long = (w * scale).max(h * scale);

    let mut target_long = w.max(h).min(f64::from(max_dim)).min(phys_long);
    if anthropic_cap {
        target_long = target_long.min(1568.0);
        let area = if w >= h {
            target_long * (target_long / ratio)
        } else {
            target_long * (target_long * ratio)
        };
        const ANTHROPIC_MAX_PIXELS: f64 = 1_150_000.0;
        if area > ANTHROPIC_MAX_PIXELS && area > 0.0 {
            target_long *= (ANTHROPIC_MAX_PIXELS / area).sqrt();
        }
    }

    let (mut tw, mut th) = if w >= h {
        (
            target_long.round() as i64,
            (target_long / ratio).round() as i64,
        )
    } else {
        (
            (target_long * ratio).round() as i64,
            target_long.round() as i64,
        )
    };
    tw = (tw.max(160)) & !1;
    th = (th.max(160)) & !1;
    (tw.max(160) as u32, th.max(160) as u32)
}

/// Sleeps up to `ms` milliseconds in tiny 6ms slices, returning `false` immediately if
/// `cancel_active_input()` incremented `INPUT_CANCEL_GEN`.
pub(super) fn sleep_cancellable(ms: u64, my_gen: u64) -> bool {
    if ms == 0 {
        return INPUT_CANCEL_GEN.load(Ordering::SeqCst) == my_gen;
    }
    let deadline = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < deadline {
        if INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
            return false;
        }
        let remain = deadline.saturating_duration_since(Instant::now());
        std::thread::sleep(remain.min(Duration::from_millis(6)));
    }
    INPUT_CANCEL_GEN.load(Ordering::SeqCst) == my_gen
}

/// Maps image pixel coordinates `(x, y)` from a screenshot of size `(img_w, img_h)`
/// onto macOS logical screen points `(logical_w, logical_h)`.
pub fn scale_point(
    x: f64,
    y: f64,
    img_w: f64,
    img_h: f64,
    logical_w: f64,
    logical_h: f64,
) -> (f64, f64) {
    let sx = if img_w > 0.0 && logical_w > 0.0 {
        (x / img_w) * logical_w
    } else {
        x
    };
    let sy = if img_h > 0.0 && logical_h > 0.0 {
        (y / img_h) * logical_h
    } else {
        y
    };
    (sx.clamp(0.0, logical_w.max(1.0)), sy.clamp(0.0, logical_h.max(1.0)))
}

pub(crate) fn monotonic_now_ms() -> u64 {
    static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1
}

pub(crate) fn is_agent_mouse_op_or_grace_active() -> bool {
    if AGENT_MOUSE_OP_DEPTH.load(Ordering::SeqCst) > 0 {
        return true;
    }
    let ended_at = LAST_AGENT_OP_ENDED_MS.load(Ordering::SeqCst);
    ended_at > 0 && monotonic_now_ms().saturating_sub(ended_at) < AGENT_MOUSE_OP_SETTLE_GRACE_MS
}

pub(super) fn snapshot_physical_mouse_baseline() {
    let snap = crate::ptt_daemon::physical_mouse_snapshot();
    BASELINE_PHYSICAL_MOVE_SEQ.store(snap.move_seq, Ordering::SeqCst);
    BASELINE_PHYSICAL_INTENT_SEQ.store(snap.intent_seq, Ordering::SeqCst);
}

pub(crate) struct AgentMouseOpGuard;

impl AgentMouseOpGuard {
    pub(crate) fn enter() -> Self {
        AGENT_MOUSE_OP_DEPTH.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for AgentMouseOpGuard {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        {
            if !cfg!(test) {
                let (rx, ry) = ffi::cursor_location();
                record_agent_cursor(rx, ry);
            }
        }
        snapshot_physical_mouse_baseline();
        LAST_AGENT_OP_ENDED_MS.store(monotonic_now_ms(), Ordering::SeqCst);
        AGENT_MOUSE_OP_DEPTH.fetch_sub(1, Ordering::SeqCst);
    }
}

pub(crate) fn record_agent_cursor(x: f64, y: f64) {
    if let Ok(mut guard) = LAST_AGENT_CURSOR.lock() {
        *guard = Some((x, y));
    }
}

pub fn reset_agent_cursor() {
    if let Ok(mut guard) = LAST_AGENT_CURSOR.lock() {
        *guard = None;
    }
    LAST_AGENT_OP_ENDED_MS.store(0, Ordering::SeqCst);
    snapshot_physical_mouse_baseline();
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HumanTakeoverResult {
    pub moved: bool,
    pub distance: f64,
    pub cursor_x: f64,
    pub cursor_y: f64,
    pub physical_event_verified: bool,
    pub physical_move_events: u64,
    pub physical_drag_or_click: bool,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn evaluate_human_takeover(
    cx: f64,
    cy: f64,
    last: Option<(f64, f64)>,
    threshold_px: f64,
    agent_op_active: bool,
    in_post_op_grace: bool,
    physical_tap_active: bool,
    physical_move_events: u64,
    physical_drag_or_click: bool,
) -> HumanTakeoverResult {
    if agent_op_active || in_post_op_grace {
        return HumanTakeoverResult {
            moved: false,
            distance: 0.0,
            cursor_x: cx,
            cursor_y: cy,
            physical_event_verified: physical_tap_active,
            physical_move_events: 0,
            physical_drag_or_click: false,
        };
    }
    if let Some((lx, ly)) = last {
        let dist = ((cx - lx).powi(2) + (cy - ly).powi(2)).sqrt();
        let moved = if physical_tap_active {
            // Require genuine non-Halo physical HID mouse events since the last agent operation:
            // eliminates false pauses from WindowServer/OS cursor warps, display changes, or
            // single-frame jitter, while still catching intentional mouse grabs or displaced clicks/drags.
            let displaced_click_or_drag = physical_drag_or_click && dist >= 56.0;
            let min_move_events: u64 = if threshold_px >= 80.0 { 4 } else { 1 };
            let sustained_physical_move =
                dist > threshold_px && physical_move_events >= min_move_events;
            displaced_click_or_drag || sustained_physical_move
        } else {
            dist > threshold_px
        };
        HumanTakeoverResult {
            moved,
            distance: dist,
            cursor_x: cx,
            cursor_y: cy,
            physical_event_verified: physical_tap_active,
            physical_move_events,
            physical_drag_or_click,
        }
    } else {
        HumanTakeoverResult {
            moved: false,
            distance: 0.0,
            cursor_x: cx,
            cursor_y: cy,
            physical_event_verified: physical_tap_active,
            physical_move_events,
            physical_drag_or_click,
        }
    }
}

pub fn check_human_takeover(threshold_px: f64) -> HumanTakeoverResult {
    // Check guard depth BEFORE and AFTER sampling `cursor_location()` so a concurrent stroke
    // finishing mid-sample can NEVER compare a mid-circle cursor position against a freshly
    // updated endpoint coordinate.
    let active_before = AGENT_MOUSE_OP_DEPTH.load(Ordering::SeqCst) > 0;
    #[cfg(target_os = "macos")]
    let (cx, cy) = ffi::cursor_location();
    #[cfg(not(target_os = "macos"))]
    let (cx, cy) = (0.0, 0.0);

    let active_after = AGENT_MOUSE_OP_DEPTH.load(Ordering::SeqCst) > 0;
    let ended_at = LAST_AGENT_OP_ENDED_MS.load(Ordering::SeqCst);
    let in_post_op_grace = ended_at > 0
        && monotonic_now_ms().saturating_sub(ended_at) < AGENT_MOUSE_OP_SETTLE_GRACE_MS;
    let last = LAST_AGENT_CURSOR.lock().ok().and_then(|g| *g);
    let phys = crate::ptt_daemon::physical_mouse_snapshot();
    let move_delta = phys
        .move_seq
        .saturating_sub(BASELINE_PHYSICAL_MOVE_SEQ.load(Ordering::SeqCst));
    let intent_delta = phys
        .intent_seq
        .saturating_sub(BASELINE_PHYSICAL_INTENT_SEQ.load(Ordering::SeqCst));
    evaluate_human_takeover(
        cx,
        cy,
        last,
        threshold_px,
        active_before || active_after,
        in_post_op_grace,
        phys.tap_active,
        move_delta,
        intent_delta > 0,
    )
}

