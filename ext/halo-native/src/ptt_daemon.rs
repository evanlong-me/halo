//! 100% pure-Rust in-process global Voice Hotkey monitor (Push-to-Talk + Live Call Toggle).
//!
//! Runs a single listen-only macOS CoreGraphics `CGEventTap` directly on a dedicated background
//! `CFRunLoop` thread inside Halo — zero helper subprocess, zero disk extraction, zero JSON pipe.
//! Supports two unified voice trigger slots on the same tap:
//! - `ptt` (Hold-to-Talk): default Right Option (keyCode 61) — hold to speak, release to run.
//! - `live_toggle` (Live Call Toggle): default Option + Space (keyCode 49, Alt) — tap once on, tap again off.
//! Both slots support single modifiers, modifier combos, key combos, enable switches, and live key capture.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

#[cfg(target_os = "macos")]
use std::ffi::c_void;
#[cfg(target_os = "macos")]
use std::ptr;
#[cfg(target_os = "macos")]
use std::sync::atomic::AtomicPtr;
#[cfg(target_os = "macos")]
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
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

pub fn default_live_toggle_config() -> PttHotkeyConfig {
    PttHotkeyConfig {
        mode: "key_combo".to_string(),
        key_code: 49,           // Space
        modifiers: 0x0008_0000, // Option / Alternate
        label: "Option + Space".to_string(),
    }
}

pub fn default_window_toggle_config() -> PttHotkeyConfig {
    PttHotkeyConfig {
        mode: "key_combo".to_string(),
        key_code: 49,           // Space
        modifiers: 0x0004_0000, // Control
        label: "Ctrl + Space".to_string(),
    }
}

