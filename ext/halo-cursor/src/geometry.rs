use std::f64::consts::PI;

use objc2_core_foundation::{CGPoint, CGSize};

use crate::types::{AnnotationStyle, ArrowGeom, lerp_f};

/// Organic hand-drawn closed ellipse parametric point in CG top-left coordinates.
/// `t` in `[0, 1]` sweeps 1.07 full turns (natural hand-drawn pen overlap at closure).
pub fn hand_drawn_point(center: CGPoint, rx: f64, ry: f64, t: f64, seed: f64) -> CGPoint {
    let start_angle = -0.72 + 0.35 * seed.sin();
    let theta = start_angle + t * (PI * 2.0 * 1.07);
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
    CGPoint::new(
        center.x + theta.cos() * rx * r_scale,
        center.y + theta.sin() * ry * r_scale,
    )
}

pub fn resolve_annotation_style(
    style_str: Option<&str>,
    local_center: CGPoint,
    rx: f64,
    ry: f64,
    view_size: CGSize,
    cmd: &str,
) -> AnnotationStyle {
    let norm = style_str
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    match norm.as_str() {
        "circle" | "ellipse" => return AnnotationStyle::Circle,
        "underline" | "line" => return AnnotationStyle::Underline,
        "box" | "rect" | "frame" => return AnnotationStyle::Box,
        "arrow" | "pointer" => return AnnotationStyle::Arrow,
        "bracket" | "brace" => return AnnotationStyle::Bracket,
        _ => {}
    }

    let safe_rx = rx.max(1.0);
    let safe_ry = ry.max(1.0);
    let aspect = safe_rx / safe_ry;
    let inv_aspect = safe_ry / safe_rx;

    if aspect >= 2.65 && rx >= 90.0 && ry <= 52.0 {
        return AnnotationStyle::Underline;
    }
    if inv_aspect >= 2.05 && ry >= 72.0 {
        return AnnotationStyle::Bracket;
    }
    if rx >= 104.0 && ry >= 66.0 {
        return AnnotationStyle::Box;
    }

    let near_edge = local_center.x < rx + 18.0
        || local_center.x > view_size.width - rx - 18.0
        || local_center.y < ry + 18.0
        || local_center.y > view_size.height - ry - 18.0;
    if (cmd == "point" && rx <= 56.0 && ry <= 38.0) || (rx <= 34.0 && ry <= 30.0) || near_edge {
        return AnnotationStyle::Arrow;
    }
    AnnotationStyle::Circle
}

pub fn compute_arrow_geom(
    center: CGPoint,
    rx: f64,
    ry: f64,
    view_size: CGSize,
    seed: f64,
) -> ArrowGeom {
    let mut dir_x: f64 = if center.x > view_size.width * 0.62 {
        -1.0
    } else if center.x < view_size.width * 0.30 {
        1.0
    } else {
        -0.82
    };
    let mut dir_y: f64 = if center.y < view_size.height * 0.28 {
        0.85
    } else if center.y > view_size.height * 0.78 {
        -0.85
    } else {
        0.62
    };
    let mut len = dir_x.hypot(dir_y);
    if len < 0.001 {
        dir_x = -0.8;
        dir_y = 0.6;
        len = 1.0;
    }
    dir_x /= len;
    dir_y /= len;

    let gap = (rx.min(ry) * 0.52).clamp(14.0, 34.0);
    let shaft_len = 84.0 + 12.0 * seed.sin();
    let tip = CGPoint::new(center.x + dir_x * gap, center.y + dir_y * gap);
    let tail = CGPoint::new(
        (tip.x + dir_x * shaft_len).clamp(24.0, (view_size.width - 24.0).max(24.0)),
        (tip.y + dir_y * shaft_len).clamp(24.0, (view_size.height - 24.0).max(24.0)),
    );
    let vx = tip.x - tail.x;
    let vy = tip.y - tail.y;
    let seg_len = vx.hypot(vy);
    let (perp_x, perp_y) = if seg_len > 1.0 {
        (-vy / seg_len, vx / seg_len)
    } else {
        (0.0, -1.0)
    };
    let bend_sign = if dir_x < 0.0 { -1.0 } else { 1.0 };
    let bend = (seg_len * 0.26).min(28.0) * bend_sign;
    let ctrl = CGPoint::new(
        (tail.x + tip.x) * 0.5 + perp_x * bend,
        (tail.y + tip.y) * 0.5 + perp_y * bend,
    );
    ArrowGeom { tail, ctrl, tip }
}

