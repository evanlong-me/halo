use crate::{macos_tools, mcp_stdio, workspace_fs, workspace_watcher};
use super::*;

pub(super) fn try_dispatch(action: &str, payload: &str) -> Option<Result<String, String>> {
    if !matches!(action, "clipboard_read" | "clipboard_write" | "quicklook_preview" | "reveal_path_in_finder" | "fs_home_dir" | "fs_read_text" | "fs_write_text" | "fs_append_jsonl" | "skills_discover" | "skills_read" | "mcp_discover_external" | "mcp_stdio_list_tools" | "mcp_stdio_call_tool" | "mcp_stdio_stop" | "mcp_stdio_stop_all" | "workspace_watch_start" | "workspace_watch_next" | "workspace_watch_stop") { return None; }
    Some(dispatch_matched(action, payload))
}

fn dispatch_matched(action: &str, payload: &str) -> Result<String, String> {
    match action {
        "clipboard_read" => {
            let text = macos_tools::clipboard_read()?;
            to_json(&serde_json::json!({ "text": text }))
        }
        "clipboard_write" => {
            let args: ClipboardWriteArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            if args.image_path.as_deref().is_some_and(|s| !s.trim().is_empty())
                || args.file_paths.as_ref().is_some_and(|v| !v.is_empty())
            {
                macos_tools::clipboard_write_media(
                    args.image_path.as_deref(),
                    args.file_paths.as_deref(),
                )?;
                Ok(r#"{"ok":true,"verified":true}"#.to_string())
            } else if let Some(text) = args.text {
                if text.is_empty() {
                    return Err("Clipboard text cannot be empty".into());
                }
                macos_tools::clipboard_write(&text)?;
                to_json(&serde_json::json!({
                    "ok": true,
                    "verified": true,
                    "length": text.chars().count(),
                }))
            } else {
                Err("Provide text, imagePath, or filePaths".into())
            }
        }
        "quicklook_preview" => {
            let args: PathArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            macos_tools::quicklook_preview(&args.path)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "reveal_path_in_finder" => {
            let args: PathArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            macos_tools::reveal_in_finder(&args.path)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "fs_home_dir" => {
            let home = workspace_fs::home_dir();
            let halo = workspace_fs::halo_home_dir();
            to_json(&serde_json::json!({
                "homeDir": home.to_string_lossy(),
                "haloDir": halo.to_string_lossy(),
            }))
        }
        "fs_read_text" => {
            let args: FsReadArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&workspace_fs::read_text_file(
                &args.path,
                args.max_bytes.unwrap_or(512 * 1024),
            ))
        }
        "fs_write_text" => {
            let args: FsWriteArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let path = workspace_fs::write_text_file(&args.path, &args.content)?;
            to_json(&serde_json::json!({ "ok": true, "path": path }))
        }
        "fs_append_jsonl" => {
            let args: FsAppendLineArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let path = workspace_fs::append_jsonl_ring(
                &args.path,
                &args.line,
                args.max_bytes.unwrap_or(2 * 1024 * 1024),
            )?;
            to_json(&serde_json::json!({ "ok": true, "path": path }))
        }
        "skills_discover" => {
            let args: DiscoverSkillsArgs = parse_or_default(payload)?;
            let extra = args.extra_dirs.unwrap_or_default();
            to_json(&workspace_fs::discover_skills(&extra))
        }
        "skills_read" => {
            let args: ReadSkillArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&workspace_fs::read_skill_content(
                &args.skill_md_path,
                args.relative_file.as_deref(),
            ))
        }
        "mcp_discover_external" => to_json(&workspace_fs::discover_external_mcp_configs()),
        "mcp_stdio_list_tools" => {
            let cfg: mcp_stdio::McpStdioConfig =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&mcp_stdio::list_tools(&cfg))
        }
        "mcp_stdio_call_tool" => {
            let args: McpStdioCallArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let tool_args = args.arguments.unwrap_or_else(|| serde_json::json!({}));
            to_json(&mcp_stdio::call_tool(&args.config, &args.tool_name, tool_args))
        }
        "mcp_stdio_stop" => {
            let args: McpStopArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            mcp_stdio::stop_server(&args.id);
            Ok(r#"{"ok":true}"#.to_string())
        }
        "mcp_stdio_stop_all" => {
            mcp_stdio::stop_all_servers();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "workspace_watch_start" => {
            let args: WorkspaceWatchStartArgs = parse_or_default(payload)?;
            to_json(&workspace_watcher::start_watch(
                &args.extra_skill_dirs.unwrap_or_default(),
                &args.knowledge_external_dirs.unwrap_or_default(),
            ))
        }
        "workspace_watch_next" => {
            let args: WorkspaceWatchNextArgs = parse_or_default(payload)?;
            to_json(&workspace_watcher::wait_next_event(
                args.after_seq.unwrap_or(0),
            ))
        }
        "workspace_watch_stop" => {
            workspace_watcher::stop_watch();
            Ok(r#"{"ok":true}"#.to_string())
        }
        _ => Err(format!("Unknown MacBridge action: {action}")),
    }
}
