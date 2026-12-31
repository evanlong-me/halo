#![allow(unused_imports)]
use std::ffi::c_void;
use std::ptr;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
#[cfg(target_os = "macos")]
use super::ca::ca;

// ============================================================================
// 2. In-Process Gapless PCM16 Streaming Audio Output (<2ms Barge-In Stop)
// ============================================================================

#[cfg(target_os = "macos")]
pub use super::playback_engine::current_playback_echo_rms;
pub(super) use super::playback_engine::{STREAM_OUT_ACTIVE_TURN_GEN, STREAM_OUT_BARGED_TURN_GEN, STREAM_OUT_SOFT_STOP};
use super::playback_engine::*;

pub fn stream_audio_buffered_ms() -> u64 {
    if cfg!(test) {
        return 0;
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
    #[cfg(target_os = "macos")]
    {
        if STREAM_OUT_SOFT_STOP.load(Ordering::Acquire) {
            return 0;
        }
        let Ok(guard) = stream_out_slot().lock() else {
            return 0;
        };
        let Some(eng) = guard.as_ref() else {
            return 0;
        };
        let Ok(st) = unsafe { &*eng.shared }.lock() else {
            return 0;
        };
        if !st.running || st.sample_rate == 0 {
            return 0;
        }
        ((st.samples.len() as u64).saturating_mul(1000)) / (st.sample_rate as u64)
    }
}

pub fn stream_audio_is_active() -> bool {
    if cfg!(test) {
        return false;
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
    #[cfg(target_os = "macos")]
    {
        if STREAM_OUT_SOFT_STOP.load(Ordering::Acquire) {
            return false;
        }
        let Ok(guard) = stream_out_slot().lock() else {
            return false;
        };
        let Some(eng) = guard.as_ref() else {
            return false;
        };
        let Ok(mut st) = unsafe { &*eng.shared }.lock() else {
            return false;
        };
        let tail_until = PLAYBACK_TAIL_UNTIL_MS.load(Ordering::Relaxed);
        let now = now_epoch_ms();
        // Stall watchdog: if CoreAudio stopped invoking our output callback for >1200ms after a
        // hardware/screen-recorder route switch while samples are queued, reset running so the
        // next chunk rebuilds the AudioQueue instead of freezing UI on "正在说话…" with silence.
        if st.running && st.last_callback_ms > 0 && now.saturating_sub(st.last_callback_ms) > 1200 {
            st.running = false;
            st.samples.clear();
            st.last_audible_ms = 0;
            return false;
        }
        let audible_now = !st.samples.is_empty() || tail_until > now;
        let active_gen = STREAM_OUT_ACTIVE_TURN_GEN.load(Ordering::Acquire);
        let bridging_same_turn = st.last_audible_ms > 0
            && now.saturating_sub(st.last_audible_ms) <= 950
            && crate::voice::is_tts_in_flight_for_turn(active_gen);
        st.running && (audible_now || bridging_same_turn)
    }
}

pub fn stream_audio_play_base64_with_gen(
    base64_pcm: &str,
    sample_rate: u32,
    turn_gen: u64,
) -> Result<(), String> {
    if cfg!(test) || base64_pcm.trim().is_empty() {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (base64_pcm, sample_rate, turn_gen);
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        if turn_gen > 0 && turn_gen <= STREAM_OUT_BARGED_TURN_GEN.load(Ordering::Acquire) {
            return Ok(());
        }
        let pcm_bytes = base64::engine::general_purpose::STANDARD
            .decode(base64_pcm.trim())
            .map_err(|e| format!("PCM base64 解码失败: {e}"))?;
        stream_audio_play_pcm_with_gen(&pcm_bytes, sample_rate, turn_gen)
    }
}

pub fn stream_audio_play_pcm_with_gen(
    pcm_bytes: &[u8],
    sample_rate: u32,
    turn_gen: u64,
) -> Result<(), String> {
    if cfg!(test) || pcm_bytes.len() < 2 {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (pcm_bytes, sample_rate, turn_gen);
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        // Event-driven turn generation guard: drop any stale in-flight PCM chunks belonging to
        // a turn that was ALREADY interrupted on the real-time mic thread, while immediately
        // admitting audio from any newer turn (turn_gen > barged_gen) with zero time-window race!
        if turn_gen > 0 && turn_gen <= STREAM_OUT_BARGED_TURN_GEN.load(Ordering::Acquire) {
            return Ok(());
        }
        let sr = sample_rate.clamp(8_000, 48_000);
        let mut guard = stream_out_slot()
            .lock()
            .map_err(|_| "audio out lock poisoned".to_string())?;

        let needs_rebuild = match guard.as_ref() {
            Some(eng) => {
                if eng.sample_rate != sr {
                    true
                } else if let Ok(st) = unsafe { &*eng.shared }.lock() {
                    let now = now_epoch_ms();
                    st.running
                        && st.last_callback_ms > 0
                        && now.saturating_sub(st.last_callback_ms) > 1200
                } else {
                    true
                }
            }
            None => true,
        };
        if needs_rebuild {
            if let Some(old) = guard.take() {
                destroy_stream_out_engine(old);
            }
            *guard = Some(create_stream_out_engine(sr)?);
        }

        let Some(eng) = guard.as_mut() else {
            return Ok(());
        };

        if turn_gen > 0 {
            // Re-check after acquiring lock in case barge-in raced on the mic thread
            if turn_gen <= STREAM_OUT_BARGED_TURN_GEN.load(Ordering::Acquire) {
                return Ok(());
            }
            STREAM_OUT_ACTIVE_TURN_GEN.store(turn_gen, Ordering::Release);
        }
        STREAM_OUT_SOFT_STOP.store(false, Ordering::Release);
        // Decode PCM16 samples outside the real-time shared mutex so the CoreAudio callback thread
        // never contends with byte decoding or buffer reallocation.
        let decoded: Vec<i16> = pcm_bytes
            .chunks_exact(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]))
            .collect();
        let mut need_start = false;
        {
            let mut st = unsafe { &*eng.shared }
                .lock()
                .map_err(|_| "audio out shared lock poisoned".to_string())?;
            st.samples.reserve(decoded.len());
            st.samples.extend(decoded);
            st.silent_buffers = 0;
            if !st.running {
                st.rebuffering = false;
                need_start = true;
            }
        }

        if need_start {
            let start_eng = |e: &mut StreamOutEngine| -> ca::OSStatus {
                unsafe {
                    ca::AudioQueueStop(e.aq, 1);
                }
                if let Ok(mut st) = unsafe { &*e.shared }.lock() {
                    st.play_gen = st.play_gen.wrapping_add(1);
                    st.running = true;
                    st.was_silent = true;
                    st.silent_buffers = 0;
                    st.rebuffering = false;
                    st.last_callback_ms = now_epoch_ms();
                    st.last_audible_ms = 0;
                }
                unsafe {
                    for &buf in &e.buffers {
                        stream_out_callback(e.shared as *mut c_void, e.aq, buf);
                    }
                    ca::AudioQueueStart(e.aq, ptr::null())
                }
            };

            let mut sst = start_eng(eng);
            if sst != 0 {
                eprintln!("[halo-audio] AudioQueueStart failed ({sst}), rebuilding output queue...");
                // CoreAudio output device/route likely changed (e.g. Bluetooth / CleanShot X audio):
                // salvage queued samples, rebuild the AudioQueue cleanly, and retry once.
                let salvaged: Vec<i16> = if let Ok(mut st) = unsafe { &*eng.shared }.lock() {
                    st.running = false;
                    st.samples.drain(..).collect()
                } else {
                    Vec::new()
                };
                if let Some(old) = guard.take() {
                    destroy_stream_out_engine(old);
                }
                let mut rebuilt = create_stream_out_engine(sr)?;
                if let Ok(mut st) = unsafe { &*rebuilt.shared }.lock() {
                    if !salvaged.is_empty() {
                        st.samples.extend(salvaged);
                    } else {
                        for chunk in pcm_bytes.chunks_exact(2) {
                            st.samples.push_back(i16::from_le_bytes([chunk[0], chunk[1]]));
                        }
                    }
                }
                sst = start_eng(&mut rebuilt);
                if sst != 0 {
                    eprintln!("[halo-audio] AudioQueueStart retry failed ({sst})");
                    if let Ok(mut st) = unsafe { &*rebuilt.shared }.lock() {
                        st.running = false;
                        st.samples.clear();
                    }
                    destroy_stream_out_engine(rebuilt);
                    return Err(format!("启动音频输出队列失败 ({sst})"));
                }
                *guard = Some(rebuilt);
            }
        }

        Ok(())
    }
}

