use std::cell::RefCell;
use std::f64::consts::PI;
use std::rc::Rc;

use objc2_core_foundation::CGPoint;

use crate::cg::{is_system_dark_mode, rect_zero};
use crate::controller::core::AppState;
use crate::notes::advance_one_scalar_u16;
use crate::types::{
    ANNOTATION_FADE_DURATION, CLICK_PRESS_DURATION, CirclePhase, DRAG_TRAIL_FADE_DURATION,
    RippleStyle, SCROLL_EFFECT_DURATION, VisualMode, ease_in_out_cubic, ease_in_out_natural,
    lerp_f, now_ref_sec,
};

impl AppState {
    pub fn on_tick(state_rc: &Rc<RefCell<Self>>) {
        let mut st = state_rc.borrow_mut();
        let now = now_ref_sec();
        let mut dt = now - st.last_tick_time;
        st.last_tick_time = now;
        dt = dt.clamp(0.001, 0.033);

        if now - st.last_theme_check_time >= 0.5 {
            st.last_theme_check_time = now;
            st.target_dark_mix = if is_system_dark_mode(st.mtm) { 1.0 } else { 0.0 };
            st.cached_primary_h = st.primary_screen_height();
        }

        let had_annotation = st.overlay.has_any_annotation_content();
        st.update_note_hover_pause(now, dt);
        let lifecycle_changed = st.overlay.advance_committed_lifecycles(now);
        let has_trail = st.overlay.prune_trail(now);
        let overlay_active = st.circle_phase != CirclePhase::None
            || st.overlay.has_any_annotation_content()
            || st.overlay.drag_alpha > 0.005
            || st.is_dragging
            || has_trail;

        if !st.window.isVisible() && !st.desired_visible && !st.returning_home && !overlay_active {
            st.cur_dark_mix = st.target_dark_mix;
            st.hud.dark_mix = st.cur_dark_mix;
            st.overlay.dark_mix = st.cur_dark_mix;
            if st.circle_window.isVisible() {
                st.overlay.last_painted_dirty_rect = rect_zero();
                st.circle_view.setNeedsDisplay(true);
                st.circle_window.orderOut(None);
            }
            st.pause_anim_timer();
            return;
        }

        let mut needs_redraw = false;
        let mut needs_circle_redraw = has_trail || lifecycle_changed;

        let d_theme = st.target_dark_mix - st.cur_dark_mix;
        if d_theme.abs() > 0.003 {
            let k = 1.0 - (-dt * 8.5).exp();
            st.cur_dark_mix += d_theme * k;
            st.hud.dark_mix = st.cur_dark_mix;
            st.overlay.dark_mix = st.cur_dark_mix;
            needs_redraw = true;
            needs_circle_redraw = true;
        } else if st.cur_dark_mix != st.target_dark_mix {
            st.cur_dark_mix = st.target_dark_mix;
            st.hud.dark_mix = st.cur_dark_mix;
            st.overlay.dark_mix = st.cur_dark_mix;
            needs_redraw = true;
            needs_circle_redraw = true;
        }

        let d_lvl = st.target_audio_level - st.cur_audio_level;
        if d_lvl.abs() > 0.004 {
            st.cur_audio_level += d_lvl * (dt * 18.0).min(1.0);
            st.hud.audio_level = st.cur_audio_level;
        }

        if !st.is_dragging && st.drag_fade_start_time > 0.0 {
            let df = now - st.drag_fade_start_time;
            let t = (df / DRAG_TRAIL_FADE_DURATION).clamp(0.0, 1.0);
            st.overlay.drag_alpha = (1.0 - t).powf(1.5);
            needs_circle_redraw = true;
            if t >= 1.0 {
                st.drag_fade_start_time = 0.0;
                st.overlay.drag_alpha = 0.0;
            }
        }

        if st.desired_visible {
            st.sync_follow_mouse_immediately();
        }

        // 1A. Annotation & progressive text note state machine
        if st.circle_phase == CirclePhase::Draw {
            let auto_idx = st
                .overlay
                .screen_notes
                .iter()
                .position(|n| n.writing_active && n.auto_animate);
            if let Some(idx) = auto_idx {
                st.overlay.breath_phase = now * 3.0;
                st.overlay.stroke_alpha = 1.0;
                let step_due = now - st.overlay.screen_notes[idx].last_auto_step_time >= 0.018;
                if step_due {
                    st.overlay.screen_notes[idx].last_auto_step_time = now;
                    let total_u16 = st.overlay.screen_notes[idx].full_text.encode_utf16().count();
                    let cur_u16 = st.overlay.screen_notes[idx].visible_len_u16;
                    if cur_u16 < total_u16 {
                        let step_scalars = if total_u16 > 80 {
                            3
                        } else if total_u16 > 36 {
                            2
                        } else {
                            1
                        };
                        let mut next_u16 = cur_u16;
                        for _ in 0..step_scalars {
                            if next_u16 >= total_u16 {
                                break;
                            }
                            next_u16 = advance_one_scalar_u16(
                                &st.overlay.screen_notes[idx].full_text,
                                next_u16,
                            );
                        }
                        st.overlay.screen_notes[idx].visible_len_u16 = next_u16;
                        needs_circle_redraw = true;
                    } else {
                        let hold = st.circle_hold_sec.max(1.5);
                        let fade_start = st.overlay.next_fifo_fade_start(now, hold);
                        let n = &mut st.overlay.screen_notes[idx];
                        n.writing_active = false;
                        n.auto_animate = false;
                        n.finished_at = now;
                        n.hold_seconds = hold;
                        n.fade_start_time = fade_start;
                        n.fade_duration = ANNOTATION_FADE_DURATION;
                        n.current_alpha = 1.0;
                        n.fade_offset_y = 0.0;
                        st.sync_all_note_batch_hold(now, hold);
                        st.circle_phase = CirclePhase::None;
                        needs_circle_redraw = true;
                    }
                }
            } else if st.overlay.use_live_trace {
                st.overlay.breath_phase = now * 3.0;
                if now - st.circle_phase_start >= 12.0 {
                    let hold = st.circle_hold_sec.max(1.5);
                    let fade_start = st.overlay.next_fifo_fade_start(now, hold);
                    for n in &mut st.overlay.screen_notes {
                        if n.writing_active {
                            n.visible_len_u16 = n.full_text.encode_utf16().count();
                            n.writing_active = false;
                            n.auto_animate = false;
                            n.finished_at = now;
                            n.hold_seconds = hold;
                            n.fade_start_time = fade_start;
                            n.fade_duration = ANNOTATION_FADE_DURATION;
                            n.current_alpha = 1.0;
                            n.fade_offset_y = 0.0;
                        }
                    }
                    if st.overlay.has_live_trace() {
                        st.overlay.commit_current_live_trace(now, hold);
                    }
                    st.overlay.drawing_live = false;
                    st.circle_phase = CirclePhase::None;
                    needs_circle_redraw = true;
                }
            } else {
                let lin = ((now - st.circle_phase_start) / 0.36).clamp(0.0, 1.0);
                let eased = ease_in_out_natural(lin);
                st.overlay.draw_progress = eased;
                st.overlay.stroke_alpha = 1.0;
                st.overlay.breath_phase = now * 3.0;
                let hint_in = if eased > 0.55 {
                    ((eased - 0.55) / 0.45).min(1.0)
                } else {
                    0.0
                };
                st.overlay.hint_alpha = hint_in * hint_in * (3.0 - 2.0 * hint_in);
                st.overlay.hint_offset_y = (1.0 - st.overlay.hint_alpha) * 4.0;
                needs_circle_redraw = true;
                if lin >= 1.0 {
                    st.overlay.draw_progress = 1.0;
                    st.overlay.hint_alpha = 1.0;
                    st.overlay.hint_offset_y = 0.0;
                    let hold = st.circle_hold_sec;
                    st.overlay.commit_current_live_trace(now, hold);
                    st.circle_phase = CirclePhase::None;
                }
            }
        }

        st.sync_glass_note_panels(now, dt);

        if !st.overlay.committed_strokes.is_empty() {
            if lifecycle_changed || (now - st.last_circle_breath_redraw_time >= 0.033) {
                st.last_circle_breath_redraw_time = now;
                st.overlay.breath_phase = now * 2.8;
                needs_circle_redraw = true;
            }
        } else if had_annotation
            && !st.overlay.has_any_annotation_content()
            && st.circle_phase == CirclePhase::None
        {
            st.overlay.stroke_alpha = 0.0;
            st.overlay.hint_alpha = 0.0;
            st.overlay.hint_offset_y = 0.0;
            needs_circle_redraw = true;
            if st.desired_visible
                && !st.returning_home
                && st.detached_for_task
                && st.last_active_command_time <= st.circle_command_time + 0.05
            {
                st.start_return_home(now);
            }
        }

        // 1B. Motion
        if st.returning_home {
            let lin = ((now - st.return_start_time) / st.return_duration.max(0.14)).clamp(0.0, 1.0);
            let t = ease_in_out_cubic(lin);
            let omt = 1.0 - t;
            let live_mouse = st.current_mouse_in_cg_coords();
            let ctrl = CGPoint::new(
                (st.return_start.x + live_mouse.x) * 0.5,
                (st.return_start.y + live_mouse.y) * 0.5 - st.return_arc_h,
            );
            st.cur_x = omt * omt * st.return_start.x + 2.0 * omt * t * ctrl.x + t * t * live_mouse.x;
            st.cur_y = omt * omt * st.return_start.y + 2.0 * omt * t * ctrl.y + t * t * live_mouse.y;
            st.update_window_frame();
            if lin < 0.85 {
                let pt = CGPoint::new(st.cur_x, st.cur_y);
                st.overlay.append_trail_point(pt, now);
                needs_circle_redraw = true;
            }
            let tan_x = 2.0 * omt * (ctrl.x - st.return_start.x) + 2.0 * t * (live_mouse.x - ctrl.x);
            let bank_decay = 1.0 - ((lin - 0.65) / 0.35).max(0.0);
            st.hud.use_absolute_angle = false;
            st.hud.tilt_angle_deg = (tan_x * 0.014).clamp(-8.5, 8.5) * bank_decay;
            st.hud.flight_scale = 1.0 + (lin * PI).sin() * 0.05;
            st.hud.label_alpha = (1.0 - lin * 3.0).max(0.0);
            let merge_t = if lin > 0.72 { (lin - 0.72) / 0.28 } else { 0.0 };
            let merge_ease = merge_t * merge_t * (3.0 - 2.0 * merge_t);
            st.pop_scale = lerp_f(1.0, 0.84, merge_ease);
            st.pop_offset_y = 0.0;
            st.cur_alpha = 1.0 - merge_ease;
            st.window.setAlphaValue(st.cur_alpha);
            st.hud.pop_scale = st.pop_scale;
            st.hud.pop_offset_y = 0.0;
            needs_redraw = true;
            if lin >= 1.0 {
                st.finish_hide_and_reset();
            }
        } else if st.circle_phase != CirclePhase::Draw && st.bezier_active {
            let lin = ((now - st.bezier_start_time) / st.bezier_duration.max(0.06)).clamp(0.0, 1.0);
            let t = ease_in_out_natural(lin);
            let omt = 1.0 - t;
            st.cur_x = omt * omt * st.bezier_start.x + 2.0 * omt * t * st.bezier_control.x + t * t * st.bezier_end.x;
            st.cur_y = omt * omt * st.bezier_start.y + 2.0 * omt * t * st.bezier_control.y + t * t * st.bezier_end.y;
            st.update_window_frame();
            let pt = CGPoint::new(st.cur_x, st.cur_y);
            st.overlay.append_trail_point(pt, now);
            needs_circle_redraw = true;
            let tan_x = 2.0 * omt * (st.bezier_control.x - st.bezier_start.x) + 2.0 * t * (st.bezier_end.x - st.bezier_control.x);
            let tan_y = 2.0 * omt * (st.bezier_control.y - st.bezier_start.y) + 2.0 * t * (st.bezier_end.y - st.bezier_control.y);
            if st.bezier_rocket_mode {
                st.hud.use_absolute_angle = true;
                st.hud.tilt_angle_deg = tan_y.atan2(tan_x) * (180.0 / PI) + 90.0;
                st.hud.flight_scale = 1.0 + (lin * PI).sin() * 0.20;
            } else {
                st.hud.use_absolute_angle = false;
                st.hud.tilt_angle_deg = (tan_x * 0.015).clamp(-8.5, 8.5);
                st.hud.flight_scale = 1.0 + (lin * PI).sin() * 0.075;
            }
            needs_redraw = true;
            if lin >= 1.0 {
                st.bezier_active = false;
                st.cur_x = st.bezier_end.x;
                st.cur_y = st.bezier_end.y;
                st.target_x = st.bezier_end.x;
                st.target_y = st.bezier_end.y;
                st.vel_x = 0.0;
                st.vel_y = 0.0;
                st.hud.use_absolute_angle = false;
                st.hud.tilt_angle_deg = 0.0;
                st.hud.flight_scale = 1.0;
                st.update_window_frame();
                if let Some(shape) = st.pending_arrival_shape.take() {
                    if !shape.is_empty() {
                        st.hud.cursor_shape = shape;
                        needs_redraw = true;
                    }
                }
                if let Some(act) = st.pending_arrival_action.take() {
                    match act.as_str() {
                        "click" => {
                            st.click_start_time = now;
                            st.hud.trigger_ripple(now, RippleStyle::Left);
                            needs_redraw = true;
                        }
                        "right_click" => {
                            st.click_start_time = now;
                            st.hud.trigger_ripple(now, RippleStyle::Right);
                            needs_redraw = true;
                        }
                        "scroll" => {
                            st.hud.scroll_start_time = now;
                            st.hud.scroll_duration = if st.pending_scroll_duration > 0.0 {
                                st.pending_scroll_duration
                            } else {
                                SCROLL_EFFECT_DURATION
                            };
                            st.hud.scroll_dx = st.pending_scroll_dx;
                            st.hud.scroll_dy = st.pending_scroll_dy;
                            needs_redraw = true;
                        }
                        _ => {}
                    }
                }
                if st.circle_phase == CirclePhase::Swoop {
                    st.circle_phase = CirclePhase::Draw;
                    st.circle_phase_start = now;
                    st.overlay.center_cg = st.circle_center;
                    st.overlay.rx = st.circle_rx;
                    st.overlay.ry = st.circle_ry;
                    st.overlay.draw_progress = 0.01;
                    st.overlay.stroke_alpha = 1.0;
                    st.circle_window.orderFrontRegardless();
                    st.window.orderFrontRegardless();
                    needs_circle_redraw = true;
                }
            }
        } else if st.circle_phase != CirclePhase::Draw && !st.follow_mouse {
            let dx = st.target_x - st.cur_x;
            let dy = st.target_y - st.cur_y;
            if dx.abs() > 0.12 || dy.abs() > 0.12 || st.vel_x.abs() > 1.0 || st.vel_y.abs() > 1.0 {
                let omega = if st.is_dragging { 90.0 } else { 28.0 };
                let ax = omega * omega * dx - 2.0 * omega * st.vel_x;
                let ay = omega * omega * dy - 2.0 * omega * st.vel_y;
                st.vel_x += ax * dt;
                st.vel_y += ay * dt;
                st.cur_x += st.vel_x * dt;
                st.cur_y += st.vel_y * dt;
                st.update_window_frame();
                if st.is_dragging {
                    st.overlay.drag_end_cg = CGPoint::new(st.cur_x, st.cur_y);
                    needs_circle_redraw = true;
                }
            } else if dx != 0.0 || dy != 0.0 {
                st.cur_x = st.target_x;
                st.cur_y = st.target_y;
                st.vel_x = 0.0;
                st.vel_y = 0.0;
                st.update_window_frame();
                if st.is_dragging {
                    st.overlay.drag_end_cg = CGPoint::new(st.cur_x, st.cur_y);
                    needs_circle_redraw = true;
                }
            }
            let target_tilt = (st.vel_x * 0.0045).clamp(-6.5, 6.5);
            if (target_tilt - st.tilt_deg).abs() > 0.04 {
                st.tilt_deg += (target_tilt - st.tilt_deg) * (dt * 16.0).min(1.0);
                st.hud.use_absolute_angle = false;
                st.hud.tilt_angle_deg = st.tilt_deg;
                needs_redraw = true;
            }
        }

        // 2. Pop-in vs calm dissolve
        if !st.returning_home {
            if st.desired_visible {
                if !st.window.isVisible() {
                    st.window.orderFrontRegardless();
                }
                let a_scale = 440.0 * (1.0 - st.pop_scale) - 24.0 * st.pop_vel;
                st.pop_vel += a_scale * dt;
                st.pop_scale += st.pop_vel * dt;
                let a_off = 380.0 * (0.0 - st.pop_offset_y) - 24.0 * st.pop_offset_vel;
                st.pop_offset_vel += a_off * dt;
                st.pop_offset_y += st.pop_offset_vel * dt;
                if st.cur_alpha < 1.0 {
                    st.cur_alpha = (st.cur_alpha + dt * 7.5).min(1.0);
                    st.window.setAlphaValue(st.cur_alpha);
                    st.hud.label_alpha = st.cur_alpha;
                    needs_redraw = true;
                } else if st.hud.label_alpha < 1.0 {
                    st.hud.label_alpha = (st.hud.label_alpha + dt * 8.0).min(1.0);
                    needs_redraw = true;
                }
                if (1.0 - st.pop_scale).abs() > 0.002
                    || st.pop_vel.abs() > 0.01
                    || st.pop_offset_y.abs() > 0.05
                {
                    st.hud.pop_scale = st.pop_scale;
                    st.hud.pop_offset_y = st.pop_offset_y;
                    needs_redraw = true;
                } else if st.pop_scale != 1.0 || st.pop_offset_y != 0.0 {
                    st.pop_scale = 1.0;
                    st.pop_vel = 0.0;
                    st.pop_offset_y = 0.0;
                    st.pop_offset_vel = 0.0;
                    st.hud.pop_scale = 1.0;
                    st.hud.pop_offset_y = 0.0;
                    needs_redraw = true;
                }
            } else {
                let t = ((now - st.hide_start_time) / 0.34).clamp(0.0, 1.0);
                if t < 1.0 {
                    let ease = t * t * (3.0 - 2.0 * t);
                    st.pop_scale = lerp_f(1.0, 0.90, ease);
                    st.pop_offset_y = 0.0;
                    st.cur_alpha = 1.0 - ease;
                    st.window.setAlphaValue(st.cur_alpha);
                    st.hud.pop_scale = st.pop_scale;
                    st.hud.pop_offset_y = 0.0;
                    st.hud.label_alpha = (1.0 - ease * 1.25).max(0.0);
                    needs_redraw = true;
                } else {
                    st.finish_hide_and_reset();
                }
            }
        }

        // 3. Click tactile press rebound
        if st.is_dragging {
            let target_cs = 0.84;
            if (st.hud.click_scale - target_cs).abs() > 0.003 {
                st.hud.click_scale += (target_cs - st.hud.click_scale) * (dt * 22.0).min(1.0);
                needs_redraw = true;
            }
        } else if st.click_start_time > 0.0 {
            let elapsed = now - st.click_start_time;
            if elapsed < CLICK_PRESS_DURATION {
                let t = elapsed / CLICK_PRESS_DURATION;
                let cs = if t < 0.30 {
                    1.0 - 0.24 * ((t / 0.30) * PI * 0.5).sin()
                } else {
                    let u = (t - 0.30) / 0.70;
                    0.76 + 0.24 * (1.0 - (1.0 - u).powi(2)) + 0.06 * (u * PI).sin()
                };
                st.hud.click_scale = cs;
                needs_redraw = true;
            } else {
                st.click_start_time = 0.0;
                st.hud.click_scale = 1.0;
                needs_redraw = true;
            }
        }

        if st.hud.has_active_ripples(now) {
            needs_redraw = true;
        }
        let scroll_active = st.hud.has_active_scroll(now);
        if scroll_active {
            needs_redraw = true;
        }
        if st.hud.typing_pulse_time > 0.0 && (now - st.hud.typing_pulse_time) < 0.18 {
            needs_redraw = true;
        }
        if st.desired_visible && !st.returning_home && st.cur_alpha > 0.05 {
            let has_ellipsis = !st.hud.typing_active
                && !st.hud.hotkey_active
                && !scroll_active
                && (matches!(st.hud.visual_mode, VisualMode::Spinner | VisualMode::Waveform)
                    || st.hud.status_label.ends_with('…')
                    || st.hud.status_label.ends_with("...")
                    || st.hud.status_label.ends_with('中'));
            if (st.hud.typing_active || has_ellipsis) && (now - st.last_idle_redraw_time >= 0.024) {
                st.last_idle_redraw_time = now;
                needs_redraw = true;
            }
        }

        if needs_redraw {
            st.cursor_view.setNeedsDisplay(true);
        }
        if needs_circle_redraw {
            st.invalidate_circle_overlay_dirty_rect();
            if !st.circle_window.isVisible() {
                st.circle_window.orderFrontRegardless();
                if st.window.isVisible() {
                    st.window.orderFrontRegardless();
                }
            }
        } else if st.circle_window.isVisible() && !overlay_active {
            st.overlay.last_painted_dirty_rect = rect_zero();
            st.circle_window.orderOut(None);
        }
    }
}
