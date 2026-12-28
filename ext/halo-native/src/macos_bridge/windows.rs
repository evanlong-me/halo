//! Pure-Rust Z-order-aware frontmost app, window hit-test, and display bounds queries.
//! Replaces the window/app inspection part of `helper/bridge/bridge_windows_pb.m`.

use super::{
    cf_dict_f64, cf_dict_i64, cf_dict_rect, cf_dict_string, current_cursor_cg_point,
    is_always_excluded_recorder_bundle, kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer,
    kCGWindowName, kCGWindowNumber, kCGWindowOwnerName, kCGWindowOwnerPID, CFArrayGetCount,
    CFArrayGetValueAtIndex, CFArrayRef, CFRelease, CGWindowListCopyWindowInfo, CGRect,
    K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS, K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY,
};
use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};

unsafe extern "C" {
    fn CGGetActiveDisplayList(max_displays: u32, active_displays: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayBounds(display: u32) -> CGRect;
    fn CGMainDisplayID() -> u32;
}

fn display_bounds_for_rect_or_cursor(target_rect: Option<CGRect>) -> CGRect {
    let mut displays = [0u32; 16];
    let mut count: u32 = 0;
    let rc = unsafe { CGGetActiveDisplayList(16, displays.as_mut_ptr(), &raw mut count) };
    if rc == 0 && count > 0 {
        let n = (count as usize).min(displays.len());
        if let Some(tr) = target_rect
            && tr.size.width > 1.0
            && tr.size.height > 1.0
        {
            let mut best_area = -1.0f64;
            let mut best_bounds = unsafe { CGDisplayBounds(displays[0]) };
            for &disp in &displays[..n] {
                let db = unsafe { CGDisplayBounds(disp) };
                let area = db.intersection_area(tr);
                if area > best_area {
                    best_area = area;
                    best_bounds = db;
                }
            }
            if best_area > 0.0 {
                return best_bounds;
            }
        }
        let cur = current_cursor_cg_point();
        for &disp in &displays[..n] {
            let db = unsafe { CGDisplayBounds(disp) };
            if db.contains_point(cur) {
                return db;
            }
        }
    }
    unsafe { CGDisplayBounds(CGMainDisplayID()) }
}

fn is_ignored_frontmost_app(app: &NSRunningApplication, exclude_pid: i32, cursor_pid: i32) -> bool {
    let pid = app.processIdentifier();
    if (exclude_pid > 0 && pid == exclude_pid) || (cursor_pid > 0 && pid == cursor_pid) {
        return true;
    }
    let lower_bid = app
        .bundleIdentifier()
        .map(|s| s.to_string().to_ascii_lowercase())
        .unwrap_or_default();
    let lower_name = app
        .localizedName()
        .map(|s| s.to_string().to_ascii_lowercase())
        .unwrap_or_default();
    if lower_bid == "me.evanlong.halo" || lower_name == "halo-cursor" {
        return true;
    }
    if is_always_excluded_recorder_bundle(&lower_bid)
        || lower_bid == "com.apple.screencaptureui"
        || lower_name == "screencapture"
    {
        return true;
    }
    lower_bid.starts_with("pl.maketheweb.cleanshot")
        || lower_bid.starts_with("com.cleanshot.")
        || lower_bid.starts_with("com.timpler.screenstudio")
        || lower_bid.starts_with("com.screenstudio")
        || lower_bid == "com.loom.desktop"
}

fn find_topmost_normal_window_for_pid(
    win_list: CFArrayRef,
    target_pid: i32,
) -> Option<(CGRect, String)> {
    if win_list.is_null() {
        return None;
    }
    unsafe {
        let count = CFArrayGetCount(win_list);
        for i in 0..count {
            let info = CFArrayGetValueAtIndex(win_list, i);
            let Some(pid) = cf_dict_i64(info, kCGWindowOwnerPID) else {
                continue;
            };
            if pid as i32 != target_pid {
                continue;
            }
            if let Some(layer) = cf_dict_i64(info, kCGWindowLayer)
                && layer != 0
            {
                continue;
            }
            if let Some(alpha) = cf_dict_f64(info, kCGWindowAlpha)
                && alpha < 0.05
            {
                continue;
            }
            let Some(rect) = cf_dict_rect(info, kCGWindowBounds) else {
                continue;
            };
            if rect.size.width >= 60.0 && rect.size.height >= 40.0 {
                let title = cf_dict_string(info, kCGWindowName);
                return Some((rect, title));
            }
        }
    }
    None
}

pub(crate) fn frontmost_app_json(exclude_pid: i32, cursor_pid: i32) -> Option<String> {
    objc2::rc::autoreleasepool(|_| {
        let front = NSWorkspace::sharedWorkspace().frontmostApplication();
        let win_list = unsafe {
            CGWindowListCopyWindowInfo(
                K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY
                    | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS,
                0,
            )
        };

        let mut resolved_app = None;
        let mut target_win_bounds = None;
        let mut fallback_title = String::new();
        let mut resolved_via_z_order = false;

        if let Some(ref f) = front
            && !is_ignored_frontmost_app(f, exclude_pid, cursor_pid)
        {
            if let Some((bounds, title)) =
                find_topmost_normal_window_for_pid(win_list, f.processIdentifier())
            {
                target_win_bounds = Some(bounds);
                fallback_title = title;
            }
            resolved_app = Some(f.clone());
        } else if !win_list.is_null() {
            unsafe {
                let count = CFArrayGetCount(win_list);
                for i in 0..count {
                    let info = CFArrayGetValueAtIndex(win_list, i);
                    if let Some(layer) = cf_dict_i64(info, kCGWindowLayer)
                        && layer != 0
                    {
                        continue;
                    }
                    if let Some(alpha) = cf_dict_f64(info, kCGWindowAlpha)
                        && alpha < 0.05
                    {
                        continue;
                    }
                    let Some(pid_i64) = cf_dict_i64(info, kCGWindowOwnerPID) else {
                        continue;
                    };
                    let cand_pid = pid_i64 as i32;
                    if cand_pid <= 0 {
                        continue;
                    }
                    let Some(rect) = cf_dict_rect(info, kCGWindowBounds) else {
                        continue;
                    };
                    if rect.size.width < 80.0 || rect.size.height < 60.0 {
                        continue;
                    }
                    let Some(cand_app) =
                        NSRunningApplication::runningApplicationWithProcessIdentifier(cand_pid)
                    else {
                        continue;
                    };
                    if is_ignored_frontmost_app(&cand_app, exclude_pid, cursor_pid) {
                        continue;
                    }
                    target_win_bounds = Some(rect);
                    fallback_title = cf_dict_string(info, kCGWindowName);
                    resolved_via_z_order = true;
                    resolved_app = Some(cand_app);
                    break;
                }
            }
        }

        if !win_list.is_null() {
            unsafe { CFRelease(win_list) };
        }

        let app = resolved_app.or(front)?;
        let disp = display_bounds_for_rect_or_cursor(target_win_bounds);
        let app_name = app
            .localizedName()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let bundle_id = app
            .bundleIdentifier()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let pid = app.processIdentifier();

        Some(
            serde_json::json!({
                "appName": app_name,
                "bundleId": bundle_id,
                "pid": pid,
                "fallbackWindowTitle": fallback_title,
                "resolvedViaZOrder": resolved_via_z_order,
                "displayOriginX": disp.origin.x,
                "displayOriginY": disp.origin.y,
                "displayWidth": disp.size.width.max(1.0),
                "displayHeight": disp.size.height.max(1.0),
            })
            .to_string(),
        )
    })
}

pub(crate) fn window_at_point_json(x: f64, y: f64, self_pid: i32, cursor_pid: i32) -> String {
    objc2::rc::autoreleasepool(|_| {
        let pt = super::CGPoint { x, y };
        let front_pid = NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .map(|a| a.processIdentifier())
            .unwrap_or(0);
        let win_list = unsafe {
            CGWindowListCopyWindowInfo(
                K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY
                    | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS,
                0,
            )
        };
        if win_list.is_null() {
            return r#"{"found":false}"#.to_string();
        }

        let mut out = None;
        unsafe {
            let count = CFArrayGetCount(win_list);
            for i in 0..count {
                let info = CFArrayGetValueAtIndex(win_list, i);
                let Some(pid_i64) = cf_dict_i64(info, kCGWindowOwnerPID) else {
                    continue;
                };
                let pid = pid_i64 as i32;
                if pid <= 0 || (cursor_pid > 0 && pid == cursor_pid) {
                    continue;
                }
                if let Some(alpha) = cf_dict_f64(info, kCGWindowAlpha)
                    && alpha < 0.05
                {
                    continue;
                }
                let Some(rect) = cf_dict_rect(info, kCGWindowBounds) else {
                    continue;
                };
                if rect.size.width < 8.0 || rect.size.height < 8.0 || !rect.contains_point(pt) {
                    continue;
                }

                let owner_name = cf_dict_string(info, kCGWindowOwnerName);
                let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid);
                let app_name = app
                    .as_ref()
                    .and_then(|a| a.localizedName().map(|s| s.to_string()))
                    .unwrap_or(owner_name);
                let bundle_id = app
                    .as_ref()
                    .and_then(|a| a.bundleIdentifier().map(|s| s.to_string()))
                    .unwrap_or_default();
                let lower_name = app_name.to_ascii_lowercase();
                let lower_bid = bundle_id.to_ascii_lowercase();
                if lower_name == "halo-cursor" {
                    continue;
                }

                let layer = cf_dict_i64(info, kCGWindowLayer).unwrap_or(0);
                if matches!(
                    lower_bid.as_str(),
                    "com.apple.windowmanager" | "com.apple.wallpaper"
                ) || lower_name == "window server"
                {
                    continue;
                }
                if lower_bid == "com.apple.dock"
                    && (layer != 20 || (rect.size.width > 420.0 && rect.size.height > 180.0))
                {
                    continue;
                }
                let is_recorder_overlay = is_always_excluded_recorder_bundle(&lower_bid)
                    || lower_bid.starts_with("pl.maketheweb.cleanshot")
                    || lower_bid.starts_with("com.cleanshot.")
                    || lower_bid.starts_with("com.timpler.screenstudio")
                    || lower_bid.starts_with("com.screenstudio")
                    || lower_bid == "com.loom.desktop";
                if layer > 0
                    && is_recorder_overlay
                    && rect.size.width > 500.0
                    && rect.size.height > 300.0
                {
                    continue;
                }

                let is_halo_self =
                    (self_pid > 0 && pid == self_pid) || lower_bid == "me.evanlong.halo";
                let is_frontmost = front_pid > 0 && pid == front_pid;
                let is_system_overlay = layer > 0
                    || matches!(
                        lower_bid.as_str(),
                        "com.apple.screencaptureui"
                            | "com.apple.controls.screenshot"
                            | "com.apple.screenshot.launcher"
                            | "com.apple.spotlight"
                            | "com.apple.controlcenter"
                            | "com.apple.systemuiserver"
                            | "com.apple.notificationcenterui"
                            | "com.apple.dock"
                            | "com.apple.windowmanager"
                    );
                let win_number = cf_dict_i64(info, kCGWindowNumber).unwrap_or(0);
                let win_title = cf_dict_string(info, kCGWindowName);

                out = Some(
                    serde_json::json!({
                        "found": true,
                        "pid": pid,
                        "windowNumber": win_number,
                        "appName": app_name,
                        "bundleId": bundle_id,
                        "windowTitle": win_title,
                        "layer": layer,
                        "isHaloSelf": is_halo_self,
                        "isFrontmost": is_frontmost,
                        "isSystemOverlay": is_system_overlay,
                    })
                    .to_string(),
                );
                break;
            }
            CFRelease(win_list);
        }
        out.unwrap_or_else(|| r#"{"found":false}"#.to_string())
    })
}

#[allow(dead_code)]
pub(crate) fn activate_app_pid(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    objc2::rc::autoreleasepool(|_| {
        let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) else {
            return false;
        };
        if app.isActive() {
            return true;
        }
        app.activateWithOptions(NSApplicationActivationOptions::empty())
    })
}
