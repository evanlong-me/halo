//! Pure-Rust in-process streaming Qwen3-TTS engine (Candle + Metal) with adaptive RTF-aware buffering.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use super::qwen_tts_synth::{
    CONT_CHUNK_FRAMES, FIRST_CHUNK_FRAMES, choose_first_segment_char_limit,
    choose_segment_char_limit, synthesize_segment_streaming,
};
use super::qwen_tts_weights::load_qwen_tts_components;
use super::types::{
    CURRENT_TTS_TURN, TTS_LOADING, TTS_SYNTH_UPDATED_MS, dec_tts_synth_in_flight_for_turn,
    model_dir, now_epoch_ms,
};

struct TtsJob {
    req_id: u64,
    turn_id: u64,
    text: String,
    voice: String,
    instruct: Option<String>,
    allow_system_fallback: bool,
}

struct TtsQueueState {
    pending: VecDeque<TtsJob>,
    active_turn_id: u64,
    busy_turn_id: u64,
    should_quit: bool,
}

struct TtsEngineHandle {
    state: Arc<(Mutex<TtsQueueState>, Condvar)>,
    cancel_flag: Arc<AtomicBool>,
}

static TTS_ENGINE: OnceLock<Mutex<Option<TtsEngineHandle>>> = OnceLock::new();

fn engine_slot() -> &'static Mutex<Option<TtsEngineHandle>> {
    TTS_ENGINE.get_or_init(|| Mutex::new(None))
}

/// Fast Unicode language detector matching Qwen3-TTS `codec_language_id` keys.
pub(super) fn detect_language(text: &str) -> &'static str {
    if text
        .chars()
        .any(|c| ('\u{3040}'..='\u{30FF}').contains(&c))
    {
        return "japanese";
    }
    if text
        .chars()
        .any(|c| ('\u{AC00}'..='\u{D7AF}').contains(&c))
    {
        return "korean";
    }
    if text
        .chars()
        .any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c))
    {
        return "chinese";
    }
    if text.chars().any(|c| c.is_ascii_alphabetic()) {
        return "english";
    }
    "auto"
}

fn split_keeping_delims(text: &str, delims: &[char]) -> Vec<String> {
    let mut parts = Vec::new();
    let mut buf = String::new();
    for ch in text.chars() {
        buf.push(ch);
        if delims.contains(&ch) {
            let trimmed = buf.trim();
            if !trimmed.is_empty() {
                parts.push(trimmed.to_string());
            }
            buf.clear();
        }
    }
    let rem = buf.trim();
    if !rem.is_empty() {
        parts.push(rem.to_string());
    }
    parts
}

/// Splits long utterances on natural punctuation so first-audio starts fast and KV cache stays compact.
pub(super) fn split_sentences(text: &str, max_chars: usize) -> Vec<String> {
    let cleaned = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        return Vec::new();
    }
    if cleaned.chars().count() <= max_chars {
        return vec![cleaned];
    }

    let raw_parts = split_keeping_delims(&cleaned, &['。', '！', '？', '!', '?', '.']);
    let mut segments: Vec<String> = Vec::new();
    for part in raw_parts {
        if part.chars().count() <= max_chars {
            segments.push(part);
            continue;
        }
        let sub_parts = split_keeping_delims(&part, &['，', '；', ',', ';', '：', ':']);
        let mut buf = String::new();
        for sp in sub_parts {
            if buf.is_empty() {
                buf = sp;
            } else if buf.chars().count() + sp.chars().count() <= max_chars {
                buf.push_str(&sp);
            } else {
                segments.push(std::mem::take(&mut buf));
                buf = sp;
            }
        }
        if !buf.is_empty() {
            segments.push(buf);
        }
    }

    let mut merged: Vec<String> = Vec::new();
    for seg in segments {
        if let Some(prev) = merged.last_mut()
            && seg.chars().count() < 8
            && prev.chars().count() + seg.chars().count() <= max_chars + 12
        {
            prev.push_str(&seg);
        } else {
            merged.push(seg);
        }
    }
    merged
}

fn ensure_engine_started() -> Result<(), String> {
    let mut slot = engine_slot()
        .lock()
        .map_err(|_| "tts engine lock poisoned".to_string())?;
    if slot.is_some() {
        return Ok(());
    }
    let dir = model_dir("tts")?;
    let state = Arc::new((
        Mutex::new(TtsQueueState {
            pending: VecDeque::new(),
            active_turn_id: 0,
            busy_turn_id: 0,
            should_quit: false,
        }),
        Condvar::new(),
    ));
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let state_bg = Arc::clone(&state);
    let cancel_bg = Arc::clone(&cancel_flag);

    std::thread::Builder::new()
        .name("halo-qwen-tts".to_string())
        .spawn(move || worker_loop(dir, state_bg, cancel_bg))
        .map_err(|e| format!("spawn halo-qwen-tts worker failed: {e}"))?;

    *slot = Some(TtsEngineHandle { state, cancel_flag });
    Ok(())
}

