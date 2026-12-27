#![allow(unused_imports, dead_code)]
use super::capture::GuiActionEpochGuard;
#[cfg(target_os = "macos")]
use crate::cursor_daemon;
#[cfg(target_os = "macos")]
use crate::ffi;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use super::bridge::*;
use super::frontmost::*;
use super::state::*;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

pub(super) fn truncate_output(bytes: &[u8], max_bytes: usize) -> String {
    if bytes.len() <= max_bytes {
        String::from_utf8_lossy(bytes).into_owned()
    } else {
        let mut s = String::from_utf8_lossy(&bytes[..max_bytes]).into_owned();
        s.push_str("\n...[truncated]");
        s
    }
}

pub(super) fn read_stream_bounded<R: Read>(mut reader: R, max_bytes: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if out.len() < max_bytes {
                    let take = n.min(max_bytes - out.len());
                    out.extend_from_slice(&chunk[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
        }
    }
    if truncated {
        out.extend_from_slice(b"\n...[truncated]");
    }
    out
}

pub(super) fn run_command_with_timeout(mut cmd: Command, timeout_ms: u64) -> Result<ExecResult, String> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        unsafe {
            cmd.pre_exec(|| {
                let _ = setpgid(0, 0);
                Ok(())
            });
        }
    }
    let mut child = cmd.spawn().map_err(|e| format!("Failed to spawn command: {e}"))?;
    let child_pid = child.id() as i32;

    let out_handle = child.stdout.take();
    let err_handle = child.stderr.take();

    let out_thread = std::thread::spawn(move || {
        out_handle
            .map(|r| read_stream_bounded(r, 128 * 1024))
            .unwrap_or_default()
    });
    let err_thread = std::thread::spawn(move || {
        err_handle
            .map(|r| read_stream_bounded(r, 128 * 1024))
            .unwrap_or_default()
    });

    let limit = Duration::from_millis(timeout_ms.clamp(500, 120_000));
    let start = Instant::now();
    let my_cancel_gen = SHELL_CANCEL_GEN.load(Ordering::Acquire);
    let mut timed_out = false;
    let mut cancelled = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                let is_cancelled = SHELL_CANCEL_GEN.load(Ordering::Acquire) != my_cancel_gen;
                if is_cancelled || start.elapsed() >= limit {
                    timed_out = !is_cancelled;
                    cancelled = is_cancelled;
                    #[cfg(unix)]
                    unsafe {
                        // Kill the entire process group so grandchildren cannot hold stdout/stderr pipes open
                        let _ = kill(-child_pid, 9);
                    }
                    let _ = child.kill();
                    let _ = child.wait();
                    break -1;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(format!("wait failed: {e}")),
        }
    };

    let stdout_bytes = out_thread.join().unwrap_or_default();
    let stderr_bytes = err_thread.join().unwrap_or_default();

    if cancelled {
        return Err("命令已中止".into());
    }

    Ok(ExecResult {
        exit_code,
        stdout: truncate_output(&stdout_bytes, 16_384),
        stderr: truncate_output(&stderr_bytes, 16_384),
        timed_out,
    })
}

pub fn run_shell(command: &str, cwd: Option<&str>, timeout_ms: u64) -> Result<ExecResult, String> {
    let mut cmd = Command::new("/bin/zsh");
    cmd.args(["-lc", command]);
    if let Some(dir) = cwd
        && !dir.trim().is_empty()
    {
        cmd.current_dir(crate::workspace_fs::expand_tilde(dir.trim()));
    }
    run_command_with_timeout(cmd, timeout_ms)
}

pub fn app_hint_matches_frontmost(requested: &str, front: &FrontmostInfo) -> bool {
    let req = requested
        .trim()
        .trim_end_matches(".app")
        .to_ascii_lowercase();
    if req.is_empty() || front.pid <= 0 {
        return false;
    }
    let app = front.app_name.trim().to_ascii_lowercase();
    let bid = front.bundle_id.trim().to_ascii_lowercase();
    if (!app.is_empty() && (app.contains(&req) || req.contains(&app)))
        || (!bid.is_empty() && bid.contains(&req))
    {
        return true;
    }
    // Common bilingual macOS app aliases
    let alias_hit = |a: &str, b: &str| {
        (req.contains(a) && (app.contains(b) || bid.contains(b)))
            || (req.contains(b) && (app.contains(a) || bid.contains(a)))
    };
    alias_hit("微信", "wechat")
        || alias_hit("备忘录", "notes")
        || alias_hit("系统设置", "systemsettings")
        || alias_hit("访达", "finder")
        || alias_hit("终端", "terminal")
        || alias_hit("日历", "calendar")
        || alias_hit("提醒事项", "reminders")
        || alias_hit("信息", "messages")
        || alias_hit("邮件", "mail")
        || alias_hit("音乐", "music")
        || alias_hit("飞书", "lark")
        || alias_hit("钉钉", "dingtalk")
}

