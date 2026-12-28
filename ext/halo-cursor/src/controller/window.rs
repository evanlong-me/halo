use objc2::sel;
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSAppearance, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSApplication, NSEvent, NSScreen,
};
use objc2_core_foundation::{CGPoint, CGRect};
use objc2_foundation::{
    NSActivityOptions, NSProcessInfo, NSRunLoop, NSRunLoopCommonModes, NSString, NSTimer,
};
use objc2_quartz_core::CATransaction;

use crate::cg::{
    is_system_dark_mode, point_in_rect, rect_intersection, rect_is_empty, rect_union, rect_zero,
    rects_equal,
};
use crate::controller::core::AppState;
use crate::overlay::pill::compute_active_dirty_rect;
use crate::types::{CirclePhase, HOTSPOT_X, HOTSPOT_Y, WINDOW_HEIGHT, now_ref_sec};

impl AppState {
    pub fn ensure_anim_timer_running(&mut self) {
        if self.anim_activity_token.is_none() {
            let pi = NSProcessInfo::processInfo();
            let opts = NSActivityOptions::UserInitiatedAllowingIdleSystemSleep
                | NSActivityOptions::LatencyCritical;
            let reason = NSString::from_str("Halo live cursor and screen annotation animation");
            self.anim_activity_token = Some(pi.beginActivityWithOptions_reason(opts, &reason));
        }
        if self.anim_timer.is_none() {
            if let Some(target) = self.tick_target.as_ref() {
                let fps = if (30..=120).contains(&self.target_fps) {
                    self.target_fps
                } else {
                    120
                };
                self.last_tick_time = now_ref_sec();
                let timer = unsafe {
                    NSTimer::scheduledTimerWithTimeInterval_target_selector_userInfo_repeats(
                        1.0 / fps as f64,
                        target,
                        sel!(tick:),
                        None,
                        true,
                    )
                };
                timer.setTolerance(0.0);
                unsafe {
                    NSRunLoop::mainRunLoop().addTimer_forMode(&timer, NSRunLoopCommonModes);
                }
                self.anim_timer = Some(timer);
            }
        }
    }

    pub fn pause_anim_timer(&mut self) {
        if let Some(t) = self.anim_timer.take() {
            t.invalidate();
        }
        if let Some(tok) = self.anim_activity_token.take() {
            unsafe {
                NSProcessInfo::processInfo().endActivity(&tok);
            }
        }
    }

    pub fn update_target_fps(&mut self, fps: i64) {
        let clamped = fps.clamp(60, 120);
        if self.target_fps == clamped {
            return;
        }
        self.target_fps = clamped;
        if self.anim_timer.is_some() {
            self.pause_anim_timer();
            self.ensure_anim_timer_running();
        }
    }

    pub fn invalidate_circle_overlay_dirty_rect(&mut self) {
        let cur = compute_active_dirty_rect(&self.overlay);
        let prev = self.overlay.last_painted_dirty_rect;
        let dirty = if rect_is_empty(prev) {
            cur
        } else if rect_is_empty(cur) {
            prev
        } else {
            rect_union(prev, cur)
        };
        let bounds = CGRect::new(CGPoint::new(0.0, 0.0), self.overlay.view_size);
        let clamped = rect_intersection(dirty, bounds);
        self.overlay.last_painted_dirty_rect = cur;
        if !rect_is_empty(clamped) {
            self.circle_view.setNeedsDisplayInRect(clamped);
        }
    }

    pub fn snap_follow_to_cg(&mut self, mouse_cg: CGPoint) {
        if !self.desired_visible {
            return;
        }
        if (mouse_cg.x - self.cur_x).abs() > 0.05 || (mouse_cg.y - self.cur_y).abs() > 0.05 {
            self.cur_x = mouse_cg.x;
            self.cur_y = mouse_cg.y;
            self.target_x = mouse_cg.x;
            self.target_y = mouse_cg.y;
            self.vel_x = 0.0;
            self.vel_y = 0.0;
            self.update_window_frame();
        }
    }

    pub fn sync_follow_mouse_immediately(&mut self) {
        if !self.desired_visible {
            return;
        }
        let pt = self.current_mouse_in_cg_coords();
        self.snap_follow_to_cg(pt);
    }

    pub fn handle_system_theme_changed(&mut self) {
        let is_dark = is_system_dark_mode(self.mtm);
        self.target_dark_mix = if is_dark { 1.0 } else { 0.0 };
        let app = NSApplication::sharedApplication(self.mtm);
        let name = unsafe {
            if is_dark {
                NSAppearanceNameDarkAqua
            } else {
                NSAppearanceNameAqua
            }
        };
        app.setAppearance(NSAppearance::appearanceNamed(name).as_deref());
    }

    pub fn primary_screen_height(&self) -> f64 {
        primary_screen_height_for(self.mtm)
    }

    pub fn current_mouse_in_cg_coords(&self) -> CGPoint {
        let p = NSEvent::mouseLocation();
        CGPoint::new(p.x, self.primary_screen_height() - p.y)
    }

    pub fn position_circle_overlay_for_cg(&mut self, pt_cg: CGPoint) {
        let primary_h = self.primary_screen_height();
        self.cached_primary_h = primary_h;
        let appkit_pt = CGPoint::new(pt_cg.x, primary_h - pt_cg.y);
        let screens = NSScreen::screens(self.mtm);
        let mut target = NSScreen::mainScreen(self.mtm).or_else(|| screens.firstObject());
        for scr in screens.iter() {
            if point_in_rect(appkit_pt, scr.frame()) {
                target = Some(scr);
                break;
            }
        }
        let Some(scr) = target else { return };
        let f = scr.frame();
        if !rects_equal(self.circle_window.frame(), f) {
            self.circle_window.setFrame_display(f, false);
            self.circle_view
                .setFrame(CGRect::new(CGPoint::new(0.0, 0.0), f.size));
        }
        self.overlay.view_size = f.size;
        self.overlay.screen_origin_cg =
            CGPoint::new(f.origin.x, primary_h - (f.origin.y + f.size.height));
    }

