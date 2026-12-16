//! Native macOS automation tools: screen capture, mouse/keyboard control,
//! Accessibility UI tree, AppleScript/JXA, shell execution, and clipboard.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(target_os = "macos")]
use crate::cursor_daemon;
#[cfg(target_os = "macos")]
use crate::ffi;

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn halo_capture_probe_json(exclude_pid: i32) -> *mut std::ffi::c_char;
    fn halo_capture_screens_json(
        max_width: i32,
        quality: f64,
        cursor_only: i32,
        aspect_align: i32,
        show_cursor: i32,
        exclude_pid: i32,
    ) -> *mut std::ffi::c_char;
    fn halo_frontmost_app_json() -> *mut std::ffi::c_char;
    fn halo_bridge_free_str(ptr: *mut std::ffi::c_char);
}

#[cfg(unix)]
unsafe extern "C" {
    fn setpgid(pid: i32, pgid: i32) -> i32;
    fn kill(pid: i32, sig: i32) -> i32;
}

#[cfg(target_os = "macos")]
fn take_bridge_string(ptr: *mut std::ffi::c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    let s = unsafe { std::ffi::CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned();
    unsafe {
        halo_bridge_free_str(ptr);
    }
    Some(s)
}

static LAST_AGENT_CURSOR: Mutex<Option<(f64, f64)>> = Mutex::new(None);
static INPUT_CANCEL_GEN: AtomicU64 = AtomicU64::new(0);

/// Immediately cancels any in-progress multi-step typing, drag, or smooth scroll loop
/// (invoked when the user clicks Stop or interrupts a task).
pub fn cancel_active_input() {
    INPUT_CANCEL_GEN.fetch_add(1, Ordering::SeqCst);
}

/// Maps image pixel coordinates `(x, y)` from a screenshot of size `(img_w, img_h)`
/// onto macOS logical screen points `(logical_w, logical_h)`.
pub fn scale_point(
    x: f64,
    y: f64,
    img_w: f64,
    img_h: f64,
    logical_w: f64,
    logical_h: f64,
) -> (f64, f64) {
    let sx = if img_w > 0.0 && logical_w > 0.0 {
        (x / img_w) * logical_w
    } else {
        x
    };
    let sy = if img_h > 0.0 && logical_h > 0.0 {
        (y / img_h) * logical_h
    } else {
        y
    };
    (sx.clamp(0.0, logical_w.max(1.0)), sy.clamp(0.0, logical_h.max(1.0)))
}

fn record_agent_cursor(x: f64, y: f64) {
    if let Ok(mut guard) = LAST_AGENT_CURSOR.lock() {
        *guard = Some((x, y));
    }
}

pub fn reset_agent_cursor() {
    if let Ok(mut guard) = LAST_AGENT_CURSOR.lock() {
        *guard = None;
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HumanTakeoverResult {
    pub moved: bool,
    pub distance: f64,
    pub cursor_x: f64,
    pub cursor_y: f64,
}

pub fn check_human_takeover(threshold_px: f64) -> HumanTakeoverResult {
    #[cfg(target_os = "macos")]
    let (cx, cy) = ffi::cursor_location();
    #[cfg(not(target_os = "macos"))]
    let (cx, cy) = (0.0, 0.0);

    let last = LAST_AGENT_CURSOR.lock().ok().and_then(|g| *g);
    if let Some((lx, ly)) = last {
        let dist = ((cx - lx).powi(2) + (cy - ly).powi(2)).sqrt();
        HumanTakeoverResult {
            moved: dist > threshold_px,
            distance: dist,
            cursor_x: cx,
            cursor_y: cy,
        }
    } else {
        HumanTakeoverResult {
            moved: false,
            distance: 0.0,
            cursor_x: cx,
            cursor_y: cy,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontmostInfo {
    pub app_name: String,
    pub bundle_id: String,
    pub pid: i32,
    pub window_title: String,
}

pub fn get_frontmost_info() -> FrontmostInfo {
    #[cfg(target_os = "macos")]
    {
        // Fast, permission-free in-process query via NSWorkspace + Accessibility focused window title
        if let Some(json) = take_bridge_string(unsafe { halo_frontmost_app_json() })
            && let Ok(v) = serde_json::from_str::<serde_json::Value>(&json)
        {
            let pid = v.get("pid").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
            if pid > 0 {
                let app_name = v
                    .get("appName")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let bundle_id = v
                    .get("bundleId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let window_title = ffi::focused_window_title(pid);
                return FrontmostInfo {
                    app_name,
                    bundle_id,
                    pid,
                    window_title,
                };
            }
        }
    }

    let script = r#"
tell application "System Events"
  set fp to first application process whose frontmost is true
  set appName to name of fp
  set appId to bundle identifier of fp
  set appPid to unix id of fp
  set winTitle to ""
  try
    set winTitle to name of front window of fp
  end try
  return appName & linefeed & appId & linefeed & (appPid as text) & linefeed & winTitle
end tell
"#;
    let out = Command::new("/usr/bin/osascript")
        .args(["-e", script])
        .output();
    if let Ok(o) = out
        && o.status.success()
    {
        let text = String::from_utf8_lossy(&o.stdout);
        let mut lines = text.lines();
        let app_name = lines.next().unwrap_or("").trim().to_string();
        let bundle_id = lines.next().unwrap_or("").trim().to_string();
        let pid = lines.next().unwrap_or("0").trim().parse::<i32>().unwrap_or(0);
        let window_title = lines.next().unwrap_or("").trim().to_string();
        return FrontmostInfo {
            app_name,
            bundle_id,
            pid,
            window_title,
        };
    }
    FrontmostInfo {
        app_name: String::new(),
        bundle_id: String::new(),
        pid: 0,
        window_title: String::new(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedScreen {
    pub screen_index: usize,
    pub label: String,
    pub is_cursor_screen: bool,
    pub base64: String,
    pub mime_type: String,
    pub image_width: u32,
    pub image_height: u32,
    pub logical_origin_x: f64,
    pub logical_origin_y: f64,
    pub logical_width: f64,
    pub logical_height: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HelperCaptureOutput {
    screens: Vec<CapturedScreen>,
    cursor_x: f64,
    cursor_y: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenCaptureResult {
    pub base64: String,
    pub mime_type: String,
    pub image_width: u32,
    pub image_height: u32,
    pub logical_origin_x: f64,
    pub logical_origin_y: f64,
    pub logical_width: f64,
    pub logical_height: f64,
    pub cursor_x: f64,
    pub cursor_y: f64,
    pub frontmost_app: String,
    pub frontmost_window: String,
    pub screens: Vec<CapturedScreen>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenContentProbeResult {
    pub ok: bool,
    pub width: u32,
    pub height: u32,
    pub error: String,
}

pub fn probe_screen_content() -> ScreenContentProbeResult {
    #[cfg(not(target_os = "macos"))]
    {
        ScreenContentProbeResult {
            ok: false,
            width: 0,
            height: 0,
            error: "Only supported on macOS".into(),
        }
    }
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            return ScreenContentProbeResult {
                ok: true,
                width: 320,
                height: 240,
                error: String::new(),
            };
        }
        let pid = std::process::id() as i32;
        let Some(text) = take_bridge_string(unsafe { halo_capture_probe_json(pid) }) else {
            return ScreenContentProbeResult {
                ok: false,
                width: 0,
                height: 0,
                error: "ScreenCaptureKit probe returned empty".into(),
            };
        };
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(text.trim()) {
            ScreenContentProbeResult {
                ok: v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false),
                width: v.get("width").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
                height: v.get("height").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
                error: v
                    .get("error")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
            }
        } else {
            ScreenContentProbeResult {
                ok: false,
                width: 0,
                height: 0,
                error: "Failed to parse ScreenCaptureKit probe response".into(),
            }
        }
    }
}

fn parse_sips_dimension(sips_output: &str, key: &str) -> Option<u32> {
    for line in sips_output.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix(key) {
            let val = rest.trim_start_matches(':').trim();
            if let Ok(n) = val.parse::<u32>() {
                return Some(n);
            }
        }
    }
    None
}

pub fn capture_screen(
    max_width: u32,
    show_cursor: bool,
    cursor_only: bool,
    aspect_align: bool,
    quality: Option<f64>,
) -> Result<ScreenCaptureResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (max_width, show_cursor, cursor_only, aspect_align, quality);
        return Err("capture_screen is only supported on macOS".into());
    }

    #[cfg(target_os = "macos")]
    {
        // Primary path: in-process ScreenCaptureKit zero-disk-IO multi-monitor capture (zero subprocess)
        let target_max = max_width.clamp(320, 2560) as i32;
        let qual = quality.unwrap_or(0.78).clamp(0.3, 0.95);
        let pid = std::process::id() as i32;
        if let Some(json) = take_bridge_string(unsafe {
            halo_capture_screens_json(
                target_max,
                qual,
                i32::from(cursor_only),
                i32::from(aspect_align),
                i32::from(show_cursor),
                pid,
            )
        }) && let Ok(parsed) = serde_json::from_str::<HelperCaptureOutput>(&json)
            && let Some(primary) = parsed.screens.first()
        {
            let front = get_frontmost_info();
            return Ok(ScreenCaptureResult {
                base64: primary.base64.clone(),
                mime_type: primary.mime_type.clone(),
                image_width: primary.image_width,
                image_height: primary.image_height,
                logical_origin_x: primary.logical_origin_x,
                logical_origin_y: primary.logical_origin_y,
                logical_width: primary.logical_width,
                logical_height: primary.logical_height,
                cursor_x: parsed.cursor_x,
                cursor_y: parsed.cursor_y,
                frontmost_app: front.app_name,
                frontmost_window: front.window_title,
                screens: parsed.screens,
            });
        }

        // Fallback path: screencapture + sips (single display)
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let tmp_path = std::env::temp_dir().join(format!("halo_cap_{}_{}.jpg", std::process::id(), ts));
        let path_str = tmp_path.to_string_lossy().to_string();

        let mut args = vec!["-x", "-t", "jpg"];
        if show_cursor {
            args.push("-C");
        }
        args.push(&path_str);

        let status = Command::new("/usr/sbin/screencapture")
            .args(&args)
            .status()
            .map_err(|e| format!("screencapture failed to launch: {e}"))?;

        if !status.success() {
            let _ = std::fs::remove_file(&tmp_path);
            return Err("screencapture failed (check Screen Recording permission)".into());
        }

        let target_max = max_width.clamp(640, 2560);
        let _ = Command::new("/usr/bin/sips")
            .args([
                "-Z",
                &target_max.to_string(),
                "--setProperty",
                "formatOptions",
                "75",
                &path_str,
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        let info_out = Command::new("/usr/bin/sips")
            .args(["-g", "pixelWidth", "-g", "pixelHeight", &path_str])
            .output()
            .map_err(|e| format!("sips failed: {e}"))?;
        let info_str = String::from_utf8_lossy(&info_out.stdout);
        let image_width = parse_sips_dimension(&info_str, "pixelWidth").unwrap_or(target_max);
        let image_height = parse_sips_dimension(&info_str, "pixelHeight").unwrap_or(800);

        let bytes = std::fs::read(&tmp_path).map_err(|e| format!("read screenshot failed: {e}"))?;
        let _ = std::fs::remove_file(&tmp_path);

        let (logical_width, logical_height) = ffi::main_display_bounds();
        let (cursor_x, cursor_y) = ffi::cursor_location();
        let front = get_frontmost_info();
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let screen = CapturedScreen {
            screen_index: 1,
            label: format!(
                "screen 1 of 1 — cursor is here (image dimensions: {image_width}x{image_height} pixels)"
            ),
            is_cursor_screen: true,
            base64: b64.clone(),
            mime_type: "image/jpeg".into(),
            image_width,
            image_height,
            logical_origin_x: 0.0,
            logical_origin_y: 0.0,
            logical_width,
            logical_height,
        };

        Ok(ScreenCaptureResult {
            base64: b64,
            mime_type: "image/jpeg".into(),
            image_width,
            image_height,
            logical_origin_x: 0.0,
            logical_origin_y: 0.0,
            logical_width,
            logical_height,
            cursor_x,
            cursor_y,
            frontmost_app: front.app_name,
            frontmost_window: front.window_title,
            screens: vec![screen],
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiTreeResult {
    pub frontmost_app: String,
    pub window_title: String,
    pub pid: i32,
    pub logical_width: f64,
    pub logical_height: f64,
    pub accessibility_trusted: bool,
    pub nodes: serde_json::Value,
}

pub fn get_ui_tree(max_nodes: usize) -> UiTreeResult {
    let front = get_frontmost_info();
    #[cfg(target_os = "macos")]
    {
        let (logical_width, logical_height) = ffi::main_display_bounds();
        let trusted = ffi::is_accessibility_trusted();
        let nodes = if trusted && front.pid > 0 {
            ffi::collect_ax_tree(front.pid, max_nodes)
        } else {
            Vec::new()
        };
        UiTreeResult {
            frontmost_app: front.app_name,
            window_title: front.window_title,
            pid: front.pid,
            logical_width,
            logical_height,
            accessibility_trusted: trusted,
            nodes: serde_json::to_value(nodes).unwrap_or(serde_json::Value::Array(vec![])),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = max_nodes;
        UiTreeResult {
            frontmost_app: front.app_name,
            window_title: front.window_title,
            pid: front.pid,
            logical_width: 0.0,
            logical_height: 0.0,
            accessibility_trusted: false,
            nodes: serde_json::Value::Array(vec![]),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseActionPayload {
    pub action: String, // click | double_click | triple_click | right_click | move | drag | scroll
    pub x: f64,
    pub y: f64,
    pub x2: Option<f64>,
    pub y2: Option<f64>,
    pub coordinate_space: Option<String>, // "image" | "logical"
    pub image_width: Option<f64>,
    pub image_height: Option<f64>,
    pub logical_origin_x: Option<f64>,
    pub logical_origin_y: Option<f64>,
    pub logical_width: Option<f64>,
    pub logical_height: Option<f64>,
    pub dx: Option<i32>,
    pub dy: Option<i32>,
    pub label: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseActionResult {
    pub ok: bool,
    pub logical_x: f64,
    pub logical_y: f64,
}

/// Computes an eye-trackable smooth Bezier glide duration (in milliseconds) proportional
/// to screen travel distance so cursor arrival and OS actions stay tightly synchronized.
pub fn compute_glide_duration_ms(from_x: f64, from_y: f64, to_x: f64, to_y: f64) -> u64 {
    let dist = ((to_x - from_x).powi(2) + (to_y - from_y).powi(2)).sqrt();
    if dist < 8.0 {
        70
    } else {
        ((dist / 1200.0) * 1000.0).clamp(240.0, 520.0).round() as u64
    }
}

/// Computes natural human-like per-character cadence (in milliseconds) for character-by-character
/// typing, gently adapting speed for longer texts while adding subtle punctuation breathing.
pub fn compute_typing_delay_ms(total_chars: usize, ch: char, index: usize) -> u64 {
    let base: i64 = if total_chars <= 45 {
        36
    } else if total_chars <= 120 {
        24
    } else if total_chars <= 260 {
        16
    } else {
        12
    };
    let rhythm: i64 = match ch {
        '\n' => 38,
        '.' | ',' | '!' | '?' | ';' | ':' | '。' | '，' | '！' | '？' | '；' | '：' | '、' => 26,
        ' ' => 8,
        _ => 0,
    };
    let jitter: i64 = ((index.wrapping_mul(7) % 9) as i64) - 4;
    (base + rhythm + jitter).clamp(8, 110) as u64
}

/// Formats a shortcut key array into a clean canonical macOS keycap badge label (e.g. `⇧⌘C`, `⌘Space`).
pub fn format_hotkey_label(keys: &[String]) -> String {
    let mut has_ctrl = false;
    let mut has_opt = false;
    let mut has_shift = false;
    let mut has_cmd = false;
    let mut has_fn = false;
    let mut main = String::new();
    for raw in keys {
        let lower = raw.trim().to_ascii_lowercase();
        match lower.as_str() {
            "ctrl" | "control" => has_ctrl = true,
            "opt" | "option" | "alt" => has_opt = true,
            "shift" => has_shift = true,
            "cmd" | "command" | "meta" | "super" => has_cmd = true,
            "fn" => has_fn = true,
            "return" | "enter" => main = "↵".to_string(),
            "escape" | "esc" => main = "Esc".to_string(),
            "space" => main = "Space".to_string(),
            "tab" => main = "⇥".to_string(),
            "delete" | "backspace" => main = "⌫".to_string(),
            "up" | "arrowup" => main = "↑".to_string(),
            "down" | "arrowdown" => main = "↓".to_string(),
            "left" | "arrowleft" => main = "←".to_string(),
            "right" | "arrowright" => main = "→".to_string(),
            _ => {
                let t = raw.trim();
                if t.len() == 1 {
                    main = t.to_ascii_uppercase();
                } else {
                    main = t.to_string();
                }
            }
        }
    }
    let mut out = String::new();
    if has_fn {
        out.push_str("fn ");
    }
    if has_ctrl {
        out.push('⌃');
    }
    if has_opt {
        out.push('⌥');
    }
    if has_shift {
        out.push('⇧');
    }
    if has_cmd {
        out.push('⌘');
    }
    out.push_str(&main);
    out
}

/// Builds a rolling single-line preview of recently typed characters for the virtual cursor badge.
pub fn format_live_typing_preview(typed_so_far: &str) -> String {
    let flat: String = typed_so_far
        .chars()
        .map(|c| if c == '\n' || c == '\r' || c == '\t' { ' ' } else { c })
        .collect();
    let trimmed = flat.trim_start();
    let char_count = trimmed.chars().count();
    if char_count == 0 {
        return "输入中".to_string();
    }
    const MAX_PREVIEW: usize = 14;
    if char_count <= MAX_PREVIEW {
        format!("输入 {trimmed}")
    } else {
        let tail: String = trimmed.chars().skip(char_count - MAX_PREVIEW).collect();
        format!("输入 …{tail}")
    }
}

pub fn mouse_action(p: MouseActionPayload) -> Result<MouseActionResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = p;
        return Err("mouse_action is only supported on macOS".into());
    }

    #[cfg(target_os = "macos")]
    {
        if !ffi::is_accessibility_trusted() {
            return Err("Accessibility permission is not granted".into());
        }
        let use_logical_direct = p
            .coordinate_space
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case("logical"))
            || (p.image_width.is_none() && p.logical_width.is_none());

        let (lx, ly, lx2_opt, ly2_opt) = if use_logical_direct {
            // Direct macOS global logical coordinates (supports secondary monitors with negative or >main bounds)
            (p.x, p.y, p.x2, p.y2)
        } else {
            let (main_lw, main_lh) = ffi::main_display_bounds();
            let origin_x = p.logical_origin_x.unwrap_or(0.0);
            let origin_y = p.logical_origin_y.unwrap_or(0.0);
            let lw = p.logical_width.unwrap_or(main_lw);
            let lh = p.logical_height.unwrap_or(main_lh);
            let iw = p.image_width.unwrap_or(lw);
            let ih = p.image_height.unwrap_or(lh);
            let (local_x, local_y) = scale_point(p.x, p.y, iw, ih, lw, lh);
            let (local_x2, local_y2) =
                scale_point(p.x2.unwrap_or(p.x), p.y2.unwrap_or(p.y), iw, ih, lw, lh);
            (
                origin_x + local_x,
                origin_y + local_y,
                Some(origin_x + local_x2),
                Some(origin_y + local_y2),
            )
        };

        let (anchor_x, anchor_y) = cursor_daemon::current_anchor_position();
        let glide_ms = compute_glide_duration_ms(anchor_x, anchor_y, lx, ly);
        let glide_sec = glide_ms as f64 / 1000.0;

        match p.action.as_str() {
            "move" => {
                let lbl = p.label.as_deref().unwrap_or("移动中…");
                let _ = cursor_daemon::send_move(lx, ly, glide_sec, Some(lbl));
                std::thread::sleep(Duration::from_millis(glide_ms + 25));
                ffi::mouse_move(lx, ly);
            }
            "click" | "double_click" | "triple_click" | "right_click" => {
                let is_right = p.action == "right_click";
                let clicks: u32 = match p.action.as_str() {
                    "double_click" => 2,
                    "triple_click" => 3,
                    _ => 1,
                };
                let default_lbl = match p.action.as_str() {
                    "right_click" => "右键中…",
                    "double_click" => "双击中…",
                    "triple_click" => "三击中…",
                    _ => "点击中…",
                };
                let lbl = p.label.as_deref().unwrap_or(default_lbl);
                let _ = cursor_daemon::send_move(lx, ly, glide_sec, Some(lbl));
                std::thread::sleep(Duration::from_millis(glide_ms + 25));
                let click_cmd = if is_right { "right_click" } else { "click" };
                ffi::mouse_click_with_cb(lx, ly, is_right, clicks, |_| {
                    let _ = cursor_daemon::send(click_cmd, Some(lx), Some(ly), Some(lbl));
                    let _ = crate::sfx_daemon::play("click");
                });
                std::thread::sleep(Duration::from_millis(145));
            }
            "drag" => {
                let lx2 = lx2_opt.unwrap_or(lx);
                let ly2 = ly2_opt.unwrap_or(ly);
                let lbl = p.label.as_deref().unwrap_or("拖拽中…");
                let _ = cursor_daemon::send_move(lx, ly, glide_sec, Some(lbl));
                std::thread::sleep(Duration::from_millis(glide_ms + 25));
                let my_gen = INPUT_CANCEL_GEN.load(Ordering::SeqCst);
                let _ = cursor_daemon::send("drag_start", Some(lx), Some(ly), Some(lbl));
                let _ = crate::sfx_daemon::play("click");
                std::thread::sleep(Duration::from_millis(85));
                ffi::mouse_drag(
                    lx,
                    ly,
                    lx2,
                    ly2,
                    |sx, sy| {
                        let _ = cursor_daemon::send("drag_move", Some(sx), Some(sy), Some(lbl));
                    },
                    || INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen,
                );
                let _ = cursor_daemon::send("drag_end", Some(lx2), Some(ly2), Some(lbl));
                std::thread::sleep(Duration::from_millis(150));
            }
            "scroll" => {
                let dx = p.dx.unwrap_or(0);
                let dy = p.dy.unwrap_or(-240);
                let my_gen = INPUT_CANCEL_GEN.load(Ordering::SeqCst);
                let default_lbl = if dy.abs() >= dx.abs() {
                    if dy <= 0 { "向下滚动…" } else { "向上滚动…" }
                } else if dx >= 0 {
                    "向左滚动…"
                } else {
                    "向右滚动…"
                };
                let lbl = p.label.as_deref().unwrap_or(default_lbl);
                let _ = cursor_daemon::send_move(lx, ly, glide_sec, Some(lbl));
                std::thread::sleep(Duration::from_millis(glide_ms + 20));
                let _ = cursor_daemon::send_scroll(lx, ly, dx as f64, dy as f64, Some(lbl));
                ffi::mouse_scroll(lx, ly, dx, dy, || {
                    INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen
                });
                std::thread::sleep(Duration::from_millis(110));
            }
            other => return Err(format!("Unknown mouse action: {other}")),
        }

        // Track user's physical cursor (restored untouched) for takeover guard accuracy
        let (rx, ry) = ffi::cursor_location();
        record_agent_cursor(rx, ry);

        Ok(MouseActionResult {
            ok: true,
            logical_x: lx,
            logical_y: ly,
        })
    }
}

pub fn key_name_to_keycode(name: &str) -> Option<u16> {
    match name.trim().to_ascii_lowercase().as_str() {
        "a" => Some(0x00),
        "s" => Some(0x01),
        "d" => Some(0x02),
        "f" => Some(0x03),
        "h" => Some(0x04),
        "g" => Some(0x05),
        "z" => Some(0x06),
        "x" => Some(0x07),
        "c" => Some(0x08),
        "v" => Some(0x09),
        "b" => Some(0x0b),
        "q" => Some(0x0c),
        "w" => Some(0x0d),
        "e" => Some(0x0e),
        "r" => Some(0x0f),
        "y" => Some(0x10),
        "t" => Some(0x11),
        "1" => Some(0x12),
        "2" => Some(0x13),
        "3" => Some(0x14),
        "4" => Some(0x15),
        "6" => Some(0x16),
        "5" => Some(0x17),
        "=" | "equal" => Some(0x18),
        "9" => Some(0x19),
        "7" => Some(0x1a),
        "-" | "minus" => Some(0x1b),
        "8" => Some(0x1c),
        "0" => Some(0x1d),
        "]" => Some(0x1e),
        "o" => Some(0x1f),
        "u" => Some(0x20),
        "[" => Some(0x21),
        "i" => Some(0x22),
        "p" => Some(0x23),
        "return" | "enter" => Some(0x24),
        "l" => Some(0x25),
        "j" => Some(0x26),
        "'" => Some(0x27),
        "k" => Some(0x28),
        ";" => Some(0x29),
        "\\" => Some(0x2a),
        "," => Some(0x2b),
        "/" => Some(0x2c),
        "n" => Some(0x2d),
        "m" => Some(0x2e),
        "." => Some(0x2f),
        "tab" => Some(0x30),
        "space" => Some(0x31),
        "`" | "grave" => Some(0x32),
        "delete" | "backspace" => Some(0x33),
        "escape" | "esc" => Some(0x35),
        "f17" => Some(0x40),
        "f18" => Some(0x4f),
        "f19" => Some(0x50),
        "f20" => Some(0x5a),
        "f5" => Some(0x60),
        "f6" => Some(0x61),
        "f7" => Some(0x62),
        "f3" => Some(0x63),
        "f8" => Some(0x64),
        "f9" => Some(0x65),
        "f11" => Some(0x67),
        "f13" => Some(0x69),
        "f16" => Some(0x6a),
        "f14" => Some(0x6b),
        "f10" => Some(0x6d),
        "f12" => Some(0x6f),
        "f15" => Some(0x71),
        "home" => Some(0x73),
        "pageup" => Some(0x74),
        "forwarddelete" => Some(0x75),
        "f4" => Some(0x76),
        "end" => Some(0x77),
        "f2" => Some(0x78),
        "pagedown" => Some(0x79),
        "f1" => Some(0x7a),
        "left" | "arrowleft" => Some(0x7b),
        "right" | "arrowright" => Some(0x7c),
        "down" | "arrowdown" => Some(0x7d),
        "up" | "arrowup" => Some(0x7e),
        _ => None,
    }
}

pub fn parse_modifiers_and_key(keys: &[String]) -> Result<(u16, u64), String> {
    #[cfg(target_os = "macos")]
    let (flag_cmd, flag_ctrl, flag_alt, flag_shift, flag_fn) = (
        ffi::kCGEventFlagMaskCommand,
        ffi::kCGEventFlagMaskControl,
        ffi::kCGEventFlagMaskAlternate,
        ffi::kCGEventFlagMaskShift,
        ffi::kCGEventFlagMaskSecondaryFn,
    );
    #[cfg(not(target_os = "macos"))]
    let (flag_cmd, flag_ctrl, flag_alt, flag_shift, flag_fn) = (
        0x0010_0000_u64,
        0x0004_0000_u64,
        0x0008_0000_u64,
        0x0002_0000_u64,
        0x0080_0000_u64,
    );

    let mut flags: u64 = 0;
    let mut main_key: Option<u16> = None;

    for raw in keys {
        let lower = raw.trim().to_ascii_lowercase();
        match lower.as_str() {
            "cmd" | "command" | "meta" | "super" => flags |= flag_cmd,
            "ctrl" | "control" => flags |= flag_ctrl,
            "opt" | "option" | "alt" => flags |= flag_alt,
            "shift" => flags |= flag_shift,
            "fn" => flags |= flag_fn,
            _ => {
                let code = key_name_to_keycode(&lower)
                    .ok_or_else(|| format!("Unsupported key name: {raw}"))?;
                main_key = Some(code);
            }
        }
    }

    let keycode = main_key.ok_or_else(|| "No non-modifier key provided".to_string())?;
    Ok((keycode, flags))
}

pub fn keyboard_hotkey(keys: &[String]) -> Result<(), String> {
    let (keycode, flags) = parse_modifiers_and_key(keys)?;
    #[cfg(target_os = "macos")]
    {
        if !ffi::is_accessibility_trusted() {
            return Err("Accessibility permission is not granted".into());
        }
        let badge = format_hotkey_label(keys);
        if !badge.is_empty() {
            let _ = cursor_daemon::send_hotkey(Some(&badge));
        }
        let _ = crate::sfx_daemon::play("key");
        ffi::keyboard_hotkey(keycode, flags);
        std::thread::sleep(Duration::from_millis(110));
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (keycode, flags);
        Err("keyboard_hotkey is only supported on macOS".into())
    }
}

pub fn keyboard_type(text: &str, press_enter: bool) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (text, press_enter);
        return Err("keyboard_type is only supported on macOS".into());
    }
    #[cfg(target_os = "macos")]
    {
        if !ffi::is_accessibility_trusted() {
            return Err("Accessibility permission is not granted".into());
        }

        let chars: Vec<char> = text.chars().filter(|&c| c != '\r').collect();
        let total = chars.len();
        if total == 0 && !press_enter {
            return Ok(());
        }
        let my_gen = INPUT_CANCEL_GEN.load(Ordering::SeqCst);
        let mut typed_so_far = String::with_capacity(text.len());
        let mut last_sfx = Instant::now() - Duration::from_millis(100);

        if total > 0 {
            let _ = cursor_daemon::send_typing(Some("输入中"));
        }

        for (idx, ch) in chars.into_iter().enumerate() {
            if INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
                return Ok(());
            }
            ffi::keyboard_type_char(ch);
            typed_so_far.push(ch);

            // Stream a live rolling snippet beside the virtual cursor with animated caret
            if idx == 0 || idx % 2 == 1 || idx + 1 == total {
                let preview = format_live_typing_preview(&typed_so_far);
                let _ = cursor_daemon::send_typing(Some(&preview));
            }

            // Gentle throttled tactile keystroke tap (never buzzing even on brisk long typing)
            if !ch.is_whitespace() && last_sfx.elapsed() >= Duration::from_millis(55) {
                let _ = crate::sfx_daemon::play("key");
                last_sfx = Instant::now();
            }

            let delay_ms = compute_typing_delay_ms(total, ch, idx);
            std::thread::sleep(Duration::from_millis(delay_ms));
        }

        if INPUT_CANCEL_GEN.load(Ordering::SeqCst) != my_gen {
            return Ok(());
        }

        if press_enter {
            std::thread::sleep(Duration::from_millis(65));
            let _ = cursor_daemon::send_hotkey(Some("↵"));
            let _ = crate::sfx_daemon::play("key");
            ffi::keyboard_hotkey(0x24, 0);
            std::thread::sleep(Duration::from_millis(90));
        } else {
            std::thread::sleep(Duration::from_millis(80));
        }
        Ok(())
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

fn truncate_output(bytes: &[u8], max_bytes: usize) -> String {
    if bytes.len() <= max_bytes {
        String::from_utf8_lossy(bytes).into_owned()
    } else {
        let mut s = String::from_utf8_lossy(&bytes[..max_bytes]).into_owned();
        s.push_str("\n...[truncated]");
        s
    }
}

fn read_stream_bounded<R: Read>(mut reader: R, max_bytes: usize) -> Vec<u8> {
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

fn run_command_with_timeout(mut cmd: Command, timeout_ms: u64) -> Result<ExecResult, String> {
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
    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if start.elapsed() >= limit {
                    timed_out = true;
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

    Ok(ExecResult {
        exit_code,
        stdout: truncate_output(&stdout_bytes, 16_384),
        stderr: truncate_output(&stderr_bytes, 16_384),
        timed_out,
    })
}

pub fn run_applescript(script: &str, language: &str, timeout_ms: u64) -> Result<ExecResult, String> {
    let mut cmd = Command::new("/usr/bin/osascript");
    if language.eq_ignore_ascii_case("javascript") || language.eq_ignore_ascii_case("jxa") {
        cmd.args(["-l", "JavaScript"]);
    }
    cmd.args(["-e", script]);
    run_command_with_timeout(cmd, timeout_ms)
}

pub fn run_shell(command: &str, cwd: Option<&str>, timeout_ms: u64) -> Result<ExecResult, String> {
    let mut cmd = Command::new("/bin/zsh");
    cmd.args(["-lc", command]);
    if let Some(dir) = cwd
        && !dir.trim().is_empty()
    {
        cmd.current_dir(dir);
    }
    run_command_with_timeout(cmd, timeout_ms)
}

pub fn open_target(app: Option<&str>, url: Option<&str>, path: Option<&str>) -> Result<(), String> {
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
    if out.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if err.is_empty() {
            Err("open command returned non-zero status".into())
        } else {
            Err(err)
        }
    }
}

pub fn clipboard_read() -> Result<String, String> {
    let out = Command::new("/usr/bin/pbpaste")
        .output()
        .map_err(|e| format!("pbpaste failed: {e}"))?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

pub fn clipboard_write(text: &str) -> Result<(), String> {
    use std::io::Write;
    let mut child = Command::new("/usr/bin/pbcopy")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| format!("pbcopy failed: {e}"))?;
    if let Some(ref mut stdin) = child.stdin {
        stdin
            .write_all(text.as_bytes())
            .map_err(|e| format!("pbcopy write failed: {e}"))?;
    }
    child.wait().map_err(|e| format!("pbcopy wait failed: {e}"))?;
    Ok(())
}
