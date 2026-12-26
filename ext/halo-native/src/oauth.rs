//! Local OAuth 2.0 PKCE helpers, ephemeral loopback callback listener, and local Codex CLI
//! credential reader for Halo's subscription sign-in flows.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthPkcePair {
    pub verifier: String,
    pub challenge: String,
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackStartResult {
    pub ok: bool,
    pub session_id: u64,
    pub port: u16,
    pub redirect_uri: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackPollResult {
    pub status: String,
    pub session_id: u64,
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexLocalAuthResult {
    pub exists: bool,
    pub path: String,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
    pub account_id: Option<String>,
    pub error: Option<String>,
}

struct LoopbackSession {
    id: u64,
    port: u16,
    cancelled: Arc<AtomicBool>,
    result: Arc<Mutex<OAuthLoopbackPollResult>>,
}

static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

fn active_session() -> &'static Mutex<Option<LoopbackSession>> {
    static CELL: OnceLock<Mutex<Option<LoopbackSession>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(None))
}

fn fill_random_bytes(buf: &mut [u8]) {
    #[cfg(unix)]
    {
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            if f.read_exact(buf).is_ok() {
                return;
            }
        }
    }
    // Defensive fallback if /dev/urandom is unavailable (e.g. restricted sandbox)
    let mut seed = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x9e37_79b9_7f4a_7c15);
    seed ^= (std::process::id() as u64).wrapping_mul(0x517c_c1b7_2722_0a95);
    for b in buf.iter_mut() {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        *b = (seed >> 56) as u8;
    }
}

pub fn generate_pkce_pair() -> OAuthPkcePair {
    let mut verifier_raw = [0u8; 32];
    let mut state_raw = [0u8; 24];
    fill_random_bytes(&mut verifier_raw);
    fill_random_bytes(&mut state_raw);

    let verifier = URL_SAFE_NO_PAD.encode(verifier_raw);
    let challenge_hash = Sha256::digest(verifier.as_bytes());
    let challenge = URL_SAFE_NO_PAD.encode(challenge_hash);
    let state = URL_SAFE_NO_PAD.encode(state_raw);

    OAuthPkcePair {
        verifier,
        challenge,
        state,
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_http_request_target(raw_request: &str) -> Option<(String, HashMap<String, String>)> {
    let first_line = raw_request.lines().next()?.trim();
    let mut parts = first_line.split_whitespace();
    let _method = parts.next()?;
    let target = parts.next()?;
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q),
        None => (target.to_string(), ""),
    };
    let mut params = HashMap::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (percent_decode(k), percent_decode(v)),
            None => (percent_decode(pair), String::new()),
        };
        if !k.is_empty() {
            params.insert(k, v);
        }
    }
    Some((path, params))
}

