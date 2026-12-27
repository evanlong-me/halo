use std::collections::VecDeque;
use std::ffi::c_void;
use std::ptr;
use crate::voice_dsp;
use super::playback::{stream_audio_buffered_ms, stream_audio_is_active, stream_audio_soft_barge_in, STREAM_OUT_ACTIVE_TURN_GEN, STREAM_OUT_BARGED_TURN_GEN, STREAM_OUT_SOFT_STOP};
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use serde::Serialize;
#[cfg(target_os = "macos")]
use super::ca::ca;
use super::auth::ensure_mic_permission;
use super::devices::*;
use super::playback::current_playback_echo_rms;

// ============================================================================
// 1B. In-Process Live PCM16 Streaming Mic (Full-Duplex Realtime APIs)
// ============================================================================

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamMicPollResult {
    pub active: bool,
    pub level: f64,
    pub gate_open: bool,
    pub barge_in: bool,
    pub speaking: bool,
    pub tts_in_flight: bool,
    pub buffered_ms: u64,
    pub chunks: Vec<String>,
}

#[cfg(target_os = "macos")]
struct StreamMicShared {
    active: bool,
    level: f64,
    gate_open: bool,
    barge_in: bool,
    chunks: VecDeque<String>,
}

#[cfg(target_os = "macos")]
struct StreamCallbackState {
    shared: Arc<Mutex<StreamMicShared>>,
    stopped: AtomicBool,
    generation: u64,
    sample_rate: u32,
}

#[cfg(target_os = "macos")]
struct ActiveStreamMic {
    aq: ca::AudioQueueRef,
    cb_state: *mut StreamCallbackState,
}

#[cfg(target_os = "macos")]
unsafe impl Send for ActiveStreamMic {}

#[cfg(target_os = "macos")]
static STREAM_MIC_SHARED: OnceLock<Arc<Mutex<StreamMicShared>>> = OnceLock::new();
#[cfg(target_os = "macos")]
static STREAM_MIC_SLOT: OnceLock<Mutex<Option<ActiveStreamMic>>> = OnceLock::new();
#[cfg(target_os = "macos")]
static STREAM_MIC_GEN: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "macos")]
static STREAM_MIC_MUTED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
static STREAM_BARGE_IN_ENABLED: AtomicBool = AtomicBool::new(true);

#[cfg(target_os = "macos")]
fn stream_mic_shared() -> &'static Arc<Mutex<StreamMicShared>> {
    STREAM_MIC_SHARED.get_or_init(|| {
        Arc::new(Mutex::new(StreamMicShared {
            active: false,
            level: 0.0,
            gate_open: false,
            barge_in: false,
            chunks: VecDeque::new(),
        }))
    })
}

#[cfg(target_os = "macos")]
fn stream_mic_slot() -> &'static Mutex<Option<ActiveStreamMic>> {
    STREAM_MIC_SLOT.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "macos")]
