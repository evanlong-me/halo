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
use super::asr::{ensure_warm_asr_daemon, ensure_warm_sensevoice_daemon};
use super::tts::ensure_warm_tts_daemon;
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
pub(super) const QWEN_ASR_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/halo-qwen-asr"));

pub(super) const QWEN_TTS_SCRIPT: &str = include_str!("../../helper/halo_qwen_tts.py");
pub(super) const SENSEVOICE_ASR_SCRIPT: &str = include_str!("../../helper/halo_sensevoice_asr.py");

/// Number of concurrent HTTP Range streams for large weight files (>= 8 MB).
pub(super) const PARALLEL_CHUNKS: usize = 8;
pub(super) const CHUNKED_MIN_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Clone, Copy)]
pub(super) struct MirrorHost {
    pub(super) label: &'static str,
    pub(super) base_url: &'static str,
}

#[derive(Clone, Copy)]
pub(super) struct ModelFileSpec {
    pub(super) name: &'static str,
    pub(super) approx_bytes: u64,
    pub(super) min_valid_bytes: u64,
}

pub(super) const SENSEVOICE_MIRRORS: &[MirrorHost] = &[
    MirrorHost {
        label: "国内加速镜像",
        base_url: "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main",
    },
    MirrorHost {
        label: "海外节点",
        base_url: "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main",
    },
];

pub(super) const SENSEVOICE_FILES: &[ModelFileSpec] = &[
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

pub(super) const ASR_MIRRORS: &[MirrorHost] = &[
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

pub(super) const TTS_MIRRORS: &[MirrorHost] = &[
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

pub(super) const PYPI_MIRRORS: &[(&str, &str)] = &[
    ("阿里云镜像", "https://mirrors.aliyun.com/pypi/simple/"),
    ("清华 TUNA 镜像", "https://pypi.tuna.tsinghua.edu.cn/simple/"),
    ("PyPI 全球节点", "https://pypi.org/simple/"),
];

pub(super) const ASR_FILES: &[ModelFileSpec] = &[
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

pub(super) const TTS_FILES: &[ModelFileSpec] = &[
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

pub(super) struct ActiveDownload {
    pub(super) cancel: Arc<AtomicBool>,
    pub(super) downloaded_bytes: u64,
    pub(super) total_bytes: u64,
    pub(super) speed_bytes_per_sec: u64,
    pub(super) source_label: String,
    pub(super) current_file: String,
    pub(super) error: Option<String>,
    pub(super) running: bool,
}

pub(super) struct WarmTtsDaemon {
    pub(super) child: Child,
    pub(super) stdin: Arc<Mutex<ChildStdin>>,
}

pub(super) struct WarmAsrDaemon {
    pub(super) child: Child,
    pub(super) stdin: ChildStdin,
    pub(super) stdout: BufReader<ChildStdout>,
}

/// Monotonic audio generation router that prevents cross-talk between turns AND ensures
/// post-barge-in standalone `speak()` / new turns ALWAYS allocate an `audio_gen > barged_gen`.
pub(super) struct TtsTurnRouter {
    last_js_turn: u64,
    cancelled_js_turn_floor: u64,
    active_audio_gen: u64,
    next_audio_gen: u64,
}

impl TtsTurnRouter {
    pub(super) fn new() -> Self {
        Self {
            last_js_turn: 0,
            cancelled_js_turn_floor: 0,
            active_audio_gen: 0,
            next_audio_gen: 1,
        }
    }

    /// Maps an incoming JS streaming `turn_gen` to a native CoreAudio `audio_gen`.
    /// Returns `None` if the JS turn is stale or was already barged-in on the mic thread.
    pub(super) fn resolve_js_turn(&mut self, js_turn: u64, barged_gen: u64) -> Option<(u64, bool)> {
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
    pub(super) fn alloc_standalone(&mut self, barged_gen: u64) -> u64 {
        self.cancelled_js_turn_floor = self.cancelled_js_turn_floor.max(self.last_js_turn);
        let fresh = self.next_audio_gen.max(barged_gen.saturating_add(1)).max(1);
        self.next_audio_gen = fresh.saturating_add(1);
        self.active_audio_gen = fresh;
        fresh
    }

    pub(super) fn cancel_active(&mut self) {
        self.cancelled_js_turn_floor = self.cancelled_js_turn_floor.max(self.last_js_turn);
        self.active_audio_gen = 0;
    }
}

pub(super) static DOWNLOADS: OnceLock<Mutex<HashMap<String, ActiveDownload>>> = OnceLock::new();
pub(super) static SPEAKING_CHILD: OnceLock<Mutex<Option<(Child, PathBuf)>>> = OnceLock::new();
pub(super) static TTS_DAEMON: OnceLock<Mutex<Option<WarmTtsDaemon>>> = OnceLock::new();
pub(super) static ASR_DAEMON: OnceLock<Mutex<Option<WarmAsrDaemon>>> = OnceLock::new();
pub(super) static SENSEVOICE_DAEMON: OnceLock<Mutex<Option<WarmAsrDaemon>>> = OnceLock::new();
pub(super) static TTS_CANCEL_STDIN: OnceLock<Mutex<Option<Arc<Mutex<ChildStdin>>>>> = OnceLock::new();
pub(super) static TTS_TURN_ROUTER: OnceLock<Mutex<TtsTurnRouter>> = OnceLock::new();
pub(super) static TTS_PREWARM_STARTED: AtomicBool = AtomicBool::new(false);
pub(super) static ASR_PREWARM_STARTED: AtomicBool = AtomicBool::new(false);
pub(super) static SENSEVOICE_PREWARM_STARTED: AtomicBool = AtomicBool::new(false);
pub(super) static SPEAK_GEN: AtomicU64 = AtomicU64::new(0);
pub(super) static TTS_REQ_SEQ: AtomicU64 = AtomicU64::new(0);
pub(super) static CURRENT_TTS_TURN: AtomicU64 = AtomicU64::new(0);
pub(super) static TTS_SYNTH_IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);
pub(super) static TTS_SYNTH_UPDATED_MS: AtomicU64 = AtomicU64::new(0);
pub(super) static SYSTEM_SAY_ACTIVE: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
pub(super) static EXTRACTED_BINARIES: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();

pub(super) fn tts_turn_router() -> &'static Mutex<TtsTurnRouter> {
    TTS_TURN_ROUTER.get_or_init(|| Mutex::new(TtsTurnRouter::new()))
}

pub(super) fn dec_tts_synth_in_flight() {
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

pub(super) fn downloads_map() -> &'static Mutex<HashMap<String, ActiveDownload>> {
    DOWNLOADS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn speaking_slot() -> &'static Mutex<Option<(Child, PathBuf)>> {
    SPEAKING_CHILD.get_or_init(|| Mutex::new(None))
}

pub(super) fn tts_daemon_slot() -> &'static Mutex<Option<WarmTtsDaemon>> {
    TTS_DAEMON.get_or_init(|| Mutex::new(None))
}

pub(super) fn asr_daemon_slot() -> &'static Mutex<Option<WarmAsrDaemon>> {
    ASR_DAEMON.get_or_init(|| Mutex::new(None))
}

pub(super) fn sensevoice_daemon_slot() -> &'static Mutex<Option<WarmAsrDaemon>> {
    SENSEVOICE_DAEMON.get_or_init(|| Mutex::new(None))
}

pub(super) fn tts_cancel_stdin_slot() -> &'static Mutex<Option<Arc<Mutex<ChildStdin>>>> {
    TTS_CANCEL_STDIN.get_or_init(|| Mutex::new(None))
}

