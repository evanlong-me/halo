//! 100% pure-Rust in-process global Push-to-Talk & custom hotkey monitor.
//!
//! Runs a listen-only macOS CoreGraphics `CGEventTap` directly on a dedicated background
//! `CFRunLoop` thread inside Halo — zero helper subprocess, zero disk extraction, zero JSON pipe.
//! Supports single modifiers (default: Right Option keyCode 61), modifier combos (Ctrl+Option),
//! regular key + modifiers (Ctrl+Option+Space, F5, etc.), and live interactive hotkey capture.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};

#[cfg(target_os = "macos")]
use std::ffi::c_void;
#[cfg(target_os = "macos")]
use std::ptr;
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicBool, AtomicPtr, Ordering};
#[cfg(target_os = "macos")]
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PttHotkeyConfig {
    /// "single_modifier" | "modifier_combo" | "key_combo"
    pub mode: String,
    pub key_code: i32,
    pub modifiers: u64,
    pub label: String,
}

impl Default for PttHotkeyConfig {
    fn default() -> Self {
        Self {
            mode: "single_modifier".to_string(),
            key_code: 61, // Right Option
            modifiers: 0,
            label: "右侧 Option".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PttEvent {
    pub event: String, // "pressed" | "released" | "captured" | "capture_cancelled" | "ready"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spec: Option<PttHotkeyConfig>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PttPollResult {
    pub active: bool,
    pub events: Vec<PttEvent>,
}

struct PttShared {
    active: bool,
    events: VecDeque<PttEvent>,
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy, PartialEq, Eq)]
enum TapMode {
    SingleModifier,
    ModifierCombo,
    KeyCombo,
}

#[cfg(target_os = "macos")]
struct TapState {
    mode: TapMode,
    key_code: i32,
    modifiers: u64,
    is_pressed: bool,
    pressed_at_ms: i64,
    capturing: bool,
    cap_last_mod_key_code: i32,
    cap_peak_group_mods: u64,
    cap_peak_mod_count: i32,
}

#[cfg(target_os = "macos")]
impl Default for TapState {
    fn default() -> Self {
        Self {
            mode: TapMode::SingleModifier,
            key_code: 61,
            modifiers: 0,
            is_pressed: false,
            pressed_at_ms: 0,
            capturing: false,
            cap_last_mod_key_code: -1,
            cap_peak_group_mods: 0,
            cap_peak_mod_count: 0,
        }
    }
}

static SHARED: OnceLock<Arc<Mutex<PttShared>>> = OnceLock::new();
static CURRENT_CONFIG: OnceLock<Mutex<PttHotkeyConfig>> = OnceLock::new();

#[cfg(target_os = "macos")]
static TAP_STATE: OnceLock<Mutex<TapState>> = OnceLock::new();
#[cfg(target_os = "macos")]
static TAP_THREAD_RUNNING: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
static TAP_PORT: AtomicPtr<c_void> = AtomicPtr::new(ptr::null_mut());

fn shared() -> &'static Arc<Mutex<PttShared>> {
    SHARED.get_or_init(|| {
        Arc::new(Mutex::new(PttShared {
            active: false,
            events: VecDeque::new(),
        }))
    })
}

fn current_config() -> &'static Mutex<PttHotkeyConfig> {
    CURRENT_CONFIG.get_or_init(|| Mutex::new(PttHotkeyConfig::default()))
}

#[cfg(target_os = "macos")]
fn tap_state() -> &'static Mutex<TapState> {
    TAP_STATE.get_or_init(|| Mutex::new(TapState::default()))
}

// ============================================================================
// macOS CoreGraphics + CoreFoundation pure C FFI
// ============================================================================

#[cfg(target_os = "macos")]
mod cg {
    use std::ffi::c_void;

    pub type CFMachPortRef = *mut c_void;
    pub type CFRunLoopRef = *mut c_void;
    pub type CFRunLoopSourceRef = *mut c_void;
    pub type CFStringRef = *const c_void;
    pub type CGEventTapProxy = *mut c_void;
    pub type CGEventRef = *mut c_void;
    pub type CGEventType = u32;
    pub type CGEventMask = u64;

    pub const K_CG_SESSION_EVENT_TAP: u32 = 1;
    pub const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
    pub const K_CG_EVENT_TAP_OPTION_LISTEN_ONLY: u32 = 1;

