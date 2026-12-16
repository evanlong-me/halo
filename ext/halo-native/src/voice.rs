//! Local on-device Voice Engine for Halo:
//!  - STT: Qwen3-ASR 0.6B via embedded zero-dependency pure-C Accelerate engine (`halo-qwen-asr`)
//!  - TTS: Qwen3-TTS 1.7B CustomVoice 8-bit via Apple Silicon MLX warm daemon (`halo_qwen_tts.py`)
//!         at highest native lossless 24 kHz WAV quality with dynamic speaker discovery
//!  - Mic: Native macOS AVFoundation 16 kHz mono WAV recorder (`halo-mic`)
//!  - Acceleration: Global + China smart mirror speed-racing (ModelScope / HF-Mirror / HuggingFace
//!         + Aliyun / TUNA / PyPI) & 8-connection parallel chunked Range downloads
//!
//! Models are NEVER downloaded automatically; the user downloads them on-demand inside Halo.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt;

#[cfg(target_os = "macos")]
const MIC_HELPER_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-mic"));

#[cfg(target_os = "macos")]
const AUDIO_OUT_HELPER_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-audio-out"));

#[cfg(target_os = "macos")]
const QWEN_ASR_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-qwen-asr"));

const QWEN_TTS_SCRIPT: &str = include_str!("../helper/halo_qwen_tts.py");

/// Number of concurrent HTTP Range streams for large weight files (>= 8 MB).
const PARALLEL_CHUNKS: usize = 8;
const CHUNKED_MIN_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Clone, Copy)]
struct MirrorHost {
    label: &'static str,
    base_url: &'static str,
}

#[derive(Clone, Copy)]
struct ModelFileSpec {
    name: &'static str,
    approx_bytes: u64,
    min_valid_bytes: u64,
}

const ASR_MIRRORS: &[MirrorHost] = &[
    MirrorHost {
        label: "ModelScope 中国节点",
        base_url: "https://modelscope.cn/models/Qwen/Qwen3-ASR-0.6B/resolve/master",
    },
    MirrorHost {
        label: "HF-Mirror 镜像",
        base_url: "https://hf-mirror.com/Qwen/Qwen3-ASR-0.6B/resolve/main",
    },
    MirrorHost {
        label: "HuggingFace 全球节点",
        base_url: "https://huggingface.co/Qwen/Qwen3-ASR-0.6B/resolve/main",
    },
];

const TTS_MIRRORS: &[MirrorHost] = &[
    MirrorHost {
        label: "ModelScope 中国节点",
        base_url: "https://modelscope.cn/models/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/master",
    },
    MirrorHost {
        label: "HF-Mirror 镜像",
        base_url: "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main",
    },
    MirrorHost {
        label: "HuggingFace 全球节点",
        base_url: "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main",
    },
];

const PYPI_MIRRORS: &[(&str, &str)] = &[
    ("阿里云镜像", "https://mirrors.aliyun.com/pypi/simple/"),
    ("清华 TUNA 镜像", "https://pypi.tuna.tsinghua.edu.cn/simple/"),
    ("PyPI 全球节点", "https://pypi.org/simple/"),
];

const ASR_FILES: &[ModelFileSpec] = &[
    ModelFileSpec {
        name: "config.json",
        approx_bytes: 6_193,
        min_valid_bytes: 200,
    },
    ModelFileSpec {
        name: "generation_config.json",
        approx_bytes: 142,
        min_valid_bytes: 10,
    },
    ModelFileSpec {
        name: "vocab.json",
        approx_bytes: 2_776_833,
        min_valid_bytes: 100_000,
    },
    ModelFileSpec {
        name: "merges.txt",
        approx_bytes: 1_671_853,
        min_valid_bytes: 100_000,
    },
    ModelFileSpec {
        name: "model.safetensors",
        approx_bytes: 1_876_091_704,
        min_valid_bytes: 500_000_000,
    },
];

const TTS_FILES: &[ModelFileSpec] = &[
    ModelFileSpec {
        name: "config.json",
        approx_bytes: 6_058,
        min_valid_bytes: 200,
    },
    ModelFileSpec {
        name: "generation_config.json",
        approx_bytes: 245,
        min_valid_bytes: 10,
    },
    ModelFileSpec {
        name: "preprocessor_config.json",
        approx_bytes: 127,
        min_valid_bytes: 10,
    },
    ModelFileSpec {
        name: "tokenizer_config.json",
        approx_bytes: 7_344,
        min_valid_bytes: 100,
    },
    ModelFileSpec {
        name: "vocab.json",
        approx_bytes: 2_776_833,
        min_valid_bytes: 100_000,
    },
    ModelFileSpec {
        name: "merges.txt",
        approx_bytes: 1_671_839,
        min_valid_bytes: 100_000,
    },
    ModelFileSpec {
        name: "model.safetensors.index.json",
        approx_bytes: 71_786,
        min_valid_bytes: 1_000,
    },
    ModelFileSpec {
        name: "speech_tokenizer/config.json",
        approx_bytes: 2_336,
        min_valid_bytes: 100,
    },
    ModelFileSpec {
        name: "speech_tokenizer/configuration.json",
        approx_bytes: 76,
        min_valid_bytes: 10,
    },
    ModelFileSpec {
        name: "speech_tokenizer/preprocessor_config.json",
        approx_bytes: 234,
        min_valid_bytes: 10,
    },
    ModelFileSpec {
        name: "speech_tokenizer/model.safetensors",
        approx_bytes: 682_293_092,
        min_valid_bytes: 200_000_000,
    },
    ModelFileSpec {
        name: "model.safetensors",
        approx_bytes: 2_393_308_931,
        min_valid_bytes: 800_000_000,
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
    pub speed_bytes_per_sec: u64,
    pub source_label: String,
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
    speed_bytes_per_sec: u64,
    source_label: String,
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
    stdin: Arc<Mutex<ChildStdin>>,
    stdout: BufReader<ChildStdout>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamMicPollResult {
    pub active: bool,
    pub level: f64,
    pub chunks: Vec<String>,
}

struct StreamMicShared {
    active: bool,
    level: f64,
    chunks: VecDeque<String>,
}

struct ActiveStreamMic {
    child: Child,
}

#[cfg(target_os = "macos")]
struct AudioOutDaemon {
    child: Child,
    stdin: ChildStdin,
}

static DOWNLOADS: OnceLock<Mutex<HashMap<String, ActiveDownload>>> = OnceLock::new();
static RECORDING: OnceLock<Mutex<Option<ActiveRecording>>> = OnceLock::new();
static SPEAKING_CHILD: OnceLock<Mutex<Option<(Child, PathBuf)>>> = OnceLock::new();
static TTS_DAEMON: OnceLock<Mutex<Option<WarmTtsDaemon>>> = OnceLock::new();
static TTS_CANCEL_STDIN: OnceLock<Mutex<Option<Arc<Mutex<ChildStdin>>>>> = OnceLock::new();
static TTS_PREWARM_STARTED: AtomicBool = AtomicBool::new(false);
static SPEAK_GEN: AtomicU64 = AtomicU64::new(0);
static RECORDING_GEN: AtomicU64 = AtomicU64::new(0);
static STREAM_MIC_GEN: AtomicU64 = AtomicU64::new(0);
static SPEAKING_ACTIVE: AtomicBool = AtomicBool::new(false);
static STREAM_MIC_SHARED: OnceLock<Arc<Mutex<StreamMicShared>>> = OnceLock::new();
static STREAM_MIC_CHILD: OnceLock<Mutex<Option<ActiveStreamMic>>> = OnceLock::new();
#[cfg(target_os = "macos")]
static AUDIO_OUT_DAEMON: OnceLock<Mutex<Option<AudioOutDaemon>>> = OnceLock::new();
#[cfg(target_os = "macos")]
static EXTRACTED_BINARIES: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();

fn stream_mic_shared() -> &'static Arc<Mutex<StreamMicShared>> {
    STREAM_MIC_SHARED.get_or_init(|| {
        Arc::new(Mutex::new(StreamMicShared {
            active: false,
            level: 0.0,
            chunks: VecDeque::new(),
        }))
    })
}

fn stream_mic_slot() -> &'static Mutex<Option<ActiveStreamMic>> {
    STREAM_MIC_CHILD.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "macos")]