pub(super) fn voice_metadata(raw_key: &str) -> (String, String, String) {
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

pub(super) fn app_support_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Application Support/me.evanlong.halo")
}

pub(super) fn tts_venv_dir() -> PathBuf {
    app_support_dir().join("tts-venv")
}

pub(super) fn tts_venv_python() -> PathBuf {
    tts_venv_dir().join("bin/python3")
}

pub(super) fn tts_venv_marker() -> PathBuf {
    tts_venv_dir().join(".mlx_audio_ready")
}

pub(super) fn sensevoice_venv_marker() -> PathBuf {
    tts_venv_dir().join(".sensevoice_ready")
}

pub(super) fn model_dir(which: &str) -> Result<PathBuf, String> {
    let sub = match which {
        "asr_fast" => "models/sensevoice-small-int8",
        "asr" => "models/qwen3-asr-0.6b",
        "tts" => "models/qwen3-tts-1.7b-customvoice-8bit",
        other => return Err(format!("Unknown voice model id: {other}")),
    };
    Ok(app_support_dir().join(sub))
}

pub(super) fn model_specs(
    which: &str,
) -> Result<(&'static str, &'static [ModelFileSpec], &'static [MirrorHost]), String> {
    match which {
        "asr_fast" => Ok(("极速语音识别", SENSEVOICE_FILES, SENSEVOICE_MIRRORS)),
        "asr" => Ok(("多语言高精度识别", ASR_FILES, ASR_MIRRORS)),
        "tts" => Ok(("语音播报", TTS_FILES, TTS_MIRRORS)),
        other => Err(format!("Unknown voice model id: {other}")),
    }
}

pub(super) fn total_spec_bytes(specs: &[ModelFileSpec]) -> u64 {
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

pub(super) fn part_path_for(dir: &Path, rel_name: &str) -> PathBuf {
    let target = dir.join(rel_name);
    let mut os = target.into_os_string();
    os.push(".part");
    PathBuf::from(os)
}

pub(super) fn chunk_path_for(dir: &Path, rel_name: &str, idx: usize) -> PathBuf {
    let target = dir.join(rel_name);
    let mut os = target.into_os_string();
    os.push(format!(".chunk.{idx}"));
    PathBuf::from(os)
}

pub(super) fn installed_bytes(which: &str) -> u64 {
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

pub(super) fn model_state(which: &str) -> VoiceModelState {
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

pub(super) fn now_epoch_ms() -> u64 {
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

pub(super) fn refresh_speaking_state() -> bool {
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

