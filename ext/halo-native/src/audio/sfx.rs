use std::ffi::c_void;
use std::ptr;
use std::f64::consts::PI;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "macos")]
use super::ca::ca;

// ============================================================================
// 3. In-Process Polyphonic Synthesized UI Sound Effects (48kHz Stereo Float32)
// ============================================================================

#[cfg(target_os = "macos")]
const SFX_SAMPLE_RATE: f64 = 48_000.0;

#[cfg(target_os = "macos")]
struct SfxBuffer {
    /// Interleaved stereo Float32 samples [L0, R0, L1, R1, ...]
    interleaved: Vec<f32>,
}

#[cfg(target_os = "macos")]
struct ActiveSfxVoice {
    buf: Arc<SfxBuffer>,
    offset: usize, // in interleaved floats (always even)
}

#[cfg(target_os = "macos")]
struct SfxMixerShared {
    voices: Vec<ActiveSfxVoice>,
    silent_buffers: u32,
    running: bool,
    play_gen: u64,
}

#[cfg(target_os = "macos")]
struct SfxEngine {
    aq: ca::AudioQueueRef,
    buffers: Vec<ca::AudioQueueBufferRef>,
    shared: *mut Mutex<SfxMixerShared>,
    library: HashMap<&'static str, Arc<SfxBuffer>>,
}

#[cfg(target_os = "macos")]
unsafe impl Send for SfxEngine {}

#[cfg(target_os = "macos")]
static SFX_ENGINE: OnceLock<Mutex<Option<SfxEngine>>> = OnceLock::new();

#[cfg(target_os = "macos")]
fn add_tone(
    l: &mut [f32],
    r: &mut [f32],
    start_sec: f64,
    dur_sec: f64,
    freq_start: f64,
    freq_end: f64,
    amp: f64,
    attack_sec: f64,
    decay_rate: f64,
    harmonic2: f64,
    pan: f64,
) {
    let total = l.len();
    let start_idx = (start_sec * SFX_SAMPLE_RATE) as usize;
    let dur_frames = (dur_sec * SFX_SAMPLE_RATE) as usize;
    if start_idx >= total {
        return;
    }
    let end_idx = (start_idx + dur_frames).min(total);
    let gain_l = (0.5 * (1.0 - pan)).sqrt();
    let gain_r = (0.5 * (1.0 + pan)).sqrt();
    let mut phase = 0.0f64;
    let mut phase2 = 0.0f64;

    for i in start_idx..end_idx {
        let t = (i - start_idx) as f64 / SFX_SAMPLE_RATE;
        let u = if dur_sec > 0.0 { t / dur_sec } else { 1.0 };
        let freq = freq_start + (freq_end - freq_start) * u;
        phase += (std::f64::consts::TAU * freq) / SFX_SAMPLE_RATE;
        phase2 += (std::f64::consts::TAU * freq * 2.0) / SFX_SAMPLE_RATE;

        let attack = if attack_sec > 0.0 {
            (t / attack_sec).min(1.0)
        } else {
            1.0
        };
        let tail = if u > 0.85 {
            (((u - 0.85) / 0.15) * std::f64::consts::FRAC_PI_2).cos()
        } else {
            1.0
        };
        let env = attack * (-decay_rate * t).exp() * tail;
        let sample = (phase.sin() + harmonic2 * phase2.sin()) * amp * env;
        l[i] += (sample * gain_l) as f32;
        r[i] += (sample * gain_r) as f32;
    }
}

#[cfg(target_os = "macos")]
fn add_click_transient(l: &mut [f32], r: &mut [f32], start_sec: f64, amp: f64) {
    let total = l.len();
    let start_idx = (start_sec * SFX_SAMPLE_RATE) as usize;
    let dur_frames = (0.014 * SFX_SAMPLE_RATE) as usize;
    if start_idx >= total {
        return;
    }
    let end_idx = (start_idx + dur_frames).min(total);

    let mut rng: u32 = 0x5A17_C0DE;
    let mut prev = 0.0f64;
    for i in start_idx..end_idx {
        let t = (i - start_idx) as f64 / SFX_SAMPLE_RATE;
        rng = rng.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let white = ((rng >> 8) as f64 / 16_777_216.0) * 2.0 - 1.0;
        let hp = white - 0.72 * prev;
        prev = white;
        let env = (-420.0 * t).exp();
        let s = (hp * amp * env) as f32;
        l[i] += s;
        r[i] += s;
    }
}

