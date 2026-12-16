//! macOS CoreGraphics, CoreFoundation, and ApplicationServices FFI bindings.

#![allow(non_upper_case_globals)]

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::c_void;
    use std::ptr;
    use std::thread;
    use std::time::Duration;

    pub type CFTypeRef = *const c_void;
    pub type CFStringRef = *const c_void;
    pub type CFArrayRef = *const c_void;
    pub type CFDictionaryRef = *const c_void;
    pub type AXUIElementRef = *const c_void;
    pub type CGEventRef = *const c_void;

    const kCFStringEncodingUTF8: u32 = 0x0800_0100;
    const kAXErrorSuccess: i32 = 0;
    const kAXValueTypeCGPoint: u32 = 1;
    const kAXValueTypeCGSize: u32 = 2;

    const kCGHIDEventTap: u32 = 0;
    const kCGMouseEventClickState: u32 = 1;
    const kCGScrollEventUnitPixel: u32 = 0;

    // CGEventType
    const kCGEventLeftMouseDown: u32 = 1;
    const kCGEventLeftMouseUp: u32 = 2;
    const kCGEventRightMouseDown: u32 = 3;
    const kCGEventRightMouseUp: u32 = 4;
    const kCGEventMouseMoved: u32 = 5;
    const kCGEventLeftMouseDragged: u32 = 6;

    // CGMouseButton
    const kCGMouseButtonLeft: u32 = 0;
    const kCGMouseButtonRight: u32 = 1;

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

        fn CFRelease(cf: CFTypeRef);
        fn CFGetTypeID(cf: CFTypeRef) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFArrayGetTypeID() -> usize;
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
        fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
        fn AXUIElementCopyAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: *mut CFTypeRef,
        ) -> i32;
        fn AXValueGetValue(value: CFTypeRef, the_type: u32, value_ptr: *mut c_void) -> u8;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> u8;
        fn CGRequestScreenCaptureAccess() -> u8;

        fn CGMainDisplayID() -> u32;
        fn CGDisplayBounds(display: u32) -> CGRect;
        fn CGWarpMouseCursorPosition(new_cursor_position: CGPoint) -> i32;

        fn CGEventCreate(source: *const c_void) -> CGEventRef;
        fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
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

    /// Posts an authentic `kCGEventMouseMoved` at `(x, y)` (for hover menus & window edges)
    /// and restores the user's physical cursor position.
    pub fn mouse_move(x: f64, y: f64) {
        let (orig_x, orig_y) = cursor_location();
        let pt = CGPoint { x, y };
        unsafe {
            if let Some(ev) = CfOwned::new(CGEventCreateMouseEvent(
                ptr::null(),
                kCGEventMouseMoved,
                pt,
                kCGMouseButtonLeft,
            )) {
                CGEventPost(kCGHIDEventTap, ev.0);
            }
        }
        thread::sleep(Duration::from_millis(12));
        warp_cursor(orig_x, orig_y);
    }

    /// Posts authentic mouse click event(s) at `(x, y)` with a per-click callback so visual ripples
    /// and click SFX synchronize precisely with every OS click, then restores the user's real cursor.
    pub fn mouse_click_with_cb<F>(x: f64, y: f64, right_button: bool, clicks: u32, mut on_click: F)
    where
        F: FnMut(u32),
    {
        let (orig_x, orig_y) = cursor_location();
        let (down_type, up_type, btn) = if right_button {
            (kCGEventRightMouseDown, kCGEventRightMouseUp, kCGMouseButtonRight)
        } else {
            (kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGMouseButtonLeft)
        };
        let pt = CGPoint { x, y };
        let count = clicks.clamp(1, 3);
        unsafe {
            // Move hover event onto target first so apps register hover/focus cleanly
            if let Some(mv) = CfOwned::new(CGEventCreateMouseEvent(
                ptr::null(),
                kCGEventMouseMoved,
                pt,
                kCGMouseButtonLeft,
            )) {
                CGEventPost(kCGHIDEventTap, mv.0);
            }
            thread::sleep(Duration::from_millis(10));
            for state in 1..=count {
                on_click(state);
                if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(ptr::null(), down_type, pt, btn)) {
                    CGEventSetIntegerValueField(down.0, kCGMouseEventClickState, state as i64);
                    CGEventPost(kCGHIDEventTap, down.0);
                }
                thread::sleep(Duration::from_millis(20));
                if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(ptr::null(), up_type, pt, btn)) {
                    CGEventSetIntegerValueField(up.0, kCGMouseEventClickState, state as i64);
                    CGEventPost(kCGHIDEventTap, up.0);
                }
                if state < count {
                    thread::sleep(Duration::from_millis(76));
                }
            }
        }
        thread::sleep(Duration::from_millis(10));
        warp_cursor(orig_x, orig_y);
    }

    pub fn mouse_drag<F, C>(
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
        mut on_step: F,
        mut is_cancelled: C,
    ) where
        F: FnMut(f64, f64),
        C: FnMut() -> bool,
    {
        let (orig_x, orig_y) = cursor_location();
        let start = CGPoint { x: from_x, y: from_y };
        let mut last_pt = start;
        let dist = ((to_x - from_x).powi(2) + (to_y - from_y).powi(2)).sqrt();
        let steps = (dist / 16.0).clamp(18.0, 36.0).round() as usize;
        unsafe {
            if let Some(mv) = CfOwned::new(CGEventCreateMouseEvent(
                ptr::null(),
                kCGEventMouseMoved,
                start,
                kCGMouseButtonLeft,
            )) {
                CGEventPost(kCGHIDEventTap, mv.0);
            }
            thread::sleep(Duration::from_millis(10));
            if let Some(down) = CfOwned::new(CGEventCreateMouseEvent(
                ptr::null(),
                kCGEventLeftMouseDown,
                start,
                kCGMouseButtonLeft,
            )) {
                CGEventPost(kCGHIDEventTap, down.0);
            }
            // Brief tactile press hold before moving so apps reliably enter drag/selection mode
            thread::sleep(Duration::from_millis(45));
            for i in 1..=steps {
                if is_cancelled() {
                    break;
                }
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
                if let Some(drag) = CfOwned::new(CGEventCreateMouseEvent(
                    ptr::null(),
                    kCGEventLeftMouseDragged,
                    pt,
                    kCGMouseButtonLeft,
                )) {
                    CGEventPost(kCGHIDEventTap, drag.0);
                }
                thread::sleep(Duration::from_millis(16));
            }
            thread::sleep(Duration::from_millis(24));
            // Always release mouse button cleanly even if cancelled mid-drag!
            if let Some(up) = CfOwned::new(CGEventCreateMouseEvent(
                ptr::null(),
                kCGEventLeftMouseUp,
                last_pt,
                kCGMouseButtonLeft,
            )) {
                CGEventPost(kCGHIDEventTap, up.0);
            }
        }
        thread::sleep(Duration::from_millis(12));
        warp_cursor(orig_x, orig_y);
    }

    pub fn mouse_scroll<C>(x: f64, y: f64, dx: i32, dy: i32, mut is_cancelled: C)
    where
        C: FnMut() -> bool,
    {
        let (orig_x, orig_y) = cursor_location();
        // Smooth eased trackpad-like multi-step scroll preserving exact integer total (dx, dy)
        const WEIGHTS: [f64; 7] = [0.08, 0.14, 0.20, 0.22, 0.18, 0.12, 0.06];
        let mut rem_x = dx;
        let mut rem_y = dy;
        for (idx, &w) in WEIGHTS.iter().enumerate() {
            if is_cancelled() {
                break;
            }
            let is_last = idx + 1 == WEIGHTS.len();
            let step_x = if is_last {
                rem_x
            } else {
                let s = ((dx as f64) * w).round() as i32;
                rem_x -= s;
                s
            };
            let step_y = if is_last {
                rem_y
            } else {
                let s = ((dy as f64) * w).round() as i32;
                rem_y -= s;
                s
            };
            if step_x == 0 && step_y == 0 {
                continue;
            }
            warp_cursor(x, y);
            unsafe {
                if let Some(ev) = CfOwned::new(CGEventCreateScrollWheelEvent(
                    ptr::null(),
                    kCGScrollEventUnitPixel,
                    2,
                    step_y,
                    step_x,
                )) {
                    CGEventPost(kCGHIDEventTap, ev.0);
                }
            }
            thread::sleep(Duration::from_millis(2));
            warp_cursor(orig_x, orig_y);
            if !is_last {
                thread::sleep(Duration::from_millis(22));
            }
        }
    }

    pub fn keyboard_hotkey(keycode: u16, flags: u64) {
        unsafe {
            if let Some(down) = CfOwned::new(CGEventCreateKeyboardEvent(ptr::null(), keycode, 1)) {
                CGEventSetFlags(down.0, flags);
                CGEventPost(kCGHIDEventTap, down.0);
            }
            thread::sleep(Duration::from_millis(22));
            if let Some(up) = CfOwned::new(CGEventCreateKeyboardEvent(ptr::null(), keycode, 0)) {
                CGEventSetFlags(up.0, flags);
                CGEventPost(kCGHIDEventTap, up.0);
            }
        }
    }

    /// Types a single Unicode character cleanly as an authentic keystroke event (supporting ASCII,
    /// CJK/Chinese, and Emoji surrogate pairs) with zero stray modifier flags.
    pub fn keyboard_type_char(ch: char) {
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
        unsafe {
            if let Some(down) = CfOwned::new(CGEventCreateKeyboardEvent(ptr::null(), 0, 1)) {
                CGEventSetFlags(down.0, 0);
                CGEventKeyboardSetUnicodeString(down.0, encoded.len(), encoded.as_ptr());
                CGEventPost(kCGHIDEventTap, down.0);
            }
            thread::sleep(Duration::from_millis(6));
            if let Some(up) = CfOwned::new(CGEventCreateKeyboardEvent(ptr::null(), 0, 0)) {
                CGEventSetFlags(up.0, 0);
                CGEventKeyboardSetUnicodeString(up.0, encoded.len(), encoded.as_ptr());
                CGEventPost(kCGHIDEventTap, up.0);
            }
        }
    }

    #[derive(Debug, Clone, serde::Serialize)]
    pub struct AxNode {
        pub role: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub value: Option<String>,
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
        let win = copy_ax_attr(app.0, "AXFocusedWindow")
            .or_else(|| copy_ax_attr(app.0, "AXMainWindow"));
        if let Some(w) = win
            && let Some(t) = copy_ax_attr(w.0, "AXTitle").and_then(|v| cf_string_to_rust(v.0))
        {
            return t.trim().to_string();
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

    pub fn collect_ax_tree(pid: i32, max_nodes: usize) -> Vec<AxNode> {
        let mut out = Vec::new();
        if pid <= 0 || !is_accessibility_trusted() {
            return out;
        }
        let Some(root) = (unsafe { CfOwned::new(AXUIElementCreateApplication(pid)) }) else {
            return out;
        };
        let cap = max_nodes.clamp(10, 220);
        // Prefer the active window directly so AXMenuBar doesn't exhaust the node budget
        if let Some(focused_win) =
            copy_ax_attr(root.0, "AXFocusedWindow").or_else(|| copy_ax_attr(root.0, "AXMainWindow"))
        {
            walk_ax(focused_win.0, 0, 12, cap, &mut out);
        }
        if out.is_empty() {
            walk_ax(root.0, 0, 8, cap, &mut out);
        }
        out
    }

    fn walk_ax(
        el: AXUIElementRef,
        depth: usize,
        max_depth: usize,
        max_nodes: usize,
        out: &mut Vec<AxNode>,
    ) {
        if depth > max_depth || out.len() >= max_nodes {
            return;
        }

        let role = copy_ax_attr(el, "AXRole")
            .and_then(|v| cf_string_to_rust(v.0))
            .unwrap_or_default();

        // Skip menu bar / scroll bar noise that floods AX node budgets
        if matches!(role.as_str(), "AXMenuBar" | "AXMenuBarItem" | "AXScrollBar") {
            return;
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
            .and_then(|v| cf_string_to_rust(v.0))
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.chars().take(80).collect());

        let (x, y, w, h) = read_ax_bounds(el);
        let has_box = w.unwrap_or(0) > 0 && h.unwrap_or(0) > 0;
        let has_label = title.is_some() || value.is_some();

        // Keep labeled elements and interactive controls; skip empty layout containers (AXGroup/AXScrollArea)
        if !role.is_empty()
            && (has_label || (has_box && is_interactive_or_leaf_role(&role) && role != "AXStaticText"))
        {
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
                x,
                y,
                w,
                h,
                cx,
                cy,
            });
        }

        if depth == max_depth || out.len() >= max_nodes {
            return;
        }

        if let Some(children) = copy_ax_attr(el, "AXChildren") {
            unsafe {
                if CFGetTypeID(children.0) == CFArrayGetTypeID() {
                    let count = CFArrayGetCount(children.0).min(80);
                    for i in 0..count {
                        if out.len() >= max_nodes {
                            break;
                        }
                        let child = CFArrayGetValueAtIndex(children.0, i);
                        if !child.is_null() {
                            walk_ax(child, depth + 1, max_depth, max_nodes, out);
                        }
                    }
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
pub use mac::*;
