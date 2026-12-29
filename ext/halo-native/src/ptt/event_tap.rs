use std::ptr;
use std::sync::atomic::Ordering;
use super::config::*;
#[cfg(target_os = "macos")]


// ============================================================================
// macOS CoreGraphics + CoreFoundation pure C FFI
// ============================================================================

#[cfg(target_os = "macos")]
pub(super) mod cg {
    use std::ffi::c_void;

    pub type CFMachPortRef = *mut c_void;
    pub type CFRunLoopRef = *mut c_void;
    pub type CFRunLoopSourceRef = *mut c_void;
    pub type CFStringRef = *const c_void;
    pub type CGEventTapProxy = *mut c_void;
    pub type CGEventRef = *mut c_void;
    pub type CGEventType = u32;
    pub type CGEventMask = u64;

    pub const K_CG_HID_EVENT_TAP: u32 = 0;
    pub const K_CG_SESSION_EVENT_TAP: u32 = 1;
    pub const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
    pub const K_CG_EVENT_TAP_OPTION_DEFAULT: u32 = 0;
    pub const K_CG_EVENT_TAP_OPTION_LISTEN_ONLY: u32 = 1;

    pub const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
    pub const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
    pub const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
    pub const K_CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
    pub const K_CG_EVENT_RIGHT_MOUSE_DRAGGED: u32 = 7;
    pub const K_CG_EVENT_KEY_DOWN: u32 = 10;
    pub const K_CG_EVENT_KEY_UP: u32 = 11;
    pub const K_CG_EVENT_FLAGS_CHANGED: u32 = 12;
    pub const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
    pub const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;

    pub const K_CG_KEYBOARD_EVENT_AUTOREPEAT: u32 = 8;
    pub const K_CG_KEYBOARD_EVENT_KEYCODE: u32 = 9;
    pub const K_CG_EVENT_SOURCE_USER_DATA: u32 = 42;

    pub const K_CG_EVENT_FLAG_MASK_SHIFT: u64 = 0x0002_0000;
    pub const K_CG_EVENT_FLAG_MASK_CONTROL: u64 = 0x0004_0000;
    pub const K_CG_EVENT_FLAG_MASK_ALTERNATE: u64 = 0x0008_0000;
    pub const K_CG_EVENT_FLAG_MASK_COMMAND: u64 = 0x0010_0000;
    pub const K_CG_EVENT_FLAG_MASK_SECONDARY_FN: u64 = 0x0080_0000;

    // Device-specific modifier masks from IOKit/hidsystem/IOLLEvent.h
    pub const K_DEV_MASK_L_CONTROL: u64 = 0x0000_0001;
    pub const K_DEV_MASK_L_SHIFT: u64 = 0x0000_0002;
    pub const K_DEV_MASK_R_SHIFT: u64 = 0x0000_0004;
    pub const K_DEV_MASK_L_COMMAND: u64 = 0x0000_0008;
    pub const K_DEV_MASK_R_COMMAND: u64 = 0x0000_0010;
    pub const K_DEV_MASK_L_OPTION: u64 = 0x0000_0020;
    pub const K_DEV_MASK_R_OPTION: u64 = 0x0000_0040;
    pub const K_DEV_MASK_R_CONTROL: u64 = 0x0000_2000;

    pub const K_GROUP_MOD_MASK: u64 = K_CG_EVENT_FLAG_MASK_CONTROL
        | K_CG_EVENT_FLAG_MASK_ALTERNATE
        | K_CG_EVENT_FLAG_MASK_SHIFT
        | K_CG_EVENT_FLAG_MASK_COMMAND
        | K_CG_EVENT_FLAG_MASK_SECONDARY_FN;

