//! Native macOS automation tools: screen capture, mouse/keyboard control,
//! Accessibility UI tree, AppleScript/JXA, shell execution, and clipboard.

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
use crate::cursor_daemon;
#[cfg(target_os = "macos")]
use crate::ffi;

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn halo_ensure_windows_shareable() -> i32;
    fn halo_capture_screens_json(
        max_width: i32,
        quality: f64,
        cursor_only: i32,
        aspect_align: i32,
        show_cursor: i32,
        exclude_pid: i32,
        cursor_pid: i32,
        use_stream_cache: i32,
        prev_frame_hash: u64,
        skip_if_unchanged: i32,
        require_fresh_after_action: i32,
        fresh_wait_budget_ms: i32,
        max_frame_age_ms: i32,
        compose_multi_display: i32,
    ) -> *mut std::ffi::c_char;
    fn halo_capture_stream_stop();
    fn halo_capture_stream_mark_baseline();
    fn halo_capture_stream_pulse_json() -> *mut std::ffi::c_char;
    fn halo_stream_grab_fresh_cgimage(
        prev_hash: u64,
        wait_budget_ms: i32,
        out_hash: *mut u64,
        out_changed: *mut i32,
    ) -> *mut std::ffi::c_void;
    fn halo_release_cgimage(img: *mut std::ffi::c_void);
    fn halo_compose_contact_sheet_json(
        images: *const *const std::ffi::c_void,
        labels: *const *const std::ffi::c_char,
        count: i32,
        tile_w: i32,
        quality: f64,
    ) -> *mut std::ffi::c_char;
    fn halo_capture_mark_action_start(expect_window_change: i32);
    fn halo_capture_mark_action_start_at(
        expect_window_change: i32,
        target_x: f64,
        target_y: f64,
    );
    fn halo_capture_mark_action_end();
    fn halo_capture_reset_action_epoch();
    fn halo_frontmost_app_json(exclude_pid: i32, cursor_pid: i32) -> *mut std::ffi::c_char;
    fn halo_window_at_point_json(
        x: f64,
        y: f64,
        self_pid: i32,
        cursor_pid: i32,
    ) -> *mut std::ffi::c_char;
    fn halo_activate_app_pid(pid: i32) -> i32;
    fn halo_active_system_overlays_json(
        exclude_pid: i32,
        cursor_pid: i32,
        target_app_hint: *const std::ffi::c_char,
    ) -> *mut std::ffi::c_char;
    fn halo_bridge_free_str(ptr: *mut std::ffi::c_char);
    fn halo_clipboard_read_text() -> *mut std::ffi::c_char;
    fn halo_clipboard_write_text(utf8_text: *const std::ffi::c_char) -> i32;
    fn halo_clipboard_write_media(
        image_path: *const std::ffi::c_char,
        file_paths_json: *const std::ffi::c_char,
    ) -> i32;
    fn halo_quicklook_preview(path: *const std::ffi::c_char) -> i32;
    fn halo_reveal_in_finder(path: *const std::ffi::c_char) -> i32;
}

#[cfg(unix)]
unsafe extern "C" {
    fn setpgid(pid: i32, pgid: i32) -> i32;
    fn kill(pid: i32, sig: i32) -> i32;
}

