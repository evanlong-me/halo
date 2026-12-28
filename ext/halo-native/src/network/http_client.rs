//! Pure-Rust streaming HTTP client backed by `ureq` + macOS `native-tls` (`Security.framework`).
//! Replaces `halo_http_start_json`, `halo_http_poll_json`, and `halo_http_abort` in
//! `helper/bridge/bridge_network.m`.

use super::{HttpRequestStartArgs, NetworkConfig};
use base64::Engine as _;
use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
use ureq::{Agent, Proxy};

struct HttpStreamState {
    chunks: Vec<Vec<u8>>,
    headers_ready: bool,
    headers_delivered: bool,
    status_code: u16,
    response_headers: HashMap<String, String>,
    done: bool,
    error_message: Option<String>,
}

struct HttpStreamHandle {
    state: Mutex<HttpStreamState>,
    cond: Condvar,
    aborted: AtomicBool,
}

static HTTP_HANDLES: OnceLock<Mutex<HashMap<u64, Arc<HttpStreamHandle>>>> = OnceLock::new();
static HTTP_NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn handles_map() -> &'static Mutex<HashMap<u64, Arc<HttpStreamHandle>>> {
    HTTP_HANDLES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn json_err(msg: &str) -> Result<String, String> {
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

fn validate_and_build_proxy(raw: &str) -> Result<Proxy, String> {
    let trimmed = raw.trim();
    let normalized = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let uri = normalized
        .parse::<ureq::http::Uri>()
        .map_err(|_| "自定义代理地址无效，请填写如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891".to_string())?;
    let scheme = uri.scheme_str().unwrap_or("http").to_ascii_lowercase();
    if !matches!(scheme.as_str(), "http" | "https" | "socks5" | "socks5h" | "socks") {
        return Err("暂不支持的代理协议，请使用 http://、https:// 或 socks5://".to_string());
    }
    let host = uri.host().unwrap_or("");
    let port = uri.port_u16().unwrap_or(0);
    if host.is_empty() || port == 0 {
        return Err("自定义代理地址无效，请填写如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891".to_string());
    }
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

    let resolved_proxy = if proxy_mode == "direct" || should_bypass_host(&url, &no_proxy) {
        None
    } else if proxy_mode == "custom" && !proxy_url.trim().is_empty() {
        match validate_and_build_proxy(&proxy_url) {
            Ok(p) => Some(p),
            Err(msg) => return json_err(&msg),
        }
    } else if proxy_mode == "system" {
        #[cfg(target_os = "macos")]
        {
            let sys = super::proxy_macos::read_system_proxy();
            if !sys.suggested_proxy_url.is_empty() {
                Proxy::new(&sys.suggested_proxy_url).ok()
            } else {
                None
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            None
        }
    } else {
        None
    };

    let body_bytes = match args.body_base64.as_deref().map(str::trim) {
        Some(b64) if !b64.is_empty() => base64::engine::general_purpose::STANDARD
            .decode(b64)
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let req_headers = args.headers.unwrap_or_default();

    let tls = TlsConfig::builder()
        .provider(TlsProvider::NativeTls)
        .root_certs(RootCerts::PlatformVerifier)
        .build();
    let config = Agent::config_builder()
        .http_status_as_error(false)
        .tls_config(tls)
        .proxy(resolved_proxy)
        .timeout_connect(Some(Duration::from_millis(timeout_ms.min(30_000))))
        .timeout_global(Some(Duration::from_millis(timeout_ms.max(300_000))))
        .build();
    let agent: Agent = config.into();

    let req_id = HTTP_NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let handle = Arc::new(HttpStreamHandle {
        state: Mutex::new(HttpStreamState {
            chunks: Vec::new(),
            headers_ready: false,
            headers_delivered: false,
            status_code: 0,
            response_headers: HashMap::new(),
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

fn finish_with_error(handle: &HttpStreamHandle, msg: String) {
    let mut st = handle.state.lock().unwrap_or_else(|e| e.into_inner());
    if st.error_message.as_deref().unwrap_or("").is_empty() {
        st.error_message = Some(msg);
    }
    st.done = true;
    handle.cond.notify_all();
}

fn finish_done(handle: &HttpStreamHandle) {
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
    }
}
