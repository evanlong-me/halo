#![allow(unused_imports, dead_code)]
use super::mouse_math::compute_glide_duration_ms_with_speed;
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
use super::capture::*;
use super::frontmost::*;
use super::state::*;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]

pub struct ProbePointPayload {
    pub x: f64,
    pub y: f64,
    pub action: Option<String>, // "hover" | "click"
    pub label: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSweepSamplePayload {
    pub mode: String, // "scrub" | "scroll" | "probe"
    pub from_x: f64,
    pub from_y: f64,
    pub to_x: Option<f64>,
    pub to_y: Option<f64>,
    pub points: Option<Vec<ProbePointPayload>>,
    pub dx: Option<i32>,
    pub dy: Option<i32>,
    pub samples: Option<usize>,
    pub hold_button: Option<bool>,
    pub wake_hover: Option<bool>,
    pub settle_ms: Option<u64>,
    pub coordinate_space: Option<String>,
    pub image_width: Option<f64>,
    pub image_height: Option<f64>,
    pub logical_origin_x: Option<f64>,
    pub logical_origin_y: Option<f64>,
    pub logical_width: Option<f64>,
    pub logical_height: Option<f64>,
    pub label: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSweepSampleEntry {
    pub index: usize,
    pub tag: String,
    pub logical_x: i32,
    pub logical_y: i32,
    pub norm_x: i32,
    pub norm_y: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cumulative_dx: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cumulative_dy: Option<i32>,
    pub changed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSweepSampleResult {
    pub ok: bool,
    pub mode: String,
    pub base64: String,
    pub mime_type: String,
    pub image_width: i32,
    pub image_height: i32,
    pub cols: i32,
    pub rows: i32,
    pub samples: Vec<ScreenSweepSampleEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped_early_reason: Option<String>,
    pub elapsed_ms: u64,
}

#[cfg(target_os = "macos")]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ContactSheetOutput {
    #[serde(default)]
    pub(super) ok: bool,
    #[serde(default)]
    pub(super) base64: String,
    #[serde(default)]
    pub(super) mime_type: String,
    #[serde(default)]
    pub(super) width: i32,
    #[serde(default)]
    pub(super) height: i32,
    #[serde(default)]
    pub(super) cols: i32,
    #[serde(default)]
    pub(super) rows: i32,
    #[serde(default)]
    pub(super) error: String,
}

/// Computes `count` (clamped 2..=9) evenly spaced sample coordinates along `(from_x, from_y) -> (to_x, to_y)`.
pub fn plan_sweep_sample_points(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    samples: usize,
) -> Vec<(f64, f64)> {
    let n = samples.clamp(2, 9);
    let mut pts = Vec::with_capacity(n);
    for i in 0..n {
        let t = (i as f64) / ((n - 1) as f64);
        pts.push((from_x + (to_x - from_x) * t, from_y + (to_y - from_y) * t));
    }
    pts
}


#[cfg(target_os = "macos")]
pub(super) struct OwnedCgImage(pub(super) *mut std::ffi::c_void);

#[cfg(target_os = "macos")]
impl Drop for OwnedCgImage {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { super::bridge::halo_release_cgimage(self.0) };
        }
    }
}

#[cfg(target_os = "macos")]
pub(super) fn build_sweep_result(
    mode_lower: String,
    captured_imgs: &[OwnedCgImage],
    captured_labels: &[std::ffi::CString],
    entries: Vec<ScreenSweepSampleEntry>,
    completed: bool,
    stopped_early_reason: Option<String>,
    elapsed_ms: u64,
) -> Result<ScreenSweepSampleResult, String> {
    if captured_imgs.is_empty() {
        return Ok(ScreenSweepSampleResult {
            ok: false,
            mode: mode_lower,
            base64: String::new(),
            mime_type: "image/jpeg".into(),
            image_width: 0,
            image_height: 0,
            cols: 0,
            rows: 0,
            samples: entries,
            stopped_early_reason: if !completed {
                Some("cancelled".into())
            } else {
                stopped_early_reason
            },
            elapsed_ms,
        });
    }

    let img_ptrs: Vec<*const std::ffi::c_void> =
        captured_imgs.iter().map(|i| i.0 as *const std::ffi::c_void).collect();
    let lbl_ptrs: Vec<*const std::ffi::c_char> =
        captured_labels.iter().map(|s| s.as_ptr()).collect();
    let tile_w = if captured_imgs.len() <= 4 { 560 } else { 480 };
    let sheet_json = super::bridge::take_bridge_string(unsafe {
        super::bridge::halo_compose_contact_sheet_json(
            img_ptrs.as_ptr(),
            lbl_ptrs.as_ptr(),
            img_ptrs.len() as i32,
            tile_w,
            0.78,
        )
    })
    .ok_or_else(|| "Failed to compose sweep contact sheet".to_string())?;

    let parsed: ContactSheetOutput = serde_json::from_str(&sheet_json)
        .map_err(|e| format!("Invalid contact sheet JSON: {e}"))?;
    if !parsed.ok {
        return Err(if parsed.error.is_empty() {
            "Contact sheet composition failed".into()
        } else {
            parsed.error
        });
    }

    Ok(ScreenSweepSampleResult {
        ok: completed,
        mode: mode_lower,
        base64: parsed.base64,
        mime_type: if parsed.mime_type.is_empty() {
            "image/jpeg".into()
        } else {
            parsed.mime_type
        },
        image_width: parsed.width,
        image_height: parsed.height,
        cols: parsed.cols,
        rows: parsed.rows,
        samples: entries,
        stopped_early_reason: if !completed {
            Some("cancelled".into())
        } else {
            stopped_early_reason
        },
        elapsed_ms,
    })
}