fn audio_out_slot() -> &'static Mutex<Option<AudioOutDaemon>> {
    AUDIO_OUT_DAEMON.get_or_init(|| Mutex::new(None))
}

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

fn tts_cancel_stdin_slot() -> &'static Mutex<Option<Arc<Mutex<ChildStdin>>>> {
    TTS_CANCEL_STDIN.get_or_init(|| Mutex::new(None))
}

fn voice_metadata(raw_key: &str) -> (String, String, String) {
    match raw_key.trim().to_ascii_lowercase().as_str() {
        "vivian" => ("Vivian".into(), "Vivian".into(), "明亮女声".into()),
        "serena" => ("Serena".into(), "Serena".into(), "温柔女声".into()),
        "uncle_fu" => ("Uncle_Fu".into(), "Uncle Fu".into(), "沉稳男声".into()),
        "dylan" => ("Dylan".into(), "Dylan".into(), "北京男声".into()),
        "eric" => ("Eric".into(), "Eric".into(), "成都男声".into()),
        "ryan" => ("Ryan".into(), "Ryan".into(), "英文男声".into()),
        "aiden" => ("Aiden".into(), "Aiden".into(), "美式男声".into()),
        "ono_anna" => ("Ono_Anna".into(), "Ono Anna".into(), "日文女声".into()),
        "sohee" => ("Sohee".into(), "Sohee".into(), "韩文女声".into()),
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

fn model_specs(
    which: &str,
) -> Result<(&'static str, &'static [ModelFileSpec], &'static [MirrorHost]), String> {
    match which {
        "asr" => Ok(("Qwen3-ASR 0.6B", ASR_FILES, ASR_MIRRORS)),
        "tts" => Ok(("Qwen3-TTS 1.7B CustomVoice 8-bit", TTS_FILES, TTS_MIRRORS)),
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
    let Ok((_, specs, _)) = model_specs(which) else {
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

fn part_path_for(dir: &Path, rel_name: &str) -> PathBuf {
    let target = dir.join(rel_name);
    let mut os = target.into_os_string();
    os.push(".part");
    PathBuf::from(os)
}

fn chunk_path_for(dir: &Path, rel_name: &str, idx: usize) -> PathBuf {
    let target = dir.join(rel_name);
    let mut os = target.into_os_string();
    os.push(format!(".chunk.{idx}"));
    PathBuf::from(os)
}

fn installed_bytes(which: &str) -> u64 {
    let Ok(dir) = model_dir(which) else {
        return 0;
    };
    let Ok((_, specs, _)) = model_specs(which) else {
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
                let single_part = fs::metadata(part_path_for(&dir, f.name))
                    .map(|m| m.len())
                    .unwrap_or(0);
                let chunk_sum: u64 = (0..PARALLEL_CHUNKS)
                    .map(|i| {
                        fs::metadata(chunk_path_for(&dir, f.name, i))
                            .map(|m| m.len())
                            .unwrap_or(0)
                    })
                    .sum();
                single_part.max(chunk_sum)
            }
        })
        .sum()
}

fn model_state(which: &str) -> VoiceModelState {
    let (name, specs, _) = model_specs(which).unwrap_or(("Unknown", &[], &[]));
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
                speed_bytes_per_sec: dl.speed_bytes_per_sec,
                source_label: dl.source_label.clone(),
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
                    speed_bytes_per_sec: 0,
                    source_label: dl.source_label.clone(),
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
            speed_bytes_per_sec: 0,
            source_label: String::new(),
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
        speed_bytes_per_sec: 0,
        source_label: String::new(),
        current_file: String::new(),
        error: None,
    }
}

fn refresh_speaking_state() -> bool {
    let mut afplay_active = false;
    if let Ok(mut guard) = speaking_slot().lock() {
        if let Some((ref mut child, ref wav_path)) = *guard {
            match child.try_wait() {
                Ok(Some(_)) | Err(_) => {
                    let _ = fs::remove_file(wav_path);
                    *guard = None;
                }
                Ok(None) => afplay_active = true,
            }
        }
    }
    afplay_active || SPEAKING_ACTIVE.load(Ordering::Relaxed)
}

pub fn prewarm_tts_async() {
    if cfg!(test) || !is_model_ready("tts") {
        return;
    }
    if TTS_PREWARM_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    std::thread::spawn(|| {
        if let Ok(mut slot) = tts_daemon_slot().lock() {
            let _ = ensure_warm_tts_daemon(&mut slot);
        }
    });
}

pub fn get_status() -> VoiceStatusResult {
    let recording = recording_slot().lock().map(|g| g.is_some()).unwrap_or(false);
    let speaking = refresh_speaking_state();
    let tts = model_state("tts");
    if tts.status == "ready" {
        prewarm_tts_async();
    }
    VoiceStatusResult {
        asr: model_state("asr"),
        tts,
        recording,
        speaking,
        voices: discover_installed_voices(),
    }
}

#[cfg(target_os = "macos")]
fn ensure_embedded_binary(name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let cache = EXTRACTED_BINARIES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock()
        && let Some(cached) = guard.get(name)
        && cached.exists()
    {
        return Ok(cached.clone());
    }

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

    if let Ok(mut guard) = cache.lock() {
        guard.insert(name.to_string(), bin_path.clone());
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

/// Races global & China mirrors in parallel using a 256 KB Range burst to rank them by real
/// measured throughput (bytes/sec). Mainland China automatically selects ModelScope; overseas
/// automatically selects HuggingFace's global CDN.
fn rank_mirrors_by_speed(mirrors: &'static [MirrorHost], probe_file: &'static str) -> Vec<MirrorHost> {
    let handles: Vec<_> = mirrors
        .iter()
        .copied()
        .map(|mirror| {
            std::thread::spawn(move || {
                let url = format!("{}/{probe_file}", mirror.base_url);
                let out = Command::new("/usr/bin/curl")
                    .args([
                        "-sL",
                        "--connect-timeout",
                        "3",
                        "--max-time",
                        "5",
                        "-r",
                        "0-262143",
                        "-o",
                        "/dev/null",
                        "-w",
                        "%{http_code} %{speed_download}",
                    ])
                    .arg(&url)
                    .output();

                let score: f64 = match out {
                    Ok(o) if o.status.success() => {
                        let s = String::from_utf8_lossy(&o.stdout);
                        let mut parts = s.split_whitespace();
                        let code = parts.next().and_then(|c| c.parse::<u16>().ok()).unwrap_or(0);
                        let speed = parts.next().and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
                        if code == 200 || code == 206 {
                            speed.max(1.0)
                        } else {
                            0.0
                        }
                    }
                    _ => 0.0,
                };
                (mirror, score)
            })
        })
        .collect();

    let mut ranked: Vec<(MirrorHost, f64)> = handles
        .into_iter()
        .filter_map(|h| h.join().ok())
        .collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    ranked.into_iter().map(|(m, _)| m).collect()
}

/// Races Aliyun, TUNA, and official PyPI mirrors in parallel and returns the fastest reachable one.
fn select_fastest_pypi_mirror() -> (&'static str, &'static str) {
    let handles: Vec<_> = PYPI_MIRRORS
        .iter()
        .copied()
        .map(|(label, base)| {
            std::thread::spawn(move || {
                let probe = format!("{base}mlx-audio/");
                let out = Command::new("/usr/bin/curl")
                    .args([
                        "-sI",
                        "-L",
                        "--connect-timeout",
                        "3",
                        "--max-time",
                        "4",
                        "-o",
                        "/dev/null",
                        "-w",
                        "%{http_code} %{time_total}",
                    ])
                    .arg(&probe)
                    .output();
                let latency: f64 = match out {
                    Ok(o) if o.status.success() => {
                        let s = String::from_utf8_lossy(&o.stdout);
                        let mut parts = s.split_whitespace();
                        let code = parts.next().and_then(|c| c.parse::<u16>().ok()).unwrap_or(0);
                        let t = parts.next().and_then(|v| v.parse::<f64>().ok()).unwrap_or(99.0);
                        if code == 200 { t } else { 99.0 }
                    }
                    _ => 99.0,
                };
                (label, base, latency)
            })
        })
        .collect();

    let mut best = ("PyPI 全球节点", "https://pypi.org/simple/", 99.0_f64);
    for h in handles {
        if let Ok(cand) = h.join()
            && cand.2 < best.2
        {
            best = cand;
        }
    }
    (best.0, best.1)
}

/// Parses total byte length from an HTTP `Content-Range: bytes 0-0/<total>` header.
pub fn parse_content_range_total(headers: &str) -> Option<u64> {
    let mut total: Option<u64> = None;
    for line in headers.lines() {
        let low = line.trim().to_ascii_lowercase();
        if let Some(rest) = low.strip_prefix("content-range:") {
            if let Some((_, len_str)) = rest.trim().rsplit_once('/') {
                if let Ok(n) = len_str.trim().parse::<u64>()
                    && n > 0
                {
                    total = Some(n);
                }
            }
        }
    }
    total
}

/// Probes exact byte length and Range (`206 Partial Content`) support via a 1-byte `GET -r 0-0`
/// request — works reliably on ModelScope, HF-Mirror, and HuggingFace (even when HEAD omits Content-Length).
fn probe_remote_length(url: &str) -> Option<(u64, bool)> {
    let out = Command::new("/usr/bin/curl")
        .args([
            "-sL",
            "-D",
            "-",
            "-r",
            "0-0",
            "-o",
            "/dev/null",
            "--connect-timeout",
            "8",
            "--max-time",
            "12",
        ])
        .arg(url)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let headers = String::from_utf8_lossy(&out.stdout);
    if let Some(total) = parse_content_range_total(&headers) {
        return Some((total, true));
    }
    // Fallback if server returned 200 without Range support
    let mut content_length: Option<u64> = None;
    for line in headers.lines() {
        let low = line.trim().to_ascii_lowercase();
        if let Some(rest) = low.strip_prefix("content-length:") {
            if let Ok(n) = rest.trim().parse::<u64>()
                && n > 1
            {
                content_length = Some(n);
            }
        }
    }
    content_length.map(|len| (len, false))
}

fn setup_tts_mlx_runtime(cancel: &Arc<AtomicBool>) -> Result<(), String> {
    if tts_venv_python().exists() && tts_venv_marker().exists() {
        return Ok(());
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("已取消下载".to_string());
    }

    let (pypi_label, pypi_url) = select_fastest_pypi_mirror();
    let is_china_mirror = pypi_url.contains("aliyun") || pypi_url.contains("tsinghua");

    if let Ok(mut map) = downloads_map().lock()
        && let Some(dl) = map.get_mut("tts")
    {
        dl.source_label = pypi_label.to_string();
        dl.speed_bytes_per_sec = 0;
        dl.current_file = format!("正在准备 MLX 推理环境（{pypi_label}）…");
    }

    let venv = tts_venv_dir();
    let uv = find_executable(&[
        "~/.local/bin/uv",
        "/opt/homebrew/bin/uv",
        "/usr/local/bin/uv",
    ]);
    let local_py = find_executable(&[
        "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3",
        "/Library/Frameworks/Python.framework/Versions/3.13/bin/python3",
        "/Library/Frameworks/Python.framework/Versions/3.14/bin/python3",
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "/usr/bin/python3",
    ]);

    if let Some(uv_bin) = uv {
        // Prefer user's already-installed local Python 3.11+ so uv doesn't download Python from GitHub
        let mut venv_cmd = Command::new(&uv_bin);
        venv_cmd.arg("venv");
        if let Some(ref py) = local_py {
            venv_cmd.arg("--python").arg(py);
        } else {
            venv_cmd.args(["--python", "3.12"]);
            if is_china_mirror {
                venv_cmd.env(
                    "UV_PYTHON_INSTALL_MIRROR",
                    "https://registry.npmmirror.com/-/binary/python-build-standalone",
                );
            }
        }
        venv_cmd
            .arg(&venv)
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        let st_venv = venv_cmd
            .status()
            .map_err(|e| format!("创建 MLX 虚拟环境失败: {e}"))?;
        if !st_venv.success() {
            return Err("创建 MLX 虚拟环境失败".to_string());
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }

        let st_pip = Command::new(&uv_bin)
            .args(["pip", "install", "--python"])
            .arg(tts_venv_python())
            .args(["--index-url", pypi_url, "mlx-audio", "soundfile", "numpy"])
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("安装 mlx-audio 失败: {e}"))?;
        if !st_pip.status.success() {
            // Fallback to official PyPI if mirror missed a brand-new wheel
            let st_retry = Command::new(&uv_bin)
                .args(["pip", "install", "--python"])
                .arg(tts_venv_python())
                .args(["mlx-audio", "soundfile", "numpy"])
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .output()
                .map_err(|e| format!("安装 mlx-audio 失败: {e}"))?;
            if !st_retry.status.success() {
                let err = String::from_utf8_lossy(&st_retry.stderr);
                return Err(format!(
                    "安装 mlx-audio 失败: {}",
                    err.lines().last().unwrap_or("unknown").trim()
                ));
            }
        }
    } else {
        let py = local_py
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
            .args([
                "-m",
                "pip",
                "install",
                "--quiet",
                "-i",
                pypi_url,
                "mlx-audio",
                "soundfile",
                "numpy",
            ])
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

/// Downloads a large file using `PARALLEL_CHUNKS` concurrent HTTP Range connections for 5x-10x
/// acceleration on both China (ModelScope) and Global (HuggingFace) CDNs.
fn download_chunked_parallel(
    which: &str,
    dir: &Path,
    spec: &ModelFileSpec,
    url: &str,
    remote_len: u64,
    prior_bytes: u64,
    total_bytes: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    let chunk_size = remote_len.div_ceil(PARALLEL_CHUNKS as u64);
    let mut ranges: Vec<(usize, u64, u64)> = Vec::new();
    for i in 0..PARALLEL_CHUNKS {
        let start = i as u64 * chunk_size;
        if start >= remote_len {
            break;
        }
        let end = ((i as u64 + 1) * chunk_size - 1).min(remote_len - 1);
        ranges.push((i, start, end));
    }

    let chunk_done = Arc::new(AtomicBool::new(false));
    let failed_flag = Arc::new(AtomicBool::new(false));
    let first_err: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let active_bytes = Arc::new(AtomicU64::new(0));

    // Monitor thread: aggregates bytes across all parallel chunks & computes smooth real-time speed
    let mon_done = chunk_done.clone();
    let mon_cancel = cancel.clone();
    let mon_which = which.to_string();
    let mon_dir = dir.to_path_buf();
    let mon_name = spec.name;
    let mon_n = ranges.len();
    let mon_active = active_bytes.clone();
    let monitor = std::thread::spawn(move || {
        let mut last_bytes = 0u64;
        let mut last_time = Instant::now();
        let mut smooth_speed = 0.0f64;

        while !mon_done.load(Ordering::Relaxed) && !mon_cancel.load(Ordering::Relaxed) {
            let sum: u64 = (0..mon_n)
                .map(|i| {
                    fs::metadata(chunk_path_for(&mon_dir, mon_name, i))
                        .map(|m| m.len())
                        .unwrap_or(0)
                })
                .sum();
            mon_active.store(sum, Ordering::Relaxed);

            let now = Instant::now();
            let dt = now.duration_since(last_time).as_secs_f64();
            if dt >= 0.4 {
                let delta = sum.saturating_sub(last_bytes) as f64;
                let inst = delta / dt;
                smooth_speed = if smooth_speed <= 0.1 {
                    inst
                } else {
                    smooth_speed * 0.65 + inst * 0.35
                };
                last_bytes = sum;
                last_time = now;
            }

            if let Ok(mut map) = downloads_map().lock()
                && let Some(dl) = map.get_mut(&mon_which)
            {
                dl.downloaded_bytes = (prior_bytes + sum).min(total_bytes);
                dl.speed_bytes_per_sec = smooth_speed as u64;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    });

    // Spawn concurrent Range workers
    let mut workers = Vec::with_capacity(ranges.len());
    for (idx, start, end) in ranges.iter().copied() {
        let expected_len = end - start + 1;
        let cpath = chunk_path_for(dir, spec.name, idx);
        let url_owned = url.to_string();
        let w_cancel = cancel.clone();
        let w_failed = failed_flag.clone();
        let w_err = first_err.clone();

        workers.push(std::thread::spawn(move || {
            for attempt in 0..2 {
                if w_cancel.load(Ordering::Relaxed) || w_failed.load(Ordering::Relaxed) {
                    return;
                }
                let existing = fs::metadata(&cpath).map(|m| m.len()).unwrap_or(0);
                if existing == expected_len {
                    return;
                }
                if existing > expected_len {
                    let _ = fs::remove_file(&cpath);
                }
                let resume_offset = if existing < expected_len { existing } else { 0 };
                let range_str = format!("{}-{}", start + resume_offset, end);

                let mut cmd = Command::new("/usr/bin/curl");
                cmd.args([
                    "-fL",
                    "-sS",
                    "--connect-timeout",
                    "12",
                    "--speed-time",
                    "15",
                    "--speed-limit",
                    "32768",
                    "-r",
                    &range_str,
                ]);
                cmd.arg(&url_owned)
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());

                let mut child = match cmd.spawn() {
                    Ok(c) => c,
                    Err(e) => {
                        if attempt == 1 {
                            w_failed.store(true, Ordering::Relaxed);
                            if let Ok(mut g) = w_err.lock() {
                                g.get_or_insert(format!("启动并发下载失败: {e}"));
                            }
                        }
                        continue;
                    }
                };

                let mut file = match OpenOptions::new()
                    .create(true)
                    .append(resume_offset > 0)
                    .write(true)
                    .truncate(resume_offset == 0)
                    .open(&cpath)
                {
                    Ok(f) => f,
                    Err(e) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        w_failed.store(true, Ordering::Relaxed);
                        if let Ok(mut g) = w_err.lock() {
                            g.get_or_insert(format!("写入分片失败: {e}"));
                        }
                        return;
                    }
                };

                let mut stdout = child.stdout.take().unwrap();
                let mut buf = vec![0u8; 128 * 1024];
                let mut io_ok = true;
                loop {
                    if w_cancel.load(Ordering::Relaxed) || w_failed.load(Ordering::Relaxed) {
                        let _ = child.kill();
                        let _ = child.wait();
                        return;
                    }
                    match stdout.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            if file.write_all(&buf[..n]).is_err() {
                                io_ok = false;
                                break;
                            }
                        }
                        Err(_) => {
                            io_ok = false;
                            break;
                        }
                    }
                }
                let _ = file.flush();
                let st = child.wait();
                let final_len = fs::metadata(&cpath).map(|m| m.len()).unwrap_or(0);
                if io_ok && st.is_ok_and(|s| s.success()) && final_len == expected_len {
                    return;
                }
                if attempt == 1 {
                    let mut stderr_msg = String::new();
                    if let Some(mut se) = child.stderr.take() {
                        let _ = se.read_to_string(&mut stderr_msg);
                    }
                    w_failed.store(true, Ordering::Relaxed);
                    if let Ok(mut g) = w_err.lock() {
                        g.get_or_insert(if stderr_msg.trim().is_empty() {
                            format!("分片 {idx} 下载超时或中断")
                        } else {
                            stderr_msg.lines().last().unwrap_or("分片下载失败").trim().to_string()
                        });
                    }
                }
            }
        }));
    }

    for w in workers {
        let _ = w.join();
    }
    chunk_done.store(true, Ordering::Relaxed);
    let _ = monitor.join();

    if cancel.load(Ordering::Relaxed) {
        return Err("已取消下载".to_string());
    }
    if failed_flag.load(Ordering::Relaxed) {
        let msg = first_err
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| "分片下载失败".to_string());
        return Err(msg);
    }

    // Verify and assemble all chunks sequentially into final file
    if let Ok(mut map) = downloads_map().lock()
        && let Some(dl) = map.get_mut(which)
    {
        dl.current_file = format!("正在校验并合并 {}…", spec.name);
        dl.speed_bytes_per_sec = 0;
    }

    let assembled_part = part_path_for(dir, spec.name);
    {
        let out_file = File::create(&assembled_part)
            .map_err(|e| format!("创建合并文件失败: {e}"))?;
        let mut writer = BufWriter::with_capacity(1024 * 1024, out_file);
        let mut copy_buf = vec![0u8; 512 * 1024];

        for (idx, start, end) in &ranges {
            let expected = end - start + 1;
            let cpath = chunk_path_for(dir, spec.name, *idx);
            let actual = fs::metadata(&cpath).map(|m| m.len()).unwrap_or(0);
            if actual != expected {
                return Err(format!("分片 {idx} 校验失败 ({actual} != {expected})"));
            }
            let mut cf = File::open(&cpath).map_err(|e| format!("读取分片失败: {e}"))?;
            loop {
                let n = cf.read(&mut copy_buf).map_err(|e| format!("合并读取失败: {e}"))?;
                if n == 0 {
                    break;
                }
                writer
                    .write_all(&copy_buf[..n])
                    .map_err(|e| format!("合并写入失败: {e}"))?;
            }
        }
        writer.flush().map_err(|e| format!("刷新合并文件失败: {e}"))?;
    }

    for (idx, _, _) in &ranges {
        let _ = fs::remove_file(chunk_path_for(dir, spec.name, *idx));
    }

    let final_path = dir.join(spec.name);
    fs::rename(&assembled_part, &final_path)
        .map_err(|e| format!("保存 {} 失败: {e}", spec.name))?;
    Ok(())
}

fn download_single_stream(
    which: &str,
    dir: &Path,
    spec: &ModelFileSpec,
    url: &str,
    prior_bytes: u64,
    total_bytes: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    let final_path = dir.join(spec.name);
    let part_path = part_path_for(dir, spec.name);

    let mut child = Command::new("/usr/bin/curl")
        .args([
            "-fL",
            "-sS",
            "--connect-timeout",
            "12",
            "--speed-time",
            "15",
            "--speed-limit",
            "32768",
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
        .map_err(|e| format!("无法启动 curl: {e}"))?;

    let mut last_bytes = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
    let mut last_time = Instant::now();
    let mut cancelled = false;

    let exit_ok = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            cancelled = true;
            break false;
        }
        let part_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        let now = Instant::now();
        let dt = now.duration_since(last_time).as_secs_f64();
        let mut speed_opt = None;
        if dt >= 0.45 {
            speed_opt = Some((part_len.saturating_sub(last_bytes) as f64 / dt) as u64);
            last_bytes = part_len;
            last_time = now;
        }
        if let Ok(mut map) = downloads_map().lock()
            && let Some(dl) = map.get_mut(which)
        {
            dl.downloaded_bytes = (prior_bytes + part_len).min(total_bytes);
            if let Some(sp) = speed_opt {
                dl.speed_bytes_per_sec = sp;
            }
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
        return Err(format!("{} 文件不完整 ({final_len} B)", spec.name));
    }

    let mut err_buf = String::new();
    if let Some(mut se) = child.stderr.take() {
        let _ = se.read_to_string(&mut err_buf);
    }
    if err_buf.contains("416") || err_buf.contains("404") {
        let _ = fs::remove_file(&part_path);
    }
    Err(if err_buf.trim().is_empty() {
        format!("下载 {} 失败", spec.name)
    } else {
        err_buf.lines().last().unwrap_or("下载失败").trim().to_string()
    })
}

fn download_file_accelerated(
    which: &str,
    dir: &Path,
    spec: &ModelFileSpec,
    ranked_mirrors: &[MirrorHost],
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

    let mut last_err = String::from("下载失败");

    for mirror in ranked_mirrors {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }

        let url = format!("{}/{}", mirror.base_url, spec.name);
        if let Ok(mut map) = downloads_map().lock()
            && let Some(dl) = map.get_mut(which)
        {
            dl.source_label = mirror.label.to_string();
            dl.current_file = spec.name.to_string();
        }

        // For large files (>= 8 MB), probe exact size & Range support and run 8-stream parallel download
        if spec.approx_bytes >= CHUNKED_MIN_BYTES {
            if let Some((remote_len, accepts_ranges)) = probe_remote_length(&url)
                && accepts_ranges
                && remote_len >= spec.min_valid_bytes
            {
                match download_chunked_parallel(
                    which,
                    dir,
                    spec,
                    &url,
                    remote_len,
                    prior_bytes,
                    total_bytes,
                    cancel,
                ) {
                    Ok(()) => return Ok(()),
                    Err(e) => {
                        if cancel.load(Ordering::Relaxed) {
                            return Err(e);
                        }
                        last_err = e;
                        continue;
                    }
                }
            }
        }

        match download_single_stream(which, dir, spec, &url, prior_bytes, total_bytes, cancel) {
            Ok(()) => return Ok(()),
            Err(e) => {
                if cancel.load(Ordering::Relaxed) {
                    return Err(e);
                }
                last_err = e;
            }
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
    let (_, specs, mirrors) = model_specs(which)?;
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
                speed_bytes_per_sec: 0,
                source_label: "测速优选节点…".to_string(),
                current_file: "正在测速选择最快节点…".to_string(),
                error: None,
                running: true,
            },
        );
    }

    let which_owned = which.to_string();
    std::thread::spawn(move || {
        // Race ModelScope (China), HF-Mirror, and HuggingFace (Global) in parallel
        let ranked = rank_mirrors_by_speed(mirrors, "model.safetensors");
        let chosen_label = ranked
            .first()
            .map(|m| m.label)
            .unwrap_or("加速节点")
            .to_string();

        if let Ok(mut map) = downloads_map().lock()
            && let Some(dl) = map.get_mut(&which_owned)
        {
            dl.source_label = chosen_label;
        }

        let mut prior = 0u64;
        let mut failed: Option<String> = None;

        for spec in specs {
            if let Err(err) =
                download_file_accelerated(&which_owned, &dir, spec, &ranked, prior, total, &cancel)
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
            dl.speed_bytes_per_sec = 0;
            dl.error = failed;
            if dl.error.is_none() {
                dl.downloaded_bytes = total;
            }
        }
        if which_owned == "tts" && is_model_ready("tts") {
            TTS_PREWARM_STARTED.store(false, Ordering::SeqCst);
            prewarm_tts_async();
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
        dl.speed_bytes_per_sec = 0;
        dl.error = None;
    }
    Ok(get_status())
}

fn shutdown_tts_daemon() {
    TTS_PREWARM_STARTED.store(false, Ordering::SeqCst);
    if let Ok(mut cancel_slot) = tts_cancel_stdin_slot().lock() {
        *cancel_slot = None;
    }
    if let Ok(mut slot) = tts_daemon_slot().lock()
        && let Some(mut d) = slot.take()
    {
        if let Ok(mut stdin) = d.stdin.lock() {
            let _ = stdin.write_all(b"{\"cmd\":\"quit\"}\n");
            let _ = stdin.flush();
        }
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

        let my_gen = RECORDING_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        *slot = Some(ActiveRecording { child, wav_path });
        let _ = crate::cursor_daemon::send_ex(
            "mode",
            None,
            None,
            Some("聆听中…"),
            Some("waveform"),
            Some(0.1),
            Some(true),
            None,
        );

        // Stream live audio metering levels directly to the 120Hz virtual cursor waveform
        std::thread::spawn(move || {
            let mut l = String::new();
            loop {
                l.clear();
                match reader.read_line(&mut l) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if RECORDING_GEN.load(Ordering::SeqCst) != my_gen {
                            break;
                        }
                        let t = l.trim();
                        if let Some(rest) = t.strip_prefix("LEVEL:")
                            && let Ok(lvl) = rest.parse::<f64>()
                        {
                            if RECORDING_GEN.load(Ordering::SeqCst) != my_gen {
                                break;
                            }
                            let _ = crate::cursor_daemon::send_ex(
                                "mode",
                                None,
                                None,
                                None,
                                Some("waveform"),
                                Some(lvl),
                                Some(true),
                                None,
                            );
                        } else if t == "DONE" {
                            break;
                        }
                    }
                }
            }
        });
        Ok(())
    }
}

pub fn record_cancel() -> Result<(), String> {
    RECORDING_GEN.fetch_add(1, Ordering::SeqCst);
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
        RECORDING_GEN.fetch_add(1, Ordering::SeqCst);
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

        let _ = crate::cursor_daemon::send_ex(
            "mode",
            None,
            None,
            Some("识别中…"),
            Some("spinner"),
            None,
            Some(true),
            None,
        );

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
    SPEAK_GEN.fetch_add(1, Ordering::SeqCst);
    SPEAKING_ACTIVE.store(false, Ordering::SeqCst);
    stream_audio_stop();

    if let Ok(cancel_slot) = tts_cancel_stdin_slot().lock()
        && let Some(stdin_arc) = cancel_slot.as_ref()
        && let Ok(mut stdin) = stdin_arc.lock()
    {
        let _ = stdin.write_all(b"{\"cmd\":\"cancel\"}\n");
        let _ = stdin.flush();
    }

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

        let stdin_arc = Arc::new(Mutex::new(stdin));
        if let Ok(mut cancel_slot) = tts_cancel_stdin_slot().lock() {
            *cancel_slot = Some(Arc::clone(&stdin_arc));
        }

        *slot = Some(WarmTtsDaemon {
            child,
            stdin: stdin_arc,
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
    let my_gen = SPEAK_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    SPEAKING_ACTIVE.store(true, Ordering::SeqCst);

    let _ = crate::cursor_daemon::send("status", None, None, Some("合成语音中…"));

    let speaker = {
        let s = voice.unwrap_or("Vivian").trim();
        if s.is_empty() {
            "Vivian".to_string()
        } else {
            s.to_string()
        }
    };
    let instruct_owned = instruct.map(|s| s.to_string());

    // Non-blocking true streaming synthesis -> gapless AVAudioEngine (`halo-audio-out`):
    // First audio chunk starts playing in ~0.55s with zero WAV disk I/O and <10ms barge-in stop.
    std::thread::spawn(move || {
        let mut play_end = Instant::now();
        let mut played_any = false;

        let stream_ok: Result<(), String> = (|| {
            let mut slot = tts_daemon_slot()
                .lock()
                .map_err(|_| "tts daemon lock poisoned".to_string())?;
            if SPEAK_GEN.load(Ordering::SeqCst) != my_gen {
                return Ok(());
            }

            let daemon = ensure_warm_tts_daemon(&mut slot)?;
            if SPEAK_GEN.load(Ordering::SeqCst) != my_gen {
                return Ok(());
            }

            let req_json = serde_json::json!({
                "reqId": my_gen,
                "text": cleaned_speech,
                "voice": speaker,
                "stream": true,
                "instruct": instruct_owned,
            });
            let line = format!("{req_json}\n");
            let write_res = {
                let mut stdin = daemon
                    .stdin
                    .lock()
                    .map_err(|_| "tts stdin lock poisoned".to_string())?;
                stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush())
            };
            if let Err(e) = write_res {
                *slot = None;
                if let Ok(mut c) = tts_cancel_stdin_slot().lock() {
                    *c = None;
                }
                return Err(format!("发送流式语音请求失败: {e}"));
            }

            let mut daemon_broken = false;
            let mut resp_line = String::new();
            // Adaptive jitter pre-buffer: hold initial audio until >= 1.4s cushion is ready
            // on longer utterances so GPU spikes never cause AVAudioPlayerNode underruns.
            let target_prebuf_secs = if cleaned_speech.chars().count() > 45 {
                1.40_f64
            } else {
                0.0_f64
            };
            let mut prebuf: Vec<(String, u32, u64)> = Vec::new();
            let mut prebuf_secs = 0.0_f64;
            let mut playback_started = false;

            let flush_chunk = |b64: &str,
                               sr: u32,
                               samples: u64,
                               played_any: &mut bool,
                               play_end: &mut Instant| {
                if !*played_any {
                    *played_any = true;
                    let _ = crate::cursor_daemon::send("status", None, None, Some("说话中…"));
                }
                let _ = stream_audio_play(b64, sr);
                if samples > 0 && sr > 0 {
                    let dur = Duration::from_secs_f64(samples as f64 / sr as f64);
                    let now = Instant::now();
                    *play_end = if *play_end > now {
                        *play_end + dur
                    } else {
                        now + dur
                    };
                }
            };

            loop {
                resp_line.clear();
                let read_res = match slot.as_mut() {
                    Some(d) => d.stdout.read_line(&mut resp_line),
                    None => break,
                };
                match read_res {
                    Ok(0) | Err(_) => {
                        daemon_broken = true;
                        break;
                    }
                    Ok(_) => {
                        let parsed: serde_json::Value =
                            serde_json::from_str(resp_line.trim()).unwrap_or_default();
                        let resp_id = parsed.get("reqId").and_then(|v| v.as_u64()).unwrap_or(my_gen);
                        if resp_id != 0 && resp_id != my_gen {
                            continue;
                        }

                        if let Some(chunk_b64) = parsed.get("chunk").and_then(|v| v.as_str()) {
                            if SPEAK_GEN.load(Ordering::SeqCst) == my_gen && !chunk_b64.is_empty() {
                                let sr = parsed
                                    .get("sampleRate")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(24_000) as u32;
                                let samples = parsed
                                    .get("samples")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0);
                                if !playback_started && target_prebuf_secs > 0.0 {
                                    prebuf.push((chunk_b64.to_string(), sr, samples));
                                    if sr > 0 {
                                        prebuf_secs += samples as f64 / sr as f64;
                                    }
                                    if prebuf_secs >= target_prebuf_secs {
                                        playback_started = true;
                                        for (b, r, n) in prebuf.drain(..) {
                                            flush_chunk(&b, r, n, &mut played_any, &mut play_end);
                                        }
                                    }
                                } else {
                                    playback_started = true;
                                    flush_chunk(chunk_b64, sr, samples, &mut played_any, &mut play_end);
                                }
                            }
                            continue;
                        }

                        if parsed.get("done").and_then(|v| v.as_bool()) == Some(true) {
                            if SPEAK_GEN.load(Ordering::SeqCst) == my_gen && !prebuf.is_empty() {
                                for (b, r, n) in prebuf.drain(..) {
                                    flush_chunk(&b, r, n, &mut played_any, &mut play_end);
                                }
                            }
                            break;
                        }
                        if parsed.get("ok").and_then(|v| v.as_bool()) == Some(false) {
                            break;
                        }
                    }
                }
            }
            if daemon_broken {
                *slot = None;
                if let Ok(mut c) = tts_cancel_stdin_slot().lock() {
                    *c = None;
                }
            }
            Ok(())
        })();

        let _ = stream_ok;

        // Wait for queued AVAudioPlayerNode tail audio to finish playing unless cancelled
        if played_any {
            let tail_deadline = play_end + Duration::from_millis(120);
            while Instant::now() < tail_deadline {
                if SPEAK_GEN.load(Ordering::SeqCst) != my_gen {
                    break;
                }
                std::thread::sleep(Duration::from_millis(40));
            }
        }

        if SPEAK_GEN.load(Ordering::SeqCst) == my_gen {
            SPEAKING_ACTIVE.store(false, Ordering::SeqCst);
            let rec_active = recording_slot().lock().map(|g| g.is_some()).unwrap_or(false);
            let afplay_active = speaking_slot().lock().map(|g| g.is_some()).unwrap_or(false);
            if !rec_active && !afplay_active {
                let _ = crate::cursor_daemon::send("hide", None, None, None);
            }
        }
    });

    Ok(())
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

/// Starts continuous live PCM16 mono microphone streaming for Full-Duplex Realtime APIs.
pub fn stream_mic_start(sample_rate: u32) -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = sample_rate;
        return Err("实时流式麦克风仅支持 macOS".into());
    }
    #[cfg(target_os = "macos")]
    {
        let mut slot = stream_mic_slot()
            .lock()
            .map_err(|_| "stream mic lock poisoned".to_string())?;
        if let Some(existing) = slot.as_mut()
            && matches!(existing.child.try_wait(), Ok(None))
        {
            return Ok(());
        }
        *slot = None;

        let sr = sample_rate.clamp(8_000, 48_000).to_string();
        let bin = ensure_embedded_binary("halo-mic", MIC_HELPER_BYTES)?;
        let mut child = Command::new(bin)
            .args(["--stream", "--rate", &sr])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("启动实时麦克风流失败: {e}"))?;

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法读取实时麦克风输出".to_string())?;
        let mut reader = BufReader::new(stdout);
        let mut ready = String::new();
        reader
            .read_line(&mut ready)
            .map_err(|e| format!("等待实时麦克风就绪失败: {e}"))?;
        let trimmed = ready.trim();
        if trimmed != "READY" {
            let _ = child.kill();
            let _ = child.wait();
            if trimmed.contains("MIC_DENIED") {
                return Err(
                    "麦克风权限未开启，请在系统设置 → 隐私与安全性 → 麦克风 中允许 Halo".into(),
                );
            }
            return Err(format!("无法启动实时麦克风流 ({trimmed})"));
        }

        if let Ok(mut st) = stream_mic_shared().lock() {
            st.active = true;
            st.level = 0.0;
            st.chunks.clear();
        }

        let my_stream_gen = STREAM_MIC_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let shared_ref = Arc::clone(stream_mic_shared());
        std::thread::spawn(move || {
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if STREAM_MIC_GEN.load(Ordering::SeqCst) != my_stream_gen {
                            break;
                        }
                        let t = line.trim();
                        if let Some(rest) = t.strip_prefix("LEVEL:") {
                            if let Ok(lvl) = rest.parse::<f64>() {
                                if let Ok(mut st) = shared_ref.lock() {
                                    st.level = lvl;
                                }
                                let _ = crate::cursor_daemon::send_ex(
                                    "mode",
                                    None,
                                    None,
                                    None,
                                    Some("live"),
                                    Some(lvl),
                                    Some(true),
                                    None,
                                );
                            }
                        } else if let Some(b64) = t.strip_prefix("PCM:") {
                            if !b64.is_empty()
                                && let Ok(mut st) = shared_ref.lock()
                            {
                                if st.chunks.len() > 60 {
                                    st.chunks.pop_front();
                                }
                                st.chunks.push_back(b64.to_string());
                            }
                        } else if t == "DONE" {
                            break;
                        }
                    }
                }
            }
            if STREAM_MIC_GEN.load(Ordering::SeqCst) == my_stream_gen
                && let Ok(mut st) = shared_ref.lock()
            {
                st.active = false;
                st.level = 0.0;
            }
        });

        *slot = Some(ActiveStreamMic { child });

        // Pre-warm gapless AVAudioEngine playback daemon in the background so the first
        // realtime voice response chunk plays with <10ms latency instead of cold-spawning.
        std::thread::spawn(|| {
            prewarm_audio_out_daemon();
        });

        let _ = crate::cursor_daemon::send_ex(
            "mode",
            None,
            None,
            Some("实时语音通话中"),
            Some("live"),
            Some(0.05),
            Some(true),
            None,
        );
        Ok(())
    }
}

