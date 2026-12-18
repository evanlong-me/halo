//! macOS CoreGraphics, CoreFoundation, and ApplicationServices FFI bindings.

#![allow(non_upper_case_globals)]

#[cfg(target_os = "macos")]
mod mac {
    use std::collections::VecDeque;
    use std::ffi::c_void;
    use std::ptr;
    use std::thread;
    use std::time::{Duration, Instant};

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
    const kCGEventSourceUserData: u32 = 42;
    const kCGScrollEventUnitPixel: u32 = 0;
    const kCGScrollWheelEventIsContinuous: u32 = 88;
    const kCGScrollWheelEventScrollPhase: u32 = 99;
    const kCGScrollWheelEventMomentumPhase: u32 = 123;
    const kCGScrollPhaseBegan: i64 = 1;
    const kCGScrollPhaseChanged: i64 = 2;
    const kCGScrollPhaseEnded: i64 = 4;
    const kCGScrollPhaseCancelled: i64 = 8;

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
        fn CGAssociateMouseAndMouseCursorPosition(connected: u8) -> i32;
        fn CGGetLastMouseDelta(delta_x: *mut i32, delta_y: *mut i32);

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
        fn CGEventPost(tap: u32, event: CGEventRef);

        fn halo_pb_begin_transient_text(utf8_text: *const std::ffi::c_char, out_change_count: *mut i64) -> *mut c_void;
        fn halo_pb_restore_snapshot(snapshot_handle: *mut c_void, expected_change_count: i64);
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
    fn post_tagged_mouse_moved(src_ptr: *const c_void, x: f64, y: f64) {
        unsafe {
            if let Some(ev) = CfOwned::new(CGEventCreateMouseEvent(
                src_ptr,
                kCGEventMouseMoved,
                CGPoint { x, y },
                kCGMouseButtonLeft,
            )) {
                tag_event(ev.0);
                CGEventPost(kCGHIDEventTap, ev.0);
            }
        }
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

    /// RAII guard isolating the user's real physical mouse during brief synthetic injections:
    /// - Decouples physical HID movement from the synthetic click/drag coordinate
    /// - Accumulates any real physical mouse delta via `CGGetLastMouseDelta`
    /// - On drop, warps back to `(orig + delta)`, re-associates immediately, and posts a tagged
    ///   `MouseMoved` so the real cursor's visual shape reverts out of any leaked I-beam state.
    struct RealCursorIsolationGuard {
        orig_x: f64,
        orig_y: f64,
        delta_x: f64,
        delta_y: f64,
        src_ptr: *const c_void,
    }

    impl RealCursorIsolationGuard {
        fn enter(src_ptr: *const c_void) -> Self {
            let (orig_x, orig_y) = cursor_location();
            unsafe {
                let _ = CGAssociateMouseAndMouseCursorPosition(0);
                let (mut dx, mut dy) = (0_i32, 0_i32);
                CGGetLastMouseDelta(&raw mut dx, &raw mut dy);
            }
            Self {
                orig_x,
                orig_y,
                delta_x: 0.0,
                delta_y: 0.0,
                src_ptr,
            }
        }

        fn pump_physical_delta(&mut self) {
            unsafe {
                let (mut dx, mut dy) = (0_i32, 0_i32);
                CGGetLastMouseDelta(&raw mut dx, &raw mut dy);
                self.delta_x += dx as f64;
                self.delta_y += dy as f64;
            }
        }

        fn restored_point(&self) -> (f64, f64) {
            (self.orig_x + self.delta_x, self.orig_y + self.delta_y)
        }
    }

    impl Drop for RealCursorIsolationGuard {
        fn drop(&mut self) {
            self.pump_physical_delta();
            let (rx, ry) = self.restored_point();
            unsafe {
                let _ = CGWarpMouseCursorPosition(CGPoint { x: rx, y: ry });
                let _ = CGAssociateMouseAndMouseCursorPosition(1);
            }
            // Single exact-coordinate tagged MouseMoved avoids sub-pixel hover enter/leave jitter
            // when the user's real mouse rests near a button or tooltip edge.
            post_tagged_mouse_moved(self.src_ptr, rx, ry);
        }
    }

    /// Moves the pointer to `(x, y)` and leaves hover state intact (unlike click, does NOT warp
    /// away after 2ms, so hover menus, tooltips, and hover-revealed buttons stay open!).
    pub fn mouse_move(x: f64, y: f64) {
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        warp_cursor(x, y);
        post_tagged_mouse_moved(src_ptr, x, y);
        thread::sleep(Duration::from_millis(16));
    }

    /// Posts authentic mouse click event(s) at `(x, y)` (left / right / middle + optional modifiers)
    /// with reliable frame-spanning timing (14ms hover settle -> 18ms press -> 12ms release settle)
    /// so Electron, Chromium, WebKit, and native macOS controls never drop clicks or hover states,
    /// then restores the user's real cursor position & visual shape cleanly.
    pub fn mouse_click_with_cb<F>(
        x: f64,
        y: f64,
        button: MouseButton,
        clicks: u32,
        modifiers: u64,
        mut on_click: F,
    ) where
        F: FnMut(u32),
    {
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        let _guard = RealCursorIsolationGuard::enter(src_ptr);
        let (down_type, up_type, btn) = match button {
            MouseButton::Right => (kCGEventRightMouseDown, kCGEventRightMouseUp, kCGMouseButtonRight),
            MouseButton::Middle => (kCGEventOtherMouseDown, kCGEventOtherMouseUp, kCGMouseButtonCenter),
            MouseButton::Left => (kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGMouseButtonLeft),
        };
        let pt = CGPoint { x, y };
        let count = clicks.clamp(1, 3);
        unsafe {
            warp_cursor(x, y);
            post_tagged_mouse_moved(src_ptr, x, y);
            thread::sleep(Duration::from_millis(14));
            for state in 1..=count {
                on_click(state);
                if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, down_type, pt, btn)) {
                    tag_event(down.0);
                    CGEventSetFlags(down.0, modifiers);
                    CGEventSetIntegerValueField(down.0, kCGMouseEventClickState, state as i64);
                    CGEventPost(kCGHIDEventTap, down.0);
                }
                thread::sleep(Duration::from_millis(18));
                if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, up_type, pt, btn)) {
                    tag_event(up.0);
                    CGEventSetFlags(up.0, modifiers);
                    CGEventSetIntegerValueField(up.0, kCGMouseEventClickState, state as i64);
                    CGEventPost(kCGHIDEventTap, up.0);
                }
                if state < count {
                    thread::sleep(Duration::from_millis(38));
                }
            }
        }
        thread::sleep(Duration::from_millis(12));
    }

    #[allow(clippy::too_many_arguments)]
    pub fn mouse_drag<F, C>(
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
        right_button: bool,
        modifiers: u64,
        mut on_step: F,
        mut is_cancelled: C,
    ) where
        F: FnMut(f64, f64),
        C: FnMut() -> bool,
    {
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        let mut guard = RealCursorIsolationGuard::enter(src_ptr);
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
        let dist = ((to_x - from_x).powi(2) + (to_y - from_y).powi(2)).sqrt();
        let steps = (dist / 36.0).clamp(8.0, 22.0).round() as usize;
        let step_ms: u64 = 7;
        unsafe {
            warp_cursor(from_x, from_y);
            post_tagged_mouse_moved(src_ptr, from_x, from_y);
            thread::sleep(Duration::from_millis(12));
            if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, down_type, start, btn)) {
                tag_event(down.0);
                CGEventSetFlags(down.0, modifiers);
                CGEventPost(kCGHIDEventTap, down.0);
            }
            // Hold briefly so macOS apps & sliders reliably enter drag/selection mode
            thread::sleep(Duration::from_millis(18));
            for i in 1..=steps {
                if is_cancelled() {
                    break;
                }
                guard.pump_physical_delta();
                let lin = i as f64 / steps as f64;
                // Smooth cubic ease-in-out drag motion so user can clearly follow the drag
                let t = if lin < 0.5 {
                    4.0 * lin * lin * lin
                } else {
                    1.0 - (-2.0 * lin + 2.0).powi(3) * 0.5
                };
                let px = from_x + (to_x - from_x) * t;
                let py = from_y + (to_y - from_y) * t;
                let pt = CGPoint { x: px, y: py };
                last_pt = pt;
                on_step(px, py);
                warp_cursor(px, py);
                if let Some(drag) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, drag_type, pt, btn)) {
                    tag_event(drag.0);
                    CGEventSetFlags(drag.0, modifiers);
                    CGEventPost(kCGHIDEventTap, drag.0);
                }
                thread::sleep(Duration::from_millis(step_ms));
            }
            thread::sleep(Duration::from_millis(14));
            // Always release mouse button cleanly even if cancelled mid-drag!
            if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(src_ptr, up_type, last_pt, btn)) {
                tag_event(up.0);
                CGEventSetFlags(up.0, modifiers);
                CGEventPost(kCGHIDEventTap, up.0);
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn post_continuous_scroll_event(
        src_ptr: *const c_void,
        pt: CGPoint,
        step_x: i32,
        step_y: i32,
        phase: i64,
    ) {
        unsafe {
            if let Some(ev) = CfOwned::new(CGEventCreateScrollWheelEvent(
                src_ptr,
                kCGScrollEventUnitPixel,
                2,
                step_y,
                step_x,
            )) {
                tag_event(ev.0);
                CGEventSetLocation(ev.0, pt);
                CGEventSetIntegerValueField(ev.0, kCGScrollWheelEventIsContinuous, 1);
                CGEventSetIntegerValueField(ev.0, kCGScrollWheelEventScrollPhase, phase);
                CGEventSetIntegerValueField(ev.0, kCGScrollWheelEventMomentumPhase, 0);
                CGEventPost(kCGHIDEventTap, ev.0);
            }
        }
    }

    pub fn mouse_scroll<C>(x: f64, y: f64, dx: i32, dy: i32, mut is_cancelled: C)
    where
        C: FnMut() -> bool,
    {
        let (steps, step_ms) = crate::mac_tools::plan_smooth_scroll_steps(dx, dy);
        if steps.is_empty() {
            return;
        }
        let src = private_event_source();
        let src_ptr = src.as_ref().map_or(ptr::null(), |s| s.0);
        let mut guard = RealCursorIsolationGuard::enter(src_ptr);
        let pt = CGPoint { x, y };
        // Warp once before the eased trackpad-like scroll gesture so macOS routes every event
        // cleanly to the scroll view under (x, y) while keeping the pointer anchored;
        // `RealCursorIsolationGuard::drop` restores the user's physical cursor cleanly once at the end.
        warp_cursor(x, y);
        post_continuous_scroll_event(src_ptr, pt, 0, 0, kCGScrollPhaseBegan);
        thread::sleep(Duration::from_millis(2));

        let mut cancelled = false;
        let total = steps.len();
        for (idx, &(step_x, step_y)) in steps.iter().enumerate() {
            if is_cancelled() {
                cancelled = true;
                break;
            }
            guard.pump_physical_delta();
            if step_x != 0 || step_y != 0 {
                post_continuous_scroll_event(src_ptr, pt, step_x, step_y, kCGScrollPhaseChanged);
            }
            if idx + 1 < total {
                thread::sleep(Duration::from_millis(step_ms));
            }
        }

        post_continuous_scroll_event(
            src_ptr,
            pt,
            0,
            0,
            if cancelled {
                kCGScrollPhaseCancelled
            } else {
                kCGScrollPhaseEnded
            },
        );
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

    /// Returns true if the currently focused UI control is a password / secure field (`AXSecureTextField`).
    pub fn is_focused_element_secure() -> bool {
        if !is_accessibility_trusted() {
            return false;
        }
        let Some(sys) = (unsafe { CfOwned::new(AXUIElementCreateSystemWide()) }) else {
            return false;
        };
        set_ax_timeout(sys.0, 0.04);
        let Some(focused) = copy_ax_attr(sys.0, "AXFocusedUIElement") else {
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

    /// Probes the Accessibility element beneath `(x, y)` to choose the virtual cursor's shape
    /// (`"ibeam"`, `"hand"`, or `"arrow"`) without touching the user's real hardware cursor.
    /// Uses a strict 50ms AX timeout and ignores Halo's own windows so high-load screen recording
    /// never stalls mouse injection.
    pub fn probe_cursor_shape_at(x: f64, y: f64) -> &'static str {
        if !is_accessibility_trusted() {
            return "arrow";
        }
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
        let classify_role = |r: &str| -> Option<&'static str> {
            match r {
                "AXTextField" | "AXSecureTextField" | "AXTextArea" | "AXSearchField" | "AXComboBox" => {
                    Some("ibeam")
                }
                "AXButton" | "AXLink" | "AXMenuItem" | "AXTab" | "AXPopUpButton" | "AXCheckBox"
                | "AXRadioButton" => Some("hand"),
                _ => None,
            }
        };
        if let Some(kind) = classify_role(&role) {
            return kind;
        }
        // In browsers/Electron/WebKit, hit-testing an editable field often lands on inner AXStaticText/AXGroup
        if let Some(parent) = copy_ax_attr(el.0, "AXParent")
            && let Some(parent_role) = copy_ax_attr(parent.0, "AXRole").and_then(|v| cf_string_to_rust(v.0))
            && let Some(kind) = classify_role(&parent_role)
        {
            return kind;
        }
        "arrow"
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

    pub fn focused_input_info() -> Option<FocusedInputInfo> {
        if !is_accessibility_trusted() {
            return None;
        }
        let sys = unsafe { CfOwned::new(AXUIElementCreateSystemWide()) }?;
        set_ax_timeout(sys.0, 0.04);
        let focused = copy_ax_attr(sys.0, "AXFocusedUIElement")?;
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
    }

    /// Fast (<40ms) point Accessibility hit-test at global logical `(x, y)` for pre/post click
    /// target verification and toggle state reporting.
    pub fn probe_element_at(x: f64, y: f64) -> Option<AxPointProbe> {
        if !is_accessibility_trusted() {
            return None;
        }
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
        })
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

    pub fn focused_window_title(pid: i32) -> String {
        if pid <= 0 || !is_accessibility_trusted() {
            return String::new();
        }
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

    pub fn collect_ax_tree(pid: i32, max_nodes: usize) -> Vec<AxNode> {
        let mut out = Vec::new();
        if pid <= 0 || !is_accessibility_trusted() {
            return out;
        }
        let Some(root) = (unsafe { CfOwned::new(AXUIElementCreateApplication(pid)) }) else {
            return out;
        };
        // Bound every AX IPC call to 150ms and cap total walk wall-clock to 380ms.
        set_ax_timeout(root.0, 0.15);
        enable_manual_accessibility_best_effort(root.0);
        let deadline = Instant::now() + Duration::from_millis(380);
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
            walk_ax_bfs(focused_win.0, 22, cap, deadline, win_clip, &mut out);
        }
        if out.is_empty() && Instant::now() < deadline {
            walk_ax_bfs(root.0, 12, cap, deadline, None, &mut out);
        }
        out
    }

    /// Collects Accessibility nodes across ALL windows (`AXWindows`) of an application PID.
    /// Essential for `LSUIElement` system overlays like `screencaptureui` (`Cmd+Shift+5`)
    /// whose floating toolbar panel is often separate from `AXMainWindow`/`AXFocusedWindow`.
    pub fn collect_ax_windows_tree(pid: i32, max_nodes: usize, budget_ms: u64) -> Vec<AxNode> {
        let mut out = Vec::new();
        if pid <= 0 || !is_accessibility_trusted() {
            return out;
        }
        let Some(root) = (unsafe { CfOwned::new(AXUIElementCreateApplication(pid)) }) else {
            return out;
        };
        set_ax_timeout(root.0, 0.15);
        enable_manual_accessibility_best_effort(root.0);
        let deadline = Instant::now() + Duration::from_millis(budget_ms.clamp(60, 500));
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
                            walk_ax_bfs(win, 20, cap, deadline, win_clip, &mut out);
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
                walk_ax_bfs(focused_win.0, 20, cap, deadline, None, &mut out);
            }
        }
        if out.is_empty() && Instant::now() < deadline {
            walk_ax_bfs(root.0, 10, cap, deadline, None, &mut out);
        }
        out
    }

    fn walk_ax_bfs(
        root: AXUIElementRef,
        max_depth: usize,
        max_nodes: usize,
        deadline: Instant,
        win_clip: Option<(i32, i32, i32, i32)>,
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
