mod tap_slots;
mod config;
mod event_tap;
mod labels;

pub use config::{default_live_toggle_config, default_stop_back_config, default_window_toggle_config, PttEvent, PttHotkeyConfig, PttPollResult};
pub(crate) use config::{physical_mouse_snapshot, PhysicalMouseSnapshot};
pub use event_tap::{begin_capture, cancel_capture, poll, start};

#[cfg(test)]
mod tests;