#[cfg(target_os = "macos")]
fn take_bridge_string(ptr: *mut std::ffi::c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    let s = unsafe { std::ffi::CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned();
    unsafe {
        halo_bridge_free_str(ptr);
    }
    Some(s)
}

static LAST_AGENT_CURSOR: Mutex<Option<(f64, f64)>> = Mutex::new(None);
/// Ref-counted guard indicating Halo itself is currently gliding/warping the real OS pointer.
/// While > 0, `check_human_takeover` suppresses false positives caused by Halo's own pointer motion.
static AGENT_MOUSE_OP_DEPTH: AtomicUsize = AtomicUsize::new(0);
/// Monotonic epoch-ms timestamp recorded right when `AgentMouseOpGuard` finishes, giving macOS
/// WindowServer a brief settle window so async `CGWarpMouseCursorPosition` updates never trigger
/// false human-takeover pauses right at the end of a circle/write/drag stroke.
static LAST_AGENT_OP_ENDED_MS: AtomicU64 = AtomicU64::new(0);
const AGENT_MOUSE_OP_SETTLE_GRACE_MS: u64 = 400;
static BASELINE_PHYSICAL_MOVE_SEQ: AtomicU64 = AtomicU64::new(0);
static BASELINE_PHYSICAL_INTENT_SEQ: AtomicU64 = AtomicU64::new(0);
static INPUT_CANCEL_GEN: AtomicU64 = AtomicU64::new(0);
/// Monotonic counter incremented when `HandMotorBus` requests a graceful mid-stroke soft-lift
/// (smoothly tapering pressure to 0 over ~64ms and lifting MouseUp cleanly without leaving a hard cut).
static INPUT_SOFT_FINISH_GEN: AtomicU64 = AtomicU64::new(0);
static SHELL_CANCEL_GEN: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "macos")]
static LAST_RECORDING_ACTIVE: AtomicBool = AtomicBool::new(false);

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
fn sleep_cancellable(ms: u64, my_gen: u64) -> bool {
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

fn snapshot_physical_mouse_baseline() {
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
fn evaluate_human_takeover(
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontmostInfo {
    pub app_name: String,
    pub bundle_id: String,
    pub pid: i32,
    pub window_title: String,
    pub display_origin_x: f64,
    pub display_origin_y: f64,
    pub display_width: f64,
    pub display_height: f64,
    pub resolved_via_z_order: bool,
}

pub fn get_frontmost_info() -> FrontmostInfo {
    #[cfg(target_os = "macos")]
    {
        let self_pid = std::process::id() as i32;
        let cursor_pid = cursor_daemon::helper_pid().unwrap_or(0);
        // Fast, zero-Automation-TCC in-process Z-order-aware query:
        // automatically skips Halo's own panel and screen-recorder control bars so UI tree
        // and frontmost metadata always reflect the true underlying target application.
        if let Some(json) = take_bridge_string(unsafe { halo_frontmost_app_json(self_pid, cursor_pid) })
            && let Ok(v) = serde_json::from_str::<serde_json::Value>(&json)
        {
            let pid = v.get("pid").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
            if pid > 0 {
                let app_name = v
                    .get("appName")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let bundle_id = v
                    .get("bundleId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let fallback_title = v
                    .get("fallbackWindowTitle")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let ax_title = ffi::focused_window_title(pid);
                let window_title = if !ax_title.is_empty() { ax_title } else { fallback_title };
                let (main_w, main_h) = ffi::main_display_bounds();
                let display_origin_x = v.get("displayOriginX").and_then(|x| x.as_f64()).unwrap_or(0.0);
                let display_origin_y = v.get("displayOriginY").and_then(|x| x.as_f64()).unwrap_or(0.0);
                let display_width = v
                    .get("displayWidth")
                    .and_then(|x| x.as_f64())
                    .filter(|w| *w > 1.0)
                    .unwrap_or(main_w);
                let display_height = v
                    .get("displayHeight")
                    .and_then(|x| x.as_f64())
                    .filter(|h| *h > 1.0)
                    .unwrap_or(main_h);
                let resolved_via_z_order = v
                    .get("resolvedViaZOrder")
                    .and_then(|x| x.as_bool())
                    .unwrap_or(false);
                return FrontmostInfo {
                    app_name,
                    bundle_id,
                    pid,
                    window_title,
                    display_origin_x,
                    display_origin_y,
                    display_width,
                    display_height,
                    resolved_via_z_order,
                };
            }
        }
        let (main_w, main_h) = ffi::main_display_bounds();
        return FrontmostInfo {
            app_name: String::new(),
            bundle_id: String::new(),
            pid: 0,
            window_title: String::new(),
            display_origin_x: 0.0,
            display_origin_y: 0.0,
            display_width: main_w,
            display_height: main_h,
            resolved_via_z_order: false,
        };
    }

    #[cfg(not(target_os = "macos"))]
    FrontmostInfo {
        app_name: String::new(),
        bundle_id: String::new(),
        pid: 0,
        window_title: String::new(),
        display_origin_x: 0.0,
        display_origin_y: 0.0,
        display_width: 0.0,
        display_height: 0.0,
        resolved_via_z_order: false,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedScreen {
    pub screen_index: usize,
    pub label: String,
    pub is_cursor_screen: bool,
    pub base64: String,
    pub mime_type: String,
    pub image_width: u32,
    pub image_height: u32,
    pub logical_origin_x: f64,
    pub logical_origin_y: f64,
    pub logical_width: f64,
    pub logical_height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemOverlayInfo {
    pub app_name: String,
    pub bundle_id: String,
    pub pid: i32,
    pub hidden_from_screenshot: bool,
    pub window_count: usize,
    #[serde(default)]
    pub nodes: serde_json::Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawOverlayMeta {
    #[serde(default)]
    app_name: String,
    #[serde(default)]
    bundle_id: String,
    #[serde(default)]
    pid: i32,
    #[serde(default)]
    hidden_from_screenshot: bool,
    #[serde(default)]
    window_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawOverlaysEnvelope {
    #[serde(default)]
    overlays: Vec<RawOverlayMeta>,
}

#[cfg(target_os = "macos")]
fn query_active_system_overlays_meta(target_app_hint: Option<&str>) -> Vec<RawOverlayMeta> {
    if cfg!(test) {
        return Vec::new();
    }
    let self_pid = std::process::id() as i32;
    let cursor_pid = cursor_daemon::helper_pid().unwrap_or(0);
    let c_hint = target_app_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| std::ffi::CString::new(s).ok());
    let hint_ptr = c_hint.as_ref().map_or(std::ptr::null(), |c| c.as_ptr());
    let Some(json) = take_bridge_string(unsafe {
        halo_active_system_overlays_json(self_pid, cursor_pid, hint_ptr)
    }) else {
        return Vec::new();
    };
    serde_json::from_str::<RawOverlaysEnvelope>(&json)
        .map(|env| env.overlays)
        .unwrap_or_default()
}

#[cfg(target_os = "macos")]
fn hydrate_single_overlay(
    ov: RawOverlayMeta,
    trusted: bool,
    max_nodes_per_overlay: usize,
    budget_ms_per_overlay: u64,
    keep_empty: bool,
) -> Option<SystemOverlayInfo> {
    if ov.pid <= 0 {
        return None;
    }
    let nodes = if trusted {
        ffi::collect_ax_windows_tree(ov.pid, max_nodes_per_overlay, budget_ms_per_overlay)
    } else {
        Vec::new()
    };
    // Skip dormant background processes (e.g. screencaptureui when Cmd+Shift+5 is closed)
    if !keep_empty && nodes.is_empty() && ov.window_count == 0 {
        return None;
    }
    if !keep_empty && trusted && nodes.is_empty() {
        return None;
    }
    Some(SystemOverlayInfo {
        app_name: ov.app_name,
        bundle_id: ov.bundle_id,
        pid: ov.pid,
        hidden_from_screenshot: ov.hidden_from_screenshot,
        window_count: ov.window_count,
        nodes: serde_json::to_value(nodes).unwrap_or(serde_json::Value::Array(vec![])),
    })
}

#[cfg(target_os = "macos")]
fn hydrate_system_overlays(
    metas: Vec<RawOverlayMeta>,
    max_nodes_per_overlay: usize,
    budget_ms_per_overlay: u64,
    keep_empty: bool,
) -> Vec<SystemOverlayInfo> {
    if metas.is_empty() {
        return Vec::new();
    }
    let trusted = ffi::is_accessibility_trusted();
    if metas.len() == 1 {
        return metas
            .into_iter()
            .filter_map(|ov| {
                hydrate_single_overlay(
                    ov,
                    trusted,
                    max_nodes_per_overlay,
                    budget_ms_per_overlay,
                    keep_empty,
                )
            })
            .collect();
    }
    // Hydrate multiple overlay AX trees concurrently across worker threads.
    std::thread::scope(|s| {
        let handles: Vec<_> = metas
            .into_iter()
            .map(|ov| {
                s.spawn(move || {
                    hydrate_single_overlay(
                        ov,
                        trusted,
                        max_nodes_per_overlay,
                        budget_ms_per_overlay,
                        keep_empty,
                    )
                })
            })
            .collect();
        handles
            .into_iter()
            .filter_map(|h| h.join().ok().flatten())
            .collect()
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompositeDisplayRect {
    pub screen_index: usize,
    pub norm_x: f64,
    pub norm_y: f64,
    pub norm_w: f64,
    pub norm_h: f64,
    pub logical_origin_x: f64,
    pub logical_origin_y: f64,
    pub logical_width: f64,
    pub logical_height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompositeDisplayLayout {
    pub composite_width: u32,
    pub composite_height: u32,
    pub active_rect: CompositeDisplayRect,
    #[serde(default)]
    pub thumbnails: Vec<CompositeDisplayRect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectedWindowInfo {
    #[serde(default)]
    pub app_name: String,
    #[serde(default)]
    pub bundle_id: String,
    #[serde(default)]
    pub window_title: String,
    #[serde(default)]
    pub pid: i32,
    #[serde(default)]
    pub screen_index: usize,
    #[serde(default)]
    pub logical_x: f64,
    #[serde(default)]
    pub logical_y: f64,
    #[serde(default)]
    pub logical_width: f64,
    #[serde(default)]
    pub logical_height: f64,
    #[serde(default)]
    pub norm_x1: i32,
    #[serde(default)]
    pub norm_y1: i32,
    #[serde(default)]
    pub norm_x2: i32,
    #[serde(default)]
    pub norm_y2: i32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HelperCaptureOutput {
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    unchanged: bool,
    #[serde(default)]
    screen_changed: Option<bool>,
    #[serde(default)]
    roi_changed: bool,
    #[serde(default)]
    frame_source: String,
    #[serde(default)]
    frame_age_ms: i64,
    #[serde(default)]
    frame_hash: String,
    #[serde(default)]
    stream_seq: u64,
    #[serde(default)]
    motion_active: bool,
    #[serde(default)]
    quiet_ms: i64,
    #[serde(default)]
    last_change_ratio: f64,
    #[serde(default)]
    recording_active: bool,
    #[serde(default)]
    excluded_window_count: usize,
    #[serde(default)]
    capture_ms: u64,
    #[serde(default)]
    error_code: String,
    #[serde(default)]
    error: String,
    #[serde(default)]
    screens: Vec<CapturedScreen>,
    #[serde(default)]
    cursor_x: f64,
    #[serde(default)]
    cursor_y: f64,
    #[serde(default)]
    active_system_overlays: Vec<RawOverlayMeta>,
    #[serde(default)]
    protected_windows: Vec<ProtectedWindowInfo>,
    #[serde(default)]
    composite_layout: Option<CompositeDisplayLayout>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenCaptureResult {
    pub base64: String,
    pub mime_type: String,
    pub image_width: u32,
    pub image_height: u32,
    pub logical_origin_x: f64,
    pub logical_origin_y: f64,
    pub logical_width: f64,
    pub logical_height: f64,
    pub cursor_x: f64,
    pub cursor_y: f64,
    pub frontmost_app: String,
    pub frontmost_window: String,
    pub screens: Vec<CapturedScreen>,
    pub unchanged: bool,
    pub screen_changed: bool,
    pub roi_changed: bool,
    pub frame_source: String,
    pub frame_age_ms: i64,
    pub frame_hash: String,
    pub stream_seq: u64,
    pub motion_active: bool,
    pub quiet_ms: i64,
    pub last_change_ratio: f64,
    pub recording_active: bool,
    pub excluded_window_count: usize,
    pub capture_ms: u64,
    pub active_system_overlays: Vec<SystemOverlayInfo>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub protected_windows: Vec<ProtectedWindowInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub composite_layout: Option<CompositeDisplayLayout>,
}

pub fn ensure_windows_shareable() -> bool {
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            return true;
        }
        unsafe { halo_ensure_windows_shareable() >= 0 }
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

/// Mirror of `halo_bridge.m`'s unobstructed screen visibility policy ("what the user sees, Halo sees"):
/// ZERO windows are excluded from ScreenCaptureKit — the vision model sees the complete desktop directly.
#[cfg_attr(not(test), allow(dead_code))]
pub fn should_exclude_capture_window(
    _title: &str,
    _bundle_id: &str,
    _app_name: &str,
    _owner_pid: i32,
    _cursor_pid: i32,
    _layer: i32,
) -> bool {
    false
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenStreamPulse {
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub seq: u64,
    #[serde(default)]
    pub baseline_seq: u64,
    #[serde(default = "default_neg_one")]
    pub frame_age_ms: i64,
    #[serde(default = "default_quiet_ms")]
    pub quiet_ms: i64,
    #[serde(default)]
    pub motion_active: bool,
    #[serde(default)]
    pub last_change_ratio: f64,
    #[serde(default)]
    pub drift_ratio: f64,
    #[serde(default)]
    pub frontmost_app: String,
    #[serde(default)]
    pub frontmost_pid: i32,
    #[serde(default)]
    pub frontmost_changed_since_baseline: bool,
    #[serde(default)]
    pub scene_shifted: bool,
}

fn default_neg_one() -> i64 {
    -1
}

fn default_quiet_ms() -> i64 {
    9999
}

impl Default for ScreenStreamPulse {
    fn default() -> Self {
        Self {
            running: false,
            seq: 0,
            baseline_seq: 0,
            frame_age_ms: -1,
            quiet_ms: 9999,
            motion_active: false,
            last_change_ratio: 0.0,
            drift_ratio: 0.0,
            frontmost_app: String::new(),
            frontmost_pid: 0,
            frontmost_changed_since_baseline: false,
            scene_shifted: false,
        }
    }
}

/// Zero-encoding, zero-screenshot real-time visual pulse read directly from Halo's persistent
/// 5fps SCStream cache (<0.1ms): exposes live frame seq, motion state, scene drift ratio, and
/// frontmost app transitions for unified eye-hand-mouth beat synchronization.
pub fn screen_stream_pulse() -> ScreenStreamPulse {
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            return ScreenStreamPulse::default();
        }
        let Some(raw) = take_bridge_string(unsafe { halo_capture_stream_pulse_json() }) else {
            return ScreenStreamPulse::default();
        };
        serde_json::from_str::<ScreenStreamPulse>(&raw).unwrap_or_default()
    }
    #[cfg(not(target_os = "macos"))]
    {
        ScreenStreamPulse::default()
    }
}

pub fn screen_stream_mark_baseline() {
    #[cfg(target_os = "macos")]
    {
        if !cfg!(test) {
            unsafe {
                halo_capture_stream_mark_baseline();
            }
        }
    }
}

pub fn stop_capture_stream() {
    #[cfg(target_os = "macos")]
    {
        if !cfg!(test) {
            unsafe {
                halo_capture_stream_stop();
            }
        }
    }
}

#[cfg(target_os = "macos")]
struct GuiActionEpochGuard;

#[cfg(target_os = "macos")]
impl GuiActionEpochGuard {
    fn begin(expect_window_change: bool) -> Self {
        if !cfg!(test) {
            unsafe {
                halo_capture_mark_action_start(i32::from(expect_window_change));
            }
        }
        Self
    }

    fn begin_at(expect_window_change: bool, target_x: f64, target_y: f64) -> Self {
        if !cfg!(test) {
            unsafe {
                halo_capture_mark_action_start_at(
                    i32::from(expect_window_change),
                    target_x,
                    target_y,
                );
            }
        }
        Self
    }
}

#[cfg(target_os = "macos")]
impl Drop for GuiActionEpochGuard {
    fn drop(&mut self) {
        if !cfg!(test) {
            unsafe {
                halo_capture_mark_action_end();
            }
        }
    }
}

pub fn capture_screen(
    max_width: u32,
    show_cursor: bool,
    cursor_only: bool,
    aspect_align: bool,
    quality: Option<f64>,
    use_stream_cache: bool,
    prev_frame_hash: Option<u64>,
    skip_if_unchanged: bool,
    require_fresh_after_action: bool,
    fresh_wait_budget_ms: Option<u32>,
    max_frame_age_ms: Option<u32>,
    compose_multi_display: bool,
) -> Result<ScreenCaptureResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (
            max_width,
            show_cursor,
            cursor_only,
            aspect_align,
            quality,
            use_stream_cache,
            prev_frame_hash,
            skip_if_unchanged,
            require_fresh_after_action,
            fresh_wait_budget_ms,
            max_frame_age_ms,
            compose_multi_display,
        );
        return Err("capture_screen is only supported on macOS".into());
    }

    #[cfg(target_os = "macos")]
    {
        // Strict ScreenCaptureKit-only zero-disk-IO capture with transient retry:
        // Keeps Halo's own UI windows (HUD, Settings, Board, Update Prompt, QuickLook) visible
        // ("what the user sees, Halo sees") while excluding only the synthetic `halo-cursor` overlay
        // and third-party screen-recorder floating HUD bars.
        let target_max = max_width.clamp(320, 2560) as i32;
        let qual = quality.unwrap_or(0.78).clamp(0.3, 0.95);
        let pid = std::process::id() as i32;
        let cursor_pid = cursor_daemon::helper_pid().unwrap_or(0);
        let prev_hash = prev_frame_hash.unwrap_or(0);
        let fresh_budget = fresh_wait_budget_ms.unwrap_or(260).clamp(60, 1500) as i32;
        let max_age = max_frame_age_ms.unwrap_or(0).min(30_000) as i32;

        let mut last_err = String::from("ScreenCaptureKit returned empty response");
        let mut last_code = String::from("empty");

        for attempt in 0..2 {
            let raw_json = take_bridge_string(unsafe {
                halo_capture_screens_json(
                    target_max,
                    qual,
                    i32::from(cursor_only),
                    i32::from(aspect_align),
                    i32::from(show_cursor),
                    pid,
                    cursor_pid,
                    i32::from(use_stream_cache && attempt == 0),
                    prev_hash,
                    i32::from(skip_if_unchanged && !require_fresh_after_action),
                    i32::from(require_fresh_after_action && attempt == 0),
                    fresh_budget,
                    max_age,
                    i32::from(compose_multi_display),
                )
            });

            if let Some(json) = raw_json
                && let Ok(parsed) = serde_json::from_str::<HelperCaptureOutput>(&json)
            {
                // Auto-sync virtual cursor cadence (60Hz during concurrent screen recording vs 120Hz idle)
                let prev_rec = LAST_RECORDING_ACTIVE.swap(parsed.recording_active, Ordering::Relaxed);
                if prev_rec != parsed.recording_active {
                    cursor_daemon::set_recording_cadence(parsed.recording_active);
                }

                if parsed.ok && parsed.unchanged {
                    let front = get_frontmost_info();
                    let source = if parsed.frame_source.is_empty() {
                        "scstream_unchanged".to_string()
                    } else {
                        parsed.frame_source
                    };
                    return Ok(ScreenCaptureResult {
                        base64: String::new(),
                        mime_type: "image/jpeg".into(),
                        image_width: 0,
                        image_height: 0,
                        logical_origin_x: front.display_origin_x,
                        logical_origin_y: front.display_origin_y,
                        logical_width: front.display_width,
                        logical_height: front.display_height,
                        cursor_x: parsed.cursor_x,
                        cursor_y: parsed.cursor_y,
                        frontmost_app: front.app_name,
                        frontmost_window: front.window_title,
                        screens: Vec::new(),
                        unchanged: true,
                        screen_changed: false,
                        roi_changed: false,
                        frame_source: source,
                        frame_age_ms: parsed.frame_age_ms,
                        frame_hash: parsed.frame_hash,
                        stream_seq: parsed.stream_seq,
                        motion_active: parsed.motion_active,
                        quiet_ms: parsed.quiet_ms,
                        last_change_ratio: parsed.last_change_ratio,
                        recording_active: parsed.recording_active,
                        excluded_window_count: parsed.excluded_window_count,
                        capture_ms: parsed.capture_ms,
                        active_system_overlays: Vec::new(),
                        protected_windows: parsed.protected_windows,
                        composite_layout: None,
                    });
                }

                if parsed.ok
                    && let Some(primary) = parsed.screens.first()
                {
                    let front = get_frontmost_info();
                    let source = if parsed.frame_source.is_empty() {
                        "scstream_live".to_string()
                    } else {
                        parsed.frame_source
                    };
                    let screen_changed = parsed.screen_changed.unwrap_or(!parsed.unchanged);
                    return Ok(ScreenCaptureResult {
                        base64: primary.base64.clone(),
                        mime_type: primary.mime_type.clone(),
                        image_width: primary.image_width,
                        image_height: primary.image_height,
                        logical_origin_x: primary.logical_origin_x,
                        logical_origin_y: primary.logical_origin_y,
                        logical_width: primary.logical_width,
                        logical_height: primary.logical_height,
                        cursor_x: parsed.cursor_x,
                        cursor_y: parsed.cursor_y,
                        frontmost_app: front.app_name,
                        frontmost_window: front.window_title,
                        screens: parsed.screens,
                        unchanged: false,
                        screen_changed,
                        roi_changed: parsed.roi_changed,
                        frame_source: source,
                        frame_age_ms: parsed.frame_age_ms,
                        frame_hash: parsed.frame_hash,
                        stream_seq: parsed.stream_seq,
                        motion_active: parsed.motion_active,
                        quiet_ms: parsed.quiet_ms,
                        last_change_ratio: parsed.last_change_ratio,
                        recording_active: parsed.recording_active,
                        excluded_window_count: 0,
                        capture_ms: parsed.capture_ms,
                        active_system_overlays: Vec::new(),
                        protected_windows: parsed.protected_windows,
                        composite_layout: None,
                    });
                }

                if !parsed.error_code.is_empty() {
                    last_code = parsed.error_code;
                }
                if !parsed.error.is_empty() {
                    last_err = parsed.error;
                }
                if last_code == "permission_denied" {
                    return Err(format!(
                        "Screen Recording permission denied ({last_err}). Please grant Screen Recording permission in System Settings."
                    ));
                }
            }

            if attempt == 0 {
                std::thread::sleep(Duration::from_millis(80));
            }
        }

        Err(format!("ScreenCaptureKit capture failed [{last_code}]: {last_err}"))
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiTreeResult {
    pub frontmost_app: String,
    pub window_title: String,
    pub pid: i32,
    pub logical_origin_x: f64,
    pub logical_origin_y: f64,
    pub logical_width: f64,
    pub logical_height: f64,
    pub accessibility_trusted: bool,
    pub resolved_via_z_order: bool,
    pub ax_ms: u64,
    pub nodes: serde_json::Value,
    pub system_overlays: Vec<SystemOverlayInfo>,
}

pub fn get_ui_tree(
    max_nodes: usize,
    include_system_overlays: bool,
    target_app: Option<&str>,
) -> UiTreeResult {
    let t0 = Instant::now();
    let front = get_frontmost_info();
    #[cfg(target_os = "macos")]
    {
        let trusted = ffi::is_accessibility_trusted();
        let clean_target = target_app.map(str::trim).filter(|s| !s.is_empty());

        if let Some(hint) = clean_target {
            let metas = query_active_system_overlays_meta(Some(hint));
            if let Some(first) = metas.first() {
                let target_nodes = if trusted {
                    ffi::collect_ax_windows_tree(first.pid, max_nodes, 380)
                } else {
                    Vec::new()
                };
                let ax_ms = t0.elapsed().as_millis() as u64;
                return UiTreeResult {
                    frontmost_app: first.app_name.clone(),
                    window_title: first.bundle_id.clone(),
                    pid: first.pid,
                    logical_origin_x: front.display_origin_x,
                    logical_origin_y: front.display_origin_y,
                    logical_width: front.display_width,
                    logical_height: front.display_height,
                    accessibility_trusted: trusted,
                    resolved_via_z_order: false,
                    ax_ms,
                    nodes: serde_json::to_value(target_nodes)
                        .unwrap_or(serde_json::Value::Array(vec![])),
                    system_overlays: Vec::new(),
                };
            }
        }

        let (nodes, system_overlays) = if include_system_overlays {
            let front_pid = front.pid;
            std::thread::scope(|s| {
                let primary_h = s.spawn(move || {
                    if trusted && front_pid > 0 {
                        ffi::collect_ax_tree(front_pid, max_nodes)
                    } else {
                        Vec::new()
                    }
                });
                let overlays_h = s.spawn(|| {
                    let metas = query_active_system_overlays_meta(None);
                    hydrate_system_overlays(metas, 60, 180, false)
                });
                (
                    primary_h.join().unwrap_or_default(),
                    overlays_h.join().unwrap_or_default(),
                )
            })
        } else {
            let n = if trusted && front.pid > 0 {
                ffi::collect_ax_tree(front.pid, max_nodes)
            } else {
                Vec::new()
            };
            (n, Vec::new())
        };
        let ax_ms = t0.elapsed().as_millis() as u64;
        UiTreeResult {
            frontmost_app: front.app_name,
            window_title: front.window_title,
            pid: front.pid,
            logical_origin_x: front.display_origin_x,
            logical_origin_y: front.display_origin_y,
            logical_width: front.display_width,
            logical_height: front.display_height,
            accessibility_trusted: trusted,
            resolved_via_z_order: front.resolved_via_z_order,
            ax_ms,
            nodes: serde_json::to_value(nodes).unwrap_or(serde_json::Value::Array(vec![])),
            system_overlays,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (max_nodes, include_system_overlays, target_app);
        UiTreeResult {
            frontmost_app: front.app_name,
            window_title: front.window_title,
            pid: front.pid,
            logical_origin_x: 0.0,
            logical_origin_y: 0.0,
            logical_width: 0.0,
            logical_height: 0.0,
            accessibility_trusted: false,
            resolved_via_z_order: false,
            ax_ms: t0.elapsed().as_millis() as u64,
            nodes: serde_json::Value::Array(vec![]),
            system_overlays: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SketchWaypoint {
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub pause_ms: Option<u64>,
    #[serde(default)]
    pub pressure: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseActionPayload {
    pub action: String, // click | double_click | triple_click | right_click | middle_click | move | drag | right_drag | sketch | scroll
    pub x: f64,
    pub y: f64,
    pub x2: Option<f64>,
    pub y2: Option<f64>,
    #[serde(default)]
    pub strokes: Option<Vec<Vec<SketchWaypoint>>>,
    #[serde(default)]
    pub sketch_style: Option<String>, // "sketch" | "fluid" | "precise"
    #[serde(default)]
    pub sketch_pace: Option<String>, // "delicate" | "thoughtful" | "expressive"
    #[serde(default)]
    pub sketch_weight: Option<String>, // "light" | "medium" | "heavy"
    #[serde(default)]
    pub stroke_weights: Option<Vec<Option<String>>>, // per-stroke weight overrides
    pub coordinate_space: Option<String>, // "image" | "logical"
    pub image_width: Option<f64>,
    pub image_height: Option<f64>,
    pub logical_origin_x: Option<f64>,
    pub logical_origin_y: Option<f64>,
    pub logical_width: Option<f64>,
    pub logical_height: Option<f64>,
    pub dx: Option<i32>,
    pub dy: Option<i32>,
    pub label: Option<String>,
    pub modifiers: Option<Vec<String>>,
    pub speed: Option<String>, // "fast" | "balanced" | "cinematic"
    #[serde(default)]
    pub skip_ax_probe: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseActionResult {
    pub ok: bool,
    pub logical_x: f64,
    pub logical_y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_was_inactive: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activated_before_click: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub halo_occluded: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_selected: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_ms: Option<u64>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WindowAtPointInfo {
    #[serde(default)]
    found: bool,
    #[serde(default)]
    pid: i32,
    #[serde(default)]
    window_number: i64,
    #[serde(default)]
    app_name: String,
    #[serde(default)]
    layer: i32,
    #[serde(default)]
    is_halo_self: bool,
    #[serde(default)]
    is_frontmost: bool,
    #[serde(default)]
    is_system_overlay: bool,
}

#[cfg(target_os = "macos")]
fn query_window_at_point(x: f64, y: f64) -> WindowAtPointInfo {
    if cfg!(test) {
        return WindowAtPointInfo::default();
    }
    let self_pid = std::process::id() as i32;
    let cursor_pid = cursor_daemon::helper_pid().unwrap_or(0);
    take_bridge_string(unsafe { halo_window_at_point_json(x, y, self_pid, cursor_pid) })
        .and_then(|s| serde_json::from_str::<WindowAtPointInfo>(&s).ok())
        .unwrap_or_default()
}

/// Natural blended cubic + quintic ease-in-out curve: gentle acceleration out of rest,
/// fluid mid-flight cruise, and a soft cushioned stop with zero abrupt braking.
pub fn ease_in_out_natural(t: f64) -> f64 {
    let x = t.clamp(0.0, 1.0);
    let cubic = if x < 0.5 {
        4.0 * x * x * x
    } else {
        1.0 - (-2.0 * x + 2.0).powi(3) * 0.5
    };
    let quintic = x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
    0.55 * cubic + 0.45 * quintic
}

/// Samples a point along a subtle human wrist-arc Quadratic Bezier path from `(from_x, from_y)`
/// to `(to_x, to_y)` parameterized by `ease_in_out_natural(t_linear)`.
/// Short micro-moves (`< 18px`) stay linear; longer moves bow subtly perpendicular to travel.
pub fn sample_natural_arc_point(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    t_linear: f64,
) -> (f64, f64) {
    let t = t_linear.clamp(0.0, 1.0);
    if t <= 0.0 {
        return (from_x, from_y);
    }
    if t >= 1.0 {
        return (to_x, to_y);
    }
    let u = ease_in_out_natural(t);
    let dx = to_x - from_x;
    let dy = to_y - from_y;
    let dist = dx.hypot(dy);
    if dist < 18.0 {
        return (from_x + dx * u, from_y + dy * u);
    }
    let mid_x = (from_x + to_x) * 0.5;
    let mid_y = (from_y + to_y) * 0.5;
    let nx = -dy / dist;
    let ny = dx / dist;
    let sign = if dx >= 0.0 { -1.0 } else { 1.0 };
    let curve = (dist * 0.068).min(34.0) * sign;
    let ctrl_x = mid_x + nx * curve;
    let ctrl_y = mid_y + ny * curve;
    let omt = 1.0 - u;
    let px = omt * omt * from_x + 2.0 * omt * u * ctrl_x + u * u * to_x;
    let py = omt * omt * from_y + 2.0 * omt * u * ctrl_y + u * u * to_y;
    (px, py)
}

/// Computes fast distance-adaptive continuous pointer glide duration (in ms) honoring
/// the configured speed profile (`"instant"`, `"fast"`, `"balanced"`, `"cinematic"`).
/// `"instant"` (Execution Mode) warps immediately (0ms glide) for sub-30ms clicks while Voice Mode
/// preserves the 120Hz natural wrist-arc curve.
pub fn compute_glide_duration_ms_with_speed(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    speed: Option<&str>,
) -> u64 {
    if matches!(
        speed.map(|s| s.trim().to_ascii_lowercase()).as_deref(),
        Some("instant") | Some("execution")
    ) {
        return 0;
    }
    let dist = ((to_x - from_x).powi(2) + (to_y - from_y).powi(2)).sqrt();
    if dist < 4.0 {
        return 0;
    }
    let base = (78.0 + dist.sqrt() * 6.4 + dist * 0.036).clamp(105.0, 310.0);
    let (scale, lo, hi) = match speed.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("fast") => (0.68, 72.0, 210.0),
        Some("cinematic") | Some("slow") => (1.55, 165.0, 520.0),
        _ => (1.0, 105.0, 310.0),
    };
    (base * scale).clamp(lo, hi).round() as u64
}

/// Computes default (`"balanced"`) adaptive pointer glide duration (in ms).
#[allow(dead_code)]
pub fn compute_glide_duration_ms(from_x: f64, from_y: f64, to_x: f64, to_y: f64) -> u64 {
    compute_glide_duration_ms_with_speed(from_x, from_y, to_x, to_y, Some("balanced"))
}

/// A single 4D time-stamped point `(t_ms, x, y, pressure)` along a human-paced curved stroke.
#[derive(Debug, Clone, Copy)]
pub struct SketchTrajectorySample {
    pub t_ms: f64,
    pub x: f64,
    pub y: f64,
    /// Continuous normalized brush pressure in `[0.08, 1.0]` (light 0.2-0.38, medium 0.5-0.68, heavy 0.8-1.0).
    pub pressure: f64,
}

/// Complete planned 4D kinematics for one continuous brush stroke on a real canvas.
#[derive(Debug, Clone)]
pub struct PlannedCanvasStroke {
    pub samples: Vec<SketchTrajectorySample>,
    pub total_ms: u64,
    pub pre_aim_ms: u64,
    pub post_think_ms: u64,
    pub entry_dwell_ms: u64,
    pub exit_dwell_ms: u64,
    pub aim_offset: (f64, f64),
}

/// Input waypoint for 4D canvas trajectory planning: `(x, y, pause_ms, pressure)`.
pub type RawSketchPoint4D = (f64, f64, Option<u64>, Option<f64>);

fn eval_centripetal_catmull_rom(
    p0: (f64, f64),
    p1: (f64, f64),
    p2: (f64, f64),
    p3: (f64, f64),
    local_u: f64,
) -> (f64, f64) {
    let dist_alpha = |a: (f64, f64), b: (f64, f64)| -> f64 {
        let d = (b.0 - a.0).hypot(b.1 - a.1);
        d.max(1e-3).sqrt()
    };
    let t0 = 0.0_f64;
    let t1 = t0 + dist_alpha(p0, p1);
    let t2 = t1 + dist_alpha(p1, p2);
    let t3 = t2 + dist_alpha(p2, p3);
    let t = t1 + local_u.clamp(0.0, 1.0) * (t2 - t1);

    let lerp_pt = |a: (f64, f64), b: (f64, f64), ta: f64, tb: f64| -> (f64, f64) {
        let denom = (tb - ta).max(1e-6);
        let w = (t - ta) / denom;
        (a.0 + (b.0 - a.0) * w, a.1 + (b.1 - a.1) * w)
    };

    let a1 = lerp_pt(p0, p1, t0, t1);
    let a2 = lerp_pt(p1, p2, t1, t2);
    let a3 = lerp_pt(p2, p3, t2, t3);
    let b1 = lerp_pt(a1, a2, t0, t2);
    let b2 = lerp_pt(a2, a3, t1, t3);
    lerp_pt(b1, b2, t1, t2)
}

fn resolve_weight_profile(weight_opt: Option<&str>) -> (&'static str, f64, f64, u64, u64) {
    // Returns (canonical_weight, base_pressure, speed_mult, entry_dwell_ms, exit_dwell_ms)
    match weight_opt.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("light") | Some("soft") | Some("thin") | Some("whisper") => ("light", 0.30, 1.22, 12, 10),
        Some("heavy") | Some("bold") | Some("strong") | Some("thick") => ("heavy", 0.88, 0.76, 42, 30),
        _ => ("medium", 0.60, 1.0, 20, 16),
    }
}

/// Convenience wrapper for 3-tuple `(x, y, pause_ms)` callers (defaults to `"medium"` weight).
pub fn plan_canvas_sketch_strokes(
    raw_strokes: &[Vec<(f64, f64, Option<u64>)>],
    style_opt: Option<&str>,
    pace_opt: Option<&str>,
    mouse_speed_opt: Option<&str>,
) -> Vec<PlannedCanvasStroke> {
    let lifted: Vec<Vec<RawSketchPoint4D>> = raw_strokes
        .iter()
        .map(|st| st.iter().map(|&(x, y, p)| (x, y, p, None)).collect())
        .collect();
    plan_canvas_sketch_strokes_ex(&lifted, style_opt, pace_opt, None, None, mouse_speed_opt)
}

/// Plans human-like 4D curved canvas stroke trajectories with:
/// - Centripetal Catmull-Rom spline interpolation (smooth "绕弯儿" curves through all waypoints),
/// - Gentle normal-axis multi-harmonic wrist breath that tapers to 0 at start & end anchor points,
/// - Two-Thirds Power Law curvature-modulated velocity (naturally slows down around bends),
/// - Continuous light/medium/heavy brush pressure envelope (轻入锋 → 行笔压实 → 过弯顿笔加压 → 轻提收锋),
/// - Brief organic "边画边想" micro-hesitations at sharp bends and between strokes.
pub fn plan_canvas_sketch_strokes_ex(
    raw_strokes: &[Vec<RawSketchPoint4D>],
    style_opt: Option<&str>,
    pace_opt: Option<&str>,
    default_weight_opt: Option<&str>,
    per_stroke_weights: Option<&[Option<String>]>,
    mouse_speed_opt: Option<&str>,
) -> Vec<PlannedCanvasStroke> {
    let style = match style_opt.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("fluid") | Some("oil") | Some("brush") => "fluid",
        Some("precise") | Some("clean") | Some("smooth") => "precise",
        _ => "sketch",
    };
    let pace = match pace_opt.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("delicate") | Some("careful") | Some("slow") => "delicate",
        Some("expressive") | Some("fast") | Some("bold") => "expressive",
        _ => "thoughtful",
    };
    let speed_mult = match mouse_speed_opt.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("fast") => 1.15,
        Some("cinematic") | Some("slow") => 0.78,
        _ => 1.0,
    };
    let pace_px_per_sec = match pace {
        "delicate" => 260.0,
        "expressive" => 640.0,
        _ => 410.0,
    } * speed_mult;

    let mut planned = Vec::with_capacity(raw_strokes.len());

    for (stroke_idx, raw_pts) in raw_strokes.iter().enumerate() {
        if raw_pts.is_empty() {
            continue;
        }
        let stroke_weight_str = per_stroke_weights
            .and_then(|arr| arr.get(stroke_idx))
            .and_then(|o| o.as_deref())
            .or(default_weight_opt);
        let (weight_kind, base_pressure, weight_speed_mult, entry_dwell_ms, exit_dwell_ms) =
            resolve_weight_profile(stroke_weight_str);
        let base_px_per_sec = pace_px_per_sec * weight_speed_mult;

        // Deduplicate near-identical consecutive points while preserving explicit pause_ms & pressure.
        let mut pts: Vec<(f64, f64, u64, Option<f64>)> = Vec::with_capacity(raw_pts.len());
        for &(x, y, pause_opt, press_opt) in raw_pts {
            if !x.is_finite() || !y.is_finite() {
                continue;
            }
            let p_ms = pause_opt.unwrap_or(0).min(600);
            let p_force = press_opt
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.08, 1.0));
            if let Some(last) = pts.last_mut() {
                if (x - last.0).hypot(y - last.1) < 1.0 {
                    last.2 = last.2.max(p_ms);
                    if p_force.is_some() {
                        last.3 = p_force;
                    }
                    continue;
                }
            }
            pts.push((x, y, p_ms, p_force));
        }
        if pts.is_empty() {
            continue;
        }
        // Single-point brush dab fallback (tiny 3px tap stroke so paint apps register a dot)
        if pts.len() == 1 {
            let (x0, y0, _, p_force) = pts[0];
            let p_mid = p_force.unwrap_or(base_pressure);
            planned.push(PlannedCanvasStroke {
                samples: vec![
                    SketchTrajectorySample { t_ms: 0.0, x: x0, y: y0, pressure: (p_mid * 0.65).clamp(0.10, 1.0) },
                    SketchTrajectorySample { t_ms: 60.0, x: x0 + 2.5, y: y0 + 1.2, pressure: p_mid },
                    SketchTrajectorySample { t_ms: 110.0, x: x0 + 1.0, y: y0 + 2.2, pressure: (p_mid * 0.45).clamp(0.10, 1.0) },
                ],
                total_ms: 110,
                pre_aim_ms: if style == "precise" { 40 } else { 85 },
                post_think_ms: if style == "precise" { 50 } else { 150 },
                entry_dwell_ms,
                exit_dwell_ms,
                aim_offset: (3.0, -3.0),
            });
            continue;
        }

        let seed = pts[0].0 * 0.037 + pts[0].1 * 0.053 + (stroke_idx as f64) * 1.91;

        // If caller passed only 2 points in organic sketch/fluid mode, synthesize gentle interior
        // wrist-bow control points so the stroke breathes like a hand-drawn contour rather than a ruler.
        if pts.len() == 2 && style != "precise" {
            let (x0, y0, p0_ms, pr0) = pts[0];
            let (x1, y1, p1_ms, pr1) = pts[1];
            let dx = x1 - x0;
            let dy = y1 - y0;
            let dist = dx.hypot(dy);
            if dist >= 22.0 {
                let nx = -dy / dist;
                let ny = dx / dist;
                let dir_sign = if seed.sin() >= 0.0 { 1.0 } else { -1.0 };
                let bow = (dist * if style == "sketch" { 0.048 } else { 0.056 }).clamp(2.5, 16.0);
                let pr_mid1 = match (pr0, pr1) {
                    (Some(a), Some(b)) => Some(a + (b - a) * 0.34),
                    _ => pr0.or(pr1),
                };
                let pr_mid2 = match (pr0, pr1) {
                    (Some(a), Some(b)) => Some(a + (b - a) * 0.68),
                    _ => pr1.or(pr0),
                };
                let c1 = (
                    x0 + dx * 0.34 + nx * bow * dir_sign,
                    y0 + dy * 0.34 + ny * bow * dir_sign,
                    0,
                    pr_mid1,
                );
                let c2_scale = if style == "sketch" { -0.42 } else { 0.65 };
                let c2 = (
                    x0 + dx * 0.68 + nx * bow * dir_sign * c2_scale,
                    y0 + dy * 0.68 + ny * bow * dir_sign * c2_scale,
                    0,
                    pr_mid2,
                );
                pts = vec![(x0, y0, p0_ms, pr0), c1, c2, (x1, y1, p1_ms, pr1)];
            }
        }

        // 1. Evaluate dense centripetal Catmull-Rom polyline through all control points
        let n = pts.len();
        let phantom_start = (2.0 * pts[0].0 - pts[1].0, 2.0 * pts[0].1 - pts[1].1);
        let phantom_end = (2.0 * pts[n - 1].0 - pts[n - 2].0, 2.0 * pts[n - 1].1 - pts[n - 2].1);

        let mut poly: Vec<(f64, f64)> = Vec::new();
        let mut explicit_pauses: Vec<f64> = Vec::new();
        let mut explicit_pressures: Vec<Option<f64>> = Vec::new();

        for seg in 0..(n - 1) {
            let p0 = if seg == 0 {
                phantom_start
            } else {
                (pts[seg - 1].0, pts[seg - 1].1)
            };
            let p1 = (pts[seg].0, pts[seg].1);
            let p2 = (pts[seg + 1].0, pts[seg + 1].1);
            let p3 = if seg + 2 < n {
                (pts[seg + 2].0, pts[seg + 2].1)
            } else {
                phantom_end
            };
            let pr_start = pts[seg].3;
            let pr_end = pts[seg + 1].3;
            let seg_len = (p2.0 - p1.0).hypot(p2.1 - p1.1);
            let substeps = ((seg_len / 2.8).ceil() as usize).clamp(8, 72);
            let start_k = if seg == 0 { 0 } else { 1 };
            for k in start_k..=substeps {
                let u = (k as f64) / (substeps as f64);
                let pt = if k == 0 {
                    p1
                } else if k == substeps {
                    p2
                } else {
                    eval_centripetal_catmull_rom(p0, p1, p2, p3, u)
                };
                poly.push(pt);
                let pause_here = if k == 0 {
                    pts[seg].2 as f64
                } else if k == substeps {
                    pts[seg + 1].2 as f64
                } else {
                    0.0
                };
                explicit_pauses.push(pause_here);
                let interp_pr = match (pr_start, pr_end) {
                    (Some(a), Some(b)) => Some(a + (b - a) * u),
                    (Some(a), None) => Some(a + (base_pressure - a) * u),
                    (None, Some(b)) => Some(base_pressure + (b - base_pressure) * u),
                    (None, None) => None,
                };
                explicit_pressures.push(interp_pr);
            }
        }

        if poly.len() < 2 {
            continue;
        }

        // 2. Compute cumulative arc length
        let mut cum = Vec::with_capacity(poly.len());
        cum.push(0.0_f64);
        for i in 1..poly.len() {
            let step = (poly[i].0 - poly[i - 1].0).hypot(poly[i].1 - poly[i - 1].1);
            cum.push(cum[i - 1] + step);
        }
        let total_len = *cum.last().unwrap_or(&1.0);
        if total_len < 1.0 {
            continue;
        }

        // 3. Apply smooth normal-axis organic wrist contour (tapers to 0 at endpoints)
        let wobble_amp = match style {
            "sketch" => (total_len * 0.011).clamp(1.0, 2.8),
            "fluid" => (total_len * 0.0045).clamp(0.35, 1.2),
            _ => 0.0,
        };
        if wobble_amp > 0.05 && poly.len() > 4 {
            let orig = poly.clone();
            for i in 1..(poly.len() - 1) {
                let u = (cum[i] / total_len).clamp(0.0, 1.0);
                let env = (std::f64::consts::PI * u).sin();
                let prev = orig[i.saturating_sub(2)];
                let next = orig[(i + 2).min(orig.len() - 1)];
                let tx = next.0 - prev.0;
                let ty = next.1 - prev.1;
                let tlen = tx.hypot(ty).max(1e-4);
                let nx = -ty / tlen;
                let ny = tx / tlen;
                let wave = 0.58 * (2.0 * std::f64::consts::PI * 1.7 * u + seed).sin()
                    + 0.28 * (2.0 * std::f64::consts::PI * 3.2 * u - seed * 0.7).cos()
                    + 0.14 * (2.0 * std::f64::consts::PI * 5.3 * u + seed * 1.3).sin();
                let offset = env * wobble_amp * wave;
                poly[i] = (orig[i].0 + nx * offset, orig[i].1 + ny * offset);
            }
            cum[0] = 0.0;
            for i in 1..poly.len() {
                let step = (poly[i].0 - poly[i - 1].0).hypot(poly[i].1 - poly[i - 1].1);
                cum[i] = cum[i - 1] + step;
            }
        }
        let total_arc = cum.last().copied().unwrap_or(1.0).max(1.0);

        // 4. Two-Thirds Power Law curvature-modulated velocity + bend pauses + 4D pressure envelope
        let bend_gain = match style {
            "sketch" => 82.0,
            "fluid" => 58.0,
            _ => 26.0,
        };
        let mut turning_angles = vec![0.0_f64; poly.len()];
        let mut bend_pauses = explicit_pauses;
        let mut last_bend_arc = -999.0_f64;
        let allow_auto_bend_pause = style != "precise" && pace != "expressive";

        for i in 1..(poly.len() - 1) {
            let mut b = i - 1;
            while b > 0 && (cum[i] - cum[b]) < 12.0 {
                b -= 1;
            }
            let mut f = i + 1;
            while f + 1 < poly.len() && (cum[f] - cum[i]) < 12.0 {
                f += 1;
            }
            let v1x = poly[i].0 - poly[b].0;
            let v1y = poly[i].1 - poly[b].1;
            let v2x = poly[f].0 - poly[i].0;
            let v2y = poly[f].1 - poly[i].1;
            let l1 = v1x.hypot(v1y);
            let l2 = v2x.hypot(v2y);
            if l1 > 1.5 && l2 > 1.5 {
                let cos_a = ((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0);
                let theta = cos_a.acos();
                turning_angles[i] = theta;
                if allow_auto_bend_pause
                    && theta >= 0.62
                    && cum[i] > 18.0
                    && (total_arc - cum[i]) > 18.0
                    && (cum[i] - last_bend_arc) >= 68.0
                {
                    let extra = ((theta - 0.52) * 140.0).clamp(55.0, 145.0)
                        * if weight_kind == "heavy" { 1.18 } else if weight_kind == "light" { 0.72 } else { 1.0 };
                    bend_pauses[i - 1] += extra * 0.22;
                    bend_pauses[i] += extra * 0.56;
                    bend_pauses[i + 1] += extra * 0.22;
                    last_bend_arc = cum[i];
                }
            }
        }

        let eval_pressure = |u: f64, theta: f64, explicit_pr: Option<f64>| -> f64 {
            let target_base = explicit_pr.unwrap_or(base_pressure);
            // Natural brushwork taper: light entry -> grounded mid-stroke -> graceful lift-off tail
            let entry_env = if u < 0.08 {
                let k = u / 0.08;
                let entry_floor = if weight_kind == "heavy" { 0.58 } else { 0.42 };
                entry_floor + (1.0 - entry_floor) * ease_in_out_natural(k)
            } else {
                1.0
            };
            let exit_env = if u > 0.87 {
                let k = ((1.0 - u) / 0.13).clamp(0.0, 1.0);
                let exit_floor = if weight_kind == "heavy" { 0.50 } else { 0.24 };
                exit_floor + (1.0 - exit_floor) * ease_in_out_natural(k)
            } else {
                1.0
            };
            // Subtle natural wrist breathing (±5%) + bend anchor accent ("过弯顿笔加压")
            let breath = if style == "precise" {
                0.0
            } else {
                0.045 * (std::f64::consts::PI * 2.4 * u + seed * 0.9).sin()
            };
            let bend_accent = if style == "precise" || theta < 0.42 {
                0.0
            } else {
                ((theta - 0.42) * 0.14).clamp(0.0, 0.13)
            };
            let raw_p = target_base * entry_env * exit_env * (1.0 + breath) + bend_accent;
            raw_p.clamp(0.08, 1.0)
        };

        let mut samples = Vec::with_capacity(poly.len());
        let mut t_acc_ms = 0.0_f64;
        samples.push(SketchTrajectorySample {
            t_ms: 0.0,
            x: poly[0].0,
            y: poly[0].1,
            pressure: eval_pressure(0.0, turning_angles[0], explicit_pressures[0]),
        });

        for i in 1..poly.len() {
            let ds = (cum[i] - cum[i - 1]).max(0.0);
            let u = (cum[i] / total_arc).clamp(0.0, 1.0);
            let theta = turning_angles[i].max(turning_angles[i - 1] * 0.7);
            let kappa = theta / 20.0;
            let curve_speed_factor = (1.0 + bend_gain * kappa).powf(-0.46).clamp(0.28, 1.0);
            let start_ease = if u < 0.09 {
                0.34 + 0.66 * (u / 0.09)
            } else {
                1.0
            };
            let end_ease = if u > 0.89 {
                0.30 + 0.70 * ((1.0 - u) / 0.11)
            } else {
                1.0
            };
            let local_v = (base_px_per_sec * curve_speed_factor * start_ease * end_ease).max(60.0);
            let dt_ms = (ds / local_v) * 1000.0 + bend_pauses[i];
            t_acc_ms += dt_ms;
            samples.push(SketchTrajectorySample {
                t_ms: t_acc_ms,
                x: poly[i].0,
                y: poly[i].1,
                pressure: eval_pressure(u, theta, explicit_pressures[i]),
            });
        }

        let min_ms: f64 = if pace == "expressive" { 150.0 } else { 210.0 };
        let max_ms: f64 = match pace {
            "delicate" => 4800.0,
            "expressive" => 2600.0,
            _ => 3800.0,
        };
        if t_acc_ms > 0.0 && (t_acc_ms < min_ms || t_acc_ms > max_ms) {
            let scale = t_acc_ms.clamp(min_ms, max_ms) / t_acc_ms;
            for s in &mut samples {
                s.t_ms *= scale;
            }
            t_acc_ms *= scale;
        }

        let pre_aim_ms = if style == "precise" {
            45
        } else {
            match pace {
                "delicate" => 140,
                "expressive" => 65,
                _ => 110,
            }
        };
        let post_think_ms = if style == "precise" {
            60
        } else {
            let jitter = (((seed * 7.3).sin() * 0.5 + 0.5) * 65.0).round() as u64;
            match pace {
                "delicate" => 210 + jitter,
                "expressive" => 90 + jitter / 2,
                _ => 170 + jitter,
            }
        };
        let aim_mag = if style == "precise" { 0.0 } else { 6.5 };
        let aim_angle = seed * 1.7;
        let aim_offset = (aim_angle.cos() * aim_mag, aim_angle.sin() * aim_mag);

        planned.push(PlannedCanvasStroke {
            samples,
            total_ms: t_acc_ms.round().max(110.0) as u64,
            pre_aim_ms,
            post_think_ms,
            entry_dwell_ms,
            exit_dwell_ms,
            aim_offset,
        });
    }

    planned
}

/// Evaluates a planned 4D canvas stroke at elapsed timestamp `elapsed_ms` returning `(x, y, pressure)`.
pub fn sample_planned_canvas_stroke_4d(
    stroke: &PlannedCanvasStroke,
    elapsed_ms: f64,
) -> (f64, f64, f64) {
    let samples = &stroke.samples;
    if samples.is_empty() {
        return (0.0, 0.0, 0.5);
    }
    if elapsed_ms <= samples[0].t_ms || samples.len() == 1 {
        return (samples[0].x, samples[0].y, samples[0].pressure);
    }
    let last = samples[samples.len() - 1];
    if elapsed_ms >= last.t_ms {
        return (last.x, last.y, last.pressure);
    }
    let idx = samples.partition_point(|s| s.t_ms < elapsed_ms);
    if idx == 0 {
        return (samples[0].x, samples[0].y, samples[0].pressure);
    }
    let a = samples[idx - 1];
    let b = samples[idx];
    let span = (b.t_ms - a.t_ms).max(1e-6);
    let frac = ((elapsed_ms - a.t_ms) / span).clamp(0.0, 1.0);
    (
        a.x + (b.x - a.x) * frac,
        a.y + (b.y - a.y) * frac,
        a.pressure + (b.pressure - a.pressure) * frac,
    )
}

/// Evaluates `(x, y)` of a planned canvas stroke at elapsed timestamp `elapsed_ms`.
pub fn sample_planned_canvas_stroke(stroke: &PlannedCanvasStroke, elapsed_ms: f64) -> (f64, f64) {
    let (x, y, _) = sample_planned_canvas_stroke_4d(stroke, elapsed_ms);
    (x, y)
}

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

pub fn mouse_action(p: MouseActionPayload) -> Result<MouseActionResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = p;
        return Err("mouse_action is only supported on macOS".into());
    }

    #[cfg(target_os = "macos")]
    {
        if !ffi::is_accessibility_trusted() {
            return Err("Accessibility permission is not granted".into());
        }
        let use_logical_direct = p
            .coordinate_space
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case("logical"))
            || (p.image_width.is_none() && p.logical_width.is_none());

        let (lx, ly, lx2_opt, ly2_opt) = if use_logical_direct {
            // Direct macOS global logical coordinates (supports secondary monitors with negative or >main bounds)
            (p.x, p.y, p.x2, p.y2)
        } else {
            let (main_lw, main_lh) = ffi::main_display_bounds();
            let origin_x = p.logical_origin_x.unwrap_or(0.0);
            let origin_y = p.logical_origin_y.unwrap_or(0.0);
            let lw = p.logical_width.unwrap_or(main_lw);
            let lh = p.logical_height.unwrap_or(main_lh);
            let iw = p.image_width.unwrap_or(lw);
            let ih = p.image_height.unwrap_or(lh);
            let (local_x, local_y) = scale_point(p.x, p.y, iw, ih, lw, lh);
            let (local_x2, local_y2) =
                scale_point(p.x2.unwrap_or(p.x), p.y2.unwrap_or(p.y), iw, ih, lw, lh);
            (
                origin_x + local_x,
                origin_y + local_y,
                Some(origin_x + local_x2),
                Some(origin_y + local_y2),
            )
        };

        let action_t0 = Instant::now();
        let my_gen = INPUT_CANCEL_GEN.load(Ordering::SeqCst);
        let mod_flags = parse_modifier_flags(p.modifiers.as_deref());
        let speed_opt = p.speed.as_deref();
        let (anchor_x, anchor_y) = cursor_daemon::current_anchor_position();
        let glide_ms = compute_glide_duration_ms_with_speed(anchor_x, anchor_y, lx, ly, speed_opt);

        // Pure-vision direct CGEvent dispatch: zero AX element probing, zero window-occlusion
        // interception, zero forced activation loops — trust the vision model's coordinates directly.
        let (target_pid, target_window): (i32, i64) = (0, 0);
        let shape = "arrow";
        let _action_epoch = GuiActionEpochGuard::begin_at(false, lx, ly);
        let _mouse_op_guard = AgentMouseOpGuard::enter();

        let cancelled_result = |cx: f64, cy: f64| -> MouseActionResult {
            MouseActionResult {
                ok: false,
                logical_x: cx,
                logical_y: cy,
                window_app: None,
                window_was_inactive: None,
                activated_before_click: None,
                halo_occluded: None,
                hit_role: None,
                hit_title: None,
                hit_value: None,
                hit_enabled: None,
                hit_selected: None,
                action_ms: Some(action_t0.elapsed().as_millis() as u64),
            }
        };

        // Isolated virtual 120Hz glide rendered in Halo's minimalist white vector aesthetic without
        // disturbing the user's real physical mouse; hover & scroll target the window directly via
        // `CGEventPostToPid` (with window-ID stamping), while click/drag isolate only the atomic press.
        match p.action.as_str() {
            "move" => {
                let lbl = p.label.as_deref().unwrap_or("移动中…");
                let completed = ffi::mouse_move_continuous(
                    anchor_x,
                    anchor_y,
                    lx,
                    ly,
                    glide_ms,
                    target_pid,
                    target_window,
                    |px, py| {
                        let _ = cursor_daemon::send_glide_step(px, py, Some(lbl), Some(shape), false);
                    },
                    |ax, ay| {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "glide_step",
                            Some(ax),
                            Some(ay),
                            Some(lbl),
                            Some(shape),
                            Some(false),
                        );
                    },
                    || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                );
                if !completed {
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        "status",
                        None,
                        None,
                        None,
                        None,
                        Some(false),
                    );
                    return Ok(cancelled_result(lx, ly));
                }
                // Keep macOS/Chromium video player hover controls & tooltips stably awake across thinking gaps
                ffi::start_hover_keep_alive(lx, ly, 12_000);
            }
            "click" | "double_click" | "triple_click" | "right_click" | "middle_click" => {
                let button = match p.action.as_str() {
                    "right_click" => ffi::MouseButton::Right,
                    "middle_click" => ffi::MouseButton::Middle,
                    _ => ffi::MouseButton::Left,
                };
                let clicks: u32 = match p.action.as_str() {
                    "double_click" => 2,
                    "triple_click" => 3,
                    _ => 1,
                };
                let default_lbl = match p.action.as_str() {
                    "right_click" => "右键",
                    "middle_click" => "中键",
                    "double_click" => "双击",
                    "triple_click" => "三击",
                    _ => "点击",
                };
                let lbl = p.label.as_deref().unwrap_or(default_lbl);
                let click_cmd = if button == ffi::MouseButton::Right {
                    "right_click"
                } else {
                    "click"
                };
                let completed = ffi::mouse_click_with_cb(
                    anchor_x,
                    anchor_y,
                    lx,
                    ly,
                    glide_ms,
                    button,
                    clicks,
                    mod_flags,
                    |px, py| {
                        let _ = cursor_daemon::send_glide_step(px, py, Some(lbl), Some(shape), false);
                    },
                    |_| {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            click_cmd,
                            Some(lx),
                            Some(ly),
                            Some(lbl),
                            Some(shape),
                            Some(false),
                        );
                        let _ = crate::sfx_daemon::play("click");
                    },
                    || {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "glide_step",
                            Some(lx),
                            Some(ly),
                            Some(lbl),
                            Some(shape),
                            Some(false),
                        );
                    },
                    || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                );
                if !completed {
                    return Ok(cancelled_result(lx, ly));
                }
            }
            "drag" | "right_drag" | "sketch" => {
                let right_button = p.action == "right_drag";
                let is_sketch_action = p.action == "sketch";
                let my_soft_gen = INPUT_SOFT_FINISH_GEN.load(Ordering::SeqCst);
                let raw_strokes_logical: Option<Vec<Vec<RawSketchPoint4D>>> =
                    p.strokes.as_ref().map(|strokes| {
                        let (main_lw, main_lh) = ffi::main_display_bounds();
                        let origin_x = p.logical_origin_x.unwrap_or(0.0);
                        let origin_y = p.logical_origin_y.unwrap_or(0.0);
                        let lw = p.logical_width.unwrap_or(main_lw);
                        let lh = p.logical_height.unwrap_or(main_lh);
                        let iw = p.image_width.unwrap_or(lw);
                        let ih = p.image_height.unwrap_or(lh);
                        strokes
                            .iter()
                            .map(|st| {
                                st.iter()
                                    .map(|wp| {
                                        if use_logical_direct {
                                            (wp.x, wp.y, wp.pause_ms, wp.pressure)
                                        } else {
                                            let (sx, sy) = scale_point(wp.x, wp.y, iw, ih, lw, lh);
                                            (origin_x + sx, origin_y + sy, wp.pause_ms, wp.pressure)
                                        }
                                    })
                                    .collect()
                            })
                            .collect()
                    });

                let has_multi_point_strokes = raw_strokes_logical
                    .as_ref()
                    .is_some_and(|st| st.iter().any(|s| !s.is_empty()));

                if is_sketch_action || has_multi_point_strokes {
                    let lbl = p.label.as_deref().unwrap_or("勾勒");
                    let input_strokes = raw_strokes_logical.unwrap_or_else(|| {
                        let lx2 = lx2_opt.unwrap_or(lx);
                        let ly2 = ly2_opt.unwrap_or(ly);
                        vec![vec![(lx, ly, None, None), (lx2, ly2, None, None)]]
                    });
                    let planned = plan_canvas_sketch_strokes_ex(
                        &input_strokes,
                        p.sketch_style.as_deref(),
                        p.sketch_pace.as_deref(),
                        p.sketch_weight.as_deref(),
                        p.stroke_weights.as_deref(),
                        speed_opt,
                    );
                    if planned.is_empty() {
                        return Err("sketch requires at least one non-empty stroke".into());
                    }
                    let final_pt = planned
                        .last()
                        .and_then(|s| s.samples.last())
                        .map(|s| (s.x, s.y))
                        .unwrap_or((lx, ly));
                    let completed = ffi::mouse_sketch_strokes(
                        anchor_x,
                        anchor_y,
                        &planned,
                        speed_opt,
                        right_button,
                        mod_flags,
                        |px, py| {
                            let _ = cursor_daemon::send_glide_step(
                                px,
                                py,
                                Some(lbl),
                                Some("crosshair"),
                                false,
                            );
                        },
                        |sx, sy| {
                            let _ = cursor_daemon::send_with_shape_and_mirror(
                                "drag_start",
                                Some(sx),
                                Some(sy),
                                Some(lbl),
                                Some("crosshair"),
                                Some(false),
                            );
                        },
                        |sx, sy| {
                            let _ = cursor_daemon::send_with_shape_and_mirror(
                                "drag_move",
                                Some(sx),
                                Some(sy),
                                Some(lbl),
                                Some("crosshair"),
                                Some(false),
                            );
                        },
                        |ex, ey| {
                            let _ = cursor_daemon::send_with_shape_and_mirror(
                                "drag_end",
                                Some(ex),
                                Some(ey),
                                Some(lbl),
                                Some("arrow"),
                                Some(false),
                            );
                        },
                        || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                        || INPUT_SOFT_FINISH_GEN.load(Ordering::SeqCst) != my_soft_gen,
                    );
                    if !completed || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                        return Ok(cancelled_result(final_pt.0, final_pt.1));
                    }
                    ffi::start_hover_keep_alive(final_pt.0, final_pt.1, 12_000);
                    return Ok(MouseActionResult {
                        ok: true,
                        logical_x: final_pt.0,
                        logical_y: final_pt.1,
                        window_app: None,
                        window_was_inactive: None,
                        activated_before_click: None,
                        halo_occluded: None,
                        hit_role: None,
                        hit_title: None,
                        hit_value: None,
                        hit_enabled: None,
                        hit_selected: None,
                        action_ms: Some(action_t0.elapsed().as_millis() as u64),
                    });
                }

                let lx2 = lx2_opt.unwrap_or(lx);
                let ly2 = ly2_opt.unwrap_or(ly);
                let lbl = p.label.as_deref().unwrap_or(if right_button { "右键拖拽" } else { "拖拽" });
                let drag_ms = compute_drag_duration_ms(lx, ly, lx2, ly2, speed_opt);
                let preserve_specialized_shape = matches!(
                    shape,
                    "resize_ew" | "resize_ns" | "resize_nwse" | "resize_nesw" | "ibeam" | "crosshair"
                );
                let approach_shape = if preserve_specialized_shape { shape } else { "open_hand" };
                let dragging_shape = if preserve_specialized_shape { shape } else { "closed_hand" };
                let end_shape = if preserve_specialized_shape { shape } else { "open_hand" };

                let completed = ffi::mouse_drag(
                    anchor_x,
                    anchor_y,
                    lx,
                    ly,
                    lx2,
                    ly2,
                    glide_ms,
                    drag_ms,
                    right_button,
                    mod_flags,
                    |px, py| {
                        let _ = cursor_daemon::send_glide_step(
                            px,
                            py,
                            Some(lbl),
                            Some(approach_shape),
                            false,
                        );
                    },
                    |sx, sy| {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "drag_start",
                            Some(sx),
                            Some(sy),
                            Some(lbl),
                            Some(dragging_shape),
                            Some(false),
                        );
                        let _ = crate::sfx_daemon::play("click");
                    },
                    |sx, sy| {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "drag_move",
                            Some(sx),
                            Some(sy),
                            Some(lbl),
                            Some(dragging_shape),
                            Some(false),
                        );
                    },
                    |ex, ey| {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "drag_end",
                            Some(ex),
                            Some(ey),
                            Some(lbl),
                            Some(end_shape),
                            Some(false),
                        );
                    },
                    || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                );
                if !completed || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                    return Ok(cancelled_result(lx2, ly2));
                }
                ffi::start_hover_keep_alive(lx2, ly2, 12_000);
            }
            "scroll" => {
                let dx = p.dx.unwrap_or(0);
                let dy = p.dy.unwrap_or(-240);
                let default_lbl = if dy.abs() >= dx.abs() {
                    if dy <= 0 { "向下滚动" } else { "向上滚动" }
                } else if dx >= 0 {
                    "向左滚动"
                } else {
                    "向右滚动"
                };
                let lbl = p
                    .label
                    .as_deref()
                    .filter(|s| {
                        let t = s.trim();
                        !t.is_empty() && t != "滚动"
                    })
                    .unwrap_or(default_lbl);
                let completed = ffi::mouse_scroll(
                    anchor_x,
                    anchor_y,
                    lx,
                    ly,
                    glide_ms,
                    dx,
                    dy,
                    |px, py| {
                        let _ = cursor_daemon::send_glide_step(px, py, Some(lbl), Some("arrow"), false);
                    },
                    || {
                        let _ = cursor_daemon::send_glide_step(lx, ly, Some(lbl), Some("arrow"), false);
                    },
                    || {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "glide_step",
                            Some(lx),
                            Some(ly),
                            Some(lbl),
                            Some("arrow"),
                            Some(false),
                        );
                    },
                    || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                );
                if !completed || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                    return Ok(cancelled_result(lx, ly));
                }
            }
            other => return Err(format!("Unknown mouse action: {other}")),
        }

        // Track user's physical cursor (restored untouched) for takeover guard accuracy
        let (rx, ry) = ffi::cursor_location();
        record_agent_cursor(rx, ry);

        Ok(MouseActionResult {
            ok: true,
            logical_x: lx,
            logical_y: ly,
            window_app: None,
            window_was_inactive: None,
            activated_before_click: None,
            halo_occluded: None,
            hit_role: None,
            hit_title: None,
            hit_value: None,
            hit_enabled: None,
            hit_selected: None,
            action_ms: Some(action_t0.elapsed().as_millis() as u64),
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotateScreenPayload {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    pub to_x: Option<f64>,
    pub to_y: Option<f64>,
    pub points: Option<Vec<(f64, f64)>>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub style: Option<String>, // "auto" | "circle" | "underline" | "box" | "arrow" | "bracket" | "line" | "highlight" | "check" | "cross" | "star" | "freehand" | "text" | "clear"
    pub text: Option<String>,
    pub label: Option<String>,
    pub color: Option<String>, // "coral" | "amber" | "emerald" | "sky" | "rose" | "violet" | "ink"
    pub keep_existing: Option<bool>,
    pub font_size: Option<f64>,
    pub hold_seconds: Option<f64>,
    pub speed: Option<String>, // "fast" | "balanced" | "cinematic"
    pub logical_origin_x: Option<f64>,
    pub logical_origin_y: Option<f64>,
    pub logical_width: Option<f64>,
    pub logical_height: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotateScreenResult {
    pub ok: bool,
    pub logical_x: f64,
    pub logical_y: f64,
    pub end_x: f64,
    pub end_y: f64,
    pub style: String,
    pub drawn_ms: u64,
    pub cancelled: bool,
}

fn hand_drawn_circle_pt(cx: f64, cy: f64, rx: f64, ry: f64, t: f64, seed: f64) -> (f64, f64) {
    let start_angle = -0.72 + 0.35 * seed.sin();
    let theta = start_angle + t * (std::f64::consts::PI * 2.0 * 1.07);
    let wobble = 1.0
        + 0.034 * (2.0 * theta + 0.65 + seed * 0.7).sin()
        + 0.022 * (3.0 * theta - 0.45 - seed * 0.5).cos()
        + 0.012 * (5.0 * theta + 1.10 + seed).sin();
    let tail_tuck = if t > 0.90 {
        1.0 - 0.045 * ((t - 0.90) / 0.10)
    } else {
        1.0
    };
    let r_scale = wobble * tail_tuck;
    (cx + theta.cos() * rx * r_scale, cy + theta.sin() * ry * r_scale)
}

fn hand_drawn_box_pt(cx: f64, cy: f64, rx: f64, ry: f64, u: f64, seed: f64) -> (f64, f64) {
    let x0 = cx - rx;
    let x1 = cx + rx;
    let y0 = cy - ry;
    let y1 = cy + ry;
    let cr = (rx.min(ry) * 0.34).min(14.0);
    let w = ((x1 - x0) - 2.0 * cr).max(4.0);
    let h = ((y1 - y0) - 2.0 * cr).max(4.0);
    let arc = std::f64::consts::FRAC_PI_2 * cr;
    let perim = 2.0 * (w + h) + 4.0 * arc;
    let mut s = (u * perim * 1.03) % perim;

    let (px, py) = if s < w {
        (x0 + cr + s, y0)
    } else if {
        s -= w;
        s < arc
    } {
        let a = -std::f64::consts::FRAC_PI_2 + (s / arc.max(0.01)) * std::f64::consts::FRAC_PI_2;
        (x1 - cr + a.cos() * cr, y0 + cr + a.sin() * cr)
    } else if {
        s -= arc;
        s < h
    } {
        (x1, y0 + cr + s)
    } else if {
        s -= h;
        s < arc
    } {
        let a = (s / arc.max(0.01)) * std::f64::consts::FRAC_PI_2;
        (x1 - cr + a.cos() * cr, y1 - cr + a.sin() * cr)
    } else if {
        s -= arc;
        s < w
    } {
        (x1 - cr - s, y1)
    } else if {
        s -= w;
        s < arc
    } {
        let a = std::f64::consts::FRAC_PI_2 + (s / arc.max(0.01)) * std::f64::consts::FRAC_PI_2;
        (x0 + cr + a.cos() * cr, y1 - cr + a.sin() * cr)
    } else if {
        s -= arc;
        s < h
    } {
        (x0, y1 - cr - s)
    } else {
        s -= h;
        let a = std::f64::consts::PI + (s / arc.max(0.01)) * std::f64::consts::FRAC_PI_2;
        (x0 + cr + a.cos() * cr, y0 + cr + a.sin() * cr)
    };
    let wob_x = 1.6 * (u * std::f64::consts::PI * 6.0 + seed).sin();
    let wob_y = 1.6 * (u * std::f64::consts::PI * 5.0 - seed * 0.8).cos();
    (px + wob_x, py + wob_y)
}

fn quad_bezier_pt(p0: (f64, f64), p1: (f64, f64), p2: (f64, f64), t: f64) -> (f64, f64) {
    let u = 1.0 - t;
    (
        u * u * p0.0 + 2.0 * u * t * p1.0 + t * t * p2.0,
        u * u * p0.1 + 2.0 * u * t * p1.1 + t * t * p2.1,
    )
}

/// Resolves an organic hand-drawn annotation style when caller passed `"auto"` or omitted it.
pub fn resolve_annotation_style_native(
    style_opt: Option<&str>,
    local_cx: f64,
    local_cy: f64,
    rx: f64,
    ry: f64,
    screen_w: f64,
    screen_h: f64,
) -> &'static str {
    if let Some(raw) = style_opt {
        match raw.trim().to_ascii_lowercase().as_str() {
            "circle" | "ellipse" | "oval" => return "circle",
            "underline" => return "underline",
            "line" | "segment" => return "line",
            "highlight" | "marker" => return "highlight",
            "box" | "rect" | "rectangle" | "frame" => return "box",
            "arrow" | "pointer" => return "arrow",
            "bracket" | "brace" => return "bracket",
            "check" | "checkmark" | "tick" => return "check",
            "cross" | "x" | "xmark" => return "cross",
            "star" => return "star",
            "freehand" | "path" | "polyline" | "sketch" => return "freehand",
            "text" | "write" | "note" => return "text",
            "clear" | "erase" => return "clear",
            _ => {}
        }
    }
    let safe_rx = rx.max(1.0);
    let safe_ry = ry.max(1.0);
    let aspect = safe_rx / safe_ry;
    let inv_aspect = safe_ry / safe_rx;
    if aspect >= 2.65 && rx >= 90.0 && ry <= 52.0 {
        return "underline";
    }
    if inv_aspect >= 2.05 && ry >= 72.0 {
        return "bracket";
    }
    if rx >= 104.0 && ry >= 66.0 {
        return "box";
    }
    let near_edge = local_cx < rx + 18.0
        || local_cx > screen_w - rx - 18.0
        || local_cy < ry + 18.0
        || local_cy > screen_h - ry - 18.0;
    if (rx <= 34.0 && ry <= 30.0) || near_edge {
        return "arrow";
    }
    "circle"
}

/// Generates one or more smooth hand-drawn pen strokes in macOS global logical coordinates
/// clamped cleanly inside the target display bounds so the real system mouse traces the exact
/// ink path frame-by-frame.
#[allow(clippy::too_many_arguments)]
pub fn plan_annotation_strokes(
    style: &str,
    cx: f64,
    cy: f64,
    box_w: f64,
    box_h: f64,
    origin_x: f64,
    origin_y: f64,
    screen_w: f64,
    screen_h: f64,
    seed: f64,
) -> Vec<Vec<(f64, f64)>> {
    plan_annotation_strokes_ex(
        style,
        cx,
        cy,
        None,
        None,
        None,
        box_w,
        box_h,
        origin_x,
        origin_y,
        screen_w,
        screen_h,
        seed,
    )
}

/// Extended stroke planner supporting explicit endpoints (`to_x`/`to_y`), arbitrary `freehand`
/// polylines, and expressive hand-drawn shapes (`line`, `highlight`, `check`, `cross`, `star`).
#[allow(clippy::too_many_arguments)]
pub fn plan_annotation_strokes_ex(
    style: &str,
    cx: f64,
    cy: f64,
    to_x: Option<f64>,
    to_y: Option<f64>,
    points: Option<&[(f64, f64)]>,
    box_w: f64,
    box_h: f64,
    origin_x: f64,
    origin_y: f64,
    screen_w: f64,
    screen_h: f64,
    seed: f64,
) -> Vec<Vec<(f64, f64)>> {
    let rx = (box_w * 0.5 + 14.0).clamp(24.0, 440.0);
    let ry = (box_h * 0.5 + 12.0).clamp(20.0, 300.0);
    let min_x = origin_x + 12.0;
    let max_x = (origin_x + screen_w - 12.0).max(min_x + 4.0);
    let min_y = origin_y + 12.0;
    let max_y = (origin_y + screen_h - 12.0).max(min_y + 4.0);
    let clamp_pt = |(px, py): (f64, f64)| -> (f64, f64) {
        (px.clamp(min_x, max_x), py.clamp(min_y, max_y))
    };

    match style {
        "underline" => {
            let base_y = (cy + ry.min(34.0) + 5.0).min(origin_y + screen_h - 18.0);
            let x0 = cx - rx;
            let x1 = cx + rx;
            let mut main = Vec::with_capacity(49);
            for i in 0..=48 {
                let t = (i as f64) / 48.0;
                let px = x0 + (x1 - x0) * t;
                let arch = -2.4 * (t * std::f64::consts::PI).sin()
                    + 1.5 * (t * std::f64::consts::PI * 2.8 + seed).sin();
                main.push(clamp_pt((px, base_y + arch)));
            }
            let ax0 = x0 + (x1 - x0) * 0.22;
            let ax1 = x0 + (x1 - x0) * 0.84;
            let mut accent = Vec::with_capacity(21);
            for i in 0..=20 {
                let t = (i as f64) / 20.0;
                let px = ax0 + (ax1 - ax0) * t;
                let py = base_y + 6.5
                    - 1.4 * (t * std::f64::consts::PI).sin()
                    + 0.8 * (t * std::f64::consts::PI * 2.0 + seed).cos();
                accent.push(clamp_pt((px, py)));
            }
            vec![main, accent]
        }
        "line" | "highlight" => {
            let (p0, p1) = match (to_x, to_y) {
                (Some(ex), Some(ey)) => (clamp_pt((cx, cy)), clamp_pt((ex, ey))),
                _ => (clamp_pt((cx - rx, cy)), clamp_pt((cx + rx, cy))),
            };
            let dx = p1.0 - p0.0;
            let dy = p1.1 - p0.1;
            let len = dx.hypot(dy).max(1.0);
            let perp_x = -dy / len;
            let perp_y = dx / len;
            let wobble_amp = if style == "highlight" { 1.1 } else { 1.8 };
            let steps = ((len / 8.0).round() as usize).clamp(24, 96);
            let mut stroke = Vec::with_capacity(steps + 1);
            for i in 0..=steps {
                let t = (i as f64) / (steps as f64);
                let wob = wobble_amp * (t * std::f64::consts::PI * 2.0 + seed).sin()
                    * (t * std::f64::consts::PI).sin();
                stroke.push(clamp_pt((
                    p0.0 + dx * t + perp_x * wob,
                    p0.1 + dy * t + perp_y * wob,
                )));
            }
            vec![stroke]
        }
        "box" => {
            let mut stroke = Vec::with_capacity(97);
            for i in 0..=96 {
                let u = (i as f64) / 96.0;
                stroke.push(clamp_pt(hand_drawn_box_pt(cx, cy, rx, ry, u, seed)));
            }
            vec![stroke]
        }
        "arrow" => {
            let (tail, tip) = if let (Some(ex), Some(ey)) = (to_x, to_y) {
                (clamp_pt((cx, cy)), clamp_pt((ex, ey)))
            } else {
                let local_cx = cx - origin_x;
                let local_cy = cy - origin_y;
                let mut dir_x: f64 = if local_cx > screen_w * 0.62 {
                    -1.0
                } else if local_cx < screen_w * 0.30 {
                    1.0
                } else {
                    -0.82
                };
                let mut dir_y: f64 = if local_cy < screen_h * 0.28 {
                    0.85
                } else if local_cy > screen_h * 0.78 {
                    -0.85
                } else {
                    0.62
                };
                let len = dir_x.hypot(dir_y).max(0.001);
                dir_x /= len;
                dir_y /= len;
                let gap = (rx.min(ry) * 0.52).clamp(14.0, 34.0);
                let shaft_len = 86.0 + 12.0 * seed.sin();
                let tip = clamp_pt((cx + dir_x * gap, cy + dir_y * gap));
                let tail = clamp_pt((tip.0 + dir_x * shaft_len, tip.1 + dir_y * shaft_len));
                (tail, tip)
            };
            let vx = tip.0 - tail.0;
            let vy = tip.1 - tail.1;
            let seg_len = vx.hypot(vy).max(1.0);
            let perp_x = -vy / seg_len;
            let perp_y = vx / seg_len;
            let bend_sign = if vx < 0.0 { 1.0 } else { -1.0 };
            let bend = (seg_len * 0.16).min(28.0) * bend_sign;
            let ctrl = clamp_pt((
                (tail.0 + tip.0) * 0.5 + perp_x * bend,
                (tail.1 + tip.1) * 0.5 + perp_y * bend,
            ));

            let steps = ((seg_len / 7.0).round() as usize).clamp(32, 72);
            let mut shaft = Vec::with_capacity(steps + 1);
            for i in 0..=steps {
                let t = (i as f64) / (steps as f64);
                shaft.push(clamp_pt(quad_bezier_pt(tail, ctrl, tip, t)));
            }

            let angle = (tip.1 - ctrl.1).atan2(tip.0 - ctrl.0);
            let head_len = (seg_len * 0.16).clamp(13.5, 22.0);
            let w1 = angle + std::f64::consts::PI - 0.48;
            let w2 = angle + std::f64::consts::PI + 0.48;
            let mut wing1 = Vec::with_capacity(11);
            let mut wing2 = Vec::with_capacity(11);
            for i in 0..=10 {
                let t = (i as f64) / 10.0;
                wing1.push(clamp_pt((
                    tip.0 + w1.cos() * head_len * t,
                    tip.1 + w1.sin() * head_len * t,
                )));
                wing2.push(clamp_pt((
                    tip.0 + w2.cos() * head_len * t,
                    tip.1 + w2.sin() * head_len * t,
                )));
            }
            vec![shaft, wing1, wing2]
        }
        "check" => {
            let r = rx.min(ry).clamp(22.0, 90.0);
            let p0 = (cx - r * 0.72, cy + r * 0.04);
            let p1 = (cx - r * 0.18, cy + r * 0.62);
            let p2 = (cx + r * 0.88, cy - r * 0.64);
            let mut stroke = Vec::with_capacity(45);
            for i in 0..=14 {
                let t = (i as f64) / 14.0;
                stroke.push(clamp_pt((
                    p0.0 + (p1.0 - p0.0) * t,
                    p0.1 + (p1.1 - p0.1) * t + 1.4 * (t * std::f64::consts::PI).sin(),
                )));
            }
            for i in 1..=28 {
                let t = (i as f64) / 28.0;
                stroke.push(clamp_pt((
                    p1.0 + (p2.0 - p1.0) * t,
                    p1.1 + (p2.1 - p1.1) * t - 2.0 * (t * std::f64::consts::PI).sin(),
                )));
            }
            vec![stroke]
        }
        "cross" => {
            let r = rx.min(ry).clamp(20.0, 86.0) * 0.72;
            let mut s1 = Vec::with_capacity(25);
            let mut s2 = Vec::with_capacity(25);
            for i in 0..=24 {
                let t = (i as f64) / 24.0;
                let wob = 1.6 * (t * std::f64::consts::PI * 2.0 + seed).sin();
                s1.push(clamp_pt((
                    (cx - r) + (2.0 * r) * t + wob,
                    (cy - r) + (2.0 * r) * t - wob,
                )));
                s2.push(clamp_pt((
                    (cx + r) - (2.0 * r) * t + wob,
                    (cy - r) + (2.0 * r) * t + wob,
                )));
            }
            vec![s1, s2]
        }
        "star" => {
            let outer = rx.min(ry).clamp(24.0, 110.0);
            let mut verts = Vec::with_capacity(6);
            // Continuous 5-pointed hand-drawn star order: 0 -> 2 -> 4 -> 1 -> 3 -> 0
            let order = [0usize, 2, 4, 1, 3, 0];
            for idx in order {
                let ang = -std::f64::consts::FRAC_PI_2
                    + (idx as f64) * (std::f64::consts::TAU / 5.0);
                verts.push((cx + ang.cos() * outer, cy + ang.sin() * outer));
            }
            let mut stroke = Vec::with_capacity(81);
            for seg in verts.windows(2) {
                for i in 0..=15 {
                    if !stroke.is_empty() && i == 0 {
                        continue;
                    }
                    let t = (i as f64) / 15.0;
                    let wob = 1.1 * (t * std::f64::consts::PI + seed).sin();
                    stroke.push(clamp_pt((
                        seg[0].0 + (seg[1].0 - seg[0].0) * t + wob,
                        seg[0].1 + (seg[1].1 - seg[0].1) * t - wob,
                    )));
                }
            }
            vec![stroke]
        }
        "freehand" => {
            if let Some(raw_pts) = points
                && raw_pts.len() >= 2
            {
                let mut stroke = Vec::new();
                for seg in raw_pts.windows(2) {
                    let p0 = clamp_pt(seg[0]);
                    let p1 = clamp_pt(seg[1]);
                    let dist = (p1.0 - p0.0).hypot(p1.1 - p0.1);
                    let steps = ((dist / 7.0).ceil() as usize).clamp(4, 36);
                    for i in 0..=steps {
                        if !stroke.is_empty() && i == 0 {
                            continue;
                        }
                        let t = (i as f64) / (steps as f64);
                        stroke.push(clamp_pt((
                            p0.0 + (p1.0 - p0.0) * t,
                            p0.1 + (p1.1 - p0.1) * t,
                        )));
                    }
                }
                if stroke.len() >= 2 {
                    return vec![stroke];
                }
            }
            // Fallback to a small organic circle if points were omitted
            let mut stroke = Vec::with_capacity(65);
            for i in 0..=64 {
                let t = (i as f64) / 64.0;
                stroke.push(clamp_pt(hand_drawn_circle_pt(cx, cy, rx, ry, t, seed)));
            }
            vec![stroke]
        }
        "bracket" => {
            let x0 = cx - rx;
            let x1 = cx + rx;
            let y0 = cy - ry;
            let y1 = cy + ry;
            let serif = (rx * 0.28).clamp(10.0, 18.0);
            let mut left = Vec::with_capacity(33);
            let mut right = Vec::with_capacity(33);
            for i in 0..=32 {
                let t = (i as f64) / 32.0;
                let lp = if t < 0.16 {
                    let u = t / 0.16;
                    (x0 + serif * (1.0 - u), y0 + (u * std::f64::consts::PI).sin())
                } else if t < 0.84 {
                    let u = (t - 0.16) / 0.68;
                    (
                        x0 - 3.2 * (u * std::f64::consts::PI).sin()
                            + (u * std::f64::consts::PI * 3.0 + seed).sin(),
                        y0 + (y1 - y0) * u,
                    )
                } else {
                    let u = (t - 0.84) / 0.16;
                    (x0 + serif * u, y1 - (u * std::f64::consts::PI).sin())
                };
                left.push(clamp_pt(lp));

                let rp = if t < 0.16 {
                    let u = t / 0.16;
                    (x1 - serif * (1.0 - u), y0 + (u * std::f64::consts::PI).sin())
                } else if t < 0.84 {
                    let u = (t - 0.16) / 0.68;
                    (
                        x1 + 3.2 * (u * std::f64::consts::PI).sin()
                            + (u * std::f64::consts::PI * 3.0 + seed).cos(),
                        y0 + (y1 - y0) * u,
                    )
                } else {
                    let u = (t - 0.84) / 0.16;
                    (x1 - serif * u, y1 - (u * std::f64::consts::PI).sin())
                };
                right.push(clamp_pt(rp));
            }
            vec![left, right]
        }
        _ => {
            let mut stroke = Vec::with_capacity(97);
            for i in 0..=96 {
                let t = (i as f64) / 96.0;
                stroke.push(clamp_pt(hand_drawn_circle_pt(cx, cy, rx, ry, t, seed)));
            }
            vec![stroke]
        }
    }
}

/// Computes natural hand-drawing duration (in ms) from total stroke arc length & speed profile.
pub fn compute_annotation_draw_duration_ms(total_arc_px: f64, speed: Option<&str>) -> u64 {
    let base = (290.0 + total_arc_px.max(1.0).sqrt() * 14.5 + total_arc_px * 0.085).clamp(360.0, 820.0);
    let (scale, lo, hi) = match speed.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("fast") => (0.80, 300.0, 660.0),
        Some("cinematic") | Some("slow") => (1.28, 460.0, 1050.0),
        _ => (1.0, 360.0, 820.0),
    };
    (base * scale).clamp(lo, hi).round() as u64
}

fn weighted_note_len(s: &str) -> f64 {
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

fn split_long_note_segment(seg: &str, max_weighted: f64) -> Vec<String> {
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
fn estimate_note_card_height(card_text: &str, card_w: f64, font_size: f64) -> f64 {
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

#[cfg(target_os = "macos")]
#[allow(clippy::too_many_arguments)]
fn run_single_progressive_card(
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

    if !trusted {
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
            true,
        );
        let wait_ms = ((chars.len() as u64) * 24).clamp(220, if is_multi_card { 1200 } else { 2000 });
        let start = Instant::now();
        while start.elapsed().as_millis() < wait_ms as u128 {
            if INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                return (false, card_x, card_y);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = cursor_daemon::send_annotate_text_finish(hold_sec);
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

#[cfg(target_os = "macos")]
#[allow(clippy::too_many_arguments)]
fn run_progressive_screen_writing(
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

pub fn annotate_screen(p: AnnotateScreenPayload) -> Result<AnnotateScreenResult, String> {
    let box_w = p.width.unwrap_or(88.0).clamp(24.0, 960.0);
    let box_h = p.height.unwrap_or(44.0).clamp(18.0, 680.0);
    let hold_sec = p.hold_seconds.unwrap_or(8.0).clamp(1.2, 60.0);
    let keep_existing = p.keep_existing.unwrap_or(false);
    let note_text = p
        .text
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let explicit_style = p
        .style
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"));

    // Fast path for clearing all on-screen drawings & notes
    if explicit_style.is_some_and(|s| s.eq_ignore_ascii_case("clear") || s.eq_ignore_ascii_case("erase")) {
        let _ = cursor_daemon::send("clear_circle", None, None, None);
        return Ok(AnnotateScreenResult {
            ok: true,
            logical_x: p.x,
            logical_y: p.y,
            end_x: p.x,
            end_y: p.y,
            style: "clear".to_string(),
            drawn_ms: 0,
            cancelled: false,
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        let resolved = if explicit_style.is_none() && p.points.as_ref().is_some_and(|v| v.len() >= 2) {
            "freehand"
        } else if explicit_style.is_none() && note_text.is_some() && p.to_x.is_none() && p.to_y.is_none() {
            "text"
        } else {
            resolve_annotation_style_native(
                p.style.as_deref(),
                p.x,
                p.y,
                box_w * 0.5 + 14.0,
                box_h * 0.5 + 12.0,
                1440.0,
                900.0,
            )
        };
        return Ok(AnnotateScreenResult {
            ok: true,
            logical_x: p.x,
            logical_y: p.y,
            end_x: p.x,
            end_y: p.y,
            style: resolved.to_string(),
            drawn_ms: 0,
            cancelled: false,
        });
    }

    #[cfg(target_os = "macos")]
    {
        let (main_w, main_h) = ffi::main_display_bounds();
        let origin_x = p.logical_origin_x.unwrap_or(0.0);
        let origin_y = p.logical_origin_y.unwrap_or(0.0);
        let screen_w = p.logical_width.filter(|v| *v > 1.0).unwrap_or(main_w);
        let screen_h = p.logical_height.filter(|v| *v > 1.0).unwrap_or(main_h);
        let rx = (box_w * 0.5 + 14.0).clamp(24.0, 440.0);
        let ry = (box_h * 0.5 + 12.0).clamp(20.0, 300.0);
        let resolved_style = if explicit_style.is_none()
            && p.points.as_ref().is_some_and(|v| v.len() >= 2)
        {
            "freehand"
        } else if explicit_style.is_none()
            && note_text.is_some()
            && p.to_x.is_none()
            && p.to_y.is_none()
            && p.width.is_none()
            && p.height.is_none()
        {
            "text"
        } else {
            resolve_annotation_style_native(
                p.style.as_deref(),
                p.x - origin_x,
                p.y - origin_y,
                rx,
                ry,
                screen_w,
                screen_h,
            )
        };

        if cfg!(test) {
            return Ok(AnnotateScreenResult {
                ok: true,
                logical_x: p.x,
                logical_y: p.y,
                end_x: p.to_x.unwrap_or(p.x),
                end_y: p.to_y.unwrap_or(p.y),
                style: resolved_style.to_string(),
                drawn_ms: 0,
                cancelled: false,
            });
        }

        // Guard real OS cursor gliding during on-screen drawing/writing so the 500ms human-takeover
        // detector never mistakes Halo's own annotation stroke for physical user mouse takeover.
        let _mouse_op_guard = AgentMouseOpGuard::enter();
        let t0 = Instant::now();
        let my_gen = INPUT_CANCEL_GEN.load(Ordering::SeqCst);
        let color_opt = p.color.as_deref();
        let font_size = p.font_size.unwrap_or(18.0).clamp(13.0, 34.0);

        // Pure progressive on-screen text writing mode (`style: "text"`)
        if resolved_style == "text" {
            let write_str = note_text
                .or_else(|| p.label.as_deref().map(str::trim).filter(|s| !s.is_empty()))
                .unwrap_or("这里");
            let max_w = p.width.unwrap_or(380.0);
            let (completed, end_x, end_y) = run_progressive_screen_writing(
                write_str,
                p.x,
                p.y,
                max_w,
                font_size,
                color_opt,
                keep_existing,
                hold_sec,
                p.speed.as_deref(),
                origin_x,
                origin_y,
                screen_w,
                screen_h,
                my_gen,
            );
            let (rx_cur, ry_cur) = ffi::cursor_location();
            record_agent_cursor(rx_cur, ry_cur);
            if !completed || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                return Ok(AnnotateScreenResult {
                    ok: false,
                    logical_x: p.x,
                    logical_y: p.y,
                    end_x,
                    end_y,
                    style: "text".to_string(),
                    drawn_ms: t0.elapsed().as_millis() as u64,
                    cancelled: true,
                });
            }
            return Ok(AnnotateScreenResult {
                ok: true,
                logical_x: p.x,
                logical_y: p.y,
                end_x,
                end_y,
                style: "text".to_string(),
                drawn_ms: t0.elapsed().as_millis() as u64,
                cancelled: false,
            });
        }

        let lbl = p
            .label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let seed = ((p.x * 0.037 + p.y * 0.053) % std::f64::consts::TAU).abs();
        let strokes = plan_annotation_strokes_ex(
            resolved_style,
            p.x,
            p.y,
            p.to_x,
            p.to_y,
            p.points.as_deref(),
            box_w,
            box_h,
            origin_x,
            origin_y,
            screen_w,
            screen_h,
            seed,
        );
        let total_arc: f64 = strokes
            .iter()
            .flat_map(|s| s.windows(2))
            .map(|w| (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1))
            .sum();
        let speed_opt = p.speed.as_deref();
        let draw_ms = compute_annotation_draw_duration_ms(total_arc, speed_opt);
        let is_highlighter = resolved_style == "highlight";

        // Graceful fallback if Accessibility permission is not yet granted:
        // STILL animate stroke-by-stroke progressively on the overlay (NEVER instant pop-in!).
        if !ffi::is_accessibility_trusted() {
            let _ = crate::sfx_daemon::play("point");
            let _ = cursor_daemon::send_annotate_start_ex(
                p.x,
                p.y,
                box_w,
                box_h,
                resolved_style,
                lbl,
                color_opt,
                keep_existing,
                is_highlighter,
                hold_sec,
            );
            let total_pts: usize = strokes.iter().map(Vec::len).sum::<usize>().max(1);
            let sleep_ms = ((draw_ms as f64) / (total_pts as f64)).clamp(4.0, 18.0).round() as u64;
            let mut emitted = 0usize;
            for stroke in &strokes {
                for (idx, &(sx, sy)) in stroke.iter().enumerate() {
                    if INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                        return Ok(AnnotateScreenResult {
                            ok: false,
                            logical_x: p.x,
                            logical_y: p.y,
                            end_x: sx,
                            end_y: sy,
                            style: resolved_style.to_string(),
                            drawn_ms: t0.elapsed().as_millis() as u64,
                            cancelled: true,
                        });
                    }
                    emitted += 1;
                    let prog = (emitted as f64) / (total_pts as f64);
                    let _ = cursor_daemon::send_annotate_point(sx, sy, idx == 0, prog);
                    std::thread::sleep(Duration::from_millis(sleep_ms));
                }
            }
            let _ = cursor_daemon::send_annotate_finish(hold_sec, lbl);
            if let Some(write_str) = note_text {
                let note_x = p.x + rx + 18.0;
                let note_y = (p.y - 24.0).max(origin_y + 16.0);
                let _ = run_progressive_screen_writing(
                    write_str,
                    note_x,
                    note_y,
                    340.0,
                    font_size,
                    color_opt,
                    true,
                    hold_sec,
                    speed_opt,
                    origin_x,
                    origin_y,
                    screen_w,
                    screen_h,
                    my_gen,
                );
            }
            return Ok(AnnotateScreenResult {
                ok: true,
                logical_x: p.x,
                logical_y: p.y,
                end_x: p.to_x.unwrap_or(p.x),
                end_y: p.to_y.unwrap_or(p.y),
                style: resolved_style.to_string(),
                drawn_ms: t0.elapsed().as_millis() as u64,
                cancelled: false,
            });
        }

        let (anchor_x, anchor_y) = cursor_daemon::current_anchor_position();
        let (start_x, start_y) = strokes
            .first()
            .and_then(|s| s.first().copied())
            .unwrap_or((p.x, p.y));
        let approach_ms =
            compute_glide_duration_ms_with_speed(anchor_x, anchor_y, start_x, start_y, speed_opt);

        let (completed, end_x, end_y) = ffi::mouse_trace_annotation_strokes(
            anchor_x,
            anchor_y,
            &strokes,
            approach_ms,
            draw_ms,
            |px, py| {
                let _ = cursor_daemon::send_glide_step(px, py, lbl, Some("arrow"), false);
            },
            || {
                let _ = crate::sfx_daemon::play("point");
                let _ = cursor_daemon::send_annotate_start_ex(
                    p.x,
                    p.y,
                    box_w,
                    box_h,
                    resolved_style,
                    lbl,
                    color_opt,
                    keep_existing,
                    is_highlighter,
                    hold_sec,
                );
            },
            |px, py, new_stroke, progress| {
                let _ = cursor_daemon::send_annotate_point(px, py, new_stroke, progress);
            },
            || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
        );

        let (mut final_x, mut final_y) = ffi::cursor_location();
        record_agent_cursor(final_x, final_y);

        if !completed || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
            if !keep_existing {
                let _ = cursor_daemon::send("clear_circle", None, None, None);
            }
            return Ok(AnnotateScreenResult {
                ok: false,
                logical_x: p.x,
                logical_y: p.y,
                end_x,
                end_y,
                style: resolved_style.to_string(),
                drawn_ms: t0.elapsed().as_millis() as u64,
                cancelled: true,
            });
        }

        let _ = cursor_daemon::send_annotate_finish(hold_sec, lbl);

        // If caller ALSO supplied multi-line `text` alongside a shape, progressively write the note
        // right next to the drawn shape while preserving the stroke (`keep_existing = true`)!
        if let Some(write_str) = note_text {
            let preferred_x = if p.x + rx + 360.0 < origin_x + screen_w {
                p.x + rx + 18.0
            } else {
                (p.x - rx - 340.0).max(origin_x + 18.0)
            };
            let preferred_y = (p.y - 24.0).max(origin_y + 18.0);
            let (note_ok, nx, ny) = run_progressive_screen_writing(
                write_str,
                preferred_x,
                preferred_y,
                340.0,
                font_size,
                color_opt,
                true,
                hold_sec,
                speed_opt,
                origin_x,
                origin_y,
                screen_w,
                screen_h,
                my_gen,
            );
            final_x = nx;
            final_y = ny;
            record_agent_cursor(final_x, final_y);
            if !note_ok {
                return Ok(AnnotateScreenResult {
                    ok: false,
                    logical_x: p.x,
                    logical_y: p.y,
                    end_x: final_x,
                    end_y: final_y,
                    style: resolved_style.to_string(),
                    drawn_ms: t0.elapsed().as_millis() as u64,
                    cancelled: true,
                });
            }
        }

        Ok(AnnotateScreenResult {
            ok: true,
            logical_x: p.x,
            logical_y: p.y,
            end_x: final_x,
            end_y: final_y,
            style: resolved_style.to_string(),
            drawn_ms: t0.elapsed().as_millis() as u64,
            cancelled: false,
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbePointPayload {
    pub x: f64,
    pub y: f64,
    pub action: Option<String>, // "hover" | "click"
    pub label: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSweepSamplePayload {
    pub mode: String, // "scrub" | "scroll" | "probe"
    pub from_x: f64,
    pub from_y: f64,
    pub to_x: Option<f64>,
    pub to_y: Option<f64>,
    pub points: Option<Vec<ProbePointPayload>>,
    pub dx: Option<i32>,
    pub dy: Option<i32>,
    pub samples: Option<usize>,
    pub hold_button: Option<bool>,
    pub wake_hover: Option<bool>,
    pub settle_ms: Option<u64>,
    pub coordinate_space: Option<String>,
    pub image_width: Option<f64>,
    pub image_height: Option<f64>,
    pub logical_origin_x: Option<f64>,
    pub logical_origin_y: Option<f64>,
    pub logical_width: Option<f64>,
    pub logical_height: Option<f64>,
    pub label: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSweepSampleEntry {
    pub index: usize,
    pub tag: String,
    pub logical_x: i32,
    pub logical_y: i32,
    pub norm_x: i32,
    pub norm_y: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cumulative_dx: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cumulative_dy: Option<i32>,
    pub changed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSweepSampleResult {
    pub ok: bool,
    pub mode: String,
    pub base64: String,
    pub mime_type: String,
    pub image_width: i32,
    pub image_height: i32,
    pub cols: i32,
    pub rows: i32,
    pub samples: Vec<ScreenSweepSampleEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped_early_reason: Option<String>,
    pub elapsed_ms: u64,
}

#[cfg(target_os = "macos")]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContactSheetOutput {
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    base64: String,
    #[serde(default)]
    mime_type: String,
    #[serde(default)]
    width: i32,
    #[serde(default)]
    height: i32,
    #[serde(default)]
    cols: i32,
    #[serde(default)]
    rows: i32,
    #[serde(default)]
    error: String,
}

/// Computes `count` (clamped 2..=9) evenly spaced sample coordinates along `(from_x, from_y) -> (to_x, to_y)`.
pub fn plan_sweep_sample_points(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    samples: usize,
) -> Vec<(f64, f64)> {
    let n = samples.clamp(2, 9);
    let mut pts = Vec::with_capacity(n);
    for i in 0..n {
        let t = (i as f64) / ((n - 1) as f64);
        pts.push((from_x + (to_x - from_x) * t, from_y + (to_y - from_y) * t));
    }
    pts
}

pub fn screen_sweep_sample(p: ScreenSweepSamplePayload) -> Result<ScreenSweepSampleResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = p;
        return Err("screen_sweep_sample is only supported on macOS".into());
    }

    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            let entries: Vec<ScreenSweepSampleEntry> = if p.mode.eq_ignore_ascii_case("probe") {
                let raw = p.points.unwrap_or_default();
                if raw.is_empty() {
                    vec![ScreenSweepSampleEntry {
                        index: 1,
                        tag: format!("#1 ({},{})", p.from_x.round() as i32, p.from_y.round() as i32),
                        logical_x: p.from_x.round() as i32,
                        logical_y: p.from_y.round() as i32,
                        norm_x: 500,
                        norm_y: 500,
                        cumulative_dx: None,
                        cumulative_dy: None,
                        changed: true,
                    }]
                } else {
                    raw.into_iter()
                        .take(6)
                        .enumerate()
                        .map(|(i, pt)| ScreenSweepSampleEntry {
                            index: i + 1,
                            tag: format!(
                                "#{} {} ({},{})",
                                i + 1,
                                pt.label.unwrap_or_default(),
                                pt.x.round() as i32,
                                pt.y.round() as i32
                            ),
                            logical_x: pt.x.round() as i32,
                            logical_y: pt.y.round() as i32,
                            norm_x: 500,
                            norm_y: 500,
                            cumulative_dx: None,
                            cumulative_dy: None,
                            changed: true,
                        })
                        .collect()
                }
            } else {
                let n = p.samples.unwrap_or(6).clamp(2, 9);
                let pts = plan_sweep_sample_points(
                    p.from_x,
                    p.from_y,
                    p.to_x.unwrap_or(p.from_x),
                    p.to_y.unwrap_or(p.from_y),
                    n,
                );
                pts.iter()
                    .enumerate()
                    .map(|(i, &(x, y))| ScreenSweepSampleEntry {
                        index: i + 1,
                        tag: format!("#{} ({},{})", i + 1, x.round() as i32, y.round() as i32),
                        logical_x: x.round() as i32,
                        logical_y: y.round() as i32,
                        norm_x: 500,
                        norm_y: 500,
                        cumulative_dx: None,
                        cumulative_dy: None,
                        changed: true,
                    })
                    .collect()
            };
            return Ok(ScreenSweepSampleResult {
                ok: true,
                mode: p.mode,
                base64: String::new(),
                mime_type: "image/jpeg".into(),
                image_width: 960,
                image_height: 540,
                cols: 3,
                rows: 2,
                samples: entries,
                stopped_early_reason: None,
                elapsed_ms: 1,
            });
        }

        if !ffi::is_accessibility_trusted() {
            return Err("Accessibility permission is not granted".into());
        }

        // Guard real OS cursor sweeping/probing against false human-takeover triggers.
        let _mouse_op_guard = AgentMouseOpGuard::enter();
        let t0 = Instant::now();
        let my_gen = INPUT_CANCEL_GEN.load(Ordering::SeqCst);
        let (main_lw, main_lh) = ffi::main_display_bounds();
        let origin_x = p.logical_origin_x.unwrap_or(0.0);
        let origin_y = p.logical_origin_y.unwrap_or(0.0);
        let disp_w = p.logical_width.unwrap_or(main_lw).max(1.0);
        let disp_h = p.logical_height.unwrap_or(main_lh).max(1.0);

        let use_logical_direct = p
            .coordinate_space
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case("logical"))
            || (p.image_width.is_none() && p.logical_width.is_none());

        let (lx1, ly1, lx2, ly2) = if use_logical_direct {
            (
                p.from_x,
                p.from_y,
                p.to_x.unwrap_or(p.from_x),
                p.to_y.unwrap_or(p.from_y),
            )
        } else {
            let iw = p.image_width.unwrap_or(disp_w);
            let ih = p.image_height.unwrap_or(disp_h);
            let (s1x, s1y) = scale_point(p.from_x, p.from_y, iw, ih, disp_w, disp_h);
            let (s2x, s2y) = scale_point(
                p.to_x.unwrap_or(p.from_x),
                p.to_y.unwrap_or(p.from_y),
                iw,
                ih,
                disp_w,
                disp_h,
            );
            (
                origin_x + s1x,
                origin_y + s1y,
                origin_x + s2x,
                origin_y + s2y,
            )
        };

        // Reuse the persistent 30fps SCStream at crisp native resolution (zero stream restart!)
        let initial_cap = capture_screen(
            1920,
            true,
            false,
            false,
            Some(0.82),
            true,
            None,
            false,
            false,
            Some(160),
            None,
            false,
        )?;
        let eff_origin_x = if initial_cap.logical_width > 0.0 {
            initial_cap.logical_origin_x
        } else {
            origin_x
        };
        let eff_origin_y = if initial_cap.logical_height > 0.0 {
            initial_cap.logical_origin_y
        } else {
            origin_y
        };
        let eff_disp_w = if initial_cap.logical_width > 0.0 {
            initial_cap.logical_width
        } else {
            disp_w
        };
        let eff_disp_h = if initial_cap.logical_height > 0.0 {
            initial_cap.logical_height
        } else {
            disp_h
        };
        let mut last_hash: u64 = initial_cap.frame_hash.trim().parse::<u64>().unwrap_or(0);

        struct OwnedCgImage(*mut std::ffi::c_void);
        impl Drop for OwnedCgImage {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    unsafe { halo_release_cgimage(self.0) };
                }
            }
        }

        let to_norm = |x: f64, y: f64| -> (i32, i32) {
            let nx = (((x - eff_origin_x) / eff_disp_w) * 1000.0).clamp(0.0, 1000.0).round() as i32;
            let ny = (((y - eff_origin_y) / eff_disp_h) * 1000.0).clamp(0.0, 1000.0).round() as i32;
            (nx, ny)
        };

        let settle_ms = p.settle_ms.unwrap_or(150).clamp(50, 500) as i32;
        let (anchor_x, anchor_y) = cursor_daemon::current_anchor_position();
        let approach_ms = compute_glide_duration_ms_with_speed(anchor_x, anchor_y, lx1, ly1, Some("balanced"));
        let _action_epoch = GuiActionEpochGuard::begin_at(false, lx1, ly1);

        let mut captured_imgs: Vec<OwnedCgImage> = Vec::with_capacity(9);
        let mut captured_labels: Vec<std::ffi::CString> = Vec::with_capacity(9);
        let mut entries: Vec<ScreenSweepSampleEntry> = Vec::with_capacity(9);
        let mut stopped_early_reason: Option<String> = None;

        let mode_lower = p.mode.trim().to_ascii_lowercase();
        let mut final_hover_pt: Option<(f64, f64)> = None;
        let completed = if mode_lower == "probe" {
            let lbl_default = p.label.as_deref().unwrap_or("连贯试探");
            let raw_points = p.points.unwrap_or_default();
            let mut resolved_targets: Vec<(f64, f64, bool, String)> = Vec::with_capacity(raw_points.len().min(6));
            for (idx, pt) in raw_points.into_iter().take(6).enumerate() {
                let (px, py) = if use_logical_direct {
                    (pt.x, pt.y)
                } else {
                    let iw = p.image_width.unwrap_or(disp_w);
                    let ih = p.image_height.unwrap_or(disp_h);
                    let (sx, sy) = scale_point(pt.x, pt.y, iw, ih, disp_w, disp_h);
                    (origin_x + sx, origin_y + sy)
                };
                let should_click = pt
                    .action
                    .as_deref()
                    .is_some_and(|a| a.eq_ignore_ascii_case("click"));
                let pt_label = pt
                    .label
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| format!("点位{}", idx + 1));
                resolved_targets.push((px, py, should_click, pt_label));
            }
            if resolved_targets.is_empty() {
                resolved_targets.push((lx1, ly1, false, lbl_default.to_string()));
            }
            let ffi_targets: Vec<(f64, f64, bool)> = resolved_targets
                .iter()
                .map(|&(x, y, click, _)| (x, y, click))
                .collect();
            let labels_ref: Vec<String> = resolved_targets.iter().map(|t| t.3.clone()).collect();

            ffi::mouse_sweep_probe(
                anchor_x,
                anchor_y,
                &ffi_targets,
                Some("fast"),
                |px, py, idx| {
                    let step_lbl = labels_ref.get(idx).map(|s| s.as_str()).unwrap_or(lbl_default);
                    let _ = cursor_daemon::send_glide_step(px, py, Some(step_lbl), Some("hand"), false);
                },
                |cx, cy, idx| {
                    let step_lbl = labels_ref.get(idx).map(|s| s.as_str()).unwrap_or(lbl_default);
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        "click",
                        Some(cx),
                        Some(cy),
                        Some(step_lbl),
                        Some("hand"),
                        Some(false),
                    );
                    let _ = crate::sfx_daemon::play("click");
                },
                |idx, sx, sy| {
                    let mut new_hash: u64 = 0;
                    let mut changed_i: i32 = 0;
                    let raw = unsafe {
                        halo_stream_grab_fresh_cgimage(last_hash, settle_ms, &raw mut new_hash, &raw mut changed_i)
                    };
                    let changed = changed_i != 0;
                    if new_hash != 0 {
                        last_hash = new_hash;
                    }
                    if !raw.is_null() {
                        let (nx, ny) = to_norm(sx, sy);
                        let pt_name = labels_ref.get(idx).map(|s| s.as_str()).unwrap_or("");
                        let tag = if pt_name.is_empty() {
                            format!("#{} ({},{})", idx + 1, nx, ny)
                        } else {
                            format!("#{} {} ({},{})", idx + 1, pt_name.chars().take(8).collect::<String>(), nx, ny)
                        };
                        if let Ok(cstr) = std::ffi::CString::new(tag.as_str()) {
                            captured_imgs.push(OwnedCgImage(raw));
                            captured_labels.push(cstr);
                            entries.push(ScreenSweepSampleEntry {
                                index: idx + 1,
                                tag,
                                logical_x: sx.round() as i32,
                                logical_y: sy.round() as i32,
                                norm_x: nx,
                                norm_y: ny,
                                cumulative_dx: None,
                                cumulative_dy: None,
                                changed,
                            });
                        } else {
                            unsafe { halo_release_cgimage(raw) };
                        }
                    }
                    true
                },
                |ex, ey| {
                    final_hover_pt = Some((ex, ey));
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        "glide_step",
                        Some(ex),
                        Some(ey),
                        Some(lbl_default),
                        Some("hand"),
                        Some(false),
                    );
                },
                || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
            )
        } else if mode_lower == "scroll" {
            let step_dx = p.dx.unwrap_or(0);
            let step_dy = p.dy.unwrap_or(-420);
            let samples = p.samples.unwrap_or(5).clamp(2, 9);
            let lbl = p.label.as_deref().unwrap_or("连滚浏览");
            let mut unchanged_streak: usize = 0;

            ffi::mouse_sweep_scroll(
                anchor_x,
                anchor_y,
                lx1,
                ly1,
                approach_ms,
                step_dx,
                step_dy,
                samples,
                |px, py| {
                    let _ = cursor_daemon::send_glide_step(px, py, Some(lbl), Some("arrow"), false);
                },
                || {
                    let _ = cursor_daemon::send_glide_step(lx1, ly1, Some(lbl), Some("arrow"), false);
                },
                |idx| {
                    let mut new_hash: u64 = 0;
                    let mut changed_i: i32 = 0;
                    let raw = unsafe {
                        halo_stream_grab_fresh_cgimage(last_hash, settle_ms, &raw mut new_hash, &raw mut changed_i)
                    };
                    let changed = changed_i != 0;
                    if new_hash != 0 {
                        last_hash = new_hash;
                    }
                    if !raw.is_null() {
                        let step_no = idx + 1;
                        let cum_dx = step_dx.saturating_mul(step_no as i32);
                        let cum_dy = step_dy.saturating_mul(step_no as i32);
                        let (nx, ny) = to_norm(lx1, ly1);
                        let tag = format!("#{} dy={}", step_no, cum_dy);
                        if let Ok(cstr) = std::ffi::CString::new(tag.as_str()) {
                            captured_imgs.push(OwnedCgImage(raw));
                            captured_labels.push(cstr);
                            entries.push(ScreenSweepSampleEntry {
                                index: step_no,
                                tag,
                                logical_x: lx1.round() as i32,
                                logical_y: ly1.round() as i32,
                                norm_x: nx,
                                norm_y: ny,
                                cumulative_dx: Some(cum_dx),
                                cumulative_dy: Some(cum_dy),
                                changed,
                            });
                        } else {
                            unsafe { halo_release_cgimage(raw) };
                        }
                    }
                    if changed {
                        unchanged_streak = 0;
                    } else {
                        unchanged_streak += 1;
                        if unchanged_streak >= 2 {
                            stopped_early_reason = Some("reached_scroll_boundary".into());
                            return false;
                        }
                    }
                    true
                },
                || {
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        "glide_step",
                        Some(lx1),
                        Some(ly1),
                        Some(lbl),
                        Some("arrow"),
                        Some(false),
                    );
                },
                || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
            )
        } else {
            let samples = p.samples.unwrap_or(6).clamp(2, 9);
            let hold_button = p.hold_button.unwrap_or(true);
            let wake_hover_ms: u64 = if p.wake_hover.unwrap_or(hold_button) { 160 } else { 0 };
            let pts = plan_sweep_sample_points(lx1, ly1, lx2, ly2, samples);
            let lbl = p.label.as_deref().unwrap_or("扫描进度条");
            let total_dist = (lx2 - lx1).hypot(ly2 - ly1);
            let seg_ms = ((total_dist / (samples.saturating_sub(1).max(1) as f64)) * 0.45)
                .clamp(68.0, 145.0)
                .round() as u64;

            ffi::mouse_sweep_scrub(
                anchor_x,
                anchor_y,
                &pts,
                approach_ms,
                seg_ms,
                hold_button,
                wake_hover_ms,
                |px, py| {
                    let _ = cursor_daemon::send_glide_step(
                        px,
                        py,
                        Some(lbl),
                        Some(if hold_button { "open_hand" } else { "hand" }),
                        false,
                    );
                },
                |sx, sy| {
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        "drag_start",
                        Some(sx),
                        Some(sy),
                        Some(lbl),
                        Some("closed_hand"),
                        Some(false),
                    );
                },
                |px, py| {
                    if hold_button {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "drag_move",
                            Some(px),
                            Some(py),
                            Some(lbl),
                            Some("closed_hand"),
                            Some(false),
                        );
                    } else {
                        let _ = cursor_daemon::send_glide_step(px, py, Some(lbl), Some("hand"), false);
                    }
                },
                |idx, sx, sy| {
                    let mut new_hash: u64 = 0;
                    let mut changed_i: i32 = 0;
                    let raw = unsafe {
                        halo_stream_grab_fresh_cgimage(last_hash, settle_ms, &raw mut new_hash, &raw mut changed_i)
                    };
                    let changed = changed_i != 0;
                    if new_hash != 0 {
                        last_hash = new_hash;
                    }
                    if !raw.is_null() {
                        let (nx, ny) = to_norm(sx, sy);
                        let tag = format!("#{} ({},{})", idx + 1, nx, ny);
                        if let Ok(cstr) = std::ffi::CString::new(tag.as_str()) {
                            captured_imgs.push(OwnedCgImage(raw));
                            captured_labels.push(cstr);
                            entries.push(ScreenSweepSampleEntry {
                                index: idx + 1,
                                tag,
                                logical_x: sx.round() as i32,
                                logical_y: sy.round() as i32,
                                norm_x: nx,
                                norm_y: ny,
                                cumulative_dx: None,
                                cumulative_dy: None,
                                changed,
                            });
                        } else {
                            unsafe { halo_release_cgimage(raw) };
                        }
                    }
                    true
                },
                |ex, ey| {
                    final_hover_pt = Some((ex, ey));
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        if hold_button { "drag_end" } else { "glide_step" },
                        Some(ex),
                        Some(ey),
                        Some(lbl),
                        Some(if hold_button { "open_hand" } else { "hand" }),
                        Some(false),
                    );
                },
                || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
            )
        };

        if completed && let Some((hx, hy)) = final_hover_pt {
            ffi::start_hover_keep_alive(hx, hy, 12_000);
        }
        let (rx, ry) = ffi::cursor_location();
        record_agent_cursor(rx, ry);

        if captured_imgs.is_empty() {
            return Ok(ScreenSweepSampleResult {
                ok: false,
                mode: mode_lower,
                base64: String::new(),
                mime_type: "image/jpeg".into(),
                image_width: 0,
                image_height: 0,
                cols: 0,
                rows: 0,
                samples: entries,
                stopped_early_reason: if !completed {
                    Some("cancelled".into())
                } else {
                    stopped_early_reason
                },
                elapsed_ms: t0.elapsed().as_millis() as u64,
            });
        }

        let img_ptrs: Vec<*const std::ffi::c_void> =
            captured_imgs.iter().map(|i| i.0 as *const std::ffi::c_void).collect();
        let lbl_ptrs: Vec<*const std::ffi::c_char> =
            captured_labels.iter().map(|s| s.as_ptr()).collect();
        let tile_w = if captured_imgs.len() <= 4 { 560 } else { 480 };
        let sheet_json = take_bridge_string(unsafe {
            halo_compose_contact_sheet_json(
                img_ptrs.as_ptr(),
                lbl_ptrs.as_ptr(),
                img_ptrs.len() as i32,
                tile_w,
                0.78,
            )
        })
        .ok_or_else(|| "Failed to compose sweep contact sheet".to_string())?;

        let parsed: ContactSheetOutput = serde_json::from_str(&sheet_json)
            .map_err(|e| format!("Invalid contact sheet JSON: {e}"))?;
        if !parsed.ok {
            return Err(if parsed.error.is_empty() {
                "Contact sheet composition failed".into()
            } else {
                parsed.error
            });
        }

        Ok(ScreenSweepSampleResult {
            ok: completed,
            mode: mode_lower,
            base64: parsed.base64,
            mime_type: if parsed.mime_type.is_empty() {
                "image/jpeg".into()
            } else {
                parsed.mime_type
            },
            image_width: parsed.width,
            image_height: parsed.height,
            cols: parsed.cols,
            rows: parsed.rows,
            samples: entries,
            stopped_early_reason: if !completed {
                Some("cancelled".into())
            } else {
                stopped_early_reason
            },
            elapsed_ms: t0.elapsed().as_millis() as u64,
        })
    }
}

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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

fn truncate_output(bytes: &[u8], max_bytes: usize) -> String {
    if bytes.len() <= max_bytes {
        String::from_utf8_lossy(bytes).into_owned()
    } else {
        let mut s = String::from_utf8_lossy(&bytes[..max_bytes]).into_owned();
        s.push_str("\n...[truncated]");
        s
    }
}

fn read_stream_bounded<R: Read>(mut reader: R, max_bytes: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if out.len() < max_bytes {
                    let take = n.min(max_bytes - out.len());
                    out.extend_from_slice(&chunk[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
        }
    }
    if truncated {
        out.extend_from_slice(b"\n...[truncated]");
    }
    out
}

fn run_command_with_timeout(mut cmd: Command, timeout_ms: u64) -> Result<ExecResult, String> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        unsafe {
            cmd.pre_exec(|| {
                let _ = setpgid(0, 0);
                Ok(())
            });
        }
    }
    let mut child = cmd.spawn().map_err(|e| format!("Failed to spawn command: {e}"))?;
    let child_pid = child.id() as i32;

    let out_handle = child.stdout.take();
    let err_handle = child.stderr.take();

    let out_thread = std::thread::spawn(move || {
        out_handle
            .map(|r| read_stream_bounded(r, 128 * 1024))
            .unwrap_or_default()
    });
    let err_thread = std::thread::spawn(move || {
        err_handle
            .map(|r| read_stream_bounded(r, 128 * 1024))
            .unwrap_or_default()
    });

    let limit = Duration::from_millis(timeout_ms.clamp(500, 120_000));
    let start = Instant::now();
    let my_cancel_gen = SHELL_CANCEL_GEN.load(Ordering::Acquire);
    let mut timed_out = false;
    let mut cancelled = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                let is_cancelled = SHELL_CANCEL_GEN.load(Ordering::Acquire) != my_cancel_gen;
                if is_cancelled || start.elapsed() >= limit {
                    timed_out = !is_cancelled;
                    cancelled = is_cancelled;
                    #[cfg(unix)]
                    unsafe {
                        // Kill the entire process group so grandchildren cannot hold stdout/stderr pipes open
                        let _ = kill(-child_pid, 9);
                    }
                    let _ = child.kill();
                    let _ = child.wait();
                    break -1;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(format!("wait failed: {e}")),
        }
    };

    let stdout_bytes = out_thread.join().unwrap_or_default();
    let stderr_bytes = err_thread.join().unwrap_or_default();

    if cancelled {
        return Err("命令已中止".into());
    }

    Ok(ExecResult {
        exit_code,
        stdout: truncate_output(&stdout_bytes, 16_384),
        stderr: truncate_output(&stderr_bytes, 16_384),
        timed_out,
    })
}

