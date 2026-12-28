//! Pure-Rust multi-frame contact sheet composer and protected-window detector.
//! Replaces `ext/halo-native/helper/bridge/bridge_capture_contact.m`.

use super::pixels::{encode_cg_image_as_jpeg, CGImageGetHeight, CGImageGetWidth};
use crate::macos_bridge::{CGPoint, CGRect, CGSize};
use base64::Engine as _;
use objc2::rc::Retained;
use objc2_app_kit::{
    NSColor, NSFont, NSFontAttributeName, NSFontWeightBold, NSForegroundColorAttributeName,
    NSGraphicsContext, NSRunningApplication,
};
use objc2_core_graphics::kCGColorSpaceSRGB;
use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};
use std::collections::HashSet;
use std::ffi::{c_char, c_void};
use std::ptr;

const K_CG_IMAGE_ALPHA_PREMULTIPLIED_FIRST: u32 = 2;
const K_CG_BITMAP_BYTE_ORDER_32_LITTLE: u32 = 2 << 12;
const K_CG_INTERPOLATION_HIGH: i32 = 3;
const K_CG_WINDOW_SHARING_NONE: i64 = 0;
const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1 << 0;
const K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;

unsafe extern "C" {
    fn CGColorSpaceCreateWithName(name: *const c_void) -> *mut c_void;
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: *mut c_void,
        bitmap_info: u32,
    ) -> *mut c_void;
    fn CGBitmapContextCreateImage(ctx: *mut c_void) -> *mut c_void;
    fn CGContextSetInterpolationQuality(ctx: *mut c_void, quality: i32);
    fn CGContextSetRGBFillColor(ctx: *mut c_void, r: f64, g: f64, b: f64, a: f64);
    fn CGContextSetRGBStrokeColor(ctx: *mut c_void, r: f64, g: f64, b: f64, a: f64);
    fn CGContextSetLineWidth(ctx: *mut c_void, width: f64);
    fn CGContextFillRect(ctx: *mut c_void, rect: CGRect);
    fn CGContextDrawImage(ctx: *mut c_void, rect: CGRect, image: *const c_void);
    fn CGContextAddPath(ctx: *mut c_void, path: *const c_void);
    fn CGContextFillPath(ctx: *mut c_void);
    fn CGContextStrokePath(ctx: *mut c_void);
    fn CGContextSaveGState(ctx: *mut c_void);
    fn CGContextRestoreGState(ctx: *mut c_void);
    fn CGContextRelease(ctx: *mut c_void);
    fn CGPathCreateWithRoundedRect(
        rect: CGRect,
        corner_width: f64,
        corner_height: f64,
        transform: *const c_void,
    ) -> *mut c_void;
    fn CGPathRelease(path: *mut c_void);
    fn CGImageRelease(image: *mut c_void);

    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *const c_void;
    fn CFArrayGetCount(the_array: *const c_void) -> isize;
    fn CFArrayGetValueAtIndex(the_array: *const c_void, idx: isize) -> *const c_void;
    fn CFDictionaryGetValue(the_dict: *const c_void, key: *const c_void) -> *const c_void;
    fn CFGetTypeID(cf: *const c_void) -> usize;
    fn CFNumberGetTypeID() -> usize;
    fn CFNumberGetValue(num: *const c_void, the_type: isize, value_ptr: *mut c_void) -> u8;
    fn CFStringGetTypeID() -> usize;
    fn CFStringGetCString(
        s: *const c_void,
        buf: *mut c_char,
        size: isize,
        enc: u32,
    ) -> u8;
    fn CGRectMakeWithDictionaryRepresentation(dict: *const c_void, rect: *mut CGRect) -> u8;
    fn CFRelease(cf: *const c_void);

    static kCGWindowSharingState: *const c_void;
    static kCGWindowOwnerPID: *const c_void;
    static kCGWindowAlpha: *const c_void;
    static kCGWindowBounds: *const c_void;
    static kCGWindowOwnerName: *const c_void;
    static kCGWindowName: *const c_void;
}

