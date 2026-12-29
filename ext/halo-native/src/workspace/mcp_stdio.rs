#![allow(unused_imports)]
//! Persistent MCP (Model Context Protocol) stdio client manager.
//!
//! Spawns local command-based MCP servers (`npx`, `uvx`, `node`, `python3`, etc.),
//! completes the JSON-RPC 2.0 `initialize` handshake once, and reuses the live process
//! for fast `tools/list` and `tools/call` operations with strict per-call timeouts.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
pub use super::mcp_stdio_env::{McpCallToolResult, McpListToolsResult, McpStdioConfig, McpToolInfo};
use super::mcp_stdio_env::*;

fn spawn_stdout_reader(stdout: std::process::ChildStdout, tx: mpsc::Sender<Value>) {
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        loop {
            line.clear();
            let Ok(n) = reader.read_line(&mut line) else {
                break;
            };
            if n == 0 {
                break;
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }

            // Support Content-Length framed MCP/LSP messages as fallback
            if let Some(rest) = trimmed
                .strip_prefix("Content-Length:")
                .or_else(|| trimmed.strip_prefix("content-length:"))
            {
                if let Ok(len) = rest.trim().parse::<usize>() {
                    // Drain remaining header lines until empty line
                    let mut hdr = String::new();
                    loop {
                        hdr.clear();
                        match reader.read_line(&mut hdr) {
                            Ok(0) | Err(_) => return,
                            Ok(_) if hdr.trim().is_empty() => break,
                            Ok(_) => {}
                        }
                    }
                    let mut body = vec![0u8; len.min(16 * 1024 * 1024)];
                    if reader.read_exact(&mut body).is_ok() {
                        if let Ok(val) = serde_json::from_slice::<Value>(&body) {
                            if tx.send(val).is_err() {
                                break;
                            }
                        }
                    }
                }
                continue;
            }

            if trimmed.starts_with('{') {
                if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                    if tx.send(val).is_err() {
                        break;
                    }
                }
            }
        }
    });
}

fn spawn_stderr_reader(stderr: std::process::ChildStderr, tail: Arc<Mutex<String>>) {
    thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut line = String::new();
        let mut recent: Vec<String> = Vec::with_capacity(4);
        loop {
            line.clear();
            let Ok(n) = reader.read_line(&mut line) else {
                break;
            };
            if n == 0 {
                break;
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if recent.len() >= 3 {
                recent.remove(0);
            }
            recent.push(trimmed.chars().take(240).collect());
            if let Ok(mut guard) = tail.lock() {
                let mut joined = recent.join(" | ");
                if joined.chars().count() > 600 {
                    joined = joined.chars().rev().take(600).collect::<Vec<_>>().into_iter().rev().collect();
                }
                *guard = joined;
            }
        }
    });
}

fn spawn_and_initialize(cfg: &McpStdioConfig) -> Result<McpStdioSession, String> {
    let command = cfg.command.trim();
    if command.is_empty() {
        return Err("MCP command 不能为空".to_string());
    }

    let enriched_path = build_enriched_path();
    let resolved_cmd = resolve_command_in_path(command, &enriched_path);
    let expanded_args: Vec<String> = cfg
        .args
        .iter()
        .map(|arg| {
            if arg == "~" || arg.starts_with("~/") {
                super::fs::expand_tilde(arg)
                    .to_string_lossy()
                    .to_string()
            } else {
                arg.clone()
            }
        })
        .collect();

    let mut cmd = Command::new(&resolved_cmd);
    cmd.args(&expanded_args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PATH", &enriched_path);
    crate::network::apply_to_subprocess(&mut cmd);

    if let Some(cwd) = cfg.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cmd.current_dir(super::fs::expand_tilde(cwd));
    }
    for (k, v) in &cfg.env {
        cmd.env(k, v);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 MCP 服务 `{command}` 失败: {e}"))?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法打开 MCP stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法打开 MCP stdout".to_string())?;

    let stderr_tail = Arc::new(Mutex::new(String::new()));
    if let Some(stderr) = child.stderr.take() {
        spawn_stderr_reader(stderr, Arc::clone(&stderr_tail));
    }

    let (tx, rx) = mpsc::channel();
    spawn_stdout_reader(stdout, tx);

    let mut session = McpStdioSession {
        fingerprint: compute_fingerprint(cfg),
        child,
        stdin,
        rx,
        stderr_tail,
        next_id: 1,
        server_name: None,
        server_version: None,
    };

    let init_timeout = Duration::from_millis(cfg.timeout_ms.unwrap_or(20_000).clamp(3_000, 60_000));
    let init_res = session.request(
        "initialize",
        json!({
            "protocolVersion": "2024-11-05",
            "capabilities": {
                "tools": {}
            },
            "clientInfo": {
                "name": "Halo",
                "version": env!("CARGO_PKG_VERSION")
            }
        }),
        init_timeout,
    )?;

    if let Some(info) = init_res.get("serverInfo") {
        session.server_name = info.get("name").and_then(|v| v.as_str()).map(String::from);
        session.server_version = info.get("version").and_then(|v| v.as_str()).map(String::from);
    }

    let _ = session.notify("notifications/initialized", json!({}));
    Ok(session)
}

