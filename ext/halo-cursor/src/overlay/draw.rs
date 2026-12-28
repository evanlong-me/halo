use std::cell::RefCell;
use std::rc::Weak;

use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{NSColor, NSRectFill, NSView};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::NSObjectProtocol;

use crate::cg::{
    CGContextAddLineToPoint, CGContextBeginPath, CGContextFillEllipseInRect,
    CGContextMoveToPoint, CGContextRestoreGState, CGContextSaveGState,
    CGContextSetAllowsAntialiasing, CGContextSetLineCap, CGContextSetLineJoin,
    CGContextSetLineWidth, CGContextSetRGBFillColor, CGContextSetRGBStrokeColor,
    CGContextSetShouldAntialias, CGContextStrokeEllipseInRect, CGContextStrokePath,
    CGPathAddLineToPoint, CGPathCreateMutable, CGPathMoveToPoint, CGPathRelease,
    current_cg_context, kCGLineCapRound, kCGLineJoinRound,
};
use crate::controller::core::AppState;
use crate::overlay::draw_active::draw_active_stroke;
use crate::overlay::pill::{collect_screen_note_rects, draw_hint_pill_text, draw_ink_path};
use crate::types::{AnnotationStyle, TRAIL_LIFETIME, lerp_f, now_ref_sec};