pub(super) fn prewarm_tts_engine() {
    let _ = ensure_engine_started();
}

/// Returns true if the TTS worker currently owns or has queued a job for `CURRENT_TTS_TURN`.
pub(super) fn is_engine_busy_for_current_turn() -> bool {
    let cur = CURRENT_TTS_TURN.load(Ordering::SeqCst);
    if cur == 0 {
        return false;
    }
    let Ok(guard) = engine_slot().try_lock() else {
        return false;
    };
    let Some(handle) = guard.as_ref() else {
        return false;
    };
    let (lock, _) = &*handle.state;
    let Ok(q) = lock.try_lock() else {
        return false;
    };
    q.busy_turn_id == cur || q.pending.iter().any(|j| j.turn_id == cur)
}

pub(super) fn enqueue_tts(
    req_id: u64,
    turn_id: u64,
    text: String,
    voice: String,
    instruct: Option<String>,
    allow_system_fallback: bool,
) -> Result<(), String> {
    ensure_engine_started()?;
    let (state_pair, cancel_flag) = {
        let guard = engine_slot()
            .lock()
            .map_err(|_| "tts engine lock poisoned".to_string())?;
        let Some(handle) = guard.as_ref() else {
            return Err("TTS 引擎未启动".to_string());
        };
        (Arc::clone(&handle.state), Arc::clone(&handle.cancel_flag))
    };
    let (lock, cv) = &*state_pair;
    let mut q = lock.lock().map_err(|_| "tts queue lock poisoned".to_string())?;
    if turn_id != q.active_turn_id {
        q.active_turn_id = turn_id;
        cancel_flag.store(true, Ordering::SeqCst);
        for old_job in q.pending.drain(..) {
            dec_tts_synth_in_flight_for_turn(old_job.turn_id);
        }
    }
    q.pending.push_back(TtsJob {
        req_id,
        turn_id,
        text,
        voice,
        instruct,
        allow_system_fallback,
    });
    cv.notify_all();
    Ok(())
}

pub(super) fn cancel_tts(turn_id: Option<u64>, blocking: bool) {
    let guard_res = if blocking {
        engine_slot().lock().map_err(|_| ())
    } else {
        engine_slot().try_lock().map_err(|_| ())
    };
    let Ok(guard) = guard_res else {
        return;
    };
    let Some(handle) = guard.as_ref() else {
        return;
    };
    let (lock, cv) = &*handle.state;
    if let Ok(mut q) = lock.lock() {
        let matches = turn_id.is_none()
            || turn_id == Some(q.active_turn_id)
            || q.active_turn_id == 0;
        if matches {
            q.active_turn_id = 0;
            handle.cancel_flag.store(true, Ordering::SeqCst);
            for old_job in q.pending.drain(..) {
                dec_tts_synth_in_flight_for_turn(old_job.turn_id);
            }
            cv.notify_all();
        }
    }
}

pub(super) fn shutdown_tts_engine() {
    let handle_opt = engine_slot().lock().ok().and_then(|mut g| g.take());
    if let Some(handle) = handle_opt {
        handle.cancel_flag.store(true, Ordering::SeqCst);
        let (lock, cv) = &*handle.state;
        if let Ok(mut q) = lock.lock() {
            q.should_quit = true;
            q.active_turn_id = 0;
            q.pending.clear();
            cv.notify_all();
        }
    }
}

