#![allow(unused_imports)]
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

pub(super) struct LoopbackSession {
    pub(super) id: u64,
    pub(super) port: u16,
    pub(super) cancelled: Arc<AtomicBool>,
    pub(super) result: Arc<Mutex<OAuthLoopbackPollResult>>,
}

pub(super) static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

pub(super) fn active_session() -> &'static Mutex<Option<LoopbackSession>> {
    static CELL: OnceLock<Mutex<Option<LoopbackSession>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(None))
}

pub(super) fn fill_random_bytes(buf: &mut [u8]) {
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

pub(super) fn percent_decode(input: &str) -> String {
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

pub(super) fn send_html_response(stream: &mut TcpStream, status_line: &str, title: &str, body_msg: &str) {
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

pub(super) fn wake_loopback(port: u16) {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let _ = TcpStream::connect_timeout(&addr, Duration::from_millis(120));
}

