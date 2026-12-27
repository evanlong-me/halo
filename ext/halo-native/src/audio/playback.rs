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
struct StreamOutShared {
    samples: VecDeque<i16>,
    sample_rate: u32,
    was_silent: bool,
    rebuffering: bool,
    silent_buffers: u32,
    running: bool,
    disposing: bool,
    play_gen: u64,
    last_callback_ms: u64,
}

#[cfg(target_os = "macos")]
struct StreamOutEngine {
    aq: ca::AudioQueueRef,
    sample_rate: u32,
    buffers: Vec<ca::AudioQueueBufferRef>,
    shared: *mut Mutex<StreamOutShared>,
}

#[cfg(target_os = "macos")]
unsafe impl Send for StreamOutEngine {}

#[cfg(target_os = "macos")]
static STREAM_OUT_ENGINE: OnceLock<Mutex<Option<StreamOutEngine>>> = OnceLock::new();
#[cfg(target_os = "macos")]
static PLAYBACK_RMS_BITS: AtomicU32 = AtomicU32::new(0);
#[cfg(target_os = "macos")]
static PLAYBACK_TAIL_UNTIL_MS: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "macos")]
pub(super) static STREAM_OUT_SOFT_STOP: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
pub(super) static STREAM_OUT_ACTIVE_TURN_GEN: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "macos")]
pub(super) static STREAM_OUT_BARGED_TURN_GEN: AtomicU64 = AtomicU64::new(0);

#[cfg(target_os = "macos")]
fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(target_os = "macos")]
pub fn current_playback_echo_rms() -> f32 {
    if STREAM_OUT_SOFT_STOP.load(Ordering::Acquire) {
        return 0.0;
    }
    let now = now_epoch_ms();
    let tail_until = PLAYBACK_TAIL_UNTIL_MS.load(Ordering::Relaxed);
    if now > tail_until {
        return 0.0;
    }
    let raw = f32::from_bits(PLAYBACK_RMS_BITS.load(Ordering::Relaxed));
    // Smoothly decay echo floor across the 260ms room reverberation tail
    let remaining = tail_until.saturating_sub(now) as f32;
    raw * (remaining / 260.0).clamp(0.0, 1.0)
}

#[cfg(target_os = "macos")]
fn stream_out_slot() -> &'static Mutex<Option<StreamOutEngine>> {
    STREAM_OUT_ENGINE.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "macos")]
extern "C" fn stream_out_callback(
    in_user_data: *mut c_void,
    in_aq: ca::AudioQueueRef,
    in_buffer: ca::AudioQueueBufferRef,
) {
    if in_user_data.is_null() || in_buffer.is_null() {
        return;
    }
    let shared = unsafe { &*(in_user_data as *const Mutex<StreamOutShared>) };
    let cap_samples = unsafe { ((*in_buffer).m_audio_data_bytes_capacity as usize) / 2 };
    let dst = unsafe {
        std::slice::from_raw_parts_mut((*in_buffer).m_audio_data as *mut i16, cap_samples)
    };

    let (should_pause, pause_gen, disposing) = if let Ok(mut st) = shared.lock() {
        st.last_callback_ms = now_epoch_ms();
        if st.disposing || !st.running {
            (false, 0, true)
        } else if STREAM_OUT_SOFT_STOP.load(Ordering::Acquire) {
            st.samples.clear();
            dst.fill(0);
            st.was_silent = true;
            st.rebuffering = false;
            st.silent_buffers = st.silent_buffers.saturating_add(1);
            let pause = st.silent_buffers >= 80;
            if pause {
                st.running = false;
            }
            (pause, st.play_gen, false)
        } else if st.samples.is_empty() {
            dst.fill(0);
            st.silent_buffers = st.silent_buffers.saturating_add(1);
            if !st.was_silent {
                st.was_silent = true;
                if crate::voice::is_tts_in_flight() {
                    st.rebuffering = true;
                }
            }
            // Auto-pause after ~1.6s of silence (80 * 20ms) so idle CPU = 0%
            let pause = st.silent_buffers >= 80;
            if pause {
                st.running = false;
                st.rebuffering = false;
            }
            (pause, st.play_gen, false)
        } else {
            // If we hit an underrun mid-utterance while MLX is still synthesizing, accumulate a
            // small 180ms jitter cushion before resuming so brief GPU contention never turns into
            // rapid-fire 20ms-on / 40ms-off choppy stutter.
            let cushion_samples = ((st.sample_rate as usize) * 180) / 1000;
            if st.rebuffering
                && st.samples.len() < cushion_samples
                && crate::voice::is_tts_in_flight()
            {
                dst.fill(0);
                st.silent_buffers = st.silent_buffers.saturating_add(1);
                let pause = st.silent_buffers >= 80;
                if pause {
                    st.running = false;
                    st.rebuffering = false;
                }
                (pause, st.play_gen, false)
            } else {
                st.rebuffering = false;
                let n = st.samples.len().min(cap_samples);
                for slot in dst.iter_mut().take(n) {
                    *slot = st.samples.pop_front().unwrap_or(0);
                }
                if st.was_silent && n > 1 {
                    let ramp = n.min(48);
                    for (i, sample) in dst.iter_mut().take(ramp).enumerate() {
                        let gain = i as f32 / ramp as f32;
                        *sample = ((*sample as f32) * gain) as i16;
                    }
                    st.was_silent = false;
                }
                if n < cap_samples {
                    // Graceful ~2.6ms fade-out before silence so buffer underruns never click/pop.
                    if n > 1 {
                        let fade = n.min(64);
                        let start = n - fade;
                        for i in 0..fade {
                            let gain = ((fade - 1 - i) as f32) / (fade as f32);
                            dst[start + i] = ((dst[start + i] as f32) * gain) as i16;
                        }
                    }
                    dst[n..].fill(0);
                    st.was_silent = true;
                    if crate::voice::is_tts_in_flight() {
                        st.rebuffering = true;
                    }
                }
                st.silent_buffers = 0;
                // Feed live speaker render audio straight into WebRTC AEC3 reference queue
                crate::voice_dsp::push_render_reference_pcm(&dst[..n], st.sample_rate);
                // Track live speaker output RMS + 260ms acoustic tail for residual echo guard
                let mut sum_sq = 0.0_f32;
                for &s in dst.iter().take(n) {
                    let v = s as f32 / 32768.0;
                    sum_sq += v * v;
                }
                let out_rms = (sum_sq / (n.max(1) as f32)).sqrt();
                if out_rms > 0.006 {
                    let prev = f32::from_bits(PLAYBACK_RMS_BITS.load(Ordering::Relaxed));
                    let smoothed = prev * 0.55 + out_rms * 0.45;
                    PLAYBACK_RMS_BITS.store(smoothed.to_bits(), Ordering::Relaxed);
                    PLAYBACK_TAIL_UNTIL_MS.store(now_epoch_ms() + 260, Ordering::Relaxed);
                }
                (false, st.play_gen, false)
            }
        }
    } else {
        (false, 0, true)
    };

    if disposing {
        return;
    }
    if should_pause {
        // Verify generation didn't advance (new playback started on another thread) before pausing
        let still_same_gen = shared
            .lock()
            .map(|st| !st.running && !st.disposing && st.play_gen == pause_gen)
            .unwrap_or(false);
        if still_same_gen {
            unsafe {
                ca::AudioQueuePause(in_aq);
            }
        }
        return;
    }

    unsafe {
        (*in_buffer).m_audio_data_byte_size = (cap_samples * 2) as u32;
        ca::AudioQueueEnqueueBuffer(in_aq, in_buffer, 0, ptr::null());
    }
}

