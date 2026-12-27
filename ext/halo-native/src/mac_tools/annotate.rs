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
use super::annotate_notes::*;
use super::annotate_plan::*;
use super::bridge::*;
use super::capture::*;
use super::frontmost::*;
use super::mouse_math::*;
use super::state::*;

pub fn annotate_screen(p: AnnotateScreenPayload) -> Result<AnnotateScreenResult, String> {
    let box_w = p.width.unwrap_or(88.0).clamp(24.0, 960.0);
    let box_h = p.height.unwrap_or(44.0).clamp(18.0, 680.0);
    let hold_sec = p.hold_seconds.unwrap_or(8.0).clamp(1.2, 60.0);
    let keep_existing = p.keep_existing.unwrap_or(false);
    let note_text = p
        .text
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let explicit_style = p
        .style
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"));

    // Fast path for clearing all on-screen drawings & notes
    if explicit_style.is_some_and(|s| s.eq_ignore_ascii_case("clear") || s.eq_ignore_ascii_case("erase")) {
        let _ = cursor_daemon::send("clear_circle", None, None, None);
        return Ok(AnnotateScreenResult {
            ok: true,
            logical_x: p.x,
            logical_y: p.y,
            end_x: p.x,
            end_y: p.y,
            style: "clear".to_string(),
            drawn_ms: 0,
            cancelled: false,
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        let resolved = if explicit_style.is_none() && p.points.as_ref().is_some_and(|v| v.len() >= 2) {
            "freehand"
        } else if explicit_style.is_none() && note_text.is_some() && p.to_x.is_none() && p.to_y.is_none() {
            "text"
        } else {
            resolve_annotation_style_native(
                p.style.as_deref(),
                p.x,
                p.y,
                box_w * 0.5 + 14.0,
                box_h * 0.5 + 12.0,
                1440.0,
                900.0,
            )
        };
        return Ok(AnnotateScreenResult {
            ok: true,
            logical_x: p.x,
            logical_y: p.y,
            end_x: p.x,
            end_y: p.y,
            style: resolved.to_string(),
            drawn_ms: 0,
            cancelled: false,
        });
    }

    #[cfg(target_os = "macos")]
    {
        let (main_w, main_h) = ffi::main_display_bounds();
        let origin_x = p.logical_origin_x.unwrap_or(0.0);
        let origin_y = p.logical_origin_y.unwrap_or(0.0);
        let screen_w = p.logical_width.filter(|v| *v > 1.0).unwrap_or(main_w);
        let screen_h = p.logical_height.filter(|v| *v > 1.0).unwrap_or(main_h);
        let rx = (box_w * 0.5 + 14.0).clamp(24.0, 440.0);
        let ry = (box_h * 0.5 + 12.0).clamp(20.0, 300.0);
        let resolved_style = if explicit_style.is_none()
            && p.points.as_ref().is_some_and(|v| v.len() >= 2)
        {
            "freehand"
        } else if explicit_style.is_none()
            && note_text.is_some()
            && p.to_x.is_none()
            && p.to_y.is_none()
            && p.width.is_none()
            && p.height.is_none()
        {
            "text"
        } else {
            resolve_annotation_style_native(
                p.style.as_deref(),
                p.x - origin_x,
                p.y - origin_y,
                rx,
                ry,
                screen_w,
                screen_h,
            )
        };

        if cfg!(test) {
            return Ok(AnnotateScreenResult {
                ok: true,
                logical_x: p.x,
                logical_y: p.y,
                end_x: p.to_x.unwrap_or(p.x),
                end_y: p.to_y.unwrap_or(p.y),
                style: resolved_style.to_string(),
                drawn_ms: 0,
                cancelled: false,
            });
        }

        // Guard real OS cursor gliding during on-screen drawing/writing so the 500ms human-takeover
        // detector never mistakes Halo's own annotation stroke for physical user mouse takeover.
        let _mouse_op_guard = AgentMouseOpGuard::enter();
        let t0 = Instant::now();
        let my_gen = INPUT_CANCEL_GEN.load(Ordering::SeqCst);
        let color_opt = p.color.as_deref();
        let font_size = p.font_size.unwrap_or(18.0).clamp(13.0, 34.0);

        // Pure progressive on-screen text writing mode (`style: "text"`)
        if resolved_style == "text" {
            let write_str = note_text
                .or_else(|| p.label.as_deref().map(str::trim).filter(|s| !s.is_empty()))
                .unwrap_or("这里");
            let max_w = p.width.unwrap_or(380.0);
            let (completed, end_x, end_y) = run_progressive_screen_writing(
                write_str,
                p.x,
                p.y,
                max_w,
                font_size,
                color_opt,
                keep_existing,
                hold_sec,
                p.speed.as_deref(),
                origin_x,
                origin_y,
                screen_w,
                screen_h,
                my_gen,
            );
            let (rx_cur, ry_cur) = ffi::cursor_location();
            record_agent_cursor(rx_cur, ry_cur);
            if !completed || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                return Ok(AnnotateScreenResult {
                    ok: false,
                    logical_x: p.x,
                    logical_y: p.y,
                    end_x,
                    end_y,
                    style: "text".to_string(),
                    drawn_ms: t0.elapsed().as_millis() as u64,
                    cancelled: true,
                });
            }
            return Ok(AnnotateScreenResult {
                ok: true,
                logical_x: p.x,
                logical_y: p.y,
                end_x,
                end_y,
                style: "text".to_string(),
                drawn_ms: t0.elapsed().as_millis() as u64,
                cancelled: false,
            });
        }

        let lbl = p
            .label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let seed = ((p.x * 0.037 + p.y * 0.053) % std::f64::consts::TAU).abs();
        let strokes = plan_annotation_strokes_ex(
            resolved_style,
            p.x,
            p.y,
            p.to_x,
            p.to_y,
            p.points.as_deref(),
            box_w,
            box_h,
            origin_x,
            origin_y,
            screen_w,
            screen_h,
            seed,
        );
        let total_arc: f64 = strokes
            .iter()
            .flat_map(|s| s.windows(2))
            .map(|w| (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1))
            .sum();
        let speed_opt = p.speed.as_deref();
        let draw_ms = compute_annotation_draw_duration_ms(total_arc, speed_opt);
        let is_highlighter = resolved_style == "highlight";

        // Graceful fallback if Accessibility permission is not yet granted:
        // STILL animate stroke-by-stroke progressively on the overlay (NEVER instant pop-in!).
        if !ffi::is_accessibility_trusted() {
            let _ = crate::sfx_daemon::play("point");
            let _ = cursor_daemon::send_annotate_start_ex(
                p.x,
                p.y,
                box_w,
                box_h,
                resolved_style,
                lbl,
                color_opt,
                keep_existing,
                is_highlighter,
                hold_sec,
            );
            let total_pts: usize = strokes.iter().map(Vec::len).sum::<usize>().max(1);
            let sleep_ms = ((draw_ms as f64) / (total_pts as f64)).clamp(4.0, 18.0).round() as u64;
            let mut emitted = 0usize;
            for stroke in &strokes {
                for (idx, &(sx, sy)) in stroke.iter().enumerate() {
                    if INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                        return Ok(AnnotateScreenResult {
                            ok: false,
                            logical_x: p.x,
                            logical_y: p.y,
                            end_x: sx,
                            end_y: sy,
                            style: resolved_style.to_string(),
                            drawn_ms: t0.elapsed().as_millis() as u64,
                            cancelled: true,
                        });
                    }
                    emitted += 1;
                    let prog = (emitted as f64) / (total_pts as f64);
                    let _ = cursor_daemon::send_annotate_point(sx, sy, idx == 0, prog);
                    std::thread::sleep(Duration::from_millis(sleep_ms));
                }
            }
            let _ = cursor_daemon::send_annotate_finish(hold_sec, lbl);
            if let Some(write_str) = note_text {
                let note_x = p.x + rx + 18.0;
                let note_y = (p.y - 24.0).max(origin_y + 16.0);
                let _ = run_progressive_screen_writing(
                    write_str,
                    note_x,
                    note_y,
                    340.0,
                    font_size,
                    color_opt,
                    true,
                    hold_sec,
                    speed_opt,
                    origin_x,
                    origin_y,
                    screen_w,
                    screen_h,
                    my_gen,
                );
            }
            return Ok(AnnotateScreenResult {
                ok: true,
                logical_x: p.x,
                logical_y: p.y,
                end_x: p.to_x.unwrap_or(p.x),
                end_y: p.to_y.unwrap_or(p.y),
                style: resolved_style.to_string(),
                drawn_ms: t0.elapsed().as_millis() as u64,
                cancelled: false,
            });
        }

        let (anchor_x, anchor_y) = cursor_daemon::current_anchor_position();
        let (start_x, start_y) = strokes
            .first()
            .and_then(|s| s.first().copied())
            .unwrap_or((p.x, p.y));
        let approach_ms =
            compute_glide_duration_ms_with_speed(anchor_x, anchor_y, start_x, start_y, speed_opt);

        let (completed, end_x, end_y) = ffi::mouse_trace_annotation_strokes(
            anchor_x,
            anchor_y,
            &strokes,
            approach_ms,
            draw_ms,
            |px, py| {
                let _ = cursor_daemon::send_glide_step(px, py, lbl, Some("arrow"), false);
            },
            || {
                let _ = crate::sfx_daemon::play("point");
                let _ = cursor_daemon::send_annotate_start_ex(
                    p.x,
                    p.y,
                    box_w,
                    box_h,
                    resolved_style,
                    lbl,
                    color_opt,
                    keep_existing,
                    is_highlighter,
                    hold_sec,
                );
            },
            |px, py, new_stroke, progress| {
                let _ = cursor_daemon::send_annotate_point(px, py, new_stroke, progress);
            },
            || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
        );

        let (mut final_x, mut final_y) = ffi::cursor_location();
        record_agent_cursor(final_x, final_y);

        if !completed || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
            if !keep_existing {
                let _ = cursor_daemon::send("clear_circle", None, None, None);
            }
            return Ok(AnnotateScreenResult {
                ok: false,
                logical_x: p.x,
                logical_y: p.y,
                end_x,
                end_y,
                style: resolved_style.to_string(),
                drawn_ms: t0.elapsed().as_millis() as u64,
                cancelled: true,
            });
        }

        let _ = cursor_daemon::send_annotate_finish(hold_sec, lbl);

        // If caller ALSO supplied multi-line `text` alongside a shape, progressively write the note
        // right next to the drawn shape while preserving the stroke (`keep_existing = true`)!
        if let Some(write_str) = note_text {
            let preferred_x = if p.x + rx + 360.0 < origin_x + screen_w {
                p.x + rx + 18.0
            } else {
                (p.x - rx - 340.0).max(origin_x + 18.0)
            };
            let preferred_y = (p.y - 24.0).max(origin_y + 18.0);
            let (note_ok, nx, ny) = run_progressive_screen_writing(
                write_str,
                preferred_x,
                preferred_y,
                340.0,
                font_size,
                color_opt,
                true,
                hold_sec,
                speed_opt,
                origin_x,
                origin_y,
                screen_w,
                screen_h,
                my_gen,
            );
            final_x = nx;
            final_y = ny;
            record_agent_cursor(final_x, final_y);
            if !note_ok {
                return Ok(AnnotateScreenResult {
                    ok: false,
                    logical_x: p.x,
                    logical_y: p.y,
                    end_x: final_x,
                    end_y: final_y,
                    style: resolved_style.to_string(),
                    drawn_ms: t0.elapsed().as_millis() as u64,
                    cancelled: true,
                });
            }
        }

        Ok(AnnotateScreenResult {
            ok: true,
            logical_x: p.x,
            logical_y: p.y,
            end_x: final_x,
            end_y: final_y,
            style: resolved_style.to_string(),
            drawn_ms: t0.elapsed().as_millis() as u64,
            cancelled: false,
        })
    }
}

