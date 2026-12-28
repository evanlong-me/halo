//! Native macOS system bridge for Halo (NSH mixed app).

pub mod audio;
pub use audio as audio_native;
pub mod cursor;
pub use cursor as cursor_daemon;
mod ffi;
#[cfg(target_os = "macos")]
pub(crate) mod macos_bridge;
#[cfg(target_os = "macos")]
pub(crate) mod macos_capture;
mod macos_tools;
pub use workspace::mcp_stdio as mcp_stdio;
mod network;
mod oauth;
mod permissions;
pub mod ptt;
pub use ptt as ptt_daemon;
pub mod security;
mod dispatch;
mod sfx_daemon;
mod voice;
pub use audio::dsp as voice_dsp;
pub mod workspace;
pub use workspace::fs as workspace_fs;
pub use workspace::watcher as workspace_watcher;

use nsh_core::prelude::*;
use std::sync::Once;

static LEGACY_LOCAL_BRAIN_CLEANUP: Once = Once::new();

/// One-shot cleanup for users rolling back from v0.1.45–v0.1.47: if an orphaned `vllm-mlx`
/// server recorded in `local-brain.pid` is still running in the background, terminate it
/// cleanly so it does not keep holding unified memory after the local brain is removed.
fn cleanup_legacy_local_brain_daemon_once() {
    if cfg!(test) {
        return;
    }
    LEGACY_LOCAL_BRAIN_CLEANUP.call_once(|| {
        #[cfg(target_os = "macos")]
        std::thread::spawn(|| {
            let Some(home) = std::env::var_os("HOME") else {
                return;
            };
            let pid_path = std::path::PathBuf::from(home)
                .join("Library/Application Support/me.evanlong.halo/local-brain.pid");
            let Ok(raw) = std::fs::read_to_string(&pid_path) else {
                return;
            };
            let _ = std::fs::remove_file(&pid_path);
            let Ok(pid) = raw.trim().parse::<u32>() else {
                return;
            };
            if pid <= 1 {
                return;
            }
            if let Ok(out) = std::process::Command::new("/bin/ps")
                .args(["-o", "command=", "-p", &pid.to_string()])
                .output()
            {
                let cmd = String::from_utf8_lossy(&out.stdout);
                if cmd.contains("vllm-mlx") || cmd.contains("vllm_mlx") {
                    let _ = std::process::Command::new("/bin/kill")
                        .args(["-TERM", &pid.to_string()])
                        .status();
                }
            }
        });
    });
}

#[native_module("halo-native")]
fn native(registry: &mut Registry) {
    registry.module::<MacBridge>();
}

/// Native macOS automation, TCC permission, and system bridge.
#[module]

pub struct MacBridge;

#[module]
impl MacBridge {
    /// Executes a native macOS bridge action with a JSON payload and returns JSON.
    pub async fn call(action: String, payload: String) -> Result<String, String> {
        cleanup_legacy_local_brain_daemon_once();
        blocking(move || dispatch(&action, &payload))
            .await
            .map_err(|e| format!("Task join error: {e}"))?
    }
}

pub use dispatch::dispatch;

#[cfg(test)]
#[path = "dispatch/tests.rs"]
mod tests;