extern "C" fn stream_input_callback(
    in_user_data: *mut c_void,
    in_aq: ca::AudioQueueRef,
    in_buffer: ca::AudioQueueBufferRef,
    _in_start_time: *const c_void,
    _in_num_packets: u32,
    _in_packet_desc: *const c_void,
) {
    if in_user_data.is_null() || in_buffer.is_null() {
        return;
    }
    let state = unsafe { &*(in_user_data as *const StreamCallbackState) };
    if state.stopped.load(Ordering::Acquire)
        || STREAM_MIC_GEN.load(Ordering::SeqCst) != state.generation
    {
        return;
    }
    let byte_len = unsafe { (*in_buffer).m_audio_data_byte_size as usize };
    let data_ptr = unsafe { (*in_buffer).m_audio_data as *const u8 };
    if byte_len > 0 && !data_ptr.is_null() {
        if STREAM_MIC_MUTED.load(Ordering::Acquire) {
            if let Ok(mut st) = state.shared.lock() {
                st.level = 0.0;
                st.gate_open = false;
                st.barge_in = false;
                st.chunks.clear();
            }
        } else {
            let slice = unsafe { std::slice::from_raw_parts(data_ptr, byte_len) };
            let echo_rms = current_playback_echo_rms();
            let tts_active = stream_audio_is_active() || crate::voice::is_tts_in_flight();
            let processed = crate::voice_dsp::process_live_mic_chunk_with_speaking(
                slice,
                state.sample_rate,
                echo_rms,
                tts_active,
            );

            let allow_barge_in = STREAM_BARGE_IN_ENABLED.load(Ordering::Acquire);
            let effective_barge_in = allow_barge_in && processed.barge_in;
            if effective_barge_in {
                stream_audio_soft_barge_in();
            }

            if let Ok(mut st) = state.shared.lock() {
                st.level = processed.gated_level;
                st.gate_open = processed.gate_open;
                if effective_barge_in {
                    st.barge_in = true;
                }
                if !processed.pcm_bytes.is_empty() {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&processed.pcm_bytes);
                    if st.chunks.len() > 80 {
                        st.chunks.pop_front();
                    }
                    st.chunks.push_back(b64);
                }
            }
        }
    }
    if !state.stopped.load(Ordering::Acquire) {
        unsafe {
            ca::AudioQueueEnqueueBuffer(in_aq, in_buffer, 0, ptr::null());
        }
    }
}

pub fn stream_mic_start(sample_rate: u32) -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = sample_rate;
        Err("实时流式麦克风仅支持 macOS".into())
    }
    #[cfg(target_os = "macos")]
    {
        ensure_mic_permission()?;

        let mut slot = stream_mic_slot()
            .lock()
            .map_err(|_| "stream mic lock poisoned".to_string())?;
        if slot.is_some() {
            return Ok(());
        }

        let sr = sample_rate.clamp(8_000, 48_000);
        STREAM_MIC_MUTED.store(false, Ordering::Release);
        STREAM_BARGE_IN_ENABLED.store(true, Ordering::Release);
        STREAM_OUT_SOFT_STOP.store(false, Ordering::Release);
        if !stream_audio_is_active() {
            STREAM_OUT_ACTIVE_TURN_GEN.store(0, Ordering::Release);
            STREAM_OUT_BARGED_TURN_GEN.store(0, Ordering::Release);
        }
        crate::voice_dsp::reset_stream_state(sr);
        if let Ok(mut st) = stream_mic_shared().lock() {
            st.active = true;
            st.level = 0.0;
            st.gate_open = false;
            st.barge_in = false;
            st.chunks.clear();
        }

        let my_gen = STREAM_MIC_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let cb_state = Box::into_raw(Box::new(StreamCallbackState {
            shared: Arc::clone(stream_mic_shared()),
            stopped: AtomicBool::new(false),
            generation: my_gen,
            sample_rate: sr,
        }));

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
            ca::AudioQueueNewInput(
                &fmt,
                stream_input_callback,
                cb_state as *mut c_void,
                ptr::null(),
                ptr::null(),
                0,
                &mut aq,
            )
        };
        if st != 0 || aq.is_null() {
            unsafe {
                drop(Box::from_raw(cb_state));
            }
            if let Ok(mut sh) = stream_mic_shared().lock() {
                sh.active = false;
            }
            return Err(format!("初始化实时麦克风流失败 ({st})"));
        }

        unsafe {
            bind_queue_to_builtin_mic(aq);
        }

        // ~40ms mono PCM16 chunk per buffer for responsive AEC3 + neural VAD + CAM++ barge-in
        let buf_bytes = (((sr as f64) * 2.0 * 0.04) as u32).max(1280) & !1u32;
        for _ in 0..4 {
            let mut buf: ca::AudioQueueBufferRef = ptr::null_mut();
            let ast = unsafe { ca::AudioQueueAllocateBuffer(aq, buf_bytes, &mut buf) };
            if ast != 0 || buf.is_null() {
                unsafe {
                    ca::AudioQueueDispose(aq, 1);
                    drop(Box::from_raw(cb_state));
                }
                if let Ok(mut sh) = stream_mic_shared().lock() {
                    sh.active = false;
                }
                return Err(format!("分配实时麦克风缓冲失败 ({ast})"));
            }
            unsafe {
                ca::AudioQueueEnqueueBuffer(aq, buf, 0, ptr::null());
            }
        }

        let sst = unsafe { ca::AudioQueueStart(aq, ptr::null()) };
        if sst != 0 {
            unsafe {
                ca::AudioQueueDispose(aq, 1);
                drop(Box::from_raw(cb_state));
            }
            if let Ok(mut sh) = stream_mic_shared().lock() {
                sh.active = false;
            }
            return Err(format!("启动实时麦克风流失败 ({sst})"));
        }

        *slot = Some(ActiveStreamMic { aq, cb_state });
        Ok(())
    }
}

