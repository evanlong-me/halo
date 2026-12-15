//! Local on-device Voice Engine for Halo:
//!  - STT: Qwen3-ASR 0.6B via embedded zero-dependency pure-C Accelerate engine (`halo-qwen-asr`)
//!  - TTS: Qwen3-TTS 1.7B CustomVoice 8-bit via Apple Silicon MLX warm daemon (`halo_qwen_tts.py`)
//!         at highest native lossless 24 kHz WAV quality with 9 built-in preset voices
//!  - Mic: Native macOS AVFoundation 16 kHz mono WAV recorder (`halo-mic`)
//!
//! Models are NEVER downloaded automatically; the user downloads them on-demand inside Halo.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt;

#[cfg(target_os = "macos")]
const MIC_HELPER_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-mic"));

#[cfg(target_os = "macos")]
const QWEN_ASR_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-qwen-asr"));

const QWEN_TTS_SCRIPT: &str = include_str!("../helper/halo_qwen_tts.py");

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
        name: "config.json",
        approx_bytes: 6_058,
        min_valid_bytes: 200,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/config.json",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/config.json",
        ],
    },
    ModelFileSpec {
        name: "generation_config.json",
        approx_bytes: 245,
        min_valid_bytes: 10,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/generation_config.json",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/generation_config.json",
        ],
    },
    ModelFileSpec {
        name: "preprocessor_config.json",
        approx_bytes: 127,
        min_valid_bytes: 10,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/preprocessor_config.json",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/preprocessor_config.json",
        ],
    },
    ModelFileSpec {
        name: "tokenizer_config.json",
        approx_bytes: 7_344,
        min_valid_bytes: 100,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/tokenizer_config.json",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/tokenizer_config.json",
        ],
    },
    ModelFileSpec {
        name: "vocab.json",
        approx_bytes: 2_776_833,
        min_valid_bytes: 100_000,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/vocab.json",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/vocab.json",
        ],
    },
    ModelFileSpec {
        name: "merges.txt",
        approx_bytes: 1_671_839,
        min_valid_bytes: 100_000,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/merges.txt",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/merges.txt",
        ],
    },
    ModelFileSpec {
        name: "model.safetensors.index.json",
        approx_bytes: 71_786,
        min_valid_bytes: 1_000,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/model.safetensors.index.json",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/model.safetensors.index.json",
        ],
    },
    ModelFileSpec {
        name: "speech_tokenizer/config.json",
        approx_bytes: 2_336,
        min_valid_bytes: 100,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/speech_tokenizer/config.json",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/speech_tokenizer/config.json",
        ],
    },
    ModelFileSpec {
        name: "speech_tokenizer/configuration.json",
        approx_bytes: 76,
        min_valid_bytes: 10,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/speech_tokenizer/configuration.json",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/speech_tokenizer/configuration.json",
        ],
    },
    ModelFileSpec {
        name: "speech_tokenizer/preprocessor_config.json",
        approx_bytes: 234,
        min_valid_bytes: 10,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/speech_tokenizer/preprocessor_config.json",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/speech_tokenizer/preprocessor_config.json",
        ],
    },
    ModelFileSpec {
        name: "speech_tokenizer/model.safetensors",
        approx_bytes: 682_293_092,
        min_valid_bytes: 200_000_000,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/speech_tokenizer/model.safetensors",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/speech_tokenizer/model.safetensors",
        ],
    },
    ModelFileSpec {
        name: "model.safetensors",
        approx_bytes: 2_393_308_931,
        min_valid_bytes: 800_000_000,
        urls: &[
            "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/model.safetensors",
            "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main/model.safetensors",
        ],
    },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoicePresetOption {
    pub id: String,
    pub label: String,
    pub note: String,
}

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
    pub voices: Vec<VoicePresetOption>,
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
    pub voice: Option<String>,
    pub instruct: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayPcmArgs {
    pub base64_pcm: String,
    pub sample_rate: Option<u32>,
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

struct WarmTtsDaemon {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

static DOWNLOADS: OnceLock<Mutex<HashMap<String, ActiveDownload>>> = OnceLock::new();
static RECORDING: OnceLock<Mutex<Option<ActiveRecording>>> = OnceLock::new();
static SPEAKING_CHILD: OnceLock<Mutex<Option<(Child, PathBuf)>>> = OnceLock::new();
static TTS_DAEMON: OnceLock<Mutex<Option<WarmTtsDaemon>>> = OnceLock::new();

fn downloads_map() -> &'static Mutex<HashMap<String, ActiveDownload>> {
    DOWNLOADS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn recording_slot() -> &'static Mutex<Option<ActiveRecording>> {
    RECORDING.get_or_init(|| Mutex::new(None))
}

fn speaking_slot() -> &'static Mutex<Option<(Child, PathBuf)>> {
    SPEAKING_CHILD.get_or_init(|| Mutex::new(None))
}

