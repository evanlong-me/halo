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

struct McpStdioSession {
    fingerprint: String,
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Value>,
    next_id: u64,
    server_name: Option<String>,
    server_version: Option<String>,
}

impl McpStdioSession {
    fn kill(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    fn is_alive(&mut self) -> bool {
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

    fn request(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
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
                    return Err(format!("MCP 请求 {method} 超时 ({}ms)", timeout.as_millis()));
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("MCP 进程已意外退出".to_string());
                }
            }
        }
    }

    fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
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

type SessionSlot = Arc<Mutex<Option<McpStdioSession>>>;

fn pool() -> &'static Mutex<HashMap<String, SessionSlot>> {
    static POOL: OnceLock<Mutex<HashMap<String, SessionSlot>>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn compute_fingerprint(cfg: &McpStdioConfig) -> String {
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

fn parse_semver_key(name: &str) -> (u64, u64, u64) {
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

fn resolve_command_in_path(command: &str, path_env: &str) -> String {
    if command.contains('/') {
        return crate::workspace_fs::expand_tilde(command)
            .to_string_lossy()
            .to_string();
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
fn build_enriched_path() -> String {
    let home = crate::workspace_fs::home_dir();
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
                crate::workspace_fs::expand_tilde(arg)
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
        .stderr(Stdio::null())
        .env("PATH", &enriched_path);
    crate::network::apply_to_subprocess(&mut cmd);

    if let Some(cwd) = cfg.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cmd.current_dir(crate::workspace_fs::expand_tilde(cwd));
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

    let (tx, rx) = mpsc::channel();
    spawn_stdout_reader(stdout, tx);

    let mut session = McpStdioSession {
        fingerprint: compute_fingerprint(cfg),
        child,
        stdin,
        rx,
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