pub fn run_shell(command: &str, cwd: Option<&str>, timeout_ms: u64) -> Result<ExecResult, String> {
    let mut cmd = Command::new("/bin/zsh");
    cmd.args(["-lc", command]);
    if let Some(dir) = cwd
        && !dir.trim().is_empty()
    {
        cmd.current_dir(crate::workspace_fs::expand_tilde(dir.trim()));
    }
    run_command_with_timeout(cmd, timeout_ms)
}

pub fn app_hint_matches_frontmost(requested: &str, front: &FrontmostInfo) -> bool {
    let req = requested
        .trim()
        .trim_end_matches(".app")
        .to_ascii_lowercase();
    if req.is_empty() || front.pid <= 0 {
        return false;
    }
    let app = front.app_name.trim().to_ascii_lowercase();
    let bid = front.bundle_id.trim().to_ascii_lowercase();
    if (!app.is_empty() && (app.contains(&req) || req.contains(&app)))
        || (!bid.is_empty() && bid.contains(&req))
    {
        return true;
    }
    // Common bilingual macOS app aliases
    let alias_hit = |a: &str, b: &str| {
        (req.contains(a) && (app.contains(b) || bid.contains(b)))
            || (req.contains(b) && (app.contains(a) || bid.contains(a)))
    };
    alias_hit("微信", "wechat")
        || alias_hit("备忘录", "notes")
        || alias_hit("系统设置", "systemsettings")
        || alias_hit("访达", "finder")
        || alias_hit("终端", "terminal")
        || alias_hit("日历", "calendar")
        || alias_hit("提醒事项", "reminders")
        || alias_hit("信息", "messages")
        || alias_hit("邮件", "mail")
        || alias_hit("音乐", "music")
        || alias_hit("飞书", "lark")
        || alias_hit("钉钉", "dingtalk")
}

