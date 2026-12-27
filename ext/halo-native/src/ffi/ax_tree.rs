use super::ax_probe::set_ax_timeout;
use super::bindings::*;
use super::core_utils::*;
use std::collections::VecDeque;
use std::ffi::c_void;
use std::ptr;
use std::time::{Duration, Instant};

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

pub(super) fn focused_window_title_inner(pid: i32) -> String {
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

pub fn focused_window_title(pid: i32) -> String {
    if pid <= 0 || !is_accessibility_trusted() {
        return String::new();
    }
    if is_self_pid(pid) {
        return run_on_main_thread_bounded(60, move || focused_window_title_inner(pid))
            .unwrap_or_default();
    }
    focused_window_title_inner(pid)
}

pub(super) fn copy_ax_attr(el: AXUIElementRef, attr: &str) -> Option<CfOwned> {
    let attr_cf = cf_string(attr)?;
    let mut out: CFTypeRef = ptr::null();
    let err = unsafe { AXUIElementCopyAttributeValue(el, attr_cf.0, &mut out) };
    if err == kAXErrorSuccess {
        unsafe { CfOwned::new(out) }
    } else {
        None
    }
}

pub(super) fn read_ax_bounds(el: AXUIElementRef) -> (Option<i32>, Option<i32>, Option<i32>, Option<i32>) {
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

pub(super) fn is_interactive_or_leaf_role(role: &str) -> bool {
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

pub(super) fn enable_manual_accessibility_best_effort(app: AXUIElementRef) {
    if let Some(attr) = cf_string("AXManualAccessibility") {
        unsafe {
            let _ = AXUIElementSetAttributeValue(app, attr.0, kCFBooleanTrue);
        }
    }
}

pub(super) fn is_box_inside_clip(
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

pub(super) fn collect_ax_tree_inner(
    pid: i32,
    max_nodes: usize,
    budget_ms: u64,
    is_self: bool,
) -> Vec<AxNode> {
    let mut out = Vec::new();
    let Some(root) = (unsafe { CfOwned::new(AXUIElementCreateApplication(pid)) }) else {
        return out;
    };
    // Bound every AX IPC call to 150ms and cap total walk wall-clock.
    set_ax_timeout(root.0, 0.15);
    if !is_self {
        enable_manual_accessibility_best_effort(root.0);
    }
    let deadline = Instant::now() + Duration::from_millis(budget_ms.clamp(30, 500));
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
        walk_ax_bfs(focused_win.0, 22, cap, deadline, win_clip, is_self, &mut out);
    }
    if out.is_empty() && Instant::now() < deadline {
        walk_ax_bfs(root.0, 12, cap, deadline, None, is_self, &mut out);
    }
    out
}

pub fn collect_ax_tree(pid: i32, max_nodes: usize) -> Vec<AxNode> {
    if pid <= 0 || !is_accessibility_trusted() {
        return Vec::new();
    }
    if is_self_pid(pid) {
        return run_on_main_thread_bounded(120, move || {
            collect_ax_tree_inner(pid, max_nodes, 60, true)
        })
        .unwrap_or_default();
    }
    collect_ax_tree_inner(pid, max_nodes, 380, false)
}

pub(super) fn collect_ax_windows_tree_inner(
    pid: i32,
    max_nodes: usize,
    budget_ms: u64,
    is_self: bool,
) -> Vec<AxNode> {
    let mut out = Vec::new();
    let Some(root) = (unsafe { CfOwned::new(AXUIElementCreateApplication(pid)) }) else {
        return out;
    };
    set_ax_timeout(root.0, 0.15);
    if !is_self {
        enable_manual_accessibility_best_effort(root.0);
    }
    let deadline = Instant::now() + Duration::from_millis(budget_ms.clamp(30, 500));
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
                        walk_ax_bfs(win, 20, cap, deadline, win_clip, is_self, &mut out);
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
            walk_ax_bfs(focused_win.0, 20, cap, deadline, None, is_self, &mut out);
        }
    }
    if out.is_empty() && Instant::now() < deadline {
        walk_ax_bfs(root.0, 10, cap, deadline, None, is_self, &mut out);
    }
    out
}

/// Collects Accessibility nodes across ALL windows (`AXWindows`) of an application PID.
/// Essential for `LSUIElement` system overlays like `screencaptureui` (`Cmd+Shift+5`)
/// whose floating toolbar panel is often separate from `AXMainWindow`/`AXFocusedWindow`.
/// When `pid` is Halo's own process, always executes on the macOS main thread (skipping
/// embedded `WKWebView` `AXWebArea` subtrees) to prevent WebKit background-thread crashes.
pub fn collect_ax_windows_tree(pid: i32, max_nodes: usize, budget_ms: u64) -> Vec<AxNode> {
    if pid <= 0 || !is_accessibility_trusted() {
        return Vec::new();
    }
    if is_self_pid(pid) {
        let self_budget = budget_ms.clamp(30, 75);
        return run_on_main_thread_bounded((self_budget + 60) as u32, move || {
            collect_ax_windows_tree_inner(pid, max_nodes, self_budget, true)
        })
        .unwrap_or_default();
    }
    collect_ax_windows_tree_inner(pid, max_nodes, budget_ms, false)
}

pub(super) fn walk_ax_bfs(
    root: AXUIElementRef,
    max_depth: usize,
    max_nodes: usize,
    deadline: Instant,
    win_clip: Option<(i32, i32, i32, i32)>,
    skip_web_areas: bool,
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
        // When walking Halo's own windows on the main thread, do not descend into embedded
        // WKWebView DOM trees (`AXWebArea`, e.g. Halo Board content already provided via prompt).
        if skip_web_areas && role == "AXWebArea" {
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
