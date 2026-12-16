//! Global Push-to-Talk & custom hotkey monitor daemon manager.
//! Embeds `halo-ptt` (listen-only CGEventTap), configures the user's PTT hotkey
//! (default: Right Option, customizable to any modifier / combo / key), and
//! buffers press/release/captured events for low-latency polling from TypeScript.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};

#[cfg(target_os = "macos")]
use std::io::{BufRead, BufReader, Write};
#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt;
#[cfg(target_os = "macos")]
use std::path::PathBuf;
#[cfg(target_os = "macos")]
use std::process::{Child, ChildStdin, Command, Stdio};

#[cfg(target_os = "macos")]
const PTT_HELPER_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-ptt"));

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PttHotkeyConfig {
    /// "single_modifier" | "modifier_combo" | "key_combo"
    pub mode: String,
    pub key_code: i32,
    pub modifiers: u64,
    pub label: String,
}

impl Default for PttHotkeyConfig {
    fn default() -> Self {
        Self {
            mode: "single_modifier".to_string(),
            key_code: 61, // Right Option
            modifiers: 0,
            label: "右侧 Option".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PttEvent {
    pub event: String, // "pressed" | "released" | "captured" | "capture_cancelled" | "ready"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spec: Option<PttHotkeyConfig>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PttPollResult {
    pub active: bool,
    pub events: Vec<PttEvent>,
}

struct PttShared {
    active: bool,
    events: VecDeque<PttEvent>,
}

#[cfg(target_os = "macos")]
struct PttDaemon {
    child: Child,
    stdin: ChildStdin,
}

static SHARED: OnceLock<Arc<Mutex<PttShared>>> = OnceLock::new();
static CURRENT_CONFIG: OnceLock<Mutex<PttHotkeyConfig>> = OnceLock::new();

#[cfg(target_os = "macos")]
static DAEMON: OnceLock<Mutex<Option<PttDaemon>>> = OnceLock::new();

fn shared() -> &'static Arc<Mutex<PttShared>> {
    SHARED.get_or_init(|| {
        Arc::new(Mutex::new(PttShared {
            active: false,
            events: VecDeque::new(),
        }))
    })
}

fn current_config() -> &'static Mutex<PttHotkeyConfig> {
    CURRENT_CONFIG.get_or_init(|| Mutex::new(PttHotkeyConfig::default()))
}

#[cfg(target_os = "macos")]
fn daemon_slot() -> &'static Mutex<Option<PttDaemon>> {
    DAEMON.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "macos")]
fn ensure_ptt_binary() -> Result<PathBuf, String> {
    let base = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Application Support/me.evanlong.halo");
    std::fs::create_dir_all(&base).map_err(|e| format!("create helper dir failed: {e}"))?;
    let bin_path = base.join("halo-ptt");
    let needs_write = match std::fs::read(&bin_path) {
        Ok(existing) => existing != PTT_HELPER_BYTES,
        Err(_) => true,
    };
    if needs_write {
        let tmp_path = base.join(format!("halo-ptt.tmp.{}", std::process::id()));
        std::fs::write(&tmp_path, PTT_HELPER_BYTES)
            .map_err(|e| format!("write halo-ptt failed: {e}"))?;
        let mut perms = std::fs::metadata(&tmp_path)
            .map_err(|e| format!("metadata failed: {e}"))?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&tmp_path, perms)
            .map_err(|e| format!("chmod halo-ptt failed: {e}"))?;
        std::fs::rename(&tmp_path, &bin_path)
            .map_err(|e| format!("rename halo-ptt failed: {e}"))?;
    }
    Ok(bin_path)
}

#[cfg(target_os = "macos")]
fn send_wire(stdin: &mut ChildStdin, json: &serde_json::Value) -> Result<(), String> {
    let mut line = serde_json::to_string(json).map_err(|e| e.to_string())?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .and_then(|_| stdin.flush())
        .map_err(|e| format!("write halo-ptt stdin failed: {e}"))
}

