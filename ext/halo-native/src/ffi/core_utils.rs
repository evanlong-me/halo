use super::bindings::*;
use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

#[inline]
pub(super) fn is_self_pid(pid: i32) -> bool {
    pid > 0 && pid == std::process::id() as i32
}

/// Executes `f` on the macOS main thread with a bounded timeout so in-process AppKit/WebKit
/// Accessibility calls (`pid == self_pid`) NEVER run on a background worker thread
/// (which would otherwise trigger `WebKit::crashDueToApplicationCallingMainThreadOnlyWebKitAPIFromBackgroundThread`).
/// Returns `None` in headless processes without `NSApp` or if the main thread exceeds `timeout_ms`.
pub(crate) fn run_on_main_thread_bounded<F, R>(timeout_ms: u32, f: F) -> Option<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    struct Slot<F, R> {
        func: Mutex<Option<F>>,
        result: Mutex<Option<R>>,
        cancelled: AtomicBool,
    }

    unsafe extern "C" fn trampoline<F, R>(ctx: *mut c_void)
    where
        F: FnOnce() -> R + Send + 'static,
        R: Send + 'static,
    {
        if ctx.is_null() {
            return;
        }
        let slot = unsafe { Arc::from_raw(ctx.cast::<Slot<F, R>>()) };
        if slot.cancelled.load(Ordering::Acquire) {
            return;
        }
        let func = slot.func.lock().ok().and_then(|mut g| g.take());
        if let Some(f) = func {
            let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
            if let Ok(val) = res
                && !slot.cancelled.load(Ordering::Acquire)
                && let Ok(mut out) = slot.result.lock()
            {
                *out = Some(val);
            }
        }
    }

    let slot = Arc::new(Slot {
        func: Mutex::new(Some(f)),
        result: Mutex::new(None),
        cancelled: AtomicBool::new(false),
    });
    let raw = Arc::into_raw(Arc::clone(&slot)) as *mut c_void;
    let rc = crate::macos_bridge::run_on_main_with_timeout(trampoline::<F, R>, raw, timeout_ms);
    if rc == 1 {
        return slot.result.lock().ok().and_then(|mut g| g.take());
    }
    slot.cancelled.store(true, Ordering::Release);
    if rc < 0 {
        // Not dispatched (e.g. headless test binary without NSApp): reclaim Arc immediately.
        unsafe {
            drop(Arc::from_raw(raw.cast::<Slot<F, R>>()));
        }
    }
    None
}

#[cfg(test)]
pub(crate) fn is_main_thread() -> bool {
    crate::macos_bridge::is_main_thread()
}

#[allow(dead_code)]
pub(super) fn self_window_hit_at_point(x: f64, y: f64) -> i32 {
    let self_pid = std::process::id() as i32;
    let cursor_pid = crate::cursor_daemon::helper_pid().unwrap_or(0);
    crate::macos_bridge::self_window_hit_at_point(x, y, self_pid, cursor_pid)
}

pub(super) struct CfOwned(pub(super) CFTypeRef);

impl CfOwned {
    pub(super) unsafe fn new(ptr: CFTypeRef) -> Option<Self> {
        if ptr.is_null() {
            None
        } else {
            Some(Self(ptr))
        }
    }
}

impl Drop for CfOwned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

pub(super) fn cf_string(s: &str) -> Option<CfOwned> {
    let bytes = s.as_bytes();
    unsafe {
        let ptr = CFStringCreateWithBytes(
            ptr::null(),
            bytes.as_ptr(),
            bytes.len() as isize,
            kCFStringEncodingUTF8,
            0,
        );
        CfOwned::new(ptr)
    }
}

pub(super) fn cf_string_to_rust(cf: CFTypeRef) -> Option<String> {
    if cf.is_null() {
        return None;
    }
    unsafe {
        if CFGetTypeID(cf) != CFStringGetTypeID() {
            return None;
        }
        let len = CFStringGetLength(cf);
        let cap = (len as usize) * 4 + 1;
        let mut buf = vec![0_i8; cap];
        if CFStringGetCString(cf, buf.as_mut_ptr(), cap as isize, kCFStringEncodingUTF8) != 0 {
            let cstr = std::ffi::CStr::from_ptr(buf.as_ptr());
            Some(cstr.to_string_lossy().into_owned())
        } else {
            None
        }
    }
}