#[cfg(target_os = "macos")]
fn destroy_stream_out_engine(eng: StreamOutEngine) {
    unsafe {
        if let Ok(mut st) = (*eng.shared).lock() {
            st.disposing = true;
            st.running = false;
            st.samples.clear();
        }
        ca::AudioQueueStop(eng.aq, 1);
        ca::AudioQueueDispose(eng.aq, 1);
        drop(Box::from_raw(eng.shared));
    }
}

#[cfg(target_os = "macos")]
fn create_stream_out_engine(sample_rate: u32) -> Result<StreamOutEngine, String> {
    let sr = sample_rate.clamp(8_000, 48_000);
    let shared = Box::into_raw(Box::new(Mutex::new(StreamOutShared {
        samples: VecDeque::with_capacity(sr as usize * 2),
        sample_rate: sr,
        was_silent: true,
        rebuffering: false,
        silent_buffers: 0,
        running: false,
        disposing: false,
        play_gen: 0,
        last_callback_ms: 0,
    })));

    let fmt = ca::AudioStreamBasicDescription {
        m_sample_rate: sr as f64,
        m_format_id: ca::K_AUDIO_FORMAT_LINEAR_PCM,
        m_format_flags: ca::K_AUDIO_FORMAT_FLAG_IS_SIGNED_INTEGER
            | ca::K_AUDIO_FORMAT_FLAG_IS_PACKED,
        m_bytes_per_packet: 2,
        m_frames_per_packet: 1,
        m_bytes_per_frame: 2,
        m_channels_per_frame: 1,
        m_bits_per_channel: 16,
        m_reserved: 0,
    };

    let mut aq: ca::AudioQueueRef = ptr::null_mut();
    let st = unsafe {
        ca::AudioQueueNewOutput(
            &fmt,
            stream_out_callback,
            shared as *mut c_void,
            ptr::null(),
            ptr::null(),
            0,
            &mut aq,
        )
    };
    if st != 0 || aq.is_null() {
        unsafe {
            drop(Box::from_raw(shared));
        }
        return Err(format!("创建音频输出队列失败 ({st})"));
    }

    // 4 x 20ms recycled buffers -> ultra-low latency + gapless playback
    let buf_bytes = (((sr as f64) * 2.0 * 0.020) as u32).max(640) & !1u32;
    let mut buffers = Vec::with_capacity(4);
    for _ in 0..4 {
        let mut buf: ca::AudioQueueBufferRef = ptr::null_mut();
        let ast = unsafe { ca::AudioQueueAllocateBuffer(aq, buf_bytes, &mut buf) };
        if ast != 0 || buf.is_null() {
            unsafe {
                ca::AudioQueueDispose(aq, 1);
                drop(Box::from_raw(shared));
            }
            return Err(format!("分配音频输出缓冲失败 ({ast})"));
        }
        buffers.push(buf);
    }

    Ok(StreamOutEngine {
        aq,
        sample_rate: sr,
        buffers,
        shared,
    })
}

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
            return false;
        }
        st.running && (!st.samples.is_empty() || tail_until > now)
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
                    st.rebuffering = false;
                    st.last_callback_ms = now_epoch_ms();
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
                st.samples.clear();
            }
            unsafe {
                ca::AudioQueueReset(eng.aq);
                ca::AudioQueuePause(eng.aq);
            }
        }
    }
}
