#![allow(unused_imports)]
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

pub use super::specs::*;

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


pub use super::paths::*;
