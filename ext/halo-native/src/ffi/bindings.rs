#![allow(non_upper_case_globals, dead_code)]

use std::ffi::c_void;
use std::ptr;

pub type CFTypeRef = *const c_void;
pub type CFStringRef = *const c_void;
pub type CFArrayRef = *const c_void;
pub type CFDictionaryRef = *const c_void;
pub type AXUIElementRef = *const c_void;
pub type CGEventRef = *const c_void;

pub(super) const kCFStringEncodingUTF8: u32 = 0x0800_0100;
pub(super) const kCFNumberSInt64Type: i32 = 4;
pub(super) const kCFNumberFloat64Type: i32 = 6;
pub(super) const kAXErrorSuccess: i32 = 0;
pub(super) const kAXValueTypeCGPoint: u32 = 1;
pub(super) const kAXValueTypeCGSize: u32 = 2;

pub(super) const kCGHIDEventTap: u32 = 0;
pub(super) const kCGEventSourceStatePrivate: i32 = -1;
pub(super) const kCGMouseEventClickState: u32 = 1;
pub(super) const kCGMouseEventDeltaX: u32 = 4;
pub(super) const kCGMouseEventDeltaY: u32 = 5;
pub(super) const kCGTabletEventPointPressure: u32 = 18;
pub(super) const kCGEventTargetUnixProcessID: u32 = 40;
pub(super) const kCGEventSourceUserData: u32 = 42;
pub(super) const kCGEventWindowUnderMousePointerLegacy: u32 = 51;
pub(super) const kCGScrollEventUnitLine: u32 = 1;
pub(super) const kCGMouseEventPressure: u32 = 87;
pub(super) const kCGMouseEventSubtype: u32 = 89;
pub(super) const kCGEventMouseSubtypeTabletPoint: i64 = 1;
pub(super) const kCGMouseEventWindowUnderMousePointer: u32 = 91;
pub(super) const kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent: u32 = 92;

/// Magic tag stamped into `kCGEventSourceUserData` on every synthetic Halo CGEvent so
/// Halo's own hotkey tap (`ptt_daemon`) and cursor overlay (`halo-cursor`) never mistake
/// synthetic input for real user hardware input.
pub const HALO_EVENT_TAG: i64 = 0x4841_4C4F_5359_4E54;

// CGEventType
pub(super) const kCGEventLeftMouseDown: u32 = 1;
pub(super) const kCGEventLeftMouseUp: u32 = 2;
pub(super) const kCGEventRightMouseDown: u32 = 3;
pub(super) const kCGEventRightMouseUp: u32 = 4;
pub(super) const kCGEventMouseMoved: u32 = 5;
pub(super) const kCGEventLeftMouseDragged: u32 = 6;
pub(super) const kCGEventRightMouseDragged: u32 = 7;
pub(super) const kCGEventOtherMouseDown: u32 = 25;
pub(super) const kCGEventOtherMouseUp: u32 = 26;

