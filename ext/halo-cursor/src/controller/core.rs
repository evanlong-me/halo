use std::cell::RefCell;
use std::ffi::c_void;
use std::rc::{Rc, Weak};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSEvent, NSEventMask, NSScreen, NSWindow,
    NSWindowCollectionBehavior, NSWindowSharingType, NSWindowStyleMask,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{
    NSDistributedNotificationCenter, NSObject, NSObjectProtocol, NSString, NSTimer,
};

use crate::cg::{
    CFMachPortCreateRunLoopSource, CFMachPortInvalidate, CFMachPortRef, CFRelease,
    CFRunLoopAddSource, CFRunLoopGetMain, CFRunLoopRemoveSource, CFRunLoopSourceRef,
    CGEventGetIntegerValueField, CGEventGetLocation, CGEventRef, CGEventTapCreate, CGEventTapEnable,
    CGEventTapProxy, is_system_dark_mode, kCFAllocatorDefault, kCFRunLoopCommonModes,
    kCGEventLeftMouseDragged, kCGEventMouseMoved, kCGEventOtherMouseDragged,
    kCGEventRightMouseDragged, kCGEventSourceUserData, kCGEventTapDisabledByTimeout,
    kCGEventTapDisabledByUserInput, kCGEventTapOptionListenOnly, kCGHeadInsertEventTap,
    kCGSessionEventTap,
};
use crate::controller::window::primary_screen_height_for;
use crate::cursor_view::{CursorHudState, HaloCursorView};
use crate::overlay::draw::HaloCircleOverlayView;
use crate::overlay::state::OverlayState;
use crate::types::{
    CirclePhase, HALO_SYNTHETIC_EVENT_TAG, WINDOW_HEIGHT, WINDOW_WIDTH, now_ref_sec,
};

const NS_SCREEN_SAVER_WINDOW_LEVEL: isize = 1000;

pub struct TickTargetIvars {
    pub state: Weak<RefCell<AppState>>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "HaloCursorTickTarget"]
    #[ivars = TickTargetIvars]
    pub struct HaloTickTarget;

    unsafe impl NSObjectProtocol for HaloTickTarget {}

    impl HaloTickTarget {
        #[unsafe(method(tick:))]
        fn tick(&self, _timer: *mut AnyObject) {
            if let Some(rc) = self.ivars().state.upgrade() {
                AppState::on_tick(&rc);
            }
        }

        #[unsafe(method(handleSystemThemeChanged:))]
        fn handle_system_theme_changed(&self, _note: *mut AnyObject) {
            if let Some(rc) = self.ivars().state.upgrade() {
                rc.borrow_mut().handle_system_theme_changed();
            }
        }
    }
);

impl HaloTickTarget {
    pub fn new(mtm: MainThreadMarker, state: Weak<RefCell<AppState>>) -> Retained<Self> {
        let this = mtm.alloc::<Self>().set_ivars(TickTargetIvars { state });
        unsafe { msg_send![super(this), init] }
    }
}

unsafe extern "C" fn mouse_tap_callback(
    _proxy: CGEventTapProxy,
    event_type: u32,
    event: CGEventRef,
    user_info: *mut c_void,
) -> CGEventRef {
    if user_info.is_null() {
        return event;
    }
    let weak_ptr = user_info as *const Weak<RefCell<AppState>>;
    let Some(rc) = (unsafe { (*weak_ptr).upgrade() }) else {
        return event;
    };
    if event_type == kCGEventTapDisabledByTimeout || event_type == kCGEventTapDisabledByUserInput {
        let tap = rc.borrow().mouse_event_tap;
        if !tap.is_null() {
            unsafe { CGEventTapEnable(tap, true) };
        }
        return event;
    }
    if unsafe { CGEventGetIntegerValueField(event, kCGEventSourceUserData) }
        == HALO_SYNTHETIC_EVENT_TAG
    {
        return event;
    }
    let pt = unsafe { CGEventGetLocation(event) };
    if let Ok(mut st) = rc.try_borrow_mut() {
        st.snap_follow_to_cg(pt);
    }
    event
}

