//! macOS TCC permission probing, prompting, and System Settings deep-linking.

use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
use crate::ffi;

const PRIVACY_BASE: &str = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionItem {
    pub id: String,
    pub name: String,
    pub category: String,
    pub status: String, // "granted" | "denied" | "unknown"
    pub required: bool,
    pub can_prompt: bool,
    pub settings_url: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeIdentity {
    pub executable: String,
    pub bundle_path: Option<String>,
    pub is_bundled: bool,
    pub pid: u32,
}

pub fn runtime_identity() -> RuntimeIdentity {
    let exe = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    let bundle_path = std::env::current_exe().ok().and_then(|p| {
        p.ancestors()
            .find(|a| a.extension().is_some_and(|e| e == "app"))
            .map(|a| a.display().to_string())
    });
    RuntimeIdentity {
        executable: exe,
        is_bundled: bundle_path.is_some(),
        bundle_path,
        pid: std::process::id(),
    }
}

fn check_automation_system_events() -> String {
    let mut child = match Command::new("/usr/bin/osascript")
        .args(["-e", "tell application \"System Events\" to get name of first process"])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(_) => return "unknown".to_string(),
    };

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return if status.success() {
                    "granted".to_string()
                } else {
                    "denied".to_string()
                };
            }
            Ok(None) => {
                if start.elapsed() > Duration::from_secs(2) {
                    let _ = child.kill();
                    return "unknown".to_string();
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(_) => return "unknown".to_string(),
        }
    }
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn check_full_disk_access() -> String {
    let mut probes = vec![PathBuf::from("/Library/Application Support/com.apple.TCC/TCC.db")];
    if let Some(home) = home_dir() {
        probes.push(home.join("Library/Safari/Bookmarks.plist"));
        probes.push(home.join("Library/Mail"));
    }
    for p in probes {
        let res = if p.is_dir() {
            std::fs::read_dir(&p).map(|_| ())
        } else {
            std::fs::File::open(&p).map(|_| ())
        };
        match res {
            Ok(()) => return "granted".to_string(),
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                return "denied".to_string();
            }
            Err(_) => continue,
        }
    }
    "unknown".to_string()
}

fn check_files_folders() -> String {
    let Some(home) = home_dir() else {
        return "unknown".to_string();
    };
    let dirs = ["Desktop", "Documents", "Downloads"];
    let mut checked = 0;
    for d in dirs {
        let p = home.join(d);
        if p.exists() {
            checked += 1;
            if std::fs::read_dir(&p).is_err() {
                return "denied".to_string();
            }
        }
    }
    if checked > 0 {
        "granted".to_string()
    } else {
        "unknown".to_string()
    }
}

