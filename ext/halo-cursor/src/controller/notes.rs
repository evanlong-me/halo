use std::cell::RefCell;
use std::rc::Rc;

use objc2_app_kit::{
    NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
    NSAppearanceNameVibrantDark, NSAppearanceNameVibrantLight, NSAutoresizingMaskOptions, NSEvent,
    NSScreen, NSView, NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState,
    NSVisualEffectView, NSWindowCollectionBehavior, NSWindowSharingType,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::NSString;

use crate::cg::{point_in_rect, rect_inset, rect_intersects, rect_max_y, rects_equal};
use crate::controller::core::AppState;
use crate::notes::{
    HaloGlassNoteContentView, clear_view_layer_bg, close_button_rect, create_glass_note_panel,
    measure_screen_note_text, rounded_mask_image, screen_note_vertical_pad,
};
use crate::types::{
    ANNOTATION_FADE_DURATION, ANNOTATION_FAST_FADE_DURATION, GLASS_NOTE_CORNER_RADIUS,
    GLASS_NOTE_PADDING, now_ref_sec,
};

const NS_SCREEN_SAVER_WINDOW_LEVEL: isize = 1000;

impl AppState {
    pub fn appkit_frame_for_note_rect_cg(&self, rect_cg: CGRect, offset_y: f64) -> CGRect {
        let primary_h = if self.cached_primary_h > 1.0 {
            self.cached_primary_h
        } else {
            self.primary_screen_height()
        };
        let cg_y = rect_cg.origin.y + offset_y;
        let appkit_y = primary_h - (cg_y + rect_cg.size.height);
        CGRect::new(
            CGPoint::new(rect_cg.origin.x.round(), appkit_y.round()),
            CGSize::new(rect_cg.size.width.ceil(), rect_cg.size.height.ceil()),
        )
    }

    pub fn sync_border_and_appearance_for_note(idx: usize, st: &AppState) {
        let Some(note) = st.overlay.screen_notes.get(idx) else {
            return;
        };
        let (Some(panel), Some(effect)) = (note.note_panel.as_ref(), note.effect_view.as_ref()) else {
            return;
        };
        let dm = st.cur_dark_mix;
        let (win_name, vib_name) = unsafe {
            if dm >= 0.5 {
                (NSAppearanceNameDarkAqua, NSAppearanceNameVibrantDark)
            } else {
                (NSAppearanceNameAqua, NSAppearanceNameVibrantLight)
            }
        };
        let win_needs = panel
            .appearance()
            .map(|a| !a.name().isEqualToString(win_name))
            .unwrap_or(true);
        if win_needs {
            panel.setAppearance(NSAppearance::appearanceNamed(win_name).as_deref());
        }
        let vib_needs = effect
            .appearance()
            .map(|a| !a.name().isEqualToString(vib_name))
            .unwrap_or(true);
        if vib_needs {
            effect.setAppearance(NSAppearance::appearanceNamed(vib_name).as_deref());
        }
    }

    pub fn create_and_place_glass_panel_for_note(state_rc: &Rc<RefCell<Self>>, note_id: u64, now: f64) {
        let weak = Rc::downgrade(state_rc);
        let (mtm, primary_h, anchor_cg, font_size, max_width_req, full_text, occupied, group_top_opt, cur_dm) = {
            let mut st = state_rc.borrow_mut();
            let primary_h = st.primary_screen_height();
            st.cached_primary_h = primary_h;
            let Some(note) = st.overlay.screen_notes.iter().find(|n| n.id == note_id) else {
                return;
            };
            let mut occupied: Vec<CGRect> = Vec::new();
            let mut group_top: Option<f64> = None;
            for other in &st.overlay.screen_notes {
                if other.id == note_id || other.user_dismissed || !other.layout_placed {
                    continue;
                }
                if !other.writing_active && other.current_alpha <= 0.05 {
                    continue;
                }
                if !other.writing_active
                    && other.fade_duration <= ANNOTATION_FAST_FADE_DURATION + 0.05
                {
                    continue;
                }
                occupied.push(other.placed_screen_rect_cg);
                group_top = Some(match group_top {
                    Some(cur) => cur.min(other.placed_screen_rect_cg.origin.y),
                    None => other.placed_screen_rect_cg.origin.y,
                });
            }
            (
                st.mtm,
                primary_h,
                note.anchor_cg,
                note.font_size,
                note.max_width,
                note.full_text.clone(),
                occupied,
                group_top,
                st.cur_dark_mix,
            )
        };

        let appkit_anchor = CGPoint::new(anchor_cg.x, primary_h - anchor_cg.y);
        let screens = NSScreen::screens(mtm);
        let mut target = NSScreen::mainScreen(mtm).or_else(|| screens.firstObject());
        for scr in screens.iter() {
            if point_in_rect(appkit_anchor, scr.frame()) {
                target = Some(scr);
                break;
            }
        }
        let visible = target
            .map(|s| s.visibleFrame())
            .unwrap_or_else(|| CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(1440.0, 875.0)));
        let margin = 16.0;
        let safe_min_x = visible.origin.x + margin;
        let safe_max_x = visible.origin.x + visible.size.width - margin;
        let safe_min_y = primary_h - (visible.origin.y + visible.size.height) + margin;
        let safe_max_y = primary_h - visible.origin.y - margin;
        let safe_w = (safe_max_x - safe_min_x).max(220.0);
        let safe_h = (safe_max_y - safe_min_y).max(160.0);

        let pad_x = GLASS_NOTE_PADDING;
        let pad_y = screen_note_vertical_pad(font_size);
        let max_w = (if max_width_req > 0.0 {
            max_width_req
        } else {
            380.0
        })
        .min(safe_w)
        .max(180.0);
        let f_size = if font_size > 0.0 {
            font_size.clamp(13.0, 34.0)
        } else {
            17.0
        };
        let text_sz = measure_screen_note_text(&full_text, f_size, max_w - pad_x * 2.0);
        let card_w = (text_sz.width + pad_x * 2.0).max(76.0).min(max_w);
        let card_h = (text_sz.height + pad_y * 2.0)
            .max(f_size + pad_y * 2.0)
            .min(safe_h);

        let gap = 12.0;
        let base_x = anchor_cg.x.clamp(safe_min_x, (safe_max_x - card_w).max(safe_min_x));
        let base_y = anchor_cg.y.clamp(safe_min_y, (safe_max_y - card_h).max(safe_min_y));
        let group_top_y = group_top_opt.unwrap_or(base_y);

        let collides = |cand: CGRect| -> bool {
            occupied
                .iter()
                .any(|&other| rect_intersects(cand, rect_inset(other, -gap * 0.45, -gap * 0.45)))
        };

        let safe_mid_x = (safe_min_x + safe_max_x) * 0.5;
        let prefer_left = (base_x + card_w * 0.5) > safe_mid_x;
        let col_step = card_w + gap;
        let mut cols: Vec<f64> = Vec::with_capacity(7);
        cols.push(base_x);
        for step in 1..=3 {
            let left_x = base_x - col_step * step as f64;
            let right_x = base_x + col_step * step as f64;
            if prefer_left {
                if left_x >= safe_min_x - 2.0 {
                    cols.push(left_x.max(safe_min_x));
                }
                if right_x + card_w <= safe_max_x + 2.0 {
                    cols.push(right_x.min(safe_max_x - card_w));
                }
            } else {
                if right_x + card_w <= safe_max_x + 2.0 {
                    cols.push(right_x.min(safe_max_x - card_w));
                }
                if left_x >= safe_min_x - 2.0 {
                    cols.push(left_x.max(safe_min_x));
                }
            }
        }

        let mut placed = CGRect::new(CGPoint::new(base_x, base_y), CGSize::new(card_w, card_h));
        let mut found = false;
        for (ci, &cx) in cols.iter().enumerate() {
            if found {
                break;
            }
            let mut cy = if ci == 0 {
                base_y
            } else {
                group_top_y.clamp(safe_min_y, (safe_max_y - card_h).max(safe_min_y))
            };
            for attempt in 0..16 {
                let cand = CGRect::new(CGPoint::new(cx, cy), CGSize::new(card_w, card_h));
                if !collides(cand) {
                    placed = cand;
                    found = true;
                    break;
                }
                let mut next_y = cy + 32.0;
                for &other in &occupied {
                    if rect_intersects(cand, rect_inset(other, -gap * 0.45, -gap * 0.45)) {
                        next_y = next_y.max(rect_max_y(other) + gap);
                    }
                }
                if next_y + card_h <= safe_max_y + 1.0 {
                    cy = next_y;
                } else if ci == 0 && cy > safe_min_y + 24.0 && attempt == 0 {
                    cy = safe_min_y;
                } else {
                    break;
                }
            }
        }

        let panel_frame = state_rc.borrow().appkit_frame_for_note_rect_cg(placed, 5.0);
        let panel = create_glass_note_panel(mtm, panel_frame);
        panel.setTitle(&NSString::from_str("__halo_note_overlay__"));
        panel.setSharingType(NSWindowSharingType::ReadOnly);
        panel.setOpaque(false);
        panel.setBackgroundColor(Some(&objc2_app_kit::NSColor::clearColor()));
        panel.setHasShadow(true);
        panel.setIgnoresMouseEvents(true);
        panel.setHidesOnDeactivate(false);
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setLevel(NS_SCREEN_SAVER_WINDOW_LEVEL);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        panel.setAlphaValue(0.0);

        let local_bounds = CGRect::new(CGPoint::new(0.0, 0.0), panel_frame.size);
        let root_view = NSView::initWithFrame(mtm.alloc::<NSView>(), local_bounds);
        let auto_mask =
            NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable;
        root_view.setAutoresizingMask(auto_mask);
        clear_view_layer_bg(&root_view);

        let effect_view = NSVisualEffectView::initWithFrame(
            mtm.alloc::<NSVisualEffectView>(),
            local_bounds,
        );
        effect_view.setMaterial(NSVisualEffectMaterial::HUDWindow);
        effect_view.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
        effect_view.setState(NSVisualEffectState::Active);
        let mask_img = rounded_mask_image(GLASS_NOTE_CORNER_RADIUS);
        effect_view.setMaskImage(Some(&mask_img));
        effect_view.setAutoresizingMask(auto_mask);

        let content_view = HaloGlassNoteContentView::new(mtm, local_bounds, weak, note_id);
        content_view.setAutoresizingMask(auto_mask);
        root_view.addSubview(&effect_view);
        root_view.addSubview(&content_view);
        panel.setContentView(Some(&root_view));

        let mut st = state_rc.borrow_mut();
        if let Some(idx) = st.overlay.screen_notes.iter().position(|n| n.id == note_id) {
            let note = &mut st.overlay.screen_notes[idx];
            note.text_box_size = text_sz;
            note.card_size = CGSize::new(card_w, card_h);
            note.placed_screen_rect_cg = placed;
            note.layout_placed = true;
            note.created_at = now;
            note.appear_alpha = 0.0;
            note.hover_alpha = 0.0;
            note.close_hover_alpha = 0.0;
            note.is_hovered = false;
            note.is_close_hovered = false;
            note.user_dismissed = false;
            note.last_rendered_dark_mix = -1.0;
            note.last_rendered_visible_len = usize::MAX;
            note.last_rendered_hover_alpha = -1.0;
            note.last_rendered_close_hover_alpha = -1.0;
            note.note_panel = Some(panel.clone());
            note.effect_view = Some(effect_view);
            note.content_view = Some(content_view);
            Self::sync_border_and_appearance_for_note(idx, &st);
        }
        let win_visible = st.window.isVisible();
        let main_win = st.window.clone();
        drop(st);
        let _ = cur_dm;
        panel.orderFrontRegardless();
        panel.invalidateShadow();
        if win_visible {
            main_win.orderFrontRegardless();
        }
    }

    pub fn dismiss_note_by_id(&mut self, note_id: u64) {
        let now = now_ref_sec();
        if let Some(note) = self.overlay.screen_notes.iter_mut().find(|n| n.id == note_id) {
            note.user_dismissed = true;
            note.writing_active = false;
            note.auto_animate = false;
            note.is_hovered = false;
            note.is_close_hovered = false;
            note.fade_start_time = now;
            note.fade_duration = 0.22;
            if let Some(panel) = note.note_panel.as_ref() {
                panel.setIgnoresMouseEvents(true);
            }
            self.ensure_anim_timer_running();
        }
    }

    pub fn sync_all_note_batch_hold(&mut self, now: f64, hold_sec: f64) {
        let safe_hold = hold_sec.max(2.0);
        let mut prev_fade = 0.0_f64;
        for note in &mut self.overlay.screen_notes {
            if note.user_dismissed || note.writing_active {
                continue;
            }
            if note.fade_duration <= ANNOTATION_FAST_FADE_DURATION + 0.05 {
                continue;
            }
            let target = if prev_fade > 0.0 {
                note.fade_start_time.max(prev_fade + 0.40)
            } else {
                note.fade_start_time.max(now + safe_hold)
            };
            note.hold_seconds = note.hold_seconds.max(safe_hold);
            note.fade_start_time = target;
            note.fade_duration = ANNOTATION_FADE_DURATION;
            if now < target {
                note.current_alpha = 1.0;
                note.fade_offset_y = 0.0;
            }
            prev_fade = target;
        }
    }

    pub fn update_note_hover_pause(&mut self, now: f64, dt: f64) {
        if self.overlay.screen_notes.is_empty() {
            return;
        }
        let mouse_appkit = NSEvent::mouseLocation();
        let mut any_hovered = false;
        for note in &mut self.overlay.screen_notes {
            let Some(panel) = note.note_panel.as_ref() else {
                note.is_hovered = false;
                note.is_close_hovered = false;
                continue;
            };
            if note.user_dismissed {
                note.is_hovered = false;
                note.is_close_hovered = false;
                continue;
            }
            let pf = panel.frame();
            let hovered = point_in_rect(mouse_appkit, rect_inset(pf, -4.0, -4.0));
            note.is_hovered = hovered;
            let mut close_hovered = false;
            if hovered {
                if let Some(cv) = note.content_view.as_ref() {
                    let local_pt = CGPoint::new(
                        mouse_appkit.x - pf.origin.x,
                        pf.size.height - (mouse_appkit.y - pf.origin.y),
                    );
                    let hit = rect_inset(close_button_rect(cv.bounds()), -5.0, -5.0);
                    close_hovered = point_in_rect(local_pt, hit);
                }
            }
            note.is_close_hovered = close_hovered;
            let ignore = !close_hovered;
            if panel.ignoresMouseEvents() != ignore {
                panel.setIgnoresMouseEvents(ignore);
            }
            if hovered {
                any_hovered = true;
            }
        }
        if any_hovered {
            let grace = now + 3.0;
            let recover_k = 1.0 - (-dt * 12.0).exp();
            for note in &mut self.overlay.screen_notes {
                if note.user_dismissed {
                    continue;
                }
                if !note.writing_active
                    && note.fade_duration <= ANNOTATION_FAST_FADE_DURATION + 0.05
                {
                    continue;
                }
                if note.fade_start_time > 0.0 {
                    note.fade_start_time = note.fade_start_time.max(grace);
                }
                if note.current_alpha < 0.999 {
                    note.current_alpha += (1.0 - note.current_alpha) * recover_k;
                    if note.current_alpha > 0.995 {
                        note.current_alpha = 1.0;
                    }
                }
                if note.fade_offset_y.abs() > 0.05 {
                    note.fade_offset_y *= 1.0 - recover_k;
                    if note.fade_offset_y.abs() <= 0.05 {
                        note.fade_offset_y = 0.0;
                    }
                }
            }
        }
    }

    pub fn sync_glass_note_panels(&mut self, now: f64, dt: f64) {
        if self.overlay.screen_notes.is_empty() {
            return;
        }
        let hover_k = 1.0 - (-dt * 16.0).exp();
        let len = self.overlay.screen_notes.len();
        for idx in 0..len {
            let (desired_frame, dirty_content, total_alpha, panel_opt, cv_opt) = {
                let note = &mut self.overlay.screen_notes[idx];
                if note.note_panel.is_none() || note.content_view.is_none() {
                    continue;
                }
                if note.appear_alpha < 1.0 {
                    let t = ((now - note.created_at).max(0.0) / 0.16).min(1.0);
                    note.appear_alpha = t * t * (3.0 - 2.0 * t);
                }
                let target_hover = if note.is_hovered && !note.user_dismissed {
                    1.0
                } else {
                    0.0
                };
                if (target_hover - note.hover_alpha).abs() > 0.004 {
                    note.hover_alpha += (target_hover - note.hover_alpha) * hover_k;
                } else {
                    note.hover_alpha = target_hover;
                }
                let target_close = if note.is_close_hovered && !note.user_dismissed {
                    1.0
                } else {
                    0.0
                };
                if (target_close - note.close_hover_alpha).abs() > 0.004 {
                    note.close_hover_alpha += (target_close - note.close_hover_alpha) * hover_k;
                } else {
                    note.close_hover_alpha = target_close;
                }
                let total_alpha = note.appear_alpha
                    * if note.writing_active {
                        1.0
                    } else {
                        note.current_alpha
                    };
                let vert_offset = (1.0 - note.appear_alpha) * 5.0 + note.fade_offset_y;
                let dirty = note.last_rendered_visible_len != note.visible_len_u16
                    || (note.last_rendered_dark_mix - self.cur_dark_mix).abs() > 0.004
                    || (note.last_rendered_hover_alpha - note.hover_alpha).abs() > 0.004
                    || (note.last_rendered_close_hover_alpha - note.close_hover_alpha).abs() > 0.004;
                if dirty {
                    note.last_rendered_visible_len = note.visible_len_u16;
                    note.last_rendered_dark_mix = self.cur_dark_mix;
                    note.last_rendered_hover_alpha = note.hover_alpha;
                    note.last_rendered_close_hover_alpha = note.close_hover_alpha;
                }
                (
                    (note.placed_screen_rect_cg, vert_offset),
                    dirty,
                    total_alpha,
                    note.note_panel.clone(),
                    note.content_view.clone(),
                )
            };
            let frame = self.appkit_frame_for_note_rect_cg(desired_frame.0, desired_frame.1);
            if let Some(panel) = panel_opt {
                if (panel.alphaValue() - total_alpha).abs() > 0.002 {
                    panel.setAlphaValue(total_alpha);
                }
                if !rects_equal(panel.frame(), frame) {
                    panel.setFrame_display(frame, false);
                }
            }
            Self::sync_border_and_appearance_for_note(idx, self);
            if dirty_content {
                if let Some(cv) = cv_opt {
                    cv.setNeedsDisplay(true);
                }
            }
        }
    }
}
