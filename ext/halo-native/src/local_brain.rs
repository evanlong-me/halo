//! Unified Apple Silicon MLX Local Brain Daemon for Halo.
//!
//! Manages the on-device `vllm-mlx` server running `Qwen3.5-4B-MLX-4bit` under Halo's unified
//! AppSupport directory (`~/Library/Application Support/me.evanlong.halo/`):
//!   - Runtime venv: `mlx-venv/bin/vllm-mlx`
//!   - Model weights: `models/qwen3.5-4b-mlx-4bit/`
//!   - OpenAI-compatible SSE + tool-calling endpoint: `http://127.0.0.1:18357/v1`

use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const DEFAULT_LOCAL_BRAIN_HOST: &str = "127.0.0.1";
pub const DEFAULT_LOCAL_BRAIN_PORT: u16 = 18357;
pub const DEFAULT_LOCAL_BRAIN_MODEL_ID: &str = "Qwen3.5-4B-MLX-4bit";

const LOCAL_BRAIN_VENV_SUBDIR: &str = "mlx-venv";
const LOCAL_BRAIN_MODEL_SUBDIR: &str = "models/qwen3.5-4b-mlx-4bit";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBrainStatus {
    pub running: bool,
    pub ready: bool,
    pub model_ready: bool,
    pub runtime_ready: bool,
    pub host: String,
    pub port: u16,
    pub base_url: String,
    pub model_id: String,
    pub model_dir: String,
    pub pid: Option<u32>,
    pub rss_mb: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalBrainStartArgs {
    pub wait_timeout_ms: Option<u64>,
}

struct ManagedLocalBrain {
    child: Child,
    port: u16,
}

static LOCAL_BRAIN_CHILD: OnceLock<Mutex<Option<ManagedLocalBrain>>> = OnceLock::new();
static LOCAL_BRAIN_PREWARM_STARTED: AtomicBool = AtomicBool::new(false);
static LOCAL_BRAIN_ATEXIT_REGISTERED: AtomicBool = AtomicBool::new(false);

fn child_slot() -> &'static Mutex<Option<ManagedLocalBrain>> {
    LOCAL_BRAIN_CHILD.get_or_init(|| Mutex::new(None))
}

#[cfg(unix)]
unsafe extern "C" {
    fn atexit(cb: extern "C" fn()) -> i32;
}

#[cfg(unix)]
extern "C" fn cleanup_local_brain_on_exit() {
    let _ = stop();
}

#[cfg(unix)]
fn ensure_atexit_registered() {
    if LOCAL_BRAIN_ATEXIT_REGISTERED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
    {
        unsafe {
            let _ = atexit(cleanup_local_brain_on_exit);
        }
    }
}

pub fn app_support_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Application Support/me.evanlong.halo")
}

pub fn mlx_venv_dir() -> PathBuf {
    app_support_dir().join(LOCAL_BRAIN_VENV_SUBDIR)
}

pub fn vllm_mlx_bin() -> PathBuf {
    mlx_venv_dir().join("bin/vllm-mlx")
}

pub fn model_dir() -> PathBuf {
    app_support_dir().join(LOCAL_BRAIN_MODEL_SUBDIR)
}

pub fn log_file_path() -> PathBuf {
    app_support_dir().join("local-brain.log")
}

pub fn is_runtime_ready() -> bool {
    vllm_mlx_bin().is_file()
}

pub fn is_model_ready() -> bool {
    let dir = model_dir();
    let checks: &[(&str, u64)] = &[
        ("config.json", 200),
        ("tokenizer.json", 100_000),
        ("chat_template.jinja", 200),
        ("model.safetensors", 500_000_000),
    ];
    checks.iter().all(|(name, min_bytes)| {
        fs::metadata(dir.join(name))
            .map(|m| m.is_file() && m.len() >= *min_bytes)
            .unwrap_or(false)
    })
}

