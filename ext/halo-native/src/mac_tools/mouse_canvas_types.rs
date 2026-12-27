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
use super::mouse_canvas::plan_canvas_sketch_strokes_ex;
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