#[cfg(target_os = "macos")]
fn build_sfx_buffer(dur_sec: f64, render: impl FnOnce(&mut [f32], &mut [f32])) -> Arc<SfxBuffer> {
    let frames = (dur_sec * SFX_SAMPLE_RATE).ceil() as usize;
    let mut l = vec![0.0f32; frames];
    let mut r = vec![0.0f32; frames];
    render(&mut l, &mut r);

    let mut interleaved = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        interleaved.push(l[i].tanh().clamp(-0.95, 0.95));
        interleaved.push(r[i].tanh().clamp(-0.95, 0.95));
    }
    Arc::new(SfxBuffer { interleaved })
}

#[cfg(target_os = "macos")]
fn synthesize_sfx_library() -> HashMap<&'static str, Arc<SfxBuffer>> {
    let mut lib = HashMap::new();
    lib.insert(
        "click",
        build_sfx_buffer(0.045, |l, r| {
            add_click_transient(l, r, 0.0, 0.24);
            add_tone(l, r, 0.0, 0.032, 1380.0, 620.0, 0.16, 0.001, 140.0, 0.18, 0.0);
            add_tone(l, r, 0.002, 0.036, 420.0, 240.0, 0.14, 0.001, 120.0, 0.08, 0.0);
        }),
    );
    lib.insert(
        "confirm",
        build_sfx_buffer(0.085, |l, r| {
            add_tone(l, r, 0.0, 0.070, 740.0, 880.0, 0.18, 0.002, 52.0, 0.14, 0.0);
            add_tone(l, r, 0.0, 0.040, 1480.0, 1480.0, 0.06, 0.001, 95.0, 0.0, 0.05);
        }),
    );
    lib.insert(
        "back",
        build_sfx_buffer(0.090, |l, r| {
            add_tone(l, r, 0.0, 0.048, 660.0, 560.0, 0.14, 0.002, 65.0, 0.10, -0.05);
            add_tone(l, r, 0.022, 0.062, 495.0, 440.0, 0.15, 0.002, 52.0, 0.08, -0.08);
        }),
    );
    lib.insert(
        "send",
        build_sfx_buffer(0.140, |l, r| {
            add_tone(l, r, 0.0, 0.085, 587.3, 620.0, 0.15, 0.003, 40.0, 0.12, -0.06);
            add_tone(l, r, 0.036, 0.100, 880.0, 910.0, 0.17, 0.003, 32.0, 0.14, 0.08);
        }),
    );
    lib.insert(
        "point",
        build_sfx_buffer(0.160, |l, r| {
            add_tone(l, r, 0.0, 0.140, 1046.5, 1046.5, 0.14, 0.003, 28.0, 0.16, 0.0);
            add_tone(l, r, 0.028, 0.125, 1318.5, 1318.5, 0.11, 0.004, 30.0, 0.10, 0.08);
        }),
    );
    lib.insert(
        "ptt_start",
        build_sfx_buffer(0.095, |l, r| {
            add_tone(l, r, 0.0, 0.080, 440.0, 660.0, 0.18, 0.004, 42.0, 0.12, 0.0);
            add_tone(l, r, 0.024, 0.065, 880.0, 940.0, 0.10, 0.003, 52.0, 0.06, 0.04);
        }),
    );
    lib.insert(
        "ptt_stop",
        build_sfx_buffer(0.085, |l, r| {
            add_tone(l, r, 0.0, 0.072, 620.0, 440.0, 0.16, 0.003, 48.0, 0.10, 0.0);
        }),
    );
    lib.insert(
        "call_start",
        build_sfx_buffer(0.240, |l, r| {
            add_tone(l, r, 0.0, 0.130, 523.25, 523.25, 0.14, 0.004, 24.0, 0.12, -0.10);
            add_tone(l, r, 0.045, 0.140, 659.25, 659.25, 0.15, 0.004, 22.0, 0.12, 0.0);
            add_tone(l, r, 0.090, 0.145, 783.99, 783.99, 0.16, 0.004, 20.0, 0.14, 0.10);
        }),
    );
    lib.insert(
        "call_end",
        build_sfx_buffer(0.190, |l, r| {
            add_tone(l, r, 0.0, 0.105, 659.25, 640.0, 0.14, 0.004, 28.0, 0.10, 0.06);
            add_tone(l, r, 0.055, 0.130, 493.88, 466.16, 0.15, 0.004, 24.0, 0.08, -0.06);
        }),
    );
    lib.insert(
        "done",
        build_sfx_buffer(0.220, |l, r| {
            add_tone(l, r, 0.0, 0.130, 587.33, 587.33, 0.14, 0.004, 24.0, 0.12, -0.06);
            add_tone(l, r, 0.055, 0.160, 987.77, 987.77, 0.15, 0.004, 20.0, 0.12, 0.08);
        }),
    );
    lib.insert(
        "stop",
        build_sfx_buffer(0.120, |l, r| {
            add_tone(l, r, 0.0, 0.055, 360.0, 280.0, 0.17, 0.002, 58.0, 0.08, 0.0);
            add_tone(l, r, 0.048, 0.065, 270.0, 220.0, 0.15, 0.002, 52.0, 0.06, 0.0);
        }),
    );
    lib.insert(
        "key",
        build_sfx_buffer(0.024, |l, r| {
            // Crisp, warm tactile mechanical/MacBook keycap click (variant 1)
            add_click_transient(l, r, 0.0, 0.055);
            add_tone(l, r, 0.0, 0.014, 1180.0, 560.0, 0.072, 0.0006, 200.0, 0.10, -0.06);
            add_tone(l, r, 0.0, 0.020, 290.0, 175.0, 0.062, 0.0008, 135.0, 0.06, -0.04);
        }),
    );
    lib.insert(
        "key2",
        build_sfx_buffer(0.024, |l, r| {
            // Crisp, warm tactile mechanical/MacBook keycap click (variant 2)
            add_click_transient(l, r, 0.0, 0.050);
            add_tone(l, r, 0.0, 0.014, 1290.0, 610.0, 0.068, 0.0006, 205.0, 0.09, 0.0);
            add_tone(l, r, 0.0, 0.020, 315.0, 188.0, 0.058, 0.0008, 140.0, 0.05, 0.0);
        }),
    );
    lib.insert(
        "key3",
        build_sfx_buffer(0.024, |l, r| {
            // Crisp, warm tactile mechanical/MacBook keycap click (variant 3)
            add_click_transient(l, r, 0.0, 0.052);
            add_tone(l, r, 0.0, 0.014, 1110.0, 520.0, 0.070, 0.0006, 195.0, 0.10, 0.06);
            add_tone(l, r, 0.0, 0.020, 272.0, 165.0, 0.060, 0.0008, 132.0, 0.06, 0.04);
        }),
    );
    lib.insert(
        "error",
        build_sfx_buffer(0.150, |l, r| {
            add_tone(l, r, 0.0, 0.070, 330.0, 311.1, 0.16, 0.003, 42.0, 0.14, -0.04);
            add_tone(l, r, 0.058, 0.088, 277.2, 246.9, 0.16, 0.003, 36.0, 0.12, 0.04);
        }),
    );
    lib
}

