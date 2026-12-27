use std::fs;
use std::io::{BufRead, BufReader, Write};
use super::download::{cancel_download, ensure_embedded_binary, ensure_sensevoice_script};
use super::tts::stop_speaking;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::OnceLock;
use std::sync::atomic::Ordering;
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use serde::Deserialize;
use crate::audio_native;
use super::types::*;

pub(super) fn shutdown_tts_daemon() {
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

pub(super) fn shutdown_asr_daemon() {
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

pub(super) fn shutdown_sensevoice_daemon() {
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
pub(super) fn detect_asr_pcore_threads() -> usize {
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
pub(super) fn ensure_warm_asr_daemon(slot: &mut Option<WarmAsrDaemon>) -> Result<&mut WarmAsrDaemon, String> {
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

pub(super) fn resample_pcm16_to_16k(pcm_bytes: &[u8], src_sr: u32) -> Vec<u8> {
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
pub(super) fn ensure_warm_sensevoice_daemon(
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
pub(super) fn run_pcm_on_daemon(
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