#[inline]
pub fn quad_bezier(p0: CGPoint, p1: CGPoint, p2: CGPoint, t: f64) -> CGPoint {
    let u = 1.0 - t;
    CGPoint::new(
        u * u * p0.x + 2.0 * u * t * p1.x + t * t * p2.x,
        u * u * p0.y + 2.0 * u * t * p1.y + t * t * p2.y,
    )
}

/// Hand-drawn rounded box point for `u` in `[0, 1]` tracing top -> right -> bottom -> left.
pub fn hand_drawn_box_point(center: CGPoint, rx: f64, ry: f64, u: f64, seed: f64) -> CGPoint {
    let x0 = center.x - rx;
    let x1 = center.x + rx;
    let y0 = center.y - ry;
    let y1 = center.y + ry;
    let cr = 14.0_f64.min(rx.min(ry) * 0.34);
    let w = ((x1 - x0) - 2.0 * cr).max(4.0);
    let h = ((y1 - y0) - 2.0 * cr).max(4.0);
    let arc = PI * 0.5 * cr;
    let perim = 2.0 * (w + h) + 4.0 * arc;
    let mut s = (u * perim * 1.03) % perim;

    let pt = if s < w {
        CGPoint::new(x0 + cr + s, y0)
    } else {
        s -= w;
        if s < arc {
            let a = -PI * 0.5 + (s / arc.max(0.01)) * (PI * 0.5);
            CGPoint::new(x1 - cr + a.cos() * cr, y0 + cr + a.sin() * cr)
        } else {
            s -= arc;
            if s < h {
                CGPoint::new(x1, y0 + cr + s)
            } else {
                s -= h;
                if s < arc {
                    let a = (s / arc.max(0.01)) * (PI * 0.5);
                    CGPoint::new(x1 - cr + a.cos() * cr, y1 - cr + a.sin() * cr)
                } else {
                    s -= arc;
                    if s < w {
                        CGPoint::new(x1 - cr - s, y1)
                    } else {
                        s -= w;
                        if s < arc {
                            let a = PI * 0.5 + (s / arc.max(0.01)) * (PI * 0.5);
                            CGPoint::new(x0 + cr + a.cos() * cr, y1 - cr + a.sin() * cr)
                        } else {
                            s -= arc;
                            if s < h {
                                CGPoint::new(x0, y1 - cr - s)
                            } else {
                                s -= h;
                                let a = PI + (s / arc.max(0.01)) * (PI * 0.5);
                                CGPoint::new(x0 + cr + a.cos() * cr, y0 + cr + a.sin() * cr)
                            }
                        }
                    }
                }
            }
        }
    };
    let wob_x = 1.6 * (u * PI * 6.0 + seed).sin();
    let wob_y = 1.6 * (u * PI * 5.0 - seed * 0.8).cos();
    CGPoint::new(pt.x + wob_x, pt.y + wob_y)
}

pub fn resolve_ink_color(color_str: Option<&str>, dark_mix: f64) -> (f64, f64, f64) {
    let c = color_str
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    match c.as_str() {
        "amber" | "yellow" | "gold" => (0.96, 0.66, 0.08),
        "emerald" | "green" => (0.14, 0.75, 0.48),
        "sky" | "blue" | "cyan" => (0.18, 0.56, 0.98),
        "rose" | "red" | "pink" => (0.94, 0.25, 0.38),
        "violet" | "purple" => (0.58, 0.38, 0.96),
        "ink" | "white" | "black" => (
            lerp_f(0.14, 0.95, dark_mix),
            lerp_f(0.15, 0.96, dark_mix),
            lerp_f(0.18, 0.98, dark_mix),
        ),
        _ => (1.0, 0.38, 0.20),
    }
}
