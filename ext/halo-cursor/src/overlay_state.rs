use std::f64::consts::PI;

use objc2_core_foundation::{CGPoint, CGRect, CGSize};

use crate::geometry::{compute_arrow_geom, hand_drawn_box_point, hand_drawn_point, quad_bezier};
use crate::types::{
    ANNOTATION_FADE_DURATION, ANNOTATION_FAST_FADE_DURATION, ANNOTATION_FIFO_STAGGER_SEC,
    AnnotationStyle, CommittedStroke, MAX_COMMITTED_STROKES, MAX_TRACE_POINTS, MAX_TRAIL_POINTS,
    ScreenNote, TRAIL_LIFETIME, TracePoint, TrailSample, lerp_f,
};

pub struct OverlayState {
    pub screen_origin_cg: CGPoint,
    pub view_size: CGSize,
    pub center_cg: CGPoint,
    pub rx: f64,
    pub ry: f64,
    pub annotation_style: AnnotationStyle,
    pub stroke_seed: f64,
    pub draw_progress: f64,
    pub stroke_alpha: f64,
    pub dark_mix: f64,
    pub breath_phase: f64,
    pub use_live_trace: bool,
    pub drawing_live: bool,
    pub active_ink_r: f64,
    pub active_ink_g: f64,
    pub active_ink_b: f64,
    pub active_is_highlighter: bool,
    pub trail: Vec<TrailSample>,
    pub trace_points: Vec<TracePoint>,
    pub committed_strokes: Vec<CommittedStroke>,
    pub screen_notes: Vec<ScreenNote>,
    pub hint_label: String,
    pub hint_alpha: f64,
    pub hint_offset_y: f64,
    pub drag_start_cg: CGPoint,
    pub drag_end_cg: CGPoint,
    pub drag_alpha: f64,
    pub last_painted_dirty_rect: CGRect,
    pub next_note_id: u64,
}