fn tts_daemon_slot() -> &'static Mutex<Option<WarmTtsDaemon>> {
    TTS_DAEMON.get_or_init(|| Mutex::new(None))
}

fn voice_metadata(raw_key: &str) -> (String, String, String) {
    match raw_key.trim().to_ascii_lowercase().as_str() {
        "vivian" => ("Vivian".into(), "Vivian".into(), "明亮女声 · 中文".into()),
        "serena" => ("Serena".into(), "Serena".into(), "温柔女声 · 中文".into()),
        "uncle_fu" => ("Uncle_Fu".into(), "Uncle Fu".into(), "沉稳男声 · 中文".into()),
        "dylan" => ("Dylan".into(), "Dylan".into(), "北京青年男声".into()),
        "eric" => ("Eric".into(), "Eric".into(), "成都活力男声".into()),
        "ryan" => ("Ryan".into(), "Ryan".into(), "活力男声 · 英文".into()),
        "aiden" => ("Aiden".into(), "Aiden".into(), "阳光美式男声".into()),
        "ono_anna" => ("Ono_Anna".into(), "Ono Anna".into(), "灵动女声 · 日文".into()),
        "sohee" => ("Sohee".into(), "Sohee".into(), "温柔女声 · 韩文".into()),
        other => {
            let label = other.replace('_', " ");
            (raw_key.to_string(), label, "预设音色".into())
        }
    }
}

/// Discovers preset speakers directly from the downloaded Qwen3-TTS model's `config.json`
/// (`talker_config.spk_id`). Returns an empty list until the model is downloaded.
pub fn discover_installed_voices() -> Vec<VoicePresetOption> {
    if !is_model_ready("tts") {
        return Vec::new();
    }
    let Ok(dir) = model_dir("tts") else {
        return Vec::new();
    };
    let cfg_path = dir.join("config.json");
    let Ok(raw) = fs::read_to_string(&cfg_path) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Vec::new();
    };
    let Some(spk_map) = val
        .get("talker_config")
        .and_then(|t| t.get("spk_id"))
        .and_then(|s| s.as_object())
    else {
        return Vec::new();
    };

    const PREFERRED_ORDER: &[&str] = &[
        "vivian",
        "serena",
        "uncle_fu",
        "dylan",
        "eric",
        "ryan",
        "aiden",
        "ono_anna",
        "sohee",
    ];

    let mut keys: Vec<String> = spk_map.keys().cloned().collect();
    keys.sort_by_key(|k| {
        let low = k.to_ascii_lowercase();
        let pos = PREFERRED_ORDER
            .iter()
            .position(|&p| p == low)
            .unwrap_or(PREFERRED_ORDER.len());
        (pos, low)
    });

    keys.into_iter()
        .map(|k| {
            let (id, label, note) = voice_metadata(&k);
            VoicePresetOption { id, label, note }
        })
        .collect()
}

fn app_support_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Application Support/me.evanlong.halo")
}

fn tts_venv_dir() -> PathBuf {
    app_support_dir().join("tts-venv")
}

fn tts_venv_python() -> PathBuf {
    tts_venv_dir().join("bin/python3")
}

fn tts_venv_marker() -> PathBuf {
    tts_venv_dir().join(".mlx_audio_ready")
}