pub fn stream_mic_set_muted(muted: bool) {
    #[cfg(target_os = "macos")]
    {
        STREAM_MIC_MUTED.store(muted, Ordering::Release);
        if muted && let Ok(mut st) = stream_mic_shared().lock() {
            st.level = 0.0;
            st.gate_open = false;
            st.barge_in = false;
            st.chunks.clear();
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = muted;
    }
}

pub fn stream_mic_set_barge_in_enabled(enabled: bool) {
    #[cfg(target_os = "macos")]
    {
        STREAM_BARGE_IN_ENABLED.store(enabled, Ordering::Release);
        if !enabled && let Ok(mut st) = stream_mic_shared().lock() {
            st.barge_in = false;
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = enabled;
    }
}

pub fn stream_mic_poll() -> StreamMicPollResult {
    // Report TRUE audible speaker playback (`stream_audio_is_active()`), NOT silent GPU synthesis
    // pre-roll, so the UI / cursor never displays "正在说话…" when zero sound is coming out,
    // alongside exact CoreAudio buffer depth (`buffered_ms`) and `tts_in_flight` for step pacing.
    let speaking = stream_audio_is_active();
    let tts_in_flight = crate::voice::is_tts_in_flight();
    let buffered_ms = stream_audio_buffered_ms();
    #[cfg(target_os = "macos")]
    {
        if let Ok(mut st) = stream_mic_shared().lock() {
            let chunks: Vec<String> = st.chunks.drain(..).collect();
            let barge_in = st.barge_in;
            st.barge_in = false;
            StreamMicPollResult {
                active: st.active,
                level: st.level,
                gate_open: st.gate_open,
                barge_in,
                speaking,
                tts_in_flight,
                buffered_ms,
                chunks,
            }
        } else {
            StreamMicPollResult {
                active: false,
                level: 0.0,
                gate_open: false,
                barge_in: false,
                speaking,
                tts_in_flight,
                buffered_ms,
                chunks: Vec::new(),
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        StreamMicPollResult {
            active: false,
            level: 0.0,
            gate_open: false,
            barge_in: false,
            speaking,
            tts_in_flight,
            buffered_ms,
            chunks: Vec::new(),
        }
    }
}

pub fn stream_mic_stop() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        STREAM_MIC_MUTED.store(false, Ordering::Release);
        STREAM_MIC_GEN.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut slot) = stream_mic_slot().lock()
            && let Some(active) = slot.take()
        {
            unsafe {
                (*active.cb_state).stopped.store(true, Ordering::Release);
                ca::AudioQueueStop(active.aq, 1);
                ca::AudioQueueDispose(active.aq, 1);
                drop(Box::from_raw(active.cb_state));
            }
        }
        if let Ok(mut st) = stream_mic_shared().lock() {
            st.active = false;
            st.level = 0.0;
            st.barge_in = false;
            st.chunks.clear();
        }
        crate::voice_dsp::release_stream_state();
    }
    Ok(())
}