impl OverlayState {
    pub fn new(view_size: CGSize, dark_mix: f64) -> Self {
        Self {
            screen_origin_cg: CGPoint::new(0.0, 0.0),
            view_size,
            center_cg: CGPoint::new(0.0, 0.0),
            rx: 0.0,
            ry: 0.0,
            annotation_style: AnnotationStyle::Circle,
            stroke_seed: 0.0,
            draw_progress: 0.0,
            stroke_alpha: 0.0,
            dark_mix,
            breath_phase: 0.0,
            use_live_trace: false,
            drawing_live: false,
            active_ink_r: 1.0,
            active_ink_g: 0.38,
            active_ink_b: 0.20,
            active_is_highlighter: false,
            trail: Vec::with_capacity(MAX_TRAIL_POINTS),
            trace_points: Vec::with_capacity(256),
            committed_strokes: Vec::with_capacity(MAX_COMMITTED_STROKES),
            screen_notes: Vec::new(),
            hint_label: String::new(),
            hint_alpha: 0.0,
            hint_offset_y: 0.0,
            drag_start_cg: CGPoint::new(0.0, 0.0),
            drag_end_cg: CGPoint::new(0.0, 0.0),
            drag_alpha: 0.0,
            last_painted_dirty_rect: CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(0.0, 0.0)),
            next_note_id: 1,
        }
    }

    pub fn alloc_note_id(&mut self) -> u64 {
        let id = self.next_note_id;
        self.next_note_id = self.next_note_id.saturating_add(1);
        id
    }

    pub fn append_trail_point(&mut self, pt_cg: CGPoint, now: f64) {
        if let Some(prev) = self.trail.last() {
            if (pt_cg.x - prev.pt_cg.x).hypot(pt_cg.y - prev.pt_cg.y) < 3.5 {
                return;
            }
        }
        if self.trail.len() >= MAX_TRAIL_POINTS {
            self.trail.remove(0);
        }
        self.trail.push(TrailSample { pt_cg, time: now });
    }

    pub fn prune_trail(&mut self, now: f64) -> bool {
        if self.trail.is_empty() {
            return false;
        }
        self.trail.retain(|s| (now - s.time) < TRAIL_LIFETIME);
        !self.trail.is_empty()
    }

    pub fn clear_trail(&mut self) {
        self.trail.clear();
    }

    pub fn reset_live_trace(&mut self) {
        self.trace_points.clear();
    }

    pub fn has_live_trace(&self) -> bool {
        !self.trace_points.is_empty()
    }

    pub fn append_live_trace_point(&mut self, pt_cg: CGPoint, move_to: bool) {
        if self.trace_points.len() >= MAX_TRACE_POINTS {
            return;
        }
        if !move_to {
            if let Some(prev) = self.trace_points.last() {
                if (pt_cg.x - prev.pt_cg.x).hypot(pt_cg.y - prev.pt_cg.y) < 0.6 {
                    return;
                }
            }
        }
        let actual_move_to = move_to || self.trace_points.is_empty();
        self.trace_points.push(TracePoint {
            pt_cg,
            move_to: actual_move_to,
        });
    }

    pub fn next_fifo_fade_start(&self, now: f64, hold_sec: f64) -> f64 {
        let safe_hold = hold_sec.max(1.2);
        let mut candidate = now + safe_hold;
        let mut max_prev = 0.0_f64;
        for layer in &self.committed_strokes {
            if layer.fade_duration <= ANNOTATION_FAST_FADE_DURATION + 0.05 {
                continue;
            }
            if layer.fade_start_time > max_prev {
                max_prev = layer.fade_start_time;
            }
        }
        for note in &self.screen_notes {
            if note.writing_active || note.fade_duration <= ANNOTATION_FAST_FADE_DURATION + 0.05 {
                continue;
            }
            if note.fade_start_time > max_prev {
                max_prev = note.fade_start_time;
            }
        }
        if max_prev > 0.0 {
            candidate = candidate.max(max_prev + ANNOTATION_FIFO_STAGGER_SEC);
        }
        candidate
    }

    pub fn populate_fallback_trace_points(&mut self) {
        self.trace_points.clear();
        let origin = self.screen_origin_cg;
        let local_center = CGPoint::new(self.center_cg.x - origin.x, self.center_cg.y - origin.y);
        let seed = self.stroke_seed;
        match self.annotation_style {
            AnnotationStyle::Underline => {
                let view_h = self.view_size.height;
                let base_y = (local_center.y + self.ry.min(34.0) + 5.0).min(view_h - 16.0);
                let x0 = local_center.x - self.rx;
                let x1 = local_center.x + self.rx;
                let steps = 56;
                for i in 0..=steps {
                    let t = i as f64 / steps as f64;
                    let px = lerp_f(x0, x1, t);
                    let py = base_y - 2.4 * (t * PI).sin() + 1.5 * (t * PI * 2.8 + seed).sin();
                    self.append_live_trace_point(CGPoint::new(px + origin.x, py + origin.y), i == 0);
                }
            }
            AnnotationStyle::Box => {
                let steps = 96;
                for i in 0..=steps {
                    let t = i as f64 / steps as f64;
                    let p = hand_drawn_box_point(local_center, self.rx, self.ry, t, seed);
                    self.append_live_trace_point(CGPoint::new(p.x + origin.x, p.y + origin.y), i == 0);
                }
            }
            AnnotationStyle::Arrow => {
                let g = compute_arrow_geom(local_center, self.rx, self.ry, self.view_size, seed);
                let shaft_steps = 44;
                for i in 0..=shaft_steps {
                    let t = i as f64 / shaft_steps as f64;
                    let p = quad_bezier(g.tail, g.ctrl, g.tip, t);
                    self.append_live_trace_point(CGPoint::new(p.x + origin.x, p.y + origin.y), i == 0);
                }
                let angle = (g.tip.y - g.ctrl.y).atan2(g.tip.x - g.ctrl.x);
                let head_len = 15.5;
                let w1 = CGPoint::new(
                    g.tip.x + (angle + PI - 0.48).cos() * head_len,
                    g.tip.y + (angle + PI - 0.48).sin() * head_len,
                );
                let w2 = CGPoint::new(
                    g.tip.x + (angle + PI + 0.48).cos() * head_len,
                    g.tip.y + (angle + PI + 0.48).sin() * head_len,
                );
                let tip_cg = CGPoint::new(g.tip.x + origin.x, g.tip.y + origin.y);
                self.append_live_trace_point(tip_cg, true);
                self.append_live_trace_point(CGPoint::new(w1.x + origin.x, w1.y + origin.y), false);
                self.append_live_trace_point(tip_cg, true);
                self.append_live_trace_point(CGPoint::new(w2.x + origin.x, w2.y + origin.y), false);
            }
            AnnotationStyle::Circle | AnnotationStyle::Bracket => {
                let steps = 96;
                for i in 0..=steps {
                    let t = i as f64 / steps as f64;
                    let p = hand_drawn_point(local_center, self.rx, self.ry, t, seed);
                    self.append_live_trace_point(CGPoint::new(p.x + origin.x, p.y + origin.y), i == 0);
                }
            }
        }
    }

    pub fn commit_current_live_trace(&mut self, now: f64, hold_sec: f64) {
        if self.trace_points.is_empty() && !self.use_live_trace && self.draw_progress > 0.01 {
            self.populate_fallback_trace_points();
        }
        if self.trace_points.is_empty() {
            self.drawing_live = false;
            self.draw_progress = 0.0;
            self.hint_label.clear();
            self.hint_alpha = 0.0;
            return;
        }
        let has_arrow_tail =
            self.annotation_style == AnnotationStyle::Arrow && self.trace_points.len() >= 2;
        let arrow_tail_cg = if has_arrow_tail {
            self.trace_points[0].pt_cg
        } else {
            CGPoint::new(0.0, 0.0)
        };
        let hold_clamped = hold_sec.max(1.2);
        let fade_start_time = self.next_fifo_fade_start(now, hold_clamped);
        let layer = CommittedStroke {
            points: std::mem::take(&mut self.trace_points),
            ink_r: self.active_ink_r,
            ink_g: self.active_ink_g,
            ink_b: self.active_ink_b,
            is_highlighter: self.active_is_highlighter,
            style: self.annotation_style,
            center_cg: self.center_cg,
            rx: self.rx,
            ry: self.ry,
            stroke_seed: self.stroke_seed,
            has_arrow_tail,
            arrow_tail_cg,
            hint_label: std::mem::take(&mut self.hint_label),
            finished_at: now,
            hold_seconds: hold_clamped,
            fade_start_time,
            fade_duration: ANNOTATION_FADE_DURATION,
            current_alpha: 1.0,
            hint_fade_offset_y: 0.0,
        };
        if self.committed_strokes.len() >= MAX_COMMITTED_STROKES {
            self.committed_strokes.remove(0);
        }
        self.committed_strokes.push(layer);
        self.drawing_live = false;
        self.draw_progress = 0.0;
        self.hint_alpha = 0.0;
        self.hint_offset_y = 0.0;
    }

    pub fn begin_fast_fade_existing_layers(&mut self, now: f64) {
        if !self.trace_points.is_empty() || (!self.use_live_trace && self.draw_progress > 0.01) {
            self.commit_current_live_trace(now, 1.2);
        }
        for layer in &mut self.committed_strokes {
            if layer.fade_duration > ANNOTATION_FAST_FADE_DURATION + 0.05 {
                layer.fade_start_time = now;
                layer.fade_duration = ANNOTATION_FAST_FADE_DURATION;
            }
        }
        for note in &mut self.screen_notes {
            note.writing_active = false;
            note.auto_animate = false;
            if note.fade_duration > ANNOTATION_FAST_FADE_DURATION + 0.05 {
                note.fade_start_time = now;
                note.fade_duration = ANNOTATION_FAST_FADE_DURATION;
            }
        }
    }

    pub fn refresh_hold_for_existing_layers(&mut self, now: f64, hold_sec: f64) {
        #[derive(Clone, Copy)]
        enum ItemRef {
            Stroke(usize),
            Note(usize),
        }
        let mut items: Vec<(f64, ItemRef)> = Vec::new();
        for (idx, layer) in self.committed_strokes.iter().enumerate() {
            if layer.fade_duration > ANNOTATION_FAST_FADE_DURATION + 0.05 {
                items.push((layer.fade_start_time, ItemRef::Stroke(idx)));
            }
        }
        for (idx, note) in self.screen_notes.iter().enumerate() {
            if !note.writing_active && note.fade_duration > ANNOTATION_FAST_FADE_DURATION + 0.05 {
                items.push((note.fade_start_time, ItemRef::Note(idx)));
            }
        }
        if items.is_empty() {
            return;
        }
        items.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        let min_first = now + (hold_sec.min(6.0) * 0.65).max(2.0);
        let mut prev_fade = 0.0_f64;
        for (_, item) in items {
            match item {
                ItemRef::Stroke(idx) => {
                    let layer = &mut self.committed_strokes[idx];
                    if layer.fade_start_time > 0.0
                        && now > layer.fade_start_time + layer.fade_duration * 0.45
                    {
                        continue;
                    }
                    let target = if prev_fade > 0.0 {
                        layer.fade_start_time.max(prev_fade + ANNOTATION_FIFO_STAGGER_SEC)
                    } else {
                        layer.fade_start_time.max(min_first)
                    };
                    layer.fade_start_time = target;
                    if now < target {
                        layer.current_alpha = 1.0;
                        layer.hint_fade_offset_y = 0.0;
                    }
                    prev_fade = target;
                }
                ItemRef::Note(idx) => {
                    let note = &mut self.screen_notes[idx];
                    if note.fade_start_time > 0.0
                        && now > note.fade_start_time + note.fade_duration * 0.45
                    {
                        continue;
                    }
                    let target = if prev_fade > 0.0 {
                        note.fade_start_time.max(prev_fade + ANNOTATION_FIFO_STAGGER_SEC)
                    } else {
                        note.fade_start_time.max(min_first)
                    };
                    note.fade_start_time = target;
                    if now < target {
                        note.current_alpha = 1.0;
                        note.fade_offset_y = 0.0;
                    }
                    prev_fade = target;
                }
            }
        }
    }

    pub fn advance_committed_lifecycles(&mut self, now: f64) -> bool {
        let mut changed = false;
        let mut i = self.committed_strokes.len();
        while i > 0 {
            i -= 1;
            let layer = &mut self.committed_strokes[i];
            if layer.fade_start_time > 0.0 && now >= layer.fade_start_time {
                let dur = layer.fade_duration.max(0.18);
                let t = ((now - layer.fade_start_time) / dur).min(1.0);
                let smooth = t * t * (3.0 - 2.0 * t);
                layer.current_alpha = (1.0 - smooth).max(0.0).powf(1.18);
                layer.hint_fade_offset_y = -6.0 * smooth;
                changed = true;
                if t >= 1.0 || layer.current_alpha <= 0.004 {
                    self.committed_strokes.remove(i);
                }
            } else {
                layer.current_alpha = 1.0;
                layer.hint_fade_offset_y = 0.0;
            }
        }

        let mut j = self.screen_notes.len();
        while j > 0 {
            j -= 1;
            let remove = {
                let note = &mut self.screen_notes[j];
                if note.writing_active {
                    note.current_alpha = 1.0;
                    note.fade_offset_y = 0.0;
                    false
                } else if note.fade_start_time > 0.0 && now >= note.fade_start_time {
                    let dur = note.fade_duration.max(0.18);
                    let t = ((now - note.fade_start_time) / dur).min(1.0);
                    let smooth = t * t * (3.0 - 2.0 * t);
                    note.current_alpha = (1.0 - smooth).max(0.0).powf(1.18);
                    note.fade_offset_y = -6.0 * smooth;
                    changed = true;
                    t >= 1.0 || note.current_alpha <= 0.004
                } else {
                    note.current_alpha = 1.0;
                    note.fade_offset_y = 0.0;
                    false
                }
            };
            if remove {
                let mut note = self.screen_notes.remove(j);
                note.teardown_panel();
            }
        }
        changed
    }

    pub fn clear_all_layers(&mut self) {
        self.trace_points.clear();
        self.committed_strokes.clear();
        for note in &mut self.screen_notes {
            note.teardown_panel();
        }
        self.screen_notes.clear();
        self.drawing_live = false;
        self.active_is_highlighter = false;
        self.hint_label.clear();
    }

    pub fn has_any_annotation_content(&self) -> bool {
        !self.trace_points.is_empty()
            || !self.committed_strokes.is_empty()
            || !self.screen_notes.is_empty()
    }
}
