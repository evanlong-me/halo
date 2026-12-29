//! Streaming HTTP client bridge.
//! - macOS: delegates entirely to native `NSURLSession` (`macos_http.rs`) — HTTP/2 by default,
//!   HTTP/3 QUIC when enabled, zero `ureq` HTTP/1.1 client path.
//! - Non-macOS fallback: uses `ureq` with non-standard HTTP methods (WebDAV) enabled.

use super::{HttpRequestStartArgs, NetworkConfig};
use base64::Engine as _;
use std::collections::HashMap;
#[cfg(not(target_os = "macos"))]
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
#[cfg(not(target_os = "macos"))]
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
#[cfg(not(target_os = "macos"))]
use ureq::{Agent, Proxy};

pub(super) struct HttpStreamState {
    pub(super) chunks: Vec<Vec<u8>>,
    pub(super) headers_ready: bool,
    pub(super) headers_delivered: bool,
    pub(super) status_code: u16,
    pub(super) response_headers: HashMap<String, String>,
    pub(super) protocol: Option<String>,
    pub(super) done: bool,
    pub(super) error_message: Option<String>,
}

pub(super) struct HttpStreamHandle {
    pub(super) state: Mutex<HttpStreamState>,
    pub(super) cond: Condvar,
    pub(super) aborted: AtomicBool,
    #[cfg(target_os = "macos")]
    pub(super) cancel: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

static HTTP_HANDLES: OnceLock<Mutex<HashMap<u64, Arc<HttpStreamHandle>>>> = OnceLock::new();
static HTTP_NEXT_ID: AtomicU64 = AtomicU64::new(1);

pub(super) fn handles_map() -> &'static Mutex<HashMap<u64, Arc<HttpStreamHandle>>> {
    HTTP_HANDLES.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn next_request_id() -> u64 {
    HTTP_NEXT_ID.fetch_add(1, Ordering::Relaxed)
}

pub(super) fn json_err(msg: &str) -> Result<String, String> {
    Ok(serde_json::json!({ "ok": false, "error": msg }).to_string())
}

fn parse_bypass_list(raw: &str) -> Vec<String> {
    let items: Vec<String> = raw
        .split(|c: char| matches!(c, ',' | ';' | '\n' | ' ' | '\t' | '\r'))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
        .collect();
    if items.is_empty() {
        vec![
            "localhost".to_string(),
            "127.0.0.1".to_string(),
            "::1".to_string(),
            "*.local".to_string(),
        ]
    } else {
        items
    }
}

pub(super) fn should_bypass_host(url: &str, no_proxy: &str) -> bool {
    let Ok(uri) = url.parse::<ureq::http::Uri>() else {
        return false;
    };
    let Some(host_raw) = uri.host() else {
        return false;
    };
    let host = host_raw
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    for entry in parse_bypass_list(no_proxy) {
        if entry == "*" {
            return true;
        }
        let pat = entry.trim_start_matches('[').trim_end_matches(']');
        if let Some(suffix) = pat.strip_prefix("*.") {
            if host == suffix || host.ends_with(&format!(".{suffix}")) {
                return true;
            }
        } else if let Some(suffix) = pat.strip_prefix('.') {
            if host == suffix || host.ends_with(pat) {
                return true;
            }
        } else if host == pat {
            return true;
        }
    }
    false
}

pub(super) fn parse_proxy_url(raw: &str) -> Result<(String, String, u16), String> {
    let trimmed = raw.trim();
    let normalized = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let uri = normalized
        .parse::<ureq::http::Uri>()
        .map_err(|_| "自定义代理地址无效，请填写如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891".to_string())?;
    let raw_scheme = uri.scheme_str().unwrap_or("http").to_ascii_lowercase();
    let scheme = match raw_scheme.as_str() {
        "http" => "http".to_string(),
        "https" => "https".to_string(),
        "socks5" | "socks5h" | "socks" => "socks5".to_string(),
        _ => return Err("暂不支持的代理协议，请使用 http://、https:// 或 socks5://".to_string()),
    };
    let host = uri
        .host()
        .unwrap_or("")
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let port = uri.port_u16().unwrap_or(0);
    if host.is_empty() || port == 0 {
        return Err("自定义代理地址无效，请填写如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891".to_string());
    }
    Ok((scheme, host, port))
}

#[cfg(not(target_os = "macos"))]
fn validate_and_build_proxy(raw: &str) -> Result<Proxy, String> {
    let (scheme, host, port) = parse_proxy_url(raw)?;
    let normalized = format!("{scheme}://{host}:{port}");
    Proxy::new(&normalized)
        .map_err(|_| "自定义代理地址无效，请填写如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891".to_string())
}

pub(super) fn start(args: HttpRequestStartArgs, default_cfg: NetworkConfig) -> Result<String, String> {
    let url = args.url.trim().to_string();
    let lower_url = url.to_ascii_lowercase();
    if (!lower_url.starts_with("http://") && !lower_url.starts_with("https://"))
        || url.parse::<ureq::http::Uri>().is_err()
    {
        return json_err("Invalid URL");
    }

    let method = args
        .method
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("GET")
        .to_ascii_uppercase();
    let timeout_ms = args.timeout_ms.unwrap_or(180_000).clamp(1_000, 600_000);
    let proxy_mode = args
        .proxy_mode
        .unwrap_or(default_cfg.mode)
        .trim()
        .to_ascii_lowercase();
    let proxy_url = args.proxy_url.unwrap_or(default_cfg.proxy_url);
    let no_proxy = args.no_proxy.unwrap_or(default_cfg.no_proxy);
    let http3_enabled = args.http3_enabled.unwrap_or(default_cfg.http3_enabled);
    let bypass = proxy_mode == "direct" || should_bypass_host(&url, &no_proxy);

    let body_bytes = match args.body_base64.as_deref().map(str::trim) {
        Some(b64) if !b64.is_empty() => base64::engine::general_purpose::STANDARD
            .decode(b64)
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let req_headers = args.headers.unwrap_or_default();

    #[cfg(target_os = "macos")]
    {
        super::macos_http::start(
            url,
            method,
            req_headers,
            body_bytes,
            timeout_ms,
            proxy_mode,
            proxy_url,
            bypass,
            http3_enabled,
        )
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = http3_enabled;
        let resolved_proxy = if bypass {
            None
        } else if proxy_mode == "custom" && !proxy_url.trim().is_empty() {
            match validate_and_build_proxy(&proxy_url) {
                Ok(p) => Some(p),
                Err(msg) => return json_err(&msg),
            }
        } else {
            None
        };

        let tls = TlsConfig::builder()
            .provider(TlsProvider::NativeTls)
            .root_certs(RootCerts::PlatformVerifier)
            .build();
        let config = Agent::config_builder()
            .http_status_as_error(false)
            .allow_non_standard_methods(true)
            .tls_config(tls)
            .proxy(resolved_proxy)
            .timeout_connect(Some(Duration::from_millis(timeout_ms.min(30_000))))
            .timeout_global(Some(Duration::from_millis(timeout_ms.max(300_000))))
            .build();
        let agent: Agent = config.into();

        let req_id = next_request_id();
        let handle = Arc::new(HttpStreamHandle {
            state: Mutex::new(HttpStreamState {
                chunks: Vec::new(),
                headers_ready: false,
                headers_delivered: false,
                status_code: 0,
                response_headers: HashMap::new(),
                protocol: None,
                done: false,
                error_message: None,
            }),
            cond: Condvar::new(),
            aborted: AtomicBool::new(false),
        });

        {
            let mut map = handles_map().lock().unwrap_or_else(|e| e.into_inner());
            map.insert(req_id, Arc::clone(&handle));
        }

        let worker_handle = Arc::clone(&handle);
        std::thread::spawn(move || {
            let mut builder = ureq::http::Request::builder()
                .method(method.as_str())
                .uri(&url);
            for (k, v) in &req_headers {
                builder = builder.header(k.as_str(), v.as_str());
            }
            let req = match builder.body(body_bytes) {
                Ok(r) => r,
                Err(err) => {
                    finish_with_error(&worker_handle, format!("Invalid request: {err}"));
                    return;
                }
            };

            let resp = match agent.run(req) {
                Ok(r) => r,
                Err(err) => {
                    if !worker_handle.aborted.load(Ordering::Relaxed) {
                        finish_with_error(&worker_handle, err.to_string());
                    } else {
                        finish_done(&worker_handle);
                    }
                    return;
                }
            };

            if worker_handle.aborted.load(Ordering::Relaxed) {
                finish_done(&worker_handle);
                return;
            }

            let status_code = resp.status().as_u16();
            let mut hdrs = HashMap::new();
            for (name, value) in resp.headers() {
                if let Ok(v) = value.to_str() {
                    hdrs.insert(name.as_str().to_ascii_lowercase(), v.to_string());
                }
            }
            {
                let mut st = worker_handle.state.lock().unwrap_or_else(|e| e.into_inner());
                st.status_code = status_code;
                st.response_headers = hdrs;
                st.headers_ready = true;
                worker_handle.cond.notify_all();
            }

            let mut reader = resp.into_body().into_reader();
            let mut buf = [0u8; 4096];
            loop {
                if worker_handle.aborted.load(Ordering::Relaxed) {
                    break;
                }
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if worker_handle.aborted.load(Ordering::Relaxed) {
                            break;
                        }
                        let mut st = worker_handle.state.lock().unwrap_or_else(|e| e.into_inner());
                        st.chunks.push(buf[..n].to_vec());
                        worker_handle.cond.notify_all();
                    }
                    Err(err) => {
                        if !worker_handle.aborted.load(Ordering::Relaxed) {
                            finish_with_error(&worker_handle, err.to_string());
                            return;
                        }
                        break;
                    }
                }
            }
            finish_done(&worker_handle);
        });

        Ok(serde_json::json!({ "ok": true, "requestId": req_id }).to_string())
    }
}

