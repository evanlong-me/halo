use objc2::msg_send;
use objc2::runtime::AnyObject;
use objc2_app_kit::{NSColor, NSFont, NSFontWeightMedium};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{NSDictionary, NSString};

use crate::cg::{
    CGContextAddPath, CGContextFillPath, CGContextRestoreGState, CGContextSaveGState,
    CGContextSetLineCap, CGContextSetLineJoin, CGContextSetLineWidth, CGContextSetRGBFillColor,
    CGContextSetRGBStrokeColor, CGContextSetShadowWithColor, CGContextStrokePath, CGContextRef,
    CGPathCreateWithRoundedRect, CGPathIsEmpty, CGPathRef, CGPathRelease, kCGLineCapRound,
    kCGLineJoinRound, rect_inset, rect_intersection, rect_is_empty, rect_union, rect_zero,
};
use crate::geometry::compute_arrow_geom;
use crate::overlay::state::OverlayState;
use crate::types::{AnnotationStyle, lerp_f};

#[allow(clippy::too_many_arguments)]
pub fn resolve_pill_rect(
    ov: &OverlayState,
    style: AnnotationStyle,
    center_cg: CGPoint,
    rx: f64,
    ry: f64,
    has_arrow_tail: bool,
    arrow_tail_cg: CGPoint,
    seed: f64,
    pill_w: f64,
    pill_h: f64,
    float_offset_y: f64,
    occupied: Option<&mut Vec<CGRect>>,
) -> CGRect {
    let view_w = ov.view_size.width;
    let view_h = ov.view_size.height;
    let local_center = CGPoint::new(
        center_cg.x - ov.screen_origin_cg.x,
        center_cg.y - ov.screen_origin_cg.y,
    );
    let mut candidates: Vec<CGRect> = Vec::with_capacity(14);
    let mut add_cand = |raw_x: f64, raw_y: f64| {
        if candidates.len() >= 14 {
            return;
        }
        let cx = raw_x.clamp(12.0, (view_w - pill_w - 12.0).max(12.0));
        let cy = (raw_y + float_offset_y).clamp(12.0, (view_h - pill_h - 12.0).max(12.0));
        candidates.push(CGRect::new(CGPoint::new(cx, cy), CGSize::new(pill_w, pill_h)));
    };

    match style {
        AnnotationStyle::Underline => {
            let base_y = (local_center.y + ry.min(34.0) + 5.0).min(view_h - 16.0);
            let below_y = base_y + 13.0;
            let above_y = local_center.y - ry - pill_h - 10.0;
            if below_y + pill_h + 10.0 <= view_h {
                add_cand(local_center.x - pill_w * 0.5, below_y);
                add_cand(local_center.x - pill_w * 0.5, above_y);
            } else {
                add_cand(local_center.x - pill_w * 0.5, above_y);
                add_cand(local_center.x - pill_w * 0.5, below_y);
            }
            add_cand(local_center.x + rx + 12.0, local_center.y - pill_h * 0.5);
            add_cand(local_center.x - rx - 12.0 - pill_w, local_center.y - pill_h * 0.5);
        }
        AnnotationStyle::Arrow => {
            let (arrow_tail, arrow_tip) = if has_arrow_tail {
                (
                    CGPoint::new(
                        arrow_tail_cg.x - ov.screen_origin_cg.x,
                        arrow_tail_cg.y - ov.screen_origin_cg.y,
                    ),
                    local_center,
                )
            } else {
                let g = compute_arrow_geom(local_center, rx, ry, ov.view_size, seed);
                (g.tail, g.tip)
            };
            let tail_is_left = arrow_tail.x <= arrow_tip.x;
            let primary_x = if tail_is_left {
                arrow_tail.x - pill_w - 10.0
            } else {
                arrow_tail.x + 10.0
            };
            let alt_x = if tail_is_left {
                arrow_tail.x + 10.0
            } else {
                arrow_tail.x - pill_w - 10.0
            };
            if primary_x >= 12.0 && primary_x + pill_w <= view_w - 12.0 {
                add_cand(primary_x, arrow_tail.y - pill_h * 0.5);
            }
            add_cand(arrow_tail.x - pill_w * 0.5, arrow_tail.y - pill_h - 10.0);
            add_cand(arrow_tail.x - pill_w * 0.5, arrow_tail.y + 12.0);
            add_cand(alt_x, arrow_tail.y - pill_h * 0.5);
        }
        _ => {
            let right_x = local_center.x + rx + 14.0;
            let left_x = local_center.x - rx - 14.0 - pill_w;
            if right_x + pill_w + 12.0 <= view_w {
                add_cand(right_x, local_center.y - pill_h * 0.5);
                add_cand(left_x, local_center.y - pill_h * 0.5);
            } else {
                add_cand(left_x, local_center.y - pill_h * 0.5);
                add_cand(right_x, local_center.y - pill_h * 0.5);
            }
            add_cand(local_center.x - pill_w * 0.5, local_center.y - ry - pill_h - 12.0);
            add_cand(local_center.x - pill_w * 0.5, local_center.y + ry + 12.0);
        }
    }

    if let Some(base) = candidates.first().copied() {
        let base_y = base.origin.y - float_offset_y;
        let step = pill_h + 8.0;
        for k in 1..=4 {
            for sign in [1.0_f64, -1.0_f64] {
                if candidates.len() >= 14 {
                    break;
                }
                let cx = base.origin.x.clamp(12.0, (view_w - pill_w - 12.0).max(12.0));
                let cy = (base_y + sign * step * k as f64 + float_offset_y)
                    .clamp(12.0, (view_h - pill_h - 12.0).max(12.0));
                candidates.push(CGRect::new(CGPoint::new(cx, cy), CGSize::new(pill_w, pill_h)));
            }
        }
    }

    let mut best_rect = candidates
        .first()
        .copied()
        .unwrap_or_else(|| CGRect::new(CGPoint::new(12.0, 12.0), CGSize::new(pill_w, pill_h)));
    let mut best_overlap = 1e12_f64;
    if let Some(ref occ) = occupied {
        for &cand in &candidates {
            let padded = rect_inset(cand, -4.0, -4.0);
            let mut overlap_area = 0.0;
            for &other in occ.iter() {
                let inter = rect_intersection(padded, other);
                if !rect_is_empty(inter) {
                    overlap_area += inter.size.width * inter.size.height;
                }
            }
            if overlap_area <= 0.01 {
                best_rect = cand;
                break;
            }
            if overlap_area < best_overlap {
                best_overlap = overlap_area;
                best_rect = cand;
            }
        }
    }
    if let Some(occ) = occupied {
        occ.push(best_rect);
    }
    best_rect
}

