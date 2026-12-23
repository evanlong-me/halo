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

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn halo_get_system_proxy_json() -> *mut std::ffi::c_char;
    fn halo_http_start_json(spec_json: *const std::ffi::c_char) -> *mut std::ffi::c_char;
    fn halo_http_poll_json(request_id: u64, wait_ms: i32) -> *mut std::ffi::c_char;
    fn halo_http_abort(request_id: u64);
    fn halo_bridge_free_str(ptr: *mut std::ffi::c_char);
}

#[cfg(target_os = "macos")]
fn take_c_json(ptr: *mut std::ffi::c_char) -> Result<String, String> {
    if ptr.is_null() {
        return Err("Native HTTP bridge returned null".to_string());
    }
    let out = unsafe {
        let s = std::ffi::CStr::from_ptr(ptr)
            .to_string_lossy()
            .into_owned();
        halo_bridge_free_str(ptr);
        s
    };
    Ok(out)
}

pub fn get_system_proxy_json() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        take_c_json(unsafe { halo_get_system_proxy_json() })
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(r#"{"httpEnabled":false,"httpsEnabled":false,"socksEnabled":false,"pacEnabled":false,"suggestedProxyUrl":"","summary":"未开启系统代理（直连）"}"#.to_string())
    }
}

pub fn http_request_start(args: HttpRequestStartArgs) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let cfg = current_network_config();
        let spec = serde_json::json!({
            "url": args.url,
            "method": args.method.unwrap_or_else(|| "GET".to_string()),
            "headers": args.headers.unwrap_or_default(),
            "bodyBase64": args.body_base64.unwrap_or_default(),
            "timeoutMs": args.timeout_ms.unwrap_or(180_000),
            "proxyMode": args.proxy_mode.unwrap_or(cfg.mode),
            "proxyUrl": args.proxy_url.unwrap_or(cfg.proxy_url),
            "noProxy": args.no_proxy.unwrap_or(cfg.no_proxy),
        });
        let raw = serde_json::to_string(&spec).map_err(|e| format!("Serialize error: {e}"))?;
        let c_spec = std::ffi::CString::new(raw).map_err(|e| format!("CString error: {e}"))?;
        take_c_json(unsafe { halo_http_start_json(c_spec.as_ptr()) })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = args;
        Err("Native HTTP bridge is only supported on macOS".to_string())
    }
}

pub fn http_request_poll(args: HttpRequestPollArgs) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let wait_ms = args.wait_ms.unwrap_or(400).clamp(0, 2000);
        take_c_json(unsafe { halo_http_poll_json(args.request_id, wait_ms) })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = args;
        Err("Native HTTP bridge is only supported on macOS".to_string())
    }
}

pub fn http_request_abort(request_id: u64) {
    #[cfg(target_os = "macos")]
    unsafe {
        halo_http_abort(request_id);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = request_id;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn network_config_normalizes_modes() {
        let c1 = set_network_config(NetworkConfig {
            mode: "CUSTOM".into(),
            proxy_url: "  http://127.0.0.1:7890  ".into(),
            no_proxy: " localhost,127.0.0.1 ".into(),
        });
        assert_eq!(c1.mode, "custom");
        assert_eq!(c1.proxy_url, "http://127.0.0.1:7890");
        assert_eq!(current_network_config(), c1);

        let c2 = set_network_config(NetworkConfig {
            mode: "invalid_mode".into(),
            proxy_url: "".into(),
            no_proxy: "".into(),
        });
        assert_eq!(c2.mode, "system");
    }

    #[test]
    fn get_system_proxy_returns_valid_json() {
        let json = get_system_proxy_json().expect("system proxy json");
        let v: serde_json::Value = serde_json::from_str(&json).expect("valid json");
        assert!(v.get("summary").is_some());
    }
}
