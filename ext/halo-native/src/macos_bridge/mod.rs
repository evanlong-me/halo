//! Pure-Rust macOS bridge replacing `bridge_windows_pb.m` and `bridge_clipboard_ql.m`.
//! Uses `objc2`, `objc2-foundation`, `objc2-app-kit`, and `objc2-quick-look-ui`.

pub(crate) mod pasteboard;
pub(crate) mod quicklook;
pub(crate) mod windows;

use std::ffi::{c_char, c_void};
use std::ptr;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub(crate) type CFTypeRef = *const c_void;
pub(crate) type CFStringRef = *const c_void;
pub(crate) type CFArrayRef = *const c_void;
pub(crate) type CFDictionaryRef = *const c_void;
pub(crate) type CFTypeID = usize;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct CGPoint {
    pub(crate) x: f64,
    pub(crate) y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct CGSize {
    pub(crate) width: f64,
    pub(crate) height: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct CGRect {
    pub(crate) origin: CGPoint,
    pub(crate) size: CGSize,
}

impl CGRect {
    pub(crate) fn contains_point(self, pt: CGPoint) -> bool {
        pt.x >= self.origin.x
            && pt.x < self.origin.x + self.size.width
            && pt.y >= self.origin.y
            && pt.y < self.origin.y + self.size.height
    }

    pub(crate) fn inset(self, dx: f64, dy: f64) -> Self {
        Self {
            origin: CGPoint {
                x: self.origin.x + dx,
                y: self.origin.y + dy,
            },
            size: CGSize {
                width: (self.size.width - 2.0 * dx).max(0.0),
                height: (self.size.height - 2.0 * dy).max(0.0),
            },
        }
    }

    pub(crate) fn intersection_area(self, other: Self) -> f64 {
        let x1 = self.origin.x.max(other.origin.x);
        let y1 = self.origin.y.max(other.origin.y);
        let x2 = (self.origin.x + self.size.width).min(other.origin.x + other.size.width);
        let y2 = (self.origin.y + self.size.height).min(other.origin.y + other.size.height);
        if x2 > x1 && y2 > y1 {
            (x2 - x1) * (y2 - y1)
        } else {
            0.0
        }
    }
}

pub(crate) const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
pub(crate) const K_CF_NUMBER_SINT64_TYPE: isize = 4;
pub(crate) const K_CF_NUMBER_FLOAT64_TYPE: isize = 6;
pub(crate) const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1 << 0;
pub(crate) const K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;

unsafe extern "C" {
    static _dispatch_main_q: c_void;
    static NSApp: *mut c_void;

    fn dispatch_async_f(
        queue: *mut c_void,
        context: *mut c_void,
        work: extern "C" fn(*mut c_void),
    );

    pub(super) fn CFRelease(cf: CFTypeRef);
    pub(super) fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
    pub(super) fn CFStringGetTypeID() -> CFTypeID;
    pub(super) fn CFStringGetCString(
        the_string: CFStringRef,
        buffer: *mut c_char,
        buffer_size: isize,
        encoding: u32,
    ) -> u8;
    pub(super) fn CFNumberGetTypeID() -> CFTypeID;
    pub(super) fn CFNumberGetValue(number: CFTypeRef, the_type: isize, value_ptr: *mut c_void) -> u8;
    pub(super) fn CFBooleanGetTypeID() -> CFTypeID;
    pub(super) fn CFBooleanGetValue(boolean: CFTypeRef) -> u8;
    pub(super) fn CFArrayGetCount(the_array: CFArrayRef) -> isize;
    pub(super) fn CFArrayGetValueAtIndex(the_array: CFArrayRef, idx: isize) -> CFTypeRef;
    pub(super) fn CFDictionaryGetValue(the_dict: CFDictionaryRef, key: *const c_void) -> CFTypeRef;

    pub(super) fn CGEventCreate(source: *const c_void) -> CFTypeRef;
    pub(super) fn CGEventGetLocation(event: CFTypeRef) -> CGPoint;
    pub(super) fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> CFArrayRef;
    pub(super) fn CGRectMakeWithDictionaryRepresentation(
        dict: CFDictionaryRef,
        rect: *mut CGRect,
    ) -> u8;

    pub(super) static kCGWindowOwnerPID: CFStringRef;
    pub(super) static kCGWindowLayer: CFStringRef;
    pub(super) static kCGWindowAlpha: CFStringRef;
    pub(super) static kCGWindowBounds: CFStringRef;
    pub(super) static kCGWindowName: CFStringRef;
    pub(super) static kCGWindowOwnerName: CFStringRef;
    pub(super) static kCGWindowNumber: CFStringRef;
}

pub(crate) fn is_always_excluded_recorder_bundle(lower_bid: &str) -> bool {
    matches!(lower_bid, "io.github.keycastr" | "com.keycastr")
}

pub(crate) fn current_cursor_cg_point() -> CGPoint {
    unsafe {
        let ev = CGEventCreate(ptr::null());
        if ev.is_null() {
            return CGPoint::default();
        }
        let pt = CGEventGetLocation(ev);
        CFRelease(ev);
        pt
    }
}

pub(super) unsafe fn cf_dict_string(dict: CFDictionaryRef, key: CFStringRef) -> String {
    if dict.is_null() || key.is_null() {
        return String::new();
    }
    let val = unsafe { CFDictionaryGetValue(dict, key) };
    if val.is_null() || unsafe { CFGetTypeID(val) != CFStringGetTypeID() } {
        return String::new();
    }
    let mut buf = [0u8; 512];
    let ok = unsafe {
        CFStringGetCString(
            val,
            buf.as_mut_ptr().cast::<c_char>(),
            buf.len() as isize,
            K_CF_STRING_ENCODING_UTF8,
        )
    };
    if ok == 0 {
        return String::new();
    }
    let nul = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..nul]).to_string()
}

