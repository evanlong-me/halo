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
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

#[cfg(target_os = "macos")]
use std::ffi::c_void;
#[cfg(target_os = "macos")]
use std::ptr;
#[cfg(target_os = "macos")]
use std::sync::atomic::AtomicPtr;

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tap_mode: Option<String>,
    pub events: Vec<PttEvent>,
}

pub(super) struct PttShared {
    pub(super) active: bool,
    pub(super) events: VecDeque<PttEvent>,
}

pub(super) struct DualConfig {
    pub(super) ptt_enabled: bool,
    pub(super) ptt: PttHotkeyConfig,
    pub(super) live_toggle_enabled: bool,
    pub(super) live_toggle: PttHotkeyConfig,
    pub(super) window_toggle_enabled: bool,
    pub(super) window_toggle: PttHotkeyConfig,
    pub(super) stop_back_enabled: bool,
    pub(super) stop_back: PttHotkeyConfig,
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
pub(super) enum TapMode {
    SingleModifier,
    ModifierCombo,
    KeyCombo,
}

#[cfg(target_os = "macos")]
#[derive(Clone)]
pub(super) struct SlotState {
    pub(super) enabled: bool,
    pub(super) mode: TapMode,
    pub(super) key_code: i32,
    pub(super) modifiers: u64,
    pub(super) is_pressed: bool,
    pub(super) pressed_at_ms: i64,
    pub(super) had_other_key: bool,
}

#[cfg(target_os = "macos")]
impl SlotState {
    pub(super) fn from_config(cfg: &PttHotkeyConfig, enabled: bool) -> Self {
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
pub(super) struct TapState {
    pub(super) ptt: SlotState,
    pub(super) live_toggle: SlotState,
    pub(super) live_last_fired_ms: i64,
    pub(super) window_toggle: SlotState,
    pub(super) window_last_fired_ms: i64,
    pub(super) stop_back: SlotState,
    pub(super) stop_last_fired_ms: i64,
    pub(super) capturing: bool,
    pub(super) capture_target: String,
    pub(super) cap_last_mod_key_code: i32,
    pub(super) cap_peak_group_mods: u64,
    pub(super) cap_peak_mod_count: i32,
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

pub(super) static SHARED: OnceLock<Arc<Mutex<PttShared>>> = OnceLock::new();
pub(super) static CURRENT_CONFIG: OnceLock<Mutex<DualConfig>> = OnceLock::new();

#[cfg(target_os = "macos")]
pub(super) static TAP_STATE: OnceLock<Mutex<TapState>> = OnceLock::new();
#[cfg(target_os = "macos")]
pub(super) static TAP_THREAD_RUNNING: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
pub(super) static TAP_PORT: AtomicPtr<c_void> = AtomicPtr::new(ptr::null_mut());
#[cfg(target_os = "macos")]
pub(super) static TAP_RUNLOOP: AtomicPtr<c_void> = AtomicPtr::new(ptr::null_mut());
#[cfg(target_os = "macos")]
pub(super) static LAST_TAP_HEALTH_CHECK_MS: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "macos")]
pub(super) static TAP_IS_ACTIVE_FILTER: AtomicBool = AtomicBool::new(false);
/// 0 = inactive, 1 = hid_active, 2 = session_active, 3 = session_listen_only
#[cfg(target_os = "macos")]
pub(super) static TAP_LEVEL: AtomicU8 = AtomicU8::new(0);

pub(super) fn current_tap_mode_label() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        match TAP_LEVEL.load(Ordering::Acquire) {
            1 => Some("hid_active".to_string()),
            2 => Some("session_active".to_string()),
            3 => Some("session_listen_only".to_string()),
            _ => None,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// Lock-free physical mouse activity counters fed by the listen-only HID `CGEventTap`
/// (excluding Halo's own `HALO_EVENT_TAG` synthetic events and active agent mouse ops).
pub(super) static PHYSICAL_MOUSE_TAP_ACTIVE: AtomicBool = AtomicBool::new(false);
pub(super) static PHYSICAL_MOUSE_MOVE_SEQ: AtomicU64 = AtomicU64::new(0);
pub(super) static PHYSICAL_MOUSE_INTENT_SEQ: AtomicU64 = AtomicU64::new(0);
pub(super) static LAST_PHYSICAL_MOUSE_EVENT_MS: AtomicU64 = AtomicU64::new(0);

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

pub(super) fn shared() -> &'static Arc<Mutex<PttShared>> {
    SHARED.get_or_init(|| {
        Arc::new(Mutex::new(PttShared {
            active: false,
            events: VecDeque::new(),
        }))
    })
}

pub(super) fn current_config() -> &'static Mutex<DualConfig> {
    CURRENT_CONFIG.get_or_init(|| Mutex::new(DualConfig::default()))
}

#[cfg(target_os = "macos")]
pub(super) fn tap_state() -> &'static Mutex<TapState> {
    TAP_STATE.get_or_init(|| Mutex::new(TapState::default()))
}