#[cfg(target_os = "macos")]
extern "C" fn sfx_out_callback(
    in_user_data: *mut c_void,
    in_aq: ca::AudioQueueRef,
    in_buffer: ca::AudioQueueBufferRef,
) {
    if in_user_data.is_null() || in_buffer.is_null() {
        return;
    }
    let shared = unsafe { &*(in_user_data as *const Mutex<SfxMixerShared>) };
    let cap_floats = unsafe { ((*in_buffer).m_audio_data_bytes_capacity as usize) / 4 };
    let dst = unsafe {
        std::slice::from_raw_parts_mut((*in_buffer).m_audio_data as *mut f32, cap_floats)
    };
    dst.fill(0.0);

    let (should_pause, pause_gen) = if let Ok(mut st) = shared.lock() {
        if !st.running {
            return;
        }
        if st.voices.is_empty() {
            st.silent_buffers = st.silent_buffers.saturating_add(1);
            // Auto-pause after ~1.2s of silence (120 * 10ms)
            if st.silent_buffers >= 120 {
                st.running = false;
                (true, st.play_gen)
            } else {
                (false, st.play_gen)
            }
        } else {
            st.silent_buffers = 0;
            for voice in &mut st.voices {
                let src = &voice.buf.interleaved;
                if voice.offset < src.len() {
                    let avail = (src.len() - voice.offset).min(cap_floats);
                    for i in 0..avail {
                        dst[i] += src[voice.offset + i];
                    }
                    voice.offset += avail;
                }
            }
            st.voices.retain(|v| v.offset < v.buf.interleaved.len());
            for sample in dst.iter_mut() {
                *sample = sample.clamp(-0.98, 0.98);
            }
            (false, st.play_gen)
        }
    } else {
        return;
    };

    if should_pause {
        let still_same_gen = shared
            .lock()
            .map(|st| !st.running && st.play_gen == pause_gen)
            .unwrap_or(false);
        if still_same_gen {
            unsafe {
                ca::AudioQueuePause(in_aq);
            }
        }
        return;
    }

    unsafe {
        (*in_buffer).m_audio_data_byte_size = (cap_floats * 4) as u32;
        ca::AudioQueueEnqueueBuffer(in_aq, in_buffer, 0, ptr::null());
    }
}

