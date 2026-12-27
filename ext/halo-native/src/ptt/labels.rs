use std::time::{SystemTime, UNIX_EPOCH};
use super::config::*;
use super::event_tap::cg;

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[cfg(target_os = "macos")]
pub(super) fn push_event(ev: PttEvent) {
    if let Ok(mut st) = shared().lock() {
        if st.events.len() > 64 {
            st.events.pop_front();
        }
        st.events.push_back(ev);
    }
}

#[cfg(target_os = "macos")]
pub(super) fn is_modifier_key_code(kc: i32) -> bool {
    matches!(kc, 54 | 55 | 56 | 58 | 59 | 60 | 61 | 62 | 63)
}

#[cfg(target_os = "macos")]
pub(super) fn is_function_key_code(kc: i32) -> bool {
    matches!(kc, 122 | 120 | 99 | 118 | 96 | 97 | 98 | 100 | 101 | 109 | 103 | 111)
}

#[cfg(target_os = "macos")]
pub(super) fn normalize_key_mods(raw_flags: u64, target_mods: u64) -> u64 {
    let mut m = raw_flags & cg::K_GROUP_MOD_MASK;
    // macOS implicitly sets SECONDARY_FN on F1-F12 / nav keys; ignore it unless explicitly required
    if target_mods & cg::K_CG_EVENT_FLAG_MASK_SECONDARY_FN == 0 {
        m &= !cg::K_CG_EVENT_FLAG_MASK_SECONDARY_FN;
    }
    m
}

#[cfg(target_os = "macos")]
pub(super) fn group_flag_for_single_modifier(kc: i32) -> u64 {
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
pub(super) fn device_flag_for_single_modifier(kc: i32) -> u64 {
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
pub(super) fn label_for_key_code(kc: i32) -> String {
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
pub(super) fn label_for_modifier_mask(mods: u64) -> String {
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
pub(super) fn count_modifier_bits(mods: u64) -> i32 {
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
pub(super) fn is_single_modifier_active(target_kc: i32, raw_flags: u64) -> bool {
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