pub fn compute_hint_pill_rect(ov: &OverlayState, pill_w: f64, pill_h: f64) -> CGRect {
    let has_tail = ov.annotation_style == AnnotationStyle::Arrow
        && ov.use_live_trace
        && ov.trace_points.len() >= 2;
    let tail_cg = if has_tail {
        ov.trace_points[0].pt_cg
    } else {
        CGPoint::new(0.0, 0.0)
    };
    resolve_pill_rect(
        ov,
        ov.annotation_style,
        ov.center_cg,
        ov.rx,
        ov.ry,
        has_arrow_tail_flag(has_tail),
        tail_cg,
        ov.stroke_seed,
        pill_w,
        pill_h,
        ov.hint_offset_y,
        None,
    )
}

#[inline]
fn has_arrow_tail_flag(v: bool) -> bool {
    v
}

#[allow(clippy::too_many_arguments)]
pub fn draw_hint_pill_text(
    ov: &OverlayState,
    text: &str,
    ctx: CGContextRef,
    style: AnnotationStyle,
    center_cg: CGPoint,
    rx: f64,
    ry: f64,
    has_arrow_tail: bool,
    arrow_tail_cg: CGPoint,
    seed: f64,
    ink_r: f64,
    ink_g: f64,
    ink_b: f64,
    ha: f64,
    float_offset_y: f64,
    occupied: &mut Vec<CGRect>,
) {
    if text.is_empty() || ha <= 0.01 {
        return;
    }
    let font_name = NSString::from_str("Maple Mono NF CN");
    let font = NSFont::fontWithName_size(&font_name, 12.5)
        .unwrap_or_else(|| unsafe { NSFont::systemFontOfSize_weight(12.5, NSFontWeightMedium) });
    let is_neutral = (ink_r - ink_g).abs() < 0.06 && (ink_g - ink_b).abs() < 0.06;
    let fill_r = if is_neutral { 0.09 } else { ink_r };
    let fill_g = if is_neutral { 0.10 } else { ink_g };
    let fill_b = if is_neutral { 0.13 } else { ink_b };
    let fill_a = (if is_neutral { 0.90 } else { 0.94 }) * ha;
    let lum = 0.299 * fill_r + 0.587 * fill_g + 0.114 * fill_b;
    let text_color = if lum > 0.62 {
        NSColor::colorWithCalibratedRed_green_blue_alpha(0.08, 0.09, 0.11, 0.96 * ha)
    } else {
        NSColor::colorWithCalibratedRed_green_blue_alpha(1.0, 1.0, 1.0, 0.98 * ha)
    };
    let ns_text = NSString::from_str(text);
    let attrs = unsafe {
        let keys: [&NSString; 2] = [
            objc2_app_kit::NSFontAttributeName,
            objc2_app_kit::NSForegroundColorAttributeName,
        ];
        let vals: [&AnyObject; 2] = [
            &*(&*font as *const NSFont as *const AnyObject),
            &*(&*text_color as *const NSColor as *const AnyObject),
        ];
        let mut key_ptrs: [std::ptr::NonNull<objc2::runtime::ProtocolObject<dyn objc2_foundation::NSCopying>>; 2] = [
            std::ptr::NonNull::new_unchecked(keys[0] as *const NSString as *mut _),
            std::ptr::NonNull::new_unchecked(keys[1] as *const NSString as *mut _),
        ];
        let mut val_ptrs: [std::ptr::NonNull<AnyObject>; 2] = [
            std::ptr::NonNull::new_unchecked(vals[0] as *const AnyObject as *mut _),
            std::ptr::NonNull::new_unchecked(vals[1] as *const AnyObject as *mut _),
        ];
        NSDictionary::<NSString, AnyObject>::dictionaryWithObjects_forKeys_count(
            val_ptrs.as_mut_ptr(),
            key_ptrs.as_mut_ptr(),
            2,
        )
    };
    let text_sz: CGSize = unsafe { msg_send![&*ns_text, sizeWithAttributes: &*attrs] };
    let pad_x = 11.0;
    let pill_w = (text_sz.width + pad_x * 2.0).min(280.0);
    let pill_h = 26.0;
    let pill_rect = resolve_pill_rect(
        ov,
        style,
        center_cg,
        rx,
        ry,
        has_arrow_tail,
        arrow_tail_cg,
        seed,
        pill_w,
        pill_h,
        float_offset_y,
        Some(occupied),
    );
    let shadow_ns = NSColor::colorWithCalibratedRed_green_blue_alpha(0.0, 0.0, 0.0, 0.20 * ha);
    unsafe {
        let shadow_cg: *const std::ffi::c_void = msg_send![&*shadow_ns, CGColor];
        let pill = CGPathCreateWithRoundedRect(pill_rect, 8.0, 8.0, std::ptr::null());
        CGContextSaveGState(ctx);
        CGContextSetShadowWithColor(ctx, CGSize::new(0.0, -2.0), 8.0, shadow_cg);
        CGContextAddPath(ctx, pill);
        CGContextSetRGBFillColor(ctx, fill_r, fill_g, fill_b, fill_a);
        CGContextFillPath(ctx);
        CGContextRestoreGState(ctx);

        CGContextSaveGState(ctx);
        CGContextAddPath(ctx, pill);
        let rim_a = (if is_neutral { 0.16 } else { 0.24 }) * ha;
        CGContextSetRGBStrokeColor(ctx, 1.0, 1.0, 1.0, rim_a);
        CGContextSetLineWidth(ctx, 0.9);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);
        CGPathRelease(pill);

        let text_rect = CGRect::new(
            CGPoint::new(pill_rect.origin.x + pad_x, pill_rect.origin.y + 4.5),
            CGSize::new(pill_w - pad_x * 2.0, pill_h - 6.0),
        );
        let _: () = msg_send![&*ns_text, drawInRect: text_rect, withAttributes: &*attrs];
    }
}