pub fn default_stop_back_config() -> PttHotkeyConfig {
    PttHotkeyConfig {
        mode: "key_combo".to_string(),
        key_code: 53, // Esc
        modifiers: 0,
        label: "Esc".to_string(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PttEvent {
    /// "pressed" | "released" | "live_toggle" | "window_toggle" | "stop_back" | "captured" | "capture_cancelled" | "ready"
    pub event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>, // "ptt" | "live_toggle" | "window_toggle" | "stop_back"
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

struct DualConfig {
    ptt_enabled: bool,
    ptt: PttHotkeyConfig,
    live_toggle_enabled: bool,
    live_toggle: PttHotkeyConfig,
    window_toggle_enabled: bool,
    window_toggle: PttHotkeyConfig,
    stop_back_enabled: bool,
    stop_back: PttHotkeyConfig,
}

impl Default for DualConfig {
    fn default() -> Self {
        Self {
            ptt_enabled: true,
            ptt: PttHotkeyConfig::default(),
            live_toggle_enabled: true,
            live_toggle: default_live_toggle_config(),
            window_toggle_enabled: false,
            window_toggle: default_window_toggle_config(),
            stop_back_enabled: false,
            stop_back: default_stop_back_config(),
        }
    }
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy, PartialEq, Eq)]
enum TapMode {
    SingleModifier,
    ModifierCombo,
    KeyCombo,
}

#[cfg(target_os = "macos")]
#[derive(Clone)]
struct SlotState {
    enabled: bool,
    mode: TapMode,
    key_code: i32,
    modifiers: u64,
    is_pressed: bool,
    pressed_at_ms: i64,
    had_other_key: bool,
}

#[cfg(target_os = "macos")]
impl SlotState {
    fn from_config(cfg: &PttHotkeyConfig, enabled: bool) -> Self {
        let (mode, key_code, modifiers) = match cfg.mode.as_str() {
            "modifier_combo" => (TapMode::ModifierCombo, -1, cfg.modifiers),
            "key_combo" => (TapMode::KeyCombo, cfg.key_code, cfg.modifiers),
            _ => (TapMode::SingleModifier, cfg.key_code, 0),
        };
        Self {
            enabled,
            mode,
            key_code,
            modifiers,
            is_pressed: false,
            pressed_at_ms: 0,
            had_other_key: false,
        }
    }
}

#[cfg(target_os = "macos")]
struct TapState {
    ptt: SlotState,
    live_toggle: SlotState,
    live_last_fired_ms: i64,
    window_toggle: SlotState,
    window_last_fired_ms: i64,
    stop_back: SlotState,
    stop_last_fired_ms: i64,
    capturing: bool,
    capture_target: String,
    cap_last_mod_key_code: i32,
    cap_peak_group_mods: u64,
    cap_peak_mod_count: i32,
}

#[cfg(target_os = "macos")]
impl Default for TapState {
    fn default() -> Self {
        let def = DualConfig::default();
        Self {
            ptt: SlotState::from_config(&def.ptt, def.ptt_enabled),
            live_toggle: SlotState::from_config(&def.live_toggle, def.live_toggle_enabled),
            live_last_fired_ms: 0,
            window_toggle: SlotState::from_config(&def.window_toggle, def.window_toggle_enabled),
            window_last_fired_ms: 0,
            stop_back: SlotState::from_config(&def.stop_back, def.stop_back_enabled),
            stop_last_fired_ms: 0,
            capturing: false,
            capture_target: "ptt".to_string(),
            cap_last_mod_key_code: -1,
            cap_peak_group_mods: 0,
            cap_peak_mod_count: 0,
        }
    }
}

static SHARED: OnceLock<Arc<Mutex<PttShared>>> = OnceLock::new();
static CURRENT_CONFIG: OnceLock<Mutex<DualConfig>> = OnceLock::new();

#[cfg(target_os = "macos")]
static TAP_STATE: OnceLock<Mutex<TapState>> = OnceLock::new();
#[cfg(target_os = "macos")]
static TAP_THREAD_RUNNING: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
static TAP_PORT: AtomicPtr<c_void> = AtomicPtr::new(ptr::null_mut());

/// Lock-free physical mouse activity counters fed by the listen-only HID `CGEventTap`
/// (excluding Halo's own `HALO_EVENT_TAG` synthetic events and active agent mouse ops).
static PHYSICAL_MOUSE_TAP_ACTIVE: AtomicBool = AtomicBool::new(false);
static PHYSICAL_MOUSE_MOVE_SEQ: AtomicU64 = AtomicU64::new(0);
static PHYSICAL_MOUSE_INTENT_SEQ: AtomicU64 = AtomicU64::new(0);
static LAST_PHYSICAL_MOUSE_EVENT_MS: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy)]
pub(crate) struct PhysicalMouseSnapshot {
    pub tap_active: bool,
    pub move_seq: u64,
    pub intent_seq: u64,
    #[allow(dead_code)]
    pub last_event_ms: u64,
}

pub(crate) fn physical_mouse_snapshot() -> PhysicalMouseSnapshot {
    PhysicalMouseSnapshot {
        tap_active: PHYSICAL_MOUSE_TAP_ACTIVE.load(Ordering::Acquire),
        move_seq: PHYSICAL_MOUSE_MOVE_SEQ.load(Ordering::Acquire),
        intent_seq: PHYSICAL_MOUSE_INTENT_SEQ.load(Ordering::Acquire),
        last_event_ms: LAST_PHYSICAL_MOUSE_EVENT_MS.load(Ordering::Acquire),
    }
}

fn shared() -> &'static Arc<Mutex<PttShared>> {
    SHARED.get_or_init(|| {
        Arc::new(Mutex::new(PttShared {
            active: false,
            events: VecDeque::new(),
        }))
    })
}

fn current_config() -> &'static Mutex<DualConfig> {
    CURRENT_CONFIG.get_or_init(|| Mutex::new(DualConfig::default()))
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
fn is_function_key_code(kc: i32) -> bool {
    matches!(kc, 122 | 120 | 99 | 118 | 96 | 97 | 98 | 100 | 101 | 109 | 103 | 111)
}

