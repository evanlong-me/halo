//! Built-in macOS UI & tactile sound effects controller (100% pure Rust in-process CoreAudio).
//! Enforces Halo's unified `soundEffectsEnabled` toggle across both Rust native automation
//! (simulated mouse clicks, cursor pointing) and TypeScript UI interactions.

use std::sync::atomic::{AtomicBool, Ordering};

static SFX_ENABLED: AtomicBool = AtomicBool::new(true);

pub fn set_enabled(enabled: bool) {
    SFX_ENABLED.store(enabled, Ordering::Relaxed);
}

pub fn is_enabled() -> bool {
    SFX_ENABLED.load(Ordering::Relaxed)
}

pub fn play(sound: &str) -> Result<(), String> {
    if cfg!(test) || !is_enabled() {
        return Ok(());
    }
    let valid = matches!(
        sound,
        "send"
            | "back"
            | "confirm"
            | "click"
            | "key"
            | "point"
            | "ptt_start"
            | "ptt_stop"
            | "call_start"
            | "call_end"
            | "done"
            | "stop"
            | "error"
    );
    if !valid {
        return Ok(());
    }

    crate::audio_native::sfx_play(sound)
}
