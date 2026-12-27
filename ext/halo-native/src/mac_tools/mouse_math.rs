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
use super::state::*;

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
pub(super) struct WindowAtPointInfo {
    #[serde(default)]
    pub(super) found: bool,
    #[serde(default)]
    pub(super) pid: i32,
    #[serde(default)]
    pub(super) window_number: i64,
    #[serde(default)]
    pub(super) app_name: String,
    #[serde(default)]
    pub(super) layer: i32,
    #[serde(default)]
    pub(super) is_halo_self: bool,
    #[serde(default)]
    pub(super) is_frontmost: bool,
    #[serde(default)]
    pub(super) is_system_overlay: bool,
}

#[cfg(target_os = "macos")]
pub(super) fn query_window_at_point(x: f64, y: f64) -> WindowAtPointInfo {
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

