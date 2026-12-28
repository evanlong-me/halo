use std::f64::consts::PI;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{AnyThread, msg_send};
use objc2_app_kit::{
    NSColor, NSFont, NSFontWeightMedium, NSFontWeightSemibold, NSLineBreakMode,
    NSMutableParagraphStyle, NSStringDrawingOptions,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{
    NSAttributedString, NSDictionary, NSMutableAttributedString, NSNumber, NSString,
};

use crate::cg::{
    CGContextAddPath, CGContextFillEllipseInRect, CGContextFillPath, CGContextFillRect,
    CGContextRestoreGState, CGContextSaveGState, CGContextSetLineWidth, CGContextSetRGBFillColor,
    CGContextSetRGBStrokeColor, CGContextStrokeEllipseInRect, CGContextStrokePath,
    CGPathCreateWithRoundedRect, CGPathRelease,
};
use crate::cursor_view::CursorHudState;
use crate::types::{HOTSPOT_X, HOTSPOT_Y, RIPPLE_DURATION, RippleStyle, VisualMode, WINDOW_WIDTH, lerp_f};

pub fn draw_cursor_hud(hud: &CursorHudState, ctx: crate::cg::CGContextRef, now: f64) {
    let dm = hud.dark_mix.clamp(0.0, 1.0);
    let ink_r = lerp_f(0.07, 0.97, dm);
    let ink_g = lerp_f(0.07, 0.97, dm);
    let ink_b = lerp_f(0.09, 0.98, dm);

    for r in &hud.ripples {
        if !r.active {
            continue;
        }
        let elapsed = now - r.start_time;
        if elapsed < 0.0 || elapsed >= RIPPLE_DURATION {
            continue;
        }
        let t = elapsed / RIPPLE_DURATION;
        let ease = 1.0 - (1.0 - t).powi(3);
        let fade = (1.0 - t).powf(1.40);
        let (rr, rg, rb, fill_op, ring_op, max_r) = match r.style {
            RippleStyle::Right => (1.0, 0.40, 0.22, 0.24, 0.92, 31.0),
            RippleStyle::Drop => (1.0, 0.40, 0.22, 0.24, 0.92, 25.0),
            RippleStyle::Detach => (ink_r, ink_g, ink_b, 0.14, 0.62, 22.0),
            RippleStyle::Left => (ink_r, ink_g, ink_b, 0.22, 0.88, 29.0),
        };
        unsafe {
            let fr = 3.0 + 13.0 * ease;
            CGContextSaveGState(ctx);
            CGContextSetRGBFillColor(ctx, rr, rg, rb, fill_op * fade);
            CGContextFillEllipseInRect(
                ctx,
                CGRect::new(CGPoint::new(HOTSPOT_X - fr, HOTSPOT_Y - fr), CGSize::new(fr * 2.0, fr * 2.0)),
            );
            CGContextRestoreGState(ctx);

            let rr_rad = 4.5 + max_r * ease;
            CGContextSaveGState(ctx);
            CGContextSetRGBStrokeColor(ctx, rr, rg, rb, ring_op * fade);
            CGContextSetLineWidth(ctx, 2.0 - 1.2 * ease);
            CGContextStrokeEllipseInRect(
                ctx,
                CGRect::new(
                    CGPoint::new(HOTSPOT_X - rr_rad, HOTSPOT_Y - rr_rad),
                    CGSize::new(rr_rad * 2.0, rr_rad * 2.0),
                ),
            );
            CGContextRestoreGState(ctx);

            if matches!(r.style, RippleStyle::Left | RippleStyle::Right) {
                let t2 = ((t - 0.10) / 0.90).clamp(0.0, 1.0);
                if t2 > 0.01 {
                    let ease2 = 1.0 - (1.0 - t2).powf(2.5);
                    let fade2 = (1.0 - t2).powf(1.5);
                    let er = 3.0 + 17.0 * ease2;
                    CGContextSaveGState(ctx);
                    CGContextSetRGBStrokeColor(ctx, rr, rg, rb, 0.45 * fade2);
                    CGContextSetLineWidth(ctx, 1.25 - 0.65 * ease2);
                    CGContextStrokeEllipseInRect(
                        ctx,
                        CGRect::new(
                            CGPoint::new(HOTSPOT_X - er, HOTSPOT_Y - er),
                            CGSize::new(er * 2.0, er * 2.0),
                        ),
                    );
                    CGContextRestoreGState(ctx);
                }
            }
        }
    }

    let hotspot = CGPoint::new(HOTSPOT_X, HOTSPOT_Y + hud.pop_offset_y);
    if hud.is_dragging {
        let gr = 3.8;
        unsafe {
            CGContextSaveGState(ctx);
            CGContextSetRGBFillColor(ctx, 1.0, 0.40, 0.22, 0.85);
            CGContextFillEllipseInRect(
                ctx,
                CGRect::new(CGPoint::new(hotspot.x - gr, hotspot.y - gr), CGSize::new(gr * 2.0, gr * 2.0)),
            );
            CGContextRestoreGState(ctx);
        }
    }

    if hud.status_label.is_empty() || hud.label_alpha <= 0.01 {
        return;
    }

    let anchor_y = hotspot.y + 10.0;
    let la = hud.label_alpha;
    let font_name = NSString::from_str("Maple Mono NF CN");
    let font = NSFont::fontWithName_size(&font_name, 12.0)
        .unwrap_or_else(|| unsafe { NSFont::systemFontOfSize_weight(12.0, NSFontWeightMedium) });
    let keycap_font = unsafe { NSFont::systemFontOfSize_weight(12.0, NSFontWeightMedium) };
    let badge_font = unsafe { NSFont::monospacedDigitSystemFontOfSize_weight(10.0, NSFontWeightSemibold) };
    let ps = NSMutableParagraphStyle::new();
    ps.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
    ps.setAllowsDefaultTighteningForTruncation(true);

    let is_hotkey = hud.hotkey_active;
    let allow_ellipsis = !hud.typing_active && !is_hotkey;
    let mut has_ellipsis = allow_ellipsis && matches!(hud.visual_mode, VisualMode::Spinner | VisualMode::Waveform);
    let mut base_text = hud.status_label.replace(['\r', '\n'], " ");
    if !hud.typing_active && !is_hotkey {
        if let Some(stripped) = base_text.strip_suffix('…') {
            has_ellipsis = allow_ellipsis;
            base_text = stripped.to_string();
        } else if let Some(stripped) = base_text.strip_suffix("...") {
            has_ellipsis = allow_ellipsis;
            base_text = stripped.to_string();
        } else if base_text.ends_with('中') {
            has_ellipsis = allow_ellipsis;
        }
    }

    let text_slide_x = if hud.following_real_cursor {
        0.0
    } else {
        (1.0 - hud.pop_scale.min(1.0)) * -6.0
    };
    let text_x = HOTSPOT_X + 20.0 + text_slide_x;
    let right_limit = (WINDOW_WIDTH - 16.0).min(text_x + 276.0);
    let ink_color = NSColor::colorWithCalibratedRed_green_blue_alpha(ink_r, ink_g, ink_b, 0.96 * la);
    let opts = (NSStringDrawingOptions::UsesLineFragmentOrigin
        | NSStringDrawingOptions::TruncatesLastVisibleLine)
        .0 as usize;

    let ime_tag = if hud.typing_active && !hud.ime_label.is_empty() {
        Some(hud.ime_label.as_str())
    } else {
        None
    };
    let (ime_font, ime_color, ime_sz, ime_w, ime_reserve) = if let Some(tag) = ime_tag {
        let f = unsafe { NSFont::systemFontOfSize_weight(9.5, NSFontWeightSemibold) };
        let c = NSColor::colorWithCalibratedRed_green_blue_alpha(ink_r, ink_g, ink_b, 0.86 * la);
        let sz = measure_text(tag, &f, &c, &ps);
        let w = sz.width.min(32.0).ceil() + 8.0;
        (Some(f), Some(c), sz, w, w + 5.0)
    } else {
        (None, None, CGSize::new(0.0, 0.0), 0.0, 0.0)
    };

    let (badge_color, badge_sz, badge_w, badge_reserve) = if !hud.status_badge.is_empty() {
        let c = NSColor::colorWithCalibratedRed_green_blue_alpha(ink_r, ink_g, ink_b, 0.90 * la);
        let sz = measure_text(&hud.status_badge, &badge_font, &c, &ps);
        let w = sz.width.min(46.0).ceil() + 10.0;
        (Some(c), sz, w, w + 6.0)
    } else {
        (None, CGSize::new(0.0, 0.0), 0.0, 0.0)
    };

    let mut tail_end_x;
    if is_hotkey {
        let line = make_hotkey_line(&base_text, &font, &keycap_font, &ink_color, &ps);
        let line_sz: CGSize = unsafe { msg_send![&*line, size] };
        let max_w = (right_limit - text_x - badge_reserve).max(40.0);
        let clamped_w = line_sz.width.min(max_w);
        let rect = CGRect::new(
            CGPoint::new(text_x, anchor_y - line_sz.height * 0.5),
            CGSize::new(clamped_w + 2.0, line_sz.height + 2.0),
        );
        unsafe {
            let _: () = msg_send![&*line, drawWithRect: rect, options: opts];
        }
        tail_end_x = text_x + clamped_w;
    } else {
        let base_sz = measure_text(&base_text, &font, &ink_color, &ps);
        let suffix_reserve = if has_ellipsis {
            18.0
        } else if hud.typing_active {
            6.0 + ime_reserve
        } else {
            0.0
        };
        let max_w = (right_limit - text_x - suffix_reserve - badge_reserve).max(40.0);
        let clamped_w = base_sz.width.min(max_w);
        let text_y = anchor_y - base_sz.height * 0.5;
        draw_text_in_rect(
            &base_text,
            CGRect::new(CGPoint::new(text_x, text_y), CGSize::new(max_w, base_sz.height + 2.0)),
            opts,
            &font,
            &ink_color,
            &ps,
        );
        tail_end_x = text_x + clamped_w;
        if hud.typing_active {
            let blink = 0.28 + 0.72 * (0.5 + 0.5 * (now * 9.0).sin());
            let caret_x = text_x + clamped_w + 2.5;
            let caret_h = (base_sz.height - 2.5).max(10.5);
            unsafe {
                CGContextSaveGState(ctx);
                CGContextSetRGBFillColor(ctx, ink_r, ink_g, ink_b, blink * la);
                CGContextFillRect(
                    ctx,
                    CGRect::new(CGPoint::new(caret_x, anchor_y - caret_h * 0.5), CGSize::new(1.2, caret_h)),
                );
                CGContextRestoreGState(ctx);
            }
            tail_end_x = caret_x + 3.0;
        } else if has_ellipsis {
            let dot_start_x = text_x + clamped_w + 2.0;
            let cycle = (now * 2.6) % 3.0;
            for d in 0..3 {
                let dist = cycle - d as f64 * 0.48;
                let glow = if (0.0..1.15).contains(&dist) {
                    ((dist / 1.15) * PI).sin()
                } else {
                    0.0
                };
                let dc = NSColor::colorWithCalibratedRed_green_blue_alpha(
                    ink_r,
                    ink_g,
                    ink_b,
                    (0.24 + 0.76 * glow) * la,
                );
                draw_dot(
                    CGRect::new(
                        CGPoint::new(dot_start_x + d as f64 * 5.0, text_y),
                        CGSize::new(10.0, base_sz.height + 2.0),
                    ),
                    &font,
                    &dc,
                );
            }
            tail_end_x = dot_start_x + 16.0;
        }
    }

    if let (Some(tag), Some(f), Some(c)) = (ime_tag, ime_font.as_ref(), ime_color.as_ref()) {
        draw_mini_pill(
            ctx,
            tail_end_x + 4.0,
            anchor_y,
            ime_w,
            14.5,
            4.0,
            ink_r,
            ink_g,
            ink_b,
            lerp_f(0.08, 0.14, dm) * la,
            lerp_f(0.20, 0.28, dm) * la,
            0.7,
            tag,
            ime_sz,
            32.0,
            4.0,
            opts,
            f,
            c,
            &ps,
        );
        tail_end_x += 4.0 + ime_w;
    }

    if let Some(c) = badge_color.as_ref() {
        draw_mini_pill(
            ctx,
            tail_end_x + 5.0,
            anchor_y,
            badge_w,
            15.5,
            15.5 * 0.5,
            ink_r,
            ink_g,
            ink_b,
            lerp_f(0.10, 0.16, dm) * la,
            lerp_f(0.22, 0.30, dm) * la,
            0.75,
            &hud.status_badge,
            badge_sz,
            46.0,
            6.0,
            opts,
            &badge_font,
            c,
            &ps,
        );
    }
}

fn make_attrs(
    font: &NSFont,
    color: &NSColor,
    ps: Option<&NSMutableParagraphStyle>,
    kern: Option<f64>,
) -> Retained<NSDictionary<NSString, AnyObject>> {
    unsafe {
        let mut keys: Vec<&NSString> = vec![
            objc2_app_kit::NSFontAttributeName,
            objc2_app_kit::NSForegroundColorAttributeName,
        ];
        let mut vals: Vec<&AnyObject> = vec![
            &*(font as *const NSFont as *const AnyObject),
            &*(color as *const NSColor as *const AnyObject),
        ];
        if let Some(p) = ps {
            keys.push(objc2_app_kit::NSParagraphStyleAttributeName);
            vals.push(&*(p as *const NSMutableParagraphStyle as *const AnyObject));
        }
        let k_num = kern.map(NSNumber::new_f64);
        if let Some(ref kn) = k_num {
            keys.push(objc2_app_kit::NSKernAttributeName);
            vals.push(&*(&**kn as *const NSNumber as *const AnyObject));
        }
        let mut key_ptrs: Vec<std::ptr::NonNull<objc2::runtime::ProtocolObject<dyn objc2_foundation::NSCopying>>> =
            keys.iter()
                .map(|k| std::ptr::NonNull::new_unchecked(*k as *const NSString as *mut _))
                .collect();
        let mut val_ptrs: Vec<std::ptr::NonNull<AnyObject>> = vals
            .iter()
            .map(|v| std::ptr::NonNull::new_unchecked(*v as *const AnyObject as *mut _))
            .collect();
        NSDictionary::dictionaryWithObjects_forKeys_count(
            val_ptrs.as_mut_ptr(),
            key_ptrs.as_mut_ptr(),
            keys.len(),
        )
    }
}

fn measure_text(text: &str, font: &NSFont, color: &NSColor, ps: &NSMutableParagraphStyle) -> CGSize {
    let ns = NSString::from_str(text);
    let attrs = make_attrs(font, color, Some(ps), None);
    unsafe { msg_send![&*ns, sizeWithAttributes: &*attrs] }
}

fn draw_text_in_rect(
    text: &str,
    rect: CGRect,
    opts: usize,
    font: &NSFont,
    color: &NSColor,
    ps: &NSMutableParagraphStyle,
) {
    let ns = NSString::from_str(text);
    let attrs = make_attrs(font, color, Some(ps), None);
    unsafe {
        let _: () = msg_send![&*ns, drawWithRect: rect, options: opts, attributes: &*attrs];
    }
}

fn draw_dot(rect: CGRect, font: &NSFont, color: &NSColor) {
    let ns = NSString::from_str(".");
    let attrs = make_attrs(font, color, None, None);
    unsafe {
        let _: () = msg_send![&*ns, drawInRect: rect, withAttributes: &*attrs];
    }
}

fn make_hotkey_line(
    base_text: &str,
    font: &NSFont,
    keycap_font: &NSFont,
    color: &NSColor,
    ps: &NSMutableParagraphStyle,
) -> Retained<NSMutableAttributedString> {
    let line = NSMutableAttributedString::new();
    let p_str = NSString::from_str("按下了 ");
    let p_attrs = make_attrs(font, color, Some(ps), None);
    let p_attr: Retained<NSAttributedString> = unsafe {
        msg_send![NSAttributedString::alloc(), initWithString: &*p_str, attributes: &*p_attrs]
    };
    let k_str = NSString::from_str(base_text);
    let k_attrs = make_attrs(keycap_font, color, Some(ps), Some(0.3));
    let k_attr: Retained<NSAttributedString> = unsafe {
        msg_send![NSAttributedString::alloc(), initWithString: &*k_str, attributes: &*k_attrs]
    };
    line.appendAttributedString(&p_attr);
    line.appendAttributedString(&k_attr);
    line
}

#[allow(clippy::too_many_arguments)]
fn draw_mini_pill(
    ctx: crate::cg::CGContextRef,
    x: f64,
    anchor_y: f64,
    w: f64,
    h: f64,
    radius: f64,
    r: f64,
    g: f64,
    b: f64,
    fill_a: f64,
    stroke_a: f64,
    line_w: f64,
    text: &str,
    sz: CGSize,
    max_text_w: f64,
    pad_sum: f64,
    opts: usize,
    font: &NSFont,
    color: &NSColor,
    ps: &NSMutableParagraphStyle,
) {
    let rect = CGRect::new(CGPoint::new(x, anchor_y - h * 0.5), CGSize::new(w, h));
    unsafe {
        let path = CGPathCreateWithRoundedRect(rect, radius, radius, std::ptr::null());
        CGContextSaveGState(ctx);
        CGContextAddPath(ctx, path);
        CGContextSetRGBFillColor(ctx, r, g, b, fill_a);
        CGContextFillPath(ctx);
        CGContextAddPath(ctx, path);
        CGContextSetRGBStrokeColor(ctx, r, g, b, stroke_a);
        CGContextSetLineWidth(ctx, line_w);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);
        CGPathRelease(path);
    }
    draw_text_in_rect(
        text,
        CGRect::new(
            CGPoint::new(x + (w - sz.width.min(max_text_w)) * 0.5, anchor_y - sz.height * 0.5),
            CGSize::new(w - pad_sum, sz.height + 1.0),
        ),
        opts,
        font,
        color,
        ps,
    );
}
