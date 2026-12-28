#![allow(dead_code)]

use objc2::rc::Retained;
use objc2_app_kit::{NSPanel, NSVisualEffectView};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use serde::Deserialize;

use crate::notes::HaloGlassNoteContentView;

pub const HALO_SYNTHETIC_EVENT_TAG: i64 = 0x48414C4F53594E54_i64;
pub const WINDOW_WIDTH: f64 = 480.0;
pub const WINDOW_HEIGHT: f64 = 112.0;
pub const HOTSPOT_X: f64 = 44.0;
pub const HOTSPOT_Y: f64 = 48.0;

pub const MAX_RIPPLES: usize = 6;
pub const MAX_TRAIL_POINTS: usize = 48;
pub const MAX_TRACE_POINTS: usize = 2048;
pub const MAX_COMMITTED_STROKES: usize = 32;
pub const MAX_SCREEN_NOTES: usize = 16;

pub const RIPPLE_DURATION: f64 = 0.34;
pub const CLICK_PRESS_DURATION: f64 = 0.15;
pub const TRAIL_LIFETIME: f64 = 0.19;
pub const SCROLL_EFFECT_DURATION: f64 = 0.44;
pub const DRAG_TRAIL_FADE_DURATION: f64 = 0.28;
pub const ANNOTATION_FADE_DURATION: f64 = 1.15;
pub const ANNOTATION_FAST_FADE_DURATION: f64 = 0.26;
pub const ANNOTATION_FIFO_STAGGER_SEC: f64 = 0.55;
pub const GLASS_NOTE_CORNER_RADIUS: f64 = 16.0;
pub const GLASS_NOTE_PADDING: f64 = 16.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VisualMode {
    Pointer,
    Waveform,
    Spinner,
    Live,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CirclePhase {
    None,
    Swoop,
    Draw,
    Hold,
    Fade,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnnotationStyle {
    Circle,
    Underline,
    Box,
    Arrow,
    Bracket,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RippleStyle {
    Left,
    Right,
    Detach,
    Drop,
}

#[derive(Debug, Clone, Copy)]
pub struct RippleEvent {
    pub active: bool,
    pub start_time: f64,
    pub style: RippleStyle,
}

impl Default for RippleEvent {
    fn default() -> Self {
        Self {
            active: false,
            start_time: 0.0,
            style: RippleStyle::Left,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct TrailSample {
    pub pt_cg: CGPoint,
    pub time: f64,
}

impl Default for TrailSample {
    fn default() -> Self {
        Self {
            pt_cg: CGPoint::new(0.0, 0.0),
            time: 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct TracePoint {
    pub pt_cg: CGPoint,
    pub move_to: bool,
}

impl Default for TracePoint {
    fn default() -> Self {
        Self {
            pt_cg: CGPoint::new(0.0, 0.0),
            move_to: false,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ArrowGeom {
    pub tail: CGPoint,
    pub ctrl: CGPoint,
    pub tip: CGPoint,
}

#[derive(Debug, Clone)]
pub struct CommittedStroke {
    pub points: Vec<TracePoint>,
    pub ink_r: f64,
    pub ink_g: f64,
    pub ink_b: f64,
    pub is_highlighter: bool,
    pub style: AnnotationStyle,
    pub center_cg: CGPoint,
    pub rx: f64,
    pub ry: f64,
    pub stroke_seed: f64,
    pub has_arrow_tail: bool,
    pub arrow_tail_cg: CGPoint,
    pub hint_label: String,
    pub finished_at: f64,
    pub hold_seconds: f64,
    pub fade_start_time: f64,
    pub fade_duration: f64,
    pub current_alpha: f64,
    pub hint_fade_offset_y: f64,
}

pub struct ScreenNote {
    pub id: u64,
    pub anchor_cg: CGPoint,
    pub full_text: String,
    /// Number of visible UTF-16 code units (matches Swift/ObjC NSString length contract).
    pub visible_len_u16: usize,
    pub max_width: f64,
    pub font_size: f64,
    pub ink_r: f64,
    pub ink_g: f64,
    pub ink_b: f64,
    pub writing_active: bool,
    pub auto_animate: bool,
    pub last_auto_step_time: f64,
    pub pen_pos_cg: CGPoint,
    pub cached_local_rect: CGRect,
    pub text_box_size: CGSize,
    pub card_size: CGSize,
    pub placed_screen_rect_cg: CGRect,
    pub layout_placed: bool,
    pub created_at: f64,
    pub appear_alpha: f64,
    pub hover_alpha: f64,
    pub close_hover_alpha: f64,
    pub is_hovered: bool,
    pub is_close_hovered: bool,
    pub user_dismissed: bool,
    pub finished_at: f64,
    pub hold_seconds: f64,
    pub fade_start_time: f64,
    pub fade_duration: f64,
    pub current_alpha: f64,
    pub fade_offset_y: f64,
    pub last_rendered_dark_mix: f64,
    pub last_rendered_visible_len: usize,
    pub last_rendered_hover_alpha: f64,
    pub last_rendered_close_hover_alpha: f64,
    pub note_panel: Option<Retained<NSPanel>>,
    pub effect_view: Option<Retained<NSVisualEffectView>>,
    pub content_view: Option<Retained<HaloGlassNoteContentView>>,
}

impl ScreenNote {
    pub fn teardown_panel(&mut self) {
        if let Some(panel) = self.note_panel.take() {
            panel.setIgnoresMouseEvents(true);
            panel.orderOut(None);
            panel.close();
        }
        self.effect_view = None;
        self.content_view = None;
    }
}

impl Drop for ScreenNote {
    fn drop(&mut self) {
        self.teardown_panel();
    }
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WireCmd {
    #[serde(default)]
    pub cmd: String,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub dx: Option<f64>,
    pub dy: Option<f64>,
    pub duration: Option<f64>,
    pub label: Option<String>,
    pub mode: Option<String>,
    pub level: Option<f64>,
    pub follow: Option<bool>,
    pub force_follow: Option<bool>,
    pub resume_from_last: Option<bool>,
    pub hold_seconds: Option<f64>,
    pub shape: Option<String>,
    pub style: Option<String>,
    pub ime: Option<String>,
    pub badge: Option<String>,
    pub fps: Option<i64>,
    pub mirror_system_cursor: Option<bool>,
    pub new_stroke: Option<bool>,
    pub progress: Option<f64>,
    pub color: Option<String>,
    pub keep_existing: Option<bool>,
    pub is_highlighter: Option<bool>,
    pub text: Option<String>,
    pub visible_chars: Option<usize>,
    pub font_size: Option<f64>,
    pub auto_animate: Option<bool>,
}

#[inline]
pub fn lerp_f(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

#[inline]
pub fn ease_in_out_cubic(t: f64) -> f64 {
    let x = t.clamp(0.0, 1.0);
    if x < 0.5 {
        4.0 * x * x * x
    } else {
        1.0 - (-2.0 * x + 2.0).powi(3) * 0.5
    }
}

#[inline]
pub fn ease_in_out_natural(t: f64) -> f64 {
    let x = t.clamp(0.0, 1.0);
    let t2 = x * x;
    let t3 = t2 * x;
    10.0 * t3 - 15.0 * t2 * t2 + 6.0 * t3 * t2
}

#[inline]
pub fn now_ref_sec() -> f64 {
    unsafe { objc2::msg_send![objc2::class!(NSDate), timeIntervalSinceReferenceDate] }
}