pub fn stream_mic_poll() -> StreamMicPollResult {
    if let Ok(mut st) = stream_mic_shared().lock() {
        let chunks: Vec<String> = st.chunks.drain(..).collect();
        StreamMicPollResult {
            active: st.active,
            level: st.level,
            chunks,
        }
    } else {
        StreamMicPollResult {
            active: false,
            level: 0.0,
            chunks: Vec::new(),
        }
    }
}

pub fn stream_mic_stop() -> Result<(), String> {
    STREAM_MIC_GEN.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut slot) = stream_mic_slot().lock()
        && let Some(mut active) = slot.take()
    {
        if let Some(mut stdin) = active.child.stdin.take() {
            let _ = stdin.write_all(b"stop\n");
            let _ = stdin.flush();
        }
        let _ = active.child.wait();
    }
    if let Ok(mut st) = stream_mic_shared().lock() {
        st.active = false;
        st.level = 0.0;
        st.chunks.clear();
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn prewarm_audio_out_daemon() {
    if cfg!(test) {
        return;
    }
    let Ok(mut guard) = audio_out_slot().lock() else {
        return;
    };
    let alive = guard
        .as_mut()
        .is_some_and(|d| matches!(d.child.try_wait(), Ok(None)));
    if alive {
        return;
    }
    *guard = None;
    let Ok(bin) = ensure_embedded_binary("halo-audio-out", AUDIO_OUT_HELPER_BYTES) else {
        return;
    };
    if let Ok(mut child) = Command::new(bin)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        && let Some(stdin) = child.stdin.take()
    {
        *guard = Some(AudioOutDaemon { child, stdin });
    }
}

/// Schedules a raw PCM16 LE mono base64 chunk into the gapless AVAudioEngine daemon (`halo-audio-out`).
pub fn stream_audio_play(base64_pcm: &str, sample_rate: u32) -> Result<(), String> {
    if cfg!(test) || base64_pcm.trim().is_empty() {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = sample_rate;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut guard = audio_out_slot()
            .lock()
            .map_err(|_| "audio out lock poisoned".to_string())?;
        let alive = guard
            .as_mut()
            .is_some_and(|d| matches!(d.child.try_wait(), Ok(None)));
        if !alive {
            *guard = None;
            let bin = ensure_embedded_binary("halo-audio-out", AUDIO_OUT_HELPER_BYTES)?;
            let mut child = Command::new(bin)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("spawn halo-audio-out failed: {e}"))?;
            let stdin = child
                .stdin
                .take()
                .ok_or_else(|| "halo-audio-out missing stdin".to_string())?;
            *guard = Some(AudioOutDaemon { child, stdin });
        }
        if let Some(d) = guard.as_mut() {
            let line = format!(
                "{}\n",
                serde_json::json!({
                    "cmd": "play",
                    "base64": base64_pcm.trim(),
                    "sampleRate": sample_rate.clamp(8_000, 48_000),
                })
            );
            let _ = d.stdin.write_all(line.as_bytes());
            let _ = d.stdin.flush();
        }
        Ok(())
    }
}

