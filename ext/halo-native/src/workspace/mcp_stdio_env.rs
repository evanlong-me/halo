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


#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStdioConfig {
    pub id: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    pub cwd: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpListToolsResult {
    pub ok: bool,
    pub server_name: Option<String>,
    pub server_version: Option<String>,
    pub tools: Vec<McpToolInfo>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCallToolResult {
    pub ok: bool,
    pub is_error: bool,
    pub content: String,
    pub error: Option<String>,
}

pub(super) struct McpStdioSession {
    pub(super) fingerprint: String,
    pub(super) child: Child,
    pub(super) stdin: ChildStdin,
    pub(super) rx: Receiver<Value>,
    pub(super) stderr_tail: Arc<Mutex<String>>,
    pub(super) next_id: u64,
    pub(super) server_name: Option<String>,
    pub(super) server_version: Option<String>,
}

impl McpStdioSession {
    pub(super) fn kill(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    pub(super) fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn send_message(&mut self, msg: &Value) -> Result<(), String> {
        let line = serde_json::to_string(msg).map_err(|e| format!("JSON encode error: {e}"))?;
        self.stdin
            .write_all(line.as_bytes())
            .and_then(|_| self.stdin.write_all(b"\n"))
            .and_then(|_| self.stdin.flush())
            .map_err(|e| format!("写入 MCP stdin 失败: {e}"))
    }

    pub(super) fn request(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let req_id = self.next_id;
        self.next_id += 1;

        let payload = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": method,
            "params": params,
        });
        self.send_message(&payload)?;

        let deadline = Instant::now() + timeout;
        loop {
            let now = Instant::now();
            if now >= deadline {
                return Err(format!("MCP 请求 {method} 超时 ({}ms)", timeout.as_millis()));
            }
            let remaining = deadline.saturating_duration_since(now);
            match self.rx.recv_timeout(remaining) {
                Ok(msg) => {
                    // Match JSON-RPC response id (number or string)
                    let matches_id = match msg.get("id") {
                        Some(Value::Number(n)) => n.as_u64() == Some(req_id),
                        Some(Value::String(s)) => s == &req_id.to_string(),
                        _ => false,
                    };
                    if !matches_id {
                        // Server notification or unrelated frame — keep waiting
                        continue;
                    }
                    if let Some(err) = msg.get("error") {
                        let code = err.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);
                        let message = err
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("MCP server error");
                        return Err(format!("MCP error ({code}): {message}"));
                    }
                    return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    let tail = self
                        .stderr_tail
                        .lock()
                        .ok()
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    return Err(match tail {
                        Some(msg) => format!("MCP 请求 {method} 超时 ({}ms)：{msg}", timeout.as_millis()),
                        None => format!("MCP 请求 {method} 超时 ({}ms)", timeout.as_millis()),
                    });
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    let tail = self
                        .stderr_tail
                        .lock()
                        .ok()
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    return Err(match tail {
                        Some(msg) => format!("MCP 进程已意外退出：{msg}"),
                        None => "MCP 进程已意外退出".to_string(),
                    });
                }
            }
        }
    }

    pub(super) fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        self.send_message(&payload)
    }
}

impl Drop for McpStdioSession {
    fn drop(&mut self) {
        self.kill();
    }
}

pub(super) type SessionSlot = Arc<Mutex<Option<McpStdioSession>>>;

pub(super) fn pool() -> &'static Mutex<HashMap<String, SessionSlot>> {
    static POOL: OnceLock<Mutex<HashMap<String, SessionSlot>>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn compute_fingerprint(cfg: &McpStdioConfig) -> String {
    let mut env_pairs: Vec<(&String, &String)> = cfg.env.iter().collect();
    env_pairs.sort_by(|a, b| a.0.cmp(b.0));
    serde_json::to_string(&(
        &cfg.command,
        &cfg.args,
        &cfg.cwd,
        env_pairs,
    ))
    .unwrap_or_default()
}

