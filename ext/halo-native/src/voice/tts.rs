use std::fs;
use std::io::{BufRead, BufReader, Write};
use super::asr::{clean_text_for_speech, shutdown_tts_daemon};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use crate::audio_native;
use super::types::*;
use super::download::ensure_tts_script;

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

pub(super) fn ensure_warm_tts_daemon(slot: &mut Option<WarmTtsDaemon>) -> Result<&mut WarmTtsDaemon, String> {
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

pub(super) fn spawn_system_say_with_watcher(text: &str, my_gen: u64) -> Result<(), String> {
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

pub(super) fn dispatch_tts_enqueue_with_audio_gen(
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