    pub type CGEventTapCallBack = extern "C" fn(
        proxy: CGEventTapProxy,
        event_type: CGEventType,
        event: CGEventRef,
        user_info: *mut c_void,
    ) -> CGEventRef;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        pub fn CGEventTapCreate(
            tap: u32,
            place: u32,
            options: u32,
            events_of_interest: CGEventMask,
            callback: CGEventTapCallBack,
            user_info: *mut c_void,
        ) -> CFMachPortRef;
        pub fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
        pub fn CGEventTapIsEnabled(tap: CFMachPortRef) -> bool;
        pub fn CGEventGetFlags(event: CGEventRef) -> u64;
        pub fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        pub static kCFRunLoopCommonModes: CFStringRef;
        pub fn CFMachPortCreateRunLoopSource(
            allocator: *const c_void,
            port: CFMachPortRef,
            order: isize,
        ) -> CFRunLoopSourceRef;
        pub fn CFMachPortIsValid(port: CFMachPortRef) -> u8;
        pub fn CFMachPortInvalidate(port: CFMachPortRef);
        pub fn CFRunLoopGetCurrent() -> CFRunLoopRef;
        pub fn CFRunLoopAddSource(
            rl: CFRunLoopRef,
            source: CFRunLoopSourceRef,
            mode: CFStringRef,
        );
        pub fn CFRunLoopRemoveSource(
            rl: CFRunLoopRef,
            source: CFRunLoopSourceRef,
            mode: CFStringRef,
        );
        pub fn CFRunLoopRun();
        pub fn CFRunLoopStop(rl: CFRunLoopRef);
        pub fn CFRelease(cf: *const c_void);
    }
}

#[cfg(target_os = "macos")]
pub(super) use super::tap_slots::*;

pub(super) fn apply_dual_config_to_tap_state(cfg: &DualConfig) {
    if let Ok(mut st) = tap_state().lock() {
        st.ptt = SlotState::from_config(&cfg.ptt, cfg.ptt_enabled);
        st.live_toggle = SlotState::from_config(&cfg.live_toggle, cfg.live_toggle_enabled);
        st.window_toggle = SlotState::from_config(&cfg.window_toggle, cfg.window_toggle_enabled);
        st.stop_back = SlotState::from_config(&cfg.stop_back, cfg.stop_back_enabled);
    }
}

#[cfg(target_os = "macos")]
fn check_and_heal_tap(force: bool) -> bool {
    let now_ms = crate::macos_tools::monotonic_now_ms();
    if !force {
        let last = LAST_TAP_HEALTH_CHECK_MS.load(Ordering::Acquire);
        if now_ms.saturating_sub(last) < 1_500 {
            return true;
        }
    }
    LAST_TAP_HEALTH_CHECK_MS.store(now_ms, Ordering::Release);

    let tap = TAP_PORT.load(Ordering::Acquire);
    if tap.is_null() {
        return false;
    }
    if TAP_LEVEL.load(Ordering::Acquire) == 3 && crate::ffi::is_accessibility_trusted() {
        PHYSICAL_MOUSE_TAP_ACTIVE.store(false, Ordering::SeqCst);
        if let Ok(mut st) = shared().lock() {
            st.active = false;
        }
        let rl = TAP_RUNLOOP.load(Ordering::Acquire);
        if !rl.is_null() {
            unsafe {
                cg::CFRunLoopStop(rl);
            }
        }
        return false;
    }
    if unsafe { cg::CFMachPortIsValid(tap) } == 0 {
        PHYSICAL_MOUSE_TAP_ACTIVE.store(false, Ordering::SeqCst);
        if let Ok(mut st) = shared().lock() {
            st.active = false;
        }
        let rl = TAP_RUNLOOP.load(Ordering::Acquire);
        if !rl.is_null() {
            unsafe {
                cg::CFRunLoopStop(rl);
            }
        }
        return false;
    }
    if unsafe { !cg::CGEventTapIsEnabled(tap) } {
        unsafe {
            cg::CGEventTapEnable(tap, true);
        }
    }
    unsafe { cg::CGEventTapIsEnabled(tap) }
}

