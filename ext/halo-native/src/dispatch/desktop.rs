use crate::{cursor_daemon, macos_tools, permissions};
use super::*;

pub(super) fn try_dispatch(action: &str, payload: &str) -> Option<Result<String, String>> {
    if !matches!(action, "runtime_identity" | "check_permissions" | "request_permission" | "request_all_core_permissions" | "open_system_settings" | "reveal_app_in_finder" | "ensure_windows_shareable" | "cancel_active_execution" | "soft_finish_active_stroke" | "stop_capture_stream" | "screen_stream_pulse" | "screen_stream_mark_baseline" | "capture_screen" | "get_frontmost_info" | "mouse_action" | "annotate_screen" | "screen_sweep_sample" | "check_human_takeover" | "reset_cursor_tracking" | "keyboard_type" | "keyboard_hotkey" | "run_shell" | "open_target" | "virtual_cursor") { return None; }
    Some(dispatch_matched(action, payload))
}

fn dispatch_matched(action: &str, payload: &str) -> Result<String, String> {
    match action {
        "runtime_identity" => to_json(&permissions::runtime_identity()),
        "check_permissions" => to_json(&permissions::check_all_permissions()),
        "request_permission" => {
            let args: PermissionIdArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let list = permissions::request_permission(&args.id)?;
            to_json(&list)
        }
        "request_all_core_permissions" => {
            let list = permissions::request_all_core_permissions()?;
            to_json(&list)
        }
        "open_system_settings" => {
            let args: SettingsUrlArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            permissions::open_system_settings(&args.url)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "reveal_app_in_finder" => {
            permissions::reveal_app_in_finder()?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "ensure_windows_shareable" => {
            let ok = macos_tools::ensure_windows_shareable();
            to_json(&serde_json::json!({ "ok": ok }))
        }
        "cancel_active_execution" => {
            macos_tools::cancel_active_execution();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "soft_finish_active_stroke" => {
            macos_tools::soft_finish_active_input();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "stop_capture_stream" => {
            macos_tools::stop_capture_stream();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "screen_stream_pulse" => to_json(&macos_tools::screen_stream_pulse()),
        "screen_stream_mark_baseline" => {
            macos_tools::screen_stream_mark_baseline();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "capture_screen" => {
            let args: CaptureArgs = parse_or_default(payload)?;
            let prev_hash = args
                .prev_frame_hash
                .as_deref()
                .and_then(|s| s.trim().parse::<u64>().ok());
            let res = macos_tools::capture_screen(
                args.max_width.unwrap_or(1920),
                args.show_cursor.unwrap_or(true),
                args.cursor_only.unwrap_or(false),
                args.aspect_align.unwrap_or(false),
                args.quality,
                args.use_stream_cache.unwrap_or(true),
                prev_hash,
                false,
                args.require_fresh_after_action.unwrap_or(false),
                args.fresh_wait_budget_ms,
                args.max_frame_age_ms,
                false,
            )?;
            to_json(&res)
        }
        "get_frontmost_info" => to_json(&macos_tools::get_frontmost_info()),
        "mouse_action" => {
            let args: macos_tools::MouseActionPayload =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let res = macos_tools::mouse_action(args)?;
            to_json(&res)
        }
        "annotate_screen" => {
            let args: macos_tools::AnnotateScreenPayload =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let res = macos_tools::annotate_screen(args)?;
            to_json(&res)
        }
        "screen_sweep_sample" => {
            let args: macos_tools::ScreenSweepSamplePayload =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let res = macos_tools::screen_sweep_sample(args)?;
            to_json(&res)
        }
        "check_human_takeover" => {
            let args: TakeoverArgs = parse_or_default(payload)?;
            to_json(&macos_tools::check_human_takeover(args.threshold_px.unwrap_or(65.0)))
        }
        "reset_cursor_tracking" => {
            macos_tools::reset_agent_cursor();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "keyboard_type" => {
            let args: KeyboardTypeArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let res = macos_tools::keyboard_type(
                &args.text,
                args.press_enter.unwrap_or(false),
                args.use_active_ime.unwrap_or(true),
                args.speed.as_deref(),
            )?;
            to_json(&res)
        }
        "keyboard_hotkey" => {
            let args: HotkeyArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            macos_tools::keyboard_hotkey(&args.keys)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "run_shell" => {
            let args: ShellArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let res = macos_tools::run_shell(
                &args.command,
                args.cwd.as_deref(),
                args.timeout_ms.unwrap_or(30_000),
            )?;
            to_json(&res)
        }
        "open_target" => {
            let args: OpenArgs = parse_or_default(payload)?;
            macos_tools::open_target(
                args.app.as_deref(),
                args.url.as_deref(),
                args.path.as_deref(),
            )?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "virtual_cursor" => {
            let args: cursor_daemon::VirtualCursorPayload =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            cursor_daemon::handle_payload(args)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        _ => Err(format!("Unknown MacBridge action: {action}")),
    }
}
