use std::f64::consts::PI;

use objc2_core_foundation::{CGPoint, CGRect, CGSize};

use crate::cg::{
    CGContextAddPath, CGContextFillEllipseInRect, CGContextRestoreGState, CGContextSaveGState,
    CGContextSetLineCap, CGContextSetLineJoin, CGContextSetLineWidth, CGContextSetRGBFillColor,
    CGContextSetRGBStrokeColor, CGContextStrokePath, CGPathAddLineToPoint, CGPathCreateMutable,
    CGPathIsEmpty, CGPathMoveToPoint, CGPathRelease, kCGLineCapRound, kCGLineJoinRound,
};
use crate::geometry::{compute_arrow_geom, hand_drawn_box_point, hand_drawn_point, quad_bezier};
use crate::overlay::pill::draw_ink_path;
use crate::types::{AnnotationStyle, lerp_f};

pub fn draw_active_stroke(
    ov: &crate::overlay::state::OverlayState,
    ctx: crate::cg::CGContextRef,
    alpha: f64,
    breath: f64,
    dm: f64,
) {
    let origin = ov.screen_origin_cg;
    let local_c = CGPoint::new(ov.center_cg.x - origin.x, ov.center_cg.y - origin.y);
    let prog = ov.draw_progress.clamp(0.0, 1.0);
    let seed = ov.stroke_seed;
    let mut live_tip = CGPoint::new(0.0, 0.0);
    let mut has_tip = false;

    unsafe {
        let path = CGPathCreateMutable();
        let mut accent_path = std::ptr::null_mut();

        if ov.use_live_trace {
            let mut has_seg = false;
            let mut prev_l = CGPoint::new(0.0, 0.0);
            for (i, pt) in ov.trace_points.iter().enumerate() {
                let lp = CGPoint::new(pt.pt_cg.x - origin.x, pt.pt_cg.y - origin.y);
                if i == 0 || pt.move_to {
                    CGPathMoveToPoint(path, std::ptr::null(), lp.x, lp.y);
                } else {
                    CGPathAddLineToPoint(path, std::ptr::null(), lp.x, lp.y);
                    has_seg = true;
                }
                prev_l = lp;
                live_tip = lp;
                has_tip = true;
            }
            if !has_seg && ov.trace_points.len() == 1 {
                CGPathAddLineToPoint(path, std::ptr::null(), prev_l.x + 0.5, prev_l.y + 0.5);
            }
        } else {
            match ov.annotation_style {
                AnnotationStyle::Underline => {
                    let base_y = (local_c.y + ov.ry.min(34.0) + 5.0).min(ov.view_size.height - 16.0);
                    let x0 = local_c.x - ov.rx;
                    let x1 = local_c.x + ov.rx;
                    let main_prog = (prog / 0.78).min(1.0);
                    let steps = 56;
                    let max_step = (main_prog * steps as f64).ceil() as usize;
                    if max_step >= 1 {
                        for i in 0..=max_step {
                            let t = (i as f64 / steps as f64).min(main_prog);
                            let px = lerp_f(x0, x1, t);
                            let py = base_y - 2.4 * (t * PI).sin() + 1.5 * (t * PI * 2.8 + seed).sin();
                            if i == 0 {
                                CGPathMoveToPoint(path, std::ptr::null(), px, py);
                            } else {
                                CGPathAddLineToPoint(path, std::ptr::null(), px, py);
                            }
                        }
                    }
                    if prog > 0.74 {
                        let sub_prog = ((prog - 0.74) / 0.26).min(1.0);
                        accent_path = CGPathCreateMutable();
                        let ax0 = lerp_f(x0, x1, 0.22);
                        let ax1 = lerp_f(x0, x1, 0.84);
                        let sub_steps = 24;
                        let sub_max = (sub_prog * sub_steps as f64).ceil() as usize;
                        for i in 0..=sub_max {
                            let t = (i as f64 / sub_steps as f64).min(sub_prog);
                            let px = lerp_f(ax0, ax1, t);
                            let py = base_y + 6.5 - 1.4 * (t * PI).sin() + 0.8 * (t * PI * 2.0 + seed).cos();
                            if i == 0 {
                                CGPathMoveToPoint(accent_path, std::ptr::null(), px, py);
                            } else {
                                CGPathAddLineToPoint(accent_path, std::ptr::null(), px, py);
                            }
                        }
                    }
                }
                AnnotationStyle::Box => {
                    let steps = 128;
                    let max_step = (prog * steps as f64).ceil() as usize;
                    if max_step >= 2 {
                        let p0 = hand_drawn_box_point(local_c, ov.rx, ov.ry, 0.0, seed);
                        CGPathMoveToPoint(path, std::ptr::null(), p0.x, p0.y);
                        for i in 1..=max_step {
                            let t = (i as f64 / steps as f64).min(prog);
                            let p = hand_drawn_box_point(local_c, ov.rx, ov.ry, t, seed);
                            CGPathAddLineToPoint(path, std::ptr::null(), p.x, p.y);
                        }
                    }
                }
                AnnotationStyle::Arrow => {
                    let g = compute_arrow_geom(local_c, ov.rx, ov.ry, ov.view_size, seed);
                    let shaft_prog = (prog / 0.72).min(1.0);
                    let steps = 44;
                    let max_step = (shaft_prog * steps as f64).ceil() as usize;
                    if max_step >= 1 {
                        for i in 0..=max_step {
                            let t = (i as f64 / steps as f64).min(shaft_prog);
                            let p = quad_bezier(g.tail, g.ctrl, g.tip, t);
                            if i == 0 {
                                CGPathMoveToPoint(path, std::ptr::null(), p.x, p.y);
                            } else {
                                CGPathAddLineToPoint(path, std::ptr::null(), p.x, p.y);
                            }
                        }
                    }
                    if prog > 0.70 {
                        let head_prog = ((prog - 0.70) / 0.30).min(1.0);
                        let angle = (g.tip.y - g.ctrl.y).atan2(g.tip.x - g.ctrl.x);
                        let head_len = 15.5;
                        let p1 = (head_prog * 2.0).min(1.0);
                        let w1 = angle + PI - 0.48;
                        CGPathMoveToPoint(path, std::ptr::null(), g.tip.x, g.tip.y);
                        CGPathAddLineToPoint(
                            path,
                            std::ptr::null(),
                            g.tip.x + w1.cos() * head_len * p1,
                            g.tip.y + w1.sin() * head_len * p1,
                        );
                        if head_prog > 0.48 {
                            let p2 = ((head_prog - 0.48) / 0.52).min(1.0);
                            let w2 = angle + PI + 0.48;
                            CGPathMoveToPoint(path, std::ptr::null(), g.tip.x, g.tip.y);
                            CGPathAddLineToPoint(
                                path,
                                std::ptr::null(),
                                g.tip.x + w2.cos() * head_len * p2,
                                g.tip.y + w2.sin() * head_len * p2,
                            );
                        }
                    }
                }
                AnnotationStyle::Bracket => {
                    draw_bracket_path(path, local_c, ov.rx, ov.ry, prog, seed);
                }
                AnnotationStyle::Circle => {
                    let steps = 128;
                    let max_step = (prog * steps as f64).ceil() as usize;
                    if max_step >= 2 {
                        let p0 = hand_drawn_point(local_c, ov.rx, ov.ry, 0.0, seed);
                        CGPathMoveToPoint(path, std::ptr::null(), p0.x, p0.y);
                        for i in 1..=max_step {
                            let t = (i as f64 / steps as f64).min(prog);
                            let p = hand_drawn_point(local_c, ov.rx, ov.ry, t, seed);
                            CGPathAddLineToPoint(path, std::ptr::null(), p.x, p.y);
                        }
                    }
                }
            }
        }

        if !CGPathIsEmpty(path) {
            let lw = if matches!(ov.annotation_style, AnnotationStyle::Underline | AnnotationStyle::Arrow) {
                3.1
            } else {
                2.85
            };
            draw_ink_path(
                path,
                ctx,
                ov.active_ink_r,
                ov.active_ink_g,
                ov.active_ink_b,
                lw,
                ov.active_is_highlighter,
                alpha,
                breath,
                dm,
            );
            if !accent_path.is_null() && !CGPathIsEmpty(accent_path) {
                CGContextSaveGState(ctx);
                CGContextAddPath(ctx, accent_path);
                CGContextSetLineCap(ctx, kCGLineCapRound);
                CGContextSetLineJoin(ctx, kCGLineJoinRound);
                CGContextSetLineWidth(ctx, 2.0);
                CGContextSetRGBStrokeColor(
                    ctx,
                    ov.active_ink_r,
                    ov.active_ink_g,
                    ov.active_ink_b,
                    0.78 * alpha * breath,
                );
                CGContextStrokePath(ctx);
                CGContextRestoreGState(ctx);
            }
            if ov.drawing_live && has_tip {
                let nib_r = if ov.active_is_highlighter { 9.0 } else { 5.2 };
                CGContextSaveGState(ctx);
                CGContextSetRGBFillColor(
                    ctx,
                    ov.active_ink_r,
                    ov.active_ink_g,
                    ov.active_ink_b,
                    0.34 * alpha,
                );
                CGContextFillEllipseInRect(
                    ctx,
                    CGRect::new(
                        CGPoint::new(live_tip.x - nib_r * 1.9, live_tip.y - nib_r * 1.9),
                        CGSize::new(nib_r * 3.8, nib_r * 3.8),
                    ),
                );
                CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.96 * alpha);
                CGContextFillEllipseInRect(
                    ctx,
                    CGRect::new(
                        CGPoint::new(live_tip.x - nib_r * 0.55, live_tip.y - nib_r * 0.55),
                        CGSize::new(nib_r * 1.1, nib_r * 1.1),
                    ),
                );
                CGContextRestoreGState(ctx);
            }
        }
        CGPathRelease(path);
        if !accent_path.is_null() {
            CGPathRelease(accent_path);
        }
    }
}