pub(super) unsafe fn cf_dict_i64(dict: CFDictionaryRef, key: CFStringRef) -> Option<i64> {
    if dict.is_null() || key.is_null() {
        return None;
    }
    let val = unsafe { CFDictionaryGetValue(dict, key) };
    if val.is_null() {
        return None;
    }
    let tid = unsafe { CFGetTypeID(val) };
    if tid == unsafe { CFBooleanGetTypeID() } {
        return Some(i64::from(unsafe { CFBooleanGetValue(val) } != 0));
    }
    if tid == unsafe { CFNumberGetTypeID() } {
        let mut out: i64 = 0;
        let ok = unsafe {
            CFNumberGetValue(val, K_CF_NUMBER_SINT64_TYPE, (&raw mut out).cast::<c_void>())
        };
        if ok != 0 {
            return Some(out);
        }
    }
    None
}

pub(super) unsafe fn cf_dict_f64(dict: CFDictionaryRef, key: CFStringRef) -> Option<f64> {
    if dict.is_null() || key.is_null() {
        return None;
    }
    let val = unsafe { CFDictionaryGetValue(dict, key) };
    if val.is_null() {
        return None;
    }
    if unsafe { CFGetTypeID(val) == CFNumberGetTypeID() } {
        let mut out: f64 = 0.0;
        let ok = unsafe {
            CFNumberGetValue(val, K_CF_NUMBER_FLOAT64_TYPE, (&raw mut out).cast::<c_void>())
        };
        if ok != 0 {
            return Some(out);
        }
    }
    None
}

pub(super) unsafe fn cf_dict_rect(dict: CFDictionaryRef, key: CFStringRef) -> Option<CGRect> {
    let bounds = unsafe { CFDictionaryGetValue(dict, key) };
    if bounds.is_null() {
        return None;
    }
    let mut rect = CGRect::default();
    if unsafe { CGRectMakeWithDictionaryRepresentation(bounds, &raw mut rect) } != 0 {
        Some(rect)
    } else {
        None
    }
}

pub(crate) fn is_main_thread() -> bool {
    unsafe { libc::pthread_main_np() != 0 }
}

