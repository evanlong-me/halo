//! Local on-device Voice Engine for Halo:
//!  - STT: Qwen3-ASR 0.6B via embedded zero-dependency pure-C Accelerate engine (`halo-qwen-asr`)
//!  - TTS: Qwen3-TTS 1.7B CustomVoice 8-bit via Apple Silicon MLX warm daemon (`halo_qwen_tts.py`)
//!         at highest native lossless 24 kHz WAV quality with dynamic speaker discovery
//!  - Mic & Realtime Audio Out: 100% pure-Rust in-process CoreAudio (`audio_native.rs`)
//!  - Acceleration: Global + China smart mirror speed-racing (ModelScope / HF-Mirror / HuggingFace
//!         + Aliyun / TUNA / PyPI) & 8-connection parallel chunked Range downloads
//!
//! Models are NEVER downloaded automatically; the user downloads them on-demand inside Halo.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt;

#[cfg(target_os = "macos")]
const QWEN_ASR_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-qwen-asr"));

const QWEN_TTS_SCRIPT: &str = include_str!("../helper/halo_qwen_tts.py");
const SENSEVOICE_ASR_SCRIPT: &str = include_str!("../helper/halo_sensevoice_asr.py");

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

const SENSEVOICE_MIRRORS: &[MirrorHost] = &[
    MirrorHost {
        label: "国内加速镜像",
        base_url: "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main",
    },
    MirrorHost {
        label: "海外节点",
        base_url: "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main",
    },
];

const SENSEVOICE_FILES: &[ModelFileSpec] = &[
    ModelFileSpec {
        name: "tokens.txt",
        approx_bytes: 315_000,
        min_valid_bytes: 50_000,
    },
    ModelFileSpec {
        name: "model.int8.onnx",
        approx_bytes: 239_000_000,
        min_valid_bytes: 150_000_000,
    },
];

const ASR_MIRRORS: &[MirrorHost] = &[
    MirrorHost {
        label: "国内高速节点",
        base_url: "https://modelscope.cn/models/Qwen/Qwen3-ASR-0.6B/resolve/master",
    },
    MirrorHost {
        label: "备用镜像节点",
        base_url: "https://hf-mirror.com/Qwen/Qwen3-ASR-0.6B/resolve/main",
    },
    MirrorHost {
        label: "海外节点",
        base_url: "https://huggingface.co/Qwen/Qwen3-ASR-0.6B/resolve/main",
    },
];

const TTS_MIRRORS: &[MirrorHost] = &[
    MirrorHost {
        label: "国内高速节点",
        base_url: "https://modelscope.cn/models/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/master",
    },
    MirrorHost {
        label: "备用镜像节点",
        base_url: "https://hf-mirror.com/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit/resolve/main",
    },
    MirrorHost {
        label: "海外节点",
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
    pub asr_fast: VoiceModelState,
    pub asr: VoiceModelState,
    pub tts: VoiceModelState,
    pub recording: bool,
    pub speaking: bool,
    pub voices: Vec<VoicePresetOption>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModelArgs {
    pub model: String, // "asr_fast" | "asr" | "tts"
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSpeakArgs {
    pub text: String,
    pub voice: Option<String>,
    pub instruct: Option<String>,
    pub allow_system_fallback: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeResult {
    pub ok: bool,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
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

struct WarmTtsDaemon {
    child: Child,
    stdin: Arc<Mutex<ChildStdin>>,
}

struct WarmAsrDaemon {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

/// Monotonic audio generation router that prevents cross-talk between turns AND ensures
/// post-barge-in standalone `speak()` / new turns ALWAYS allocate an `audio_gen > barged_gen`.
struct TtsTurnRouter {
    last_js_turn: u64,
    cancelled_js_turn_floor: u64,
    active_audio_gen: u64,
    next_audio_gen: u64,
}

impl TtsTurnRouter {
    fn new() -> Self {
        Self {
            last_js_turn: 0,
            cancelled_js_turn_floor: 0,
            active_audio_gen: 0,
            next_audio_gen: 1,
        }
    }

    /// Maps an incoming JS streaming `turn_gen` to a native CoreAudio `audio_gen`.
    /// Returns `None` if the JS turn is stale or was already barged-in on the mic thread.
    fn resolve_js_turn(&mut self, js_turn: u64, barged_gen: u64) -> Option<(u64, bool)> {
        if js_turn == 0 || js_turn <= self.cancelled_js_turn_floor || js_turn < self.last_js_turn {
            return None;
        }
        if js_turn == self.last_js_turn && self.active_audio_gen > 0 {
            if self.active_audio_gen <= barged_gen {
                // This exact turn was already barged-in on the real-time mic thread:
                // drop any remaining late clauses of this turn to prevent cross-talk.
                self.cancelled_js_turn_floor = self.cancelled_js_turn_floor.max(js_turn);
                self.active_audio_gen = 0;
                return None;
            }
            return Some((self.active_audio_gen, false));
        }
        let fresh = self.next_audio_gen.max(barged_gen.saturating_add(1)).max(1);
        self.next_audio_gen = fresh.saturating_add(1);
        self.last_js_turn = js_turn;
        self.active_audio_gen = fresh;
        Some((fresh, true))
    }

    /// Allocates a strictly fresh `audio_gen` for standalone `speak()` (auditions, announcements),
    /// fencing any earlier JS turn so late clauses can never cut in.
    fn alloc_standalone(&mut self, barged_gen: u64) -> u64 {
        self.cancelled_js_turn_floor = self.cancelled_js_turn_floor.max(self.last_js_turn);
        let fresh = self.next_audio_gen.max(barged_gen.saturating_add(1)).max(1);
        self.next_audio_gen = fresh.saturating_add(1);
        self.active_audio_gen = fresh;
        fresh
    }

    fn cancel_active(&mut self) {
        self.cancelled_js_turn_floor = self.cancelled_js_turn_floor.max(self.last_js_turn);
        self.active_audio_gen = 0;
    }
}

static DOWNLOADS: OnceLock<Mutex<HashMap<String, ActiveDownload>>> = OnceLock::new();
static SPEAKING_CHILD: OnceLock<Mutex<Option<(Child, PathBuf)>>> = OnceLock::new();
static TTS_DAEMON: OnceLock<Mutex<Option<WarmTtsDaemon>>> = OnceLock::new();
static ASR_DAEMON: OnceLock<Mutex<Option<WarmAsrDaemon>>> = OnceLock::new();
static SENSEVOICE_DAEMON: OnceLock<Mutex<Option<WarmAsrDaemon>>> = OnceLock::new();
static TTS_CANCEL_STDIN: OnceLock<Mutex<Option<Arc<Mutex<ChildStdin>>>>> = OnceLock::new();
static TTS_TURN_ROUTER: OnceLock<Mutex<TtsTurnRouter>> = OnceLock::new();
static TTS_PREWARM_STARTED: AtomicBool = AtomicBool::new(false);
static ASR_PREWARM_STARTED: AtomicBool = AtomicBool::new(false);
static SENSEVOICE_PREWARM_STARTED: AtomicBool = AtomicBool::new(false);
static SPEAK_GEN: AtomicU64 = AtomicU64::new(0);
static TTS_REQ_SEQ: AtomicU64 = AtomicU64::new(0);
static CURRENT_TTS_TURN: AtomicU64 = AtomicU64::new(0);
static TTS_SYNTH_IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);
static TTS_SYNTH_UPDATED_MS: AtomicU64 = AtomicU64::new(0);
static SYSTEM_SAY_ACTIVE: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
static EXTRACTED_BINARIES: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();

fn tts_turn_router() -> &'static Mutex<TtsTurnRouter> {
    TTS_TURN_ROUTER.get_or_init(|| Mutex::new(TtsTurnRouter::new()))
}

fn dec_tts_synth_in_flight() {
    let mut cur = TTS_SYNTH_IN_FLIGHT.load(Ordering::SeqCst);
    while cur > 0 {
        match TTS_SYNTH_IN_FLIGHT.compare_exchange_weak(
            cur,
            cur - 1,
            Ordering::SeqCst,
            Ordering::SeqCst,
        ) {
            Ok(_) => break,
            Err(next) => cur = next,
        }
    }
}

fn downloads_map() -> &'static Mutex<HashMap<String, ActiveDownload>> {
    DOWNLOADS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn speaking_slot() -> &'static Mutex<Option<(Child, PathBuf)>> {
    SPEAKING_CHILD.get_or_init(|| Mutex::new(None))
}

fn tts_daemon_slot() -> &'static Mutex<Option<WarmTtsDaemon>> {
    TTS_DAEMON.get_or_init(|| Mutex::new(None))
}

fn asr_daemon_slot() -> &'static Mutex<Option<WarmAsrDaemon>> {
    ASR_DAEMON.get_or_init(|| Mutex::new(None))
}

fn sensevoice_daemon_slot() -> &'static Mutex<Option<WarmAsrDaemon>> {
    SENSEVOICE_DAEMON.get_or_init(|| Mutex::new(None))
}