pub struct CircleOverlayViewIvars {
    pub state: Weak<RefCell<AppState>>,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "HaloCircleOverlayView"]
    #[ivars = CircleOverlayViewIvars]
    pub struct HaloCircleOverlayView;

    unsafe impl NSObjectProtocol for HaloCircleOverlayView {}

    impl HaloCircleOverlayView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> Bool {
            Bool::YES
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, dirty_rect: CGRect) {
            NSColor::clearColor().set();
            NSRectFill(dirty_rect);
            let Some(state_rc) = self.ivars().state.upgrade() else {
                return;
            };
            let ctx = current_cg_context();
            if ctx.is_null() {
                return;
            }
            unsafe {
                CGContextSetAllowsAntialiasing(ctx, true);
                CGContextSetShouldAntialias(ctx, true);
            }
            let now = now_ref_sec();
            let mut st = state_rc.borrow_mut();
            let ov = &mut st.overlay;
            let dm = ov.dark_mix.clamp(0.0, 1.0);
            let ink_r = lerp_f(0.08, 0.96, dm);
            let ink_g = lerp_f(0.08, 0.96, dm);
            let ink_b = lerp_f(0.11, 0.99, dm);
            let origin = ov.screen_origin_cg;

            // 1. Subtle fading glide motion ribbon
            if ov.trail.len() >= 2 {
                unsafe {
                    CGContextSaveGState(ctx);
                    CGContextSetLineCap(ctx, kCGLineCapRound);
                    CGContextSetLineJoin(ctx, kCGLineJoinRound);
                    let cnt = ov.trail.len();
                    for i in 1..cnt {
                        let age = now - ov.trail[i].time;
                        if age < 0.0 || age >= TRAIL_LIFETIME {
                            continue;
                        }
                        let life = 1.0 - age / TRAIL_LIFETIME;
                        let frac = i as f64 / cnt as f64;
                        let alpha = life * life * frac * lerp_f(0.24, 0.30, dm);
                        if alpha < 0.008 {
                            continue;
                        }
                        let p0 = ov.trail[i - 1].pt_cg;
                        let p1 = ov.trail[i].pt_cg;
                        CGContextSetLineWidth(ctx, 0.8 + 2.6 * life * frac);
                        CGContextSetRGBStrokeColor(ctx, ink_r, ink_g, ink_b, alpha);
                        CGContextBeginPath(ctx);
                        CGContextMoveToPoint(ctx, p0.x - origin.x, p0.y - origin.y);
                        CGContextAddLineToPoint(ctx, p1.x - origin.x, p1.y - origin.y);
                        CGContextStrokePath(ctx);
                    }
                    CGContextRestoreGState(ctx);
                }
            }

            // 2. Active drag vector trail
            if ov.drag_alpha > 0.008 {
                let d0 = CGPoint::new(ov.drag_start_cg.x - origin.x, ov.drag_start_cg.y - origin.y);
                let d1 = CGPoint::new(ov.drag_end_cg.x - origin.x, ov.drag_end_cg.y - origin.y);
                let da = ov.drag_alpha;
                unsafe {
                    CGContextSaveGState(ctx);
                    CGContextSetLineCap(ctx, kCGLineCapRound);
                    CGContextSetLineWidth(ctx, 6.0);
                    CGContextSetRGBStrokeColor(ctx, 1.0, 0.42, 0.22, 0.22 * da);
                    CGContextBeginPath(ctx);
                    CGContextMoveToPoint(ctx, d0.x, d0.y);
                    CGContextAddLineToPoint(ctx, d1.x, d1.y);
                    CGContextStrokePath(ctx);
                    CGContextRestoreGState(ctx);

                    CGContextSaveGState(ctx);
                    CGContextSetLineCap(ctx, kCGLineCapRound);
                    CGContextSetLineWidth(ctx, 2.2);
                    CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.20, 0.90 * da);
                    CGContextBeginPath(ctx);
                    CGContextMoveToPoint(ctx, d0.x, d0.y);
                    CGContextAddLineToPoint(ctx, d1.x, d1.y);
                    CGContextStrokePath(ctx);
                    CGContextRestoreGState(ctx);

                    let ar = 5.5;
                    let rect = CGRect::new(CGPoint::new(d0.x - ar, d0.y - ar), CGSize::new(ar * 2.0, ar * 2.0));
                    CGContextSaveGState(ctx);
                    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.95 * da);
                    CGContextFillEllipseInRect(ctx, rect);
                    CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.20, 0.95 * da);
                    CGContextSetLineWidth(ctx, 2.0);
                    CGContextStrokeEllipseInRect(ctx, rect);
                    CGContextRestoreGState(ctx);
                }
            }

            let alpha = ov.stroke_alpha;
            let breath = 0.92 + 0.08 * ov.breath_phase.sin();

            // 3A. Committed stroke layers
            for layer in &ov.committed_strokes {
                if layer.current_alpha <= 0.005 || layer.points.is_empty() {
                    continue;
                }
                unsafe {
                    let lpath = CGPathCreateMutable();
                    let mut has_seg = false;
                    let mut prev_l = CGPoint::new(0.0, 0.0);
                    for (i, pt) in layer.points.iter().enumerate() {
                        let lp = CGPoint::new(pt.pt_cg.x - origin.x, pt.pt_cg.y - origin.y);
                        if i == 0 || pt.move_to {
                            CGPathMoveToPoint(lpath, std::ptr::null(), lp.x, lp.y);
                        } else {
                            CGPathAddLineToPoint(lpath, std::ptr::null(), lp.x, lp.y);
                            has_seg = true;
                        }
                        prev_l = lp;
                    }
                    if !has_seg && layer.points.len() == 1 {
                        CGPathAddLineToPoint(lpath, std::ptr::null(), prev_l.x + 0.5, prev_l.y + 0.5);
                    }
                    let lw = if matches!(layer.style, AnnotationStyle::Underline | AnnotationStyle::Arrow) {
                        3.1
                    } else {
                        2.85
                    };
                    draw_ink_path(
                        lpath,
                        ctx,
                        layer.ink_r,
                        layer.ink_g,
                        layer.ink_b,
                        lw,
                        layer.is_highlighter,
                        layer.current_alpha,
                        breath,
                        dm,
                    );
                    CGPathRelease(lpath);
                }
            }

            // 3B. Active stroke
            let has_active = ((ov.use_live_trace && !ov.trace_points.is_empty())
                || (!ov.use_live_trace && ov.draw_progress > 0.005))
                && alpha > 0.005;
            if has_active {
                draw_active_stroke(ov, ctx, alpha, breath, dm);
            }

            // 3C. Screen notes occupy rects for collision-free hint pills
            let mut occupied: Vec<CGRect> = Vec::new();
            collect_screen_note_rects(ov, &mut occupied);

            // 3D. Top-layer hint pills
            let committed_pills: Vec<_> = ov
                .committed_strokes
                .iter()
                .filter(|l| !l.hint_label.is_empty() && l.current_alpha > 0.01)
                .map(|l| {
                    (
                        l.hint_label.clone(),
                        l.style,
                        l.center_cg,
                        l.rx,
                        l.ry,
                        l.has_arrow_tail,
                        l.arrow_tail_cg,
                        l.stroke_seed,
                        l.ink_r,
                        l.ink_g,
                        l.ink_b,
                        l.current_alpha,
                        l.hint_fade_offset_y,
                    )
                })
                .collect();
            for p in committed_pills {
                draw_hint_pill_text(
                    ov, &p.0, ctx, p.1, p.2, p.3, p.4, p.5, p.6, p.7, p.8, p.9, p.10, p.11, p.12,
                    &mut occupied,
                );
            }
            if has_active && !ov.hint_label.is_empty() && ov.hint_alpha > 0.01 {
                let has_tail = ov.annotation_style == AnnotationStyle::Arrow
                    && ov.use_live_trace
                    && ov.trace_points.len() >= 2;
                let tail_cg = if has_tail {
                    ov.trace_points[0].pt_cg
                } else {
                    CGPoint::new(0.0, 0.0)
                };
                let label = ov.hint_label.clone();
                draw_hint_pill_text(
                    ov,
                    &label,
                    ctx,
                    ov.annotation_style,
                    ov.center_cg,
                    ov.rx,
                    ov.ry,
                    has_tail,
                    tail_cg,
                    ov.stroke_seed,
                    ov.active_ink_r,
                    ov.active_ink_g,
                    ov.active_ink_b,
                    ov.hint_alpha,
                    ov.hint_offset_y,
                    &mut occupied,
                );
            }
        }
    }
);

impl HaloCircleOverlayView {
    pub fn new(mtm: MainThreadMarker, frame: CGRect, state: Weak<RefCell<AppState>>) -> Retained<Self> {
        let this = mtm.alloc::<Self>().set_ivars(CircleOverlayViewIvars { state });
        unsafe { msg_send![super(this), initWithFrame: frame] }
    }
}
