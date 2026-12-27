#![allow(dead_code)]

use super::ax_tree::{copy_ax_attr, read_ax_bounds};
use super::bindings::*;
use super::core_utils::*;
use std::ptr;

#[inline]
pub(super) fn set_ax_timeout(el: AXUIElementRef, secs: f32) {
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

pub(super) fn probe_cursor_shape_at_inner(x: f64, y: f64) -> &'static str {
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

pub(super) fn focused_input_info_on_app(app_el: AXUIElementRef) -> Option<FocusedInputInfo> {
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

pub(super) fn probe_element_at_inner(x: f64, y: f64, allow_self: bool) -> Option<AxPointProbe> {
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
