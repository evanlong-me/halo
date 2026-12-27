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