    pub const K_CG_EVENT_KEY_DOWN: u32 = 10;
    pub const K_CG_EVENT_KEY_UP: u32 = 11;
    pub const K_CG_EVENT_FLAGS_CHANGED: u32 = 12;
    pub const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
    pub const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;

    pub const K_CG_KEYBOARD_EVENT_AUTOREPEAT: u32 = 8;
    pub const K_CG_KEYBOARD_EVENT_KEYCODE: u32 = 9;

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
        pub fn CFRelease(cf: *const c_void);
    }
}

#[cfg(target_os = "macos")]
fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[cfg(target_os = "macos")]
fn push_event(ev: PttEvent) {
    if let Ok(mut st) = shared().lock() {
        if st.events.len() > 64 {
            st.events.pop_front();
        }
        st.events.push_back(ev);
    }
}

#[cfg(target_os = "macos")]
fn is_modifier_key_code(kc: i32) -> bool {
    matches!(kc, 54 | 55 | 56 | 58 | 59 | 60 | 61 | 62 | 63)
}

#[cfg(target_os = "macos")]
fn group_flag_for_single_modifier(kc: i32) -> u64 {
    match kc {
        54 | 55 => cg::K_CG_EVENT_FLAG_MASK_COMMAND,
        56 | 60 => cg::K_CG_EVENT_FLAG_MASK_SHIFT,
        58 | 61 => cg::K_CG_EVENT_FLAG_MASK_ALTERNATE,
        59 | 62 => cg::K_CG_EVENT_FLAG_MASK_CONTROL,
        63 => cg::K_CG_EVENT_FLAG_MASK_SECONDARY_FN,
        _ => 0,
    }
}

#[cfg(target_os = "macos")]
fn device_flag_for_single_modifier(kc: i32) -> u64 {
    match kc {
        54 => cg::K_DEV_MASK_R_COMMAND,
        55 => cg::K_DEV_MASK_L_COMMAND,
        56 => cg::K_DEV_MASK_L_SHIFT,
        58 => cg::K_DEV_MASK_L_OPTION,
        59 => cg::K_DEV_MASK_L_CONTROL,
        60 => cg::K_DEV_MASK_R_SHIFT,
        61 => cg::K_DEV_MASK_R_OPTION,
        62 => cg::K_DEV_MASK_R_CONTROL,
        _ => 0,
    }
}

#[cfg(target_os = "macos")]
fn label_for_key_code(kc: i32) -> String {
    match kc {
        54 => "右侧 Command".into(),
        55 => "左侧 Command".into(),
        56 => "左侧 Shift".into(),
        58 => "左侧 Option".into(),
        59 => "左侧 Control".into(),
        60 => "右侧 Shift".into(),
        61 => "右侧 Option".into(),
        62 => "右侧 Control".into(),
        63 => "Fn".into(),
        49 => "Space".into(),
        36 => "Return".into(),
        48 => "Tab".into(),
        51 => "Delete".into(),
        53 => "Esc".into(),
        122 => "F1".into(),
        120 => "F2".into(),
        99 => "F3".into(),
        118 => "F4".into(),
        96 => "F5".into(),
        97 => "F6".into(),
        98 => "F7".into(),
        100 => "F8".into(),
        101 => "F9".into(),
        109 => "F10".into(),
        103 => "F11".into(),
        111 => "F12".into(),
        0 => "A".into(),
        1 => "S".into(),
        2 => "D".into(),
        3 => "F".into(),
        4 => "H".into(),
        5 => "G".into(),
        6 => "Z".into(),
        7 => "X".into(),
        8 => "C".into(),
        9 => "V".into(),
        11 => "B".into(),
        12 => "Q".into(),
        13 => "W".into(),
        14 => "E".into(),
        15 => "R".into(),
        16 => "Y".into(),
        17 => "T".into(),
        18 => "1".into(),
        19 => "2".into(),
        20 => "3".into(),
        21 => "4".into(),
        22 => "6".into(),
        23 => "5".into(),
        24 => "=".into(),
        25 => "9".into(),
        26 => "7".into(),
        27 => "-".into(),
        28 => "8".into(),
        29 => "0".into(),
        30 => "]".into(),
        31 => "O".into(),
        32 => "U".into(),
        33 => "[".into(),
        34 => "I".into(),
        35 => "P".into(),
        37 => "L".into(),
        38 => "J".into(),
        39 => "'".into(),
        40 => "K".into(),
        41 => ";".into(),
        42 => "\\".into(),
        43 => ",".into(),
        44 => "/".into(),
        45 => "N".into(),
        46 => "M".into(),
        47 => ".".into(),
        50 => "`".into(),
        _ => format!("Key#{kc}"),
    }
}

