//! Local on-device Voice Engine for Halo:
//!  - STT: Qwen3-ASR 0.6B via embedded zero-dependency pure-C Accelerate engine (`halo-qwen-asr`)
//!  - TTS: Paradee-zh v2.0.0 via in-process zero-dependency pure-Rust engine (`paradee-infer` + `paradee-g2p`)
//!  - Mic: Native macOS AVFoundation 16 kHz mono WAV recorder (`halo-mic`)
//!
//! Models are NEVER downloaded automatically; the user downloads them on-demand inside Halo.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use paradee_dsp::{join_pieces, write_wav_pcm16};
use paradee_g2p::tolerant::strip_links;
use paradee_g2p::zh_tn::{split_phonemes, split_sentences};
use paradee_g2p::{BilingualG2p, G2pOpts};
use paradee_infer::ParadeeEngine;

#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt;

#[cfg(target_os = "macos")]
const MIC_HELPER_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-mic"));

#[cfg(target_os = "macos")]
const QWEN_ASR_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-qwen-asr"));

#[derive(Clone, Copy)]
struct ModelFileSpec {
    name: &'static str,
    approx_bytes: u64,
    min_valid_bytes: u64,
    urls: &'static [&'static str],
}

const ASR_FILES: &[ModelFileSpec] = &[
    ModelFileSpec {
        name: "config.json",
        approx_bytes: 6_193,
        min_valid_bytes: 200,
        urls: &[
            "https://huggingface.co/Qwen/Qwen3-ASR-0.6B/resolve/main/config.json",
            "https://hf-mirror.com/Qwen/Qwen3-ASR-0.6B/resolve/main/config.json",
        ],
    },
    ModelFileSpec {
        name: "generation_config.json",
        approx_bytes: 142,
        min_valid_bytes: 10,
        urls: &[
            "https://huggingface.co/Qwen/Qwen3-ASR-0.6B/resolve/main/generation_config.json",
            "https://hf-mirror.com/Qwen/Qwen3-ASR-0.6B/resolve/main/generation_config.json",
        ],
    },
    ModelFileSpec {
        name: "vocab.json",
        approx_bytes: 2_776_833,
        min_valid_bytes: 100_000,
        urls: &[
            "https://huggingface.co/Qwen/Qwen3-ASR-0.6B/resolve/main/vocab.json",
            "https://hf-mirror.com/Qwen/Qwen3-ASR-0.6B/resolve/main/vocab.json",
        ],
    },
    ModelFileSpec {
        name: "merges.txt",
        approx_bytes: 1_671_853,
        min_valid_bytes: 100_000,
        urls: &[
            "https://huggingface.co/Qwen/Qwen3-ASR-0.6B/resolve/main/merges.txt",
            "https://hf-mirror.com/Qwen/Qwen3-ASR-0.6B/resolve/main/merges.txt",
        ],
    },
    ModelFileSpec {
        name: "model.safetensors",
        approx_bytes: 1_876_091_704,
        min_valid_bytes: 500_000_000,
        urls: &[
            "https://huggingface.co/Qwen/Qwen3-ASR-0.6B/resolve/main/model.safetensors",
            "https://hf-mirror.com/Qwen/Qwen3-ASR-0.6B/resolve/main/model.safetensors",
        ],
    },
];