fn model_dir(which: &str) -> Result<PathBuf, String> {
    let sub = match which {
        "asr" => "models/qwen3-asr-0.6b",
        "tts" => "models/qwen3-tts-1.7b-customvoice-8bit",
        other => return Err(format!("Unknown voice model id: {other}")),
    };
    Ok(app_support_dir().join(sub))
}

fn model_specs(which: &str) -> Result<(&'static str, &'static [ModelFileSpec]), String> {
    match which {
        "asr" => Ok(("Qwen3-ASR 0.6B", ASR_FILES)),
        "tts" => Ok(("Qwen3-TTS 1.7B CustomVoice 8-bit", TTS_FILES)),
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
    let weights_ok = specs.iter().all(|f| {
        let p = dir.join(f.name);
        fs::metadata(&p)
            .map(|m| m.is_file() && m.len() >= f.min_valid_bytes)
            .unwrap_or(false)
    });
    if !weights_ok {
        return false;
    }
    if which == "tts" {
        return tts_venv_python().exists() && tts_venv_marker().exists();
    }
    true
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
            let p = dir.join(f.name);
            let complete = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            if complete > 0 {
                complete
            } else {
                let part = part_path_for(&dir, f.name);
                fs::metadata(part).map(|m| m.len()).unwrap_or(0)
            }
        })
        .sum()
}

