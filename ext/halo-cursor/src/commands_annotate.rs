use std::cell::RefCell;
use std::f64::consts::TAU;
use std::rc::Rc;

use objc2_core_foundation::{CGPoint, CGRect, CGSize};

use crate::cg::rect_zero;
use crate::controller::core::AppState;
use crate::geometry::{resolve_annotation_style, resolve_ink_color};
use crate::notes::utf16_prefix_byte_len;
use crate::types::{
    ANNOTATION_FADE_DURATION, CirclePhase, MAX_SCREEN_NOTES, ScreenNote, WireCmd,
};

impl AppState {
    pub fn handle_annotation_command(
        state_rc: &Rc<RefCell<Self>>,
        payload: &WireCmd,
        now: f64,
    ) -> bool {
        let cmd = payload.cmd.as_str();
        match cmd {
            "clear_circle" => {
                state_rc.borrow_mut().clear_circle_overlay();
                true
            }
            "refresh_circle_hold" => {
                let mut st = state_rc.borrow_mut();
                if st.overlay.has_any_annotation_content() {
                    let hold = payload.hold_seconds.map(|h| h.max(1.2)).unwrap_or(4.8);
                    st.overlay.refresh_hold_for_existing_layers(now, hold);
                    st.invalidate_circle_overlay_dirty_rect();
                    st.ensure_anim_timer_running();
                }
                true
            }
            "annotate_start" => {
                let (Some(x), Some(y)) = (payload.x, payload.y) else {
                    return false;
                };
                let mut st = state_rc.borrow_mut();
                st.circle_command_time = now;
                let center = CGPoint::new(x, y);
                let rx = payload
                    .width
                    .map(|w| (w * 0.5 + 14.0).clamp(24.0, 440.0))
                    .unwrap_or(46.0);
                let ry = payload
                    .height
                    .map(|h| (h * 0.5 + 12.0).clamp(20.0, 300.0))
                    .unwrap_or(28.0);
                let keep_existing = payload.keep_existing.unwrap_or(false);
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
                    "circle",
                );
                if keep_existing {
                    if st.overlay.has_live_trace()
                        || (!st.overlay.use_live_trace && st.overlay.draw_progress > 0.01)
                    {
                        let hold = st.circle_hold_sec;
                        st.overlay.commit_current_live_trace(now, hold);
                    }
                } else {
                    st.overlay.begin_fast_fade_existing_layers(now);
                }
                let (ink_r, ink_g, ink_b) =
                    resolve_ink_color(payload.color.as_deref(), st.cur_dark_mix);
                st.overlay.active_ink_r = ink_r;
                st.overlay.active_ink_g = ink_g;
                st.overlay.active_ink_b = ink_b;
                st.overlay.active_is_highlighter = payload
                    .is_highlighter
                    .unwrap_or_else(|| payload.style.as_deref() == Some("highlight"));
                st.overlay.drawing_live = true;
                st.circle_center = center;
                st.circle_rx = rx;
                st.circle_ry = ry;
                st.circle_hold_sec = payload.hold_seconds.map(|h| h.max(1.2)).unwrap_or(6.0);
                st.circle_phase = CirclePhase::Draw;
                st.circle_phase_start = now;
                st.overlay.use_live_trace = true;
                st.overlay.reset_live_trace();
                st.overlay.center_cg = center;
                st.overlay.rx = rx;
                st.overlay.ry = ry;
                st.overlay.annotation_style = resolved_style;
                st.overlay.stroke_seed = (center.x * 0.037 + center.y * 0.053 + now) % TAU;
                st.overlay.draw_progress = 0.01;
                st.overlay.stroke_alpha = 1.0;
                st.overlay.hint_alpha = 0.0;
                st.overlay.hint_offset_y = 4.0;
                st.overlay.hint_label = payload.label.clone().unwrap_or_default();
                st.overlay.last_painted_dirty_rect = rect_zero();
                st.circle_view.setNeedsDisplay(true);
                st.circle_window.orderFrontRegardless();
                st.ensure_anim_timer_running();
                true
            }
            "annotate_point" => {
                let (Some(x), Some(y)) = (payload.x, payload.y) else {
                    return false;
                };
                let mut st = state_rc.borrow_mut();
                if st.circle_phase != CirclePhase::Draw || !st.overlay.use_live_trace {
                    return true;
                }
                let pt = CGPoint::new(x, y);
                let new_stroke = payload.new_stroke.unwrap_or(false);
                st.overlay.append_live_trace_point(pt, new_stroke);
                let prog = payload.progress.unwrap_or(0.5).clamp(0.02, 1.0);
                st.overlay.draw_progress = prog;
                st.overlay.stroke_alpha = 1.0;
                st.overlay.breath_phase = now * 3.0;
                let hint_in = if prog > 0.62 {
                    ((prog - 0.62) / 0.38).min(1.0)
                } else {
                    0.0
                };
                st.overlay.hint_alpha = hint_in * hint_in * (3.0 - 2.0 * hint_in);
                st.overlay.hint_offset_y = (1.0 - st.overlay.hint_alpha) * 4.0;
                st.cur_x = pt.x;
                st.cur_y = pt.y;
                st.target_x = pt.x;
                st.target_y = pt.y;
                if st.desired_visible {
                    st.update_window_frame();
                }
                st.invalidate_circle_overlay_dirty_rect();
                true
            }
            "annotate_finish" => {
                let mut st = state_rc.borrow_mut();
                if st.circle_phase == CirclePhase::Draw && st.overlay.use_live_trace {
                    if let Some(h) = payload.hold_seconds {
                        st.circle_hold_sec = h.max(1.2);
                    }
                    if let Some(ref lbl) = payload.label {
                        st.overlay.hint_label = lbl.clone();
                    }
                    st.overlay.draw_progress = 1.0;
                    st.overlay.stroke_alpha = 1.0;
                    st.overlay.hint_alpha = 1.0;
                    st.overlay.hint_offset_y = 0.0;
                    let hold = st.circle_hold_sec;
                    st.overlay.commit_current_live_trace(now, hold);
                    st.circle_phase = CirclePhase::None;
                    st.last_glide_step_time = 0.0;
                    st.invalidate_circle_overlay_dirty_rect();
                    st.ensure_anim_timer_running();
                }
                true
            }
            "annotate_text_start" => {
                let (Some(x), Some(y)) = (payload.x, payload.y) else {
                    return false;
                };
                let text = payload.text.clone().unwrap_or_default();
                if text.is_empty() {
                    return true;
                }
                let keep_existing = payload.keep_existing.unwrap_or(false);
                let auto_animate = payload.auto_animate.unwrap_or(false);
                let anchor = CGPoint::new(x, y);
                let note_id = {
                    let mut st = state_rc.borrow_mut();
                    st.circle_command_time = now;
                    st.position_circle_overlay_for_cg(anchor);
                    st.ensure_overlay_visible_at_cg(anchor);
                    st.circle_hold_sec = payload.hold_seconds.map(|h| h.max(2.0)).unwrap_or(10.0);
                    let hold = st.circle_hold_sec;
                    if keep_existing {
                        if st.overlay.has_live_trace()
                            || (!st.overlay.use_live_trace && st.overlay.draw_progress > 0.01)
                        {
                            st.overlay.commit_current_live_trace(now, hold);
                        }
                        st.overlay.refresh_hold_for_existing_layers(now, hold);
                    } else {
                        st.overlay.begin_fast_fade_existing_layers(now);
                    }
                    let next_fade = st.overlay.next_fifo_fade_start(now, hold);
                    for existing in &mut st.overlay.screen_notes {
                        if existing.writing_active {
                            existing.visible_len_u16 = existing.full_text.encode_utf16().count();
                            existing.writing_active = false;
                            existing.auto_animate = false;
                            existing.finished_at = now;
                            existing.hold_seconds = hold;
                            existing.fade_start_time = next_fade;
                            existing.fade_duration = ANNOTATION_FADE_DURATION;
                            existing.current_alpha = 1.0;
                            existing.fade_offset_y = 0.0;
                        }
                    }
                    let (ink_r, ink_g, ink_b) =
                        resolve_ink_color(payload.color.as_deref(), st.cur_dark_mix);
                    let id = st.overlay.alloc_note_id();
                    let note = ScreenNote {
                        id,
                        anchor_cg: anchor,
                        full_text: text,
                        visible_len_u16: 0,
                        max_width: payload
                            .width
                            .map(|w| w.clamp(180.0, 680.0))
                            .unwrap_or(380.0),
                        font_size: payload
                            .font_size
                            .map(|f| f.clamp(13.0, 34.0))
                            .unwrap_or(17.0),
                        ink_r,
                        ink_g,
                        ink_b,
                        writing_active: true,
                        auto_animate,
                        last_auto_step_time: now,
                        pen_pos_cg: anchor,
                        cached_local_rect: CGRect::new(
                            CGPoint::new(0.0, 0.0),
                            CGSize::new(0.0, 0.0),
                        ),
                        text_box_size: CGSize::new(0.0, 0.0),
                        card_size: CGSize::new(0.0, 0.0),
                        placed_screen_rect_cg: CGRect::new(
                            CGPoint::new(0.0, 0.0),
                            CGSize::new(0.0, 0.0),
                        ),
                        layout_placed: false,
                        created_at: now,
                        appear_alpha: 0.0,
                        hover_alpha: 0.0,
                        close_hover_alpha: 0.0,
                        is_hovered: false,
                        is_close_hovered: false,
                        user_dismissed: false,
                        finished_at: 0.0,
                        hold_seconds: hold,
                        fade_start_time: 0.0,
                        fade_duration: ANNOTATION_FADE_DURATION,
                        current_alpha: 1.0,
                        fade_offset_y: 0.0,
                        last_rendered_dark_mix: -1.0,
                        last_rendered_visible_len: usize::MAX,
                        last_rendered_hover_alpha: -1.0,
                        last_rendered_close_hover_alpha: -1.0,
                        note_panel: None,
                        effect_view: None,
                        content_view: None,
                    };
                    if st.overlay.screen_notes.len() >= MAX_SCREEN_NOTES {
                        let mut oldest = st.overlay.screen_notes.remove(0);
                        oldest.teardown_panel();
                    }
                    st.overlay.screen_notes.push(note);
                    id
                };
                Self::create_and_place_glass_panel_for_note(state_rc, note_id, now);
                let mut st = state_rc.borrow_mut();
                if keep_existing {
                    let hold = st.circle_hold_sec;
                    st.sync_all_note_batch_hold(now, hold);
                }
                st.circle_phase = CirclePhase::Draw;
                st.circle_phase_start = now;
                st.overlay.use_live_trace = !auto_animate;
                st.overlay.stroke_alpha = 1.0;
                st.overlay.breath_phase = now * 3.0;
                st.overlay.last_painted_dirty_rect = rect_zero();
                st.circle_view.setNeedsDisplay(true);
                st.sync_glass_note_panels(now, 0.016);
                st.ensure_anim_timer_running();
                true
            }
            "annotate_text_step" => {
                let mut st = state_rc.borrow_mut();
                if let Some(note) = st.overlay.screen_notes.last_mut() {
                    if let Some(vis) = payload.visible_chars {
                        let total_u16 = note.full_text.encode_utf16().count();
                        let clamped = vis.min(total_u16);
                        let byte_len = utf16_prefix_byte_len(&note.full_text, clamped);
                        // Ensure we snap cleanly to a scalar boundary
                        note.visible_len_u16 = note.full_text[..byte_len].encode_utf16().count();
                    }
                    if let (Some(x), Some(y)) = (payload.x, payload.y) {
                        let pt = CGPoint::new(x, y);
                        note.pen_pos_cg = pt;
                        st.cur_x = pt.x;
                        st.cur_y = pt.y;
                        st.target_x = pt.x;
                        st.target_y = pt.y;
                        if st.desired_visible {
                            st.update_window_frame();
                        }
                    }
                    st.overlay.stroke_alpha = 1.0;
                    st.overlay.breath_phase = now * 3.0;
                    st.sync_glass_note_panels(now, 0.016);
                }
                true
            }
            "annotate_text_finish" => {
                let mut st = state_rc.borrow_mut();
                if let Some(h) = payload.hold_seconds {
                    st.circle_hold_sec = h.max(2.0);
                }
                let hold = st.circle_hold_sec.max(2.0);
                let next_fade = st.overlay.next_fifo_fade_start(now, hold);
                if let Some(note) = st.overlay.screen_notes.last_mut() {
                    note.visible_len_u16 = note.full_text.encode_utf16().count();
                    note.writing_active = false;
                    note.auto_animate = false;
                    note.finished_at = now;
                    note.hold_seconds = hold;
                    note.fade_start_time = next_fade;
                    note.fade_duration = ANNOTATION_FADE_DURATION;
                    note.current_alpha = 1.0;
                    note.fade_offset_y = 0.0;
                }
                st.sync_all_note_batch_hold(now, hold);
                st.circle_phase = CirclePhase::None;
                st.last_glide_step_time = 0.0;
                st.overlay.stroke_alpha = 1.0;
                st.sync_glass_note_panels(now, 0.016);
                st.ensure_anim_timer_running();
                true
            }
            _ => false,
        }
    }
}
