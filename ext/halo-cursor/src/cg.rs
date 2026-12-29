#![allow(dead_code, non_upper_case_globals)]

use std::ffi::c_void;

use objc2::rc::Retained;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSApplication, NSGraphicsContext};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{NSArray, NSString, NSUserDefaults};

pub type CGContextRef = *mut c_void;
pub type CGPathRef = *const c_void;
pub type CGMutablePathRef = *mut c_void;
#[repr(C)]
pub struct CGColorOpaque {
    _private: [u8; 0],
}

unsafe impl objc2::encode::RefEncode for CGColorOpaque {
    const ENCODING_REF: objc2::encode::Encoding =
        objc2::encode::Encoding::Pointer(&objc2::encode::Encoding::Struct("CGColor", &[]));
}

pub type CGColorRef = *const CGColorOpaque;
pub type CGEventRef = *mut c_void;
pub type CGEventTapProxy = *mut c_void;
pub type CFMachPortRef = *mut c_void;
pub type CFRunLoopSourceRef = *mut c_void;
pub type CFRunLoopRef = *mut c_void;
pub type CFAllocatorRef = *const c_void;
pub type CFStringRef = *const c_void;
pub type TISInputSourceRef = *mut c_void;

pub const kCGLineCapRound: i32 = 1;
pub const kCGLineJoinRound: i32 = 1;

pub const kCGEventMouseMoved: u32 = 5;
pub const kCGEventLeftMouseDragged: u32 = 6;
pub const kCGEventRightMouseDragged: u32 = 7;
pub const kCGEventOtherMouseDragged: u32 = 27;
pub const kCGEventTapDisabledByTimeout: u32 = 0xFFFFFFFE;
pub const kCGEventTapDisabledByUserInput: u32 = 0xFFFFFFFF;
pub const kCGEventSourceUserData: u32 = 42;

pub const kCGSessionEventTap: u32 = 1;
pub const kCGHeadInsertEventTap: u32 = 0;
pub const kCGEventTapOptionListenOnly: u32 = 1;

pub type CGEventTapCallBack = Option<
    unsafe extern "C" fn(
        proxy: CGEventTapProxy,
        event_type: u32,
        event: CGEventRef,
        user_info: *mut c_void,
    ) -> CGEventRef,
>;

unsafe extern "C" {
    pub static kCFAllocatorDefault: CFAllocatorRef;
    pub static kCFRunLoopCommonModes: CFStringRef;
    pub static kTISPropertyInputSourceID: CFStringRef;
    pub static kTISPropertyLocalizedName: CFStringRef;

    pub fn CGContextSaveGState(c: CGContextRef);
    pub fn CGContextRestoreGState(c: CGContextRef);
    pub fn CGContextClearRect(c: CGContextRef, rect: CGRect);
    pub fn CGContextSetAllowsAntialiasing(c: CGContextRef, allows: bool);
    pub fn CGContextSetShouldAntialias(c: CGContextRef, should: bool);
    pub fn CGContextSetLineCap(c: CGContextRef, cap: i32);
    pub fn CGContextSetLineJoin(c: CGContextRef, join: i32);
    pub fn CGContextSetLineWidth(c: CGContextRef, width: f64);
    pub fn CGContextSetRGBFillColor(c: CGContextRef, r: f64, g: f64, b: f64, a: f64);
    pub fn CGContextSetRGBStrokeColor(c: CGContextRef, r: f64, g: f64, b: f64, a: f64);
    pub fn CGContextBeginPath(c: CGContextRef);
    pub fn CGContextMoveToPoint(c: CGContextRef, x: f64, y: f64);
    pub fn CGContextAddLineToPoint(c: CGContextRef, x: f64, y: f64);
    pub fn CGContextAddPath(c: CGContextRef, path: CGPathRef);
    pub fn CGContextFillPath(c: CGContextRef);
    pub fn CGContextStrokePath(c: CGContextRef);
    pub fn CGContextFillRect(c: CGContextRef, rect: CGRect);
    pub fn CGContextFillEllipseInRect(c: CGContextRef, rect: CGRect);
    pub fn CGContextStrokeEllipseInRect(c: CGContextRef, rect: CGRect);
    pub fn CGContextSetShadowWithColor(
        c: CGContextRef,
        offset: CGSize,
        blur: f64,
        color: CGColorRef,
    );

    pub fn CGPathCreateMutable() -> CGMutablePathRef;
    pub fn CGPathCreateWithRoundedRect(
        rect: CGRect,
        corner_width: f64,
        corner_height: f64,
        transform: *const c_void,
    ) -> CGPathRef;
    pub fn CGPathMoveToPoint(path: CGMutablePathRef, m: *const c_void, x: f64, y: f64);
    pub fn CGPathAddLineToPoint(path: CGMutablePathRef, m: *const c_void, x: f64, y: f64);
    pub fn CGPathIsEmpty(path: CGPathRef) -> bool;
    pub fn CGPathRelease(path: CGPathRef);

    pub fn CGEventTapCreate(
        tap: u32,
        place: u32,
        options: u32,
        events_of_interest: u64,
        callback: CGEventTapCallBack,
        user_info: *mut c_void,
    ) -> CFMachPortRef;
    pub fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
    pub fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    pub fn CGEventGetLocation(event: CGEventRef) -> CGPoint;

    pub fn CFMachPortCreateRunLoopSource(
        allocator: CFAllocatorRef,
        port: CFMachPortRef,
        order: isize,
    ) -> CFMachPortRef;
    pub fn CFMachPortInvalidate(port: CFMachPortRef);
    pub fn CFRunLoopGetMain() -> CFRunLoopRef;
    pub fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    pub fn CFRunLoopRemoveSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    pub fn CFRelease(cf: *const c_void);

    pub fn TISCopyCurrentKeyboardInputSource() -> TISInputSourceRef;
    pub fn TISGetInputSourceProperty(source: TISInputSourceRef, key: CFStringRef) -> *const c_void;
}

