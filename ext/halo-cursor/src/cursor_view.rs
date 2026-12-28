use std::cell::RefCell;
use std::rc::Weak;

use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{NSColor, NSRectFill, NSView};
use objc2_core_foundation::CGRect;
use objc2_foundation::NSObjectProtocol;

use crate::cg::{CGContextSetAllowsAntialiasing, CGContextSetShouldAntialias, current_cg_context};
use crate::controller::core::AppState;
use crate::cursor_view_draw::draw_cursor_hud;
use crate::types::{
    MAX_RIPPLES, RIPPLE_DURATION, RippleEvent, RippleStyle, SCROLL_EFFECT_DURATION, VisualMode,
    now_ref_sec,
};

pub struct CursorHudState {
    pub ripples: [RippleEvent; MAX_RIPPLES],
    pub status_label: String,
    pub status_badge: String,
    pub visual_mode: VisualMode,
    pub audio_level: f64,
    pub pop_scale: f64,
    pub pop_offset_y: f64,
    pub click_scale: f64,
    pub flight_scale: f64,
    pub tilt_angle_deg: f64,
    pub use_absolute_angle: bool,
    pub label_alpha: f64,
    pub dark_mix: f64,
    pub following_real_cursor: bool,
    pub is_dragging: bool,
    pub scroll_start_time: f64,
    pub scroll_duration: f64,
    pub scroll_dx: f64,
    pub scroll_dy: f64,
    pub typing_active: bool,
    pub typing_pulse_time: f64,
    pub ime_label: String,
    pub cursor_shape: String,
    pub mirror_system_cursor: bool,
    pub hotkey_active: bool,
}

impl CursorHudState {
    pub fn new(dark_mix: f64) -> Self {
        Self {
            ripples: [RippleEvent::default(); MAX_RIPPLES],
            status_label: String::new(),
            status_badge: String::new(),
            visual_mode: VisualMode::Pointer,
            audio_level: 0.0,
            pop_scale: 0.25,
            pop_offset_y: 8.0,
            click_scale: 1.0,
            flight_scale: 1.0,
            tilt_angle_deg: 0.0,
            use_absolute_angle: false,
            label_alpha: 0.0,
            dark_mix,
            following_real_cursor: false,
            is_dragging: false,
            scroll_start_time: 0.0,
            scroll_duration: SCROLL_EFFECT_DURATION,
            scroll_dx: 0.0,
            scroll_dy: 0.0,
            typing_active: false,
            typing_pulse_time: 0.0,
            ime_label: String::new(),
            cursor_shape: "arrow".to_string(),
            mirror_system_cursor: false,
            hotkey_active: false,
        }
    }

    pub fn trigger_ripple(&mut self, now: f64, style: RippleStyle) {
        let mut slot = 0usize;
        let mut oldest = f64::MAX;
        for (i, r) in self.ripples.iter().enumerate() {
            if !r.active {
                slot = i;
                break;
            }
            if r.start_time < oldest {
                oldest = r.start_time;
                slot = i;
            }
        }
        self.ripples[slot] = RippleEvent {
            active: true,
            start_time: now,
            style,
        };
    }

    pub fn has_active_ripples(&mut self, now: f64) -> bool {
        let mut any = false;
        for r in &mut self.ripples {
            if r.active {
                if now - r.start_time >= RIPPLE_DURATION {
                    r.active = false;
                } else {
                    any = true;
                }
            }
        }
        any
    }

    pub fn has_active_scroll(&mut self, now: f64) -> bool {
        if self.scroll_start_time <= 0.0 {
            return false;
        }
        let dur = self.scroll_duration.max(0.28);
        if now - self.scroll_start_time >= dur {
            self.scroll_start_time = 0.0;
            return false;
        }
        true
    }
}

pub struct CursorViewIvars {
    pub state: Weak<RefCell<AppState>>,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "HaloCursorView"]
    #[ivars = CursorViewIvars]
    pub struct HaloCursorView;

    unsafe impl NSObjectProtocol for HaloCursorView {}

    impl HaloCursorView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> Bool {
            Bool::YES
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, dirty_rect: CGRect) {
            NSColor::clearColor().set();
            NSRectFill(dirty_rect);
            let Some(state_rc) = self.ivars().state.upgrade() else {
                return;
            };
            let ctx = current_cg_context();
            if ctx.is_null() {
                return;
            }
            unsafe {
                CGContextSetAllowsAntialiasing(ctx, true);
                CGContextSetShouldAntialias(ctx, true);
            }
            let now = now_ref_sec();
            let st = state_rc.borrow();
            draw_cursor_hud(&st.hud, ctx, now);
        }
    }
);

impl HaloCursorView {
    pub fn new(mtm: MainThreadMarker, frame: CGRect, state: Weak<RefCell<AppState>>) -> Retained<Self> {
        let this = mtm.alloc::<Self>().set_ivars(CursorViewIvars { state });
        unsafe { msg_send![super(this), initWithFrame: frame] }
    }
}