const TTS_FILES: &[ModelFileSpec] = &[
    ModelFileSpec {
        name: "paradee_v12.p8m",
        approx_bytes: 8_137_216,
        min_valid_bytes: 1_000_000,
        urls: &[
            "https://github.com/green-dalii/paradee-zh/releases/download/v2.0.0/paradee_v12.p8m",
            "https://ghfast.top/https://github.com/green-dalii/paradee-zh/releases/download/v2.0.0/paradee_v12.p8m",
        ],
    },
    ModelFileSpec {
        name: "paradee_g2p.bin",
        approx_bytes: 7_828_252,
        min_valid_bytes: 1_000_000,
        urls: &[
            "https://github.com/green-dalii/paradee-zh/releases/download/v2.0.0/paradee_g2p.bin",
            "https://ghfast.top/https://github.com/green-dalii/paradee-zh/releases/download/v2.0.0/paradee_g2p.bin",
        ],
    },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModelState {
    pub id: String,
    pub name: String,
    pub status: String, // "not_downloaded" | "downloading" | "ready" | "error"
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub progress: f64,
    pub current_file: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatusResult {
    pub asr: VoiceModelState,
    pub tts: VoiceModelState,
    pub recording: bool,
    pub speaking: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModelArgs {
    pub model: String, // "asr" | "tts"
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSpeakArgs {
    pub text: String,
    pub speed: Option<f32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeResult {
    pub ok: bool,
    pub text: String,
}

struct ActiveDownload {
    cancel: Arc<AtomicBool>,
    downloaded_bytes: u64,
    total_bytes: u64,
    current_file: String,
    error: Option<String>,
    running: bool,
}

struct ActiveRecording {
    child: Child,
    wav_path: PathBuf,
}

struct LoadedParadee {
    engine: ParadeeEngine,
    g2p: BilingualG2p,
}

static DOWNLOADS: OnceLock<Mutex<HashMap<String, ActiveDownload>>> = OnceLock::new();
static RECORDING: OnceLock<Mutex<Option<ActiveRecording>>> = OnceLock::new();
static SPEAKING_CHILD: OnceLock<Mutex<Option<(Child, PathBuf)>>> = OnceLock::new();
static PARADEE_CACHE: OnceLock<Mutex<Option<LoadedParadee>>> = OnceLock::new();

fn downloads_map() -> &'static Mutex<HashMap<String, ActiveDownload>> {
    DOWNLOADS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn recording_slot() -> &'static Mutex<Option<ActiveRecording>> {
    RECORDING.get_or_init(|| Mutex::new(None))
}

fn speaking_slot() -> &'static Mutex<Option<(Child, PathBuf)>> {
    SPEAKING_CHILD.get_or_init(|| Mutex::new(None))
}

fn paradee_cache() -> &'static Mutex<Option<LoadedParadee>> {
    PARADEE_CACHE.get_or_init(|| Mutex::new(None))
}

fn app_support_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Application Support/me.evanlong.halo")
}

fn model_dir(which: &str) -> Result<PathBuf, String> {
    let sub = match which {
        "asr" => "models/qwen3-asr-0.6b",
        "tts" => "models/paradee-zh",
        other => return Err(format!("Unknown voice model id: {other}")),
    };
    Ok(app_support_dir().join(sub))
}

fn model_specs(which: &str) -> Result<(&'static str, &'static [ModelFileSpec]), String> {
    match which {
        "asr" => Ok(("Qwen3-ASR 0.6B", ASR_FILES)),
        "tts" => Ok(("Paradee-zh", TTS_FILES)),
        other => Err(format!("Unknown voice model id: {other}")),
    }
}

fn total_spec_bytes(specs: &[ModelFileSpec]) -> u64 {
    specs.iter().map(|s| s.approx_bytes).sum()
}

pub fn is_model_ready(which: &str) -> bool {
    let Ok(dir) = model_dir(which) else {
        return false;
    };
    let Ok((_, specs)) = model_specs(which) else {
        return false;
    };
    specs.iter().all(|f| {
        let p = dir.join(f.name);
        fs::metadata(&p)
            .map(|m| m.is_file() && m.len() >= f.min_valid_bytes)
            .unwrap_or(false)
    })
}

fn installed_bytes(which: &str) -> u64 {
    let Ok(dir) = model_dir(which) else {
        return 0;
    };
    let Ok((_, specs)) = model_specs(which) else {
        return 0;
    };
    specs
        .iter()
        .map(|f| {
            let complete = fs::metadata(dir.join(f.name)).map(|m| m.len()).unwrap_or(0);
            if complete > 0 {
                complete
            } else {
                fs::metadata(dir.join(format!("{}.part", f.name)))
                    .map(|m| m.len())
                    .unwrap_or(0)
            }
        })
        .sum()
}

fn model_state(which: &str) -> VoiceModelState {
    let (name, specs) = model_specs(which).unwrap_or(("Unknown", &[]));
    let total = total_spec_bytes(specs);

    if let Ok(map) = downloads_map().lock()
        && let Some(dl) = map.get(which)
    {
        if dl.running {
            let prog = if dl.total_bytes > 0 {
                (dl.downloaded_bytes as f64 / dl.total_bytes as f64).clamp(0.0, 0.999)
            } else {
                0.0
            };
            return VoiceModelState {
                id: which.to_string(),
                name: name.to_string(),
                status: "downloading".to_string(),
                downloaded_bytes: dl.downloaded_bytes,
                total_bytes: dl.total_bytes,
                progress: prog,
                current_file: dl.current_file.clone(),
                error: None,
            };
        }
        if let Some(err) = &dl.error {
            if !is_model_ready(which) {
                return VoiceModelState {
                    id: which.to_string(),
                    name: name.to_string(),
                    status: "error".to_string(),
                    downloaded_bytes: installed_bytes(which),
                    total_bytes: total,
                    progress: 0.0,
                    current_file: String::new(),
                    error: Some(err.clone()),
                };
            }
        }
    }

    if is_model_ready(which) {
        let sz = installed_bytes(which);
        return VoiceModelState {
            id: which.to_string(),
            name: name.to_string(),
            status: "ready".to_string(),
            downloaded_bytes: sz,
            total_bytes: sz.max(total),
            progress: 1.0,
            current_file: String::new(),
            error: None,
        };
    }

    VoiceModelState {
        id: which.to_string(),
        name: name.to_string(),
        status: "not_downloaded".to_string(),
        downloaded_bytes: installed_bytes(which),
        total_bytes: total,
        progress: 0.0,
        current_file: String::new(),
        error: None,
    }
}

fn refresh_speaking_state() -> bool {
    if let Ok(mut guard) = speaking_slot().lock() {
        if let Some((ref mut child, ref wav_path)) = *guard {
            match child.try_wait() {
                Ok(Some(_)) | Err(_) => {
                    let _ = fs::remove_file(wav_path);
                    *guard = None;
                    return false;
                }
                Ok(None) => return true,
            }
        }
    }
    false
}

pub fn get_status() -> VoiceStatusResult {
    let recording = recording_slot().lock().map(|g| g.is_some()).unwrap_or(false);
    let speaking = refresh_speaking_state();
    VoiceStatusResult {
        asr: model_state("asr"),
        tts: model_state("tts"),
        recording,
        speaking,
    }
}

#[cfg(target_os = "macos")]
fn ensure_embedded_binary(name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let base = app_support_dir();
    fs::create_dir_all(&base).map_err(|e| format!("create helper dir failed: {e}"))?;
    let bin_path = base.join(name);

    let needs_write = match fs::read(&bin_path) {
        Ok(existing) => existing != bytes,
        Err(_) => true,
    };

    if needs_write {
        let tmp_path = base.join(format!("{name}.tmp.{}", std::process::id()));
        fs::write(&tmp_path, bytes).map_err(|e| format!("write {name} failed: {e}"))?;
        let mut perms = fs::metadata(&tmp_path)
            .map_err(|e| format!("metadata failed: {e}"))?
            .permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&tmp_path, perms).map_err(|e| format!("chmod failed: {e}"))?;
        fs::rename(&tmp_path, &bin_path).map_err(|e| format!("rename failed: {e}"))?;
    }

    Ok(bin_path)
}