#[inline]
pub fn current_cg_context() -> CGContextRef {
    match NSGraphicsContext::currentContext() {
        Some(ctx) => {
            let cg = ctx.CGContext();
            Retained::as_ptr(&cg).cast::<c_void>().cast_mut()
        }
        None => std::ptr::null_mut(),
    }
}

pub fn is_system_dark_mode(mtm: MainThreadMarker) -> bool {
    let defaults = NSUserDefaults::standardUserDefaults();
    let key = NSString::from_str("AppleInterfaceStyle");
    if let Some(style) = defaults.stringForKey(&key) {
        if style.to_string().eq_ignore_ascii_case("dark") {
            return true;
        }
    }
    let app = NSApplication::sharedApplication(mtm);
    let appearance = app.effectiveAppearance();
    let names = unsafe {
        NSArray::from_slice(&[NSAppearanceNameAqua, NSAppearanceNameDarkAqua])
    };
    if let Some(matched) = appearance.bestMatchFromAppearancesWithNames(&names) {
        return unsafe { matched.isEqualToString(NSAppearanceNameDarkAqua) };
    }
    false
}

pub fn detect_active_ime_tag() -> Option<String> {
    unsafe {
        let src = TISCopyCurrentKeyboardInputSource();
        if src.is_null() {
            return None;
        }
        let sid_ptr = TISGetInputSourceProperty(src, kTISPropertyInputSourceID);
        let name_ptr = TISGetInputSourceProperty(src, kTISPropertyLocalizedName);
        let sid = if !sid_ptr.is_null() {
            let s = &*(sid_ptr as *const NSString);
            s.to_string()
        } else {
            String::new()
        };
        let name = if !name_ptr.is_null() {
            let s = &*(name_ptr as *const NSString);
            s.to_string()
        } else {
            String::new()
        };
        CFRelease(src.cast());

        let combined = format!("{sid} {name}").to_lowercase();
        let tag = if [
            "scim",
            "tcim",
            "pinyin",
            "wubi",
            "sogou",
            "rime",
            "shuangpin",
            "zhuyin",
            "中文",
            "拼音",
        ]
        .iter()
        .any(|k| combined.contains(k))
        {
            Some("中".to_string())
        } else if ["kotoeri", "japanese", "hiragana", "katakana", "日本"]
            .iter()
            .any(|k| combined.contains(k))
        {
            Some("日".to_string())
        } else if ["korean", "hangul", "한국"]
            .iter()
            .any(|k| combined.contains(k))
        {
            Some("한".to_string())
        } else if !sid.is_empty() {
            Some("EN".to_string())
        } else {
            None
        };
        tag
    }
}

#[inline]
pub fn rect_zero() -> CGRect {
    CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(0.0, 0.0))
}

#[inline]
pub fn rect_is_empty(r: CGRect) -> bool {
    r.size.width <= 0.0 || r.size.height <= 0.0
}

#[inline]
pub fn rect_inset(r: CGRect, dx: f64, dy: f64) -> CGRect {
    CGRect::new(
        CGPoint::new(r.origin.x + dx, r.origin.y + dy),
        CGSize::new(r.size.width - 2.0 * dx, r.size.height - 2.0 * dy),
    )
}

#[inline]
pub fn rect_max_x(r: CGRect) -> f64 {
    r.origin.x + r.size.width
}

#[inline]
pub fn rect_max_y(r: CGRect) -> f64 {
    r.origin.y + r.size.height
}

#[inline]
pub fn rect_intersection(a: CGRect, b: CGRect) -> CGRect {
    if rect_is_empty(a) || rect_is_empty(b) {
        return rect_zero();
    }
    let x0 = a.origin.x.max(b.origin.x);
    let y0 = a.origin.y.max(b.origin.y);
    let x1 = rect_max_x(a).min(rect_max_x(b));
    let y1 = rect_max_y(a).min(rect_max_y(b));
    if x1 <= x0 || y1 <= y0 {
        rect_zero()
    } else {
        CGRect::new(CGPoint::new(x0, y0), CGSize::new(x1 - x0, y1 - y0))
    }
}

#[inline]
pub fn rect_union(a: CGRect, b: CGRect) -> CGRect {
    if rect_is_empty(a) {
        return b;
    }
    if rect_is_empty(b) {
        return a;
    }
    let x0 = a.origin.x.min(b.origin.x);
    let y0 = a.origin.y.min(b.origin.y);
    let x1 = rect_max_x(a).max(rect_max_x(b));
    let y1 = rect_max_y(a).max(rect_max_y(b));
    CGRect::new(CGPoint::new(x0, y0), CGSize::new(x1 - x0, y1 - y0))
}

#[inline]
pub fn rect_intersects(a: CGRect, b: CGRect) -> bool {
    !rect_is_empty(rect_intersection(a, b))
}

#[inline]
pub fn point_in_rect(p: CGPoint, r: CGRect) -> bool {
    p.x >= r.origin.x && p.x <= rect_max_x(r) && p.y >= r.origin.y && p.y <= rect_max_y(r)
}

#[inline]
pub fn rects_equal(a: CGRect, b: CGRect) -> bool {
    (a.origin.x - b.origin.x).abs() < 0.01
        && (a.origin.y - b.origin.y).abs() < 0.01
        && (a.size.width - b.size.width).abs() < 0.01
        && (a.size.height - b.size.height).abs() < 0.01
}