pub fn start(cfg: Option<PttHotkeyConfig>) -> Result<PttPollResult, String> {
    if let Some(c) = cfg
        && let Ok(mut guard) = current_config().lock()
    {
        *guard = c;
    }

    if cfg!(test) {
        return Ok(PttPollResult {
            active: false,
            events: Vec::new(),
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        return Ok(PttPollResult {
            active: false,
            events: Vec::new(),
        });
    }

    #[cfg(target_os = "macos")]
    {
        let config_now = current_config()
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();

        let mut guard = daemon_slot()
            .lock()
            .map_err(|_| "ptt daemon lock poisoned".to_string())?;

        let alive = guard
            .as_mut()
            .is_some_and(|d| matches!(d.child.try_wait(), Ok(None)));

        if !alive {
            *guard = None;
            if let Ok(mut st) = shared().lock() {
                st.active = false;
            }
            let bin = ensure_ptt_binary()?;
            let mut child = Command::new(bin)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("spawn halo-ptt failed: {e}"))?;

            let mut stdin = child
                .stdin
                .take()
                .ok_or_else(|| "halo-ptt missing stdin".to_string())?;
            let stdout = child
                .stdout
                .take()
                .ok_or_else(|| "halo-ptt missing stdout".to_string())?;

            let mut reader = BufReader::new(stdout);
            let mut ready_line = String::new();
            let _ = reader.read_line(&mut ready_line);
            let parsed_ready: Option<PttEvent> = serde_json::from_str(ready_line.trim()).ok();
            let is_active = parsed_ready
                .as_ref()
                .and_then(|e| e.active)
                .unwrap_or(false);

            if !is_active {
                let _ = child.kill();
                let _ = child.wait();
                if let Ok(mut st) = shared().lock() {
                    st.active = false;
                }
                return Ok(PttPollResult {
                    active: false,
                    events: Vec::new(),
                });
            }

            if let Ok(mut st) = shared().lock() {
                st.active = true;
            }

            // Send initial hotkey config
            let _ = send_wire(
                &mut stdin,
                &serde_json::json!({
                    "cmd": "config",
                    "mode": config_now.mode,
                    "keyCode": config_now.key_code,
                    "modifiers": config_now.modifiers,
                    "label": config_now.label,
                }),
            );

            // Spawn background stdout reader thread
            let shared_ref = Arc::clone(shared());
            std::thread::spawn(move || {
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            if let Ok(ev) = serde_json::from_str::<PttEvent>(line.trim()) {
                                if let Ok(mut st) = shared_ref.lock() {
                                    if st.events.len() > 64 {
                                        st.events.pop_front();
                                    }
                                    st.events.push_back(ev);
                                }
                            }
                        }
                    }
                }
                if let Ok(mut st) = shared_ref.lock() {
                    st.active = false;
                }
            });

            *guard = Some(PttDaemon { child, stdin });
        } else if let Some(d) = guard.as_mut() {
            let _ = send_wire(
                &mut d.stdin,
                &serde_json::json!({
                    "cmd": "config",
                    "mode": config_now.mode,
                    "keyCode": config_now.key_code,
                    "modifiers": config_now.modifiers,
                    "label": config_now.label,
                }),
            );
        }

        drop(guard);
        Ok(poll())
    }
}

pub fn begin_capture() -> Result<bool, String> {
    if cfg!(test) {
        return Ok(false);
    }
    #[cfg(not(target_os = "macos"))]
    {
        return Ok(false);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = start(None)?;
        let mut guard = daemon_slot()
            .lock()
            .map_err(|_| "ptt daemon lock poisoned".to_string())?;
        if let Some(d) = guard.as_mut() {
            send_wire(&mut d.stdin, &serde_json::json!({ "cmd": "capture_next" }))?;
            return Ok(true);
        }
        Ok(false)
    }
}

pub fn cancel_capture() -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(mut guard) = daemon_slot().lock()
            && let Some(d) = guard.as_mut()
        {
            let _ = send_wire(&mut d.stdin, &serde_json::json!({ "cmd": "cancel_capture" }));
        }
    }
    Ok(())
}

pub fn poll() -> PttPollResult {
    if let Ok(mut st) = shared().lock() {
        let events: Vec<PttEvent> = st.events.drain(..).collect();
        PttPollResult {
            active: st.active,
            events,
        }
    } else {
        PttPollResult {
            active: false,
            events: Vec::new(),
        }
    }
}