pub(crate) fn compose_contact_sheet_json(
    images: &[*const c_void],
    labels: &[&str],
    tile_w: i32,
    quality: f64,
) -> String {
    if images.is_empty() {
        return serde_json::json!({ "ok": false, "error": "No images provided" }).to_string();
    }
    let n = images.len().min(9);
    let Some(&first) = images[..n].iter().find(|p| !p.is_null()) else {
        return serde_json::json!({ "ok": false, "error": "All sampled images were null" }).to_string();
    };
    let src_w = unsafe { CGImageGetWidth(first) } as f64;
    let src_h = unsafe { CGImageGetHeight(first) } as f64;
    if src_w <= 0.0 || src_h <= 0.0 {
        return serde_json::json!({ "ok": false, "error": "Invalid source image dimensions" }).to_string();
    }

    let cols = if n <= 3 { n } else if n <= 4 { 2 } else { 3 };
    let rows = n.div_ceil(cols);
    let tw = tile_w.clamp(160, 720) as usize;
    let th = ((tw as f64) * (src_h / src_w)).round().max(120.0) as usize;
    let gap = 4usize;
    let sheet_w = cols * tw + (cols - 1) * gap;
    let sheet_h = rows * th + (rows - 1) * gap;

    let mut cs = unsafe {
        CGColorSpaceCreateWithName(
            (kCGColorSpaceSRGB as *const objc2_core_foundation::CFString).cast::<c_void>(),
        )
    };
    if cs.is_null() {
        cs = unsafe { CGColorSpaceCreateDeviceRGB() };
    }
    let ctx = unsafe {
        CGBitmapContextCreate(
            ptr::null_mut(),
            sheet_w,
            sheet_h,
            8,
            sheet_w * 4,
            cs,
            K_CG_BITMAP_BYTE_ORDER_32_LITTLE | K_CG_IMAGE_ALPHA_PREMULTIPLIED_FIRST,
        )
    };
    unsafe { CGColorSpaceRelease(cs) };
    if ctx.is_null() {
        return serde_json::json!({ "ok": false, "error": "Failed to allocate contact sheet canvas" }).to_string();
    }

    objc2::rc::autoreleasepool(|_| unsafe {
        CGContextSetInterpolationQuality(ctx, K_CG_INTERPOLATION_HIGH);
        CGContextSetRGBFillColor(ctx, 0.08, 0.085, 0.10, 1.0);
        CGContextFillRect(
            ctx,
            CGRect {
                origin: CGPoint { x: 0.0, y: 0.0 },
                size: CGSize {
                    width: sheet_w as f64,
                    height: sheet_h as f64,
                },
            },
        );

        let ns_ctx = NSGraphicsContext::graphicsContextWithCGContext_flipped(
            &*(ctx.cast()),
            false,
        );
        let prev_ctx = NSGraphicsContext::currentContext();
        NSGraphicsContext::setCurrentContext(Some(&ns_ctx));

        let font = NSFont::monospacedSystemFontOfSize_weight(13.0, NSFontWeightBold);
        let color = NSColor::whiteColor();
        let font_obj: &objc2::runtime::AnyObject = font.as_ref();
        let color_obj: &objc2::runtime::AnyObject = color.as_ref();
        let attrs: Retained<NSDictionary<objc2_foundation::NSAttributedStringKey, objc2::runtime::AnyObject>> =
            NSDictionary::from_slices(
                &[NSFontAttributeName, NSForegroundColorAttributeName],
                &[font_obj, color_obj],
            );

        for (i, &img) in images[..n].iter().enumerate() {
            if img.is_null() {
                continue;
            }
            let col = i % cols;
            let row = i / cols;
            let x = (col * (tw + gap)) as f64;
            let y = ((rows - 1 - row) * (th + gap)) as f64;
            CGContextDrawImage(
                ctx,
                CGRect {
                    origin: CGPoint { x, y },
                    size: CGSize {
                        width: tw as f64,
                        height: th as f64,
                    },
                },
                img,
            );
            if let Some(tag_str) = labels.get(i).filter(|s| !s.is_empty()) {
                let tag = NSString::from_str(tag_str);
                let sz: NSSize = objc2::msg_send![&*tag, sizeWithAttributes: &*attrs];
                let pad_x = 8.0;
                let pill_w = (sz.width + pad_x * 2.0).min(tw as f64 - 14.0);
                let pill_h = 22.0;
                let px = x + 7.0;
                let py = y + th as f64 - pill_h - 7.0;
                let pill_path = CGPathCreateWithRoundedRect(
                    CGRect {
                        origin: CGPoint { x: px, y: py },
                        size: CGSize {
                            width: pill_w,
                            height: pill_h,
                        },
                    },
                    6.0,
                    6.0,
                    ptr::null(),
                );
                if !pill_path.is_null() {
                    CGContextSaveGState(ctx);
                    CGContextAddPath(ctx, pill_path);
                    CGContextSetRGBFillColor(ctx, 0.05, 0.05, 0.07, 0.86);
                    CGContextFillPath(ctx);
                    CGContextAddPath(ctx, pill_path);
                    CGContextSetRGBStrokeColor(ctx, 1.0, 0.42, 0.22, 0.85);
                    CGContextSetLineWidth(ctx, 1.0);
                    CGContextStrokePath(ctx);
                    CGContextRestoreGState(ctx);
                    CGPathRelease(pill_path);
                }
                let text_rect = NSRect::new(
                    NSPoint::new(px + pad_x, py + 2.5),
                    NSSize::new(pill_w - pad_x * 2.0, pill_h - 3.0),
                );
                let _: () = objc2::msg_send![&*tag, drawInRect: text_rect, withAttributes: &*attrs];
            }
        }

        NSGraphicsContext::setCurrentContext(prev_ctx.as_deref());
    });

    let sheet_img = unsafe { CGBitmapContextCreateImage(ctx) };
    unsafe { CGContextRelease(ctx) };
    if sheet_img.is_null() {
        return serde_json::json!({ "ok": false, "error": "Failed to snapshot contact sheet" }).to_string();
    }
    let q = if (0.35..=0.95).contains(&quality) { quality } else { 0.78 };
    let jpeg = encode_cg_image_as_jpeg(sheet_img, q);
    unsafe { CGImageRelease(sheet_img) };
    let Some(bytes) = jpeg.filter(|b| !b.is_empty()) else {
        return serde_json::json!({ "ok": false, "error": "Failed to JPEG-encode contact sheet" }).to_string();
    };
    serde_json::json!({
        "ok": true,
        "base64": base64::engine::general_purpose::STANDARD.encode(bytes),
        "mimeType": "image/jpeg",
        "width": sheet_w,
        "height": sheet_h,
        "cols": cols,
        "rows": rows,
    })
    .to_string()
}

