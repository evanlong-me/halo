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

pub fn screen_sweep_sample(p: ScreenSweepSamplePayload) -> Result<ScreenSweepSampleResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = p;
        return Err("screen_sweep_sample is only supported on macOS".into());
    }

    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            let entries: Vec<ScreenSweepSampleEntry> = if p.mode.eq_ignore_ascii_case("probe") {
                let raw = p.points.unwrap_or_default();
                if raw.is_empty() {
                    vec![ScreenSweepSampleEntry {
                        index: 1,
                        tag: format!("#1 ({},{})", p.from_x.round() as i32, p.from_y.round() as i32),
                        logical_x: p.from_x.round() as i32,
                        logical_y: p.from_y.round() as i32,
                        norm_x: 500,
                        norm_y: 500,
                        cumulative_dx: None,
                        cumulative_dy: None,
                        changed: true,
                    }]
                } else {
                    raw.into_iter()
                        .take(6)
                        .enumerate()
                        .map(|(i, pt)| ScreenSweepSampleEntry {
                            index: i + 1,
                            tag: format!(
                                "#{} {} ({},{})",
                                i + 1,
                                pt.label.unwrap_or_default(),
                                pt.x.round() as i32,
                                pt.y.round() as i32
                            ),
                            logical_x: pt.x.round() as i32,
                            logical_y: pt.y.round() as i32,
                            norm_x: 500,
                            norm_y: 500,
                            cumulative_dx: None,
                            cumulative_dy: None,
                            changed: true,
                        })
                        .collect()
                }
            } else {
                let n = p.samples.unwrap_or(6).clamp(2, 9);
                let pts = plan_sweep_sample_points(
                    p.from_x,
                    p.from_y,
                    p.to_x.unwrap_or(p.from_x),
                    p.to_y.unwrap_or(p.from_y),
                    n,
                );
                pts.iter()
                    .enumerate()
                    .map(|(i, &(x, y))| ScreenSweepSampleEntry {
                        index: i + 1,
                        tag: format!("#{} ({},{})", i + 1, x.round() as i32, y.round() as i32),
                        logical_x: x.round() as i32,
                        logical_y: y.round() as i32,
                        norm_x: 500,
                        norm_y: 500,
                        cumulative_dx: None,
                        cumulative_dy: None,
                        changed: true,
                    })
                    .collect()
            };
            return Ok(ScreenSweepSampleResult {
                ok: true,
                mode: p.mode,
                base64: String::new(),
                mime_type: "image/jpeg".into(),
                image_width: 960,
                image_height: 540,
                cols: 3,
                rows: 2,
                samples: entries,
                stopped_early_reason: None,
                elapsed_ms: 1,
            });
        }

        if !ffi::is_accessibility_trusted() {
            return Err("Accessibility permission is not granted".into());
        }

        // Guard real OS cursor sweeping/probing against false human-takeover triggers.
        let _mouse_op_guard = AgentMouseOpGuard::enter();
        let t0 = Instant::now();
        let my_gen = INPUT_CANCEL_GEN.load(Ordering::SeqCst);
        let (main_lw, main_lh) = ffi::main_display_bounds();
        let origin_x = p.logical_origin_x.unwrap_or(0.0);
        let origin_y = p.logical_origin_y.unwrap_or(0.0);
        let disp_w = p.logical_width.unwrap_or(main_lw).max(1.0);
        let disp_h = p.logical_height.unwrap_or(main_lh).max(1.0);

        let use_logical_direct = p
            .coordinate_space
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case("logical"))
            || (p.image_width.is_none() && p.logical_width.is_none());

        let (lx1, ly1, lx2, ly2) = if use_logical_direct {
            (
                p.from_x,
                p.from_y,
                p.to_x.unwrap_or(p.from_x),
                p.to_y.unwrap_or(p.from_y),
            )
        } else {
            let iw = p.image_width.unwrap_or(disp_w);
            let ih = p.image_height.unwrap_or(disp_h);
            let (s1x, s1y) = scale_point(p.from_x, p.from_y, iw, ih, disp_w, disp_h);
            let (s2x, s2y) = scale_point(
                p.to_x.unwrap_or(p.from_x),
                p.to_y.unwrap_or(p.from_y),
                iw,
                ih,
                disp_w,
                disp_h,
            );
            (
                origin_x + s1x,
                origin_y + s1y,
                origin_x + s2x,
                origin_y + s2y,
            )
        };

        // Reuse the persistent 30fps SCStream at crisp native resolution (zero stream restart!)
        let initial_cap = capture_screen(
            1920,
            true,
            false,
            false,
            Some(0.82),
            true,
            None,
            false,
            false,
            Some(160),
            None,
            false,
        )?;
        let eff_origin_x = if initial_cap.logical_width > 0.0 {
            initial_cap.logical_origin_x
        } else {
            origin_x
        };
        let eff_origin_y = if initial_cap.logical_height > 0.0 {
            initial_cap.logical_origin_y
        } else {
            origin_y
        };
        let eff_disp_w = if initial_cap.logical_width > 0.0 {
            initial_cap.logical_width
        } else {
            disp_w
        };
        let eff_disp_h = if initial_cap.logical_height > 0.0 {
            initial_cap.logical_height
        } else {
            disp_h
        };
        let mut last_hash: u64 = initial_cap.frame_hash.trim().parse::<u64>().unwrap_or(0);

        struct OwnedCgImage(*mut std::ffi::c_void);
        impl Drop for OwnedCgImage {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    unsafe { halo_release_cgimage(self.0) };
                }
            }
        }

        let to_norm = |x: f64, y: f64| -> (i32, i32) {
            let nx = (((x - eff_origin_x) / eff_disp_w) * 1000.0).clamp(0.0, 1000.0).round() as i32;
            let ny = (((y - eff_origin_y) / eff_disp_h) * 1000.0).clamp(0.0, 1000.0).round() as i32;
            (nx, ny)
        };

        let settle_ms = p.settle_ms.unwrap_or(150).clamp(50, 500) as i32;
        let (anchor_x, anchor_y) = cursor_daemon::current_anchor_position();
        let approach_ms = compute_glide_duration_ms_with_speed(anchor_x, anchor_y, lx1, ly1, Some("balanced"));
        let _action_epoch = GuiActionEpochGuard::begin_at(false, lx1, ly1);

        let mut captured_imgs: Vec<OwnedCgImage> = Vec::with_capacity(9);
        let mut captured_labels: Vec<std::ffi::CString> = Vec::with_capacity(9);
        let mut entries: Vec<ScreenSweepSampleEntry> = Vec::with_capacity(9);
        let mut stopped_early_reason: Option<String> = None;

        let mode_lower = p.mode.trim().to_ascii_lowercase();
        let mut final_hover_pt: Option<(f64, f64)> = None;
        let completed = if mode_lower == "probe" {
            let lbl_default = p.label.as_deref().unwrap_or("连贯试探");
            let raw_points = p.points.unwrap_or_default();
            let mut resolved_targets: Vec<(f64, f64, bool, String)> = Vec::with_capacity(raw_points.len().min(6));
            for (idx, pt) in raw_points.into_iter().take(6).enumerate() {
                let (px, py) = if use_logical_direct {
                    (pt.x, pt.y)
                } else {
                    let iw = p.image_width.unwrap_or(disp_w);
                    let ih = p.image_height.unwrap_or(disp_h);
                    let (sx, sy) = scale_point(pt.x, pt.y, iw, ih, disp_w, disp_h);
                    (origin_x + sx, origin_y + sy)
                };
                let should_click = pt
                    .action
                    .as_deref()
                    .is_some_and(|a| a.eq_ignore_ascii_case("click"));
                let pt_label = pt
                    .label
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| format!("点位{}", idx + 1));
                resolved_targets.push((px, py, should_click, pt_label));
            }
            if resolved_targets.is_empty() {
                resolved_targets.push((lx1, ly1, false, lbl_default.to_string()));
            }
            let ffi_targets: Vec<(f64, f64, bool)> = resolved_targets
                .iter()
                .map(|&(x, y, click, _)| (x, y, click))
                .collect();
            let labels_ref: Vec<String> = resolved_targets.iter().map(|t| t.3.clone()).collect();

            ffi::mouse_sweep_probe(
                anchor_x,
                anchor_y,
                &ffi_targets,
                Some("fast"),
                |px, py, idx| {
                    let step_lbl = labels_ref.get(idx).map(|s| s.as_str()).unwrap_or(lbl_default);
                    let _ = cursor_daemon::send_glide_step(px, py, Some(step_lbl), Some("hand"), false);
                },
                |cx, cy, idx| {
                    let step_lbl = labels_ref.get(idx).map(|s| s.as_str()).unwrap_or(lbl_default);
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        "click",
                        Some(cx),
                        Some(cy),
                        Some(step_lbl),
                        Some("hand"),
                        Some(false),
                    );
                    let _ = crate::sfx_daemon::play("click");
                },
                |idx, sx, sy| {
                    let mut new_hash: u64 = 0;
                    let mut changed_i: i32 = 0;
                    let raw = unsafe {
                        halo_stream_grab_fresh_cgimage(last_hash, settle_ms, &raw mut new_hash, &raw mut changed_i)
                    };
                    let changed = changed_i != 0;
                    if new_hash != 0 {
                        last_hash = new_hash;
                    }
                    if !raw.is_null() {
                        let (nx, ny) = to_norm(sx, sy);
                        let pt_name = labels_ref.get(idx).map(|s| s.as_str()).unwrap_or("");
                        let tag = if pt_name.is_empty() {
                            format!("#{} ({},{})", idx + 1, nx, ny)
                        } else {
                            format!("#{} {} ({},{})", idx + 1, pt_name.chars().take(8).collect::<String>(), nx, ny)
                        };
                        if let Ok(cstr) = std::ffi::CString::new(tag.as_str()) {
                            captured_imgs.push(OwnedCgImage(raw));
                            captured_labels.push(cstr);
                            entries.push(ScreenSweepSampleEntry {
                                index: idx + 1,
                                tag,
                                logical_x: sx.round() as i32,
                                logical_y: sy.round() as i32,
                                norm_x: nx,
                                norm_y: ny,
                                cumulative_dx: None,
                                cumulative_dy: None,
                                changed,
                            });
                        } else {
                            unsafe { halo_release_cgimage(raw) };
                        }
                    }
                    true
                },
                |ex, ey| {
                    final_hover_pt = Some((ex, ey));
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        "glide_step",
                        Some(ex),
                        Some(ey),
                        Some(lbl_default),
                        Some("hand"),
                        Some(false),
                    );
                },
                || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
            )
        } else if mode_lower == "scroll" {
            let step_dx = p.dx.unwrap_or(0);
            let step_dy = p.dy.unwrap_or(-420);
            let samples = p.samples.unwrap_or(5).clamp(2, 9);
            let lbl = p.label.as_deref().unwrap_or("连滚浏览");
            let mut unchanged_streak: usize = 0;

            ffi::mouse_sweep_scroll(
                anchor_x,
                anchor_y,
                lx1,
                ly1,
                approach_ms,
                step_dx,
                step_dy,
                samples,
                |px, py| {
                    let _ = cursor_daemon::send_glide_step(px, py, Some(lbl), Some("arrow"), false);
                },
                || {
                    let _ = cursor_daemon::send_glide_step(lx1, ly1, Some(lbl), Some("arrow"), false);
                },
                |idx| {
                    let mut new_hash: u64 = 0;
                    let mut changed_i: i32 = 0;
                    let raw = unsafe {
                        halo_stream_grab_fresh_cgimage(last_hash, settle_ms, &raw mut new_hash, &raw mut changed_i)
                    };
                    let changed = changed_i != 0;
                    if new_hash != 0 {
                        last_hash = new_hash;
                    }
                    if !raw.is_null() {
                        let step_no = idx + 1;
                        let cum_dx = step_dx.saturating_mul(step_no as i32);
                        let cum_dy = step_dy.saturating_mul(step_no as i32);
                        let (nx, ny) = to_norm(lx1, ly1);
                        let tag = format!("#{} dy={}", step_no, cum_dy);
                        if let Ok(cstr) = std::ffi::CString::new(tag.as_str()) {
                            captured_imgs.push(OwnedCgImage(raw));
                            captured_labels.push(cstr);
                            entries.push(ScreenSweepSampleEntry {
                                index: step_no,
                                tag,
                                logical_x: lx1.round() as i32,
                                logical_y: ly1.round() as i32,
                                norm_x: nx,
                                norm_y: ny,
                                cumulative_dx: Some(cum_dx),
                                cumulative_dy: Some(cum_dy),
                                changed,
                            });
                        } else {
                            unsafe { halo_release_cgimage(raw) };
                        }
                    }
                    if changed {
                        unchanged_streak = 0;
                    } else {
                        unchanged_streak += 1;
                        if unchanged_streak >= 2 {
                            stopped_early_reason = Some("reached_scroll_boundary".into());
                            return false;
                        }
                    }
                    true
                },
                || {
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        "glide_step",
                        Some(lx1),
                        Some(ly1),
                        Some(lbl),
                        Some("arrow"),
                        Some(false),
                    );
                },
                || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
            )
        } else {
            let samples = p.samples.unwrap_or(6).clamp(2, 9);
            let hold_button = p.hold_button.unwrap_or(true);
            let wake_hover_ms: u64 = if p.wake_hover.unwrap_or(hold_button) { 160 } else { 0 };
            let pts = plan_sweep_sample_points(lx1, ly1, lx2, ly2, samples);
            let lbl = p.label.as_deref().unwrap_or("扫描进度条");
            let total_dist = (lx2 - lx1).hypot(ly2 - ly1);
            let seg_ms = ((total_dist / (samples.saturating_sub(1).max(1) as f64)) * 0.45)
                .clamp(68.0, 145.0)
                .round() as u64;

            ffi::mouse_sweep_scrub(
                anchor_x,
                anchor_y,
                &pts,
                approach_ms,
                seg_ms,
                hold_button,
                wake_hover_ms,
                |px, py| {
                    let _ = cursor_daemon::send_glide_step(
                        px,
                        py,
                        Some(lbl),
                        Some(if hold_button { "open_hand" } else { "hand" }),
                        false,
                    );
                },
                |sx, sy| {
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        "drag_start",
                        Some(sx),
                        Some(sy),
                        Some(lbl),
                        Some("closed_hand"),
                        Some(false),
                    );
                },
                |px, py| {
                    if hold_button {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "drag_move",
                            Some(px),
                            Some(py),
                            Some(lbl),
                            Some("closed_hand"),
                            Some(false),
                        );
                    } else {
                        let _ = cursor_daemon::send_glide_step(px, py, Some(lbl), Some("hand"), false);
                    }
                },
                |idx, sx, sy| {
                    let mut new_hash: u64 = 0;
                    let mut changed_i: i32 = 0;
                    let raw = unsafe {
                        halo_stream_grab_fresh_cgimage(last_hash, settle_ms, &raw mut new_hash, &raw mut changed_i)
                    };
                    let changed = changed_i != 0;
                    if new_hash != 0 {
                        last_hash = new_hash;
                    }
                    if !raw.is_null() {
                        let (nx, ny) = to_norm(sx, sy);
                        let tag = format!("#{} ({},{})", idx + 1, nx, ny);
                        if let Ok(cstr) = std::ffi::CString::new(tag.as_str()) {
                            captured_imgs.push(OwnedCgImage(raw));
                            captured_labels.push(cstr);
                            entries.push(ScreenSweepSampleEntry {
                                index: idx + 1,
                                tag,
                                logical_x: sx.round() as i32,
                                logical_y: sy.round() as i32,
                                norm_x: nx,
                                norm_y: ny,
                                cumulative_dx: None,
                                cumulative_dy: None,
                                changed,
                            });
                        } else {
                            unsafe { halo_release_cgimage(raw) };
                        }
                    }
                    true
                },
                |ex, ey| {
                    final_hover_pt = Some((ex, ey));
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        if hold_button { "drag_end" } else { "glide_step" },
                        Some(ex),
                        Some(ey),
                        Some(lbl),
                        Some(if hold_button { "open_hand" } else { "hand" }),
                        Some(false),
                    );
                },
                || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
            )
        };

        if completed && let Some((hx, hy)) = final_hover_pt {
            ffi::start_hover_keep_alive(hx, hy, 12_000);
        }
        let (rx, ry) = ffi::cursor_location();
        record_agent_cursor(rx, ry);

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
                elapsed_ms: t0.elapsed().as_millis() as u64,
            });
        }

        let img_ptrs: Vec<*const std::ffi::c_void> =
            captured_imgs.iter().map(|i| i.0 as *const std::ffi::c_void).collect();
        let lbl_ptrs: Vec<*const std::ffi::c_char> =
            captured_labels.iter().map(|s| s.as_ptr()).collect();
        let tile_w = if captured_imgs.len() <= 4 { 560 } else { 480 };
        let sheet_json = take_bridge_string(unsafe {
            halo_compose_contact_sheet_json(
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
            elapsed_ms: t0.elapsed().as_millis() as u64,
        })
    }
}