pub fn open_target(app: Option<&str>, url: Option<&str>, path: Option<&str>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let pre_front = get_frontmost_info();
    #[cfg(target_os = "macos")]
    let _action_epoch = GuiActionEpochGuard::begin(true);

    let mut cmd = Command::new("/usr/bin/open");
    if let Some(a) = app {
        cmd.args(["-a", a]);
    } else if let Some(u) = url {
        cmd.arg(u);
    } else if let Some(p) = path {
        cmd.arg(p);
    } else {
        return Err("Provide app, url, or path".into());
    }
    let out = cmd.output().map_err(|e| format!("open failed: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "open command returned non-zero status".into()
        } else {
            err
        });
    }

    // Event-driven window activation confirmation (returns immediately as soon as the target
    // app/window becomes frontmost — zero hardcoded fixed delay when already running/fast).
    #[cfg(target_os = "macos")]
    if !cfg!(test) {
        let already_active = app.is_some_and(|a| app_hint_matches_frontmost(a, &pre_front));
        if !already_active {
            let deadline = Instant::now() + Duration::from_millis(850);
            while Instant::now() < deadline {
                let cur = get_frontmost_info();
                let switched_pid = cur.pid > 0 && cur.pid != pre_front.pid;
                let matched_app = app.is_some_and(|a| app_hint_matches_frontmost(a, &cur));
                if matched_app || (app.is_none() && switched_pid) || (switched_pid && cur.app_name != pre_front.app_name) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }

    Ok(())
}

pub fn clipboard_read() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        if let Some(text) = take_bridge_string(unsafe { halo_clipboard_read_text() }) {
            return Ok(text);
        }
        return Err("Failed to read macOS NSPasteboard".into());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let out = Command::new("/usr/bin/pbpaste")
            .env("LC_CTYPE", "UTF-8")
            .output()
            .map_err(|e| format!("pbpaste failed: {e}"))?;
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }
}