fn worker_loop(
    dir: std::path::PathBuf,
    state_pair: Arc<(Mutex<TtsQueueState>, Condvar)>,
    cancel_flag: Arc<AtomicBool>,
) {
    TTS_LOADING.store(true, Ordering::SeqCst);
    TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
    let load_started = std::time::Instant::now();
    let loaded = match load_qwen_tts_components(&dir) {
        Ok(m) => {
            TTS_LOADING.store(false, Ordering::SeqCst);
            TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
            eprintln!("[halo-qwen-tts] loaded Q8_0 model in {}ms", load_started.elapsed().as_millis());
            m
        }
        Err(e) => {
            TTS_LOADING.store(false, Ordering::SeqCst);
            eprintln!("[halo-qwen-tts] failed to load local model: {e}");
            if let Ok(mut slot) = engine_slot().lock() {
                *slot = None;
            }
            let (lock, _) = &*state_pair;
            let fallback_job = if let Ok(mut q) = lock.lock() {
                let mut fb: Option<(String, u64)> = None;
                for job in q.pending.drain(..) {
                    if job.allow_system_fallback
                        && (job.turn_id == 0 || CURRENT_TTS_TURN.load(Ordering::SeqCst) == job.turn_id)
                    {
                        fb = Some((job.text, job.turn_id));
                    }
                    dec_tts_synth_in_flight_for_turn(job.turn_id);
                }
                fb
            } else {
                None
            };
            if let Some((text, turn_id)) = fallback_job {
                super::tts::trigger_system_say_fallback(&text, turn_id);
            }
            return;
        }
    };

    let (lock, cv) = &*state_pair;
    let mut ms_per_frame_ema: Option<f64> = None;
    let has_waiting_job = lock.lock().map(|q| !q.pending.is_empty()).unwrap_or(false);
    if !has_waiting_job {
        let dummy_cancel = AtomicBool::new(false);
        let _ = synthesize_segment_streaming(
            &loaded, "好", "Vivian", "chinese", None, 4, &dummy_cancel, FIRST_CHUNK_FRAMES, None, |_pcm, _sr| Ok(()),
        );
        if lock.lock().map(|q| q.pending.is_empty()).unwrap_or(false)
            && let Ok(out) = synthesize_segment_streaming(
                &loaded,
                "你好啊",
                "Vivian",
                "chinese",
                None,
                12,
                &dummy_cancel,
                FIRST_CHUNK_FRAMES,
                None,
                |_pcm, _sr| Ok(()),
            )
        {
            ms_per_frame_ema = out.ms_per_frame;
        }
    }

    let mut last_synth_turn_id = 0u64;
    loop {
        let seg_limit = choose_segment_char_limit(ms_per_frame_ema);
        let (job, extra_count, is_turn_first) = {
            let Ok(mut q) = lock.lock() else { break };
            while q.pending.is_empty() && !q.should_quit {
                q = match cv.wait(q) { Ok(g) => g, Err(_) => return };
            }
            if q.should_quit && q.pending.is_empty() { break; }
            let Some(mut job) = q.pending.pop_front() else { continue };
            if q.active_turn_id > 0 && job.turn_id > 0 && job.turn_id != q.active_turn_id {
                dec_tts_synth_in_flight_for_turn(job.turn_id);
                continue;
            }
            q.busy_turn_id = job.turn_id;
            let mut extra = 0usize;
            while let Some(nxt) = q.pending.front() {
                if nxt.turn_id != job.turn_id
                    || nxt.voice != job.voice
                    || nxt.instruct != job.instruct
                    || job.text.chars().count() + nxt.text.chars().count() > seg_limit
                {
                    break;
                }
                let nxt = q.pending.pop_front().unwrap();
                extra += 1;
                job.allow_system_fallback |= nxt.allow_system_fallback;
                if !nxt.text.is_empty() {
                    let ascii_join = job.text.chars().last().is_some_and(|c| c.is_ascii_alphanumeric())
                        && nxt.text.chars().next().is_some_and(|c| c.is_ascii_alphanumeric());
                    if ascii_join { job.text.push(' '); }
                    job.text.push_str(&nxt.text);
                }
            }
            let first = job.turn_id == 0 || job.turn_id != last_synth_turn_id;
            cancel_flag.store(false, Ordering::SeqCst);
            TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
            (job, extra, first)
        };

        let _ = job.req_id;
        if job.turn_id > 0 { last_synth_turn_id = job.turn_id; }
        let effective_limit = if is_turn_first {
            choose_first_segment_char_limit(ms_per_frame_ema)
        } else {
            seg_limit
        };
        let segments = split_sentences(&job.text, effective_limit);
        let mut emitted_any_for_job = false;
        let update_ema = |ema: &mut Option<f64>, obs: Option<f64>| {
            if let Some(v) = obs {
                *ema = Some(ema.map_or(v, |prev| prev * 0.65 + v * 0.35));
            }
        };
        for (seg_idx, seg) in segments.iter().enumerate() {
            if cancel_flag.load(Ordering::Relaxed)
                || (job.turn_id > 0 && CURRENT_TTS_TURN.load(Ordering::SeqCst) != job.turn_id)
            {
                break;
            }
            let lang = detect_language(seg);
            let max_tokens = (seg.chars().count() * 18).clamp(160, 1280);
            let first_chunk = if is_turn_first && seg_idx == 0 { FIRST_CHUNK_FRAMES } else { CONT_CHUNK_FRAMES };
            let turn_id = job.turn_id;
            let res = synthesize_segment_streaming(
                &loaded, seg, &job.voice, lang, job.instruct.as_deref(), max_tokens,
                &cancel_flag, first_chunk, ms_per_frame_ema,
                |pcm_bytes, sr| {
                    if turn_id > 0 && CURRENT_TTS_TURN.load(Ordering::SeqCst) != turn_id { return Ok(()); }
                    TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
                    crate::audio_native::stream_audio_play_pcm_with_gen(pcm_bytes, sr, turn_id)
                },
            );
            let mut seg_emitted = false;
            match res {
                Ok(out) => {
                    update_ema(&mut ms_per_frame_ema, out.ms_per_frame);
                    seg_emitted = out.emitted;
                    if !seg_emitted && !cancel_flag.load(Ordering::Relaxed) {
                        eprintln!("[halo-qwen-tts] synth emitted no audio (voice={}, instruct={})", job.voice, job.instruct.is_some());
                    }
                }
                Err(e) => eprintln!("[halo-qwen-tts] synth failed (voice={}, instruct={}): {e}", job.voice, job.instruct.is_some()),
            }
            if !seg_emitted
                && job.instruct.is_some()
                && !cancel_flag.load(Ordering::Relaxed)
                && (job.turn_id == 0 || CURRENT_TTS_TURN.load(Ordering::SeqCst) == job.turn_id)
            {
                match synthesize_segment_streaming(
                    &loaded, seg, &job.voice, lang, None, max_tokens,
                    &cancel_flag, first_chunk, ms_per_frame_ema,
                    |pcm_bytes, sr| {
                        if turn_id > 0 && CURRENT_TTS_TURN.load(Ordering::SeqCst) != turn_id { return Ok(()); }
                        TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
                        crate::audio_native::stream_audio_play_pcm_with_gen(pcm_bytes, sr, turn_id)
                    },
                ) {
                    Ok(out) => {
                        update_ema(&mut ms_per_frame_ema, out.ms_per_frame);
                        seg_emitted = out.emitted;
                        if !seg_emitted && !cancel_flag.load(Ordering::Relaxed) {
                            eprintln!("[halo-qwen-tts] retry without instruct emitted no audio");
                        }
                    }
                    Err(e) => eprintln!("[halo-qwen-tts] retry without instruct failed: {e}"),
                }
            }
            emitted_any_for_job |= seg_emitted;
        }

        if let Ok(mut q) = lock.lock()
            && q.busy_turn_id == job.turn_id
        {
            q.busy_turn_id = 0;
        }
        for _ in 0..(1 + extra_count) {
            dec_tts_synth_in_flight_for_turn(job.turn_id);
        }

        if !emitted_any_for_job
            && !cancel_flag.load(Ordering::Relaxed)
            && job.allow_system_fallback
            && (job.turn_id == 0 || CURRENT_TTS_TURN.load(Ordering::SeqCst) == job.turn_id)
        {
            super::tts::trigger_system_say_fallback(&job.text, job.turn_id);
        }
    }
}