fn download_file_with_progress(
    which: &str,
    dir: &Path,
    spec: &ModelFileSpec,
    prior_bytes: u64,
    total_bytes: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    let final_path = dir.join(spec.name);
    if fs::metadata(&final_path)
        .map(|m| m.is_file() && m.len() >= spec.min_valid_bytes)
        .unwrap_or(false)
    {
        return Ok(());
    }

    let part_path = dir.join(format!("{}.part", spec.name));
    let mut last_err = String::from("下载失败");

    for url in spec.urls {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }

        if let Ok(mut map) = downloads_map().lock()
            && let Some(dl) = map.get_mut(which)
        {
            dl.current_file = spec.name.to_string();
        }

        let mut child = match Command::new("/usr/bin/curl")
            .args([
                "-fL",
                "-sS",
                "--connect-timeout",
                "20",
                "--retry",
                "1",
                "-C",
                "-",
                "-o",
            ])
            .arg(&part_path)
            .arg(url)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                last_err = format!("无法启动 curl: {e}");
                continue;
            }
        };

        let mut cancelled = false;
        let exit_ok = loop {
            if cancel.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                cancelled = true;
                break false;
            }
            let part_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
            if let Ok(mut map) = downloads_map().lock()
                && let Some(dl) = map.get_mut(which)
            {
                dl.downloaded_bytes = (prior_bytes + part_len).min(total_bytes);
            }
            match child.try_wait() {
                Ok(Some(st)) => break st.success(),
                Ok(None) => std::thread::sleep(Duration::from_millis(200)),
                Err(_) => break false,
            }
        };

        if cancelled {
            return Err("已取消下载".to_string());
        }

        if exit_ok {
            let final_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
            if final_len >= spec.min_valid_bytes {
                fs::rename(&part_path, &final_path)
                    .map_err(|e| format!("保存 {} 失败: {e}", spec.name))?;
                return Ok(());
            }
            let _ = fs::remove_file(&part_path);
            last_err = format!("{} 文件不完整 ({final_len} B)", spec.name);
        } else {
            let mut err_buf = String::new();
            if let Some(mut se) = child.stderr.take() {
                let _ = std::io::Read::read_to_string(&mut se, &mut err_buf);
            }
            // Clear corrupt partial if server returned HTTP error on range resume
            if err_buf.contains("416") || err_buf.contains("404") {
                let _ = fs::remove_file(&part_path);
            }
            last_err = if err_buf.trim().is_empty() {
                format!("下载 {} 失败，已尝试切换镜像", spec.name)
            } else {
                err_buf.lines().last().unwrap_or("下载失败").trim().to_string()
            };
        }
    }

    Err(last_err)
}