pub fn clipboard_write(text: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let sanitized = if text.contains('\0') {
            text.replace('\0', "")
        } else {
            text.to_string()
        };
        let cstr = std::ffi::CString::new(sanitized)
            .map_err(|_| "Clipboard text contains invalid NUL byte".to_string())?;
        let ok = unsafe { halo_clipboard_write_text(cstr.as_ptr()) };
        if ok == 1 {
            return Ok(());
        }
        return Err("Failed to write or verify text on macOS NSPasteboard".into());
    }
    #[cfg(not(target_os = "macos"))]
    {
        use std::io::Write;
        let mut child = Command::new("/usr/bin/pbcopy")
            .env("LC_CTYPE", "UTF-8")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| format!("pbcopy failed: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(text.as_bytes())
                .map_err(|e| format!("pbcopy write failed: {e}"))?;
        }
        let status = child.wait().map_err(|e| format!("pbcopy wait failed: {e}"))?;
        if !status.success() {
            return Err(format!("pbcopy exited with status {status}"));
        }
        Ok(())
    }
}

pub fn clipboard_write_media(
    image_path: Option<&str>,
    file_paths: Option<&[String]>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let c_img = match image_path.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => Some(std::ffi::CString::new(p).map_err(|_| "Invalid image_path".to_string())?),
            None => None,
        };
        let c_files = match file_paths.filter(|arr| !arr.is_empty()) {
            Some(arr) => {
                let json = serde_json::to_string(arr)
                    .map_err(|e| format!("Serialize file_paths failed: {e}"))?;
                Some(std::ffi::CString::new(json).map_err(|_| "Invalid file_paths".to_string())?)
            }
            None => None,
        };
        if c_img.is_none() && c_files.is_none() {
            return Err("Provide text, image_path, or file_paths".into());
        }
        let img_ptr = c_img.as_ref().map(|s| s.as_ptr()).unwrap_or(std::ptr::null());
        let files_ptr = c_files.as_ref().map(|s| s.as_ptr()).unwrap_or(std::ptr::null());
        let ok = unsafe { halo_clipboard_write_media(img_ptr, files_ptr) };
        if ok == 1 {
            Ok(())
        } else {
            Err("Failed to write image or files to macOS clipboard (check file exists)".into())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (image_path, file_paths);
        Err("Media clipboard is only supported on macOS".into())
    }
}

