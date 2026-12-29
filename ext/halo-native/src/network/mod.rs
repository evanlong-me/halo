//! Pure-Rust network configuration, macOS system proxy inspection, and streaming HTTP bridge.
//! Completely replaces `helper/bridge/bridge_network.m`.

mod http_client;
#[cfg(target_os = "macos")]
mod macos_http;
#[cfg(target_os = "macos")]
mod macos_proxy;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::process::Command;
use std::sync::{OnceLock, RwLock};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkConfig {
    /// "system" | "direct" | "custom"
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default)]
    pub proxy_url: String,
    #[serde(default = "default_no_proxy")]
    pub no_proxy: String,
    #[serde(default)]
    pub http3_enabled: bool,
}

fn default_mode() -> String {
    "system".to_string()
}

fn default_no_proxy() -> String {
    "localhost, 127.0.0.1, ::1, *.local".to_string()
}

impl Default for NetworkConfig {
    fn default() -> Self {
        Self {
            mode: default_mode(),
            proxy_url: String::new(),
            no_proxy: default_no_proxy(),
            http3_enabled: false,
        }
    }
}

impl NetworkConfig {
    pub fn normalized(mut self) -> Self {
        self.mode = match self.mode.trim().to_ascii_lowercase().as_str() {
            "direct" => "direct".to_string(),
            "custom" => "custom".to_string(),
            _ => "system".to_string(),
        };
        self.proxy_url = self.proxy_url.trim().to_string();
        self.no_proxy = self.no_proxy.trim().to_string();
        self
    }
}

static NETWORK_CONFIG: OnceLock<RwLock<NetworkConfig>> = OnceLock::new();

fn config_lock() -> &'static RwLock<NetworkConfig> {
    NETWORK_CONFIG.get_or_init(|| RwLock::new(NetworkConfig::default()))
}

pub fn set_network_config(cfg: NetworkConfig) -> NetworkConfig {
    let clean = cfg.normalized();
    if let Ok(mut guard) = config_lock().write() {
        *guard = clean.clone();
    }
    clean
}

pub fn current_network_config() -> NetworkConfig {
    config_lock()
        .read()
        .map(|g| g.clone())
        .unwrap_or_default()
}

/// Applies Halo's active network proxy config to a `/usr/bin/curl` invocation.
pub fn apply_to_curl(cmd: &mut Command) {
    let cfg = current_network_config();
    match cfg.mode.as_str() {
        "direct" => {
            cmd.args(["--noproxy", "*"]);
        }
        "custom" => {
            if !cfg.proxy_url.is_empty() {
                cmd.args(["--proxy", &cfg.proxy_url]);
                if !cfg.no_proxy.is_empty() {
                    cmd.args(["--noproxy", &cfg.no_proxy]);
                }
            }
        }
        _ => {}
    }
}