#[cfg(target_os = "macos")]
fn create_sfx_engine() -> Result<SfxEngine, String> {
    let shared = Box::into_raw(Box::new(Mutex::new(SfxMixerShared {
        voices: Vec::with_capacity(8),
        silent_buffers: 0,
        running: false,
        play_gen: 0,
    })));

    let fmt = ca::AudioStreamBasicDescription {
        m_sample_rate: SFX_SAMPLE_RATE,
        m_format_id: ca::K_AUDIO_FORMAT_LINEAR_PCM,
        m_format_flags: ca::K_AUDIO_FORMAT_FLAG_IS_FLOAT | ca::K_AUDIO_FORMAT_FLAG_IS_PACKED,
        m_bytes_per_packet: 8,
        m_frames_per_packet: 1,
        m_bytes_per_frame: 8,
        m_channels_per_frame: 2,
        m_bits_per_channel: 32,
        m_reserved: 0,
    };

    let mut aq: ca::AudioQueueRef = ptr::null_mut();
    let st = unsafe {
        ca::AudioQueueNewOutput(
            &fmt,
            sfx_out_callback,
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
        return Err(format!("创建 SFX 音频队列失败 ({st})"));
    }

    // 3 x 10ms stereo Float32 buffers = 480 frames * 8 bytes = 3840 bytes (<10ms latency)
    let buf_bytes = 480 * 8;
    let mut buffers = Vec::with_capacity(3);
    for _ in 0..3 {
        let mut buf: ca::AudioQueueBufferRef = ptr::null_mut();
        let ast = unsafe { ca::AudioQueueAllocateBuffer(aq, buf_bytes, &mut buf) };
        if ast != 0 || buf.is_null() {
            unsafe {
                ca::AudioQueueDispose(aq, 1);
                drop(Box::from_raw(shared));
            }
            return Err(format!("分配 SFX 音频缓冲失败 ({ast})"));
        }
        buffers.push(buf);
    }

    Ok(SfxEngine {
        aq,
        buffers,
        shared,
        library: synthesize_sfx_library(),
    })
}

pub fn sfx_play(sound: &str) -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = sound;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let slot = SFX_ENGINE.get_or_init(|| Mutex::new(None));
        let mut guard = slot
            .lock()
            .map_err(|_| "sfx engine lock poisoned".to_string())?;
        if guard.is_none() {
            *guard = Some(create_sfx_engine()?);
        }
        let Some(eng) = guard.as_mut() else {
            return Ok(());
        };
        let Some(buf) = eng.library.get(sound).cloned() else {
            return Ok(());
        };

        let mut need_start = false;
        {
            let mut st = unsafe { &*eng.shared }
                .lock()
                .map_err(|_| "sfx mixer lock poisoned".to_string())?;
            if st.voices.len() >= 6 {
                st.voices.remove(0);
            }
            st.voices.push(ActiveSfxVoice { buf, offset: 0 });
            st.silent_buffers = 0;
            if !st.running {
                need_start = true;
            }
        }

        if need_start {
            // Stop synchronously while running==false so flushed callbacks do not re-enqueue
            unsafe {
                ca::AudioQueueStop(eng.aq, 1);
            }
            if let Ok(mut st) = unsafe { &*eng.shared }.lock() {
                st.play_gen = st.play_gen.wrapping_add(1);
                st.running = true;
            }
            unsafe {
                for &b in &eng.buffers {
                    sfx_out_callback(eng.shared as *mut c_void, eng.aq, b);
                }
                let _ = ca::AudioQueueStart(eng.aq, ptr::null());
            }
        }
        Ok(())
    }
}