pub fn quicklook_preview(path: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let c_path = std::ffi::CString::new(path.trim()).map_err(|_| "Invalid path".to_string())?;
        let ok = unsafe { halo_quicklook_preview(c_path.as_ptr()) };
        if ok == 1 {
            Ok(())
        } else {
            Err(format!("Quick Look could not open: {path}"))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("Quick Look is only supported on macOS".into())
    }
}

pub fn reveal_in_finder(path: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let c_path = std::ffi::CString::new(path.trim()).map_err(|_| "Invalid path".to_string())?;
        let ok = unsafe { halo_reveal_in_finder(c_path.as_ptr()) };
        if ok == 1 {
            Ok(())
        } else {
            Err(format!("Cannot reveal in Finder: {path}"))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("Finder reveal is only supported on macOS".into())
    }
}

#[cfg(test)]
mod takeover_tests {
    use super::*;

    #[test]
    fn suppresses_takeover_while_agent_mouse_op_is_active() {
        let suppressed = evaluate_human_takeover(
            1255.0,
            792.0,
            Some((756.0, 668.0)),
            180.0,
            true,
            false,
            true,
            12,
            false,
        );
        assert!(!suppressed.moved);
        assert_eq!(suppressed.distance, 0.0);

        let grace_suppressed = evaluate_human_takeover(
            1255.0,
            792.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            true,
            true,
            12,
            false,
        );
        assert!(!grace_suppressed.moved);
        assert_eq!(grace_suppressed.distance, 0.0);

        // Fallback when HID event tap is unavailable
        let fallback_detected = evaluate_human_takeover(
            1255.0,
            792.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            false,
            0,
            false,
        );
        assert!(fallback_detected.moved);
        assert!(fallback_detected.distance > 500.0);

        let guard = AgentMouseOpGuard::enter();
        assert!(AGENT_MOUSE_OP_DEPTH.load(Ordering::SeqCst) >= 1);
        drop(guard);
        assert_eq!(AGENT_MOUSE_OP_DEPTH.load(Ordering::SeqCst), 0);
        assert!(LAST_AGENT_OP_ENDED_MS.load(Ordering::SeqCst) > 0);
    }

