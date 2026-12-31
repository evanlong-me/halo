#![allow(unused_imports)]
//! Local on-device Voice Engine for Halo:
//!  - STT: Qwen3-ASR 0.6B/1.7B via pure-Rust Candle Metal in-process engine (`qwen_asr_engine.rs`)
//!  - TTS: Qwen3-TTS 1.7B CustomVoice 8-bit via pure-Rust Candle Metal streaming engine
//!         at highest native lossless 24 kHz PCM16 quality with dynamic speaker discovery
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

use super::specs::*;
use super::types::*;

pub(super) fn app_support_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Application Support/me.evanlong.halo")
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
    weights_ok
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
    #[cfg(target_os = "macos")]
    let engine_busy = super::qwen_tts_engine::is_engine_busy_for_current_turn();
    #[cfg(not(target_os = "macos"))]
    let engine_busy = false;
    let count = TTS_SYNTH_IN_FLIGHT.load(Ordering::Relaxed);
    if count == 0 && !engine_busy {
        return false;
    }
    // Watchdog: allow generous window during cold model load (60s) and healthy synthesis (35s),
    // while per-frame heartbeats keep active synthesis alive indefinitely.
    let updated = TTS_SYNTH_UPDATED_MS.load(Ordering::Relaxed);
    let timeout_ms = if TTS_LOADING.load(Ordering::Relaxed) {
        60_000
    } else {
        35_000
    };
    if updated > 0 && now_epoch_ms().saturating_sub(updated) > timeout_ms {
        TTS_SYNTH_IN_FLIGHT.store(0, Ordering::SeqCst);
        return false;
    }
    true
}

pub fn is_tts_in_flight_for_turn(audio_gen: u64) -> bool {
    audio_gen > 0
        && CURRENT_TTS_TURN.load(Ordering::Acquire) == audio_gen
        && is_tts_in_flight()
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
        || is_tts_in_flight()
        || crate::audio_native::stream_audio_is_active()
}

pub fn prewarm_tts_async() {
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) || !is_model_ready("tts") {
            return;
        }
        if TTS_PREWARM_STARTED
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        super::qwen_tts_engine::prewarm_tts_engine();
    }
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
            super::qwen_asr_engine::prewarm_qwen_asr();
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
            super::sensevoice::prewarm_sensevoice_recognizer();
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