unsafe fn read_i64(dict: *const c_void, key: *const c_void) -> Option<i64> {
    let val = unsafe { CFDictionaryGetValue(dict, key) };
    if val.is_null() || unsafe { CFGetTypeID(val) != CFNumberGetTypeID() } {
        return None;
    }
    let mut out = 0i64;
    if unsafe { CFNumberGetValue(val, 4, (&raw mut out).cast::<c_void>()) } != 0 {
        Some(out)
    } else {
        None
    }
}

unsafe fn read_f64(dict: *const c_void, key: *const c_void) -> Option<f64> {
    let val = unsafe { CFDictionaryGetValue(dict, key) };
    if val.is_null() || unsafe { CFGetTypeID(val) != CFNumberGetTypeID() } {
        return None;
    }
    let mut out = 0.0f64;
    if unsafe { CFNumberGetValue(val, 6, (&raw mut out).cast::<c_void>()) } != 0 {
        Some(out)
    } else {
        None
    }
}

unsafe fn read_str(dict: *const c_void, key: *const c_void) -> String {
    let val = unsafe { CFDictionaryGetValue(dict, key) };
    if val.is_null() || unsafe { CFGetTypeID(val) != CFStringGetTypeID() } {
        return String::new();
    }
    let mut buf = [0u8; 512];
    if unsafe { CFStringGetCString(val, buf.as_mut_ptr().cast(), buf.len() as isize, 0x0800_0100) } == 0 {
        return String::new();
    }
    let nul = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..nul]).to_string()
}