fn send_html_response(stream: &mut TcpStream, status_line: &str, title: &str, body_msg: &str) {
    let html = format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"/><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"/><title>{title}</title><style>:root{{color-scheme:light dark}}body{{margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;background:#0f0f12;color:#f5f5f7}}@media(prefers-color-scheme:light){{body{{background:#f6f6f8;color:#18181b}}.card{{background:rgba(255,255,255,.86);border-color:rgba(0,0,0,.09)}}p{{color:#52525b}}}}.card{{max-width:340px;padding:26px 28px;border-radius:14px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.04);text-align:center}}h1{{margin:0 0 8px;font-size:15px;font-weight:600;letter-spacing:-.01em}}p{{margin:0;font-size:12.5px;line-height:1.55;color:#a1a1aa}}</style></head><body><div class=\"card\"><h1>{title}</h1><p>{body_msg}</p></div></body></html>"
    );
    let resp = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{}",
        html.len(),
        html
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn wake_loopback(port: u16) {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let _ = TcpStream::connect_timeout(&addr, Duration::from_millis(120));
}

pub fn cancel_loopback() {
    let prev = {
        let mut guard = active_session().lock().unwrap_or_else(|e| e.into_inner());
        guard.take()
    };
    if let Some(session) = prev {
        session.cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut st) = session.result.lock() {
            if st.status == "waiting" {
                st.status = "cancelled".to_string();
            }
        }
        wake_loopback(session.port);
    }
}

pub fn start_loopback(port: u16, callback_path: &str, timeout_secs: u64) -> OAuthLoopbackStartResult {
    cancel_loopback();

    let clean_path = if callback_path.trim().is_empty() {
        "/auth/callback".to_string()
    } else if callback_path.starts_with('/') {
        callback_path.trim().to_string()
    } else {
        format!("/{}", callback_path.trim())
    };

    let bind_addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = match TcpListener::bind(bind_addr) {
        Ok(l) => l,
        Err(err) => {
            return OAuthLoopbackStartResult {
                ok: false,
                session_id: 0,
                port,
                redirect_uri: format!("http://localhost:{port}{clean_path}"),
                error: Some(format!("本地回调端口 {port} 已被占用或不可用：{err}")),
            };
        }
    };
    let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
    let _ = listener.set_nonblocking(true);

    let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::SeqCst);
    let cancelled = Arc::new(AtomicBool::new(false));
    let result = Arc::new(Mutex::new(OAuthLoopbackPollResult {
        status: "waiting".to_string(),
        session_id,
        code: None,
        state: None,
        error: None,
        error_description: None,
    }));

    {
        let mut guard = active_session().lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(LoopbackSession {
            id: session_id,
            port: actual_port,
            cancelled: cancelled.clone(),
            result: result.clone(),
        });
    }

    let thread_cancelled = cancelled.clone();
    let thread_result = result.clone();
    let expected_path = clean_path.clone();
    let deadline = Instant::now() + Duration::from_secs(timeout_secs.clamp(30, 600));

    std::thread::spawn(move || {
        loop {
            if thread_cancelled.load(Ordering::SeqCst) {
                if let Ok(mut st) = thread_result.lock() {
                    if st.status == "waiting" {
                        st.status = "cancelled".to_string();
                    }
                }
                break;
            }
            if Instant::now() >= deadline {
                if let Ok(mut st) = thread_result.lock() {
                    if st.status == "waiting" {
                        st.status = "error".to_string();
                        st.error = Some("timeout".to_string());
                        st.error_description = Some("等待浏览器登录超时，请重试".to_string());
                    }
                }
                break;
            }

            match listener.accept() {
                Ok((mut stream, _)) => {
                    if thread_cancelled.load(Ordering::SeqCst) {
                        break;
                    }
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                    let mut buf = [0u8; 8192];
                    let n = match stream.read(&mut buf) {
                        Ok(n) if n > 0 => n,
                        _ => continue,
                    };
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let Some((req_path, params)) = parse_http_request_target(&req) else {
                        send_html_response(&mut stream, "400 Bad Request", "无效请求", "请返回 Halo 重试登录。");
                        continue;
                    };
                    if req_path != expected_path {
                        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        continue;
                    }

                    let code = params.get("code").cloned().filter(|s| !s.is_empty());
                    let state = params.get("state").cloned().filter(|s| !s.is_empty());
                    let err = params.get("error").cloned().filter(|s| !s.is_empty());
                    let err_desc = params
                        .get("error_description")
                        .cloned()
                        .filter(|s| !s.is_empty());

                    if let Some(ref e) = err {
                        send_html_response(
                            &mut stream,
                            "200 OK",
                            "授权未完成",
                            "你可以关闭此页面并返回 Halo 重试。",
                        );
                        if let Ok(mut st) = thread_result.lock() {
                            st.status = "error".to_string();
                            st.error = Some(e.clone());
                            st.error_description = err_desc.clone();
                        }
                        break;
                    }

                    if code.is_some() {
                        send_html_response(
                            &mut stream,
                            "200 OK",
                            "Halo 已完成授权",
                            "可以关闭此标签页，返回 Halo 继续使用。",
                        );
                        if let Ok(mut st) = thread_result.lock() {
                            st.status = "done".to_string();
                            st.code = code;
                            st.state = state;
                        }
                        break;
                    }

                    send_html_response(
                        &mut stream,
                        "400 Bad Request",
                        "缺少授权码",
                        "未收到有效的授权码，请返回 Halo 重试。",
                    );
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(60));
                }
                Err(err) => {
                    if let Ok(mut st) = thread_result.lock() {
                        if st.status == "waiting" {
                            st.status = "error".to_string();
                            st.error = Some("listen_failed".to_string());
                            st.error_description = Some(err.to_string());
                        }
                    }
                    break;
                }
            }
        }
    });

    OAuthLoopbackStartResult {
        ok: true,
        session_id,
        port: actual_port,
        redirect_uri: format!("http://localhost:{actual_port}{clean_path}"),
        error: None,
    }
}