pub fn start_download(which: &str) -> Result<VoiceStatusResult, String> {
    if which != "asr" && which != "tts" {
        return Err(format!("未知模型: {which}"));
    }
    if is_model_ready(which) {
        return Ok(get_status());
    }

    let dir = model_dir(which)?;
    let (_, specs) = model_specs(which)?;
    let total = total_spec_bytes(specs);
    fs::create_dir_all(&dir).map_err(|e| format!("创建模型目录失败: {e}"))?;

    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut map = downloads_map()
            .lock()
            .map_err(|_| "download lock poisoned".to_string())?;
        if let Some(existing) = map.get(which)
            && existing.running
        {
            return Ok(get_status());
        }
        map.insert(
            which.to_string(),
            ActiveDownload {
                cancel: cancel.clone(),
                downloaded_bytes: installed_bytes(which),
                total_bytes: total,
                current_file: specs.first().map(|s| s.name).unwrap_or("").to_string(),
                error: None,
                running: true,
            },
        );
    }

    let which_owned = which.to_string();
    std::thread::spawn(move || {
        let mut prior = 0u64;
        let mut failed: Option<String> = None;

        for spec in specs {
            if let Err(err) =
                download_file_with_progress(&which_owned, &dir, spec, prior, total, &cancel)
            {
                failed = Some(err);
                break;
            }
            prior += fs::metadata(dir.join(spec.name))
                .map(|m| m.len())
                .unwrap_or(spec.approx_bytes);
            if let Ok(mut map) = downloads_map().lock()
                && let Some(dl) = map.get_mut(&which_owned)
            {
                dl.downloaded_bytes = prior.min(total);
            }
        }

        if let Ok(mut map) = downloads_map().lock()
            && let Some(dl) = map.get_mut(&which_owned)
        {
            dl.running = false;
            dl.error = failed;
            if dl.error.is_none() {
                dl.downloaded_bytes = total;
            }
        }
    });

    Ok(get_status())
}

pub fn cancel_download(which: &str) -> Result<VoiceStatusResult, String> {
    if let Ok(mut map) = downloads_map().lock()
        && let Some(dl) = map.get_mut(which)
    {
        dl.cancel.store(true, Ordering::Relaxed);
        dl.running = false;
        dl.error = None;
    }
    Ok(get_status())
}

pub fn delete_model(which: &str) -> Result<VoiceStatusResult, String> {
    let _ = cancel_download(which);
    if which == "tts" {
        stop_speaking();
        if let Ok(mut guard) = paradee_cache().lock() {
            *guard = None;
        }
    }
    let dir = model_dir(which)?;
    if dir.exists() {
        let _ = fs::remove_dir_all(&dir);
    }
    if let Ok(mut map) = downloads_map().lock() {
        map.remove(which);
    }
    Ok(get_status())
}