pub fn open_target(app: Option<&str>, url: Option<&str>, path: Option<&str>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let pre_front = get_frontmost_info();
    #[cfg(target_os = "macos")]
    let _action_epoch = GuiActionEpochGuard::begin(true);

    let mut cmd = Command::new("/usr/bin/open");
    if let Some(a) = app {
        cmd.args(["-a", a]);
    } else if let Some(u) = url {
        cmd.arg(u);
    } else if let Some(p) = path {
        cmd.arg(p);
    } else {
        return Err("Provide app, url, or path".into());
    }
    let out = cmd.output().map_err(|e| format!("open failed: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "open command returned non-zero status".into()
        } else {
            err
        });
    }

    // Event-driven window activation confirmation (returns immediately as soon as the target
    // app/window becomes frontmost — zero hardcoded fixed delay when already running/fast).
    #[cfg(target_os = "macos")]
    if !cfg!(test) {
        let already_active = app.is_some_and(|a| app_hint_matches_frontmost(a, &pre_front));
        if !already_active {
            let deadline = Instant::now() + Duration::from_millis(850);
            while Instant::now() < deadline {
                let cur = get_frontmost_info();
                let switched_pid = cur.pid > 0 && cur.pid != pre_front.pid;
                let matched_app = app.is_some_and(|a| app_hint_matches_frontmost(a, &cur));
                if matched_app || (app.is_none() && switched_pid) || (switched_pid && cur.app_name != pre_front.app_name) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }

    Ok(())
}

pub fn clipboard_read() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        if let Some(text) = take_bridge_string(unsafe { halo_clipboard_read_text() }) {
            return Ok(text);
        }
        return Err("Failed to read macOS NSPasteboard".into());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let out = Command::new("/usr/bin/pbpaste")
            .env("LC_CTYPE", "UTF-8")
            .output()
            .map_err(|e| format!("pbpaste failed: {e}"))?;
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }
}

pub fn clipboard_write(text: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let sanitized = if text.contains('\0') {
            text.replace('\0', "")
        } else {
            text.to_string()
        };
        let cstr = std::ffi::CString::new(sanitized)
            .map_err(|_| "Clipboard text contains invalid NUL byte".to_string())?;
        let ok = unsafe { halo_clipboard_write_text(cstr.as_ptr()) };
        if ok == 1 {
            return Ok(());
        }
        return Err("Failed to write or verify text on macOS NSPasteboard".into());
    }
    #[cfg(not(target_os = "macos"))]
    {
        use std::io::Write;
        let mut child = Command::new("/usr/bin/pbcopy")
            .env("LC_CTYPE", "UTF-8")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| format!("pbcopy failed: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(text.as_bytes())
                .map_err(|e| format!("pbcopy write failed: {e}"))?;
        }
        let status = child.wait().map_err(|e| format!("pbcopy wait failed: {e}"))?;
        if !status.success() {
            return Err(format!("pbcopy exited with status {status}"));
        }
        Ok(())
    }
}

pub fn clipboard_write_media(
    image_path: Option<&str>,
    file_paths: Option<&[String]>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let c_img = match image_path.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => Some(std::ffi::CString::new(p).map_err(|_| "Invalid image_path".to_string())?),
            None => None,
        };
        let c_files = match file_paths.filter(|arr| !arr.is_empty()) {
            Some(arr) => {
                let json = serde_json::to_string(arr)
                    .map_err(|e| format!("Serialize file_paths failed: {e}"))?;
                Some(std::ffi::CString::new(json).map_err(|_| "Invalid file_paths".to_string())?)
            }
            None => None,
        };
        if c_img.is_none() && c_files.is_none() {
            return Err("Provide text, image_path, or file_paths".into());
        }
        let img_ptr = c_img.as_ref().map(|s| s.as_ptr()).unwrap_or(std::ptr::null());
        let files_ptr = c_files.as_ref().map(|s| s.as_ptr()).unwrap_or(std::ptr::null());
        let ok = unsafe { halo_clipboard_write_media(img_ptr, files_ptr) };
        if ok == 1 {
            Ok(())
        } else {
            Err("Failed to write image or files to macOS clipboard (check file exists)".into())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (image_path, file_paths);
        Err("Media clipboard is only supported on macOS".into())
    }
}

pub fn quicklook_preview(path: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let c_path = std::ffi::CString::new(path.trim()).map_err(|_| "Invalid path".to_string())?;
        let ok = unsafe { halo_quicklook_preview(c_path.as_ptr()) };
        if ok == 1 {
            Ok(())
        } else {
            Err(format!("Quick Look could not open: {path}"))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("Quick Look is only supported on macOS".into())
    }
}

pub fn reveal_in_finder(path: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let c_path = std::ffi::CString::new(path.trim()).map_err(|_| "Invalid path".to_string())?;
        let ok = unsafe { halo_reveal_in_finder(c_path.as_ptr()) };
        if ok == 1 {
            Ok(())
        } else {
            Err(format!("Cannot reveal in Finder: {path}"))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("Finder reveal is only supported on macOS".into())
    }
}