pub fn poll_loopback(session_id: Option<u64>) -> OAuthLoopbackPollResult {
    let guard = active_session().lock().unwrap_or_else(|e| e.into_inner());
    let Some(session) = guard.as_ref() else {
        return OAuthLoopbackPollResult {
            status: "idle".to_string(),
            session_id: session_id.unwrap_or(0),
            code: None,
            state: None,
            error: None,
            error_description: None,
        };
    };
    if let Some(expected_id) = session_id {
        if expected_id != 0 && session.id != expected_id {
            return OAuthLoopbackPollResult {
                status: "cancelled".to_string(),
                session_id: expected_id,
                code: None,
                state: None,
                error: None,
                error_description: None,
            };
        }
    }
    session
        .result
        .lock()
        .map(|r| r.clone())
        .unwrap_or_else(|_| OAuthLoopbackPollResult {
            status: "error".to_string(),
            session_id: session.id,
            code: None,
            state: None,
            error: Some("lock_error".to_string()),
            error_description: None,
        })
}

fn codex_auth_path() -> PathBuf {
    if let Some(custom) = std::env::var_os("CODEX_HOME") {
        let p = PathBuf::from(custom);
        if !p.as_os_str().is_empty() {
            return p.join("auth.json");
        }
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp"));
    home.join(".codex").join("auth.json")
}

pub fn read_codex_local_auth() -> CodexLocalAuthResult {
    let path = codex_auth_path();
    let path_str = path.to_string_lossy().into_owned();
    let Ok(meta) = std::fs::metadata(&path) else {
        return CodexLocalAuthResult {
            exists: false,
            path: path_str,
            access_token: None,
            refresh_token: None,
            id_token: None,
            account_id: None,
            error: None,
        };
    };
    if meta.len() > 256 * 1024 {
        return CodexLocalAuthResult {
            exists: true,
            path: path_str,
            access_token: None,
            refresh_token: None,
            id_token: None,
            account_id: None,
            error: Some("Codex auth.json 文件异常过大".to_string()),
        };
    }
    let raw = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(err) => {
            return CodexLocalAuthResult {
                exists: true,
                path: path_str,
                access_token: None,
                refresh_token: None,
                id_token: None,
                account_id: None,
                error: Some(err.to_string()),
            };
        }
    };
    let parsed: serde_json::Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(err) => {
            return CodexLocalAuthResult {
                exists: true,
                path: path_str,
                access_token: None,
                refresh_token: None,
                id_token: None,
                account_id: None,
                error: Some(format!("解析 auth.json 失败：{err}")),
            };
        }
    };

    let tokens = parsed.get("tokens").unwrap_or(&parsed);
    let pick_str = |key: &str| -> Option<String> {
        tokens
            .get(key)
            .or_else(|| parsed.get(key))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };

    CodexLocalAuthResult {
        exists: true,
        path: path_str,
        access_token: pick_str("access_token"),
        refresh_token: pick_str("refresh_token"),
        id_token: pick_str("id_token"),
        account_id: pick_str("account_id"),
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_pkce_s256_pair() {
        let pair = generate_pkce_pair();
        assert!(pair.verifier.len() >= 43);
        assert!(pair.state.len() >= 24);
        let expected = URL_SAFE_NO_PAD.encode(Sha256::digest(pair.verifier.as_bytes()));
        assert_eq!(pair.challenge, expected);
    }

    #[test]
    fn parses_oauth_callback_query_params() {
        let req = "GET /auth/callback?code=abc%20123&state=st_42 HTTP/1.1\r\nHost: localhost:1455\r\n\r\n";
        let (path, params) = parse_http_request_target(req).expect("parsed");
        assert_eq!(path, "/auth/callback");
        assert_eq!(params.get("code").map(String::as_str), Some("abc 123"));
        assert_eq!(params.get("state").map(String::as_str), Some("st_42"));
    }

    #[test]
    fn loopback_server_captures_code_and_returns_html() {
        let started = start_loopback(0, "/auth/callback", 30);
        assert!(started.ok);
        assert!(started.port > 0);

        let mut stream =
            TcpStream::connect(("127.0.0.1", started.port)).expect("connect loopback");
        stream
            .write_all(b"GET /auth/callback?code=test_code_99&state=xyz HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .expect("write");
        let mut resp = String::new();
        let _ = stream.read_to_string(&mut resp);
        assert!(resp.contains("200 OK"));
        assert!(resp.contains("Halo"));

        let mut final_poll = poll_loopback(Some(started.session_id));
        for _ in 0..20 {
            if final_poll.status == "done" {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
            final_poll = poll_loopback(Some(started.session_id));
        }
        assert_eq!(final_poll.status, "done");
        assert_eq!(final_poll.code.as_deref(), Some("test_code_99"));
        assert_eq!(final_poll.state.as_deref(), Some("xyz"));
        cancel_loopback();
    }
}