fn part_path_for(dir: &Path, rel_name: &str) -> PathBuf {
    let target = dir.join(rel_name);
    let mut os = target.into_os_string();
    os.push(".part");
    PathBuf::from(os)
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
        voices: discover_installed_voices(),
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

fn ensure_tts_script() -> Result<PathBuf, String> {
    let base = app_support_dir();
    fs::create_dir_all(&base).map_err(|e| format!("create helper dir failed: {e}"))?;
    let script_path = base.join("halo_qwen_tts.py");
    let needs_write = match fs::read_to_string(&script_path) {
        Ok(existing) => existing != QWEN_TTS_SCRIPT,
        Err(_) => true,
    };
    if needs_write {
        fs::write(&script_path, QWEN_TTS_SCRIPT)
            .map_err(|e| format!("write halo_qwen_tts.py failed: {e}"))?;
    }
    Ok(script_path)
}

fn find_executable(candidates: &[&str]) -> Option<PathBuf> {
    for c in candidates {
        let expanded = if let Some(rest) = c.strip_prefix("~/") {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .map(|h| h.join(rest))
        } else {
            Some(PathBuf::from(c))
        };
        if let Some(p) = expanded
            && p.exists()
        {
            return Some(p);
        }
    }
    None
}

fn setup_tts_mlx_runtime(cancel: &Arc<AtomicBool>) -> Result<(), String> {
    if tts_venv_python().exists() && tts_venv_marker().exists() {
        return Ok(());
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("已取消下载".to_string());
    }

    if let Ok(mut map) = downloads_map().lock()
        && let Some(dl) = map.get_mut("tts")
    {
        dl.current_file = "正在准备 Apple Silicon MLX 推理环境…".to_string();
    }

    let venv = tts_venv_dir();
    let uv = find_executable(&[
        "~/.local/bin/uv",
        "/opt/homebrew/bin/uv",
        "/usr/local/bin/uv",
        "/Users/evanlong/.cargo/bin/uv",
    ]);

    if let Some(uv_bin) = uv {
        let st_venv = Command::new(&uv_bin)
            .args(["venv", "--python", "3.12"])
            .arg(&venv)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .status()
            .map_err(|e| format!("创建 MLX 虚拟环境失败: {e}"))?;
        if !st_venv.success() {
            // Fallback to default Python if 3.12 isn't installed locally
            let st2 = Command::new(&uv_bin)
                .arg("venv")
                .arg(&venv)
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .status()
                .map_err(|e| format!("创建 MLX 虚拟环境失败: {e}"))?;
            if !st2.success() {
                return Err("创建 MLX 虚拟环境失败".to_string());
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }
        let st_pip = Command::new(&uv_bin)
            .args(["pip", "install", "--python"])
            .arg(tts_venv_python())
            .args(["mlx-audio", "soundfile", "numpy"])
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("安装 mlx-audio 失败: {e}"))?;
        if !st_pip.status.success() {
            let err = String::from_utf8_lossy(&st_pip.stderr);
            return Err(format!(
                "安装 mlx-audio 失败: {}",
                err.lines().last().unwrap_or("unknown").trim()
            ));
        }
    } else {
        let py = find_executable(&[
            "/Library/Frameworks/Python.framework/Versions/3.14/bin/python3",
            "/Library/Frameworks/Python.framework/Versions/3.13/bin/python3",
            "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3",
            "/opt/homebrew/bin/python3",
            "/usr/local/bin/python3",
            "/usr/bin/python3",
        ])
        .ok_or_else(|| "未找到 Python 3.11+ 环境，无法安装 MLX 推理运行时".to_string())?;

        let st_venv = Command::new(&py)
            .args(["-m", "venv"])
            .arg(&venv)
            .status()
            .map_err(|e| format!("创建虚拟环境失败: {e}"))?;
        if !st_venv.success() {
            return Err("创建 Python 虚拟环境失败".to_string());
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }
        let st_pip = Command::new(tts_venv_python())
            .args(["-m", "pip", "install", "--quiet", "mlx-audio", "soundfile", "numpy"])
            .output()
            .map_err(|e| format!("安装 mlx-audio 失败: {e}"))?;
        if !st_pip.status.success() {
            let err = String::from_utf8_lossy(&st_pip.stderr);
            return Err(format!(
                "安装 mlx-audio 失败: {}",
                err.lines().last().unwrap_or("unknown").trim()
            ));
        }
    }

    fs::write(tts_venv_marker(), "ok").map_err(|e| format!("写入运行时标记失败: {e}"))?;
    Ok(())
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
    if let Some(parent) = final_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建子目录失败: {e}"))?;
    }
    if fs::metadata(&final_path)
        .map(|m| m.is_file() && m.len() >= spec.min_valid_bytes)
        .unwrap_or(false)
    {
        return Ok(());
    }

    let part_path = part_path_for(dir, spec.name);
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

        if failed.is_none() && which_owned == "tts" {
            if let Err(err) = setup_tts_mlx_runtime(&cancel) {
                failed = Some(err);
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

fn shutdown_tts_daemon() {
    if let Ok(mut slot) = tts_daemon_slot().lock()
        && let Some(mut d) = slot.take()
    {
        let _ = d.stdin.write_all(b"{\"cmd\":\"quit\"}\n");
        let _ = d.stdin.flush();
        let _ = d.child.kill();
        let _ = d.child.wait();
    }
}

pub fn delete_model(which: &str) -> Result<VoiceStatusResult, String> {
    let _ = cancel_download(which);
    if which == "tts" {
        stop_speaking();
        shutdown_tts_daemon();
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
        let wav_path =
            std::env::temp_dir().join(format!("halo_rec_{}_{ts}.wav", std::process::id()));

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
                return Err(
                    "麦克风权限未开启，请在系统设置 → 隐私与安全性 → 麦克风 中允许 Halo"
                        .to_string(),
                );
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
        if out.chars().count() >= 320 {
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

fn spawn_afplay_with_watcher(wav_path: PathBuf) -> Result<(), String> {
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

fn ensure_warm_tts_daemon(slot: &mut Option<WarmTtsDaemon>) -> Result<&mut WarmTtsDaemon, String> {
    let alive = slot
        .as_mut()
        .is_some_and(|d| matches!(d.child.try_wait(), Ok(None)));
    if !alive {
        *slot = None;
    }
    if slot.is_none() {
        let py = tts_venv_python();
        if !py.exists() {
            return Err("Qwen3-TTS 推理环境未就绪，请重新下载模型".to_string());
        }
        let script = ensure_tts_script()?;
        let dir = model_dir("tts")?;

        let mut child = Command::new(&py)
            .arg(&script)
            .arg(&dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("启动 Qwen3-TTS MLX 进程失败: {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法连接 Qwen3-TTS stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法连接 Qwen3-TTS stdout".to_string())?;
        let mut reader = BufReader::new(stdout);
        let mut ready_line = String::new();
        reader
            .read_line(&mut ready_line)
            .map_err(|e| format!("等待 Qwen3-TTS 加载失败: {e}"))?;
        let parsed: serde_json::Value =
            serde_json::from_str(ready_line.trim()).unwrap_or_default();
        if parsed.get("ready").and_then(|v| v.as_bool()) != Some(true) {
            let err = parsed
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Qwen3-TTS 加载失败");
            let _ = child.kill();
            let _ = child.wait();
            return Err(err.to_string());
        }

        *slot = Some(WarmTtsDaemon {
            child,
            stdin,
            stdout: reader,
        });
    }
    Ok(slot.as_mut().unwrap())
}

pub fn speak(text: &str, voice: Option<&str>, instruct: Option<&str>) -> Result<(), String> {
    if !is_model_ready("tts") {
        return Err("请先在设置中下载 Qwen3-TTS 1.7B CustomVoice 8-bit 模型".to_string());
    }

    let cleaned_speech = clean_text_for_speech(text);
    if cleaned_speech.trim().is_empty() {
        return Ok(());
    }

    stop_speaking();
    let _ = crate::cursor_daemon::send("status", None, None, Some("合成语音中…"));

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let wav_path = std::env::temp_dir().join(format!("halo_tts_{}_{ts}.wav", std::process::id()));

    let speaker = voice.unwrap_or("Vivian").trim();
    let speaker = if speaker.is_empty() { "Vivian" } else { speaker };

    let req_json = serde_json::json!({
        "text": cleaned_speech,
        "voice": speaker,
        "out": wav_path.to_string_lossy(),
        "instruct": instruct,
    });

    {
        let mut slot = tts_daemon_slot()
            .lock()
            .map_err(|_| "tts daemon lock poisoned".to_string())?;
        let daemon = ensure_warm_tts_daemon(&mut slot)?;
        let line = format!("{req_json}\n");
        daemon
            .stdin
            .write_all(line.as_bytes())
            .and_then(|_| daemon.stdin.flush())
            .map_err(|e| format!("发送语音合成请求失败: {e}"))?;

        let mut resp_line = String::new();
        daemon
            .stdout
            .read_line(&mut resp_line)
            .map_err(|e| format!("读取语音合成结果失败: {e}"))?;
        let parsed: serde_json::Value =
            serde_json::from_str(resp_line.trim()).unwrap_or_default();
        if parsed.get("ok").and_then(|v| v.as_bool()) != Some(true) {
            let err = parsed
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Qwen3-TTS 合成失败");
            let _ = fs::remove_file(&wav_path);
            let _ = crate::cursor_daemon::send("hide", None, None, None);
            return Err(err.to_string());
        }
    }

    spawn_afplay_with_watcher(wav_path)
}

/// Plays raw signed 16-bit little-endian mono PCM audio (e.g. 24 kHz from OpenAI/Gemini/Qwen Realtime APIs).
pub fn play_pcm_base64(base64_pcm: &str, sample_rate: u32) -> Result<(), String> {
    let pcm_bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_pcm.trim())
        .map_err(|e| format!("PCM base64 解码失败: {e}"))?;
    if pcm_bytes.is_empty() {
        return Ok(());
    }

    stop_speaking();

    let sr = sample_rate.clamp(8_000, 48_000);
    let data_bytes = pcm_bytes.len() as u32;
    let riff_size = 36 + data_bytes;

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let wav_path = std::env::temp_dir().join(format!("halo_rt_{}_{ts}.wav", std::process::id()));
    {
        let f = File::create(&wav_path).map_err(|e| format!("创建实时音频失败: {e}"))?;
        let mut w = BufWriter::new(f);
        w.write_all(b"RIFF").map_err(|e| e.to_string())?;
        w.write_all(&riff_size.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(b"WAVE").map_err(|e| e.to_string())?;
        w.write_all(b"fmt ").map_err(|e| e.to_string())?;
        w.write_all(&16u32.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&1u16.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&1u16.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&sr.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&(sr * 2).to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&2u16.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&16u16.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(b"data").map_err(|e| e.to_string())?;
        w.write_all(&data_bytes.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&pcm_bytes).map_err(|e| e.to_string())?;
        w.flush().map_err(|e| e.to_string())?;
    }

    spawn_afplay_with_watcher(wav_path)
}