/// Builds the `vllm-mlx serve` argument list for Halo's unified local brain.
/// Tuned for smooth interactive macOS desktop usage alongside Qwen3-ASR & Qwen3-TTS:
/// - `--mllm-prefill-step-size 512`: chunks vision/prompt prefill so Metal never freezes macOS UI
/// - `--max-tokens 2048` & `--default-thinking-token-budget 256`: prevents silent runaway decode
/// - `--cache-memory-mb 384` & `--auto-unload-idle-seconds 600`: keeps unified RAM/GPU headroom healthy
pub fn build_serve_args(model_path: &Path, host: &str, port: u16) -> Vec<String> {
    vec![
        "serve".to_string(),
        model_path.to_string_lossy().to_string(),
        "--served-model-name".to_string(),
        DEFAULT_LOCAL_BRAIN_MODEL_ID.to_string(),
        "--mllm".to_string(),
        "--host".to_string(),
        host.to_string(),
        "--port".to_string(),
        port.to_string(),
        "--max-num-seqs".to_string(),
        "1".to_string(),
        "--enable-prefix-cache".to_string(),
        "--cache-memory-mb".to_string(),
        "384".to_string(),
        "--mllm-prefill-step-size".to_string(),
        "512".to_string(),
        "--max-tokens".to_string(),
        "2048".to_string(),
        "--default-thinking-token-budget".to_string(),
        "256".to_string(),
        "--auto-unload-idle-seconds".to_string(),
        "600".to_string(),
        "--enable-auto-tool-choice".to_string(),
        "--tool-call-parser".to_string(),
        "qwen3.5".to_string(),
        "--reasoning-parser".to_string(),
        "qwen3".to_string(),
        "--default-chat-template-kwargs".to_string(),
        r#"{"enable_thinking": false}"#.to_string(),
        "--offline".to_string(),
    ]
}

