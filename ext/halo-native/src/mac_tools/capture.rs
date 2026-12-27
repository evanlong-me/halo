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
use super::frontmost::*;
use super::overlays::*;
use super::state::*;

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

pub(super) fn default_neg_one() -> i64 {
    -1
}

pub(super) fn default_quiet_ms() -> i64 {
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
pub(super) struct GuiActionEpochGuard;

#[cfg(target_os = "macos")]
impl GuiActionEpochGuard {
    pub(super) fn begin(expect_window_change: bool) -> Self {
        if !cfg!(test) {
            unsafe {
                halo_capture_mark_action_start(i32::from(expect_window_change));
            }
        }
        Self
    }

    pub(super) fn begin_at(expect_window_change: bool, target_x: f64, target_y: f64) -> Self {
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

