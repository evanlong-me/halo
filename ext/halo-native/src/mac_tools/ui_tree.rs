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
use super::frontmost::*;
use super::overlays::*;
use super::state::*;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiTreeResult {
    pub frontmost_app: String,
    pub window_title: String,
    pub pid: i32,
    pub logical_origin_x: f64,
    pub logical_origin_y: f64,
    pub logical_width: f64,
    pub logical_height: f64,
    pub accessibility_trusted: bool,
    pub resolved_via_z_order: bool,
    pub ax_ms: u64,
    pub nodes: serde_json::Value,
    pub system_overlays: Vec<SystemOverlayInfo>,
}

pub fn get_ui_tree(
    max_nodes: usize,
    include_system_overlays: bool,
    target_app: Option<&str>,
) -> UiTreeResult {
    let t0 = Instant::now();
    let front = get_frontmost_info();
    #[cfg(target_os = "macos")]
    {
        let trusted = ffi::is_accessibility_trusted();
        let clean_target = target_app.map(str::trim).filter(|s| !s.is_empty());

        if let Some(hint) = clean_target {
            let metas = query_active_system_overlays_meta(Some(hint));
            if let Some(first) = metas.first() {
                let target_nodes = if trusted {
                    ffi::collect_ax_windows_tree(first.pid, max_nodes, 380)
                } else {
                    Vec::new()
                };
                let ax_ms = t0.elapsed().as_millis() as u64;
                return UiTreeResult {
                    frontmost_app: first.app_name.clone(),
                    window_title: first.bundle_id.clone(),
                    pid: first.pid,
                    logical_origin_x: front.display_origin_x,
                    logical_origin_y: front.display_origin_y,
                    logical_width: front.display_width,
                    logical_height: front.display_height,
                    accessibility_trusted: trusted,
                    resolved_via_z_order: false,
                    ax_ms,
                    nodes: serde_json::to_value(target_nodes)
                        .unwrap_or(serde_json::Value::Array(vec![])),
                    system_overlays: Vec::new(),
                };
            }
        }

        let (nodes, system_overlays) = if include_system_overlays {
            let front_pid = front.pid;
            std::thread::scope(|s| {
                let primary_h = s.spawn(move || {
                    if trusted && front_pid > 0 {
                        ffi::collect_ax_tree(front_pid, max_nodes)
                    } else {
                        Vec::new()
                    }
                });
                let overlays_h = s.spawn(|| {
                    let metas = query_active_system_overlays_meta(None);
                    hydrate_system_overlays(metas, 60, 180, false)
                });
                (
                    primary_h.join().unwrap_or_default(),
                    overlays_h.join().unwrap_or_default(),
                )
            })
        } else {
            let n = if trusted && front.pid > 0 {
                ffi::collect_ax_tree(front.pid, max_nodes)
            } else {
                Vec::new()
            };
            (n, Vec::new())
        };
        let ax_ms = t0.elapsed().as_millis() as u64;
        UiTreeResult {
            frontmost_app: front.app_name,
            window_title: front.window_title,
            pid: front.pid,
            logical_origin_x: front.display_origin_x,
            logical_origin_y: front.display_origin_y,
            logical_width: front.display_width,
            logical_height: front.display_height,
            accessibility_trusted: trusted,
            resolved_via_z_order: front.resolved_via_z_order,
            ax_ms,
            nodes: serde_json::to_value(nodes).unwrap_or(serde_json::Value::Array(vec![])),
            system_overlays,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (max_nodes, include_system_overlays, target_app);
        UiTreeResult {
            frontmost_app: front.app_name,
            window_title: front.window_title,
            pid: front.pid,
            logical_origin_x: 0.0,
            logical_origin_y: 0.0,
            logical_width: 0.0,
            logical_height: 0.0,
            accessibility_trusted: false,
            resolved_via_z_order: false,
            ax_ms: t0.elapsed().as_millis() as u64,
            nodes: serde_json::Value::Array(vec![]),
            system_overlays: Vec::new(),
        }
    }
}