pub fn record_start() -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        return Err("语音录制仅支持 macOS".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        if !is_model_ready("asr") {
            return Err("请先在设置中下载 Qwen3-ASR 0.6B 模型".to_string());
        }
        stop_speaking();

        let mut slot = recording_slot()
            .lock()
            .map_err(|_| "recording lock poisoned".to_string())?;
        if slot.is_some() {
            return Ok(());
        }

        let bin = ensure_embedded_binary("halo-mic", MIC_HELPER_BYTES)?;
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let wav_path = std::env::temp_dir().join(format!("halo_rec_{}_{ts}.wav", std::process::id()));

        let mut child = Command::new(bin)
            .arg(&wav_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("启动录音进程失败: {e}"))?;

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法读取录音进程状态".to_string())?;
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        reader
            .read_line(&mut line)
            .map_err(|e| format!("等待录音就绪失败: {e}"))?;
        let trimmed = line.trim();
        if trimmed != "READY" {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_file(&wav_path);
            if trimmed.contains("MIC_DENIED") {
                return Err("麦克风权限未开启，请在系统设置 → 隐私与安全性 → 麦克风 中允许 Halo".to_string());
            }
            return Err(format!("无法启动麦克风录音 ({trimmed})"));
        }

        *slot = Some(ActiveRecording { child, wav_path });
        let _ = crate::cursor_daemon::send("status", None, None, Some("聆听中…"));
        Ok(())
    }
}

pub fn record_cancel() -> Result<(), String> {
    if let Ok(mut slot) = recording_slot().lock()
        && let Some(mut rec) = slot.take()
    {
        if let Some(mut stdin) = rec.child.stdin.take() {
            let _ = stdin.write_all(b"stop\n");
            let _ = stdin.flush();
        }
        let _ = rec.child.wait();
        let _ = fs::remove_file(&rec.wav_path);
    }
    let _ = crate::cursor_daemon::send("hide", None, None, None);
    Ok(())
}

pub fn record_stop_and_transcribe() -> Result<TranscribeResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        return Err("语音识别仅支持 macOS".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        let rec = {
            let mut slot = recording_slot()
                .lock()
                .map_err(|_| "recording lock poisoned".to_string())?;
            slot.take()
        };

        let Some(mut rec) = rec else {
            return Ok(TranscribeResult {
                ok: false,
                text: String::new(),
            });
        };

        if let Some(mut stdin) = rec.child.stdin.take() {
            let _ = stdin.write_all(b"stop\n");
            let _ = stdin.flush();
        }
        let _ = rec.child.wait();

        if !is_model_ready("asr") {
            let _ = fs::remove_file(&rec.wav_path);
            let _ = crate::cursor_daemon::send("hide", None, None, None);
            return Err("请先在设置中下载 Qwen3-ASR 0.6B 模型".to_string());
        }

        let _ = crate::cursor_daemon::send("status", None, None, Some("识别中…"));

        let wav_len = fs::metadata(&rec.wav_path).map(|m| m.len()).unwrap_or(0);
        if wav_len < 1024 {
            let _ = fs::remove_file(&rec.wav_path);
            let _ = crate::cursor_daemon::send("hide", None, None, None);
            return Ok(TranscribeResult {
                ok: true,
                text: String::new(),
            });
        }

        let asr_bin = ensure_embedded_binary("halo-qwen-asr", QWEN_ASR_BYTES)?;
        let asr_dir = model_dir("asr")?;

        let out = Command::new(asr_bin)
            .arg("-d")
            .arg(&asr_dir)
            .arg("-i")
            .arg(&rec.wav_path)
            .arg("--silent")
            .output()
            .map_err(|e| {
                let _ = fs::remove_file(&rec.wav_path);
                let _ = crate::cursor_daemon::send("hide", None, None, None);
                format!("运行 Qwen3-ASR 失败: {e}")
            })?;

        let _ = fs::remove_file(&rec.wav_path);

        if !out.status.success() {
            let _ = crate::cursor_daemon::send("hide", None, None, None);
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() {
                "Qwen3-ASR 识别失败".to_string()
            } else {
                format!("Qwen3-ASR 识别失败: {err}")
            });
        }

        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if text.is_empty() {
            let _ = crate::cursor_daemon::send("hide", None, None, None);
        }
        Ok(TranscribeResult { ok: true, text })
    }
}

/// Cleans Markdown syntax and overly long blocks so spoken voice sounds natural.
pub fn clean_text_for_speech(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(600));
    let mut in_code_fence = false;
    for line in raw.lines() {
        let t = line.trim();
        if t.starts_with("```") {
            in_code_fence = !in_code_fence;
            continue;
        }
        if in_code_fence || t.is_empty() {
            continue;
        }
        let cleaned = t
            .trim_start_matches('#')
            .trim_start_matches(['-', '*', '•', '>'])
            .trim()
            .replace("**", "")
            .replace("__", "")
            .replace('`', "");
        if !cleaned.is_empty() {
            if !out.is_empty() {
                out.push('。');
            }
            out.push_str(&cleaned);
        }
        if out.chars().count() >= 280 {
            break;
        }
    }
    out
}

