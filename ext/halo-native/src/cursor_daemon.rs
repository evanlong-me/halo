//! Independent macOS virtual cursor process controller.
//! Embeds the native `halo-cursor` Mach-O helper compiled in `build.rs`, extracts it
//! once to `~/Library/Application Support/me.evanlong.halo/halo-cursor`, and drives it
//! via stdin JSON lines so Halo's virtual pointer runs as an isolated OS process.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;

#[cfg(target_os = "macos")]
use std::io::Write;
#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt;
#[cfg(target_os = "macos")]
use std::path::PathBuf;
#[cfg(target_os = "macos")]
use std::process::{Child, Command, Stdio};

#[cfg(target_os = "macos")]
const HELPER_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-cursor"));

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualCursorPayload {
    pub cmd: String, // "move" | "click" | "status" | "hide" | "point" | "circle" | "mode"
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub label: Option<String>,
    pub mode: Option<String>, // "pointer" | "waveform" | "spinner" | "live"
    pub level: Option<f64>,
    pub follow: Option<bool>,
    pub hold_seconds: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WireCommand<'a> {
    cmd: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    level: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    follow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hold_seconds: Option<f64>,
}

#[cfg(target_os = "macos")]
struct CursorState {
    child: Option<Child>,
    last_x: f64,
    last_y: f64,
}

#[cfg(target_os = "macos")]
static DAEMON: Mutex<Option<CursorState>> = Mutex::new(None);

#[cfg(not(target_os = "macos"))]
static _DUMMY: Mutex<()> = Mutex::new(());

#[cfg(target_os = "macos")]
fn ensure_helper_binary() -> Result<PathBuf, String> {
    let base = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Application Support/me.evanlong.halo");
    std::fs::create_dir_all(&base).map_err(|e| format!("create helper dir failed: {e}"))?;
    let bin_path = base.join("halo-cursor");

    let needs_write = match std::fs::read(&bin_path) {
        Ok(existing) => existing != HELPER_BYTES,
        Err(_) => true,
    };

    if needs_write {
        let tmp_path = base.join(format!("halo-cursor.tmp.{}", std::process::id()));
        std::fs::write(&tmp_path, HELPER_BYTES)
            .map_err(|e| format!("write halo-cursor helper failed: {e}"))?;
        let mut perms = std::fs::metadata(&tmp_path)
            .map_err(|e| format!("metadata failed: {e}"))?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&tmp_path, perms)
            .map_err(|e| format!("chmod helper failed: {e}"))?;
        std::fs::rename(&tmp_path, &bin_path)
            .map_err(|e| format!("rename helper failed: {e}"))?;
    }

    Ok(bin_path)
}

#[cfg(target_os = "macos")]
fn spawn_helper() -> Result<Child, String> {
    let bin = ensure_helper_binary()?;
    Command::new(bin)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("spawn halo-cursor failed: {e}"))
}

#[allow(clippy::too_many_arguments)]
pub fn send_ex(
    cmd: &str,
    x: Option<f64>,
    y: Option<f64>,
    label: Option<&str>,
    mode: Option<&str>,
    level: Option<f64>,
    follow: Option<bool>,
    hold_seconds: Option<f64>,
) -> Result<(), String> {
    send_full(cmd, x, y, None, None, label, mode, level, follow, hold_seconds)
}

#[allow(clippy::too_many_arguments)]
pub fn send_full(
    cmd: &str,
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    label: Option<&str>,
    mode: Option<&str>,
    level: Option<f64>,
    follow: Option<bool>,
    hold_seconds: Option<f64>,
) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (cmd, x, y, width, height, label, mode, level, follow, hold_seconds);
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            return Ok(());
        }

        let mut guard = DAEMON
            .lock()
            .map_err(|_| "cursor daemon mutex poisoned".to_string())?;

        let is_clear_cmd = matches!(cmd, "hide" | "clear_circle" | "clear_all");
        if is_clear_cmd && guard.is_none() {
            return Ok(());
        }

        let state = guard.get_or_insert_with(|| {
            let (lw, lh) = crate::ffi::main_display_bounds();
            CursorState {
                child: None,
                last_x: lw * 0.5,
                last_y: lh * 0.44,
            }
        });

        let needs_spawn = match state.child.as_mut() {
            Some(c) => matches!(c.try_wait(), Ok(Some(_)) | Err(_)),
            None => true,
        };
        if needs_spawn {
            if is_clear_cmd {
                return Ok(());
            }
            state.child = Some(spawn_helper()?);
        }

        if let (Some(nx), Some(ny)) = (x, y) {
            state.last_x = nx;
            state.last_y = ny;
        }

        // Never inject stale last_x/last_y from previous tasks into coordinate-less status commands!
        let effective_follow = if follow.is_some() {
            follow
        } else if x.is_none() && y.is_none() && matches!(cmd, "status" | "mode") {
            Some(true)
        } else {
            None
        };
        let send_coords = effective_follow != Some(true);
        let safe_label_owned: Option<String> = label.map(|s| {
            let trimmed = s.trim();
            if trimmed.chars().count() > 40 {
                let mut truncated: String = trimmed.chars().take(39).collect();
                truncated.push('…');
                truncated
            } else {
                trimmed.to_string()
            }
        });
        let wire = WireCommand {
            cmd,
            x: if send_coords { x } else { None },
            y: if send_coords { y } else { None },
            width,
            height,
            label: safe_label_owned.as_deref(),
            mode,
            level,
            follow: effective_follow,
            hold_seconds,
        };
        let mut line = serde_json::to_string(&wire)
            .map_err(|e| format!("serialize cursor command failed: {e}"))?;
        line.push('\n');

        if let Some(child) = state.child.as_mut()
            && let Some(stdin) = child.stdin.as_mut()
            && stdin.write_all(line.as_bytes()).is_err()
        {
            if !is_clear_cmd {
                state.child = Some(spawn_helper()?);
                if let Some(c2) = state.child.as_mut()
                    && let Some(s2) = c2.stdin.as_mut()
                {
                    let _ = s2.write_all(line.as_bytes());
                    let _ = s2.flush();
                }
            }
        } else if let Some(child) = state.child.as_mut()
            && let Some(stdin) = child.stdin.as_mut()
        {
            let _ = stdin.flush();
        }

        Ok(())
    }
}

pub fn send(cmd: &str, x: Option<f64>, y: Option<f64>, label: Option<&str>) -> Result<(), String> {
    send_ex(cmd, x, y, label, None, None, None, None)
}

pub fn handle_payload(p: VirtualCursorPayload) -> Result<(), String> {
    if p.cmd == "point" || p.cmd == "circle" {
        let _ = crate::sfx_daemon::play("point");
    }
    send_full(
        &p.cmd,
        p.x,
        p.y,
        p.width,
        p.height,
        p.label.as_deref(),
        p.mode.as_deref(),
        p.level,
        p.follow,
        p.hold_seconds,
    )
}