    #[test]
    fn verifies_physical_hid_mouse_events_to_block_false_positives() {
        // OS/WindowServer warp with ZERO real physical mouse events -> NEVER false-triggers
        let os_warp = evaluate_human_takeover(
            1255.0,
            792.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            true,
            0,
            false,
        );
        assert!(!os_warp.moved);
        assert!(os_warp.physical_event_verified);

        // Single stray jitter / tiny 2-event palm graze -> suppressed for task-pause threshold (>=80px)
        let single_jitter = evaluate_human_takeover(
            980.0,
            700.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            true,
            2,
            false,
        );
        assert!(!single_jitter.moved);

        // Sustained deliberate physical mouse movement (>=4 events & >180px) -> detected
        let real_move = evaluate_human_takeover(
            980.0,
            700.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            true,
            6,
            false,
        );
        assert!(real_move.moved);

        // Accidental tap-to-click at the exact same spot (<56px) -> suppressed
        let same_spot_tap = evaluate_human_takeover(
            760.0,
            670.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            true,
            1,
            true,
        );
        assert!(!same_spot_tap.moved);

        // Deliberate physical click/drag at a displaced location (>=56px) -> detected
        let displaced_click = evaluate_human_takeover(
            840.0,
            670.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            true,
            2,
            true,
        );
        assert!(displaced_click.moved);

        // Low-threshold dwell release (20px) still triggers on 1 genuine physical move event
        let dwell_release = evaluate_human_takeover(
            790.0,
            668.0,
            Some((756.0, 668.0)),
            20.0,
            false,
            false,
            true,
            1,
            false,
        );
        assert!(dwell_release.moved);
    }