pub(super) fn dispatch_main_async<F: FnOnce() + Send + 'static>(f: F) {
    extern "C" fn trampoline<F: FnOnce() + Send + 'static>(ctx: *mut c_void) {
        let boxed = unsafe { Box::from_raw(ctx.cast::<F>()) };
        objc2::rc::autoreleasepool(|_| boxed());
    }
    let raw = Box::into_raw(Box::new(f)).cast::<c_void>();
    unsafe {
        let queue = (&raw const _dispatch_main_q).cast_mut();
        dispatch_async_f(queue, raw, trampoline::<F>);
    }
}

pub(crate) fn run_on_main_with_timeout(
    func: unsafe extern "C" fn(*mut c_void),
    ctx: *mut c_void,
    timeout_ms: u32,
) -> i32 {
    if is_main_thread() {
        objc2::rc::autoreleasepool(|_| unsafe { func(ctx) });
        return 1;
    }
    if unsafe { NSApp.is_null() } {
        return -1;
    }
    struct Job {
        func: unsafe extern "C" fn(*mut c_void),
        ctx: *mut c_void,
        done: Arc<(Mutex<bool>, Condvar)>,
    }
    unsafe impl Send for Job {}
    extern "C" fn run_job(raw: *mut c_void) {
        let job = unsafe { Box::from_raw(raw.cast::<Job>()) };
        objc2::rc::autoreleasepool(|_| unsafe { (job.func)(job.ctx) });
        let (lock, cv) = &*job.done;
        let mut finished = lock.lock().unwrap_or_else(|e| e.into_inner());
        *finished = true;
        cv.notify_all();
    }
    let done = Arc::new((Mutex::new(false), Condvar::new()));
    let job = Box::new(Job {
        func,
        ctx,
        done: Arc::clone(&done),
    });
    let raw = Box::into_raw(job).cast::<c_void>();
    unsafe {
        let queue = (&raw const _dispatch_main_q).cast_mut();
        dispatch_async_f(queue, raw, run_job);
    }
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(1) as u64);
    let (lock, cv) = &*done;
    let mut finished = lock.lock().unwrap_or_else(|e| e.into_inner());
    while !*finished {
        let now = Instant::now();
        if now >= deadline {
            return 0;
        }
        let (next, res) = cv
            .wait_timeout(finished, deadline - now)
            .unwrap_or_else(|e| e.into_inner());
        finished = next;
        if res.timed_out() && !*finished {
            return 0;
        }
    }
    1
}

/// Thread-safe CGWindowList probe checking whether any on-screen Halo window covers `(x, y)`.
/// Returns: 2 = topmost, 1 = underneath another window, 0 = none.
pub(crate) fn self_window_hit_at_point(x: f64, y: f64, self_pid: i32, cursor_pid: i32) -> i32 {
    if self_pid <= 0 {
        return 0;
    }
    let pt = CGPoint { x, y };
    let list = unsafe {
        CGWindowListCopyWindowInfo(
            K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS,
            0,
        )
    };
    if list.is_null() {
        return 0;
    }
    let mut saw_other_topmost = false;
    let mut result = 0;
    unsafe {
        let count = CFArrayGetCount(list);
        for i in 0..count {
            let info = CFArrayGetValueAtIndex(list, i);
            let Some(pid_i64) = cf_dict_i64(info, kCGWindowOwnerPID) else {
                continue;
            };
            let pid = pid_i64 as i32;
            if pid <= 0 || (cursor_pid > 0 && pid == cursor_pid) {
                continue;
            }
            if let Some(alpha) = cf_dict_f64(info, kCGWindowAlpha)
                && alpha < 0.01
            {
                continue;
            }
            let Some(rect) = cf_dict_rect(info, kCGWindowBounds) else {
                continue;
            };
            if rect.size.width < 4.0 || rect.size.height < 4.0 {
                continue;
            }
            let is_self = pid == self_pid;
            let test_rect = if is_self { rect.inset(-4.0, -4.0) } else { rect };
            if !test_rect.contains_point(pt) {
                continue;
            }
            if is_self {
                result = if saw_other_topmost { 1 } else { 2 };
                break;
            }
            saw_other_topmost = true;
        }
        CFRelease(list);
    }
    result
}
