//! Built-in macOS UI & tactile sound effects controller (`halo-sfx`).
//! Embeds the synthesized AVAudioEngine daemon compiled in `build.rs` and enforces
//! Halo's unified `soundEffectsEnabled` toggle across both Rust native automation
//! (simulated mouse clicks, cursor pointing) and TypeScript UI interactions.

use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(target_os = "macos")]
use std::io::Write;
#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt;
#[cfg(target_os = "macos")]
use std::path::PathBuf;
#[cfg(target_os = "macos")]
use std::process::{Child, ChildStdin, Command, Stdio};
#[cfg(target_os = "macos")]
use std::sync::{Mutex, OnceLock};

#[cfg(target_os = "macos")]
const SFX_HELPER_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-sfx"));

static SFX_ENABLED: AtomicBool = AtomicBool::new(true);

#[cfg(target_os = "macos")]
struct SfxDaemon {
    child: Child,
    stdin: ChildStdin,
}

#[cfg(target_os = "macos")]
static DAEMON: OnceLock<Mutex<Option<SfxDaemon>>> = OnceLock::new();

#[cfg(target_os = "macos")]
fn daemon_slot() -> &'static Mutex<Option<SfxDaemon>> {
    DAEMON.get_or_init(|| Mutex::new(None))
}

pub fn set_enabled(enabled: bool) {
    SFX_ENABLED.store(enabled, Ordering::Relaxed);
}

pub fn is_enabled() -> bool {
    SFX_ENABLED.load(Ordering::Relaxed)
}

#[cfg(target_os = "macos")]
fn ensure_sfx_binary() -> Result<PathBuf, String> {
    let base = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Application Support/me.evanlong.halo");
    std::fs::create_dir_all(&base).map_err(|e| format!("create helper dir failed: {e}"))?;
    let bin_path = base.join("halo-sfx");
    let needs_write = match std::fs::read(&bin_path) {
        Ok(existing) => existing != SFX_HELPER_BYTES,
        Err(_) => true,
    };
    if needs_write {
        let tmp_path = base.join(format!("halo-sfx.tmp.{}", std::process::id()));
        std::fs::write(&tmp_path, SFX_HELPER_BYTES)
            .map_err(|e| format!("write halo-sfx failed: {e}"))?;
        let mut perms = std::fs::metadata(&tmp_path)
            .map_err(|e| format!("metadata failed: {e}"))?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&tmp_path, perms)
            .map_err(|e| format!("chmod halo-sfx failed: {e}"))?;
        std::fs::rename(&tmp_path, &bin_path)
            .map_err(|e| format!("rename halo-sfx failed: {e}"))?;
    }
    Ok(bin_path)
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

    #[cfg(not(target_os = "macos"))]
    {
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let mut guard = daemon_slot()
            .lock()
            .map_err(|_| "sfx daemon lock poisoned".to_string())?;
        let alive = guard
            .as_mut()
            .is_some_and(|d| matches!(d.child.try_wait(), Ok(None)));
        if !alive {
            *guard = None;
            let bin = ensure_sfx_binary()?;
            let mut child = Command::new(bin)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("spawn halo-sfx failed: {e}"))?;
            let stdin = child
                .stdin
                .take()
                .ok_or_else(|| "halo-sfx missing stdin".to_string())?;
            *guard = Some(SfxDaemon { child, stdin });
        }

        if let Some(d) = guard.as_mut() {
            let line = format!("{{\"cmd\":\"play\",\"sound\":\"{sound}\"}}\n");
            if d.stdin.write_all(line.as_bytes()).is_err() || d.stdin.flush().is_err() {
                *guard = None;
            }
        }
        Ok(())
    }
}