/// Applies Halo's active network proxy config to child processes (e.g. stdio MCP servers).
pub fn apply_to_subprocess(cmd: &mut Command) {
    let cfg = current_network_config();
    match cfg.mode.as_str() {
        "direct" => {
            for key in [
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "http_proxy",
                "https_proxy",
                "all_proxy",
            ] {
                cmd.env_remove(key);
            }
            cmd.env("NO_PROXY", "*");
            cmd.env("no_proxy", "*");
        }
        "custom" => {
            if !cfg.proxy_url.is_empty() {
                for key in [
                    "HTTP_PROXY",
                    "HTTPS_PROXY",
                    "ALL_PROXY",
                    "http_proxy",
                    "https_proxy",
                    "all_proxy",
                ] {
                    cmd.env(key, &cfg.proxy_url);
                }
                if !cfg.no_proxy.is_empty() {
                    cmd.env("NO_PROXY", &cfg.no_proxy);
                    cmd.env("no_proxy", &cfg.no_proxy);
                }
            }
        }
        _ => {}
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestStartArgs {
    pub url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: Option<HashMap<String, String>>,
    #[serde(default)]
    pub body_base64: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub proxy_mode: Option<String>,
    #[serde(default)]
    pub proxy_url: Option<String>,
    #[serde(default)]
    pub no_proxy: Option<String>,
    #[serde(default)]
    pub http3_enabled: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestPollArgs {
    pub request_id: u64,
    #[serde(default)]
    pub wait_ms: Option<i32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestAbortArgs {
    pub request_id: u64,
}

pub fn get_system_proxy_json() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        serde_json::to_string(&macos_proxy::read_system_proxy())
            .map_err(|e| format!("Serialize error: {e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(r#"{"httpEnabled":false,"httpsEnabled":false,"socksEnabled":false,"pacEnabled":false,"suggestedProxyUrl":"","summary":"未开启系统代理（直连）"}"#.to_string())
    }
}

pub fn http_request_start(args: HttpRequestStartArgs) -> Result<String, String> {
    http_client::start(args, current_network_config())
}

pub fn http_request_poll(args: HttpRequestPollArgs) -> Result<String, String> {
    http_client::poll(args.request_id, args.wait_ms.unwrap_or(400))
}

pub fn http_request_abort(request_id: u64) {
    http_client::abort(request_id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn read_http_head(stream: &mut std::net::TcpStream) -> String {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 512];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    buf.extend_from_slice(&chunk[..n]);
                    if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() >= 8192 {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        String::from_utf8_lossy(&buf).into_owned()
    }

    #[test]
    fn network_config_normalizes_modes() {
        let c1 = set_network_config(NetworkConfig {
            mode: "CUSTOM".into(),
            proxy_url: "  http://127.0.0.1:7890  ".into(),
            no_proxy: " localhost,127.0.0.1 ".into(),
            http3_enabled: true,
        });
        assert_eq!(c1.mode, "custom");
        assert_eq!(c1.proxy_url, "http://127.0.0.1:7890");
        assert!(c1.http3_enabled);
        assert_eq!(current_network_config(), c1);

        let c2 = set_network_config(NetworkConfig {
            mode: "invalid_mode".into(),
            proxy_url: "".into(),
            no_proxy: "".into(),
            http3_enabled: false,
        });
        assert_eq!(c2.mode, "system");
        assert!(!c2.http3_enabled);
    }

    #[test]
    fn get_system_proxy_returns_valid_json() {
        let json = get_system_proxy_json().expect("system proxy json");
        let v: serde_json::Value = serde_json::from_str(&json).expect("valid json");
        assert!(v.get("summary").is_some());
    }

    #[test]
    fn should_bypass_host_matches_wildcards_and_loopback() {
        let rules = "localhost, 127.0.0.1, ::1, *.local, .internal.test";
        assert!(http_client::should_bypass_host("http://127.0.0.1:8080/api", rules));
        assert!(http_client::should_bypass_host("http://localhost/ping", rules));
        assert!(http_client::should_bypass_host("http://printer.local/status", rules));
        assert!(http_client::should_bypass_host("http://api.internal.test/v1", rules));
        assert!(!http_client::should_bypass_host("https://api.openai.com/v1", rules));
    }

    #[test]
    fn streaming_http_handles_chunks_4xx_and_abort() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = read_http_head(&mut stream);
            let _ = stream.write_all(
                b"HTTP/1.1 418 Teapot\r\nX-Halo-Test: ok\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n6\r\nhello \r\n",
            );
            let _ = stream.flush();
            std::thread::sleep(std::time::Duration::from_millis(40));
            let _ = stream.write_all(b"5\r\nworld\r\n0\r\n\r\n");
            let _ = stream.flush();
        });

        let start_json = http_request_start(HttpRequestStartArgs {
            url: format!("http://{addr}/stream"),
            method: Some("GET".into()),
            headers: None,
            body_base64: None,
            timeout_ms: Some(5_000),
            proxy_mode: Some("direct".into()),
            proxy_url: None,
            no_proxy: None,
            http3_enabled: None,
        })
        .expect("start");
        let start_val: serde_json::Value = serde_json::from_str(&start_json).unwrap();
        assert_eq!(start_val["ok"], true);
        let req_id = start_val["requestId"].as_u64().unwrap();

        let mut body = Vec::new();
        let mut status = 0u64;
        let mut test_hdr = String::new();
        for _ in 0..20 {
            let poll_json = http_request_poll(HttpRequestPollArgs {
                request_id: req_id,
                wait_ms: Some(300),
            })
            .expect("poll");
            let v: serde_json::Value = serde_json::from_str(&poll_json).unwrap();
            if v["ready"] == true {
                status = v["status"].as_u64().unwrap_or(0);
                test_hdr = v["headers"]["x-halo-test"].as_str().unwrap_or("").to_string();
            }
            if let Some(b64) = v["chunkBase64"].as_str() {
                body.extend_from_slice(
                    &base64::engine::general_purpose::STANDARD.decode(b64).unwrap(),
                );
            }
            if v["done"] == true {
                break;
            }
        }
        server.join().unwrap();
        assert_eq!(status, 418);
        assert_eq!(test_hdr, "ok");
        assert_eq!(String::from_utf8_lossy(&body), "hello world");

        // Abort unknown handle is a safe no-op
        http_request_abort(999_999);
    }

    #[test]
    fn webdav_methods_propfind_and_mkcol_succeed() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let req = read_http_head(&mut stream);
                let first_line = req.lines().next().unwrap_or("");
                if first_line.starts_with("PROPFIND ") {
                    let body = b"<d:multistatus xmlns:d=\"DAV:\"/>";
                    let resp = format!(
                        "HTTP/1.1 207 Multi-Status\r\nContent-Type: application/xml\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.write_all(body);
                } else if first_line.starts_with("MKCOL ") {
                    let _ = stream.write_all(
                        b"HTTP/1.1 201 Created\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                } else {
                    let _ = stream.write_all(
                        b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                }
                let _ = stream.flush();
            }
        });

        let send_method = |method: &str, path: &str| -> u64 {
            let start_json = http_request_start(HttpRequestStartArgs {
                url: format!("http://{addr}{path}"),
                method: Some(method.to_string()),
                headers: Some(HashMap::from([("Depth".to_string(), "0".to_string())])),
                body_base64: None,
                timeout_ms: Some(5_000),
                proxy_mode: Some("direct".into()),
                proxy_url: None,
                no_proxy: None,
                http3_enabled: Some(false),
            })
            .expect("start webdav");
            let start_val: serde_json::Value = serde_json::from_str(&start_json).unwrap();
            assert_eq!(start_val["ok"], true, "start failed: {start_json}");
            let req_id = start_val["requestId"].as_u64().unwrap();
            let mut status = 0u64;
            for _ in 0..20 {
                let poll_json = http_request_poll(HttpRequestPollArgs {
                    request_id: req_id,
                    wait_ms: Some(300),
                })
                .expect("poll webdav");
                let v: serde_json::Value = serde_json::from_str(&poll_json).unwrap();
                if v["ready"] == true {
                    status = v["status"].as_u64().unwrap_or(0);
                }
                if v["done"] == true {
                    assert!(
                        v.get("error").is_none(),
                        "unexpected webdav error: {poll_json}"
                    );
                    break;
                }
            }
            status
        };

        assert_eq!(send_method("PROPFIND", "/dav/"), 207);
        assert_eq!(send_method("MKCOL", "/dav/Halo/"), 201);
        server.join().unwrap();
    }
}