#[cfg(target_os = "macos")]
fn label_for_modifier_mask(mods: u64) -> String {
    let mut parts = Vec::new();
    if mods & cg::K_CG_EVENT_FLAG_MASK_SECONDARY_FN != 0 {
        parts.push("Fn");
    }
    if mods & cg::K_CG_EVENT_FLAG_MASK_CONTROL != 0 {
        parts.push("Ctrl");
    }
    if mods & cg::K_CG_EVENT_FLAG_MASK_ALTERNATE != 0 {
        parts.push("Option");
    }
    if mods & cg::K_CG_EVENT_FLAG_MASK_SHIFT != 0 {
        parts.push("Shift");
    }
    if mods & cg::K_CG_EVENT_FLAG_MASK_COMMAND != 0 {
        parts.push("Cmd");
    }
    parts.join(" + ")
}

#[cfg(target_os = "macos")]
fn count_modifier_bits(mods: u64) -> i32 {
    let mut c = 0;
    if mods & cg::K_CG_EVENT_FLAG_MASK_CONTROL != 0 {
        c += 1;
    }
    if mods & cg::K_CG_EVENT_FLAG_MASK_ALTERNATE != 0 {
        c += 1;
    }
    if mods & cg::K_CG_EVENT_FLAG_MASK_SHIFT != 0 {
        c += 1;
    }
    if mods & cg::K_CG_EVENT_FLAG_MASK_COMMAND != 0 {
        c += 1;
    }
    if mods & cg::K_CG_EVENT_FLAG_MASK_SECONDARY_FN != 0 {
        c += 1;
    }
    c
}

#[cfg(target_os = "macos")]
fn is_single_modifier_active(target_kc: i32, raw_flags: u64) -> bool {
    let group_flag = group_flag_for_single_modifier(target_kc);
    if group_flag == 0 || (raw_flags & group_flag) == 0 {
        return false;
    }
    if target_kc == 63 {
        return true; // Fn has no separate L/R device mask
    }
    let dev_flag = device_flag_for_single_modifier(target_kc);
    let low_bits = raw_flags & 0xFFFF;
    if low_bits != 0 && dev_flag != 0 {
        return (raw_flags & dev_flag) != 0;
    }
    true
}

#[cfg(target_os = "macos")]
fn handle_capture_event(st: &mut TapState, event_type: u32, key_code: i32, raw_flags: u64) {
    let group_mods = raw_flags & cg::K_GROUP_MOD_MASK;

    if event_type == cg::K_CG_EVENT_KEY_DOWN {
        if key_code == 53 && group_mods == 0 {
            st.capturing = false;
            st.cap_last_mod_key_code = -1;
            st.cap_peak_group_mods = 0;
            st.cap_peak_mod_count = 0;
            push_event(PttEvent {
                event: "capture_cancelled".into(),
                timestamp_ms: None,
                duration_ms: None,
                active: None,
                spec: None,
            });
            return;
        }
        if is_modifier_key_code(key_code) {
            return;
        }

        let key_label = label_for_key_code(key_code);
        let mod_label = label_for_modifier_mask(group_mods);
        let full_label = if !mod_label.is_empty() {
            format!("{mod_label} + {key_label}")
        } else {
            key_label
        };

        st.mode = TapMode::KeyCombo;
        st.key_code = key_code;
        st.modifiers = group_mods;
        st.capturing = false;
        st.cap_last_mod_key_code = -1;
        st.cap_peak_group_mods = 0;
        st.cap_peak_mod_count = 0;

        let spec = PttHotkeyConfig {
            mode: "key_combo".into(),
            key_code,
            modifiers: group_mods,
            label: full_label,
        };
        if let Ok(mut cfg) = current_config().lock() {
            *cfg = spec.clone();
        }
        push_event(PttEvent {
            event: "captured".into(),
            timestamp_ms: None,
            duration_ms: None,
            active: None,
            spec: Some(spec),
        });
        return;
    }

    if event_type == cg::K_CG_EVENT_FLAGS_CHANGED {
        let cur_count = count_modifier_bits(group_mods);
        if cur_count > 0 {
            if cur_count >= st.cap_peak_mod_count {
                st.cap_peak_mod_count = cur_count;
                st.cap_peak_group_mods = group_mods;
            }
            if is_modifier_key_code(key_code) {
                st.cap_last_mod_key_code = key_code;
            }
        } else if st.cap_peak_mod_count > 0 {
            let spec = if st.cap_peak_mod_count == 1 && st.cap_last_mod_key_code >= 0 {
                let lbl = label_for_key_code(st.cap_last_mod_key_code);
                st.mode = TapMode::SingleModifier;
                st.key_code = st.cap_last_mod_key_code;
                st.modifiers = 0;
                PttHotkeyConfig {
                    mode: "single_modifier".into(),
                    key_code: st.cap_last_mod_key_code,
                    modifiers: 0,
                    label: lbl,
                }
            } else {
                let lbl = label_for_modifier_mask(st.cap_peak_group_mods);
                st.mode = TapMode::ModifierCombo;
                st.key_code = -1;
                st.modifiers = st.cap_peak_group_mods;
                PttHotkeyConfig {
                    mode: "modifier_combo".into(),
                    key_code: -1,
                    modifiers: st.cap_peak_group_mods,
                    label: lbl,
                }
            };
            st.capturing = false;
            st.cap_last_mod_key_code = -1;
            st.cap_peak_group_mods = 0;
            st.cap_peak_mod_count = 0;
            if let Ok(mut cfg) = current_config().lock() {
                *cfg = spec.clone();
            }
            push_event(PttEvent {
                event: "captured".into(),
                timestamp_ms: None,
                duration_ms: None,
                active: None,
                spec: Some(spec),
            });
        }
    }
}