// CGMouseButton
pub(super) const kCGMouseButtonLeft: u32 = 0;
pub(super) const kCGMouseButtonRight: u32 = 1;
pub(super) const kCGMouseButtonCenter: u32 = 2;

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
    pub(super) static kCFBooleanTrue: CFTypeRef;
    pub(super) static kCFTypeDictionaryKeyCallBacks: u8;
    pub(super) static kCFTypeDictionaryValueCallBacks: u8;

    pub(super) fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    pub(super) fn CFRelease(cf: CFTypeRef);
    pub(super) fn CFGetTypeID(cf: CFTypeRef) -> usize;
    pub(super) fn CFStringGetTypeID() -> usize;
    pub(super) fn CFArrayGetTypeID() -> usize;
    pub(super) fn CFBooleanGetTypeID() -> usize;
    pub(super) fn CFBooleanGetValue(boolean: CFTypeRef) -> u8;
    pub(super) fn CFNumberGetTypeID() -> usize;
    pub(super) fn CFNumberGetValue(number: CFTypeRef, the_type: i32, value_ptr: *mut c_void) -> u8;
    pub(super) fn CFStringCreateWithBytes(
        alloc: *const c_void,
        bytes: *const u8,
        num_bytes: isize,
        encoding: u32,
        is_external_representation: u8,
    ) -> CFStringRef;
    pub(super) fn CFStringGetLength(the_string: CFStringRef) -> isize;
    pub(super) fn CFStringGetCString(
        the_string: CFStringRef,
        buffer: *mut i8,
        buffer_size: isize,
        encoding: u32,
    ) -> u8;
    pub(super) fn CFArrayGetCount(the_array: CFArrayRef) -> isize;
    pub(super) fn CFArrayGetValueAtIndex(the_array: CFArrayRef, idx: isize) -> *const c_void;
    pub(super) fn CFDictionaryCreate(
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
    pub(super) static kAXTrustedCheckOptionPrompt: CFStringRef;

    pub(super) fn AXIsProcessTrusted() -> u8;
    pub(super) fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> u8;
    pub(super) fn AXUIElementCreateSystemWide() -> AXUIElementRef;
    pub(super) fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    pub(super) fn AXUIElementCopyElementAtPosition(
        application: AXUIElementRef,
        x: f32,
        y: f32,
        element: *mut AXUIElementRef,
    ) -> i32;
    pub(super) fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> i32;
    pub(super) fn AXUIElementSetAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: CFTypeRef,
    ) -> i32;
    pub(super) fn AXUIElementSetMessagingTimeout(
        element: AXUIElementRef,
        timeout_in_seconds: f32,
    ) -> i32;
    pub(super) fn AXUIElementGetPid(element: AXUIElementRef, pid: *mut i32) -> i32;
    pub(super) fn AXValueGetValue(value: CFTypeRef, the_type: u32, value_ptr: *mut c_void) -> u8;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    pub(super) fn CGPreflightScreenCaptureAccess() -> u8;
    pub(super) fn CGRequestScreenCaptureAccess() -> u8;

    pub(super) fn CGMainDisplayID() -> u32;
    pub(super) fn CGDisplayBounds(display: u32) -> CGRect;
    pub(super) fn CGWarpMouseCursorPosition(new_cursor_position: CGPoint) -> i32;

    pub(super) fn CGEventSourceCreate(state_id: i32) -> *const c_void;
    pub(super) fn CGEventSourceSetLocalEventsSuppressionInterval(source: *const c_void, seconds: f64);
    pub(super) fn CGEventCreate(source: *const c_void) -> CGEventRef;
    pub(super) fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
    pub(super) fn CGEventSetLocation(event: CGEventRef, location: CGPoint);
    pub(super) fn CGEventCreateMouseEvent(
        source: *const c_void,
        mouse_type: u32,
        mouse_cursor_position: CGPoint,
        mouse_button: u32,
    ) -> CGEventRef;
    pub(super) fn CGEventCreateScrollWheelEvent(
        source: *const c_void,
        units: u32,
        wheel_count: u32,
        wheel1: i32,
        ...
    ) -> CGEventRef;
    pub(super) fn CGEventCreateKeyboardEvent(
        source: *const c_void,
        virtual_key: u16,
        key_down: u8,
    ) -> CGEventRef;
    pub(super) fn CGEventKeyboardSetUnicodeString(
        event: CGEventRef,
        string_length: usize,
        unicode_string: *const u16,
    );
    pub(super) fn CGEventSetFlags(event: CGEventRef, flags: u64);
    pub(super) fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
    pub(super) fn CGEventSetDoubleValueField(event: CGEventRef, field: u32, value: f64);
    pub(super) fn CGEventPost(tap: u32, event: CGEventRef);
    pub(super) fn CGEventPostToPid(pid: i32, event: CGEventRef);

    pub(super) fn halo_pb_begin_transient_text(utf8_text: *const std::ffi::c_char, out_change_count: *mut i64) -> *mut c_void;
    pub(super) fn halo_pb_restore_snapshot(snapshot_handle: *mut c_void, expected_change_count: i64);
    #[cfg(test)]
    pub(super) fn halo_is_main_thread() -> i32;
    pub(super) fn halo_run_on_main_with_timeout(
        func: unsafe extern "C" fn(*mut c_void),
        ctx: *mut c_void,
        timeout_ms: u32,
    ) -> i32;
    pub(super) fn halo_self_window_hit_at_point(
        x: f64,
        y: f64,
        self_pid: i32,
        cursor_pid: i32,
    ) -> i32;
}