/// Immediately flushes & stops gapless Realtime audio output (<10ms Barge-in).
pub fn stream_audio_stop() {
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            return;
        }
        if let Ok(mut guard) = audio_out_slot().lock()
            && let Some(d) = guard.as_mut()
        {
            let _ = d.stdin.write_all(b"{\"cmd\":\"stop\"}\n");
            let _ = d.stdin.flush();
        }
    }
}

/// Probes real macOS Microphone TCC status ("granted" | "denied" | "unknown") via `halo-mic --check-auth`.
pub fn check_microphone_auth() -> String {
    if cfg!(test) {
        return "unknown".to_string();
    }
    #[cfg(not(target_os = "macos"))]
    {
        "unknown".to_string()
    }
    #[cfg(target_os = "macos")]
    {
        let Ok(bin) = ensure_embedded_binary("halo-mic", MIC_HELPER_BYTES) else {
            return "unknown".to_string();
        };
        let Ok(out) = Command::new(bin).arg("--check-auth").output() else {
            return "unknown".to_string();
        };
        match String::from_utf8_lossy(&out.stdout).trim() {
            "granted" => "granted".to_string(),
            "denied" => "denied".to_string(),
            _ => "unknown".to_string(),
        }
    }
}

/// Triggers macOS's native Microphone permission dialog without opening System Settings.
pub fn request_microphone_auth() {
    if cfg!(test) {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(bin) = ensure_embedded_binary("halo-mic", MIC_HELPER_BYTES) {
            let _ = Command::new(bin)
                .arg("--request-auth")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}