pub struct AppState {
    pub mtm: MainThreadMarker,
    pub window: Retained<NSWindow>,
    pub cursor_view: Retained<HaloCursorView>,
    pub circle_window: Retained<NSWindow>,
    pub circle_view: Retained<HaloCircleOverlayView>,
    pub tick_target: Option<Retained<HaloTickTarget>>,
    pub anim_timer: Option<Retained<NSTimer>>,
    pub anim_activity_token: Option<Retained<ProtocolObject<dyn NSObjectProtocol>>>,
    pub last_tick_time: f64,
    pub last_theme_check_time: f64,

    pub overlay: OverlayState,
    pub hud: CursorHudState,

    pub cur_x: f64,
    pub cur_y: f64,
    pub vel_x: f64,
    pub vel_y: f64,
    pub target_x: f64,
    pub target_y: f64,
    pub cur_dark_mix: f64,
    pub target_dark_mix: f64,

    pub desired_visible: bool,
    pub follow_mouse: bool,
    pub detached_for_task: bool,
    pub has_resume_pos: bool,
    pub resume_pos_cg: CGPoint,
    pub cur_alpha: f64,
    pub pop_scale: f64,
    pub pop_vel: f64,
    pub pop_offset_y: f64,
    pub pop_offset_vel: f64,
    pub tilt_deg: f64,
    pub cur_audio_level: f64,
    pub target_audio_level: f64,
    pub hide_start_time: f64,
    pub click_start_time: f64,
    pub initialized_pos: bool,

    pub returning_home: bool,
    pub return_start_time: f64,
    pub return_duration: f64,
    pub return_start: CGPoint,
    pub return_arc_h: f64,

    pub bezier_active: bool,
    pub bezier_start_time: f64,
    pub bezier_duration: f64,
    pub bezier_start: CGPoint,
    pub bezier_control: CGPoint,
    pub bezier_end: CGPoint,
    pub bezier_rocket_mode: bool,
    pub pending_arrival_shape: Option<String>,
    pub pending_arrival_action: Option<String>,
    pub pending_scroll_dx: f64,
    pub pending_scroll_dy: f64,
    pub pending_scroll_duration: f64,

    pub is_dragging: bool,
    pub drag_fade_start_time: f64,
    pub mirror_system_cursor: bool,
    pub last_glide_step_time: f64,

    pub circle_phase: CirclePhase,
    pub circle_center: CGPoint,
    pub circle_rx: f64,
    pub circle_ry: f64,
    pub circle_phase_start: f64,
    pub circle_hold_sec: f64,
    pub circle_command_time: f64,
    pub last_active_command_time: f64,

    pub mouse_move_monitor: Option<Retained<AnyObject>>,
    pub mouse_event_tap: CFMachPortRef,
    pub mouse_event_tap_source: CFRunLoopSourceRef,
    pub mouse_tap_user_info: *mut Weak<RefCell<AppState>>,
    pub cached_primary_h: f64,
    pub last_win_x: f64,
    pub last_win_y: f64,
    pub last_idle_redraw_time: f64,
    pub last_circle_breath_redraw_time: f64,
    pub target_fps: i64,
}

impl AppState {
    pub fn create(mtm: MainThreadMarker) -> Rc<RefCell<Self>> {
        let screen_frame = NSScreen::mainScreen(mtm)
            .map(|s| s.frame())
            .unwrap_or_else(|| CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(1440.0, 900.0)));
        let boot_dark = if is_system_dark_mode(mtm) { 1.0 } else { 0.0 };
        let now = now_ref_sec();
        let behavior = NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle;