pub fn check_all_permissions() -> Vec<PermissionItem> {
    #[cfg(target_os = "macos")]
    {
        let ax = if ffi::is_accessibility_trusted() {
            "granted"
        } else {
            "denied"
        };
        let screen = if ffi::preflight_screen_capture() {
            "granted"
        } else {
            "denied"
        };
        let input = if ffi::preflight_input_monitoring() {
            "granted"
        } else {
            "denied"
        };
        let automation = check_automation_system_events();
        let fda = check_full_disk_access();
        let files = check_files_folders();

        vec![
            PermissionItem {
                id: "accessibility".into(),
                name: "辅助功能 (Accessibility)".into(),
                category: "core".into(),
                status: ax.into(),
                required: true,
                can_prompt: true,
                settings_url: format!("{PRIVACY_BASE}?Privacy_Accessibility"),
                detail: "控制鼠标点击、键盘输入与读取窗口 UI 树".into(),
            },
            PermissionItem {
                id: "screen_recording".into(),
                name: "屏幕录制 (Screen Recording)".into(),
                category: "core".into(),
                status: screen.into(),
                required: true,
                can_prompt: true,
                settings_url: format!("{PRIVACY_BASE}?Privacy_ScreenCapture"),
                detail: "实时截取屏幕画面供多模态模型理解".into(),
            },
            PermissionItem {
                id: "input_monitoring".into(),
                name: "输入监控 (Input Monitoring)".into(),
                category: "core".into(),
                status: input.into(),
                required: true,
                can_prompt: true,
                settings_url: format!("{PRIVACY_BASE}?Privacy_ListenEvent"),
                detail: "全局热键与人工鼠标接管检测".into(),
            },
            PermissionItem {
                id: "automation".into(),
                name: "自动化 (Automation / AppleEvents)".into(),
                category: "core".into(),
                status: automation,
                required: true,
                can_prompt: true,
                settings_url: format!("{PRIVACY_BASE}?Privacy_Automation"),
                detail: "通过 AppleScript / System Events 控制其他应用".into(),
            },
            PermissionItem {
                id: "full_disk_access".into(),
                name: "完全磁盘访问 (Full Disk Access)".into(),
                category: "core".into(),
                status: fda,
                required: true,
                can_prompt: false,
                settings_url: format!("{PRIVACY_BASE}?Privacy_AllFiles"),
                detail: "无限制读写系统目录、Safari、邮件等受保护文件".into(),
            },
            PermissionItem {
                id: "files_folders".into(),
                name: "文件与文件夹 (桌面/文稿/下载)".into(),
                category: "extended".into(),
                status: files,
                required: false,
                can_prompt: false,
                settings_url: format!("{PRIVACY_BASE}?Privacy_FilesAndFolders"),
                detail: "访问桌面、文稿、下载目录执行文件自动化".into(),
            },
            PermissionItem {
                id: "microphone".into(),
                name: "麦克风与语音识别".into(),
                category: "extended".into(),
                status: "unknown".into(),
                required: false,
                can_prompt: false,
                settings_url: format!("{PRIVACY_BASE}?Privacy_Microphone"),
                detail: "用于语音指令与听写".into(),
            },
            PermissionItem {
                id: "camera".into(),
                name: "相机 (Camera)".into(),
                category: "extended".into(),
                status: "unknown".into(),
                required: false,
                can_prompt: false,
                settings_url: format!("{PRIVACY_BASE}?Privacy_Camera"),
                detail: "工作流显式需要摄像头时使用".into(),
            },
            PermissionItem {
                id: "personal_data".into(),
                name: "日历 / 提醒事项 / 通讯录".into(),
                category: "extended".into(),
                status: "unknown".into(),
                required: false,
                can_prompt: false,
                settings_url: format!("{PRIVACY_BASE}?Privacy_Calendars"),
                detail: "日程与联系人自动化".into(),
            },
        ]
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

fn is_system_settings_running() -> bool {
    Command::new("/usr/bin/pgrep")
        .args(["-x", "System Settings"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

pub fn open_system_settings(url: &str) -> Result<(), String> {
    if !url.starts_with("x-apple.systempreferences:") {
        return Err("Invalid system settings URL".into());
    }

    let was_running = is_system_settings_running();

    let status = Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|e| format!("Failed to open System Settings: {e}"))?;

    if !status.success() {
        return Err(format!("open exited with status {status}"));
    }

    // On macOS 14+, cold-launching System Settings with a deep-link often lands on the
    // root pane on the first event; re-sending the exact URL once System Settings finishes
    // booting navigates directly to the requested Privacy sub-pane without resetting it.
    if !was_running {
        let target = url.to_string();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(650));
            let _ = Command::new("/usr/bin/open").arg(&target).status();
        });
    }

    Ok(())
}

pub fn request_permission(id: &str) -> Result<Vec<PermissionItem>, String> {
    #[cfg(target_os = "macos")]
    {
        match id {
            "accessibility" => {
                if !ffi::is_accessibility_trusted() {
                    let _ = ffi::request_accessibility_prompt();
                }
                open_system_settings(&format!("{PRIVACY_BASE}?Privacy_Accessibility"))?;
            }
            "screen_recording" => {
                if !ffi::preflight_screen_capture() {
                    let _ = ffi::request_screen_capture();
                }
                open_system_settings(&format!("{PRIVACY_BASE}?Privacy_ScreenCapture"))?;
            }
            "input_monitoring" => {
                if !ffi::preflight_input_monitoring() {
                    let _ = ffi::request_input_monitoring();
                }
                open_system_settings(&format!("{PRIVACY_BASE}?Privacy_ListenEvent"))?;
            }
            "automation" => {
                std::thread::spawn(|| {
                    let _ = check_automation_system_events();
                });
                open_system_settings(&format!("{PRIVACY_BASE}?Privacy_Automation"))?;
            }
            other => {
                let items = check_all_permissions();
                if let Some(item) = items.into_iter().find(|p| p.id == other) {
                    open_system_settings(&item.settings_url)?;
                }
            }
        }
    }
    let _ = id;
    Ok(check_all_permissions())
}

pub fn request_all_core_permissions() -> Result<Vec<PermissionItem>, String> {
    #[cfg(target_os = "macos")]
    {
        // Trigger macOS official permission registration APIs so Halo is automatically
        // imported into Accessibility, Screen Recording, Input Monitoring, and Automation lists
        // (eliminating manual "+" file picking in System Settings).
        if !ffi::is_accessibility_trusted() {
            let _ = ffi::request_accessibility_prompt();
            std::thread::sleep(Duration::from_millis(120));
        }
        if !ffi::preflight_screen_capture() {
            let _ = ffi::request_screen_capture();
            std::thread::sleep(Duration::from_millis(120));
        }
        if !ffi::preflight_input_monitoring() {
            let _ = ffi::request_input_monitoring();
            std::thread::sleep(Duration::from_millis(120));
        }
        std::thread::spawn(|| {
            let _ = check_automation_system_events();
        });

        let refreshed = check_all_permissions();
        if let Some(pending) = refreshed
            .iter()
            .find(|p| p.category == "core" && p.status != "granted")
        {
            // For Full Disk Access (which macOS does not auto-import via API),
            // put Halo.app's path on the clipboard so Cmd+Shift+G works immediately.
            if pending.id == "full_disk_access" {
                let id = runtime_identity();
                if let Some(path) = id.bundle_path.or(Some(id.executable)) {
                    let _ = crate::mac_tools::clipboard_write(&path);
                }
            }
            open_system_settings(&pending.settings_url)?;
        }
        return Ok(refreshed);
    }
    #[cfg(not(target_os = "macos"))]
    Ok(check_all_permissions())
}