pub(super) fn collect_protected_windows_on_screens(
    screen_bounds: &[CGRect],
    self_pid: i32,
    cursor_pid: i32,
) -> Vec<serde_json::Value> {
    if screen_bounds.is_empty() {
        return Vec::new();
    }
    let list = unsafe {
        CGWindowListCopyWindowInfo(
            K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS,
            0,
        )
    };
    if list.is_null() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    unsafe {
        let count = CFArrayGetCount(list);
        for i in 0..count {
            let info = CFArrayGetValueAtIndex(list, i);
            if read_i64(info, kCGWindowSharingState) != Some(K_CG_WINDOW_SHARING_NONE) {
                continue;
            }
            let Some(pid_i64) = read_i64(info, kCGWindowOwnerPID) else {
                continue;
            };
            let pid = pid_i64 as i32;
            if pid <= 0 || (self_pid > 0 && pid == self_pid) || (cursor_pid > 0 && pid == cursor_pid) {
                continue;
            }
            if read_f64(info, kCGWindowAlpha).is_some_and(|a| a < 0.05) {
                continue;
            }
            let b_dict = CFDictionaryGetValue(info, kCGWindowBounds);
            if b_dict.is_null() {
                continue;
            }
            let mut rect = CGRect::default();
            if CGRectMakeWithDictionaryRepresentation(b_dict, &raw mut rect) == 0 {
                continue;
            }
            if rect.size.width < 80.0 || rect.size.height < 60.0 {
                continue;
            }
            let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid);
            let owner_name = read_str(info, kCGWindowOwnerName);
            let app_name = app
                .as_ref()
                .and_then(|a| a.localizedName().map(|s| s.to_string()))
                .unwrap_or(owner_name);
            let bundle_id = app
                .as_ref()
                .and_then(|a| a.bundleIdentifier().map(|s| s.to_string()))
                .unwrap_or_default();
            let lower_bid = bundle_id.to_ascii_lowercase();
            let lower_name = app_name.to_ascii_lowercase();
            if lower_name == "halo-cursor"
                || matches!(
                    lower_bid.as_str(),
                    "me.evanlong.halo"
                        | "com.apple.screencaptureui"
                        | "com.apple.windowmanager"
                        | "com.apple.wallpaper"
                        | "com.apple.dock"
                )
                || lower_name == "window server"
            {
                continue;
            }
            let mut best_idx = 0usize;
            let mut best_area = -1.0f64;
            let mut best_inter = CGRect::default();
            for (idx, &disp) in screen_bounds.iter().enumerate() {
                let x1 = disp.origin.x.max(rect.origin.x);
                let y1 = disp.origin.y.max(rect.origin.y);
                let x2 = (disp.origin.x + disp.size.width).min(rect.origin.x + rect.size.width);
                let y2 = (disp.origin.y + disp.size.height).min(rect.origin.y + rect.size.height);
                if x2 > x1 && y2 > y1 {
                    let area = (x2 - x1) * (y2 - y1);
                    if area > best_area {
                        best_area = area;
                        best_idx = idx;
                        best_inter = CGRect {
                            origin: CGPoint { x: x1, y: y1 },
                            size: CGSize {
                                width: x2 - x1,
                                height: y2 - y1,
                            },
                        };
                    }
                }
            }
            if best_area <= 0.0 {
                continue;
            }
            let disp = screen_bounds[best_idx];
            let dw = disp.size.width.max(1.0);
            let dh = disp.size.height.max(1.0);
            let nx1 = (((best_inter.origin.x - disp.origin.x) / dw) * 1000.0).clamp(0.0, 1000.0).round() as i64;
            let ny1 = (((best_inter.origin.y - disp.origin.y) / dh) * 1000.0).clamp(0.0, 1000.0).round() as i64;
            let nx2 = (((best_inter.origin.x + best_inter.size.width - disp.origin.x) / dw) * 1000.0).clamp(0.0, 1000.0).round() as i64;
            let ny2 = (((best_inter.origin.y + best_inter.size.height - disp.origin.y) / dh) * 1000.0).clamp(0.0, 1000.0).round() as i64;
            if nx2 <= nx1 || ny2 <= ny1 {
                continue;
            }
            let dedup = format!("{pid}:{nx1}:{ny1}:{nx2}:{ny2}");
            if !seen.insert(dedup) {
                continue;
            }
            let title = read_str(info, kCGWindowName);
            out.push(serde_json::json!({
                "appName": if !app_name.is_empty() { app_name } else { bundle_id.clone() },
                "bundleId": bundle_id,
                "windowTitle": title,
                "pid": pid,
                "screenIndex": best_idx + 1,
                "logicalX": rect.origin.x,
                "logicalY": rect.origin.y,
                "logicalWidth": rect.size.width,
                "logicalHeight": rect.size.height,
                "normX1": nx1,
                "normY1": ny1,
                "normX2": nx2,
                "normY2": ny2,
            }));
            if out.len() >= 6 {
                break;
            }
        }
        CFRelease(list);
    }
    out
}