pub(super) fn cf_bool_to_rust(cf: CFTypeRef) -> Option<bool> {
    if cf.is_null() {
        return None;
    }
    unsafe {
        let tid = CFGetTypeID(cf);
        if tid == CFBooleanGetTypeID() {
            return Some(CFBooleanGetValue(cf) != 0);
        }
        if tid == CFNumberGetTypeID() {
            let mut n: i64 = 0;
            if CFNumberGetValue(cf, kCFNumberSInt64Type, (&raw mut n).cast::<c_void>()) != 0 {
                return Some(n != 0);
            }
        }
        None
    }
}

pub(super) fn cf_value_to_string(cf: CFTypeRef) -> Option<String> {
    if cf.is_null() {
        return None;
    }
    if let Some(s) = cf_string_to_rust(cf) {
        return Some(s);
    }
    unsafe {
        let tid = CFGetTypeID(cf);
        if tid == CFBooleanGetTypeID() {
            return Some(if CFBooleanGetValue(cf) != 0 {
                "1".to_string()
            } else {
                "0".to_string()
            });
        }
        if tid == CFNumberGetTypeID() {
            let mut n: i64 = 0;
            if CFNumberGetValue(cf, kCFNumberSInt64Type, (&raw mut n).cast::<c_void>()) != 0 {
                return Some(n.to_string());
            }
            let mut f: f64 = 0.0;
            if CFNumberGetValue(cf, kCFNumberFloat64Type, (&raw mut f).cast::<c_void>()) != 0 {
                return Some(format!("{f:.2}"));
            }
        }
        None
    }
}

pub fn is_accessibility_trusted() -> bool {
    unsafe { AXIsProcessTrusted() != 0 }
}

pub fn request_accessibility_prompt() -> bool {
    unsafe {
        let keys = [kAXTrustedCheckOptionPrompt as *const c_void];
        let values = [kCFBooleanTrue as *const c_void];
        let dict = CFDictionaryCreate(
            ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            (&raw const kCFTypeDictionaryKeyCallBacks).cast::<c_void>(),
            (&raw const kCFTypeDictionaryValueCallBacks).cast::<c_void>(),
        );
        let _owned = CfOwned::new(dict);
        AXIsProcessTrustedWithOptions(dict) != 0
    }
}

pub fn preflight_screen_capture() -> bool {
    unsafe { CGPreflightScreenCaptureAccess() != 0 }
}

pub fn request_screen_capture() -> bool {
    unsafe { CGRequestScreenCaptureAccess() != 0 }
}

pub fn main_display_bounds() -> (f64, f64) {
    unsafe {
        let id = CGMainDisplayID();
        let rect = CGDisplayBounds(id);
        (rect.size.width.max(1.0), rect.size.height.max(1.0))
    }
}

pub fn cursor_location() -> (f64, f64) {
    unsafe {
        let Some(ev) = CfOwned::new(CGEventCreate(ptr::null())) else {
            return (0.0, 0.0);
        };
        let pt = CGEventGetLocation(ev.0);
        (pt.x, pt.y)
    }
}

pub fn warp_cursor(x: f64, y: f64) {
    crate::macos_tools::record_agent_cursor(x, y);
    unsafe {
        let _ = CGWarpMouseCursorPosition(CGPoint { x, y });
    }
}

/// Creates a private isolated `CGEventSource` with zero local-event suppression so Halo's
/// synthetic mouse/keyboard events never inherit stale HID state or trigger macOS's 250ms
/// real-mouse freeze after `CGWarpMouseCursorPosition`.
pub(super) fn private_event_source() -> Option<CfOwned> {
    unsafe {
        let src = CfOwned::new(CGEventSourceCreate(kCGEventSourceStatePrivate))?;
        CGEventSourceSetLocalEventsSuppressionInterval(src.0, 0.0);
        Some(src)
    }
}

#[inline]
pub(super) unsafe fn tag_event(ev: CGEventRef) {
    unsafe {
        CGEventSetIntegerValueField(ev, kCGEventSourceUserData, HALO_EVENT_TAG);
    }
}