pub fn stop_speaking() {
    if let Ok(mut guard) = speaking_slot().lock()
        && let Some((mut child, wav_path)) = guard.take()
    {
        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::remove_file(&wav_path);
    }
}

pub fn speak(text: &str, speed: f32) -> Result<(), String> {
    if !is_model_ready("tts") {
        return Err("请先在设置中下载 Paradee-zh 模型".to_string());
    }

    let cleaned_speech = clean_text_for_speech(text);
    if cleaned_speech.trim().is_empty() {
        return Ok(());
    }

    stop_speaking();

    let dir = model_dir("tts")?;
    let p8m_path = dir.join("paradee_v12.p8m");
    let g2p_path = dir.join("paradee_g2p.bin");

    let wav_samples: Vec<f32> = {
        let mut cache = paradee_cache()
            .lock()
            .map_err(|_| "paradee cache poisoned".to_string())?;
        if cache.is_none() {
            let engine = ParadeeEngine::open(&p8m_path)?;
            let g2p = BilingualG2p::open(&g2p_path)?;
            *cache = Some(LoadedParadee { engine, g2p });
        }
        let loaded = cache.as_ref().unwrap();
        let opts = G2pOpts {
            prenorm: true,
            reading_rev: true,
            b1: true,
            tolerant: true,
        };
        let mut dropped = Vec::new();
        let stripped = strip_links(&cleaned_speech, &mut dropped);
        let sentences = split_sentences(&stripped);
        let mut pieces: Vec<(Vec<f32>, bool)> = Vec::new();
        let spd = speed.clamp(0.65, 1.5);

        for sent in &sentences {
            let (ps, _) = loaded.g2p.phonemize_with_opts(
                sent,
                "zh",
                opts,
                Some(|ch: char| loaded.engine.p8m.vocab.contains_key(&ch)),
            );
            let chunks = split_phonemes(&ps);
            let n_chunks = chunks.len();
            for (idx, chunk) in chunks.into_iter().enumerate() {
                if chunk.trim().is_empty() {
                    continue;
                }
                if let Ok(piece) = loaded.engine.synth_phonemes(&chunk, "zh", spd) {
                    pieces.push((piece.waveform, idx + 1 == n_chunks));
                }
            }
        }
        join_pieces(&pieces)
    };

    if wav_samples.is_empty() {
        return Ok(());
    }

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let wav_path = std::env::temp_dir().join(format!("halo_tts_{}_{ts}.wav", std::process::id()));
    {
        let f = File::create(&wav_path).map_err(|e| format!("创建临时音频失败: {e}"))?;
        let mut bw = BufWriter::new(f);
        write_wav_pcm16(&mut bw, &wav_samples).map_err(|e| format!("写入 WAV 失败: {e}"))?;
        bw.flush().map_err(|e| format!("刷新 WAV 失败: {e}"))?;
    }

    let _ = crate::cursor_daemon::send("status", None, None, Some("说话中…"));

    let child = Command::new("/usr/bin/afplay")
        .arg(&wav_path)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| {
            let _ = fs::remove_file(&wav_path);
            let _ = crate::cursor_daemon::send("hide", None, None, None);
            format!("播放语音失败: {e}")
        })?;

    {
        let mut guard = speaking_slot()
            .lock()
            .map_err(|_| "speaking lock poisoned".to_string())?;
        *guard = Some((child, wav_path.clone()));
    }

    // Background watcher: clean up temp WAV and fade out virtual cursor once afplay finishes
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(120));
            let still_playing = {
                if let Ok(mut guard) = speaking_slot().lock() {
                    if let Some((ref mut c, ref p)) = *guard {
                        if *p != wav_path {
                            false
                        } else {
                            match c.try_wait() {
                                Ok(Some(_)) | Err(_) => {
                                    let _ = fs::remove_file(p);
                                    *guard = None;
                                    false
                                }
                                Ok(None) => true,
                            }
                        }
                    } else {
                        false
                    }
                } else {
                    false
                }
            };
            if !still_playing {
                // Only hide cursor if no recording or newer speech took over
                let rec_active = recording_slot().lock().map(|g| g.is_some()).unwrap_or(false);
                let spk_active = speaking_slot().lock().map(|g| g.is_some()).unwrap_or(false);
                if !rec_active && !spk_active {
                    let _ = crate::cursor_daemon::send("hide", None, None, None);
                }
                break;
            }
        }
    });

    Ok(())
}
