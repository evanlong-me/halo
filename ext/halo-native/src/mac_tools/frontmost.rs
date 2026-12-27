#![allow(unused_imports, dead_code)]
#[cfg(target_os = "macos")]
use crate::cursor_daemon;
#[cfg(target_os = "macos")]
use crate::ffi;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use super::bridge::*;
use super::state::*;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontmostInfo {
    pub app_name: String,
    pub bundle_id: String,
    pub pid: i32,
    pub window_title: String,
    pub display_origin_x: f64,
    pub display_origin_y: f64,
    pub display_width: f64,
    pub display_height: f64,
    pub resolved_via_z_order: bool,
}

pub fn get_frontmost_info() -> FrontmostInfo {
    #[cfg(target_os = "macos")]
    {
        let self_pid = std::process::id() as i32;
        let cursor_pid = cursor_daemon::helper_pid().unwrap_or(0);
        // Fast, zero-Automation-TCC in-process Z-order-aware query:
        // automatically skips Halo's own panel and screen-recorder control bars so UI tree
        // and frontmost metadata always reflect the true underlying target application.
        if let Some(json) = take_bridge_string(unsafe { halo_frontmost_app_json(self_pid, cursor_pid) })
            && let Ok(v) = serde_json::from_str::<serde_json::Value>(&json)
        {
            let pid = v.get("pid").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
            if pid > 0 {
                let app_name = v
                    .get("appName")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let bundle_id = v
                    .get("bundleId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let fallback_title = v
                    .get("fallbackWindowTitle")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let ax_title = ffi::focused_window_title(pid);
                let window_title = if !ax_title.is_empty() { ax_title } else { fallback_title };
                let (main_w, main_h) = ffi::main_display_bounds();
                let display_origin_x = v.get("displayOriginX").and_then(|x| x.as_f64()).unwrap_or(0.0);
                let display_origin_y = v.get("displayOriginY").and_then(|x| x.as_f64()).unwrap_or(0.0);
                let display_width = v
                    .get("displayWidth")
                    .and_then(|x| x.as_f64())
                    .filter(|w| *w > 1.0)
                    .unwrap_or(main_w);
                let display_height = v
                    .get("displayHeight")
                    .and_then(|x| x.as_f64())
                    .filter(|h| *h > 1.0)
                    .unwrap_or(main_h);
                let resolved_via_z_order = v
                    .get("resolvedViaZOrder")
                    .and_then(|x| x.as_bool())
                    .unwrap_or(false);
                return FrontmostInfo {
                    app_name,
                    bundle_id,
                    pid,
                    window_title,
                    display_origin_x,
                    display_origin_y,
                    display_width,
                    display_height,
                    resolved_via_z_order,
                };
            }
        }
        let (main_w, main_h) = ffi::main_display_bounds();
        return FrontmostInfo {
            app_name: String::new(),
            bundle_id: String::new(),
            pid: 0,
            window_title: String::new(),
            display_origin_x: 0.0,
            display_origin_y: 0.0,
            display_width: main_w,
            display_height: main_h,
            resolved_via_z_order: false,
        };
    }

    #[cfg(not(target_os = "macos"))]
    FrontmostInfo {
        app_name: String::new(),
        bundle_id: String::new(),
        pid: 0,
        window_title: String::new(),
        display_origin_x: 0.0,
        display_origin_y: 0.0,
        display_width: 0.0,
        display_height: 0.0,
        resolved_via_z_order: false,
    }
}

