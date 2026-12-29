#![allow(unused_imports)]
use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::Ordering;
use super::config::*;
use super::labels::*;
#[cfg(target_os = "macos")]
use super::event_tap::*;

pub(super) fn commit_captured_spec(st: &mut TapState, spec: PttHotkeyConfig) {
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
pub(super) fn handle_capture_event(st: &mut TapState, event_type: u32, key_code: i32, raw_flags: u64) {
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
pub(super) fn process_tap_slot(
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
pub(super) fn process_live_toggle(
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
pub(super) fn process_window_toggle(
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
pub(super) fn process_stop_back(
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
pub(super) fn process_ptt_hold(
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
pub(super) fn should_swallow_key_combo_event(
    slot: &SlotState,
    event_type: u32,
    key_code: i32,
    raw_flags: u64,
) -> bool {
    slot.enabled
        && slot.mode == TapMode::KeyCombo
        && event_type == cg::K_CG_EVENT_KEY_DOWN
        && key_code == slot.key_code
        && normalize_key_mods(raw_flags, slot.modifiers) == slot.modifiers
}

#[cfg(target_os = "macos")]
pub(super) extern "C" fn event_tap_callback(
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

    // Ignore Halo's synthetic events so simulated inputs never self-trigger hotkeys or takeover.
    let user_data = unsafe { cg::CGEventGetIntegerValueField(event, cg::K_CG_EVENT_SOURCE_USER_DATA) };
    if user_data == crate::ffi::HALO_EVENT_TAG {
        return event;
    }

    match event_type {
        cg::K_CG_EVENT_MOUSE_MOVED => {
            if !crate::macos_tools::is_agent_mouse_op_or_grace_active() {
                PHYSICAL_MOUSE_MOVE_SEQ.fetch_add(1, Ordering::SeqCst);
                LAST_PHYSICAL_MOUSE_EVENT_MS
                    .store(crate::macos_tools::monotonic_now_ms(), Ordering::SeqCst);
            }
            return event;
        }
        cg::K_CG_EVENT_LEFT_MOUSE_DOWN
        | cg::K_CG_EVENT_RIGHT_MOUSE_DOWN
        | cg::K_CG_EVENT_LEFT_MOUSE_DRAGGED
        | cg::K_CG_EVENT_RIGHT_MOUSE_DRAGGED => {
            if !crate::macos_tools::is_agent_mouse_op_or_grace_active() {
                PHYSICAL_MOUSE_MOVE_SEQ.fetch_add(1, Ordering::SeqCst);
                PHYSICAL_MOUSE_INTENT_SEQ.fetch_add(1, Ordering::SeqCst);
                LAST_PHYSICAL_MOUSE_EVENT_MS
                    .store(crate::macos_tools::monotonic_now_ms(), Ordering::SeqCst);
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
    let active_filter = TAP_IS_ACTIVE_FILTER.load(Ordering::Acquire);

    let Ok(mut st) = tap_state().lock() else {
        return event;
    };

    if st.capturing {
        handle_capture_event(&mut st, event_type, key_code, raw_flags);
        if active_filter && event_type == cg::K_CG_EVENT_KEY_DOWN {
            return ptr::null_mut();
        }
        return event;
    }

    let ts = now_ms();
    let swallow_live =
        active_filter && should_swallow_key_combo_event(&st.live_toggle, event_type, key_code, raw_flags);
    if process_live_toggle(&mut st, event_type, key_code, raw_flags, is_repeat, ts) || swallow_live {
        return if swallow_live { ptr::null_mut() } else { event };
    }
    let swallow_win =
        active_filter && should_swallow_key_combo_event(&st.window_toggle, event_type, key_code, raw_flags);
    if process_window_toggle(&mut st, event_type, key_code, raw_flags, is_repeat, ts) || swallow_win {
        return if swallow_win { ptr::null_mut() } else { event };
    }
    if process_stop_back(&mut st, event_type, key_code, raw_flags, is_repeat, ts) {
        return event;
    }
    process_ptt_hold(&mut st, event_type, key_code, raw_flags, is_repeat, ts);

    event
}

