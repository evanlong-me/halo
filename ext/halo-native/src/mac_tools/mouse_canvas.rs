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

pub(super) fn eval_centripetal_catmull_rom(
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

pub(super) fn resolve_weight_profile(weight_opt: Option<&str>) -> (&'static str, f64, f64, u64, u64) {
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