#[cfg(target_os = "macos")]
extern "C" fn event_tap_callback(
    _proxy: cg::CGEventTapProxy,
    event_type: cg::CGEventType,
    event: cg::CGEventRef,
    _user_info: *mut c_void,
) -> cg::CGEventRef {
    if event_type == cg::K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT
        || event_type == cg::K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT
    {
        let tap = TAP_PORT.load(Ordering::Acquire);
        if !tap.is_null() {
            unsafe {
                cg::CGEventTapEnable(tap, true);
            }
        }
        return event;
    }

    let key_code =
        unsafe { cg::CGEventGetIntegerValueField(event, cg::K_CG_KEYBOARD_EVENT_KEYCODE) } as i32;
    let raw_flags = unsafe { cg::CGEventGetFlags(event) };

    let Ok(mut st) = tap_state().lock() else {
        return event;
    };

    if st.capturing {
        handle_capture_event(&mut st, event_type, key_code, raw_flags);
        return event;
    }

    let mut next_pressed = st.is_pressed;
    match st.mode {
        TapMode::SingleModifier => {
            if event_type == cg::K_CG_EVENT_FLAGS_CHANGED {
                let target_down = is_single_modifier_active(st.key_code, raw_flags);
                if !st.is_pressed && target_down && key_code == st.key_code {
                    next_pressed = true;
                } else if st.is_pressed && !target_down {
                    next_pressed = false;
                }
            }
        }
        TapMode::ModifierCombo => {
            if event_type == cg::K_CG_EVENT_FLAGS_CHANGED {
                let group_mods = raw_flags & cg::K_GROUP_MOD_MASK;
                let matched = st.modifiers != 0 && (group_mods & st.modifiers) == st.modifiers;
                if !st.is_pressed && matched {
                    next_pressed = true;
                } else if st.is_pressed && !matched {
                    next_pressed = false;
                }
            }
        }
        TapMode::KeyCombo => {
            if event_type == cg::K_CG_EVENT_KEY_DOWN && key_code == st.key_code {
                let is_repeat = unsafe {
                    cg::CGEventGetIntegerValueField(event, cg::K_CG_KEYBOARD_EVENT_AUTOREPEAT)
                };
                let group_mods = raw_flags & cg::K_GROUP_MOD_MASK;
                let mods_match = (group_mods & st.modifiers) == st.modifiers;
                if !st.is_pressed && is_repeat == 0 && mods_match {
                    next_pressed = true;
                }
            } else if event_type == cg::K_CG_EVENT_KEY_UP
                && key_code == st.key_code
                && st.is_pressed
            {
                next_pressed = false;
            }
        }
    }

    let ts = now_ms();
    if next_pressed && !st.is_pressed {
        st.is_pressed = true;
        st.pressed_at_ms = ts;
        push_event(PttEvent {
            event: "pressed".into(),
            timestamp_ms: Some(ts),
            duration_ms: None,
            active: None,
            spec: None,
        });
    } else if !next_pressed && st.is_pressed {
        st.is_pressed = false;
        let dur_ms = (ts - st.pressed_at_ms).max(0);
        push_event(PttEvent {
            event: "released".into(),
            timestamp_ms: Some(ts),
            duration_ms: Some(dur_ms),
            active: None,
            spec: None,
        });
    }

    event
}