#[cfg(test)]
pub(super) struct BenchSynthStats {
    pub(super) pcm: Vec<u8>,
    pub(super) sample_rate: u32,
    pub(super) load_ms: u128,
    pub(super) frames: usize,
    pub(super) ms_per_frame: Option<f64>,
    pub(super) prefill_ms: f64,
    pub(super) decode_ms: f64,
    pub(super) total_ms: f64,
}

#[cfg(test)]
pub(super) fn synthesize_segment_pcm16_bench_for_test(
    text: &str,
    speaker: &str,
    instruct: Option<&str>,
) -> Result<BenchSynthStats, String> {
    let dir = model_dir("tts")?;
    let t_load = std::time::Instant::now();
    let loaded = load_qwen_tts_components(&dir)?;
    let load_ms = t_load.elapsed().as_millis();
    let cancel = AtomicBool::new(false);
    let mut pcm_all = Vec::new();
    let sr = loaded.sample_rate;
    let out = synthesize_segment_streaming(
        &loaded,
        text,
        speaker,
        detect_language(text),
        instruct,
        96,
        &cancel,
        FIRST_CHUNK_FRAMES,
        None,
        |chunk, _sr| {
            pcm_all.extend_from_slice(chunk);
            Ok(())
        },
    )?;
    if !out.emitted {
        return Err("no audio emitted".to_string());
    }
    Ok(BenchSynthStats {
        pcm: pcm_all,
        sample_rate: sr,
        load_ms,
        frames: out.frames,
        ms_per_frame: out.ms_per_frame,
        prefill_ms: out.prefill_ms,
        decode_ms: out.decode_ms,
        total_ms: out.total_ms,
    })
}
