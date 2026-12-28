use std::cell::RefCell;
use std::f64::consts::TAU;
use std::rc::Rc;

use objc2_core_foundation::CGPoint;

use crate::cg::{detect_active_ime_tag, is_system_dark_mode, rect_zero};
use crate::controller::core::AppState;
use crate::geometry::resolve_annotation_style;
use crate::types::{
    CirclePhase, RippleStyle, SCROLL_EFFECT_DURATION, VisualMode, WireCmd, now_ref_sec,
};

impl AppState {
    pub fn apply_visual_mode(&mut self, mode: &str) {
        match mode {
            "waveform" => self.hud.visual_mode = VisualMode::Waveform,
            "spinner" => self.hud.visual_mode = VisualMode::Spinner,
            "live" => self.hud.visual_mode = VisualMode::Live,
            "pointer" => self.hud.visual_mode = VisualMode::Pointer,
            _ => {}
        }
    }

    pub fn handle_payload(state_rc: &Rc<RefCell<Self>>, payload: &WireCmd) {
        let now = now_ref_sec();
        let cmd = payload.cmd.as_str();
        if cmd == "set_fps" {
            if let Some(fps) = payload.fps {
                state_rc.borrow_mut().update_target_fps(fps);
            }
            return;
        }
        if Self::handle_annotation_command(state_rc, payload, now) {
            return;
        }

        let mut st = state_rc.borrow_mut();
        if cmd == "clear_all" {
            st.clear_circle_overlay();
            st.start_dissolve_hide(now, false);
            if st.window.isVisible() {
                st.ensure_anim_timer_running();
            }
            return;
        }
        if cmd == "hide" {
            st.start_dissolve_hide(now, true);
            if st.window.isVisible() || st.cur_alpha > 0.001 {
                st.ensure_anim_timer_running();
            }
            return;
        }

        let mut force_follow = payload.force_follow;
        let is_passive_audio = cmd == "audio_level"
            || (cmd == "mode"
                && payload.label.is_none()
                && payload.x.is_none()
                && payload.y.is_none()
                && payload.level.is_some()
                && !force_follow.unwrap_or(false));
        if is_passive_audio {
            if let Some(lvl) = payload.level {
                st.target_audio_level = lvl.clamp(0.0, 1.0);
            }
            return;
        }

        let hard_gesture = matches!(st.circle_phase, CirclePhase::Swoop | CirclePhase::Draw)
            || st.is_dragging
            || (now - st.last_glide_step_time) < 0.18;
        if hard_gesture && matches!(cmd, "status" | "mode") {
            let mut changed = false;
            if let Some(lvl) = payload.level {
                st.target_audio_level = lvl.clamp(0.0, 1.0);
            }
            if let Some(ref badge) = payload.badge {
                if st.hud.status_badge != *badge {
                    st.hud.status_badge = badge.clone();
                    changed = true;
                }
            }
            if let Some(ref label) = payload.label {
                if st.hud.status_label != *label {
                    st.hud.status_label = label.clone();
                    st.hud.typing_active = false;
                    st.hud.hotkey_active = false;
                    changed = true;
                }
            }
            if let Some(ref mode) = payload.mode {
                if !st.is_dragging {
                    st.apply_visual_mode(mode);
                    changed = true;
                }
            }
            if changed {
                st.cursor_view.setNeedsDisplay(true);
                st.ensure_anim_timer_running();
            }
            return;
        }

        if st.hud.has_active_scroll(now) && force_follow.unwrap_or(false) {
            force_follow = Some(false);
        }
        let _ = force_follow;

        let was_returning = st.returning_home;
        if was_returning {
            st.returning_home = false;
            st.pop_scale = 1.0;
            st.pop_offset_y = 0.0;
            st.cur_alpha = 1.0;
            st.window.setAlphaValue(1.0);
            st.hud.pop_scale = 1.0;
            st.hud.pop_offset_y = 0.0;
            st.hud.label_alpha = 1.0;
        }
        let was_hidden = !was_returning && !st.desired_visible && st.cur_alpha < 0.05;

        let is_spatial = matches!(
            cmd,
            "move"
                | "glide_step"
                | "click"
                | "right_click"
                | "drag_start"
                | "drag_move"
                | "drag_end"
                | "scroll"
                | "point"
                | "circle"
        );
        if is_spatial {
            st.detached_for_task = true;
        }
        if !matches!(cmd, "circle" | "point") {
            st.last_active_command_time = now;
        }
        if let Some(mirror) = payload.mirror_system_cursor {
            st.mirror_system_cursor = mirror;
            st.hud.mirror_system_cursor = mirror;
        }

        let prev_typing = st.hud.typing_active;
        let prev_hotkey = st.hud.hotkey_active;
        let prev_label = st.hud.status_label.clone();

        if cmd == "typing" {
            st.hud.typing_active = true;
            st.hud.hotkey_active = false;
            st.mirror_system_cursor = false;
            st.hud.mirror_system_cursor = false;
            st.hud.ime_label = payload
                .ime
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(detect_active_ime_tag)
                .unwrap_or_default();
            if st.bezier_active {
                st.pending_arrival_shape = Some("ibeam".to_string());
            } else {
                st.hud.cursor_shape = "ibeam".to_string();
            }
        } else if cmd == "hotkey" {
            st.hud.typing_active = false;
            st.hud.hotkey_active = true;
            st.hud.ime_label.clear();
            if let Some(ref shape) = payload.shape {
                if !shape.is_empty() {
                    st.hud.cursor_shape = shape.clone();
                }
            }
        } else {
            if is_spatial || payload.label.is_some() || payload.mode.is_some() {
                st.hud.typing_active = false;
                st.hud.hotkey_active = false;
                st.hud.ime_label.clear();
            }
            if matches!(cmd, "circle" | "point") {
                st.mirror_system_cursor = false;
                st.hud.mirror_system_cursor = false;
                st.hud.cursor_shape = "arrow".to_string();
                st.pending_arrival_shape = None;
                st.pending_arrival_action = None;
            } else if cmd == "drag_end" {
                st.hud.cursor_shape = payload
                    .shape
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("arrow")
                    .to_string();
                st.pending_arrival_shape = None;
                st.pending_arrival_action = None;
            } else if matches!(cmd, "drag_start" | "drag_move") {
                st.hud.cursor_shape = payload
                    .shape
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("closed_hand")
                    .to_string();
                st.pending_arrival_shape = None;
            } else if cmd == "glide_step" {
                if let Some(ref shape) = payload.shape {
                    if !shape.is_empty() {
                        st.hud.cursor_shape = shape.clone();
                    }
                }
                st.pending_arrival_shape = None;
            } else if matches!(cmd, "status" | "mode") {
                if let Some(ref shape) = payload.shape {
                    if !shape.is_empty() {
                        st.hud.cursor_shape = shape.clone();
                    }
                }
            }
        }

        if let Some(lvl) = payload.level {
            st.target_audio_level = lvl.clamp(0.0, 1.0);
        }
        if let Some(ref mode) = payload.mode {
            st.apply_visual_mode(mode);
        } else if is_spatial || matches!(cmd, "typing" | "hotkey") {
            st.hud.visual_mode = VisualMode::Pointer;
        }

        st.detached_for_task = false;
        st.follow_mouse = true;
        st.bezier_active = false;
        st.returning_home = false;
        st.mirror_system_cursor = false;
        st.hud.mirror_system_cursor = false;
        st.hud.following_real_cursor = true;

        let is_circle_guide =
            matches!(cmd, "circle" | "point") && payload.x.is_some() && payload.y.is_some();
        if is_circle_guide {
            st.circle_command_time = now;
            let center = CGPoint::new(payload.x.unwrap_or(0.0), payload.y.unwrap_or(0.0));
            let rx = payload
                .width
                .map(|w| (w * 0.5 + 14.0).clamp(24.0, 440.0))
                .unwrap_or(46.0);
            let ry = payload
                .height
                .map(|h| (h * 0.5 + 12.0).clamp(20.0, 300.0))
                .unwrap_or(28.0);
            st.position_circle_overlay_for_cg(center);
            st.ensure_overlay_visible_at_cg(center);
            let local_c = CGPoint::new(
                center.x - st.overlay.screen_origin_cg.x,
                center.y - st.overlay.screen_origin_cg.y,
            );
            let resolved_style = resolve_annotation_style(
                payload.style.as_deref(),
                local_c,
                rx,
                ry,
                st.overlay.view_size,
                cmd,
            );
            if st.overlay.has_live_trace()
                || (!st.overlay.use_live_trace && st.overlay.draw_progress > 0.01)
            {
                let hold = st.circle_hold_sec;
                st.overlay.commit_current_live_trace(now, hold);
            }
            st.circle_center = center;
            st.circle_rx = rx;
            st.circle_ry = ry;
            st.circle_hold_sec = payload.hold_seconds.map(|h| h.max(1.2)).unwrap_or(3.2);
            st.circle_phase = CirclePhase::Draw;
            st.circle_phase_start = now;
            st.overlay.use_live_trace = false;
            st.overlay.reset_live_trace();
            st.overlay.center_cg = center;
            st.overlay.rx = rx;
            st.overlay.ry = ry;
            st.overlay.annotation_style = resolved_style;
            st.overlay.stroke_seed = (center.x * 0.037 + center.y * 0.053 + now) % TAU;
            st.overlay.draw_progress = 0.02;
            st.overlay.stroke_alpha = 1.0;
            st.overlay.hint_alpha = 0.0;
            st.overlay.hint_offset_y = 4.0;
            st.overlay.hint_label = payload.label.clone().unwrap_or_default();
            st.overlay.last_painted_dirty_rect = rect_zero();
            st.circle_view.setNeedsDisplay(true);
            st.circle_window.orderFrontRegardless();
            let mouse_cg = st.current_mouse_in_cg_coords();
            st.cur_x = mouse_cg.x;
            st.cur_y = mouse_cg.y;
            st.target_x = mouse_cg.x;
            st.target_y = mouse_cg.y;
            st.initialized_pos = true;
            st.update_window_frame();
        } else {
            let anchor = match (payload.x, payload.y) {
                (Some(x), Some(y)) => CGPoint::new(x, y),
                _ => st.current_mouse_in_cg_coords(),
            };
            st.cur_x = anchor.x;
            st.cur_y = anchor.y;
            st.target_x = anchor.x;
            st.target_y = anchor.y;
            st.vel_x = 0.0;
            st.vel_y = 0.0;
            st.initialized_pos = true;
            st.pending_arrival_shape = None;
            st.pending_arrival_action = None;
            st.hud.tilt_angle_deg = 0.0;
            st.hud.flight_scale = 1.0;
            st.update_window_frame();
            if cmd == "glide_step" {
                st.last_glide_step_time = if payload.mirror_system_cursor == Some(false) {
                    0.0
                } else {
                    now
                };
                st.cursor_view.setNeedsDisplay(true);
            } else if cmd == "drag_move" {
                if st.is_dragging {
                    st.overlay.drag_end_cg = anchor;
                    st.invalidate_circle_overlay_dirty_rect();
                }
                st.cursor_view.setNeedsDisplay(true);
            }
        }

        if was_hidden {
            st.target_dark_mix = if is_system_dark_mode(st.mtm) { 1.0 } else { 0.0 };
            st.cur_dark_mix = st.target_dark_mix;
            st.hud.dark_mix = st.cur_dark_mix;
            st.overlay.dark_mix = st.cur_dark_mix;
            st.pop_scale = if st.follow_mouse { 0.90 } else { 0.80 };
            st.pop_vel = 3.2;
            st.pop_offset_y = if st.follow_mouse { 0.0 } else { 3.0 };
            st.pop_offset_vel = if st.follow_mouse { 0.0 } else { -10.0 };
            st.cur_alpha = 0.0;
            st.hud.pop_scale = st.pop_scale;
            st.hud.pop_offset_y = st.pop_offset_y;
            st.hud.label_alpha = 0.0;
        }

        if (payload.label.is_some() || payload.badge.is_some() || matches!(cmd, "status" | "mode"))
            && !is_circle_guide
        {
            let next_badge = match payload.badge.as_ref() {
                Some(b) => b.clone(),
                None if matches!(cmd, "status" | "mode") => String::new(),
                None => st.hud.status_badge.clone(),
            };
            let badge_changed = st.hud.status_badge != next_badge;
            let label_changed = payload
                .label
                .as_ref()
                .map(|l| *l != prev_label)
                .unwrap_or(false)
                || prev_typing != st.hud.typing_active
                || prev_hotkey != st.hud.hotkey_active;
            if badge_changed {
                st.hud.status_badge = next_badge;
            }
            if let Some(ref lbl) = payload.label {
                if label_changed {
                    st.hud.status_label = lbl.clone();
                    if !was_hidden && st.cur_alpha > 0.85 {
                        st.hud.label_alpha = st.hud.label_alpha.min(0.55);
                    }
                }
            }
            if label_changed || badge_changed {
                st.cursor_view.setNeedsDisplay(true);
            }
        }

        let deferred = st.bezier_active && st.pending_arrival_action.is_some();
        match cmd {
            "click" if !deferred => {
                st.click_start_time = now;
                st.hud.trigger_ripple(now, RippleStyle::Left);
                st.cursor_view.setNeedsDisplay(true);
            }
            "right_click" if !deferred => {
                st.click_start_time = now;
                st.hud.trigger_ripple(now, RippleStyle::Right);
                st.cursor_view.setNeedsDisplay(true);
            }
            "drag_start" => {
                st.is_dragging = true;
                st.drag_fade_start_time = 0.0;
                st.hud.is_dragging = true;
                st.hud.trigger_ripple(now, RippleStyle::Left);
                let pt = CGPoint::new(st.target_x, st.target_y);
                st.ensure_overlay_visible_at_cg(pt);
                st.overlay.drag_start_cg = pt;
                st.overlay.drag_end_cg = pt;
                st.overlay.drag_alpha = 1.0;
                st.invalidate_circle_overlay_dirty_rect();
                st.cursor_view.setNeedsDisplay(true);
            }
            "drag_end" => {
                st.is_dragging = false;
                st.hud.is_dragging = false;
                st.click_start_time = now;
                st.drag_fade_start_time = now;
                st.overlay.drag_end_cg = CGPoint::new(st.target_x, st.target_y);
                st.hud.trigger_ripple(now, RippleStyle::Drop);
                st.invalidate_circle_overlay_dirty_rect();
                st.cursor_view.setNeedsDisplay(true);
            }
            "scroll" if !deferred => {
                st.hud.scroll_start_time = now;
                st.hud.scroll_duration = payload
                    .duration
                    .map(|d| (d + 0.18).max(0.42))
                    .unwrap_or(SCROLL_EFFECT_DURATION);
                st.hud.scroll_dx = payload.dx.unwrap_or(0.0);
                st.hud.scroll_dy = payload.dy.unwrap_or(-240.0);
                st.cursor_view.setNeedsDisplay(true);
            }
            "typing" => {
                st.hud.typing_active = true;
                st.hud.typing_pulse_time = now;
                st.cursor_view.setNeedsDisplay(true);
            }
            "hotkey" => {
                st.hud.hotkey_active = true;
                st.click_start_time = now;
                st.cursor_view.setNeedsDisplay(true);
            }
            _ => {}
        }

        st.desired_visible = true;
        st.ensure_anim_timer_running();
        if !st.window.isVisible() {
            st.window.orderFrontRegardless();
        }
    }
}