fn with_session<T, F>(cfg: &McpStdioConfig, op: F) -> Result<T, String>
where
    F: FnOnce(&mut McpStdioSession) -> Result<T, String>,
{
    // Hold the global pool map lock ONLY long enough to grab the per-server slot so a slow or
    // hung stdio server never blocks unrelated MCP servers or `stop_all_servers`.
    let slot = {
        let mut guard = pool().lock().map_err(|_| "MCP 进程池锁异常".to_string())?;
        guard
            .entry(cfg.id.clone())
            .or_insert_with(|| Arc::new(Mutex::new(None)))
            .clone()
    };

    let mut slot_guard = slot.lock().map_err(|_| "MCP 会话锁异常".to_string())?;
    let fp = compute_fingerprint(cfg);

    let needs_spawn = match slot_guard.as_mut() {
        Some(existing) => existing.fingerprint != fp || !existing.is_alive(),
        None => true,
    };

    if needs_spawn {
        if let Some(mut old) = slot_guard.take() {
            old.kill();
        }
        let fresh = spawn_and_initialize(cfg)?;
        *slot_guard = Some(fresh);
    }

    let session = slot_guard
        .as_mut()
        .ok_or_else(|| "MCP 会话不可用".to_string())?;

    let res = op(session);
    if res.is_err() && !session.is_alive() {
        if let Some(mut dead) = slot_guard.take() {
            dead.kill();
        }
    }
    res
}

pub fn list_tools(cfg: &McpStdioConfig) -> McpListToolsResult {
    let timeout = Duration::from_millis(cfg.timeout_ms.unwrap_or(20_000).clamp(3_000, 60_000));
    match with_session(cfg, |session| {
        let res = session.request("tools/list", json!({}), timeout)?;
        let tools_arr = res
            .get("tools")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let tools = tools_arr
            .into_iter()
            .filter_map(|item| {
                let name = item.get("name")?.as_str()?.trim().to_string();
                if name.is_empty() {
                    return None;
                }
                let description = item
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let input_schema = item
                    .get("inputSchema")
                    .cloned()
                    .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
                Some(McpToolInfo {
                    name,
                    description,
                    input_schema,
                })
            })
            .collect::<Vec<_>>();
        Ok((
            session.server_name.clone(),
            session.server_version.clone(),
            tools,
        ))
    }) {
        Ok((server_name, server_version, tools)) => McpListToolsResult {
            ok: true,
            server_name,
            server_version,
            tools,
            error: None,
        },
        Err(err) => McpListToolsResult {
            ok: false,
            server_name: None,
            server_version: None,
            tools: Vec::new(),
            error: Some(err),
        },
    }
}

pub fn call_tool(
    cfg: &McpStdioConfig,
    tool_name: &str,
    arguments: Value,
) -> McpCallToolResult {
    let timeout = Duration::from_millis(cfg.timeout_ms.unwrap_or(30_000).clamp(3_000, 120_000));
    match with_session(cfg, |session| {
        let res = session.request(
            "tools/call",
            json!({
                "name": tool_name,
                "arguments": arguments,
            }),
            timeout,
        )?;
        let is_error = res
            .get("isError")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let text = extract_mcp_content_text(&res);
        Ok((is_error, text))
    }) {
        Ok((is_error, content)) => McpCallToolResult {
            ok: !is_error,
            is_error,
            content,
            error: if is_error {
                Some("MCP 工具返回错误".to_string())
            } else {
                None
            },
        },
        Err(err) => McpCallToolResult {
            ok: false,
            is_error: true,
            content: String::new(),
            error: Some(err),
        },
    }
}

pub fn stop_server(id: &str) {
    let slot = pool().lock().ok().and_then(|mut guard| guard.remove(id));
    if let Some(slot) = slot
        && let Ok(mut guard) = slot.lock()
        && let Some(mut session) = guard.take()
    {
        session.kill();
    }
}

pub fn stop_all_servers() {
    let slots: Vec<SessionSlot> = pool()
        .lock()
        .map(|mut guard| guard.drain().map(|(_, s)| s).collect())
        .unwrap_or_default();
    for slot in slots {
        if let Ok(mut guard) = slot.lock()
            && let Some(mut session) = guard.take()
        {
            session.kill();
        }
    }
}

fn extract_mcp_content_text(result: &Value) -> String {
    if let Some(arr) = result.get("content").and_then(|v| v.as_array()) {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
                parts.push(text.to_string());
            } else if let Some(uri) = item.get("resource").and_then(|r| r.get("uri")).and_then(|u| u.as_str()) {
                let res_text = item
                    .get("resource")
                    .and_then(|r| r.get("text"))
                    .and_then(|t| t.as_str())
                    .unwrap_or("");
                if res_text.is_empty() {
                    parts.push(format!("[Resource: {uri}]"));
                } else {
                    parts.push(format!("[Resource: {uri}]\n{res_text}"));
                }
            } else {
                parts.push(item.to_string());
            }
        }
        if !parts.is_empty() {
            return parts.join("\n\n");
        }
    }
    if let Some(structured) = result.get("structuredContent") {
        return serde_json::to_string_pretty(structured).unwrap_or_else(|_| structured.to_string());
    }
    serde_json::to_string_pretty(result).unwrap_or_else(|_| result.to_string())
}