pub fn start(
    ptt_cfg: Option<PttHotkeyConfig>,
    ptt_enabled: Option<bool>,
    live_toggle_cfg: Option<PttHotkeyConfig>,
    live_toggle_enabled: Option<bool>,
    window_toggle_cfg: Option<PttHotkeyConfig>,
    window_toggle_enabled: Option<bool>,
    stop_back_cfg: Option<PttHotkeyConfig>,
    stop_back_enabled: Option<bool>,
) -> Result<PttPollResult, String> {
    if let Ok(mut guard) = current_config().lock() {
        if let Some(c) = ptt_cfg {
            guard.ptt = c;
        }
        if let Some(en) = ptt_enabled {
            guard.ptt_enabled = en;
        }
        if let Some(c) = live_toggle_cfg {
            guard.live_toggle = c;
        }
        if let Some(en) = live_toggle_enabled {
            guard.live_toggle_enabled = en;
        }
        if let Some(c) = window_toggle_cfg {
            guard.window_toggle = c;
        }
        if let Some(en) = window_toggle_enabled {
            guard.window_toggle_enabled = en;
        }
        if let Some(c) = stop_back_cfg {
            guard.stop_back = c;
        }
        if let Some(en) = stop_back_enabled {
            guard.stop_back_enabled = en;
        }
    }

    if cfg!(test) {
        return Ok(PttPollResult {
            active: false,
            tap_mode: None,
            events: Vec::new(),
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok(PttPollResult {
            active: false,
            tap_mode: None,
            events: Vec::new(),
        })
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(guard) = current_config().lock() {
            apply_dual_config_to_tap_state(&guard);
        }

        if TAP_THREAD_RUNNING.load(Ordering::SeqCst) && !check_and_heal_tap(true) {
            for _ in 0..10 {
                if !TAP_THREAD_RUNNING.load(Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }

        if !TAP_THREAD_RUNNING.swap(true, Ordering::SeqCst) {
            let (tx, rx) = std::sync::mpsc::channel::<bool>();
            std::thread::spawn(move || {
                let mask: cg::CGEventMask = (1u64 << cg::K_CG_EVENT_FLAGS_CHANGED)
                    | (1u64 << cg::K_CG_EVENT_KEY_DOWN)
                    | (1u64 << cg::K_CG_EVENT_KEY_UP)
                    | (1u64 << cg::K_CG_EVENT_MOUSE_MOVED)
                    | (1u64 << cg::K_CG_EVENT_LEFT_MOUSE_DOWN)
                    | (1u64 << cg::K_CG_EVENT_RIGHT_MOUSE_DOWN)
                    | (1u64 << cg::K_CG_EVENT_LEFT_MOUSE_DRAGGED)
                    | (1u64 << cg::K_CG_EVENT_RIGHT_MOUSE_DRAGGED);

                let (tap, tap_level) = create_best_event_tap(mask);

                if tap.is_null() {
                    TAP_LEVEL.store(0, Ordering::Release);
                    TAP_IS_ACTIVE_FILTER.store(false, Ordering::Release);
                    if let Ok(mut st) = shared().lock() {
                        st.active = false;
                    }
                    TAP_THREAD_RUNNING.store(false, Ordering::SeqCst);
                    let _ = tx.send(false);
                    return;
                }

                let source = unsafe { cg::CFMachPortCreateRunLoopSource(ptr::null(), tap, 0) };
                if source.is_null() {
                    unsafe {
                        cg::CFMachPortInvalidate(tap);
                        cg::CFRelease(tap);
                    }
                    TAP_LEVEL.store(0, Ordering::Release);
                    TAP_IS_ACTIVE_FILTER.store(false, Ordering::Release);
                    if let Ok(mut st) = shared().lock() {
                        st.active = false;
                    }
                    TAP_THREAD_RUNNING.store(false, Ordering::SeqCst);
                    let _ = tx.send(false);
                    return;
                }

                TAP_PORT.store(tap, Ordering::Release);
                TAP_LEVEL.store(tap_level, Ordering::Release);
                TAP_IS_ACTIVE_FILTER.store(tap_level == 1 || tap_level == 2, Ordering::Release);
                unsafe {
                    let rl = cg::CFRunLoopGetCurrent();
                    TAP_RUNLOOP.store(rl, Ordering::Release);
                    cg::CFRunLoopAddSource(rl, source, cg::kCFRunLoopCommonModes);
                    cg::CGEventTapEnable(tap, true);
                }

                if let Ok(mut st) = shared().lock() {
                    st.active = true;
                }
                PHYSICAL_MOUSE_TAP_ACTIVE.store(true, Ordering::SeqCst);
                let _ = tx.send(true);

                unsafe {
                    cg::CFRunLoopRun();
                    TAP_RUNLOOP.store(ptr::null_mut(), Ordering::Release);
                    let rl = cg::CFRunLoopGetCurrent();
                    cg::CFRunLoopRemoveSource(rl, source, cg::kCFRunLoopCommonModes);
                    cg::CFRelease(source);
                    cg::CFMachPortInvalidate(tap);
                    cg::CFRelease(tap);
                }
                PHYSICAL_MOUSE_TAP_ACTIVE.store(false, Ordering::SeqCst);
                TAP_PORT.store(ptr::null_mut(), Ordering::Release);
                TAP_LEVEL.store(0, Ordering::Release);
                TAP_IS_ACTIVE_FILTER.store(false, Ordering::Release);
                if let Ok(mut st) = shared().lock() {
                    st.active = false;
                }
                TAP_THREAD_RUNNING.store(false, Ordering::SeqCst);
            });

            let _ = rx.recv_timeout(std::time::Duration::from_millis(600));
        }

        Ok(poll())
    }
}

pub fn begin_capture(target: Option<String>) -> Result<bool, String> {
    if cfg!(test) {
        return Ok(false);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = target;
        Ok(false)
    }
    #[cfg(target_os = "macos")]
    {
        let res = start(None, None, None, None, None, None, None, None)?;
        if !res.active {
            return Ok(false);
        }
        let clean_target = match target.as_deref() {
            Some("live_toggle") => "live_toggle".to_string(),
            Some("window_toggle") => "window_toggle".to_string(),
            Some("stop_back") => "stop_back".to_string(),
            _ => "ptt".to_string(),
        };
        if let Ok(mut st) = tap_state().lock() {
            st.capturing = true;
            st.capture_target = clean_target;
            st.cap_last_mod_key_code = -1;
            st.cap_peak_group_mods = 0;
            st.cap_peak_mod_count = 0;
            return Ok(true);
        }
        Ok(false)
    }
}

pub fn cancel_capture() -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(mut st) = tap_state().lock() {
            st.capturing = false;
            st.cap_last_mod_key_code = -1;
            st.cap_peak_group_mods = 0;
            st.cap_peak_mod_count = 0;
        }
    }
    Ok(())
}

pub fn poll() -> PttPollResult {
    let was_active = shared().lock().map(|st| st.active).unwrap_or(false);
    #[cfg(target_os = "macos")]
    if was_active && !cfg!(test) {
        let _ = check_and_heal_tap(false);
    }
    let _ = was_active;
    if let Ok(mut st) = shared().lock() {
        let events: Vec<PttEvent> = st.events.drain(..).collect();
        PttPollResult {
            active: st.active,
            tap_mode: current_tap_mode_label(),
            events,
        }
    } else {
        PttPollResult {
            active: false,
            tap_mode: None,
            events: Vec::new(),
        }
    }
}

#[cfg(target_os = "macos")]
fn create_best_event_tap(mask: cg::CGEventMask) -> (cg::CFMachPortRef, u8) {
    let attempts = [
        (cg::K_CG_HID_EVENT_TAP, cg::K_CG_EVENT_TAP_OPTION_DEFAULT, 1u8),
        (cg::K_CG_SESSION_EVENT_TAP, cg::K_CG_EVENT_TAP_OPTION_DEFAULT, 2u8),
        (cg::K_CG_SESSION_EVENT_TAP, cg::K_CG_EVENT_TAP_OPTION_LISTEN_ONLY, 3u8),
    ];
    for (tap_loc, option, level) in attempts {
        let tap = unsafe {
            cg::CGEventTapCreate(
                tap_loc,
                cg::K_CG_HEAD_INSERT_EVENT_TAP,
                option,
                mask,
                event_tap_callback,
                ptr::null_mut(),
            )
        };
        if !tap.is_null() {
            return (tap, level);
        }
    }
    (ptr::null_mut(), 0)
}