fn tts_cancel_stdin_slot() -> &'static Mutex<Option<Arc<Mutex<ChildStdin>>>> {
    TTS_CANCEL_STDIN.get_or_init(|| Mutex::new(None))
}

fn voice_metadata(raw_key: &str) -> (String, String, String) {
    match raw_key.trim().to_ascii_lowercase().as_str() {
        "vivian" => ("Vivian".into(), "Vivian".into(), "明亮普通话 · 女声".into()),
        "serena" => ("Serena".into(), "Serena".into(), "温柔普通话 · 女声".into()),
        "uncle_fu" => ("Uncle_Fu".into(), "Uncle Fu".into(), "沉稳普通话 · 男声".into()),
        "dylan" => ("Dylan".into(), "Dylan".into(), "北京话 · 男声".into()),
        "eric" => ("Eric".into(), "Eric".into(), "成都四川话 · 男声".into()),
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

fn sensevoice_venv_marker() -> PathBuf {
    tts_venv_dir().join(".sensevoice_ready")
}

fn model_dir(which: &str) -> Result<PathBuf, String> {
    let sub = match which {
        "asr_fast" => "models/sensevoice-small-int8",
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
        "asr_fast" => Ok(("极速语音识别", SENSEVOICE_FILES, SENSEVOICE_MIRRORS)),
        "asr" => Ok(("多语言高精度识别", ASR_FILES, ASR_MIRRORS)),
        "tts" => Ok(("语音播报", TTS_FILES, TTS_MIRRORS)),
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
    if which == "asr_fast" {
        return tts_venv_python().exists() && sensevoice_venv_marker().exists();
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

fn now_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn is_tts_in_flight() -> bool {
    if SYSTEM_SAY_ACTIVE.load(Ordering::Relaxed) {
        return true;
    }
    let count = TTS_SYNTH_IN_FLIGHT.load(Ordering::Relaxed);
    if count == 0 {
        return false;
    }
    // Watchdog: if TTS synthesis has neither emitted audio nor completed for >18s,
    // recover automatically instead of wedging UI state on "说话中…" forever.
    let updated = TTS_SYNTH_UPDATED_MS.load(Ordering::Relaxed);
    if updated > 0 && now_epoch_ms().saturating_sub(updated) > 18_000 {
        TTS_SYNTH_IN_FLIGHT.store(0, Ordering::SeqCst);
        return false;
    }
    true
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
    afplay_active
        || SYSTEM_SAY_ACTIVE.load(Ordering::Relaxed)
        || TTS_SYNTH_IN_FLIGHT.load(Ordering::Relaxed) > 0
        || crate::audio_native::stream_audio_is_active()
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

pub fn prewarm_asr_async() {
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) || !is_model_ready("asr") {
            return;
        }
        if ASR_PREWARM_STARTED
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        std::thread::spawn(|| {
            if let Ok(mut slot) = asr_daemon_slot().lock() {
                let _ = ensure_warm_asr_daemon(&mut slot);
            }
        });
    }
}

pub fn prewarm_sensevoice_async() {
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) || !is_model_ready("asr_fast") {
            return;
        }
        if SENSEVOICE_PREWARM_STARTED
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        std::thread::spawn(|| {
            if let Ok(mut slot) = sensevoice_daemon_slot().lock() {
                let _ = ensure_warm_sensevoice_daemon(&mut slot);
            }
        });
    }
}

pub fn prewarm_voice_engines_async() {
    prewarm_sensevoice_async();
    prewarm_asr_async();
    prewarm_tts_async();
}

pub fn get_status() -> VoiceStatusResult {
    let recording = false;
    let speaking = refresh_speaking_state();
    let asr_fast = model_state("asr_fast");
    let asr = model_state("asr");
    let tts = model_state("tts");
    if asr_fast.status == "ready" {
        prewarm_sensevoice_async();
    }
    if asr.status == "ready" {
        prewarm_asr_async();
    }
    if tts.status == "ready" {
        prewarm_tts_async();
    }
    VoiceStatusResult {
        asr_fast,
        asr,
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

fn ensure_sensevoice_script() -> Result<PathBuf, String> {
    let base = app_support_dir();
    fs::create_dir_all(&base).map_err(|e| format!("create helper dir failed: {e}"))?;
    let script_path = base.join("halo_sensevoice_asr.py");
    let needs_write = match fs::read_to_string(&script_path) {
        Ok(existing) => existing != SENSEVOICE_ASR_SCRIPT,
        Err(_) => true,
    };
    if needs_write {
        fs::write(&script_path, SENSEVOICE_ASR_SCRIPT)
            .map_err(|e| format!("write halo_sensevoice_asr.py failed: {e}"))?;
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
                let mut cmd = Command::new("/usr/bin/curl");
                crate::network::apply_to_curl(&mut cmd);
                let out = cmd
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
                let mut cmd = Command::new("/usr/bin/curl");
                crate::network::apply_to_curl(&mut cmd);
                let out = cmd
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
    let mut cmd = Command::new("/usr/bin/curl");
    crate::network::apply_to_curl(&mut cmd);
    let out = cmd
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

fn setup_tts_mlx_runtime(which: &str, cancel: &Arc<AtomicBool>) -> Result<(), String> {
    if tts_venv_python().exists() && tts_venv_marker().exists() {
        return Ok(());
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("已取消下载".to_string());
    }

    let (pypi_label, pypi_url) = select_fastest_pypi_mirror();
    let is_china_mirror = pypi_url.contains("aliyun") || pypi_url.contains("tsinghua");

    if let Ok(mut map) = downloads_map().lock()
        && let Some(dl) = map.get_mut(which)
    {
        dl.source_label = pypi_label.to_string();
        dl.speed_bytes_per_sec = 0;
        dl.current_file = "正在准备本地语音运行环境…".to_string();
    }

    let venv = tts_venv_dir();
    let uv = find_executable(&[
        "~/.local/bin/uv",
        "/opt/homebrew/bin/uv",
        "/usr/local/bin/uv",
    ]);
    let local_py = find_executable(&[
        "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3",
        "/opt/homebrew/opt/python@3.12/bin/python3.12",
        "/Library/Frameworks/Python.framework/Versions/3.11/bin/python3",
        "/Library/Frameworks/Python.framework/Versions/3.13/bin/python3",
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
            .map_err(|e| format!("准备本地语音环境失败: {e}"))?;
        if !st_venv.success() {
            return Err("准备本地语音环境失败".to_string());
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
            .map_err(|e| format!("安装语音组件失败: {e}"))?;
        if !st_pip.status.success() {
            // Fallback to official PyPI if mirror missed a brand-new wheel
            let st_retry = Command::new(&uv_bin)
                .args(["pip", "install", "--python"])
                .arg(tts_venv_python())
                .args(["mlx-audio", "soundfile", "numpy"])
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .output()
                .map_err(|e| format!("安装语音组件失败: {e}"))?;
            if !st_retry.status.success() {
                let err = String::from_utf8_lossy(&st_retry.stderr);
                return Err(format!(
                    "安装语音组件失败: {}",
                    err.lines().last().unwrap_or("unknown").trim()
                ));
            }
        }
    } else {
        let py = local_py
            .ok_or_else(|| "未检测到本地语音运行环境，请重试或联系支持".to_string())?;

        let st_venv = Command::new(&py)
            .args(["-m", "venv"])
            .arg(&venv)
            .status()
            .map_err(|e| format!("准备本地语音环境失败: {e}"))?;
        if !st_venv.success() {
            return Err("准备本地语音环境失败".to_string());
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
            .map_err(|e| format!("安装语音组件失败: {e}"))?;
        if !st_pip.status.success() {
            let err = String::from_utf8_lossy(&st_pip.stderr);
            return Err(format!(
                "安装语音组件失败: {}",
                err.lines().last().unwrap_or("unknown").trim()
            ));
        }
    }

    fs::write(tts_venv_marker(), "ok").map_err(|e| format!("保存语音环境状态失败: {e}"))?;
    Ok(())
}

fn setup_sensevoice_runtime(which: &str, cancel: &Arc<AtomicBool>) -> Result<(), String> {
    if tts_venv_python().exists() && sensevoice_venv_marker().exists() {
        return Ok(());
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("已取消下载".to_string());
    }

    let (pypi_label, pypi_url) = select_fastest_pypi_mirror();
    let is_china_mirror = pypi_url.contains("aliyun") || pypi_url.contains("tsinghua");

    if let Ok(mut map) = downloads_map().lock()
        && let Some(dl) = map.get_mut(which)
    {
        dl.source_label = pypi_label.to_string();
        dl.speed_bytes_per_sec = 0;
        dl.current_file = "正在准备极速识别引擎…".to_string();
    }

    let venv = tts_venv_dir();
    let uv = find_executable(&[
        "~/.local/bin/uv",
        "/opt/homebrew/bin/uv",
        "/usr/local/bin/uv",
    ]);
    let local_py = find_executable(&[
        "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3",
        "/opt/homebrew/opt/python@3.12/bin/python3.12",
        "/Library/Frameworks/Python.framework/Versions/3.11/bin/python3",
        "/Library/Frameworks/Python.framework/Versions/3.13/bin/python3",
    ]);

    if let Some(uv_bin) = uv {
        if !tts_venv_python().exists() {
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
            let st_venv = venv_cmd
                .arg(&venv)
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .status()
                .map_err(|e| format!("准备本地识别环境失败: {e}"))?;
            if !st_venv.success() {
                return Err("准备本地识别环境失败".to_string());
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }
        let st_pip = Command::new(&uv_bin)
            .args(["pip", "install", "--python"])
            .arg(tts_venv_python())
            .args(["--index-url", pypi_url, "sherpa-onnx", "numpy"])
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("安装 SenseVoice 组件失败: {e}"))?;
        if !st_pip.status.success() {
            let st_retry = Command::new(&uv_bin)
                .args(["pip", "install", "--python"])
                .arg(tts_venv_python())
                .args(["sherpa-onnx", "numpy"])
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .output()
                .map_err(|e| format!("安装 SenseVoice 组件失败: {e}"))?;
            if !st_retry.status.success() {
                let err = String::from_utf8_lossy(&st_retry.stderr);
                return Err(format!(
                    "安装 SenseVoice 组件失败: {}",
                    err.lines().last().unwrap_or("unknown").trim()
                ));
            }
        }
    } else {
        if !tts_venv_python().exists() {
            let py = local_py
                .ok_or_else(|| "未检测到本地 Python 运行环境，请重试或使用 Qwen3-ASR 识别".to_string())?;
            let st_venv = Command::new(&py)
                .args(["-m", "venv"])
                .arg(&venv)
                .status()
                .map_err(|e| format!("准备本地识别环境失败: {e}"))?;
            if !st_venv.success() {
                return Err("准备本地识别环境失败".to_string());
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }
        let st_pip = Command::new(tts_venv_python())
            .args(["-m", "pip", "install", "--quiet", "-i", pypi_url, "sherpa-onnx", "numpy"])
            .output()
            .map_err(|e| format!("安装 SenseVoice 组件失败: {e}"))?;
        if !st_pip.status.success() {
            let err = String::from_utf8_lossy(&st_pip.stderr);
            return Err(format!(
                "安装 SenseVoice 组件失败: {}",
                err.lines().last().unwrap_or("unknown").trim()
            ));
        }
    }

    fs::write(sensevoice_venv_marker(), "ok")
        .map_err(|e| format!("保存极速识别环境状态失败: {e}"))?;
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
                crate::network::apply_to_curl(&mut cmd);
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

    let mut cmd = Command::new("/usr/bin/curl");
    crate::network::apply_to_curl(&mut cmd);
    let mut child = cmd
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
    if which != "asr_fast" && which != "asr" && which != "tts" {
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
        // Race ModelScope (China), HF-Mirror, and HuggingFace (Global) in parallel using the primary weight file
        let probe_file = specs
            .iter()
            .max_by_key(|s| s.approx_bytes)
            .map(|s| s.name)
            .unwrap_or("model.safetensors");
        let ranked = rank_mirrors_by_speed(mirrors, probe_file);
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
            if let Err(err) = download_file_accelerated(
                &which_owned,
                &dir,
                spec,
                &ranked,
                prior,
                total,
                &cancel,
            ) {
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
            if let Err(err) = setup_tts_mlx_runtime(&which_owned, &cancel) {
                failed = Some(err);
            }
        } else if failed.is_none() && which_owned == "asr_fast" {
            if let Err(err) = setup_sensevoice_runtime(&which_owned, &cancel) {
                failed = Some(err);
            }
        }

        if let Ok(mut map) = downloads_map().lock()
            && let Some(dl) = map.get_mut(&which_owned)
        {
            dl.running = false;
            dl.speed_bytes_per_sec = 0;
            if cancel.load(Ordering::Relaxed) {
                dl.error = None;
            } else {
                dl.error = failed;
                if dl.error.is_none() {
                    dl.downloaded_bytes = total;
                }
            }
        }
        if which_owned == "tts" && is_model_ready("tts") {
            TTS_PREWARM_STARTED.store(false, Ordering::SeqCst);
            prewarm_tts_async();
        } else if which_owned == "asr_fast" && is_model_ready("asr_fast") {
            SENSEVOICE_PREWARM_STARTED.store(false, Ordering::SeqCst);
            prewarm_sensevoice_async();
        } else if which_owned == "asr" && is_model_ready("asr") {
            ASR_PREWARM_STARTED.store(false, Ordering::SeqCst);
            prewarm_asr_async();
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

fn shutdown_asr_daemon() {
    ASR_PREWARM_STARTED.store(false, Ordering::SeqCst);
    if let Ok(mut slot) = asr_daemon_slot().lock()
        && let Some(mut d) = slot.take()
    {
        let _ = d.stdin.write_all(b"QUIT\n");
        let _ = d.stdin.flush();
        let _ = d.child.kill();
        let _ = d.child.wait();
    }
}

fn shutdown_sensevoice_daemon() {
    SENSEVOICE_PREWARM_STARTED.store(false, Ordering::SeqCst);
    if let Ok(mut slot) = sensevoice_daemon_slot().lock()
        && let Some(mut d) = slot.take()
    {
        let _ = d.stdin.write_all(b"QUIT\n");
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
    } else if which == "asr" {
        shutdown_asr_daemon();
    } else if which == "asr_fast" {
        shutdown_sensevoice_daemon();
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

#[cfg(target_os = "macos")]
fn detect_asr_pcore_threads() -> usize {
    static PCORE_THREADS: OnceLock<usize> = OnceLock::new();
    *PCORE_THREADS.get_or_init(|| {
        // Pin Qwen3-ASR's synchronous barrier thread pool strictly to Apple Silicon Performance cores
        // (`hw.perflevel0.physicalcpu`), avoiding 2-3x barrier stalls caused by slow Efficiency cores
        // whenever Metal TTS, Chrome, or screen recording is active.
        if let Ok(out) = Command::new("/usr/sbin/sysctl")
            .args(["-n", "hw.perflevel0.physicalcpu"])
            .output()
            && out.status.success()
            && let Ok(parsed) = String::from_utf8_lossy(&out.stdout).trim().parse::<usize>()
            && parsed >= 2
        {
            return parsed.clamp(2, 8);
        }
        std::thread::available_parallelism()
            .map(|n| n.get().saturating_sub(2).clamp(2, 6))
            .unwrap_or(4)
    })
}

/// Trims leading/trailing dead silence from 16 kHz mono PCM16 while preserving a generous 140ms
/// breath margin on both ends so first/last phonemes are never clipped.
pub fn trim_pcm16_silence(pcm_16k: &[u8], sample_rate: u32) -> Vec<u8> {
    let total_samples = pcm_16k.len() / 2;
    let sr = sample_rate.max(8_000) as usize;
    let frame_samples = (sr / 50).max(160); // 20ms frame
    if total_samples <= frame_samples * 12 {
        return pcm_16k.to_vec();
    }
    // ~-42 dBFS RMS threshold: safely below whispered speech, above room noise floor
    const SILENCE_RMS_THRESHOLD: f64 = 240.0;
    let total_frames = total_samples / frame_samples;
    let mut first_active: Option<usize> = None;
    let mut last_active: Option<usize> = None;

    for f in 0..total_frames {
        let start = f * frame_samples;
        let end = (start + frame_samples).min(total_samples);
        let mut sum_sq: f64 = 0.0;
        for s in start..end {
            let v = i16::from_le_bytes([pcm_16k[s * 2], pcm_16k[s * 2 + 1]]) as f64;
            sum_sq += v * v;
        }
        let rms = (sum_sq / ((end - start).max(1) as f64)).sqrt();
        if rms >= SILENCE_RMS_THRESHOLD {
            if first_active.is_none() {
                first_active = Some(f);
            }
            last_active = Some(f);
        }
    }

    let (Some(first_f), Some(last_f)) = (first_active, last_active) else {
        return pcm_16k.to_vec();
    };
    let margin_frames = 7; // 140ms breath margin
    let start_sample = first_f.saturating_sub(margin_frames) * frame_samples;
    let end_sample = ((last_f + 1 + margin_frames) * frame_samples).min(total_samples);
    if start_sample == 0 && end_sample >= total_samples {
        return pcm_16k.to_vec();
    }
    pcm_16k[start_sample * 2..end_sample * 2].to_vec()
}

#[cfg(target_os = "macos")]
fn ensure_warm_asr_daemon(slot: &mut Option<WarmAsrDaemon>) -> Result<&mut WarmAsrDaemon, String> {
    let alive = slot
        .as_mut()
        .is_some_and(|d| matches!(d.child.try_wait(), Ok(None)));
    if !alive {
        *slot = None;
    }
    if slot.is_none() {
        let asr_bin = ensure_embedded_binary("halo-qwen-asr", QWEN_ASR_BYTES)?;
        let asr_dir = model_dir("asr")?;
        if !is_model_ready("asr") {
            return Err("请先在「软件设置 → 语音」中下载语音识别包".to_string());
        }
        let asr_threads = detect_asr_pcore_threads();

        let mut child = Command::new(&asr_bin)
            .arg("-d")
            .arg(&asr_dir)
            .arg("-t")
            .arg(asr_threads.to_string())
            .arg("--skip-silence")
            .arg("--daemon")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("启动 Qwen3-ASR 常驻进程失败: {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法连接 Qwen3-ASR stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法连接 Qwen3-ASR stdout".to_string())?;
        let mut reader = BufReader::new(stdout);
        let mut ready_line = String::new();
        reader
            .read_line(&mut ready_line)
            .map_err(|e| format!("等待 Qwen3-ASR 加载失败: {e}"))?;
        let parsed: serde_json::Value =
            serde_json::from_str(ready_line.trim()).unwrap_or_default();
        if parsed.get("ready").and_then(|v| v.as_bool()) != Some(true) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Qwen3-ASR 模型加载失败".to_string());
        }

        *slot = Some(WarmAsrDaemon {
            child,
            stdin,
            stdout: reader,
        });
    }
    Ok(slot.as_mut().unwrap())
}

fn resample_pcm16_to_16k(pcm_bytes: &[u8], src_sr: u32) -> Vec<u8> {
    if src_sr == 16_000 || pcm_bytes.len() < 4 {
        return pcm_bytes.to_vec();
    }
    let samples: Vec<i16> = pcm_bytes
        .chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]))
        .collect();
    if samples.is_empty() {
        return Vec::new();
    }
    let ratio = src_sr as f64 / 16_000.0;
    let out_len = ((samples.len() as f64) / ratio).round().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len * 2);
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let idx = (pos.floor() as usize).min(samples.len() - 1);
        let next = (idx + 1).min(samples.len() - 1);
        let frac = pos - idx as f64;
        let v = (samples[idx] as f64 * (1.0 - frac) + samples[next] as f64 * frac)
            .round()
            .clamp(-32768.0, 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

#[cfg(target_os = "macos")]
fn ensure_warm_sensevoice_daemon(
    slot: &mut Option<WarmAsrDaemon>,
) -> Result<&mut WarmAsrDaemon, String> {
    let alive = slot
        .as_mut()
        .is_some_and(|d| matches!(d.child.try_wait(), Ok(None)));
    if !alive {
        *slot = None;
    }
    if slot.is_none() {
        let py = tts_venv_python();
        if !py.exists() || !sensevoice_venv_marker().exists() {
            return Err("极速语音识别环境未就绪，请先下载 SenseVoice 离线包".to_string());
        }
        let dir = model_dir("asr_fast")?;
        if !is_model_ready("asr_fast") {
            return Err("请先下载极速语音识别包（SenseVoice-Small）".to_string());
        }
        let script = ensure_sensevoice_script()?;
        let threads = detect_asr_pcore_threads().min(4);
        let mut child = Command::new(&py)
            .arg(&script)
            .arg(&dir)
            .arg(threads.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("启动 SenseVoice 常驻进程失败: {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法连接 SenseVoice stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法连接 SenseVoice stdout".to_string())?;
        let mut reader = BufReader::new(stdout);
        let mut ready_line = String::new();
        reader
            .read_line(&mut ready_line)
            .map_err(|e| format!("等待 SenseVoice 加载失败: {e}"))?;
        if ready_line.trim() != "READY" {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("SenseVoice 加载失败: {}", ready_line.trim()));
        }
        *slot = Some(WarmAsrDaemon {
            child,
            stdin,
            stdout: reader,
        });
    }
    Ok(slot.as_mut().unwrap())
}

#[cfg(target_os = "macos")]
fn run_pcm_on_daemon(
    slot: &mut Option<WarmAsrDaemon>,
    pcm_16k: &[u8],
    ensure_fn: fn(&mut Option<WarmAsrDaemon>) -> Result<&mut WarmAsrDaemon, String>,
    engine_label: &str,
) -> Result<TranscribeResult, String> {
    for attempt in 0..2 {
        let daemon = ensure_fn(slot)?;
        let header = format!("PCM {}\n", pcm_16k.len());
        let write_ok = daemon
            .stdin
            .write_all(header.as_bytes())
            .and_then(|_| daemon.stdin.write_all(pcm_16k))
            .and_then(|_| daemon.stdin.flush());
        if write_ok.is_err() {
            *slot = None;
            if attempt == 0 {
                continue;
            }
            return Err(format!("发送音频到 {engine_label} 失败"));
        }

        let mut resp_line = String::new();
        match daemon.stdout.read_line(&mut resp_line) {
            Ok(0) | Err(_) => {
                *slot = None;
                if attempt == 0 {
                    continue;
                }
                return Err(format!("读取 {engine_label} 识别结果失败"));
            }
            Ok(_) => {
                let parsed: serde_json::Value =
                    serde_json::from_str(resp_line.trim()).unwrap_or_default();
                if parsed.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                    let text = parsed
                        .get("text")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    return Ok(TranscribeResult {
                        ok: true,
                        text,
                        engine: Some(engine_label.to_string()),
                    });
                }
                let err = parsed
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("语音识别失败");
                return Err(err.to_string());
            }
        }
    }
    Err(format!("{engine_label} 识别失败"))
}

pub fn transcribe_pcm_base64(
    base64_pcm: &str,
    sample_rate: u32,
    preferred_engine: Option<&str>,
) -> Result<TranscribeResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (base64_pcm, sample_rate, preferred_engine);
        return Err("本地语音识别仅支持 macOS".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        let raw_bytes = base64::engine::general_purpose::STANDARD
            .decode(base64_pcm.trim())
            .map_err(|e| format!("PCM base64 解码失败: {e}"))?;
        let resampled_16k = resample_pcm16_to_16k(&raw_bytes, sample_rate.clamp(8_000, 48_000));
        let pcm_16k = trim_pcm16_silence(&resampled_16k, 16_000);
        if pcm_16k.len() < 320 {
            return Ok(TranscribeResult {
                ok: true,
                text: String::new(),
                engine: None,
            });
        }

        let pref = preferred_engine.unwrap_or("auto").trim().to_ascii_lowercase();
        let sv_ready = is_model_ready("asr_fast");
        let qwen_ready = is_model_ready("asr");

        let use_sensevoice = match pref.as_str() {
            "qwen" => !qwen_ready && sv_ready,
            "sensevoice" => sv_ready,
            _ => sv_ready,
        };

        if use_sensevoice {
            let mut slot = sensevoice_daemon_slot()
                .lock()
                .map_err(|_| "sensevoice daemon lock poisoned".to_string())?;
            return run_pcm_on_daemon(&mut slot, &pcm_16k, ensure_warm_sensevoice_daemon, "sensevoice");
        }

        if qwen_ready {
            let mut slot = asr_daemon_slot()
                .lock()
                .map_err(|_| "asr daemon lock poisoned".to_string())?;
            return run_pcm_on_daemon(&mut slot, &pcm_16k, ensure_warm_asr_daemon, "qwen");
        }

        Err("请先在「软件设置 → 语音」下载极速语音识别包（SenseVoice 228MB）或 Qwen3-ASR 识别包".to_string())
    }
}

/// Non-blocking barge-in cancellation safe to invoke directly from the real-time CoreAudio
/// microphone callback thread: immediately fences the active TTS turn and dispatches a turn-scoped
/// cancel command to the MLX daemon on a short-lived background thread without waiting for JS polling.
pub fn cancel_tts_synthesis_nonblocking() {
    let cancelled_turn = CURRENT_TTS_TURN.swap(0, Ordering::SeqCst);
    TTS_SYNTH_IN_FLIGHT.store(0, Ordering::SeqCst);
    TTS_SYNTH_UPDATED_MS.store(0, Ordering::Relaxed);
    if let Ok(mut router) = tts_turn_router().try_lock() {
        router.cancel_active();
    }
    if cancelled_turn == 0 {
        return;
    }
    if let Ok(cancel_slot) = tts_cancel_stdin_slot().try_lock()
        && let Some(stdin_arc) = cancel_slot.as_ref().cloned()
    {
        let payload = format!("{{\"cmd\":\"cancel\",\"turnId\":{cancelled_turn}}}\n");
        std::thread::spawn(move || {
            if let Ok(mut stdin) = stdin_arc.lock() {
                let _ = stdin.write_all(payload.as_bytes());
                let _ = stdin.flush();
            }
        });
    }
}

pub fn stop_speaking() {
    SPEAK_GEN.fetch_add(1, Ordering::SeqCst);
    let cancelled_turn = CURRENT_TTS_TURN.swap(0, Ordering::SeqCst);
    TTS_SYNTH_IN_FLIGHT.store(0, Ordering::SeqCst);
    TTS_SYNTH_UPDATED_MS.store(0, Ordering::Relaxed);
    SYSTEM_SAY_ACTIVE.store(false, Ordering::SeqCst);
    if let Ok(mut router) = tts_turn_router().lock() {
        router.cancel_active();
    }
    stream_audio_stop();

    if let Ok(cancel_slot) = tts_cancel_stdin_slot().lock()
        && let Some(stdin_arc) = cancel_slot.as_ref()
        && let Ok(mut stdin) = stdin_arc.lock()
    {
        let payload = if cancelled_turn > 0 {
            format!("{{\"cmd\":\"cancel\",\"turnId\":{cancelled_turn}}}\n")
        } else {
            "{\"cmd\":\"cancel\"}\n".to_string()
        };
        let _ = stdin.write_all(payload.as_bytes());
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
            return Err("本地语音播报环境未就绪，请重新下载语音播报包".to_string());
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

        // Persistent background stdout reader thread: dispatches streamed PCM16 chunks
        // into CoreAudio (`stream_audio_play_base64_with_gen`) for the active `turnId`.
        std::thread::spawn(move || {
            let mut resp_line = String::new();
            loop {
                resp_line.clear();
                match reader.read_line(&mut resp_line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let parsed: serde_json::Value =
                            serde_json::from_str(resp_line.trim()).unwrap_or_default();
                        let turn_id = parsed
                            .get("turnId")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0);
                        let is_done = parsed.get("done").and_then(|v| v.as_bool()) == Some(true)
                            || parsed.get("ok").and_then(|v| v.as_bool()) == Some(false);
                        let active_turn = CURRENT_TTS_TURN.load(Ordering::SeqCst);
                        if turn_id == 0 {
                            if is_done {
                                dec_tts_synth_in_flight();
                            }
                            continue;
                        }
                        if turn_id != active_turn {
                            continue;
                        }
                        if let Some(chunk_b64) = parsed.get("chunk").and_then(|v| v.as_str()) {
                            if !chunk_b64.is_empty() {
                                TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
                                let sr = parsed
                                    .get("sampleRate")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(24_000) as u32;
                                let _ = stream_audio_play_with_gen(chunk_b64, sr, turn_id);
                            }
                            continue;
                        }
                        if is_done {
                            dec_tts_synth_in_flight();
                        }
                    }
                }
            }
            TTS_SYNTH_IN_FLIGHT.store(0, Ordering::SeqCst);
        });

        *slot = Some(WarmTtsDaemon {
            child,
            stdin: stdin_arc,
        });
    }
    Ok(slot.as_mut().unwrap())
}

fn spawn_system_say_with_watcher(text: &str, my_gen: u64) -> Result<(), String> {
    let sentinel = PathBuf::from(format!("/nonexistent/halo_say_{my_gen}"));

    let child = Command::new("/usr/bin/say")
        .arg(text)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| {
            SYSTEM_SAY_ACTIVE.store(false, Ordering::SeqCst);
            format!("系统语音播报失败: {e}")
        })?;

    {
        let mut guard = speaking_slot()
            .lock()
            .map_err(|_| "speaking lock poisoned".to_string())?;
        *guard = Some((child, sentinel.clone()));
    }

    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(120));
            let still_playing = {
                if let Ok(mut guard) = speaking_slot().lock() {
                    if let Some((ref mut c, ref p)) = *guard {
                        if *p != sentinel {
                            false
                        } else {
                            match c.try_wait() {
                                Ok(Some(_)) | Err(_) => {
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
                if SPEAK_GEN.load(Ordering::SeqCst) == my_gen {
                    SYSTEM_SAY_ACTIVE.store(false, Ordering::SeqCst);
                }
                break;
            }
        }
    });

    Ok(())
}

fn dispatch_tts_enqueue_with_audio_gen(
    audio_gen: u64,
    is_new_turn: bool,
    already_claimed: bool,
    cleaned: &str,
    voice: Option<&str>,
    instruct: Option<&str>,
) -> Result<(), String> {
    if already_claimed {
        // Standalone `speak()` already claimed `CURRENT_TTS_TURN` & `TTS_SYNTH_IN_FLIGHT` synchronously;
        // verify it wasn't cancelled by `stop_speaking()` before this worker thread started.
        if CURRENT_TTS_TURN.load(Ordering::SeqCst) != audio_gen {
            return Ok(());
        }
    } else if is_new_turn {
        let prev = CURRENT_TTS_TURN.swap(audio_gen, Ordering::SeqCst);
        if prev != 0 && prev != audio_gen {
            stream_audio_stop();
        }
        TTS_SYNTH_IN_FLIGHT.store(1, Ordering::SeqCst);
        TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
    } else {
        CURRENT_TTS_TURN.store(audio_gen, Ordering::SeqCst);
        TTS_SYNTH_IN_FLIGHT.fetch_add(1, Ordering::SeqCst);
        TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
    }

    let speaker = {
        let s = voice.unwrap_or("Vivian").trim();
        if s.is_empty() {
            "Vivian".to_string()
        } else {
            s.to_string()
        }
    };
    let req_id = TTS_REQ_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let instruct_owned = instruct.map(|s| s.to_string());

    for attempt in 0..2 {
        let mut slot = tts_daemon_slot().lock().map_err(|_| {
            dec_tts_synth_in_flight();
            "tts daemon lock poisoned".to_string()
        })?;
        let daemon = match ensure_warm_tts_daemon(&mut slot) {
            Ok(d) => d,
            Err(e) => {
                dec_tts_synth_in_flight();
                return Err(e);
            }
        };
        if CURRENT_TTS_TURN.load(Ordering::SeqCst) != audio_gen {
            dec_tts_synth_in_flight();
            return Ok(());
        }

        let req_json = serde_json::json!({
            "cmd": "enqueue",
            "reqId": req_id,
            "turnId": audio_gen,
            "text": cleaned,
            "voice": speaker,
            "stream": true,
            "instruct": instruct_owned,
        });
        let line = format!("{req_json}\n");
        let write_res = {
            let mut stdin = daemon.stdin.lock().map_err(|_| {
                dec_tts_synth_in_flight();
                "tts stdin lock poisoned".to_string()
            })?;
            stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush())
        };
        match write_res {
            Ok(()) => return Ok(()),
            Err(e) => {
                *slot = None;
                if let Ok(mut c) = tts_cancel_stdin_slot().lock() {
                    *c = None;
                }
                if attempt == 0 {
                    continue;
                }
                dec_tts_synth_in_flight();
                return Err(format!("发送流式语音请求失败: {e}"));
            }
        }
    }
    dec_tts_synth_in_flight();
    Err("发送流式语音请求失败".to_string())
}

pub fn tts_stream_enqueue(
    turn_gen: u64,
    text: &str,
    voice: Option<&str>,
    instruct: Option<&str>,
) -> Result<bool, String> {
    let cleaned = clean_text_for_speech(text);
    if cleaned.trim().is_empty() || turn_gen == 0 {
        return Ok(false);
    }
    if !is_model_ready("tts") {
        return Err("请先在「软件设置 → 语音」中下载语音播报包".to_string());
    }

    let barged = crate::audio_native::stream_audio_barged_turn_gen();
    let resolved = {
        let mut router = tts_turn_router()
            .lock()
            .map_err(|_| "tts turn router lock poisoned".to_string())?;
        router.resolve_js_turn(turn_gen, barged)
    };
    let Some((audio_gen, is_new_turn)) = resolved else {
        // Stale or already barged-in JS turn — report accepted=false so JS never displays a fake "正在说话…".
        return Ok(false);
    };

    dispatch_tts_enqueue_with_audio_gen(audio_gen, is_new_turn, false, &cleaned, voice, instruct)?;
    Ok(true)
}

pub fn speak(
    text: &str,
    voice: Option<&str>,
    instruct: Option<&str>,
    allow_system_fallback: bool,
) -> Result<(), String> {
    let cleaned_speech = clean_text_for_speech(text);
    if cleaned_speech.trim().is_empty() {
        return Ok(());
    }

    if !is_model_ready("tts") {
        if allow_system_fallback && cfg!(target_os = "macos") && !cfg!(test) {
            stop_speaking();
            let my_gen = SPEAK_GEN.fetch_add(1, Ordering::SeqCst) + 1;
            SYSTEM_SAY_ACTIVE.store(true, Ordering::SeqCst);
            return spawn_system_say_with_watcher(&cleaned_speech, my_gen);
        }
        return Err("请先在「软件设置 → 语音」中下载语音播报包".to_string());
    }

    stop_speaking();
    let barged = crate::audio_native::stream_audio_barged_turn_gen();
    let audio_gen = {
        let mut router = tts_turn_router()
            .lock()
            .map_err(|_| "tts turn router lock poisoned".to_string())?;
        router.alloc_standalone(barged)
    };
    // Mark active synchronously BEFORE spawning the synthesis thread so immediate
    // `voice_status()` polls from UI buttons never observe a false `speaking: false` gap.
    CURRENT_TTS_TURN.store(audio_gen, Ordering::SeqCst);
    TTS_SYNTH_IN_FLIGHT.store(1, Ordering::SeqCst);
    TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
    let voice_owned = voice.map(|s| s.to_string());
    let instruct_owned = instruct.map(|s| s.to_string());
    std::thread::spawn(move || {
        let _ = dispatch_tts_enqueue_with_audio_gen(
            audio_gen,
            true,
            true,
            &cleaned_speech,
            voice_owned.as_deref(),
            instruct_owned.as_deref(),
        );
    });
    Ok(())
}

/// Schedules a raw PCM16 LE mono base64 chunk tagged with a monotonic turn generation ID.
pub fn stream_audio_play_with_gen(
    base64_pcm: &str,
    sample_rate: u32,
    turn_gen: u64,
) -> Result<(), String> {
    crate::audio_native::stream_audio_play_base64_with_gen(base64_pcm, sample_rate, turn_gen)
}

/// Immediately flushes & pauses gapless Realtime audio output (<2ms Barge-in).
pub fn stream_audio_stop() {
    crate::audio_native::stream_audio_stop();
}

#[cfg(test)]
mod tests {
    use super::{get_status, model_specs, transcribe_pcm_base64, trim_pcm16_silence, TtsTurnRouter};

    #[test]
    fn asr_fast_model_specs_and_status_exposed() {
        let (_, specs, mirrors) = model_specs("asr_fast").expect("asr_fast specs exist");
        assert!(specs.iter().any(|f| f.name == "model.int8.onnx"));
        assert!(specs.iter().any(|f| f.name == "tokens.txt"));
        assert!(!mirrors.is_empty());
        let status = get_status();
        assert_eq!(status.asr_fast.id, "asr_fast");
        assert_eq!(status.asr.id, "asr");
        assert_eq!(status.tts.id, "tts");
        // Short PCM (< 200ms) returns empty without requiring any downloaded model
        let res = transcribe_pcm_base64("", 16_000, Some("sensevoice"))
            .expect("empty pcm should succeed with empty text");
        assert!(res.text.is_empty());
        assert_eq!(res.engine, None);
    }

    #[test]
    fn trim_pcm16_silence_strips_dead_air_while_preserving_breath_margins() {
        // Build 1.6s @ 16kHz PCM16: 600ms silence + 400ms speech (amplitude 2000) + 600ms silence
        let sr = 16_000usize;
        let sil_samples = sr * 600 / 1000;
        let speech_samples = sr * 400 / 1000;
        let mut pcm = Vec::with_capacity((sil_samples * 2 + speech_samples) * 2);
        for _ in 0..sil_samples {
            pcm.extend_from_slice(&0i16.to_le_bytes());
        }
        for i in 0..speech_samples {
            let v: i16 = if i % 2 == 0 { 2000 } else { -2000 };
            pcm.extend_from_slice(&v.to_le_bytes());
        }
        for _ in 0..sil_samples {
            pcm.extend_from_slice(&0i16.to_le_bytes());
        }
        let trimmed = trim_pcm16_silence(&pcm, 16_000);
        // Should trim significantly (< 900ms) while retaining >= 600ms (400ms speech + 2x140ms breath margins)
        let trimmed_ms = (trimmed.len() / 2) * 1000 / sr;
        assert!(trimmed_ms >= 600 && trimmed_ms <= 850, "trimmed_ms={trimmed_ms}");
    }

    #[test]
    fn tts_turn_router_prevents_crosstalk_and_never_silences_after_barge_in() {
        let mut r = TtsTurnRouter::new();
        // Turn 101 starts -> audio_gen 1
        assert_eq!(r.resolve_js_turn(101, 0), Some((1, true)));
        // Same turn clause 2 -> reuses audio_gen 1 (no cutoff)
        assert_eq!(r.resolve_js_turn(101, 0), Some((1, false)));
        // User barges in on audio_gen 1 -> late clause 3 of 101 must be dropped!
        assert_eq!(r.resolve_js_turn(101, 1), None);
        // Standalone speak() after barge-in must get audio_gen > 1 (never silenced!)
        let standalone = r.alloc_standalone(1);
        assert!(standalone > 1);
        // Stale turn 100 or 101 arriving late is still dropped
        assert_eq!(r.resolve_js_turn(100, standalone), None);
        assert_eq!(r.resolve_js_turn(101, standalone), None);
        // New turn 102 after barge-in at `standalone` gets strictly fresh audio_gen > standalone
        let (gen102, is_new) = r.resolve_js_turn(102, standalone).expect("turn 102 admitted");
        assert!(is_new);
        assert!(gen102 > standalone);
        // Second clause of turn 102 reuses gen102 seamlessly
        assert_eq!(r.resolve_js_turn(102, standalone), Some((gen102, false)));
        // Explicit cancel_active drops late clauses of 102, while admitting 103
        r.cancel_active();
        assert_eq!(r.resolve_js_turn(102, gen102), None);
        let (gen103, is_new_103) = r.resolve_js_turn(103, gen102).expect("turn 103 admitted");
        assert!(is_new_103);
        assert!(gen103 > gen102);
    }
}