pub fn compute_active_dirty_rect(ov: &OverlayState) -> CGRect {
    let bounds = CGRect::new(CGPoint::new(0.0, 0.0), ov.view_size);
    if !ov.committed_strokes.is_empty() || !ov.screen_notes.is_empty() {
        return bounds;
    }
    let mut r = rect_zero();
    if ov.trail.len() >= 2 {
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (1e9_f64, 1e9_f64, -1e9_f64, -1e9_f64);
        for s in &ov.trail {
            let lx = s.pt_cg.x - ov.screen_origin_cg.x;
            let ly = s.pt_cg.y - ov.screen_origin_cg.y;
            min_x = min_x.min(lx);
            min_y = min_y.min(ly);
            max_x = max_x.max(lx);
            max_y = max_y.max(ly);
        }
        r = rect_union(
            r,
            CGRect::new(
                CGPoint::new(min_x - 10.0, min_y - 10.0),
                CGSize::new((max_x - min_x) + 20.0, (max_y - min_y) + 20.0),
            ),
        );
    }
    if ov.drag_alpha > 0.005 {
        let x0 = ov.drag_start_cg.x - ov.screen_origin_cg.x;
        let y0 = ov.drag_start_cg.y - ov.screen_origin_cg.y;
        let x1 = ov.drag_end_cg.x - ov.screen_origin_cg.x;
        let y1 = ov.drag_end_cg.y - ov.screen_origin_cg.y;
        let min_x = x0.min(x1) - 16.0;
        let min_y = y0.min(y1) - 16.0;
        r = rect_union(
            r,
            CGRect::new(
                CGPoint::new(min_x, min_y),
                CGSize::new((x0.max(x1) + 16.0) - min_x, (y0.max(y1) + 16.0) - min_y),
            ),
        );
    }
    if ov.use_live_trace && !ov.trace_points.is_empty() && ov.stroke_alpha > 0.005 {
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (1e9_f64, 1e9_f64, -1e9_f64, -1e9_f64);
        for p in &ov.trace_points {
            let lx = p.pt_cg.x - ov.screen_origin_cg.x;
            let ly = p.pt_cg.y - ov.screen_origin_cg.y;
            min_x = min_x.min(lx);
            min_y = min_y.min(ly);
            max_x = max_x.max(lx);
            max_y = max_y.max(ly);
        }
        r = rect_union(
            r,
            CGRect::new(
                CGPoint::new(min_x - 28.0, min_y - 28.0),
                CGSize::new((max_x - min_x) + 56.0, (max_y - min_y) + 56.0),
            ),
        );
        if !ov.hint_label.is_empty() && ov.hint_alpha > 0.005 {
            let pr = compute_hint_pill_rect(ov, 286.0, 34.0);
            r = rect_union(r, rect_inset(pr, -10.0, -10.0));
        }
    } else if ov.draw_progress > 0.005 && ov.stroke_alpha > 0.005 {
        let cx = ov.center_cg.x - ov.screen_origin_cg.x;
        let cy = ov.center_cg.y - ov.screen_origin_cg.y;
        let sr = match ov.annotation_style {
            AnnotationStyle::Arrow => {
                let g = compute_arrow_geom(CGPoint::new(cx, cy), ov.rx, ov.ry, ov.view_size, ov.stroke_seed);
                let min_x = g.tail.x.min(g.tip.x).min(g.ctrl.x) - 28.0;
                let min_y = g.tail.y.min(g.tip.y).min(g.ctrl.y) - 28.0;
                let max_x = g.tail.x.max(g.tip.x).max(g.ctrl.x) + 28.0;
                let max_y = g.tail.y.max(g.tip.y).max(g.ctrl.y) + 28.0;
                CGRect::new(CGPoint::new(min_x, min_y), CGSize::new(max_x - min_x, max_y - min_y))
            }
            AnnotationStyle::Underline => {
                let base_y = (cy + ov.ry.min(34.0) + 5.0).min(ov.view_size.height - 16.0);
                CGRect::new(
                    CGPoint::new(cx - ov.rx - 22.0, base_y - 22.0),
                    CGSize::new((ov.rx + 22.0) * 2.0, 52.0),
                )
            }
            _ => {
                let pad_x = ov.rx * 1.15 + 24.0;
                let pad_y = ov.ry * 1.15 + 24.0;
                CGRect::new(
                    CGPoint::new(cx - pad_x, cy - pad_y),
                    CGSize::new(pad_x * 2.0, pad_y * 2.0),
                )
            }
        };
        r = rect_union(r, sr);
        if !ov.hint_label.is_empty() && ov.hint_alpha > 0.005 {
            let pr = compute_hint_pill_rect(ov, 286.0, 34.0);
            r = rect_union(r, rect_inset(pr, -10.0, -10.0));
        }
    }
    if rect_is_empty(r) {
        rect_zero()
    } else {
        rect_intersection(r, bounds)
    }
}