/// Non-blocking immediate barge-in stop called directly from the real-time mic thread.
/// Uses an atomic flag so playback silences even under lock contention, plus truncates queued samples.
#[cfg(target_os = "macos")]
pub fn stream_audio_soft_barge_in() {
    if cfg!(test) {
        return;
    }
    let active_gen = STREAM_OUT_ACTIVE_TURN_GEN.load(Ordering::Acquire);
    if active_gen > 0 {
        STREAM_OUT_BARGED_TURN_GEN.fetch_max(active_gen, Ordering::AcqRel);
    }
    STREAM_OUT_SOFT_STOP.store(true, Ordering::Release);
    PLAYBACK_RMS_BITS.store(0, Ordering::Relaxed);
    PLAYBACK_TAIL_UNTIL_MS.store(0, Ordering::Relaxed);
    crate::voice_dsp::notify_playback_stopped();
    crate::voice::cancel_tts_synthesis_nonblocking();
    if let Ok(mut guard) = stream_out_slot().try_lock()
        && let Some(eng) = guard.as_mut()
        && let Ok(mut st) = unsafe { &*eng.shared }.try_lock()
    {
        st.samples.clear();
        st.was_silent = true;
        st.rebuffering = false;
        st.last_audible_ms = 0;
    }
}

pub fn stream_audio_barged_turn_gen() -> u64 {
    #[cfg(target_os = "macos")]
    {
        STREAM_OUT_BARGED_TURN_GEN.load(Ordering::Acquire)
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

pub fn stream_audio_stop() {
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            return;
        }
        let active_gen = STREAM_OUT_ACTIVE_TURN_GEN.load(Ordering::Acquire);
        if active_gen > 0 {
            STREAM_OUT_BARGED_TURN_GEN.fetch_max(active_gen, Ordering::AcqRel);
        }
        STREAM_OUT_SOFT_STOP.store(false, Ordering::Release);
        PLAYBACK_RMS_BITS.store(0, Ordering::Relaxed);
        PLAYBACK_TAIL_UNTIL_MS.store(0, Ordering::Relaxed);
        crate::voice_dsp::notify_playback_stopped();
        if let Ok(mut guard) = stream_out_slot().lock()
            && let Some(eng) = guard.as_mut()
        {
            if let Ok(mut st) = unsafe { &*eng.shared }.lock() {
                st.play_gen = st.play_gen.wrapping_add(1);
                st.running = false;
                st.was_silent = true;
                st.rebuffering = false;
                st.silent_buffers = 0;
                st.last_audible_ms = 0;
                st.samples.clear();
            }
            unsafe {
                ca::AudioQueueReset(eng.aq);
                ca::AudioQueuePause(eng.aq);
            }
        }
    }
}
