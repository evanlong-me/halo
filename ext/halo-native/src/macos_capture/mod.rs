//! Pure-Rust macOS ScreenCaptureKit, mic/Automation TCC auth, window shareability,
//! persistent 5fps real-time video stream, action epochs, contact sheets, and snapshot capture.
//! Completely replaces `ext/halo-native/helper/bridge/bridge_capture_*.m` and `libhalo_macos_bridge.a`.

mod auth_share;
mod contact;
mod epoch;
mod pixels;
mod sck_config;
mod snapshot;
mod stream;
mod stream_fresh;

pub(crate) use auth_share::{
    automation_check_system_events, ensure_windows_shareable, mic_check_auth, mic_request_auth,
};
pub(crate) use contact::compose_contact_sheet_json;
pub(crate) use epoch::{
    capture_mark_action_end, capture_mark_action_start, capture_mark_action_start_at,
    capture_reset_action_epoch,
};
pub(crate) use pixels::release_cg_image;
pub(crate) use snapshot::capture_screens_json;
pub(crate) use stream_fresh::{
    capture_stream_mark_baseline, capture_stream_pulse_json, capture_stream_stop,
    stream_grab_fresh_cgimage,
};

pub(crate) fn active_system_overlays_json() -> String {
    r#"{"overlays":[]}"#.to_string()
}