    #[test]
    fn instant_execution_speed_warps_and_pastes_fast() {
        assert_eq!(
            compute_glide_duration_ms_with_speed(100.0, 100.0, 1200.0, 760.0, Some("instant")),
            0
        );
        assert_eq!(
            compute_glide_duration_ms_with_speed(100.0, 100.0, 1200.0, 760.0, Some("execution")),
            0
        );
        assert!(
            compute_glide_duration_ms_with_speed(100.0, 100.0, 1200.0, 760.0, Some("fast")) >= 72
        );
        assert!(should_use_transient_paste_for_speed("hello world", false, Some("instant")));
        assert!(should_use_transient_paste_for_speed("你好", false, Some("instant")));
        assert!(!should_use_transient_paste_for_speed("abc", false, Some("instant")));
        assert!(!should_use_transient_paste_for_speed("hello world", false, Some("fast")));
        assert!(!should_use_transient_paste_for_speed("hello world", true, Some("instant")));
    }

    #[test]
    fn screen_note_cards_split_long_text_without_truncation_and_scale_hold() {
        let short = "已完成操作。";
        assert_eq!(split_screen_note_cards(short, 145.0, 5, 8), vec![short.to_string()]);
        assert!(compute_screen_note_hold_seconds(short, 1) >= 8.0);

        let long_text = "第一部分：我们已经检查了当前的项目依赖、构建配置以及自动化测试流程，所有基础检查都已经正常通过。\n\
                         第二部分：接下来会对核心渲染模块进行重构，将原本单框平面矩形替换为原生毛玻璃浮窗，彻底消除裁切问题。\n\
                         第三部分：当内容超过单张卡片的舒适阅读容量时，会自动按段落与句读拆分成多张卡片并排展示，绝不截断文字。\n\
                         第四部分：停留时间会根据文字长度自动延长，鼠标悬停即可暂停消失并随时点击右上角关闭按钮收起。";
        let cards = split_screen_note_cards(long_text, 100.0, 3, 8);
        assert!(cards.len() >= 2, "long text should split into multiple cards: {cards:?}");
        let rejoined = cards.join("\n");
        assert!(rejoined.contains("第一部分"));
        assert!(rejoined.contains("第四部分"));
        assert!(!rejoined.contains('…'));
        let long_hold = compute_screen_note_hold_seconds(long_text, cards.len());
        assert!(long_hold >= 20.0 && long_hold <= 45.0, "adaptive hold should scale generously: {long_hold}");
    }
}