unsafe fn draw_bracket_path(
    path: crate::cg::CGMutablePathRef,
    local_c: CGPoint,
    rx: f64,
    ry: f64,
    prog: f64,
    seed: f64,
) {
    let x0 = local_c.x - rx;
    let x1 = local_c.x + rx;
    let y0 = local_c.y - ry;
    let y1 = local_c.y + ry;
    let serif = (rx * 0.28).clamp(10.0, 18.0);
    let steps = 32;
    let lp = (prog / 0.52).min(1.0);
    let l_max = (lp * steps as f64).ceil() as usize;
    unsafe {
        for i in 0..=l_max {
            let t = (i as f64 / steps as f64).min(lp);
            let p = if t < 0.16 {
                let u = t / 0.16;
                CGPoint::new(lerp_f(x0 + serif, x0, u), y0 + (u * PI).sin())
            } else if t < 0.84 {
                let u = (t - 0.16) / 0.68;
                CGPoint::new(
                    x0 - 3.2 * (u * PI).sin() + (u * PI * 3.0 + seed).sin(),
                    lerp_f(y0, y1, u),
                )
            } else {
                let u = (t - 0.84) / 0.16;
                CGPoint::new(lerp_f(x0, x0 + serif, u), y1 - (u * PI).sin())
            };
            if i == 0 {
                CGPathMoveToPoint(path, std::ptr::null(), p.x, p.y);
            } else {
                CGPathAddLineToPoint(path, std::ptr::null(), p.x, p.y);
            }
        }
        if prog > 0.48 {
            let rp = ((prog - 0.48) / 0.52).min(1.0);
            let r_max = (rp * steps as f64).ceil() as usize;
            for i in 0..=r_max {
                let t = (i as f64 / steps as f64).min(rp);
                let p = if t < 0.16 {
                    let u = t / 0.16;
                    CGPoint::new(lerp_f(x1 - serif, x1, u), y0 + (u * PI).sin())
                } else if t < 0.84 {
                    let u = (t - 0.16) / 0.68;
                    CGPoint::new(
                        x1 + 3.2 * (u * PI).sin() + (u * PI * 3.0 + seed).cos(),
                        lerp_f(y0, y1, u),
                    )
                } else {
                    let u = (t - 0.84) / 0.16;
                    CGPoint::new(lerp_f(x1, x1 - serif, u), y1 - (u * PI).sin())
                };
                if i == 0 {
                    CGPathMoveToPoint(path, std::ptr::null(), p.x, p.y);
                } else {
                    CGPathAddLineToPoint(path, std::ptr::null(), p.x, p.y);
                }
            }
        }
    }
}