    pub fn ensure_overlay_visible_at_cg(&mut self, pt_cg: CGPoint) {
        if self.circle_phase == CirclePhase::None {
            self.position_circle_overlay_for_cg(pt_cg);
        }
        if !self.circle_window.isVisible() {
            self.circle_window.orderFrontRegardless();
            if self.window.isVisible() {
                self.window.orderFrontRegardless();
            }
        }
    }

    pub fn clear_circle_only(&mut self) {
        self.circle_phase = CirclePhase::None;
        self.overlay.use_live_trace = false;
        self.overlay.clear_all_layers();
        self.overlay.draw_progress = 0.0;
        self.overlay.stroke_alpha = 0.0;
        self.overlay.hint_alpha = 0.0;
        self.overlay.hint_offset_y = 0.0;
        self.overlay.hint_label.clear();
    }

    pub fn clear_circle_overlay(&mut self) {
        self.clear_circle_only();
        self.is_dragging = false;
        self.drag_fade_start_time = 0.0;
        self.overlay.drag_alpha = 0.0;
        self.overlay.clear_trail();
        self.overlay.last_painted_dirty_rect = rect_zero();
        self.circle_view.setNeedsDisplay(true);
        self.circle_window.orderOut(None);
    }

    pub fn finish_hide_and_reset(&mut self) {
        self.cur_alpha = 0.0;
        self.pop_scale = 0.85;
        self.pop_vel = 0.0;
        self.pop_offset_y = 0.0;
        self.pop_offset_vel = 0.0;
        self.follow_mouse = false;
        self.detached_for_task = false;
        self.returning_home = false;
        self.bezier_active = false;
        self.is_dragging = false;
        self.mirror_system_cursor = false;
        self.last_glide_step_time = 0.0;
        self.initialized_pos = false;
        self.last_win_x = -1e9;
        self.last_win_y = -1e9;
        self.hud.following_real_cursor = false;
        self.hud.is_dragging = false;
        self.hud.typing_active = false;
        self.hud.hotkey_active = false;
        self.hud.ime_label.clear();
        self.hud.cursor_shape = "arrow".to_string();
        self.hud.mirror_system_cursor = false;
        self.pending_arrival_shape = None;
        self.pending_arrival_action = None;
        self.hud.click_scale = 1.0;
        self.hud.flight_scale = 1.0;
        self.hud.tilt_angle_deg = 0.0;
        self.hud.status_label.clear();
        self.hud.status_badge.clear();
        self.window.setAlphaValue(0.0);
        self.window.orderOut(None);
    }

    pub fn start_dissolve_hide(&mut self, now: f64, save_resume: bool) {
        self.returning_home = false;
        self.bezier_active = false;
        self.is_dragging = false;
        self.mirror_system_cursor = false;
        self.last_glide_step_time = 0.0;
        self.hud.is_dragging = false;
        self.hud.typing_active = false;
        self.hud.hotkey_active = false;
        self.hud.ime_label.clear();
        self.hud.status_badge.clear();
        self.hud.cursor_shape = "arrow".to_string();
        self.hud.mirror_system_cursor = false;
        self.pending_arrival_shape = None;
        self.pending_arrival_action = None;
        if save_resume && self.detached_for_task && self.initialized_pos {
            self.resume_pos_cg = CGPoint::new(self.cur_x, self.cur_y);
            self.has_resume_pos = true;
        } else if !save_resume {
            self.has_resume_pos = false;
        }
        if self.desired_visible || self.window.isVisible() {
            if self.desired_visible {
                self.desired_visible = false;
                self.hide_start_time = now;
            }
        } else {
            self.detached_for_task = false;
            self.initialized_pos = false;
        }
    }

    pub fn start_return_home(&mut self, now: f64) {
        self.start_dissolve_hide(now, true);
    }

    pub fn update_window_frame(&mut self) {
        let primary_h = if self.cached_primary_h > 0.0 {
            self.cached_primary_h
        } else {
            self.primary_screen_height()
        };
        let mut win_x = self.cur_x - HOTSPOT_X;
        let mut win_y = primary_h - self.cur_y - (WINDOW_HEIGHT - HOTSPOT_Y);
        if self.follow_mouse && !self.hud.status_label.is_empty() {
            let cocoa_pt = CGPoint::new(self.cur_x, primary_h - self.cur_y);
            let mut cur_screen = NSScreen::mainScreen(self.mtm);
            for scr in NSScreen::screens(self.mtm).iter() {
                if point_in_rect(cocoa_pt, scr.frame()) {
                    cur_screen = Some(scr);
                    break;
                }
            }
            if let Some(scr) = cur_screen {
                let max_right = scr.frame().origin.x + scr.frame().size.width - 220.0;
                if win_x + HOTSPOT_X > max_right {
                    win_x = max_right - HOTSPOT_X;
                    win_y -= 16.0;
                }
            }
        }
        if (win_x - self.last_win_x).abs() > 0.05 || (win_y - self.last_win_y).abs() > 0.05 {
            self.last_win_x = win_x;
            self.last_win_y = win_y;
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            self.window.setFrameOrigin(CGPoint::new(win_x, win_y));
            CATransaction::commit();
        }
    }
}

pub(crate) fn primary_screen_height_for(mtm: MainThreadMarker) -> f64 {
    let screens = NSScreen::screens(mtm);
    screens
        .firstObject()
        .map(|s| s.frame().size.height)
        .unwrap_or(900.0)
}