#[cfg(target_os = "macos")]
fn apply_config_to_tap_state(cfg: &PttHotkeyConfig) {
    if let Ok(mut st) = tap_state().lock() {
        match cfg.mode.as_str() {
            "modifier_combo" => {
                st.mode = TapMode::ModifierCombo;
                st.key_code = -1;
                st.modifiers = cfg.modifiers;
            }
            "key_combo" => {
                st.mode = TapMode::KeyCombo;
                st.key_code = cfg.key_code;
                st.modifiers = cfg.modifiers;
            }
            _ => {
                st.mode = TapMode::SingleModifier;
                st.key_code = cfg.key_code;
                st.modifiers = 0;
            }
        }
        st.is_pressed = false;
    }
}

pub fn start(cfg: Option<PttHotkeyConfig>) -> Result<PttPollResult, String> {
    if let Some(c) = cfg
        && let Ok(mut guard) = current_config().lock()
    {
        *guard = c;
    }

    if cfg!(test) {
        return Ok(PttPollResult {
            active: false,
            events: Vec::new(),
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok(PttPollResult {
            active: false,
            events: Vec::new(),
        })
    }

    #[cfg(target_os = "macos")]
    {
        let config_now = current_config()
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        apply_config_to_tap_state(&config_now);

        if !TAP_THREAD_RUNNING.swap(true, Ordering::SeqCst) {
            let (tx, rx) = std::sync::mpsc::channel::<bool>();
            std::thread::spawn(move || {
                let mask: cg::CGEventMask = (1u64 << cg::K_CG_EVENT_FLAGS_CHANGED)
                    | (1u64 << cg::K_CG_EVENT_KEY_DOWN)
                    | (1u64 << cg::K_CG_EVENT_KEY_UP);

                let tap = unsafe {
                    cg::CGEventTapCreate(
                        cg::K_CG_SESSION_EVENT_TAP,
                        cg::K_CG_HEAD_INSERT_EVENT_TAP,
                        cg::K_CG_EVENT_TAP_OPTION_LISTEN_ONLY,
                        mask,
                        event_tap_callback,
                        ptr::null_mut(),
                    )
                };

                if tap.is_null() {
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
                    if let Ok(mut st) = shared().lock() {
                        st.active = false;
                    }
                    TAP_THREAD_RUNNING.store(false, Ordering::SeqCst);
                    let _ = tx.send(false);
                    return;
                }

                TAP_PORT.store(tap, Ordering::Release);
                unsafe {
                    let rl = cg::CFRunLoopGetCurrent();
                    cg::CFRunLoopAddSource(rl, source, cg::kCFRunLoopCommonModes);
                    cg::CGEventTapEnable(tap, true);
                }

                if let Ok(mut st) = shared().lock() {
                    st.active = true;
                }
                let _ = tx.send(true);

                unsafe {
                    cg::CFRunLoopRun();
                    let rl = cg::CFRunLoopGetCurrent();
                    cg::CFRunLoopRemoveSource(rl, source, cg::kCFRunLoopCommonModes);
                    cg::CFRelease(source);
                    cg::CFMachPortInvalidate(tap);
                    cg::CFRelease(tap);
                }
                TAP_PORT.store(ptr::null_mut(), Ordering::Release);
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

pub fn begin_capture() -> Result<bool, String> {
    if cfg!(test) {
        return Ok(false);
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(false)
    }
    #[cfg(target_os = "macos")]
    {
        let res = start(None)?;
        if !res.active {
            return Ok(false);
        }
        if let Ok(mut st) = tap_state().lock() {
            st.capturing = true;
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
    if let Ok(mut st) = shared().lock() {
        let events: Vec<PttEvent> = st.events.drain(..).collect();
        PttPollResult {
            active: st.active,
            events,
        }
    } else {
        PttPollResult {
            active: false,
            events: Vec::new(),
        }
    }
}
