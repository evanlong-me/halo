#![allow(unused_imports, dead_code)]
use super::keyboard::parse_modifier_flags;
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
use super::mouse_canvas::*;
use super::mouse_helpers::*;
use super::mouse_math::*;
use super::state::*;

pub fn mouse_action(p: MouseActionPayload) -> Result<MouseActionResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = p;
        return Err("mouse_action is only supported on macOS".into());
    }

    #[cfg(target_os = "macos")]
    {
        if !ffi::is_accessibility_trusted() {
            return Err("Accessibility permission is not granted".into());
        }
        let use_logical_direct = p
            .coordinate_space
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case("logical"))
            || (p.image_width.is_none() && p.logical_width.is_none());

        let (lx, ly, lx2_opt, ly2_opt) = if use_logical_direct {
            // Direct macOS global logical coordinates (supports secondary monitors with negative or >main bounds)
            (p.x, p.y, p.x2, p.y2)
        } else {
            let (main_lw, main_lh) = ffi::main_display_bounds();
            let origin_x = p.logical_origin_x.unwrap_or(0.0);
            let origin_y = p.logical_origin_y.unwrap_or(0.0);
            let lw = p.logical_width.unwrap_or(main_lw);
            let lh = p.logical_height.unwrap_or(main_lh);
            let iw = p.image_width.unwrap_or(lw);
            let ih = p.image_height.unwrap_or(lh);
            let (local_x, local_y) = scale_point(p.x, p.y, iw, ih, lw, lh);
            let (local_x2, local_y2) =
                scale_point(p.x2.unwrap_or(p.x), p.y2.unwrap_or(p.y), iw, ih, lw, lh);
            (
                origin_x + local_x,
                origin_y + local_y,
                Some(origin_x + local_x2),
                Some(origin_y + local_y2),
            )
        };

        let action_t0 = Instant::now();
        let my_gen = INPUT_CANCEL_GEN.load(Ordering::SeqCst);
        let mod_flags = parse_modifier_flags(p.modifiers.as_deref());
        let speed_opt = p.speed.as_deref();
        let (anchor_x, anchor_y) = cursor_daemon::current_anchor_position();
        let glide_ms = compute_glide_duration_ms_with_speed(anchor_x, anchor_y, lx, ly, speed_opt);

        // Pure-vision direct CGEvent dispatch: zero AX element probing, zero window-occlusion
        // interception, zero forced activation loops — trust the vision model's coordinates directly.
        let (target_pid, target_window): (i32, i64) = (0, 0);
        let shape = "arrow";
        let _action_epoch = GuiActionEpochGuard::begin_at(false, lx, ly);
        let _mouse_op_guard = AgentMouseOpGuard::enter();

        let cancelled_result = |cx: f64, cy: f64| -> MouseActionResult {
            MouseActionResult {
                ok: false,
                logical_x: cx,
                logical_y: cy,
                window_app: None,
                window_was_inactive: None,
                activated_before_click: None,
                halo_occluded: None,
                hit_role: None,
                hit_title: None,
                hit_value: None,
                hit_enabled: None,
                hit_selected: None,
                action_ms: Some(action_t0.elapsed().as_millis() as u64),
            }
        };

        // Isolated virtual 120Hz glide rendered in Halo's minimalist white vector aesthetic without
        // disturbing the user's real physical mouse; hover & scroll target the window directly via
        // `CGEventPostToPid` (with window-ID stamping), while click/drag isolate only the atomic press.
        match p.action.as_str() {
            "move" => {
                let lbl = p.label.as_deref().unwrap_or("移动中…");
                let completed = ffi::mouse_move_continuous(
                    anchor_x,
                    anchor_y,
                    lx,
                    ly,
                    glide_ms,
                    target_pid,
                    target_window,
                    |px, py| {
                        let _ = cursor_daemon::send_glide_step(px, py, Some(lbl), Some(shape), false);
                    },
                    |ax, ay| {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "glide_step",
                            Some(ax),
                            Some(ay),
                            Some(lbl),
                            Some(shape),
                            Some(false),
                        );
                    },
                    || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                );
                if !completed {
                    let _ = cursor_daemon::send_with_shape_and_mirror(
                        "status",
                        None,
                        None,
                        None,
                        None,
                        Some(false),
                    );
                    return Ok(cancelled_result(lx, ly));
                }
                // Keep macOS/Chromium video player hover controls & tooltips stably awake across thinking gaps
                ffi::start_hover_keep_alive(lx, ly, 12_000);
            }
            "click" | "double_click" | "triple_click" | "right_click" | "middle_click" => {
                let button = match p.action.as_str() {
                    "right_click" => ffi::MouseButton::Right,
                    "middle_click" => ffi::MouseButton::Middle,
                    _ => ffi::MouseButton::Left,
                };
                let clicks: u32 = match p.action.as_str() {
                    "double_click" => 2,
                    "triple_click" => 3,
                    _ => 1,
                };
                let default_lbl = match p.action.as_str() {
                    "right_click" => "右键",
                    "middle_click" => "中键",
                    "double_click" => "双击",
                    "triple_click" => "三击",
                    _ => "点击",
                };
                let lbl = p.label.as_deref().unwrap_or(default_lbl);
                let click_cmd = if button == ffi::MouseButton::Right {
                    "right_click"
                } else {
                    "click"
                };
                let completed = ffi::mouse_click_with_cb(
                    anchor_x,
                    anchor_y,
                    lx,
                    ly,
                    glide_ms,
                    button,
                    clicks,
                    mod_flags,
                    |px, py| {
                        let _ = cursor_daemon::send_glide_step(px, py, Some(lbl), Some(shape), false);
                    },
                    |_| {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            click_cmd,
                            Some(lx),
                            Some(ly),
                            Some(lbl),
                            Some(shape),
                            Some(false),
                        );
                        let _ = crate::sfx_daemon::play("click");
                    },
                    || {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "glide_step",
                            Some(lx),
                            Some(ly),
                            Some(lbl),
                            Some(shape),
                            Some(false),
                        );
                    },
                    || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                );
                if !completed {
                    return Ok(cancelled_result(lx, ly));
                }
            }
            "drag" | "right_drag" | "sketch" => {
                let right_button = p.action == "right_drag";
                let is_sketch_action = p.action == "sketch";
                let my_soft_gen = INPUT_SOFT_FINISH_GEN.load(Ordering::SeqCst);
                let raw_strokes_logical: Option<Vec<Vec<RawSketchPoint4D>>> =
                    p.strokes.as_ref().map(|strokes| {
                        let (main_lw, main_lh) = ffi::main_display_bounds();
                        let origin_x = p.logical_origin_x.unwrap_or(0.0);
                        let origin_y = p.logical_origin_y.unwrap_or(0.0);
                        let lw = p.logical_width.unwrap_or(main_lw);
                        let lh = p.logical_height.unwrap_or(main_lh);
                        let iw = p.image_width.unwrap_or(lw);
                        let ih = p.image_height.unwrap_or(lh);
                        strokes
                            .iter()
                            .map(|st| {
                                st.iter()
                                    .map(|wp| {
                                        if use_logical_direct {
                                            (wp.x, wp.y, wp.pause_ms, wp.pressure)
                                        } else {
                                            let (sx, sy) = scale_point(wp.x, wp.y, iw, ih, lw, lh);
                                            (origin_x + sx, origin_y + sy, wp.pause_ms, wp.pressure)
                                        }
                                    })
                                    .collect()
                            })
                            .collect()
                    });

                let has_multi_point_strokes = raw_strokes_logical
                    .as_ref()
                    .is_some_and(|st| st.iter().any(|s| !s.is_empty()));

                if is_sketch_action || has_multi_point_strokes {
                    let lbl = p.label.as_deref().unwrap_or("勾勒");
                    let input_strokes = raw_strokes_logical.unwrap_or_else(|| {
                        let lx2 = lx2_opt.unwrap_or(lx);
                        let ly2 = ly2_opt.unwrap_or(ly);
                        vec![vec![(lx, ly, None, None), (lx2, ly2, None, None)]]
                    });
                    let planned = plan_canvas_sketch_strokes_ex(
                        &input_strokes,
                        p.sketch_style.as_deref(),
                        p.sketch_pace.as_deref(),
                        p.sketch_weight.as_deref(),
                        p.stroke_weights.as_deref(),
                        speed_opt,
                    );
                    if planned.is_empty() {
                        return Err("sketch requires at least one non-empty stroke".into());
                    }
                    let final_pt = planned
                        .last()
                        .and_then(|s| s.samples.last())
                        .map(|s| (s.x, s.y))
                        .unwrap_or((lx, ly));
                    let completed = ffi::mouse_sketch_strokes(
                        anchor_x,
                        anchor_y,
                        &planned,
                        speed_opt,
                        right_button,
                        mod_flags,
                        |px, py| {
                            let _ = cursor_daemon::send_glide_step(
                                px,
                                py,
                                Some(lbl),
                                Some("crosshair"),
                                false,
                            );
                        },
                        |sx, sy| {
                            let _ = cursor_daemon::send_with_shape_and_mirror(
                                "drag_start",
                                Some(sx),
                                Some(sy),
                                Some(lbl),
                                Some("crosshair"),
                                Some(false),
                            );
                        },
                        |sx, sy| {
                            let _ = cursor_daemon::send_with_shape_and_mirror(
                                "drag_move",
                                Some(sx),
                                Some(sy),
                                Some(lbl),
                                Some("crosshair"),
                                Some(false),
                            );
                        },
                        |ex, ey| {
                            let _ = cursor_daemon::send_with_shape_and_mirror(
                                "drag_end",
                                Some(ex),
                                Some(ey),
                                Some(lbl),
                                Some("arrow"),
                                Some(false),
                            );
                        },
                        || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                        || INPUT_SOFT_FINISH_GEN.load(Ordering::SeqCst) != my_soft_gen,
                    );
                    if !completed || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                        return Ok(cancelled_result(final_pt.0, final_pt.1));
                    }
                    ffi::start_hover_keep_alive(final_pt.0, final_pt.1, 12_000);
                    return Ok(MouseActionResult {
                        ok: true,
                        logical_x: final_pt.0,
                        logical_y: final_pt.1,
                        window_app: None,
                        window_was_inactive: None,
                        activated_before_click: None,
                        halo_occluded: None,
                        hit_role: None,
                        hit_title: None,
                        hit_value: None,
                        hit_enabled: None,
                        hit_selected: None,
                        action_ms: Some(action_t0.elapsed().as_millis() as u64),
                    });
                }

                let lx2 = lx2_opt.unwrap_or(lx);
                let ly2 = ly2_opt.unwrap_or(ly);
                let lbl = p.label.as_deref().unwrap_or(if right_button { "右键拖拽" } else { "拖拽" });
                let drag_ms = compute_drag_duration_ms(lx, ly, lx2, ly2, speed_opt);
                let preserve_specialized_shape = matches!(
                    shape,
                    "resize_ew" | "resize_ns" | "resize_nwse" | "resize_nesw" | "ibeam" | "crosshair"
                );
                let approach_shape = if preserve_specialized_shape { shape } else { "open_hand" };
                let dragging_shape = if preserve_specialized_shape { shape } else { "closed_hand" };
                let end_shape = if preserve_specialized_shape { shape } else { "open_hand" };

                let completed = ffi::mouse_drag(
                    anchor_x,
                    anchor_y,
                    lx,
                    ly,
                    lx2,
                    ly2,
                    glide_ms,
                    drag_ms,
                    right_button,
                    mod_flags,
                    |px, py| {
                        let _ = cursor_daemon::send_glide_step(
                            px,
                            py,
                            Some(lbl),
                            Some(approach_shape),
                            false,
                        );
                    },
                    |sx, sy| {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "drag_start",
                            Some(sx),
                            Some(sy),
                            Some(lbl),
                            Some(dragging_shape),
                            Some(false),
                        );
                        let _ = crate::sfx_daemon::play("click");
                    },
                    |sx, sy| {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "drag_move",
                            Some(sx),
                            Some(sy),
                            Some(lbl),
                            Some(dragging_shape),
                            Some(false),
                        );
                    },
                    |ex, ey| {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "drag_end",
                            Some(ex),
                            Some(ey),
                            Some(lbl),
                            Some(end_shape),
                            Some(false),
                        );
                    },
                    || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                );
                if !completed || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                    return Ok(cancelled_result(lx2, ly2));
                }
                ffi::start_hover_keep_alive(lx2, ly2, 12_000);
            }
            "scroll" => {
                let dx = p.dx.unwrap_or(0);
                let dy = p.dy.unwrap_or(-240);
                let default_lbl = if dy.abs() >= dx.abs() {
                    if dy <= 0 { "向下滚动" } else { "向上滚动" }
                } else if dx >= 0 {
                    "向左滚动"
                } else {
                    "向右滚动"
                };
                let lbl = p
                    .label
                    .as_deref()
                    .filter(|s| {
                        let t = s.trim();
                        !t.is_empty() && t != "滚动"
                    })
                    .unwrap_or(default_lbl);
                let completed = ffi::mouse_scroll(
                    anchor_x,
                    anchor_y,
                    lx,
                    ly,
                    glide_ms,
                    dx,
                    dy,
                    |px, py| {
                        let _ = cursor_daemon::send_glide_step(px, py, Some(lbl), Some("arrow"), false);
                    },
                    || {
                        let _ = cursor_daemon::send_glide_step(lx, ly, Some(lbl), Some("arrow"), false);
                    },
                    || {
                        let _ = cursor_daemon::send_with_shape_and_mirror(
                            "glide_step",
                            Some(lx),
                            Some(ly),
                            Some(lbl),
                            Some("arrow"),
                            Some(false),
                        );
                    },
                    || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                );
                if !completed || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                    return Ok(cancelled_result(lx, ly));
                }
            }
            other => return Err(format!("Unknown mouse action: {other}")),
        }

        // Track user's physical cursor (restored untouched) for takeover guard accuracy
        let (rx, ry) = ffi::cursor_location();
        record_agent_cursor(rx, ry);

        Ok(MouseActionResult {
            ok: true,
            logical_x: lx,
            logical_y: ly,
            window_app: None,
            window_was_inactive: None,
            activated_before_click: None,
            halo_occluded: None,
            hit_role: None,
            hit_title: None,
            hit_value: None,
            hit_enabled: None,
            hit_selected: None,
            action_ms: Some(action_t0.elapsed().as_millis() as u64),
        })
    }
}