pub(super) fn parse_semver_key(name: &str) -> (u64, u64, u64) {
    let trimmed = name.trim_start_matches(['v', 'V']);
    let mut parts = trimmed.split('.').map(|p| {
        p.chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse::<u64>()
            .unwrap_or(0)
    });
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

pub(super) fn resolve_command_in_path(command: &str, path_env: &str) -> String {
    if command.contains('/') {
        let expanded = super::fs::expand_tilde(command);
        if expanded.is_file() {
            return expanded.to_string_lossy().to_string();
        }
        let raw_str = expanded.to_string_lossy();
        let is_version_mgr_path = raw_str.contains("/.nvm/versions/node/")
            || raw_str.contains("/.fnm/")
            || raw_str.contains("/.volta/")
            || raw_str.contains("/.asdf/");
        if is_version_mgr_path
            && let Some(bin_name) = expanded.file_name().and_then(|n| n.to_str())
            && matches!(
                bin_name,
                "node" | "npx" | "npm" | "bun" | "uvx" | "uv" | "python" | "python3"
            )
        {
            for dir in path_env.split(':').filter(|s| !s.is_empty()) {
                let candidate = std::path::Path::new(dir).join(bin_name);
                if candidate.is_file() {
                    return candidate.to_string_lossy().to_string();
                }
            }
        }
        return raw_str.to_string();
    }
    for dir in path_env.split(':').filter(|s| !s.is_empty()) {
        let candidate = std::path::Path::new(dir).join(command);
        if candidate.is_file() {
            return candidate.to_string_lossy().to_string();
        }
    }
    command.to_string()
}

/// Builds an enriched `PATH` so GUI-launched macOS apps (whose default PATH is only `/usr/bin:/bin`)
/// reliably resolve `npx`, `node`, `uvx`, `python3`, `bun`, `cargo`, etc.
pub(super) fn build_enriched_path() -> String {
    let home = super::fs::home_dir();
    let mut parts: Vec<String> = vec![
        "/opt/homebrew/bin".to_string(),
        "/opt/homebrew/sbin".to_string(),
        "/usr/local/bin".to_string(),
        home.join(".local/bin").to_string_lossy().to_string(),
        home.join(".bun/bin").to_string_lossy().to_string(),
        home.join(".cargo/bin").to_string_lossy().to_string(),
        home.join(".volta/bin").to_string_lossy().to_string(),
        home.join(".fnm/current/bin").to_string_lossy().to_string(),
    ];

    // Pick newest nvm node bin if present
    let nvm_root = home.join(".nvm/versions/node");
    if let Ok(entries) = std::fs::read_dir(&nvm_root) {
        let mut versions: Vec<String> = entries
            .filter_map(|e| e.ok().and_then(|x| x.file_name().into_string().ok()))
            .collect();
        versions.sort_by(|a, b| parse_semver_key(a).cmp(&parse_semver_key(b)).then_with(|| a.cmp(b)));
        if let Some(latest) = versions.last() {
            parts.push(nvm_root.join(latest).join("bin").to_string_lossy().to_string());
        }
    }

    if let Ok(existing) = std::env::var("PATH") {
        for p in existing.split(':') {
            if !p.is_empty() && !parts.iter().any(|x| x == p) {
                parts.push(p.to_string());
            }
        }
    }
    for sys in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
        if !parts.iter().any(|x| x == sys) {
            parts.push(sys.to_string());
        }
    }
    parts.join(":")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_command_recovers_stale_nvm_node_path() {
        let tmp = std::env::temp_dir().join(format!("halo_mcp_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let bin_dir = tmp.join("bin");
        std::fs::create_dir_all(&bin_dir).expect("mkdir");
        let fake_node = bin_dir.join("node");
        std::fs::write(&fake_node, "#!/bin/sh\n").expect("write");

        let stale = "/Users/nonexistent/.nvm/versions/node/v0.0.0/bin/node";
        let resolved = resolve_command_in_path(stale, &bin_dir.to_string_lossy());
        assert_eq!(resolved, fake_node.to_string_lossy());

        // Existing absolute path stays untouched
        let existing = resolve_command_in_path(&fake_node.to_string_lossy(), "/nonexistent");
        assert_eq!(existing, fake_node.to_string_lossy());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}

