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