        let circle_window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                mtm.alloc::<NSWindow>(),
                screen_frame,
                NSWindowStyleMask::Borderless,
                NSBackingStoreType::Buffered,
                true,
            )
        };
        circle_window.setTitle(&NSString::from_str("__halo_circle_overlay__"));
        circle_window.setSharingType(NSWindowSharingType::ReadOnly);
        circle_window.setOpaque(false);
        circle_window.setBackgroundColor(Some(&NSColor::clearColor()));
        circle_window.setHasShadow(false);
        circle_window.setIgnoresMouseEvents(true);
        circle_window.setLevel(NS_SCREEN_SAVER_WINDOW_LEVEL);
        circle_window.setCollectionBehavior(behavior);

        let hud_rect = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(WINDOW_WIDTH, WINDOW_HEIGHT));
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                mtm.alloc::<NSWindow>(),
                hud_rect,
                NSWindowStyleMask::Borderless,
                NSBackingStoreType::Buffered,
                true,
            )
        };
        window.setTitle(&NSString::from_str("__halo_cursor_overlay__"));
        window.setSharingType(NSWindowSharingType::ReadOnly);
        window.setOpaque(false);
        window.setBackgroundColor(Some(&NSColor::clearColor()));
        window.setHasShadow(false);
        window.setIgnoresMouseEvents(true);
        window.setLevel(NS_SCREEN_SAVER_WINDOW_LEVEL + 1);
        window.setCollectionBehavior(behavior);
        window.setAlphaValue(0.0);

        let circle_frame = CGRect::new(CGPoint::new(0.0, 0.0), screen_frame.size);
        let init_x = screen_frame.size.width * 0.5;
        let init_y = screen_frame.size.height * 0.45;
        let primary_h = primary_screen_height_for(mtm);

        // Create temporary views with empty Weak, then wire actual Weak below.
        let circle_view = HaloCircleOverlayView::new(mtm, circle_frame, Weak::new());
        let cursor_view = HaloCursorView::new(mtm, hud_rect, Weak::new());

        let state_rc = Rc::new(RefCell::new(Self {
            mtm,
            window: window.clone(),
            cursor_view: cursor_view.clone(),
            circle_window: circle_window.clone(),
            circle_view: circle_view.clone(),
            tick_target: None,
            anim_timer: None,
            anim_activity_token: None,
            last_tick_time: now,
            last_theme_check_time: now,
            overlay: OverlayState::new(screen_frame.size, boot_dark),
            hud: CursorHudState::new(boot_dark),
            cur_x: init_x,
            cur_y: init_y,
            vel_x: 0.0,
            vel_y: 0.0,
            target_x: init_x,
            target_y: init_y,
            cur_dark_mix: boot_dark,
            target_dark_mix: boot_dark,
            desired_visible: false,
            follow_mouse: false,
            detached_for_task: false,
            has_resume_pos: false,
            resume_pos_cg: CGPoint::new(0.0, 0.0),
            cur_alpha: 0.0,
            pop_scale: 0.25,
            pop_vel: 0.0,
            pop_offset_y: 8.0,
            pop_offset_vel: 0.0,
            tilt_deg: 0.0,
            cur_audio_level: 0.0,
            target_audio_level: 0.0,
            hide_start_time: 0.0,
            click_start_time: 0.0,
            initialized_pos: false,
            returning_home: false,
            return_start_time: 0.0,
            return_duration: 0.0,
            return_start: CGPoint::new(0.0, 0.0),
            return_arc_h: 0.0,
            bezier_active: false,
            bezier_start_time: 0.0,
            bezier_duration: 0.0,
            bezier_start: CGPoint::new(0.0, 0.0),
            bezier_control: CGPoint::new(0.0, 0.0),
            bezier_end: CGPoint::new(0.0, 0.0),
            bezier_rocket_mode: false,
            pending_arrival_shape: None,
            pending_arrival_action: None,
            pending_scroll_dx: 0.0,
            pending_scroll_dy: 0.0,
            pending_scroll_duration: 0.0,
            is_dragging: false,
            drag_fade_start_time: 0.0,
            mirror_system_cursor: false,
            last_glide_step_time: 0.0,
            circle_phase: CirclePhase::None,
            circle_center: CGPoint::new(0.0, 0.0),
            circle_rx: 0.0,
            circle_ry: 0.0,
            circle_phase_start: 0.0,
            circle_hold_sec: 0.0,
            circle_command_time: 0.0,
            last_active_command_time: 0.0,
            mouse_move_monitor: None,
            mouse_event_tap: std::ptr::null_mut(),
            mouse_event_tap_source: std::ptr::null_mut(),
            mouse_tap_user_info: std::ptr::null_mut(),
            cached_primary_h: primary_h,
            last_win_x: -1e9,
            last_win_y: -1e9,
            last_idle_redraw_time: 0.0,
            last_circle_breath_redraw_time: 0.0,
            target_fps: 120,
        }));

        let weak = Rc::downgrade(&state_rc);
        let real_circle_view = HaloCircleOverlayView::new(mtm, circle_frame, weak.clone());
        let real_cursor_view = HaloCursorView::new(mtm, hud_rect, weak.clone());
        circle_window.setContentView(Some(&real_circle_view));
        window.setContentView(Some(&real_cursor_view));

        let tick_target = HaloTickTarget::new(mtm, weak.clone());
        unsafe {
            let center = NSDistributedNotificationCenter::defaultCenter();
            let name = NSString::from_str("AppleInterfaceThemeChangedNotification");
            center.addObserver_selector_name_object(
                &tick_target,
                sel!(handleSystemThemeChanged:),
                Some(&name),
                None,
            );
        }

        let tap_user_info = Box::into_raw(Box::new(weak.clone()));
        let cg_mask = (1u64 << kCGEventMouseMoved)
            | (1u64 << kCGEventLeftMouseDragged)
            | (1u64 << kCGEventRightMouseDragged)
            | (1u64 << kCGEventOtherMouseDragged);
        let tap = unsafe {
            CGEventTapCreate(
                kCGSessionEventTap,
                kCGHeadInsertEventTap,
                kCGEventTapOptionListenOnly,
                cg_mask,
                Some(mouse_tap_callback),
                tap_user_info.cast(),
            )
        };
        let mut tap_source: CFRunLoopSourceRef = std::ptr::null_mut();
        let mut monitor: Option<Retained<AnyObject>> = None;
        if !tap.is_null() {
            tap_source = unsafe { CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) };
            if !tap_source.is_null() {
                unsafe {
                    CFRunLoopAddSource(CFRunLoopGetMain(), tap_source, kCFRunLoopCommonModes);
                    CGEventTapEnable(tap, true);
                }
            }
        } else {
            let weak_mon = weak.clone();
            let block = RcBlock::new(move |_ev: std::ptr::NonNull<NSEvent>| {
                if let Some(rc) = weak_mon.upgrade() {
                    if let Ok(mut st) = rc.try_borrow_mut() {
                        st.sync_follow_mouse_immediately();
                    }
                }
            });
            let mask = NSEventMask::MouseMoved
                | NSEventMask::LeftMouseDragged
                | NSEventMask::RightMouseDragged
                | NSEventMask::OtherMouseDragged;
            monitor = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &block);
        }

        {
            let mut st = state_rc.borrow_mut();
            st.circle_view = real_circle_view;
            st.cursor_view = real_cursor_view;
            st.tick_target = Some(tick_target);
            st.mouse_event_tap = tap;
            st.mouse_event_tap_source = tap_source;
            st.mouse_tap_user_info = tap_user_info;
            st.mouse_move_monitor = monitor;
            st.update_window_frame();
        }
        state_rc
    }
}

impl Drop for AppState {
    fn drop(&mut self) {
        self.pause_anim_timer();
        if let Some(ref target) = self.tick_target {
            unsafe {
                NSDistributedNotificationCenter::defaultCenter().removeObserver(target);
            }
        }
        if !self.mouse_event_tap_source.is_null() {
            unsafe {
                CFRunLoopRemoveSource(
                    CFRunLoopGetMain(),
                    self.mouse_event_tap_source,
                    kCFRunLoopCommonModes,
                );
                CFRelease(self.mouse_event_tap_source.cast());
            }
            self.mouse_event_tap_source = std::ptr::null_mut();
        }
        if !self.mouse_event_tap.is_null() {
            unsafe {
                CFMachPortInvalidate(self.mouse_event_tap);
                CFRelease(self.mouse_event_tap.cast());
            }
            self.mouse_event_tap = std::ptr::null_mut();
        }
        if !self.mouse_tap_user_info.is_null() {
            unsafe {
                drop(Box::from_raw(self.mouse_tap_user_info));
            }
            self.mouse_tap_user_info = std::ptr::null_mut();
        }
        if let Some(mon) = self.mouse_move_monitor.take() {
            unsafe {
                NSEvent::removeMonitor(&mon);
            }
        }
    }
}