#[cfg(target_os = "macos")]
fn normalize_key_mods(raw_flags: u64, target_mods: u64) -> u64 {
    let mut m = raw_flags & cg::K_GROUP_MOD_MASK;
    // macOS implicitly sets SECONDARY_FN on F1-F12 / nav keys; ignore it unless explicitly required
    if target_mods & cg::K_CG_EVENT_FLAG_MASK_SECONDARY_FN == 0 {
        m &= !cg::K_CG_EVENT_FLAG_MASK_SECONDARY_FN;
    }
    m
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
fn commit_captured_spec(st: &mut TapState, spec: PttHotkeyConfig) {
    let target = st.capture_target.clone();
    match target.as_str() {
        "live_toggle" => {
            let enabled = st.live_toggle.enabled;
            st.live_toggle = SlotState::from_config(&spec, enabled);
            if let Ok(mut cfg) = current_config().lock() {
                cfg.live_toggle = spec.clone();
            }
        }
        "window_toggle" => {
            let enabled = st.window_toggle.enabled;
            st.window_toggle = SlotState::from_config(&spec, enabled);
            if let Ok(mut cfg) = current_config().lock() {
                cfg.window_toggle = spec.clone();
            }
        }
        "stop_back" => {
            let enabled = st.stop_back.enabled;
            st.stop_back = SlotState::from_config(&spec, enabled);
            if let Ok(mut cfg) = current_config().lock() {
                cfg.stop_back = spec.clone();
            }
        }
        _ => {
            let enabled = st.ptt.enabled;
            st.ptt = SlotState::from_config(&spec, enabled);
            if let Ok(mut cfg) = current_config().lock() {
                cfg.ptt = spec.clone();
            }
        }
    }
    st.capturing = false;
    st.cap_last_mod_key_code = -1;
    st.cap_peak_group_mods = 0;
    st.cap_peak_mod_count = 0;

    push_event(PttEvent {
        event: "captured".into(),
        target: Some(target),
        timestamp_ms: None,
        duration_ms: None,
        active: None,
        spec: Some(spec),
    });
}

#[cfg(target_os = "macos")]
fn handle_capture_event(st: &mut TapState, event_type: u32, key_code: i32, raw_flags: u64) {
    let mut group_mods = raw_flags & cg::K_GROUP_MOD_MASK;

    if event_type == cg::K_CG_EVENT_KEY_DOWN {
        if key_code == 53 && (group_mods & !cg::K_CG_EVENT_FLAG_MASK_SECONDARY_FN) == 0 {
            let target = st.capture_target.clone();
            st.capturing = false;
            st.cap_last_mod_key_code = -1;
            st.cap_peak_group_mods = 0;
            st.cap_peak_mod_count = 0;
            push_event(PttEvent {
                event: "capture_cancelled".into(),
                target: Some(target),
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
        if is_function_key_code(key_code) {
            // Strip implicit macOS Fn flag on F1-F12 keys so F6 captures as "F6", not "Fn + F6"
            group_mods &= !cg::K_CG_EVENT_FLAG_MASK_SECONDARY_FN;
        }

        let key_label = label_for_key_code(key_code);
        let mod_label = label_for_modifier_mask(group_mods);
        let full_label = if !mod_label.is_empty() {
            format!("{mod_label} + {key_label}")
        } else {
            key_label
        };

        let spec = PttHotkeyConfig {
            mode: "key_combo".into(),
            key_code,
            modifiers: group_mods,
            label: full_label,
        };
        commit_captured_spec(st, spec);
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
                PttHotkeyConfig {
                    mode: "single_modifier".into(),
                    key_code: st.cap_last_mod_key_code,
                    modifiers: 0,
                    label: lbl,
                }
            } else {
                let lbl = label_for_modifier_mask(st.cap_peak_group_mods);
                PttHotkeyConfig {
                    mode: "modifier_combo".into(),
                    key_code: -1,
                    modifiers: st.cap_peak_group_mods,
                    label: lbl,
                }
            };
            commit_captured_spec(st, spec);
        }
    }
}

#[cfg(target_os = "macos")]
fn process_tap_slot(
    slot: &mut SlotState,
    last_fired_ms: &mut i64,
    ptt_slot: &mut SlotState,
    event_name: &str,
    event_type: u32,
    key_code: i32,
    raw_flags: u64,
    is_repeat: i64,
    ts: i64,
) -> bool {
    if !slot.enabled {
        slot.is_pressed = false;
        slot.had_other_key = false;
        return false;
    }

    const DEBOUNCE_MS: i64 = 320;
    const MAX_MOD_TAP_MS: i64 = 650;

    let mut fired = false;
    match slot.mode {
        TapMode::KeyCombo => {
            if event_type == cg::K_CG_EVENT_KEY_DOWN && key_code == slot.key_code && is_repeat == 0
            {
                let norm_mods = normalize_key_mods(raw_flags, slot.modifiers);
                if norm_mods == slot.modifiers && ts - *last_fired_ms >= DEBOUNCE_MS {
                    *last_fired_ms = ts;
                    fired = true;
                }
            }
        }
        TapMode::SingleModifier => {
            if event_type == cg::K_CG_EVENT_KEY_DOWN {
                if slot.is_pressed {
                    slot.had_other_key = true;
                }
            } else if event_type == cg::K_CG_EVENT_FLAGS_CHANGED {
                let target_down = is_single_modifier_active(slot.key_code, raw_flags);
                let group_mods = raw_flags & cg::K_GROUP_MOD_MASK;
                if !slot.is_pressed && target_down && key_code == slot.key_code {
                    slot.is_pressed = true;
                    slot.pressed_at_ms = ts;
                    slot.had_other_key = count_modifier_bits(group_mods) > 1;
                } else if slot.is_pressed {
                    if target_down {
                        if count_modifier_bits(group_mods) > 1 {
                            slot.had_other_key = true;
                        }
                    } else {
                        let dur_ms = (ts - slot.pressed_at_ms).max(0);
                        let clean_tap = !slot.had_other_key && dur_ms <= MAX_MOD_TAP_MS;
                        slot.is_pressed = false;
                        slot.had_other_key = false;
                        if clean_tap && ts - *last_fired_ms >= DEBOUNCE_MS {
                            *last_fired_ms = ts;
                            fired = true;
                        }
                    }
                }
            }
        }
        TapMode::ModifierCombo => {
            if event_type == cg::K_CG_EVENT_KEY_DOWN {
                if slot.is_pressed {
                    slot.had_other_key = true;
                }
            } else if event_type == cg::K_CG_EVENT_FLAGS_CHANGED {
                let group_mods = raw_flags & cg::K_GROUP_MOD_MASK;
                let matched =
                    slot.modifiers != 0 && (group_mods & slot.modifiers) == slot.modifiers;
                if !slot.is_pressed && matched {
                    slot.is_pressed = true;
                    slot.pressed_at_ms = ts;
                    slot.had_other_key = false;
                } else if slot.is_pressed && !matched {
                    let dur_ms = (ts - slot.pressed_at_ms).max(0);
                    let clean_tap = !slot.had_other_key && dur_ms <= MAX_MOD_TAP_MS;
                    slot.is_pressed = false;
                    slot.had_other_key = false;
                    if clean_tap && ts - *last_fired_ms >= DEBOUNCE_MS {
                        *last_fired_ms = ts;
                        fired = true;
                    }
                }
            }
        }
    }

    if fired {
        // If user held a shared modifier (e.g. Right Option + Space), suppress stale PTT release
        ptt_slot.is_pressed = false;
        push_event(PttEvent {
            event: event_name.into(),
            target: Some(event_name.into()),
            timestamp_ms: Some(ts),
            duration_ms: None,
            active: None,
            spec: None,
        });
    }
    fired
}

#[cfg(target_os = "macos")]
fn process_live_toggle(
    st: &mut TapState,
    event_type: u32,
    key_code: i32,
    raw_flags: u64,
    is_repeat: i64,
    ts: i64,
) -> bool {
    process_tap_slot(
        &mut st.live_toggle,
        &mut st.live_last_fired_ms,
        &mut st.ptt,
        "live_toggle",
        event_type,
        key_code,
        raw_flags,
        is_repeat,
        ts,
    )
}

#[cfg(target_os = "macos")]
fn process_window_toggle(
    st: &mut TapState,
    event_type: u32,
    key_code: i32,
    raw_flags: u64,
    is_repeat: i64,
    ts: i64,
) -> bool {
    process_tap_slot(
        &mut st.window_toggle,
        &mut st.window_last_fired_ms,
        &mut st.ptt,
        "window_toggle",
        event_type,
        key_code,
        raw_flags,
        is_repeat,
        ts,
    )
}

#[cfg(target_os = "macos")]
fn process_stop_back(
    st: &mut TapState,
    event_type: u32,
    key_code: i32,
    raw_flags: u64,
    is_repeat: i64,
    ts: i64,
) -> bool {
    process_tap_slot(
        &mut st.stop_back,
        &mut st.stop_last_fired_ms,
        &mut st.ptt,
        "stop_back",
        event_type,
        key_code,
        raw_flags,
        is_repeat,
        ts,
    )
}

#[cfg(target_os = "macos")]
fn process_ptt_hold(
    st: &mut TapState,
    event_type: u32,
    key_code: i32,
    raw_flags: u64,
    is_repeat: i64,
    ts: i64,
) {
    if !st.ptt.enabled {
        if st.ptt.is_pressed {
            st.ptt.is_pressed = false;
            push_event(PttEvent {
                event: "released".into(),
                target: Some("ptt".into()),
                timestamp_ms: Some(ts),
                duration_ms: Some(0),
                active: None,
                spec: None,
            });
        }
        return;
    }

    let mut next_pressed = st.ptt.is_pressed;
    match st.ptt.mode {
        TapMode::SingleModifier => {
            if event_type == cg::K_CG_EVENT_FLAGS_CHANGED {
                let target_down = is_single_modifier_active(st.ptt.key_code, raw_flags);
                if !st.ptt.is_pressed && target_down && key_code == st.ptt.key_code {
                    next_pressed = true;
                } else if st.ptt.is_pressed && !target_down {
                    next_pressed = false;
                }
            }
        }
        TapMode::ModifierCombo => {
            if event_type == cg::K_CG_EVENT_FLAGS_CHANGED {
                let group_mods = raw_flags & cg::K_GROUP_MOD_MASK;
                let matched = st.ptt.modifiers != 0
                    && (group_mods & st.ptt.modifiers) == st.ptt.modifiers;
                if !st.ptt.is_pressed && matched {
                    next_pressed = true;
                } else if st.ptt.is_pressed && !matched {
                    next_pressed = false;
                }
            }
        }
        TapMode::KeyCombo => {
            if event_type == cg::K_CG_EVENT_KEY_DOWN && key_code == st.ptt.key_code {
                let norm_mods = normalize_key_mods(raw_flags, st.ptt.modifiers);
                if !st.ptt.is_pressed && is_repeat == 0 && norm_mods == st.ptt.modifiers {
                    next_pressed = true;
                }
            } else if event_type == cg::K_CG_EVENT_KEY_UP
                && key_code == st.ptt.key_code
                && st.ptt.is_pressed
            {
                next_pressed = false;
            }
        }
    }

    if next_pressed && !st.ptt.is_pressed {
        st.ptt.is_pressed = true;
        st.ptt.pressed_at_ms = ts;
        push_event(PttEvent {
            event: "pressed".into(),
            target: Some("ptt".into()),
            timestamp_ms: Some(ts),
            duration_ms: None,
            active: None,
            spec: None,
        });
    } else if !next_pressed && st.ptt.is_pressed {
        st.ptt.is_pressed = false;
        let dur_ms = (ts - st.ptt.pressed_at_ms).max(0);
        push_event(PttEvent {
            event: "released".into(),
            target: Some("ptt".into()),
            timestamp_ms: Some(ts),
            duration_ms: Some(dur_ms),
            active: None,
            spec: None,
        });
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

    // Ignore synthetic events injected by Halo itself so simulated typing/hotkeys/pointer glides
    // never self-trigger voice hotkeys or physical mouse takeover pauses.
    let user_data = unsafe { cg::CGEventGetIntegerValueField(event, cg::K_CG_EVENT_SOURCE_USER_DATA) };
    if user_data == crate::ffi::HALO_EVENT_TAG {
        return event;
    }

    match event_type {
        cg::K_CG_EVENT_MOUSE_MOVED => {
            if !crate::mac_tools::is_agent_mouse_op_or_grace_active() {
                PHYSICAL_MOUSE_MOVE_SEQ.fetch_add(1, Ordering::SeqCst);
                LAST_PHYSICAL_MOUSE_EVENT_MS
                    .store(crate::mac_tools::monotonic_now_ms(), Ordering::SeqCst);
            }
            return event;
        }
        cg::K_CG_EVENT_LEFT_MOUSE_DOWN
        | cg::K_CG_EVENT_RIGHT_MOUSE_DOWN
        | cg::K_CG_EVENT_LEFT_MOUSE_DRAGGED
        | cg::K_CG_EVENT_RIGHT_MOUSE_DRAGGED => {
            if !crate::mac_tools::is_agent_mouse_op_or_grace_active() {
                PHYSICAL_MOUSE_MOVE_SEQ.fetch_add(1, Ordering::SeqCst);
                PHYSICAL_MOUSE_INTENT_SEQ.fetch_add(1, Ordering::SeqCst);
                LAST_PHYSICAL_MOUSE_EVENT_MS
                    .store(crate::mac_tools::monotonic_now_ms(), Ordering::SeqCst);
            }
            return event;
        }
        _ => {}
    }

    let key_code =
        unsafe { cg::CGEventGetIntegerValueField(event, cg::K_CG_KEYBOARD_EVENT_KEYCODE) } as i32;
    let raw_flags = unsafe { cg::CGEventGetFlags(event) };
    let is_repeat = if event_type == cg::K_CG_EVENT_KEY_DOWN {
        unsafe { cg::CGEventGetIntegerValueField(event, cg::K_CG_KEYBOARD_EVENT_AUTOREPEAT) }
    } else {
        0
    };

    let Ok(mut st) = tap_state().lock() else {
        return event;
    };

    if st.capturing {
        handle_capture_event(&mut st, event_type, key_code, raw_flags);
        return event;
    }

    let ts = now_ms();
    if process_live_toggle(&mut st, event_type, key_code, raw_flags, is_repeat, ts) {
        return event;
    }
    if process_window_toggle(&mut st, event_type, key_code, raw_flags, is_repeat, ts) {
        return event;
    }
    if process_stop_back(&mut st, event_type, key_code, raw_flags, is_repeat, ts) {
        return event;
    }
    process_ptt_hold(&mut st, event_type, key_code, raw_flags, is_repeat, ts);

    event
}

#[cfg(target_os = "macos")]
fn apply_dual_config_to_tap_state(cfg: &DualConfig) {
    if let Ok(mut st) = tap_state().lock() {
        st.ptt = SlotState::from_config(&cfg.ptt, cfg.ptt_enabled);
        st.live_toggle = SlotState::from_config(&cfg.live_toggle, cfg.live_toggle_enabled);
        st.window_toggle = SlotState::from_config(&cfg.window_toggle, cfg.window_toggle_enabled);
        st.stop_back = SlotState::from_config(&cfg.stop_back, cfg.stop_back_enabled);
    }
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
        if let Ok(guard) = current_config().lock() {
            apply_dual_config_to_tap_state(&guard);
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
                PHYSICAL_MOUSE_TAP_ACTIVE.store(true, Ordering::SeqCst);
                let _ = tx.send(true);

                unsafe {
                    cg::CFRunLoopRun();
                    let rl = cg::CFRunLoopGetCurrent();
                    cg::CFRunLoopRemoveSource(rl, source, cg::kCFRunLoopCommonModes);
                    cg::CFRelease(source);
                    cg::CFMachPortInvalidate(tap);
                    cg::CFRelease(tap);
                }
                PHYSICAL_MOUSE_TAP_ACTIVE.store(false, Ordering::SeqCst);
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

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn live_toggle_and_ptt_hold_state_machines_coexist_cleanly() {
        // Clear any queued events
        let _ = poll();

        let mut st = TapState::default();
        // Default live_toggle = Option + Space (key_code 49, Alt 0x0008_0000)
        // Default ptt = Right Option (key_code 61)

        // 1. Holding Right Option presses PTT
        process_ptt_hold(
            &mut st,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            61,
            cg::K_CG_EVENT_FLAG_MASK_ALTERNATE | cg::K_DEV_MASK_R_OPTION,
            0,
            1000,
        );
        assert!(st.ptt.is_pressed);

        // 2. Pressing Space while holding Option fires live_toggle and cancels PTT cleanly
        let fired = process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_ALTERNATE | cg::K_DEV_MASK_R_OPTION,
            0,
            1100,
        );
        assert!(fired);
        assert!(!st.ptt.is_pressed);

        // 3. Debounce ignores rapid second tap within 320ms, allows tap after 320ms
        let debounced = process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_ALTERNATE,
            0,
            1250,
        );
        assert!(!debounced);
        let second_toggle = process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_ALTERNATE,
            0,
            1500,
        );
        assert!(second_toggle);

        // 4. Single-modifier live_toggle ignores shortcuts like Cmd+C (had_other_key)
        st.live_toggle = SlotState::from_config(
            &PttHotkeyConfig {
                mode: "single_modifier".into(),
                key_code: 54,
                modifiers: 0,
                label: "右侧 Command".into(),
            },
            true,
        );
        assert!(!process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            54,
            cg::K_CG_EVENT_FLAG_MASK_COMMAND | cg::K_DEV_MASK_R_COMMAND,
            0,
            2000,
        ));
        assert!(!process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            8, // 'C'
            cg::K_CG_EVENT_FLAG_MASK_COMMAND,
            0,
            2050,
        ));
        assert!(!process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            54,
            0,
            0,
            2120,
        ));

        // Clean solo tap of Right Command toggles live call
        assert!(!process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            54,
            cg::K_CG_EVENT_FLAG_MASK_COMMAND | cg::K_DEV_MASK_R_COMMAND,
            0,
            2600,
        ));
        assert!(process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            54,
            0,
            0,
            2720,
        ));

        // 5. Custom window_toggle and stop_back slots fire cleanly without interfering with PTT
        st.window_toggle = SlotState::from_config(
            &PttHotkeyConfig {
                mode: "key_combo".into(),
                key_code: 4, // 'H'
                modifiers: cg::K_CG_EVENT_FLAG_MASK_COMMAND | cg::K_CG_EVENT_FLAG_MASK_SHIFT,
                label: "Cmd + Shift + H".into(),
            },
            true,
        );
        st.stop_back = SlotState::from_config(
            &PttHotkeyConfig {
                mode: "key_combo".into(),
                key_code: 47, // '.'
                modifiers: cg::K_CG_EVENT_FLAG_MASK_COMMAND,
                label: "Cmd + .".into(),
            },
            true,
        );
        assert!(process_window_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            4,
            cg::K_CG_EVENT_FLAG_MASK_COMMAND | cg::K_CG_EVENT_FLAG_MASK_SHIFT,
            0,
            3200,
        ));
        assert!(process_stop_back(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            47,
            cg::K_CG_EVENT_FLAG_MASK_COMMAND,
            0,
            3700,
        ));
    }
}
