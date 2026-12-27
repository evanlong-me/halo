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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedScreen {
    pub screen_index: usize,
    pub label: String,
    pub is_cursor_screen: bool,
    pub base64: String,
    pub mime_type: String,
    pub image_width: u32,
    pub image_height: u32,
    pub logical_origin_x: f64,
    pub logical_origin_y: f64,
    pub logical_width: f64,
    pub logical_height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemOverlayInfo {
    pub app_name: String,
    pub bundle_id: String,
    pub pid: i32,
    pub hidden_from_screenshot: bool,
    pub window_count: usize,
    #[serde(default)]
    pub nodes: serde_json::Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RawOverlayMeta {
    #[serde(default)]
    pub(super) app_name: String,
    #[serde(default)]
    pub(super) bundle_id: String,
    #[serde(default)]
    pub(super) pid: i32,
    #[serde(default)]
    pub(super) hidden_from_screenshot: bool,
    #[serde(default)]
    pub(super) window_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RawOverlaysEnvelope {
    #[serde(default)]
    pub(super) overlays: Vec<RawOverlayMeta>,
}

#[cfg(target_os = "macos")]
pub(super) fn query_active_system_overlays_meta(target_app_hint: Option<&str>) -> Vec<RawOverlayMeta> {
    if cfg!(test) {
        return Vec::new();
    }
    let self_pid = std::process::id() as i32;
    let cursor_pid = cursor_daemon::helper_pid().unwrap_or(0);
    let c_hint = target_app_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| std::ffi::CString::new(s).ok());
    let hint_ptr = c_hint.as_ref().map_or(std::ptr::null(), |c| c.as_ptr());
    let Some(json) = take_bridge_string(unsafe {
        halo_active_system_overlays_json(self_pid, cursor_pid, hint_ptr)
    }) else {
        return Vec::new();
    };
    serde_json::from_str::<RawOverlaysEnvelope>(&json)
        .map(|env| env.overlays)
        .unwrap_or_default()
}

#[cfg(target_os = "macos")]
pub(super) fn hydrate_single_overlay(
    ov: RawOverlayMeta,
    trusted: bool,
    max_nodes_per_overlay: usize,
    budget_ms_per_overlay: u64,
    keep_empty: bool,
) -> Option<SystemOverlayInfo> {
    if ov.pid <= 0 {
        return None;
    }
    let nodes = if trusted {
        ffi::collect_ax_windows_tree(ov.pid, max_nodes_per_overlay, budget_ms_per_overlay)
    } else {
        Vec::new()
    };
    // Skip dormant background processes (e.g. screencaptureui when Cmd+Shift+5 is closed)
    if !keep_empty && nodes.is_empty() && ov.window_count == 0 {
        return None;
    }
    if !keep_empty && trusted && nodes.is_empty() {
        return None;
    }
    Some(SystemOverlayInfo {
        app_name: ov.app_name,
        bundle_id: ov.bundle_id,
        pid: ov.pid,
        hidden_from_screenshot: ov.hidden_from_screenshot,
        window_count: ov.window_count,
        nodes: serde_json::to_value(nodes).unwrap_or(serde_json::Value::Array(vec![])),
    })
}

#[cfg(target_os = "macos")]
pub(super) fn hydrate_system_overlays(
    metas: Vec<RawOverlayMeta>,
    max_nodes_per_overlay: usize,
    budget_ms_per_overlay: u64,
    keep_empty: bool,
) -> Vec<SystemOverlayInfo> {
    if metas.is_empty() {
        return Vec::new();
    }
    let trusted = ffi::is_accessibility_trusted();
    if metas.len() == 1 {
        return metas
            .into_iter()
            .filter_map(|ov| {
                hydrate_single_overlay(
                    ov,
                    trusted,
                    max_nodes_per_overlay,
                    budget_ms_per_overlay,
                    keep_empty,
                )
            })
            .collect();
    }
    // Hydrate multiple overlay AX trees concurrently across worker threads.
    std::thread::scope(|s| {
        let handles: Vec<_> = metas
            .into_iter()
            .map(|ov| {
                s.spawn(move || {
                    hydrate_single_overlay(
                        ov,
                        trusted,
                        max_nodes_per_overlay,
                        budget_ms_per_overlay,
                        keep_empty,
                    )
                })
            })
            .collect();
        handles
            .into_iter()
            .filter_map(|h| h.join().ok().flatten())
            .collect()
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompositeDisplayRect {
    pub screen_index: usize,
    pub norm_x: f64,
    pub norm_y: f64,
    pub norm_w: f64,
    pub norm_h: f64,
    pub logical_origin_x: f64,
    pub logical_origin_y: f64,
    pub logical_width: f64,
    pub logical_height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompositeDisplayLayout {
    pub composite_width: u32,
    pub composite_height: u32,
    pub active_rect: CompositeDisplayRect,
    #[serde(default)]
    pub thumbnails: Vec<CompositeDisplayRect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectedWindowInfo {
    #[serde(default)]
    pub app_name: String,
    #[serde(default)]
    pub bundle_id: String,
    #[serde(default)]
    pub window_title: String,
    #[serde(default)]
    pub pid: i32,
    #[serde(default)]
    pub screen_index: usize,
    #[serde(default)]
    pub logical_x: f64,
    #[serde(default)]
    pub logical_y: f64,
    #[serde(default)]
    pub logical_width: f64,
    #[serde(default)]
    pub logical_height: f64,
    #[serde(default)]
    pub norm_x1: i32,
    #[serde(default)]
    pub norm_y1: i32,
    #[serde(default)]
    pub norm_x2: i32,
    #[serde(default)]
    pub norm_y2: i32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HelperCaptureOutput {
    #[serde(default)]
    pub(super) ok: bool,
    #[serde(default)]
    pub(super) unchanged: bool,
    #[serde(default)]
    pub(super) screen_changed: Option<bool>,
    #[serde(default)]
    pub(super) roi_changed: bool,
    #[serde(default)]
    pub(super) frame_source: String,
    #[serde(default)]
    pub(super) frame_age_ms: i64,
    #[serde(default)]
    pub(super) frame_hash: String,
    #[serde(default)]
    pub(super) stream_seq: u64,
    #[serde(default)]
    pub(super) motion_active: bool,
    #[serde(default)]
    pub(super) quiet_ms: i64,
    #[serde(default)]
    pub(super) last_change_ratio: f64,
    #[serde(default)]
    pub(super) recording_active: bool,
    #[serde(default)]
    pub(super) excluded_window_count: usize,
    #[serde(default)]
    pub(super) capture_ms: u64,
    #[serde(default)]
    pub(super) error_code: String,
    #[serde(default)]
    pub(super) error: String,
    #[serde(default)]
    pub(super) screens: Vec<CapturedScreen>,
    #[serde(default)]
    pub(super) cursor_x: f64,
    #[serde(default)]
    pub(super) cursor_y: f64,
    #[serde(default)]
    pub(super) active_system_overlays: Vec<RawOverlayMeta>,
    #[serde(default)]
    pub(super) protected_windows: Vec<ProtectedWindowInfo>,
    #[serde(default)]
    pub(super) composite_layout: Option<CompositeDisplayLayout>,
}

