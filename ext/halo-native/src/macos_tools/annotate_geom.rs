#![allow(unused_imports)]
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
use super::annotate_plan::plan_annotation_strokes_ex;
use super::mouse_math::*;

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

pub(super) fn hand_drawn_circle_pt(cx: f64, cy: f64, rx: f64, ry: f64, t: f64, seed: f64) -> (f64, f64) {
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

pub(super) fn hand_drawn_box_pt(cx: f64, cy: f64, rx: f64, ry: f64, u: f64, seed: f64) -> (f64, f64) {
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

pub(super) fn quad_bezier_pt(p0: (f64, f64), p1: (f64, f64), p2: (f64, f64), t: f64) -> (f64, f64) {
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