pub(super) fn finish_with_error(handle: &HttpStreamHandle, msg: String) {
    let mut st = handle.state.lock().unwrap_or_else(|e| e.into_inner());
    if st.error_message.as_deref().unwrap_or("").is_empty() {
        st.error_message = Some(msg);
    }
    st.done = true;
    handle.cond.notify_all();
}

pub(super) fn finish_done(handle: &HttpStreamHandle) {
    let mut st = handle.state.lock().unwrap_or_else(|e| e.into_inner());
    st.done = true;
    handle.cond.notify_all();
}

pub(super) fn poll(request_id: u64, wait_ms: i32) -> Result<String, String> {
    let handle = {
        let map = handles_map().lock().unwrap_or_else(|e| e.into_inner());
        map.get(&request_id).cloned()
    };
    let Some(handle) = handle else {
        return Ok(serde_json::json!({
            "ok": false,
            "done": true,
            "error": "HTTP request handle not found",
        })
        .to_string());
    };

    let clamped = wait_ms.clamp(0, 2_000) as u64;
    let deadline = Instant::now() + Duration::from_millis(clamped);

    let mut st = handle.state.lock().unwrap_or_else(|e| e.into_inner());
    while !((st.headers_ready && !st.headers_delivered) || !st.chunks.is_empty() || st.done) {
        if clamped == 0 {
            break;
        }
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let (next, timeout_res) = handle
            .cond
            .wait_timeout(st, deadline - now)
            .unwrap_or_else(|e| e.into_inner());
        st = next;
        if timeout_res.timed_out() {
            break;
        }
    }

    let ready = st.headers_ready;
    if ready {
        st.headers_delivered = true;
    }
    let status = st.status_code;
    let headers = st.response_headers.clone();
    let protocol = st.protocol.clone();
    let done = st.done;
    let error = st.error_message.clone();

    let merged = if st.chunks.is_empty() {
        Vec::new()
    } else if st.chunks.len() == 1 {
        st.chunks.remove(0)
    } else {
        let total: usize = st.chunks.iter().map(Vec::len).sum();
        let mut out = Vec::with_capacity(total);
        for c in st.chunks.drain(..) {
            out.extend_from_slice(&c);
        }
        out
    };
    let remove_now = done && st.chunks.is_empty();
    drop(st);

    if remove_now {
        let mut map = handles_map().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&request_id);
    }

    let mut resp = serde_json::json!({
        "ok": true,
        "ready": ready,
        "status": status,
        "headers": headers,
        "done": done,
    });
    if let Some(proto) = protocol
        && !proto.is_empty()
    {
        resp["protocol"] = serde_json::Value::String(proto);
    }
    if !merged.is_empty() {
        resp["chunkBase64"] =
            serde_json::Value::String(base64::engine::general_purpose::STANDARD.encode(&merged));
    }
    if let Some(err) = error
        && !err.is_empty()
    {
        resp["error"] = serde_json::Value::String(err);
    }
    Ok(resp.to_string())
}

pub(super) fn abort(request_id: u64) {
    let handle = {
        let mut map = handles_map().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&request_id)
    };
    if let Some(handle) = handle {
        handle.aborted.store(true, Ordering::Relaxed);
        finish_with_error(&handle, "Aborted".to_string());
        #[cfg(target_os = "macos")]
        {
            let cancel_fn = handle
                .cancel
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take();
            if let Some(cancel) = cancel_fn {
                cancel();
            }
        }
    }
}