#[allow(clippy::too_many_arguments)]
pub fn draw_ink_path(
    path: CGPathRef,
    ctx: CGContextRef,
    ink_r: f64,
    ink_g: f64,
    ink_b: f64,
    primary_width: f64,
    is_highlighter: bool,
    alpha: f64,
    breath: f64,
    dm: f64,
) {
    if path.is_null() || alpha <= 0.005 || unsafe { CGPathIsEmpty(path) } {
        return;
    }
    unsafe {
        if is_highlighter {
            CGContextSaveGState(ctx);
            CGContextAddPath(ctx, path);
            CGContextSetLineCap(ctx, kCGLineCapRound);
            CGContextSetLineJoin(ctx, kCGLineJoinRound);
            CGContextSetLineWidth(ctx, 19.0);
            CGContextSetRGBStrokeColor(ctx, ink_r, ink_g, ink_b, 0.34 * alpha * breath);
            CGContextStrokePath(ctx);
            CGContextRestoreGState(ctx);

            CGContextSaveGState(ctx);
            CGContextAddPath(ctx, path);
            CGContextSetLineCap(ctx, kCGLineCapRound);
            CGContextSetLineJoin(ctx, kCGLineJoinRound);
            CGContextSetLineWidth(ctx, 11.0);
            CGContextSetRGBStrokeColor(ctx, ink_r, ink_g, ink_b, 0.24 * alpha * breath);
            CGContextStrokePath(ctx);
            CGContextRestoreGState(ctx);
            return;
        }
        CGContextSaveGState(ctx);
        CGContextAddPath(ctx, path);
        CGContextSetLineCap(ctx, kCGLineCapRound);
        CGContextSetLineJoin(ctx, kCGLineJoinRound);
        CGContextSetLineWidth(ctx, primary_width + 3.6);
        CGContextSetRGBStrokeColor(ctx, ink_r, ink_g, ink_b, 0.22 * alpha * breath);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);

        CGContextSaveGState(ctx);
        CGContextAddPath(ctx, path);
        CGContextSetLineCap(ctx, kCGLineCapRound);
        CGContextSetLineJoin(ctx, kCGLineJoinRound);
        CGContextSetLineWidth(ctx, primary_width + 1.25);
        CGContextSetRGBStrokeColor(
            ctx,
            lerp_f(1.0, 0.14, dm * 0.4),
            lerp_f(0.98, 0.14, dm * 0.4),
            lerp_f(0.96, 0.16, dm * 0.4),
            0.36 * alpha,
        );
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);

        CGContextSaveGState(ctx);
        CGContextAddPath(ctx, path);
        CGContextSetLineCap(ctx, kCGLineCapRound);
        CGContextSetLineJoin(ctx, kCGLineJoinRound);
        CGContextSetLineWidth(ctx, primary_width);
        CGContextSetRGBStrokeColor(ctx, ink_r, ink_g, ink_b, 0.96 * alpha * breath);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);
    }
}

pub fn collect_screen_note_rects(ov: &mut OverlayState, occupied: &mut Vec<CGRect>) {
    for note in &mut ov.screen_notes {
        let note_alpha = if note.writing_active { 1.0 } else { note.current_alpha };
        if note_alpha <= 0.01 || !note.layout_placed {
            continue;
        }
        let local_rect = CGRect::new(
            CGPoint::new(
                note.placed_screen_rect_cg.origin.x - ov.screen_origin_cg.x,
                note.placed_screen_rect_cg.origin.y - ov.screen_origin_cg.y + note.fade_offset_y,
            ),
            note.placed_screen_rect_cg.size,
        );
        note.cached_local_rect = local_rect;
        occupied.push(local_rect);
    }
}