/// Performs a lightweight zero-dependency HTTP probe against `GET /v1/models` on localhost.
/// Returns `Some(served_model_id)` when the OpenAI-compatible server responds with HTTP 200.
pub fn probe_v1_models(host: &str, port: u16) -> Option<String> {
    let addr: SocketAddr = format!("{host}:{port}").parse().ok()?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(350)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let req = format!(
        "GET /v1/models HTTP/1.1\r\nHost: {host}:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;
    let mut raw = String::new();
    let _ = stream.read_to_string(&mut raw);
    let (head, body) = raw.split_once("\r\n\r\n")?;
    let status_line = head.lines().next().unwrap_or_default();
    if !status_line.contains(" 200 ") {
        return None;
    }
    let parsed: serde_json::Value = serde_json::from_str(body.trim()).ok()?;
    let id = parsed
        .get("data")
        .and_then(|d| d.as_array())
        .and_then(|arr| arr.first())
        .and_then(|item| item.get("id"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| DEFAULT_LOCAL_BRAIN_MODEL_ID.to_string());
    Some(id)
}

#[cfg(target_os = "macos")]
fn find_listener_pid(port: u16) -> Option<u32> {
    let out = Command::new("/usr/sbin/lsof")
        .args([
            "-nP",
            &format!("-iTCP:{port}"),
            "-sTCP:LISTEN",
            "-t",
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .and_then(|line| line.trim().parse::<u32>().ok())
}

#[cfg(not(target_os = "macos"))]
fn find_listener_pid(_port: u16) -> Option<u32> {
    None
}

#[cfg(target_os = "macos")]
fn query_rss_mb(pid: u32) -> Option<u64> {
    let out = Command::new("/bin/ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let kb = String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse::<u64>()
        .ok()?;
    Some((kb + 512) / 1024)
}

#[cfg(not(target_os = "macos"))]
fn query_rss_mb(_pid: u32) -> Option<u64> {
    None
}

fn managed_pid_if_alive() -> Option<u32> {
    let mut slot = child_slot().lock().ok()?;
    if let Some(ref mut proc) = *slot {
        match proc.child.try_wait() {
            Ok(None) => return Some(proc.child.id()),
            _ => {
                *slot = None;
            }
        }
    }
    None
}

fn build_status(error: Option<String>) -> LocalBrainStatus {
    let model_ready = is_model_ready();
    let runtime_ready = is_runtime_ready();
    let dir_str = model_dir().to_string_lossy().to_string();
    let base_url = format!("http://{DEFAULT_LOCAL_BRAIN_HOST}:{DEFAULT_LOCAL_BRAIN_PORT}/v1");

    if cfg!(test) {
        return LocalBrainStatus {
            running: false,
            ready: false,
            model_ready,
            runtime_ready,
            host: DEFAULT_LOCAL_BRAIN_HOST.to_string(),
            port: DEFAULT_LOCAL_BRAIN_PORT,
            base_url,
            model_id: DEFAULT_LOCAL_BRAIN_MODEL_ID.to_string(),
            model_dir: dir_str,
            pid: None,
            rss_mb: None,
            error,
        };
    }

    let served_model = probe_v1_models(DEFAULT_LOCAL_BRAIN_HOST, DEFAULT_LOCAL_BRAIN_PORT);
    let ready = served_model.is_some();
    let pid = managed_pid_if_alive().or_else(|| {
        if ready {
            find_listener_pid(DEFAULT_LOCAL_BRAIN_PORT)
        } else {
            None
        }
    });
    let running = ready || pid.is_some();
    let rss_mb = pid.and_then(query_rss_mb);

    LocalBrainStatus {
        running,
        ready,
        model_ready,
        runtime_ready,
        host: DEFAULT_LOCAL_BRAIN_HOST.to_string(),
        port: DEFAULT_LOCAL_BRAIN_PORT,
        base_url,
        model_id: served_model.unwrap_or_else(|| DEFAULT_LOCAL_BRAIN_MODEL_ID.to_string()),
        model_dir: dir_str,
        pid,
        rss_mb,
        error,
    }
}

pub fn status() -> LocalBrainStatus {
    build_status(None)
}

pub fn start(wait_timeout_ms: u64) -> Result<LocalBrainStatus, String> {
    if cfg!(test) {
        return Ok(build_status(None));
    }

    // Fast path: already serving on 127.0.0.1:18357 (either spawned by Halo or pre-started)
    if probe_v1_models(DEFAULT_LOCAL_BRAIN_HOST, DEFAULT_LOCAL_BRAIN_PORT).is_some() {
        return Ok(build_status(None));
    }

    if !is_runtime_ready() {
        return Ok(build_status(Some(
            "本地大模型运行时尚未安装，请在「软件设置 → 语音与离线包」中下载可选的「本地大模型主脑」".to_string(),
        )));
    }
    if !is_model_ready() {
        return Ok(build_status(Some(
            "本地大模型主脑（Qwen3.5-4B-MLX-4bit）尚未下载，请在「软件设置 → 语音与离线包」或「Agent 设置」中按需下载".to_string(),
        )));
    }

    {
        let mut slot = child_slot()
            .lock()
            .map_err(|_| "local_brain lock poisoned".to_string())?;
        let alive = slot
            .as_mut()
            .is_some_and(|proc| matches!(proc.child.try_wait(), Ok(None)));
        if !alive {
            *slot = None;
            let bin = vllm_mlx_bin();
            let mdir = model_dir();
            let args = build_serve_args(&mdir, DEFAULT_LOCAL_BRAIN_HOST, DEFAULT_LOCAL_BRAIN_PORT);

            let log_path = log_file_path();
            if let Some(parent) = log_path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let stdout_cfg = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&log_path)
                .map(Stdio::from)
                .unwrap_or_else(|_| Stdio::null());
            let stderr_cfg = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&log_path)
                .map(Stdio::from)
                .unwrap_or_else(|_| Stdio::null());

            let child = Command::new(&bin)
                .args(&args)
                .env("PYTHONUNBUFFERED", "1")
                .env("TOKENIZERS_PARALLELISM", "false")
                .stdin(Stdio::null())
                .stdout(stdout_cfg)
                .stderr(stderr_cfg)
                .spawn()
                .map_err(|e| format!("启动本地 MLX 大脑失败: {e}"))?;

            *slot = Some(ManagedLocalBrain {
                child,
                port: DEFAULT_LOCAL_BRAIN_PORT,
            });
            #[cfg(unix)]
            ensure_atexit_registered();
        }
    }

    let deadline = Instant::now() + Duration::from_millis(wait_timeout_ms.clamp(1_000, 120_000));
    while Instant::now() < deadline {
        if probe_v1_models(DEFAULT_LOCAL_BRAIN_HOST, DEFAULT_LOCAL_BRAIN_PORT).is_some() {
            return Ok(build_status(None));
        }
        // Fail fast if child exited unexpectedly during startup
        if let Ok(mut slot) = child_slot().lock()
            && let Some(ref mut proc) = *slot
            && let Ok(Some(exit_status)) = proc.child.try_wait()
        {
            *slot = None;
            return Ok(build_status(Some(format!(
                "本地 MLX 大脑启动异常退出（{exit_status}），请查看 local-brain.log"
            ))));
        }
        std::thread::sleep(Duration::from_millis(250));
    }

    Ok(build_status(Some(
        "本地 MLX 大脑加载超时，仍在预热中，请稍后重试".to_string(),
    )))
}

pub fn prewarm_async() {
    if cfg!(test) || !is_runtime_ready() || !is_model_ready() {
        return;
    }
    if LOCAL_BRAIN_PREWARM_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    std::thread::spawn(|| {
        let _ = start(60_000);
    });
}

pub fn stop() -> Result<LocalBrainStatus, String> {
    if let Ok(mut slot) = child_slot().lock()
        && let Some(mut proc) = slot.take()
    {
        let _port = proc.port;
        let _ = proc.child.kill();
        let _ = proc.child.wait();
    }
    LOCAL_BRAIN_PREWARM_STARTED.store(false, Ordering::SeqCst);
    Ok(build_status(None))
}
