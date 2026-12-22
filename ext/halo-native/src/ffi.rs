//! macOS CoreGraphics, CoreFoundation, and ApplicationServices FFI bindings.

#![allow(non_upper_case_globals)]

#[cfg(target_os = "macos")]
mod mac {
    use std::collections::VecDeque;
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::{Duration, Instant};

    static HOVER_KEEPALIVE_GEN: AtomicU64 = AtomicU64::new(0);

    /// Stops any active hover keep-alive micro-jiggle thread immediately.
    pub fn stop_hover_keep_alive() {
        HOVER_KEEPALIVE_GEN.fetch_add(1, Ordering::SeqCst);
    }

    /// Keeps macOS / Chromium / WebKit video player hover controls & progress bars awake while
    /// Halo thinks or speaks between steps. Checks real cursor position before every tick and
    /// immediately yields if the user moves their physical mouse (>10pt) or a new action begins.
    pub fn start_hover_keep_alive(x: f64, y: f64, duration_ms: u64) {
        if cfg!(test) || duration_ms == 0 {
            return;
        }
        let my_gen = HOVER_KEEPALIVE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let clamped_ms = duration_ms.clamp(800, 15_000);
        thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_millis(clamped_ms);
            let mut phase = false;
            while Instant::now() < deadline {
                // Sleep in short slices so cancellation/new-action stops promptly
                let slice_end = (Instant::now() + Duration::from_millis(620)).min(deadline);
                while Instant::now() < slice_end {
                    if HOVER_KEEPALIVE_GEN.load(Ordering::SeqCst) != my_gen {
                        return;
                    }
                    thread::sleep(Duration::from_millis(60));
                }
                if HOVER_KEEPALIVE_GEN.load(Ordering::SeqCst) != my_gen {
                    return;
                }
                let (cx, cy) = cursor_location();
                if (cx - x).hypot(cy - y) > 10.0 {
                    // User moved physical mouse — immediately yield without touching cursor
                    return;
                }
                let src = private_event_source();
                let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
                let offset = if phase { 0.5 } else { -0.5 };
                phase = !phase;
                post_tagged_mouse_moved_delta(src_ptr, x + offset, y, offset * 2.0, 0.0);
                thread::sleep(Duration::from_millis(8));
                if HOVER_KEEPALIVE_GEN.load(Ordering::SeqCst) != my_gen {
                    return;
                }
                post_tagged_mouse_moved_delta(src_ptr, x, y, -offset * 2.0, 0.0);
            }
        });
    }

    pub type CFTypeRef = *const c_void;
    pub type CFStringRef = *const c_void;
    pub type CFArrayRef = *const c_void;
    pub type CFDictionaryRef = *const c_void;
    pub type AXUIElementRef = *const c_void;
    pub type CGEventRef = *const c_void;

    const kCFStringEncodingUTF8: u32 = 0x0800_0100;
    const kCFNumberSInt64Type: i32 = 4;
    const kCFNumberFloat64Type: i32 = 6;
    const kAXErrorSuccess: i32 = 0;
    const kAXValueTypeCGPoint: u32 = 1;
    const kAXValueTypeCGSize: u32 = 2;

    const kCGHIDEventTap: u32 = 0;
    const kCGEventSourceStatePrivate: i32 = -1;
    const kCGMouseEventClickState: u32 = 1;
    const kCGMouseEventDeltaX: u32 = 4;
    const kCGMouseEventDeltaY: u32 = 5;
    const kCGTabletEventPointPressure: u32 = 18;
    const kCGEventTargetUnixProcessID: u32 = 40;
    const kCGEventSourceUserData: u32 = 42;
    const kCGEventWindowUnderMousePointerLegacy: u32 = 51;
    const kCGScrollEventUnitLine: u32 = 1;
    const kCGMouseEventPressure: u32 = 87;
    const kCGMouseEventSubtype: u32 = 89;
    const kCGEventMouseSubtypeTabletPoint: i64 = 1;
    const kCGMouseEventWindowUnderMousePointer: u32 = 91;
    const kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent: u32 = 92;

    /// Magic tag stamped into `kCGEventSourceUserData` on every synthetic Halo CGEvent so
    /// Halo's own hotkey tap (`ptt_daemon`) and cursor overlay (`halo-cursor`) never mistake
    /// synthetic input for real user hardware input.
    pub const HALO_EVENT_TAG: i64 = 0x4841_4C4F_5359_4E54;

    // CGEventType
    const kCGEventLeftMouseDown: u32 = 1;
    const kCGEventLeftMouseUp: u32 = 2;
    const kCGEventRightMouseDown: u32 = 3;
    const kCGEventRightMouseUp: u32 = 4;
    const kCGEventMouseMoved: u32 = 5;
    const kCGEventLeftMouseDragged: u32 = 6;
    const kCGEventRightMouseDragged: u32 = 7;
    const kCGEventOtherMouseDown: u32 = 25;
    const kCGEventOtherMouseUp: u32 = 26;

    // CGMouseButton
    const kCGMouseButtonLeft: u32 = 0;
    const kCGMouseButtonRight: u32 = 1;
    const kCGMouseButtonCenter: u32 = 2;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum MouseButton {
        Left,
        Right,
        Middle,
    }

    // CGEventFlags
    pub const kCGEventFlagMaskShift: u64 = 0x0002_0000;
    pub const kCGEventFlagMaskControl: u64 = 0x0004_0000;
    pub const kCGEventFlagMaskAlternate: u64 = 0x0008_0000;
    pub const kCGEventFlagMaskCommand: u64 = 0x0010_0000;
    pub const kCGEventFlagMaskSecondaryFn: u64 = 0x0080_0000;

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    pub struct CGPoint {
        pub x: f64,
        pub y: f64,
    }

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    pub struct CGSize {
        pub width: f64,
        pub height: f64,
    }

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    pub struct CGRect {
        pub origin: CGPoint,
        pub size: CGSize,
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        static kCFBooleanTrue: CFTypeRef;
        static kCFTypeDictionaryKeyCallBacks: u8;
        static kCFTypeDictionaryValueCallBacks: u8;

        fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
        fn CFRelease(cf: CFTypeRef);
        fn CFGetTypeID(cf: CFTypeRef) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFArrayGetTypeID() -> usize;
        fn CFBooleanGetTypeID() -> usize;
        fn CFBooleanGetValue(boolean: CFTypeRef) -> u8;
        fn CFNumberGetTypeID() -> usize;
        fn CFNumberGetValue(number: CFTypeRef, the_type: i32, value_ptr: *mut c_void) -> u8;
        fn CFStringCreateWithBytes(
            alloc: *const c_void,
            bytes: *const u8,
            num_bytes: isize,
            encoding: u32,
            is_external_representation: u8,
        ) -> CFStringRef;
        fn CFStringGetLength(the_string: CFStringRef) -> isize;
        fn CFStringGetCString(
            the_string: CFStringRef,
            buffer: *mut i8,
            buffer_size: isize,
            encoding: u32,
        ) -> u8;
        fn CFArrayGetCount(the_array: CFArrayRef) -> isize;
        fn CFArrayGetValueAtIndex(the_array: CFArrayRef, idx: isize) -> *const c_void;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> CFDictionaryRef;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        static kAXTrustedCheckOptionPrompt: CFStringRef;

        fn AXIsProcessTrusted() -> u8;
        fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> u8;
        fn AXUIElementCreateSystemWide() -> AXUIElementRef;
        fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
        fn AXUIElementCopyElementAtPosition(
            application: AXUIElementRef,
            x: f32,
            y: f32,
            element: *mut AXUIElementRef,
        ) -> i32;
        fn AXUIElementCopyAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: *mut CFTypeRef,
        ) -> i32;
        fn AXUIElementSetAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: CFTypeRef,
        ) -> i32;
        fn AXUIElementSetMessagingTimeout(
            element: AXUIElementRef,
            timeout_in_seconds: f32,
        ) -> i32;
        fn AXUIElementGetPid(element: AXUIElementRef, pid: *mut i32) -> i32;
        fn AXValueGetValue(value: CFTypeRef, the_type: u32, value_ptr: *mut c_void) -> u8;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> u8;
        fn CGRequestScreenCaptureAccess() -> u8;

        fn CGMainDisplayID() -> u32;
        fn CGDisplayBounds(display: u32) -> CGRect;
        fn CGWarpMouseCursorPosition(new_cursor_position: CGPoint) -> i32;

        fn CGEventSourceCreate(state_id: i32) -> *const c_void;
        fn CGEventSourceSetLocalEventsSuppressionInterval(source: *const c_void, seconds: f64);
        fn CGEventCreate(source: *const c_void) -> CGEventRef;
        fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
        fn CGEventSetLocation(event: CGEventRef, location: CGPoint);
        fn CGEventCreateMouseEvent(
            source: *const c_void,
            mouse_type: u32,
            mouse_cursor_position: CGPoint,
            mouse_button: u32,
        ) -> CGEventRef;
        fn CGEventCreateScrollWheelEvent(
            source: *const c_void,
            units: u32,
            wheel_count: u32,
            wheel1: i32,
            ...
        ) -> CGEventRef;
        fn CGEventCreateKeyboardEvent(
            source: *const c_void,
            virtual_key: u16,
            key_down: u8,
        ) -> CGEventRef;
        fn CGEventKeyboardSetUnicodeString(
            event: CGEventRef,
            string_length: usize,
            unicode_string: *const u16,
        );
        fn CGEventSetFlags(event: CGEventRef, flags: u64);
        fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
        fn CGEventSetDoubleValueField(event: CGEventRef, field: u32, value: f64);
        fn CGEventPost(tap: u32, event: CGEventRef);
        fn CGEventPostToPid(pid: i32, event: CGEventRef);

        fn halo_pb_begin_transient_text(utf8_text: *const std::ffi::c_char, out_change_count: *mut i64) -> *mut c_void;
        fn halo_pb_restore_snapshot(snapshot_handle: *mut c_void, expected_change_count: i64);
        #[cfg(test)]
        fn halo_is_main_thread() -> i32;
        fn halo_run_on_main_with_timeout(
            func: unsafe extern "C" fn(*mut c_void),
            ctx: *mut c_void,
            timeout_ms: u32,
        ) -> i32;
        fn halo_self_window_hit_at_point(
            x: f64,
            y: f64,
            self_pid: i32,
            cursor_pid: i32,
        ) -> i32;
    }

    #[inline]
    fn is_self_pid(pid: i32) -> bool {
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
        let rc = unsafe { halo_run_on_main_with_timeout(trampoline::<F, R>, raw, timeout_ms) };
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
        unsafe { halo_is_main_thread() != 0 }
    }

    fn self_window_hit_at_point(x: f64, y: f64) -> i32 {
        let self_pid = std::process::id() as i32;
        let cursor_pid = crate::cursor_daemon::helper_pid().unwrap_or(0);
        unsafe { halo_self_window_hit_at_point(x, y, self_pid, cursor_pid) }
    }

    struct CfOwned(CFTypeRef);

    impl CfOwned {
        unsafe fn new(ptr: CFTypeRef) -> Option<Self> {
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

    fn cf_string(s: &str) -> Option<CfOwned> {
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

    fn cf_string_to_rust(cf: CFTypeRef) -> Option<String> {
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

    fn cf_bool_to_rust(cf: CFTypeRef) -> Option<bool> {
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

    fn cf_value_to_string(cf: CFTypeRef) -> Option<String> {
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
        crate::mac_tools::record_agent_cursor(x, y);
        unsafe {
            let _ = CGWarpMouseCursorPosition(CGPoint { x, y });
        }
    }

    /// Creates a private isolated `CGEventSource` with zero local-event suppression so Halo's
    /// synthetic mouse/keyboard events never inherit stale HID state or trigger macOS's 250ms
    /// real-mouse freeze after `CGWarpMouseCursorPosition`.
    fn private_event_source() -> Option<CfOwned> {
        unsafe {
            let src = CfOwned::new(CGEventSourceCreate(kCGEventSourceStatePrivate))?;
            CGEventSourceSetLocalEventsSuppressionInterval(src.0, 0.0);
            Some(src)
        }
    }

    #[inline]
    unsafe fn tag_event(ev: CGEventRef) {
        unsafe {
            CGEventSetIntegerValueField(ev, kCGEventSourceUserData, HALO_EVENT_TAG);
        }
    }

    /// Posts a tagged `kCGEventMouseMoved` at `(x, y)` using our private event source so
    /// macOS WindowServer immediately invokes `cursorUpdate:` for whatever window sits beneath
    /// the user's real physical pointer (clearing any leaked I-beam/edit cursor shape!).
    fn post_tagged_mouse_moved_delta(src_ptr: *const c_void, x: f64, y: f64, dx: f64, dy: f64) {
        unsafe {
            if let Some(ev) = CfOwned::new(CGEventCreateMouseEvent(
                src_ptr,
                kCGEventMouseMoved,
                CGPoint { x, y },
                kCGMouseButtonLeft,
            )) {
                tag_event(ev.0);
                let idx = dx.round() as i64;
                let idy = dy.round() as i64;
                if idx != 0 || idy != 0 {
                    CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaX, idx);
                    CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaY, idy);
                }
                CGEventPost(kCGHIDEventTap, ev.0);
            }
        }
    }

    #[inline]
    unsafe fn stamp_target_window(ev: CGEventRef, pid: i32, window_number: i64) {
        unsafe {
            if pid > 0 {
                CGEventSetIntegerValueField(ev, kCGEventTargetUnixProcessID, pid as i64);
            }
            if window_number > 0 {
                CGEventSetIntegerValueField(ev, kCGEventWindowUnderMousePointerLegacy, window_number);
                CGEventSetIntegerValueField(ev, kCGMouseEventWindowUnderMousePointer, window_number);
                CGEventSetIntegerValueField(
                    ev,
                    kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent,
                    window_number,
                );
            }
        }
    }

    fn post_tagged_mouse_moved_to_pid(
        src_ptr: *const c_void,
        pid: i32,
        window_number: i64,
        x: f64,
        y: f64,
        dx: f64,
        dy: f64,
    ) {
        if pid <= 0 {
            return;
        }
        unsafe {
            if let Some(ev) = CfOwned::new(CGEventCreateMouseEvent(
                src_ptr,
                kCGEventMouseMoved,
                CGPoint { x, y },
                kCGMouseButtonLeft,
            )) {
                tag_event(ev.0);
                stamp_target_window(ev.0, pid, window_number);
                let idx = dx.round() as i64;
                let idy = dy.round() as i64;
                if idx != 0 || idy != 0 {
                    CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaX, idx);
                    CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaY, idy);
                }
                CGEventPostToPid(pid, ev.0);
            }
        }
    }

    fn post_tagged_mouse_moved(src_ptr: *const c_void, x: f64, y: f64) {
        post_tagged_mouse_moved_delta(src_ptr, x, y, 0.0, 0.0);
    }

    /// Re-syncs the user's real physical cursor shape at its current location when it is
    /// parked away from the simulated cursor's editing target. Uses a sub-pixel MouseMoved
    /// pair so WindowServer always refreshes cursor rects instead of deduplicating a 0-delta move.
    pub fn refresh_real_cursor_shape_away_from(sim_x: f64, sim_y: f64) {
        let (rx, ry) = cursor_location();
        if (rx - sim_x).hypot(ry - sim_y) < 18.0 {
            return;
        }
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        post_tagged_mouse_moved(src_ptr, rx + 0.5, ry);
        post_tagged_mouse_moved(src_ptr, rx, ry);
    }

    /// Glides the real macOS OS pointer AND Halo's virtual cursor in 1:1 120Hz lockstep along a
    /// natural eased micro-arc curve so native `:hover`, video player controls, tooltips, and
    /// cursor rects respond identically to a real Mac mouse.
    /// Returns `true` if completed, or `false` if interrupted by `is_cancelled`.
    #[allow(clippy::too_many_arguments)]
    fn stream_real_pointer_glide<F, C>(
        src_ptr: *const c_void,
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
        duration_ms: u64,
        mut on_step: F,
        mut is_cancelled: C,
    ) -> bool
    where
        F: FnMut(f64, f64),
        C: FnMut() -> bool,
    {
        if is_cancelled() {
            return false;
        }
        let _mouse_op_guard = crate::mac_tools::AgentMouseOpGuard::enter();
        if duration_ms == 0 {
            warp_cursor(to_x, to_y);
            crate::mac_tools::record_agent_cursor(to_x, to_y);
            post_tagged_mouse_moved_delta(src_ptr, to_x, to_y, to_x - from_x, to_y - from_y);
            on_step(to_x, to_y);
            return true;
        }

        const FRAME_MS: u64 = 8; // ~125Hz smooth continuous native pointer glide
        let total_dur = Duration::from_millis(duration_ms);
        let t0 = Instant::now();
        let mut prev_x = from_x;
        let mut prev_y = from_y;

        warp_cursor(from_x, from_y);
        crate::mac_tools::record_agent_cursor(from_x, from_y);
        post_tagged_mouse_moved_delta(src_ptr, from_x, from_y, 0.0, 0.0);
        on_step(from_x, from_y);

        let mut frame_idx: u64 = 1;
        loop {
            if is_cancelled() {
                return false;
            }
            let target_t = Duration::from_millis(frame_idx.saturating_mul(FRAME_MS));
            let sleep_target = if target_t < total_dur { target_t } else { total_dur };
            let now_elapsed = t0.elapsed();
            if sleep_target > now_elapsed {
                thread::sleep(sleep_target - now_elapsed);
            }
            if is_cancelled() {
                return false;
            }
            let elapsed = t0.elapsed();
            let raw_t = (elapsed.as_secs_f64() / total_dur.as_secs_f64()).clamp(0.0, 1.0);
            let done = raw_t >= 1.0 || sleep_target >= total_dur;
            let (px, py) = if done {
                (to_x, to_y)
            } else {
                crate::mac_tools::sample_natural_arc_point(from_x, from_y, to_x, to_y, raw_t)
            };
            let dx = px - prev_x;
            let dy = py - prev_y;
            prev_x = px;
            prev_y = py;
            warp_cursor(px, py);
            crate::mac_tools::record_agent_cursor(px, py);
            post_tagged_mouse_moved_delta(src_ptr, px, py, dx, dy);
            on_step(px, py);
            if done {
                return true;
            }
            frame_idx += 1;
        }
    }

    /// Glides the real macOS OS pointer & Halo's virtual cursor at 120Hz to `(to_x, to_y)` and
    /// stays parked natively on target so hover controls, video progress bars, and tooltips stay visible!
    #[allow(clippy::too_many_arguments)]
    pub fn mouse_move_continuous<F, A, C>(
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
        glide_ms: u64,
        target_pid: i32,
        target_window: i64,
        on_step: F,
        mut on_arrived: A,
        is_cancelled: C,
    ) -> bool
    where
        F: FnMut(f64, f64),
        A: FnMut(f64, f64),
        C: FnMut() -> bool,
    {
        stop_hover_keep_alive();
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        let completed = stream_real_pointer_glide(
            src_ptr,
            from_x,
            from_y,
            to_x,
            to_y,
            glide_ms,
            on_step,
            is_cancelled,
        );
        if completed {
            // Reinforce arrival hover directly on target window too (helps unfocused Chromium/Electron windows)
            if target_pid > 0 && target_window > 0 {
                post_tagged_mouse_moved_to_pid(
                    src_ptr,
                    target_pid,
                    target_window,
                    to_x,
                    to_y,
                    0.5,
                    0.0,
                );
            }
            on_arrived(to_x, to_y);
        }
        completed
    }

    /// Glides the real macOS cursor smoothly across a short writing step (e.g., character-by-character
    /// on-screen writing) without stopping hover or emitting clicks.
    pub fn mouse_write_step<C>(
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
        step_ms: u64,
        is_cancelled: C,
    ) -> bool
    where
        C: FnMut() -> bool,
    {
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        stream_real_pointer_glide(
            src_ptr,
            from_x,
            from_y,
            to_x,
            to_y,
            step_ms.max(8),
            |_, _| {},
            is_cancelled,
        )
    }

    fn sample_polyline_at_arc(pts: &[(f64, f64)], cum: &[f64], target_arc: f64) -> (f64, f64) {
        if pts.is_empty() {
            return (0.0, 0.0);
        }
        if pts.len() == 1 || target_arc <= 0.0 {
            return pts[0];
        }
        let total = *cum.last().unwrap_or(&0.0);
        if total <= 1e-6 || target_arc >= total {
            return *pts.last().unwrap_or(&pts[0]);
        }
        let mut lo = 0usize;
        let mut hi = cum.len().saturating_sub(1);
        while lo + 1 < hi {
            let mid = (lo + hi) / 2;
            if cum[mid] <= target_arc {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let seg_len = (cum[hi] - cum[lo]).max(1e-6);
        let frac = ((target_arc - cum[lo]) / seg_len).clamp(0.0, 1.0);
        let (x0, y0) = pts[lo];
        let (x1, y1) = pts[hi];
        (x0 + (x1 - x0) * frac, y0 + (y1 - y0) * frac)
    }

    /// Glides the real macOS OS pointer smoothly to the start of `strokes[0]`, then traces EVERY
    /// stroke at ~125Hz while moving the real hardware cursor and emitting lockstep vertices to
    /// `on_trace_point(px, py, new_stroke, progress)` so the annotation ink appears frame-by-frame
    /// right underneath the real cursor tip.
    /// Returns `(completed, end_x, end_y)`.
    #[allow(clippy::too_many_arguments)]
    pub fn mouse_trace_annotation_strokes<A, D, T, C>(
        anchor_x: f64,
        anchor_y: f64,
        strokes: &[Vec<(f64, f64)>],
        approach_ms: u64,
        draw_ms: u64,
        mut on_approach_step: A,
        on_pen_down: D,
        mut on_trace_point: T,
        mut is_cancelled: C,
    ) -> (bool, f64, f64)
    where
        A: FnMut(f64, f64),
        D: FnOnce(),
        T: FnMut(f64, f64, bool, f64),
        C: FnMut() -> bool,
    {
        stop_hover_keep_alive();
        let non_empty: Vec<&[(f64, f64)]> = strokes
            .iter()
            .filter(|s| s.len() >= 2)
            .map(Vec::as_slice)
            .collect();
        if non_empty.is_empty() {
            return (true, anchor_x, anchor_y);
        }

        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        let (start_x, start_y) = non_empty[0][0];

        // 1. Natural wrist-arc approach from current real cursor position to stroke start
        if !stream_real_pointer_glide(
            src_ptr,
            anchor_x,
            anchor_y,
            start_x,
            start_y,
            approach_ms,
            &mut on_approach_step,
            &mut is_cancelled,
        ) {
            let (cx, cy) = cursor_location();
            return (false, cx, cy);
        }
        if is_cancelled() {
            return (false, start_x, start_y);
        }

        // Precompute cumulative arc lengths per stroke for uniform natural drawing speed
        let mut stroke_cums: Vec<Vec<f64>> = Vec::with_capacity(non_empty.len());
        let mut stroke_lens: Vec<f64> = Vec::with_capacity(non_empty.len());
        let mut total_arc = 0.0_f64;
        for pts in &non_empty {
            let mut cum = Vec::with_capacity(pts.len());
            cum.push(0.0);
            let mut acc = 0.0_f64;
            for w in pts.windows(2) {
                acc += (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1);
                cum.push(acc);
            }
            stroke_lens.push(acc.max(1.0));
            total_arc += acc.max(1.0);
            stroke_cums.push(cum);
        }
        let safe_total_arc = total_arc.max(1.0);

        // 2. Pen touchdown callback (initializes overlay & plays subtle tactile point SFX)
        on_pen_down();

        const FRAME_MS: u64 = 8; // ~125Hz lockstep cursor + ink tracing
        let mut cur_x = start_x;
        let mut cur_y = start_y;
        let mut completed_arc = 0.0_f64;

        for (stroke_idx, pts) in non_empty.iter().enumerate() {
            if is_cancelled() {
                return (false, cur_x, cur_y);
            }
            let (sx, sy) = pts[0];

            // Pen-up smooth hop between disconnected strokes (e.g. left '[' -> right ']', arrow wings)
            if stroke_idx > 0 {
                let hop_dist = (sx - cur_x).hypot(sy - cur_y);
                if hop_dist > 3.5 {
                    let hop_ms = (55.0 + hop_dist * 0.16).clamp(65.0, 135.0).round() as u64;
                    if !stream_real_pointer_glide(
                        src_ptr,
                        cur_x,
                        cur_y,
                        sx,
                        sy,
                        hop_ms,
                        &mut on_approach_step,
                        &mut is_cancelled,
                    ) {
                        let (cx, cy) = cursor_location();
                        return (false, cx, cy);
                    }
                    cur_x = sx;
                    cur_y = sy;
                }
            }

            let s_len = stroke_lens[stroke_idx];
            let s_ms = (((s_len / safe_total_arc) * (draw_ms as f64)).max(90.0))
                .min(1200.0)
                .round() as u64;
            let s_dur = Duration::from_millis(s_ms);
            let t0 = Instant::now();

            // Emit initial vertex of this stroke
            warp_cursor(sx, sy);
            post_tagged_mouse_moved_delta(src_ptr, sx, sy, sx - cur_x, sy - cur_y);
            cur_x = sx;
            cur_y = sy;
            let start_prog = (completed_arc / safe_total_arc).clamp(0.01, 0.99);
            on_trace_point(sx, sy, true, start_prog);

            let mut frame_idx: u64 = 1;
            loop {
                if is_cancelled() {
                    return (false, cur_x, cur_y);
                }
                let target_t = Duration::from_millis(frame_idx.saturating_mul(FRAME_MS));
                let sleep_target = if target_t < s_dur { target_t } else { s_dur };
                let now_elapsed = t0.elapsed();
                if sleep_target > now_elapsed {
                    thread::sleep(sleep_target - now_elapsed);
                }
                if is_cancelled() {
                    return (false, cur_x, cur_y);
                }
                let elapsed = t0.elapsed();
                let raw_t = (elapsed.as_secs_f64() / s_dur.as_secs_f64()).clamp(0.0, 1.0);
                let done = raw_t >= 1.0 || sleep_target >= s_dur;
                // Natural hand-drawing velocity: gentle ease-in/out blended with steady mid-stroke flow
                let eased = if done {
                    1.0
                } else {
                    0.35 * raw_t + 0.65 * crate::mac_tools::ease_in_out_natural(raw_t)
                };
                let (px, py) = if done {
                    *pts.last().unwrap_or(&(sx, sy))
                } else {
                    sample_polyline_at_arc(pts, &stroke_cums[stroke_idx], eased * s_len)
                };
                let dx = px - cur_x;
                let dy = py - cur_y;
                cur_x = px;
                cur_y = py;
                warp_cursor(px, py);
                post_tagged_mouse_moved_delta(src_ptr, px, py, dx, dy);
                let global_prog = ((completed_arc + eased * s_len) / safe_total_arc).clamp(0.02, 1.0);
                on_trace_point(px, py, false, global_prog);
                if done {
                    break;
                }
                frame_idx += 1;
            }
            completed_arc += s_len;
        }

        (true, cur_x, cur_y)
    }

    /// Glides the real macOS OS pointer & Halo's virtual cursor at 120Hz to `(to_x, to_y)`,
    /// executes the click cleanly, and keeps the cursor parked at `(to_x, to_y)` for fluid
    /// continuous multi-step operations (never warping back to trigger accidental `mouseleave`).
    #[allow(clippy::too_many_arguments)]
    pub fn mouse_click_with_cb<G, F, E, C>(
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
        glide_ms: u64,
        button: MouseButton,
        clicks: u32,
        modifiers: u64,
        on_glide_step: G,
        mut on_click: F,
        mut on_finish: E,
        mut is_cancelled: C,
    ) -> bool
    where
        G: FnMut(f64, f64),
        F: FnMut(u32),
        E: FnMut(),
        C: FnMut() -> bool,
    {
        stop_hover_keep_alive();
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        if !stream_real_pointer_glide(
            src_ptr,
            from_x,
            from_y,
            to_x,
            to_y,
            glide_ms,
            on_glide_step,
            &mut is_cancelled,
        ) {
            on_finish();
            return false;
        }
        if is_cancelled() {
            on_finish();
            return false;
        }

        let (down_type, up_type, btn) = match button {
            MouseButton::Right => (kCGEventRightMouseDown, kCGEventRightMouseUp, kCGMouseButtonRight),
            MouseButton::Middle => (kCGEventOtherMouseDown, kCGEventOtherMouseUp, kCGMouseButtonCenter),
            MouseButton::Left => (kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGMouseButtonLeft),
        };
        let pt = CGPoint { x: to_x, y: to_y };
        let count = clicks.clamp(1, 3);
        unsafe {
            warp_cursor(to_x, to_y);
            post_tagged_mouse_moved(src_ptr, to_x, to_y);
            thread::sleep(Duration::from_millis(6));
            if is_cancelled() {
                on_finish();
                return false;
            }
            for state in 1..=count {
                on_click(state);
                if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, down_type, pt, btn)) {
                    tag_event(down.0);
                    CGEventSetFlags(down.0, modifiers);
                    CGEventSetIntegerValueField(down.0, kCGMouseEventClickState, state as i64);
                    CGEventPost(kCGHIDEventTap, down.0);
                }
                thread::sleep(Duration::from_millis(12));
                if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, up_type, pt, btn)) {
                    tag_event(up.0);
                    CGEventSetFlags(up.0, modifiers);
                    CGEventSetIntegerValueField(up.0, kCGMouseEventClickState, state as i64);
                    CGEventPost(kCGHIDEventTap, up.0);
                }
                if state < count {
                    thread::sleep(Duration::from_millis(32));
                }
            }
        }
        thread::sleep(Duration::from_millis(4));
        on_finish();
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub fn mouse_drag<A, S, D, E, C>(
        anchor_x: f64,
        anchor_y: f64,
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
        approach_ms: u64,
        drag_ms: u64,
        right_button: bool,
        modifiers: u64,
        on_approach_step: A,
        mut on_drag_start: S,
        mut on_drag_step: D,
        mut on_drag_end: E,
        mut is_cancelled: C,
    ) -> bool
    where
        A: FnMut(f64, f64),
        S: FnMut(f64, f64),
        D: FnMut(f64, f64),
        E: FnMut(f64, f64),
        C: FnMut() -> bool,
    {
        stop_hover_keep_alive();
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        if !stream_real_pointer_glide(
            src_ptr,
            anchor_x,
            anchor_y,
            from_x,
            from_y,
            approach_ms,
            on_approach_step,
            &mut is_cancelled,
        ) {
            on_drag_end(anchor_x, anchor_y);
            return false;
        }
        if is_cancelled() {
            on_drag_end(from_x, from_y);
            return false;
        }

        let (down_type, drag_type, up_type, btn) = if right_button {
            (
                kCGEventRightMouseDown,
                kCGEventRightMouseDragged,
                kCGEventRightMouseUp,
                kCGMouseButtonRight,
            )
        } else {
            (
                kCGEventLeftMouseDown,
                kCGEventLeftMouseDragged,
                kCGEventLeftMouseUp,
                kCGMouseButtonLeft,
            )
        };
        let start = CGPoint { x: from_x, y: from_y };
        let mut last_pt = start;
        let mut completed = true;

        unsafe {
            warp_cursor(from_x, from_y);
            post_tagged_mouse_moved(src_ptr, from_x, from_y);
            thread::sleep(Duration::from_millis(14));
            if is_cancelled() {
                on_drag_end(from_x, from_y);
                return false;
            }
            on_drag_start(from_x, from_y);
            if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, down_type, start, btn)) {
                tag_event(down.0);
                CGEventSetFlags(down.0, modifiers);
                CGEventPost(kCGHIDEventTap, down.0);
            }
            // Hold briefly so macOS apps, window borders, sliders & drag sessions reliably engage
            thread::sleep(Duration::from_millis(24));

            const FRAME_MS: u64 = 8; // ~125Hz continuous native MouseDragged cadence
            let total_dur = Duration::from_millis(drag_ms.max(80));
            let t0 = Instant::now();
            let mut prev_x = from_x;
            let mut prev_y = from_y;
            let mut frame_idx: u64 = 1;

            loop {
                if is_cancelled() {
                    completed = false;
                    break;
                }
                let target_t = Duration::from_millis(frame_idx.saturating_mul(FRAME_MS));
                let sleep_target = if target_t < total_dur { target_t } else { total_dur };
                let now_elapsed = t0.elapsed();
                if sleep_target > now_elapsed {
                    thread::sleep(sleep_target - now_elapsed);
                }
                if is_cancelled() {
                    completed = false;
                    break;
                }
                let elapsed = t0.elapsed();
                let raw_t = (elapsed.as_secs_f64() / total_dur.as_secs_f64()).clamp(0.0, 1.0);
                let done = raw_t >= 1.0 || sleep_target >= total_dur;
                let u = if done {
                    1.0
                } else {
                    crate::mac_tools::ease_in_out_natural(raw_t)
                };
                let px = from_x + (to_x - from_x) * u;
                let py = from_y + (to_y - from_y) * u;
                let dx = px - prev_x;
                let dy = py - prev_y;
                prev_x = px;
                prev_y = py;
                let pt = CGPoint { x: px, y: py };
                last_pt = pt;
                warp_cursor(px, py);
                if let Some(drag) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, drag_type, pt, btn)) {
                    tag_event(drag.0);
                    CGEventSetFlags(drag.0, modifiers);
                    let idx = dx.round() as i64;
                    let idy = dy.round() as i64;
                    if idx != 0 || idy != 0 {
                        CGEventSetIntegerValueField(drag.0, kCGMouseEventDeltaX, idx);
                        CGEventSetIntegerValueField(drag.0, kCGMouseEventDeltaY, idy);
                    }
                    CGEventPost(kCGHIDEventTap, drag.0);
                }
                on_drag_step(px, py);
                if done {
                    break;
                }
                frame_idx += 1;
            }

            if completed {
                thread::sleep(Duration::from_millis(18));
            }
            // ALWAYS release mouse button cleanly even if cancelled mid-drag, leaving pointer parked at drop point!
            if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, up_type, last_pt, btn)) {
                tag_event(up.0);
                CGEventSetFlags(up.0, modifiers);
                CGEventPost(kCGHIDEventTap, up.0);
            }
            thread::sleep(Duration::from_millis(10));
        }

        on_drag_end(last_pt.x, last_pt.y);
        completed
    }

    /// Attaches native macOS TabletPoint pressure fields (`[0.08, 1.0]`) onto a mouse event so
    /// pressure-aware apps & web canvases (`PointerEvent.pressure`, Photoshop, Krita, PaintMoo,
    /// Freeform, etc.) respond directly to Halo's light/medium/heavy brush force.
    unsafe fn apply_native_pressure(ev: CGEventRef, pressure: f64) {
        let p = pressure.clamp(0.05, 1.0);
        unsafe {
            CGEventSetIntegerValueField(ev, kCGMouseEventSubtype, kCGEventMouseSubtypeTabletPoint);
            CGEventSetDoubleValueField(ev, kCGMouseEventPressure, p);
            CGEventSetDoubleValueField(ev, kCGTabletEventPointPressure, p);
        }
    }

    /// Executes one or more continuous, human-paced 4D curved brush strokes on a real canvas/drawing
    /// app (`PaintMoo`, `Excalidraw`, `Freeform`, `Figma`, `Photoshop`, etc.) at ~125Hz:
    /// - Curved wrist-arc air approach + gentle pre-landing aim settle ("落笔前瞄一眼")
    /// - Smooth centripetal Catmull-Rom curves with Two-Thirds Power Law bend slowdown ("绕弯儿")
    /// - Native 4D macOS TabletPoint pressure + light/medium/heavy velocity-dwell coupling ("重笔轻笔")
    /// - Graceful ~64ms soft-lift taper on `is_soft_finish()` (no abrupt mid-canvas freeze)
    /// - Guaranteed clean `MouseUp` release even if cancelled mid-stroke.
    #[allow(clippy::too_many_arguments)]
    pub fn mouse_sketch_strokes<A, S, D, E, C, F>(
        anchor_x: f64,
        anchor_y: f64,
        strokes: &[crate::mac_tools::PlannedCanvasStroke],
        speed_opt: Option<&str>,
        right_button: bool,
        modifiers: u64,
        mut on_approach_step: A,
        mut on_drag_start: S,
        mut on_drag_step: D,
        mut on_drag_end: E,
        mut is_cancelled: C,
        mut is_soft_finish: F,
    ) -> bool
    where
        A: FnMut(f64, f64),
        S: FnMut(f64, f64),
        D: FnMut(f64, f64),
        E: FnMut(f64, f64),
        C: FnMut() -> bool,
        F: FnMut() -> bool,
    {
        if strokes.is_empty() {
            return true;
        }
        stop_hover_keep_alive();
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);

        let (down_type, drag_type, up_type, btn) = if right_button {
            (
                kCGEventRightMouseDown,
                kCGEventRightMouseDragged,
                kCGEventRightMouseUp,
                kCGMouseButtonRight,
            )
        } else {
            (
                kCGEventLeftMouseDown,
                kCGEventLeftMouseDragged,
                kCGEventLeftMouseUp,
                kCGMouseButtonLeft,
            )
        };

        let mut cur_x = anchor_x;
        let mut cur_y = anchor_y;

        for (stroke_idx, stroke) in strokes.iter().enumerate() {
            if is_cancelled() || is_soft_finish() {
                on_drag_end(cur_x, cur_y);
                return !is_cancelled();
            }
            let Some(first_sample) = stroke.samples.first() else {
                continue;
            };
            let start_x = first_sample.x;
            let start_y = first_sample.y;
            let start_pressure = first_sample.pressure;

            let use_aim_hover =
                stroke.pre_aim_ms >= 55 && stroke.aim_offset.0.hypot(stroke.aim_offset.1) >= 1.5;
            let approach_x = if use_aim_hover {
                start_x + stroke.aim_offset.0
            } else {
                start_x
            };
            let approach_y = if use_aim_hover {
                start_y + stroke.aim_offset.1
            } else {
                start_y
            };

            let glide_ms = crate::mac_tools::compute_glide_duration_ms_with_speed(
                cur_x,
                cur_y,
                approach_x,
                approach_y,
                speed_opt,
            )
            .max(if stroke_idx == 0 { 110 } else { 150 });

            if !stream_real_pointer_glide(
                src_ptr,
                cur_x,
                cur_y,
                approach_x,
                approach_y,
                glide_ms,
                &mut on_approach_step,
                &mut || is_cancelled() || is_soft_finish(),
            ) {
                on_drag_end(cur_x, cur_y);
                return !is_cancelled();
            }
            cur_x = approach_x;
            cur_y = approach_y;

            // Gentle pre-landing hover/aim settle onto the exact stroke start ("落笔前瞄准")
            if stroke.pre_aim_ms > 0 {
                let aim_dur = Duration::from_millis(stroke.pre_aim_ms);
                let aim_t0 = Instant::now();
                const AIM_FRAME_MS: u64 = 10;
                let mut aim_idx: u64 = 1;
                loop {
                    if is_cancelled() || is_soft_finish() {
                        on_drag_end(cur_x, cur_y);
                        return !is_cancelled();
                    }
                    let target = Duration::from_millis(aim_idx.saturating_mul(AIM_FRAME_MS));
                    let sleep_to = if target < aim_dur { target } else { aim_dur };
                    let elapsed = aim_t0.elapsed();
                    if sleep_to > elapsed {
                        thread::sleep(sleep_to - elapsed);
                    }
                    if is_cancelled() || is_soft_finish() {
                        on_drag_end(cur_x, cur_y);
                        return !is_cancelled();
                    }
                    let frac = (aim_t0.elapsed().as_secs_f64() / aim_dur.as_secs_f64()).clamp(0.0, 1.0);
                    let u = crate::mac_tools::ease_in_out_natural(frac);
                    let hx = approach_x + (start_x - approach_x) * u;
                    let hy = approach_y + (start_y - approach_y) * u;
                    warp_cursor(hx, hy);
                    post_tagged_mouse_moved(src_ptr, hx, hy);
                    on_approach_step(hx, hy);
                    cur_x = hx;
                    cur_y = hy;
                    if frac >= 1.0 || sleep_to >= aim_dur {
                        break;
                    }
                    aim_idx += 1;
                }
            }

            let start_pt = CGPoint { x: start_x, y: start_y };
            let mut last_pt = start_pt;
            let mut stroke_completed = true;
            let mut soft_lifted = false;

            unsafe {
                warp_cursor(start_x, start_y);
                post_tagged_mouse_moved(src_ptr, start_x, start_y);
                thread::sleep(Duration::from_millis(10));
                if is_cancelled() || is_soft_finish() {
                    on_drag_end(start_x, start_y);
                    return !is_cancelled();
                }
                on_drag_start(start_x, start_y);
                if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, down_type, start_pt, btn)) {
                    tag_event(down.0);
                    CGEventSetFlags(down.0, modifiers);
                    apply_native_pressure(down.0, start_pressure);
                    CGEventPost(kCGHIDEventTap, down.0);
                }
                thread::sleep(Duration::from_millis(stroke.entry_dwell_ms.clamp(8, 65)));

                const FRAME_MS: u64 = 8; // ~125Hz continuous 4D curved brushstroke cadence
                let total_dur = Duration::from_millis(stroke.total_ms.max(90));
                let total_ms_f = stroke.total_ms.max(90) as f64;
                let t0 = Instant::now();
                let mut prev_x = start_x;
                let mut prev_y = start_y;
                let mut frame_idx: u64 = 1;
                let mut soft_taper_remaining: u8 = 0;

                loop {
                    if is_cancelled() {
                        stroke_completed = false;
                        break;
                    }
                    if soft_taper_remaining == 0 && is_soft_finish() {
                        // Graceful 8-frame (~64ms) feather lift-off instead of abrupt freeze
                        soft_taper_remaining = 8;
                        soft_lifted = true;
                    }
                    let target_t = Duration::from_millis(frame_idx.saturating_mul(FRAME_MS));
                    let sleep_target = if target_t < total_dur { target_t } else { total_dur };
                    let now_elapsed = t0.elapsed();
                    if sleep_target > now_elapsed {
                        thread::sleep(sleep_target - now_elapsed);
                    }
                    if is_cancelled() {
                        stroke_completed = false;
                        break;
                    }
                    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
                    let done = elapsed_ms >= total_ms_f || sleep_target >= total_dur;
                    let (px, py, base_p) = if done {
                        crate::mac_tools::sample_planned_canvas_stroke_4d(stroke, total_ms_f + 1.0)
                    } else {
                        crate::mac_tools::sample_planned_canvas_stroke_4d(stroke, elapsed_ms)
                    };
                    let eff_p = if soft_taper_remaining > 0 {
                        let frac = (soft_taper_remaining as f64) / 8.0;
                        (base_p * frac).max(0.08)
                    } else {
                        base_p
                    };
                    let dx = px - prev_x;
                    let dy = py - prev_y;
                    prev_x = px;
                    prev_y = py;
                    let pt = CGPoint { x: px, y: py };
                    last_pt = pt;
                    warp_cursor(px, py);
                    if let Some(drag) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, drag_type, pt, btn)) {
                        tag_event(drag.0);
                        CGEventSetFlags(drag.0, modifiers);
                        apply_native_pressure(drag.0, eff_p);
                        let idx = dx.round() as i64;
                        let idy = dy.round() as i64;
                        if idx != 0 || idy != 0 {
                            CGEventSetIntegerValueField(drag.0, kCGMouseEventDeltaX, idx);
                            CGEventSetIntegerValueField(drag.0, kCGMouseEventDeltaY, idy);
                        }
                        CGEventPost(kCGHIDEventTap, drag.0);
                    }
                    on_drag_step(px, py);
                    if soft_taper_remaining > 0 {
                        soft_taper_remaining -= 1;
                        if soft_taper_remaining == 0 {
                            break;
                        }
                    }
                    if done {
                        break;
                    }
                    frame_idx += 1;
                }

                if stroke_completed && !soft_lifted {
                    thread::sleep(Duration::from_millis(stroke.exit_dwell_ms.clamp(8, 50)));
                }
                // ALWAYS release mouse button cleanly even if cancelled or soft-lifted mid-stroke!
                if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, up_type, last_pt, btn)) {
                    tag_event(up.0);
                    CGEventSetFlags(up.0, modifiers);
                    apply_native_pressure(up.0, 0.05);
                    CGEventPost(kCGHIDEventTap, up.0);
                }
                thread::sleep(Duration::from_millis(10));
            }

            cur_x = last_pt.x;
            cur_y = last_pt.y;
            on_drag_end(cur_x, cur_y);

            if !stroke_completed {
                return false;
            }
            if soft_lifted {
                return true;
            }

            // Inter-stroke "抬笔看一眼 / 边画边想" viewing pause before gliding to the next contour
            if stroke_idx + 1 < strokes.len() && stroke.post_think_ms > 0 {
                let think_dur = Duration::from_millis(stroke.post_think_ms);
                let think_t0 = Instant::now();
                while think_t0.elapsed() < think_dur {
                    if is_cancelled() {
                        return false;
                    }
                    if is_soft_finish() {
                        return true;
                    }
                    let rem = think_dur.saturating_sub(think_t0.elapsed());
                    thread::sleep(rem.min(Duration::from_millis(16)));
                }
            }
        }

        true
    }

    /// Posts a pure native macOS hardware mouse scroll-wheel event (`kCGScrollEventUnitLine`)
    /// directly via `CGEventPost(kCGHIDEventTap, ...)` at the real macOS cursor position.
    /// Zero synthetic trackpad touch/momentum phases and zero manual FixedPtDelta overrides —
    /// CoreGraphics populates `DeltaAxis`, `FixedPtDeltaAxis`, `PointDeltaAxis`, `IsContinuous=0`,
    /// `ScrollPhase=0`, and `MomentumPhase=0` identically to a physical mouse wheel.
    fn post_native_wheel_scroll_event(
        src_ptr: *const c_void,
        pt: CGPoint,
        lines_x: i32,
        lines_y: i32,
    ) {
        if lines_x == 0 && lines_y == 0 {
            return;
        }
        unsafe {
            if let Some(ev) = CfOwned::new(CGEventCreateScrollWheelEvent(
                src_ptr,
                kCGScrollEventUnitLine,
                2,
                lines_y,
                lines_x,
            )) {
                tag_event(ev.0);
                CGEventSetLocation(ev.0, pt);
                CGEventPost(kCGHIDEventTap, ev.0);
            }
        }
    }

    /// Glides the real macOS OS pointer smoothly to `(x, y)` and emits native macOS mouse wheel
    /// scroll events (`kCGScrollEventUnitLine`) directly through `kCGHIDEventTap`.
    #[allow(clippy::too_many_arguments)]
    pub fn mouse_scroll<G, S, E, C>(
        anchor_x: f64,
        anchor_y: f64,
        x: f64,
        y: f64,
        glide_ms: u64,
        dx: i32,
        dy: i32,
        on_glide_step: G,
        mut on_scroll_start: S,
        mut on_scroll_end: E,
        mut is_cancelled: C,
    ) -> bool
    where
        G: FnMut(f64, f64),
        S: FnMut(),
        E: FnMut(),
        C: FnMut() -> bool,
    {
        stop_hover_keep_alive();
        let (steps, interval_ms) = crate::mac_tools::plan_native_wheel_scroll_steps(dx, dy);
        if steps.is_empty() {
            return true;
        }
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        if !stream_real_pointer_glide(
            src_ptr,
            anchor_x,
            anchor_y,
            x,
            y,
            glide_ms,
            on_glide_step,
            &mut is_cancelled,
        ) {
            on_scroll_end();
            return false;
        }
        if is_cancelled() {
            on_scroll_end();
            return false;
        }

        warp_cursor(x, y);
        post_tagged_mouse_moved(src_ptr, x, y);

        let pt = CGPoint { x, y };
        on_scroll_start();

        let mut cancelled = false;
        let step_ms = interval_ms.max(8);
        for (idx, &(lines_x, lines_y)) in steps.iter().enumerate() {
            if is_cancelled() {
                cancelled = true;
                break;
            }
            post_native_wheel_scroll_event(src_ptr, pt, lines_x, lines_y);
            if idx + 1 < steps.len() {
                thread::sleep(Duration::from_millis(step_ms));
            }
        }

        on_scroll_end();
        !cancelled
    }

    /// Continuous 120Hz scrub sweep (dragging or hover-previewing across a slider/timeline/progress bar)
    /// using real macOS pointer movement so video player hover bars wake naturally and STAY visible
    /// after release (never warping away to trigger accidental `mouseleave`).
    #[allow(clippy::too_many_arguments)]
    pub fn mouse_sweep_scrub<A, S, D, M, E, C>(
        anchor_x: f64,
        anchor_y: f64,
        points: &[(f64, f64)],
        approach_ms: u64,
        segment_ms: u64,
        hold_button: bool,
        wake_hover_ms: u64,
        mut on_approach_step: A,
        mut on_drag_start: S,
        mut on_move_step: D,
        mut on_sample: M,
        mut on_end: E,
        mut is_cancelled: C,
    ) -> bool
    where
        A: FnMut(f64, f64),
        S: FnMut(f64, f64),
        D: FnMut(f64, f64),
        M: FnMut(usize, f64, f64) -> bool,
        E: FnMut(f64, f64),
        C: FnMut() -> bool,
    {
        stop_hover_keep_alive();
        if points.is_empty() {
            return true;
        }
        let (first_x, first_y) = points[0];
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);

        if !stream_real_pointer_glide(
            src_ptr,
            anchor_x,
            anchor_y,
            first_x,
            first_y,
            approach_ms,
            &mut on_approach_step,
            &mut is_cancelled,
        ) {
            on_end(anchor_x, anchor_y);
            return false;
        }
        if is_cancelled() {
            on_end(first_x, first_y);
            return false;
        }

        let mut last_pt = CGPoint { x: first_x, y: first_y };
        let mut button_down = false;
        let mut completed = true;

        unsafe {
            warp_cursor(first_x, first_y);
            post_tagged_mouse_moved(src_ptr, first_x, first_y);
            // Optional hover wake dwell: lets auto-hidden video player controls & progress bar
            // fade in BEFORE left-mouse-down engages the scrubber in ONE seamless turn.
            if wake_hover_ms > 0 {
                let wake_deadline = Instant::now() + Duration::from_millis(wake_hover_ms.min(400));
                post_tagged_mouse_moved_delta(src_ptr, first_x + 1.0, first_y, 1.0, 0.0);
                while Instant::now() < wake_deadline {
                    if is_cancelled() {
                        on_end(first_x, first_y);
                        return false;
                    }
                    thread::sleep(Duration::from_millis(12));
                }
                post_tagged_mouse_moved_delta(src_ptr, first_x, first_y, -1.0, 0.0);
            } else {
                thread::sleep(Duration::from_millis(16));
            }
            if is_cancelled() {
                on_end(first_x, first_y);
                return false;
            }
            if hold_button {
                on_drag_start(first_x, first_y);
                if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(
                    src_ptr,
                    kCGEventLeftMouseDown,
                    last_pt,
                    kCGMouseButtonLeft,
                )) {
                    tag_event(down.0);
                    CGEventPost(kCGHIDEventTap, down.0);
                    button_down = true;
                }
                thread::sleep(Duration::from_millis(24));
            }

            if !on_sample(0, first_x, first_y) {
                completed = !is_cancelled();
            } else {
                const FRAME_MS: u64 = 8;
                let seg_dur = Duration::from_millis(segment_ms.clamp(48, 260));
                let mut cur_x = first_x;
                let mut cur_y = first_y;

                for (idx, &(tx, ty)) in points.iter().enumerate().skip(1) {
                    if is_cancelled() {
                        completed = false;
                        break;
                    }
                    let t0 = Instant::now();
                    let mut prev_x = cur_x;
                    let mut prev_y = cur_y;
                    let mut frame_idx: u64 = 1;
                    loop {
                        if is_cancelled() {
                            completed = false;
                            break;
                        }
                        let target_t = Duration::from_millis(frame_idx.saturating_mul(FRAME_MS));
                        let sleep_target = if target_t < seg_dur { target_t } else { seg_dur };
                        let elapsed = t0.elapsed();
                        if sleep_target > elapsed {
                            thread::sleep(sleep_target - elapsed);
                        }
                        if is_cancelled() {
                            completed = false;
                            break;
                        }
                        let raw_t = (t0.elapsed().as_secs_f64() / seg_dur.as_secs_f64()).clamp(0.0, 1.0);
                        let done = raw_t >= 1.0 || sleep_target >= seg_dur;
                        let u = if done {
                            1.0
                        } else {
                            crate::mac_tools::ease_in_out_natural(raw_t)
                        };
                        let px = cur_x + (tx - cur_x) * u;
                        let py = cur_y + (ty - cur_y) * u;
                        let dx = px - prev_x;
                        let dy = py - prev_y;
                        prev_x = px;
                        prev_y = py;
                        let pt = CGPoint { x: px, y: py };
                        last_pt = pt;
                        warp_cursor(px, py);
                        let ev_type = if button_down {
                            kCGEventLeftMouseDragged
                        } else {
                            kCGEventMouseMoved
                        };
                        if let Some(ev) = CfOwned::new(CGEventCreateMouseEvent(
                            src_ptr,
                            ev_type,
                            pt,
                            kCGMouseButtonLeft,
                        )) {
                            tag_event(ev.0);
                            let idx_i = dx.round() as i64;
                            let idy_i = dy.round() as i64;
                            if idx_i != 0 || idy_i != 0 {
                                CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaX, idx_i);
                                CGEventSetIntegerValueField(ev.0, kCGMouseEventDeltaY, idy_i);
                            }
                            CGEventPost(kCGHIDEventTap, ev.0);
                        }
                        on_move_step(px, py);
                        if done {
                            break;
                        }
                        frame_idx += 1;
                    }
                    if !completed {
                        break;
                    }
                    cur_x = tx;
                    cur_y = ty;
                    if !on_sample(idx, tx, ty) {
                        break;
                    }
                }
            }

            if button_down {
                thread::sleep(Duration::from_millis(16));
                if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(
                    src_ptr,
                    kCGEventLeftMouseUp,
                    last_pt,
                    kCGMouseButtonLeft,
                )) {
                    tag_event(up.0);
                    CGEventPost(kCGHIDEventTap, up.0);
                }
                thread::sleep(Duration::from_millis(10));
            }
        }

        on_end(last_pt.x, last_pt.y);
        completed
    }

    /// Continuous multi-point exploratory probe ("看一眼 A 不行立刻切去 B 再看"):
    /// Glides smoothly along 2..=6 candidate points using real 120Hz OS pointer movement,
    /// optionally clicking to peek each tab/item/hover menu, and sampling a fresh frame at every
    /// stop into ONE contact-sheet grid without 4-5s LLM pauses in between!
    #[allow(clippy::too_many_arguments)]
    pub fn mouse_sweep_probe<G, K, M, E, C>(
        anchor_x: f64,
        anchor_y: f64,
        targets: &[(f64, f64, bool)], // (logical_x, logical_y, should_click)
        speed: Option<&str>,
        mut on_glide_step: G,
        mut on_click: K,
        mut on_sample: M,
        mut on_end: E,
        mut is_cancelled: C,
    ) -> bool
    where
        G: FnMut(f64, f64, usize),
        K: FnMut(f64, f64, usize),
        M: FnMut(usize, f64, f64) -> bool,
        E: FnMut(f64, f64),
        C: FnMut() -> bool,
    {
        stop_hover_keep_alive();
        if targets.is_empty() {
            return true;
        }
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        let mut cur_x = anchor_x;
        let mut cur_y = anchor_y;
        let mut completed = true;

        for (idx, &(tx, ty, should_click)) in targets.iter().enumerate() {
            if is_cancelled() {
                completed = false;
                break;
            }
            let glide_ms = crate::mac_tools::compute_glide_duration_ms_with_speed(
                cur_x,
                cur_y,
                tx,
                ty,
                speed.or(Some("fast")),
            );
            if !stream_real_pointer_glide(
                src_ptr,
                cur_x,
                cur_y,
                tx,
                ty,
                glide_ms,
                |px, py| on_glide_step(px, py, idx),
                &mut is_cancelled,
            ) {
                completed = false;
                break;
            }
            cur_x = tx;
            cur_y = ty;
            if is_cancelled() {
                completed = false;
                break;
            }
            if should_click {
                let pt = CGPoint { x: tx, y: ty };
                on_click(tx, ty, idx);
                unsafe {
                    if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(
                        src_ptr,
                        kCGEventLeftMouseDown,
                        pt,
                        kCGMouseButtonLeft,
                    )) {
                        tag_event(down.0);
                        CGEventSetIntegerValueField(down.0, kCGMouseEventClickState, 1);
                        CGEventPost(kCGHIDEventTap, down.0);
                    }
                    thread::sleep(Duration::from_millis(12));
                    if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(
                        src_ptr,
                        kCGEventLeftMouseUp,
                        pt,
                        kCGMouseButtonLeft,
                    )) {
                        tag_event(up.0);
                        CGEventSetIntegerValueField(up.0, kCGMouseEventClickState, 1);
                        CGEventPost(kCGHIDEventTap, up.0);
                    }
                }
                thread::sleep(Duration::from_millis(16));
            } else {
                // Trigger subtle hover entry so tooltips/menus/video controls respond promptly
                post_tagged_mouse_moved_delta(src_ptr, tx + 0.5, ty, 1.0, 0.0);
                thread::sleep(Duration::from_millis(12));
                post_tagged_mouse_moved_delta(src_ptr, tx, ty, -1.0, 0.0);
            }
            if !on_sample(idx, tx, ty) {
                completed = !is_cancelled();
                break;
            }
        }

        on_end(cur_x, cur_y);
        completed
    }

    /// Continuous multi-page native mouse wheel scroll sweep using genuine OS pointer approach.
    #[allow(clippy::too_many_arguments)]
    pub fn mouse_sweep_scroll<G, S, M, E, C>(
        anchor_x: f64,
        anchor_y: f64,
        x: f64,
        y: f64,
        glide_ms: u64,
        step_dx: i32,
        step_dy: i32,
        samples: usize,
        mut on_glide_step: G,
        mut on_scroll_step: S,
        mut on_sample: M,
        mut on_end: E,
        mut is_cancelled: C,
    ) -> bool
    where
        G: FnMut(f64, f64),
        S: FnMut(),
        M: FnMut(usize) -> bool,
        E: FnMut(),
        C: FnMut() -> bool,
    {
        stop_hover_keep_alive();
        let (steps, interval_ms) = crate::mac_tools::plan_native_wheel_scroll_steps(step_dx, step_dy);
        if samples == 0 || steps.is_empty() {
            return true;
        }
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        if !stream_real_pointer_glide(
            src_ptr,
            anchor_x,
            anchor_y,
            x,
            y,
            glide_ms,
            &mut on_glide_step,
            &mut is_cancelled,
        ) {
            on_end();
            return false;
        }
        if is_cancelled() {
            on_end();
            return false;
        }

        warp_cursor(x, y);
        post_tagged_mouse_moved(src_ptr, x, y);

        let pt = CGPoint { x, y };
        let mut cancelled = false;
        let step_ms = interval_ms.max(8);

        for sample_idx in 0..samples {
            if is_cancelled() {
                cancelled = true;
                break;
            }
            on_scroll_step();
            for (idx, &(lines_x, lines_y)) in steps.iter().enumerate() {
                if is_cancelled() {
                    cancelled = true;
                    break;
                }
                post_native_wheel_scroll_event(src_ptr, pt, lines_x, lines_y);
                if idx + 1 < steps.len() {
                    thread::sleep(Duration::from_millis(step_ms));
                }
            }
            if cancelled {
                break;
            }
            if !on_sample(sample_idx) {
                break;
            }
        }

        on_end();
        !cancelled
    }

    pub fn keyboard_hotkey(keycode: u16, flags: u64) {
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        unsafe {
            if let Some(down) = CfOwned::new(CGEventCreateKeyboardEvent(src_ptr, keycode, 1)) {
                tag_event(down.0);
                CGEventSetFlags(down.0, flags);
                CGEventPost(kCGHIDEventTap, down.0);
            }
            thread::sleep(Duration::from_millis(16));
            if let Some(up) = CfOwned::new(CGEventCreateKeyboardEvent(src_ptr, keycode, 0)) {
                tag_event(up.0);
                CGEventSetFlags(up.0, flags);
                CGEventPost(kCGHIDEventTap, up.0);
            }
        }
    }

    /// RAII guard for lossless multi-UTI transient clipboard paste:
    /// snapshots the entire `NSPasteboard`, writes text with Transient/AutoGenerated/Concealed
    /// markers, and guarantees restoration on drop (if the user didn't copy something else).
    pub struct TransientPasteboardGuard {
        handle: *mut c_void,
        change_count: i64,
    }

    impl TransientPasteboardGuard {
        pub fn begin(text: &str) -> Option<Self> {
            let cstr = std::ffi::CString::new(text).ok()?;
            let mut change_count: i64 = 0;
            let handle = unsafe { halo_pb_begin_transient_text(cstr.as_ptr(), &raw mut change_count) };
            if handle.is_null() {
                None
            } else {
                Some(Self {
                    handle,
                    change_count,
                })
            }
        }
    }

    impl Drop for TransientPasteboardGuard {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    halo_pb_restore_snapshot(self.handle, self.change_count);
                }
                self.handle = ptr::null_mut();
            }
        }
    }

    fn is_focused_element_secure_on_app(app_el: AXUIElementRef) -> bool {
        set_ax_timeout(app_el, 0.04);
        let Some(focused) = copy_ax_attr(app_el, "AXFocusedUIElement") else {
            return false;
        };
        set_ax_timeout(focused.0, 0.04);
        let role = copy_ax_attr(focused.0, "AXRole")
            .and_then(|v| cf_string_to_rust(v.0))
            .unwrap_or_default();
        if role == "AXSecureTextField" {
            return true;
        }
        let subrole = copy_ax_attr(focused.0, "AXSubrole")
            .and_then(|v| cf_string_to_rust(v.0))
            .unwrap_or_default();
        subrole == "AXSecureTextField"
    }

    /// Returns true if the currently focused UI control is a password / secure field (`AXSecureTextField`).
    pub fn is_focused_element_secure() -> bool {
        if !is_accessibility_trusted() {
            return false;
        }
        let Some(sys) = (unsafe { CfOwned::new(AXUIElementCreateSystemWide()) }) else {
            return false;
        };
        set_ax_timeout(sys.0, 0.04);
        // Resolve AXFocusedApplication first so in-process Halo self-focus is ALWAYS routed to the
        // main thread, while external apps are queried out-of-process on their specific AX element.
        let Some(focused_app) = copy_ax_attr(sys.0, "AXFocusedApplication") else {
            return false;
        };
        let mut app_pid: i32 = 0;
        let _ = unsafe { AXUIElementGetPid(focused_app.0, &raw mut app_pid) };
        if is_self_pid(app_pid) {
            return run_on_main_thread_bounded(60, move || {
                let Some(app) = (unsafe { CfOwned::new(AXUIElementCreateApplication(app_pid)) }) else {
                    return false;
                };
                is_focused_element_secure_on_app(app.0)
            })
            .unwrap_or(false);
        }
        is_focused_element_secure_on_app(focused_app.0)
    }

    /// Types a single Unicode character using a private tagged keystroke event with an optional
    /// real virtual keycode hint, shift flag, and human-like key-down hold duration.
    pub fn keyboard_type_unicode_char_ex(ch: char, hint_keycode: u16, shift: bool, hold_ms: u64) {
        if ch == '\r' {
            return;
        }
        if ch == '\n' {
            // Shift+Return inserts a real newline in editors AND chat boxes without prematurely sending
            keyboard_hotkey(0x24, kCGEventFlagMaskShift);
            return;
        }
        if ch == '\t' {
            keyboard_hotkey(0x30, 0);
            return;
        }
        let mut buf = [0u16; 2];
        let encoded = ch.encode_utf16(&mut buf);
        let flags = if shift { kCGEventFlagMaskShift } else { 0 };
        let hold = hold_ms.clamp(2, 18);
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        unsafe {
            if let Some(down) = CfOwned::new(CGEventCreateKeyboardEvent(src_ptr, hint_keycode, 1)) {
                tag_event(down.0);
                CGEventSetFlags(down.0, flags);
                CGEventKeyboardSetUnicodeString(down.0, encoded.len(), encoded.as_ptr());
                CGEventPost(kCGHIDEventTap, down.0);
            }
            thread::sleep(Duration::from_millis(hold));
            if let Some(up) = CfOwned::new(CGEventCreateKeyboardEvent(src_ptr, hint_keycode, 0)) {
                tag_event(up.0);
                CGEventSetFlags(up.0, flags);
                CGEventKeyboardSetUnicodeString(up.0, encoded.len(), encoded.as_ptr());
                CGEventPost(kCGHIDEventTap, up.0);
            }
        }
    }

    #[inline]
    fn set_ax_timeout(el: AXUIElementRef, secs: f32) {
        if !el.is_null() {
            unsafe {
                let _ = AXUIElementSetMessagingTimeout(el, secs);
            }
        }
    }

    pub fn classify_ax_cursor_shape(
        role: &str,
        enabled: Option<bool>,
        w: Option<i32>,
        h: Option<i32>,
    ) -> Option<&'static str> {
        let is_interactive = matches!(
            role,
            "AXButton"
                | "AXLink"
                | "AXMenuItem"
                | "AXTab"
                | "AXPopUpButton"
                | "AXMenuButton"
                | "AXCheckBox"
                | "AXRadioButton"
                | "AXDisclosureTriangle"
                | "AXTextField"
                | "AXSecureTextField"
                | "AXTextArea"
                | "AXSearchField"
                | "AXComboBox"
                | "AXSlider"
                | "AXHandle"
        );
        if is_interactive && enabled == Some(false) {
            return Some("not_allowed");
        }
        match role {
            "AXTextField" | "AXSecureTextField" | "AXTextArea" | "AXSearchField" | "AXComboBox" => {
                Some("ibeam")
            }
            "AXButton"
            | "AXLink"
            | "AXMenuItem"
            | "AXTab"
            | "AXPopUpButton"
            | "AXMenuButton"
            | "AXCheckBox"
            | "AXRadioButton"
            | "AXDisclosureTriangle" => Some("hand"),
            "AXSlider" | "AXHandle" | "AXValueIndicator" => Some("open_hand"),
            "AXSplitter" => match (w, h) {
                (Some(vw), Some(vh)) if vw > vh => Some("resize_ns"),
                _ => Some("resize_ew"),
            },
            "AXGrowArea" => Some("resize_nwse"),
            "AXBusyIndicator" | "AXProgressIndicator" => Some("busy"),
            _ => None,
        }
    }

    fn probe_cursor_shape_at_inner(x: f64, y: f64) -> &'static str {
        let Some(sys) = (unsafe { CfOwned::new(AXUIElementCreateSystemWide()) }) else {
            return "arrow";
        };
        set_ax_timeout(sys.0, 0.05);
        let mut el_ptr: AXUIElementRef = ptr::null();
        let err = unsafe { AXUIElementCopyElementAtPosition(sys.0, x as f32, y as f32, &raw mut el_ptr) };
        if err != kAXErrorSuccess {
            return "arrow";
        }
        let Some(el) = (unsafe { CfOwned::new(el_ptr) }) else {
            return "arrow";
        };
        set_ax_timeout(el.0, 0.05);
        let mut owner_pid: i32 = 0;
        if unsafe { AXUIElementGetPid(el.0, &raw mut owner_pid) } == kAXErrorSuccess {
            let self_pid = std::process::id() as i32;
            let cursor_pid = crate::cursor_daemon::helper_pid().unwrap_or(-1);
            if owner_pid == self_pid || (cursor_pid > 0 && owner_pid == cursor_pid) {
                return "arrow";
            }
        }
        let role = copy_ax_attr(el.0, "AXRole")
            .and_then(|v| cf_string_to_rust(v.0))
            .unwrap_or_default();
        let enabled = copy_ax_attr(el.0, "AXEnabled").and_then(|v| cf_bool_to_rust(v.0));
        let (_, _, w, h) = read_ax_bounds(el.0);
        if let Some(kind) = classify_ax_cursor_shape(&role, enabled, w, h) {
            return kind;
        }
        // In browsers/Electron/WebKit, hit-testing an editable field or control often lands on inner AXStaticText/AXGroup
        if let Some(parent) = copy_ax_attr(el.0, "AXParent") {
            let parent_role = copy_ax_attr(parent.0, "AXRole")
                .and_then(|v| cf_string_to_rust(v.0))
                .unwrap_or_default();
            let parent_enabled =
                copy_ax_attr(parent.0, "AXEnabled").and_then(|v| cf_bool_to_rust(v.0));
            let (_, _, pw, ph) = read_ax_bounds(parent.0);
            if let Some(kind) = classify_ax_cursor_shape(&parent_role, parent_enabled, pw, ph) {
                return kind;
            }
        }
        "arrow"
    }

    /// Probes the Accessibility element beneath `(x, y)` to choose a semantic fallback cursor shape
    /// without touching the user's real hardware cursor.
    /// Uses a strict 50ms AX timeout and checks Halo window geometry BEFORE calling
    /// `AXUIElementCopyElementAtPosition` so background threads never enter Halo's own WKWebView.
    pub fn probe_cursor_shape_at(x: f64, y: f64) -> &'static str {
        if !is_accessibility_trusted() {
            return "arrow";
        }
        match self_window_hit_at_point(x, y) {
            // Halo itself is topmost at (x, y): return default arrow immediately with zero AX calls.
            2 => "arrow",
            // Another app is topmost, but a Halo window overlaps underneath: guard against a 1ms
            // z-order race by executing the hit-test safely on the main thread.
            1 => run_on_main_thread_bounded(45, move || probe_cursor_shape_at_inner(x, y))
                .unwrap_or("arrow"),
            _ => probe_cursor_shape_at_inner(x, y),
        }
    }

    #[derive(Debug, Clone, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct FocusedInputInfo {
        pub role: String,
        pub is_editable: bool,
        pub pid: i32,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub title: Option<String>,
    }

    fn focused_input_info_on_app(app_el: AXUIElementRef) -> Option<FocusedInputInfo> {
        set_ax_timeout(app_el, 0.04);
        let focused = copy_ax_attr(app_el, "AXFocusedUIElement")?;
        set_ax_timeout(focused.0, 0.04);
        let mut owner_pid: i32 = 0;
        let _ = unsafe { AXUIElementGetPid(focused.0, &raw mut owner_pid) };
        let role = copy_ax_attr(focused.0, "AXRole")
            .and_then(|v| cf_string_to_rust(v.0))
            .unwrap_or_default();
        let subrole = copy_ax_attr(focused.0, "AXSubrole")
            .and_then(|v| cf_string_to_rust(v.0))
            .unwrap_or_default();
        let title = copy_ax_attr(focused.0, "AXTitle")
            .and_then(|v| cf_string_to_rust(v.0))
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                copy_ax_attr(focused.0, "AXDescription")
                    .and_then(|v| cf_string_to_rust(v.0))
                    .filter(|s| !s.trim().is_empty())
            });
        let is_editable = matches!(
            role.as_str(),
            "AXTextField"
                | "AXSecureTextField"
                | "AXTextArea"
                | "AXSearchField"
                | "AXComboBox"
                | "AXWebArea"
        ) || matches!(subrole.as_str(), "AXSearchField" | "AXSecureTextField")
            || copy_ax_attr(focused.0, "AXEditable")
                .and_then(|v| cf_bool_to_rust(v.0))
                .unwrap_or(false);
        Some(FocusedInputInfo {
            role,
            is_editable,
            pid: owner_pid,
            title,
        })
    }

    pub fn focused_input_info() -> Option<FocusedInputInfo> {
        if !is_accessibility_trusted() {
            return None;
        }
        let sys = unsafe { CfOwned::new(AXUIElementCreateSystemWide()) }?;
        set_ax_timeout(sys.0, 0.04);
        let focused_app = copy_ax_attr(sys.0, "AXFocusedApplication")?;
        let mut app_pid: i32 = 0;
        let _ = unsafe { AXUIElementGetPid(focused_app.0, &raw mut app_pid) };
        if is_self_pid(app_pid) {
            return run_on_main_thread_bounded(60, move || {
                let app = unsafe { CfOwned::new(AXUIElementCreateApplication(app_pid)) }?;
                focused_input_info_on_app(app.0)
            })
            .flatten();
        }
        focused_input_info_on_app(focused_app.0)
    }

    #[derive(Debug, Clone, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct AxPointProbe {
        pub role: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub value: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub enabled: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub selected: Option<bool>,
        pub owner_pid: i32,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub cx: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub cy: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub w: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub h: Option<i32>,
    }

    fn probe_element_at_inner(x: f64, y: f64, allow_self: bool) -> Option<AxPointProbe> {
        let sys = unsafe { CfOwned::new(AXUIElementCreateSystemWide()) }?;
        set_ax_timeout(sys.0, 0.04);
        let mut el_ptr: AXUIElementRef = ptr::null();
        let err = unsafe { AXUIElementCopyElementAtPosition(sys.0, x as f32, y as f32, &raw mut el_ptr) };
        if err != kAXErrorSuccess {
            return None;
        }
        let el = unsafe { CfOwned::new(el_ptr) }?;
        set_ax_timeout(el.0, 0.04);
        let mut owner_pid: i32 = 0;
        let _ = unsafe { AXUIElementGetPid(el.0, &raw mut owner_pid) };
        if !allow_self && is_self_pid(owner_pid) {
            return None;
        }
        let role = copy_ax_attr(el.0, "AXRole")
            .and_then(|v| cf_string_to_rust(v.0))
            .unwrap_or_default();
        let title = copy_ax_attr(el.0, "AXTitle")
            .and_then(|v| cf_string_to_rust(v.0))
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                copy_ax_attr(el.0, "AXDescription")
                    .and_then(|v| cf_string_to_rust(v.0))
                    .filter(|s| !s.trim().is_empty())
            })
            .or_else(|| {
                copy_ax_attr(el.0, "AXHelp")
                    .and_then(|v| cf_string_to_rust(v.0))
                    .filter(|s| !s.trim().is_empty())
            });
        let value = copy_ax_attr(el.0, "AXValue")
            .and_then(|v| cf_value_to_string(v.0))
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.chars().take(60).collect());
        let enabled = copy_ax_attr(el.0, "AXEnabled").and_then(|v| cf_bool_to_rust(v.0));
        let selected = copy_ax_attr(el.0, "AXSelected").and_then(|v| cf_bool_to_rust(v.0));
        let (px, py, pw, ph) = read_ax_bounds(el.0);
        let cx = match (px, pw) {
            (Some(vx), Some(vw)) if vw > 0 => Some(vx + vw / 2),
            _ => None,
        };
        let cy = match (py, ph) {
            (Some(vy), Some(vh)) if vh > 0 => Some(vy + vh / 2),
            _ => None,
        };
        Some(AxPointProbe {
            role,
            title,
            value,
            enabled,
            selected,
            owner_pid,
            cx,
            cy,
            w: pw,
            h: ph,
        })
    }

    /// Fast (<40ms) point Accessibility hit-test at global logical `(x, y)` for pre/post click
    /// target verification and toggle state reporting.
    /// Routes to the main thread whenever any on-screen Halo window overlaps `(x, y)` so
    /// background threads never invoke AppKit/WebKit Accessibility on Halo's own process.
    pub fn probe_element_at(x: f64, y: f64) -> Option<AxPointProbe> {
        if !is_accessibility_trusted() {
            return None;
        }
        if self_window_hit_at_point(x, y) > 0 {
            return run_on_main_thread_bounded(60, move || probe_element_at_inner(x, y, true))
                .flatten();
        }
        probe_element_at_inner(x, y, false)
    }

    #[derive(Debug, Clone, serde::Serialize)]
    pub struct AxNode {
        pub role: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub value: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub enabled: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub selected: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub x: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub y: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub w: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub h: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub cx: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub cy: Option<i32>,
    }

    fn focused_window_title_inner(pid: i32) -> String {
        let Some(app) = (unsafe { CfOwned::new(AXUIElementCreateApplication(pid)) }) else {
            return String::new();
        };
        set_ax_timeout(app.0, 0.15);
        let win = copy_ax_attr(app.0, "AXFocusedWindow")
            .or_else(|| copy_ax_attr(app.0, "AXMainWindow"));
        if let Some(w) = win {
            set_ax_timeout(w.0, 0.12);
            if let Some(t) = copy_ax_attr(w.0, "AXTitle").and_then(|v| cf_string_to_rust(v.0)) {
                return t.trim().to_string();
            }
        }
        String::new()
    }

    pub fn focused_window_title(pid: i32) -> String {
        if pid <= 0 || !is_accessibility_trusted() {
            return String::new();
        }
        if is_self_pid(pid) {
            return run_on_main_thread_bounded(60, move || focused_window_title_inner(pid))
                .unwrap_or_default();
        }
        focused_window_title_inner(pid)
    }

    fn copy_ax_attr(el: AXUIElementRef, attr: &str) -> Option<CfOwned> {
        let attr_cf = cf_string(attr)?;
        let mut out: CFTypeRef = ptr::null();
        let err = unsafe { AXUIElementCopyAttributeValue(el, attr_cf.0, &mut out) };
        if err == kAXErrorSuccess {
            unsafe { CfOwned::new(out) }
        } else {
            None
        }
    }

    fn read_ax_bounds(el: AXUIElementRef) -> (Option<i32>, Option<i32>, Option<i32>, Option<i32>) {
        let mut pt = CGPoint::default();
        let mut sz = CGSize::default();
        let has_pos = copy_ax_attr(el, "AXPosition").is_some_and(|v| unsafe {
            AXValueGetValue(v.0, kAXValueTypeCGPoint, (&raw mut pt).cast::<c_void>()) != 0
        });
        let has_sz = copy_ax_attr(el, "AXSize").is_some_and(|v| unsafe {
            AXValueGetValue(v.0, kAXValueTypeCGSize, (&raw mut sz).cast::<c_void>()) != 0
        });
        if has_pos && has_sz {
            (
                Some(pt.x.round() as i32),
                Some(pt.y.round() as i32),
                Some(sz.width.round() as i32),
                Some(sz.height.round() as i32),
            )
        } else {
            (None, None, None, None)
        }
    }

    fn is_interactive_or_leaf_role(role: &str) -> bool {
        matches!(
            role,
            "AXButton"
                | "AXTextField"
                | "AXTextArea"
                | "AXSearchField"
                | "AXComboBox"
                | "AXCheckBox"
                | "AXRadioButton"
                | "AXPopUpButton"
                | "AXMenuButton"
                | "AXTab"
                | "AXLink"
                | "AXMenuItem"
                | "AXSlider"
                | "AXSegmentedControl"
                | "AXIncrementor"
                | "AXDisclosureTriangle"
                | "AXStaticText"
                | "AXImage"
                | "AXCell"
                | "AXRow"
                | "AXToolbar"
                | "AXWindow"
        )
    }

    fn enable_manual_accessibility_best_effort(app: AXUIElementRef) {
        if let Some(attr) = cf_string("AXManualAccessibility") {
            unsafe {
                let _ = AXUIElementSetAttributeValue(app, attr.0, kCFBooleanTrue);
            }
        }
    }

    fn is_box_inside_clip(
        x: Option<i32>,
        y: Option<i32>,
        w: Option<i32>,
        h: Option<i32>,
        clip: Option<(i32, i32, i32, i32)>,
    ) -> bool {
        let Some((cx, cy, cw, ch)) = clip else {
            return true;
        };
        if cw <= 0 || ch <= 0 {
            return true;
        }
        let (Some(px), Some(py), Some(pw), Some(ph)) = (x, y, w, h) else {
            return true;
        };
        if pw <= 0 || ph <= 0 {
            return false;
        }
        const PAD: i32 = 24;
        let r_min_x = cx - PAD;
        let r_min_y = cy - PAD;
        let r_max_x = cx + cw + PAD;
        let r_max_y = cy + ch + PAD;
        let n_max_x = px + pw;
        let n_max_y = py + ph;
        n_max_x > r_min_x && px < r_max_x && n_max_y > r_min_y && py < r_max_y
    }

    fn collect_ax_tree_inner(
        pid: i32,
        max_nodes: usize,
        budget_ms: u64,
        is_self: bool,
    ) -> Vec<AxNode> {
        let mut out = Vec::new();
        let Some(root) = (unsafe { CfOwned::new(AXUIElementCreateApplication(pid)) }) else {
            return out;
        };
        // Bound every AX IPC call to 150ms and cap total walk wall-clock.
        set_ax_timeout(root.0, 0.15);
        if !is_self {
            enable_manual_accessibility_best_effort(root.0);
        }
        let deadline = Instant::now() + Duration::from_millis(budget_ms.clamp(30, 500));
        let cap = max_nodes.clamp(10, 220);
        // Prefer the active window directly using BFS so sidebars don't starve main content or player bars
        if let Some(focused_win) =
            copy_ax_attr(root.0, "AXFocusedWindow").or_else(|| copy_ax_attr(root.0, "AXMainWindow"))
        {
            set_ax_timeout(focused_win.0, 0.15);
            let win_clip = match read_ax_bounds(focused_win.0) {
                (Some(wx), Some(wy), Some(ww), Some(wh)) if ww > 0 && wh > 0 => {
                    Some((wx, wy, ww, wh))
                }
                _ => None,
            };
            walk_ax_bfs(focused_win.0, 22, cap, deadline, win_clip, is_self, &mut out);
        }
        if out.is_empty() && Instant::now() < deadline {
            walk_ax_bfs(root.0, 12, cap, deadline, None, is_self, &mut out);
        }
        out
    }

    pub fn collect_ax_tree(pid: i32, max_nodes: usize) -> Vec<AxNode> {
        if pid <= 0 || !is_accessibility_trusted() {
            return Vec::new();
        }
        if is_self_pid(pid) {
            return run_on_main_thread_bounded(120, move || {
                collect_ax_tree_inner(pid, max_nodes, 60, true)
            })
            .unwrap_or_default();
        }
        collect_ax_tree_inner(pid, max_nodes, 380, false)
    }

    fn collect_ax_windows_tree_inner(
        pid: i32,
        max_nodes: usize,
        budget_ms: u64,
        is_self: bool,
    ) -> Vec<AxNode> {
        let mut out = Vec::new();
        let Some(root) = (unsafe { CfOwned::new(AXUIElementCreateApplication(pid)) }) else {
            return out;
        };
        set_ax_timeout(root.0, 0.15);
        if !is_self {
            enable_manual_accessibility_best_effort(root.0);
        }
        let deadline = Instant::now() + Duration::from_millis(budget_ms.clamp(30, 500));
        let cap = max_nodes.clamp(10, 220);

        if let Some(windows) = copy_ax_attr(root.0, "AXWindows") {
            unsafe {
                if CFGetTypeID(windows.0) == CFArrayGetTypeID() {
                    let count = CFArrayGetCount(windows.0).min(16);
                    for i in 0..count {
                        if out.len() >= cap || Instant::now() >= deadline {
                            break;
                        }
                        let win = CFArrayGetValueAtIndex(windows.0, i);
                        if !win.is_null() {
                            set_ax_timeout(win, 0.15);
                            let win_clip = match read_ax_bounds(win) {
                                (Some(wx), Some(wy), Some(ww), Some(wh)) if ww > 0 && wh > 0 => {
                                    Some((wx, wy, ww, wh))
                                }
                                _ => None,
                            };
                            walk_ax_bfs(win, 20, cap, deadline, win_clip, is_self, &mut out);
                        }
                    }
                }
            }
        }

        if out.is_empty() && Instant::now() < deadline {
            if let Some(focused_win) =
                copy_ax_attr(root.0, "AXFocusedWindow").or_else(|| copy_ax_attr(root.0, "AXMainWindow"))
            {
                set_ax_timeout(focused_win.0, 0.15);
                walk_ax_bfs(focused_win.0, 20, cap, deadline, None, is_self, &mut out);
            }
        }
        if out.is_empty() && Instant::now() < deadline {
            walk_ax_bfs(root.0, 10, cap, deadline, None, is_self, &mut out);
        }
        out
    }

    /// Collects Accessibility nodes across ALL windows (`AXWindows`) of an application PID.
    /// Essential for `LSUIElement` system overlays like `screencaptureui` (`Cmd+Shift+5`)
    /// whose floating toolbar panel is often separate from `AXMainWindow`/`AXFocusedWindow`.
    /// When `pid` is Halo's own process, always executes on the macOS main thread (skipping
    /// embedded `WKWebView` `AXWebArea` subtrees) to prevent WebKit background-thread crashes.
    pub fn collect_ax_windows_tree(pid: i32, max_nodes: usize, budget_ms: u64) -> Vec<AxNode> {
        if pid <= 0 || !is_accessibility_trusted() {
            return Vec::new();
        }
        if is_self_pid(pid) {
            let self_budget = budget_ms.clamp(30, 75);
            return run_on_main_thread_bounded((self_budget + 60) as u32, move || {
                collect_ax_windows_tree_inner(pid, max_nodes, self_budget, true)
            })
            .unwrap_or_default();
        }
        collect_ax_windows_tree_inner(pid, max_nodes, budget_ms, false)
    }

    fn walk_ax_bfs(
        root: AXUIElementRef,
        max_depth: usize,
        max_nodes: usize,
        deadline: Instant,
        win_clip: Option<(i32, i32, i32, i32)>,
        skip_web_areas: bool,
        out: &mut Vec<AxNode>,
    ) {
        if root.is_null() || out.len() >= max_nodes || Instant::now() >= deadline {
            return;
        }
        let Some(owned_root) = (unsafe { CfOwned::new(CFRetain(root)) }) else {
            return;
        };
        let mut queue: VecDeque<(CfOwned, usize)> = VecDeque::with_capacity(64);
        queue.push_back((owned_root, 0));

        while let Some((node, depth)) = queue.pop_front() {
            if depth > max_depth || out.len() >= max_nodes || Instant::now() >= deadline {
                break;
            }
            let el = node.0;
            let role = copy_ax_attr(el, "AXRole")
                .and_then(|v| cf_string_to_rust(v.0))
                .unwrap_or_default();

            // Skip menu bar / scroll bar noise that floods AX node budgets
            if matches!(role.as_str(), "AXMenuBar" | "AXMenuBarItem" | "AXScrollBar") {
                continue;
            }
            // When walking Halo's own windows on the main thread, do not descend into embedded
            // WKWebView DOM trees (`AXWebArea`, e.g. Halo Board content already provided via prompt).
            if skip_web_areas && role == "AXWebArea" {
                continue;
            }

            let title = copy_ax_attr(el, "AXTitle")
                .and_then(|v| cf_string_to_rust(v.0))
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    copy_ax_attr(el, "AXDescription")
                        .and_then(|v| cf_string_to_rust(v.0))
                        .filter(|s| !s.trim().is_empty())
                })
                .or_else(|| {
                    copy_ax_attr(el, "AXHelp")
                        .and_then(|v| cf_string_to_rust(v.0))
                        .filter(|s| !s.trim().is_empty())
                });
            let value = copy_ax_attr(el, "AXValue")
                .and_then(|v| cf_value_to_string(v.0))
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.chars().take(80).collect());

            let (x, y, w, h) = read_ax_bounds(el);
            let has_box = w.unwrap_or(0) > 0 && h.unwrap_or(0) > 0;
            let has_label = title.is_some() || value.is_some();
            let visible_in_window = is_box_inside_clip(x, y, w, h, win_clip);

            // Keep visible labeled elements and interactive controls; filter out scrolled-offscreen nodes
            if !role.is_empty()
                && visible_in_window
                && (has_label || (has_box && is_interactive_or_leaf_role(&role) && role != "AXStaticText"))
            {
                let enabled = copy_ax_attr(el, "AXEnabled").and_then(|v| cf_bool_to_rust(v.0));
                let selected = copy_ax_attr(el, "AXSelected").and_then(|v| cf_bool_to_rust(v.0));
                let cx = match (x, w) {
                    (Some(px), Some(pw)) => Some(px + pw / 2),
                    _ => None,
                };
                let cy = match (y, h) {
                    (Some(py), Some(ph)) => Some(py + ph / 2),
                    _ => None,
                };
                out.push(AxNode {
                    role,
                    title,
                    value,
                    enabled,
                    selected,
                    x,
                    y,
                    w,
                    h,
                    cx,
                    cy,
                });
            }

            if depth == max_depth || out.len() >= max_nodes || Instant::now() >= deadline {
                continue;
            }

            if let Some(children) = copy_ax_attr(el, "AXChildren") {
                unsafe {
                    if CFGetTypeID(children.0) == CFArrayGetTypeID() {
                        let count = CFArrayGetCount(children.0).min(80);
                        for i in 0..count {
                            if queue.len() >= 900 || Instant::now() >= deadline {
                                break;
                            }
                            let child = CFArrayGetValueAtIndex(children.0, i);
                            if !child.is_null()
                                && let Some(retained) = CfOwned::new(CFRetain(child))
                            {
                                queue.push_back((retained, depth + 1));
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
pub use mac::*;
