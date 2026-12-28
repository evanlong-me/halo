use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::time::Duration;

use super::asr::clean_text_for_speech;
use super::types::*;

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
    #[cfg(target_os = "macos")]
    super::qwen_tts_engine::cancel_tts(Some(cancelled_turn), false);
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

    #[cfg(target_os = "macos")]
    super::qwen_tts_engine::cancel_tts(
        if cancelled_turn > 0 {
            Some(cancelled_turn)
        } else {
            None
        },
        true,
    );
    #[cfg(not(target_os = "macos"))]
    let _ = cancelled_turn;

    if let Ok(mut guard) = speaking_slot().lock()
        && let Some((mut child, wav_path)) = guard.take()
    {
        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::remove_file(&wav_path);
    }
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

pub(super) fn trigger_system_say_fallback(text: &str, turn_id: u64) {
    if !cfg!(target_os = "macos") || cfg!(test) {
        return;
    }
    if turn_id > 0 && CURRENT_TTS_TURN.load(Ordering::SeqCst) != turn_id {
        return;
    }
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    let my_gen = SPEAK_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    SYSTEM_SAY_ACTIVE.store(true, Ordering::SeqCst);
    if let Err(e) = spawn_system_say_with_watcher(trimmed, my_gen) {
        eprintln!("[halo-qwen-tts] system say fallback failed: {e}");
    }
}

pub(super) fn dispatch_tts_enqueue_with_audio_gen(
    audio_gen: u64,
    is_new_turn: bool,
    already_claimed: bool,
    cleaned: &str,
    voice: Option<&str>,
    instruct: Option<&str>,
    allow_system_fallback: bool,
) -> Result<(), String> {
    if already_claimed {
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

    #[cfg(target_os = "macos")]
    {
        if let Err(e) = super::qwen_tts_engine::enqueue_tts(
            req_id,
            audio_gen,
            cleaned.to_string(),
            speaker,
            instruct_owned,
            allow_system_fallback,
        ) {
            dec_tts_synth_in_flight();
            return Err(e);
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (req_id, cleaned, speaker, instruct_owned);
        dec_tts_synth_in_flight();
        Err("本地语音播报仅支持 macOS".to_string())
    }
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
        return Ok(false);
    };

    dispatch_tts_enqueue_with_audio_gen(
        audio_gen,
        is_new_turn,
        false,
        &cleaned,
        voice,
        instruct,
        false,
    )?;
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
    CURRENT_TTS_TURN.store(audio_gen, Ordering::SeqCst);
    TTS_SYNTH_IN_FLIGHT.store(1, Ordering::SeqCst);
    TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
    let voice_owned = voice.map(|s| s.to_string());
    let instruct_owned = instruct.map(|s| s.to_string());
    std::thread::spawn(move || {
        if let Err(e) = dispatch_tts_enqueue_with_audio_gen(
            audio_gen,
            true,
            true,
            &cleaned_speech,
            voice_owned.as_deref(),
            instruct_owned.as_deref(),
            allow_system_fallback,
        ) {
            eprintln!("[halo-qwen-tts] enqueue failed: {e}");
            if allow_system_fallback {
                trigger_system_say_fallback(&cleaned_speech, audio_gen);
            }
        }
    });
    Ok(())
}

/// Immediately flushes & pauses gapless Realtime audio output (<2ms Barge-in).
pub fn stream_audio_stop() {
    crate::audio_native::stream_audio_stop();
}
