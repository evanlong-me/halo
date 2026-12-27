#![allow(unused_imports)]
//! Clean Pure-Rust Real-Time Voice Front-End for Full-Duplex Realtime Models.
//!
//! Architecture (100% continuous, ungated, 1:1 real-time paced):
//!   1. Stateful continuous resampler (`sr <-> 16 kHz`) with phase continuity across chunk
//!      boundaries (zero resampling when `sample_rate == 16_000`; zero boundary clicks at 24 kHz).
//!   2. WebRTC AEC3 + High-Pass Filter + Gentle 6 dB Linear-Aware Noise Suppression
//!      (`aec3::pipelines::linear::LinearPipeline`) driven in strict 1:1 render/capture lockstep
//!      with live speaker playback frames from `audio_native.rs`.
//!   3. Continuous ungated PCM output: every 10 ms frame flows straight to the Realtime WebSocket
//!      so Gemini Live / Gemini Live Duplex / OpenAI Realtime / Qwen-Omni receive unbroken
//!      wall-clock audio for native full-duplex VAD, backchannels, and server barge-in.
//!   4. Non-gating energy/activity metering strictly for cursor waveform & subtle UI state.

use aec3::audio_processing::ns::{NsConfig, SuppressionLevel};
use aec3::nodes::audio::AudioFormat;
use aec3::pipelines::linear::{self as aec_linear, LinearPipeline};
use earshot::Detector as EarshotDetector;
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

const WORK_SR: u32 = 16_000;
const AEC_FRAME_10MS: usize = 160; // 10 ms @ 16 kHz
const EARSHOT_FRAME_16MS: usize = earshot::FRAME_SIZE; // 256 samples = 16 ms @ 16 kHz

#[derive(Debug, Clone)]

pub struct ProcessedMicChunk {
    /// Continuous echo-cancelled PCM16 bytes at the caller's sample rate.
    pub pcm_bytes: Vec<u8>,
    /// Displayable level (0..1) for subtle cursor feedback.
    pub gated_level: f64,
    /// Non-gating local speech activity hint (used only for UI indicators / frame refresh).
    pub gate_open: bool,
    /// Reserved barge-in flag (server-side full-duplex VAD is authoritative).
    pub barge_in: bool,
}

// ============================================================================
// Stateful Continuous Resampler (Zero Chunk-Boundary Discontinuities)
// ============================================================================

pub(super) struct StatefulResampler {
    pub(super) src_sr: u32,
    pub(super) dst_sr: u32,
    /// Fractional sample position into the stream relative to the previous chunk's last sample.
    pub(super) frac_pos: f64,
    pub(super) prev_sample: f32,
    pub(super) initialized: bool,
}

impl StatefulResampler {
    pub(super) fn new(src_sr: u32, dst_sr: u32) -> Self {
        Self {
            src_sr: src_sr.max(8_000),
            dst_sr: dst_sr.max(8_000),
            frac_pos: 0.0,
            prev_sample: 0.0,
            initialized: false,
        }
    }

    pub(super) fn process(&mut self, input: &[f32]) -> Vec<f32> {
        if input.is_empty() {
            return Vec::new();
        }
        if self.src_sr == self.dst_sr {
            self.prev_sample = *input.last().unwrap_or(&0.0);
            self.initialized = true;
            return input.to_vec();
        }

        let step = self.src_sr as f64 / self.dst_sr as f64;
        let est_out = ((input.len() as f64) / step).ceil() as usize + 2;
        let mut out = Vec::with_capacity(est_out);

        if !self.initialized {
            self.prev_sample = input[0];
            self.frac_pos = 0.0;
            self.initialized = true;
        }

        let len = input.len();
        let len_f = len as f64;
        // Virtual indexed stream: index -1 => prev_sample, index 0..len => input[0..len]
        let mut pos = self.frac_pos;
        while pos < len_f {
            let idx = pos.floor() as isize;
            let frac = (pos - idx as f64) as f32;
            let s0 = if idx < 0 {
                self.prev_sample
            } else {
                input[idx as usize]
            };
            let next_idx = idx + 1;
            let s1 = if next_idx < 0 {
                self.prev_sample
            } else if (next_idx as usize) < len {
                input[next_idx as usize]
            } else {
                input[len - 1]
            };
            out.push((s0 + (s1 - s0) * frac).clamp(-1.0, 1.0));
            pos += step;
        }

        self.frac_pos = pos - len_f;
        self.prev_sample = input[len - 1];
        out
    }
}

pub(super) fn frame_rms_f32(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f32 = samples.iter().map(|&x| x * x).sum();
    (sum_sq / samples.len() as f32).sqrt()
}

/// Checks whether a 10ms frame has human-speech-like acoustic texture rather than an impulsive
/// click/knock/keyboard clack or broadband high-frequency hiss/fan noise.
pub(super) fn is_vocal_texture(samples: &[f32], rms: f32) -> bool {
    if samples.len() < 4 || rms <= 1e-5 {
        return false;
    }
    let mut peak = 0.0_f32;
    let mut crossings = 0usize;
    let mut prev = samples[0];
    for &s in samples {
        let a = s.abs();
        if a > peak {
            peak = a;
        }
        if (s >= 0.0 && prev < 0.0) || (s < 0.0 && prev >= 0.0) {
            crossings += 1;
        }
        prev = s;
    }
    let zcr = crossings as f32 / (samples.len() - 1) as f32;
    let crest = peak / rms;
    // Human voiced speech sits in ~100Hz-2500Hz (ZCR 0.010..0.32 @ 16kHz) with moderate crest factor;
    // rejects DC/desk thumps (zcr < 0.010), clicks/hiss (zcr > 0.32), and sharp impulses (crest > 5.5).
    (0.010..=0.32).contains(&zcr) && crest <= 5.5
}

// ============================================================================
// Global Render Reference Queue (Speaker Playback -> WebRTC AEC3)
// ============================================================================

pub(super) struct RenderRefState {
    pub(super) queue: VecDeque<f32>,
    pub(super) resampler: StatefulResampler,
    pub(super) last_sr: u32,
}

pub(super) static RENDER_REF_STATE: OnceLock<Mutex<RenderRefState>> = OnceLock::new();

pub(super) fn render_ref_state() -> &'static Mutex<RenderRefState> {
    RENDER_REF_STATE.get_or_init(|| {
        Mutex::new(RenderRefState {
            queue: VecDeque::with_capacity(WORK_SR as usize / 2),
            resampler: StatefulResampler::new(24_000, WORK_SR),
            last_sr: 24_000,
        })
    })
}

/// Pushes speaker playback samples into the WebRTC AEC3 render reference queue (non-blocking).
/// Called directly from `audio_native::stream_out_callback`.
pub fn push_render_reference_pcm(samples_i16: &[i16], sample_rate: u32) {
    if samples_i16.is_empty() {
        return;
    }
    let sr = sample_rate.max(8_000);
    let f32_src: Vec<f32> = samples_i16.iter().map(|&s| s as f32 / 32768.0).collect();
    if let Ok(mut st) = render_ref_state().try_lock() {
        if st.last_sr != sr {
            st.resampler = StatefulResampler::new(sr, WORK_SR);
            st.last_sr = sr;
        }
        let resampled = st.resampler.process(&f32_src);
        // Keep at most 260 ms of buffered render reference so AEC3 stays tightly synchronized
        const MAX_CAP: usize = (WORK_SR as usize * 26) / 100;
        if st.queue.len() + resampled.len() > MAX_CAP {
            let drop_n = (st.queue.len() + resampled.len()).saturating_sub(MAX_CAP);
            for _ in 0..drop_n.min(st.queue.len()) {
                st.queue.pop_front();
            }
        }
        st.queue.extend(resampled);
    }
}

pub(super) fn clear_render_reference_queue() {
    if let Ok(mut st) = render_ref_state().lock() {
        st.queue.clear();
        st.resampler = StatefulResampler::new(st.last_sr, WORK_SR);
    }
}

pub(super) fn pop_render_reference_10ms() -> Option<[f32; AEC_FRAME_10MS]> {
    if let Ok(mut st) = render_ref_state().try_lock()
        && st.queue.len() >= AEC_FRAME_10MS
    {
        let mut frame = [0.0_f32; AEC_FRAME_10MS];
        for slot in &mut frame {
            *slot = st.queue.pop_front().unwrap_or(0.0);
        }
        return Some(frame);
    }
    None
}

// ============================================================================
// Stateful Continuous WebRTC AEC3 Front-End Processor
// ============================================================================

/// Encapsulates `LinearPipeline` (whose internal graph uses private non-escaping `Rc` packets)
/// so `VoiceFrontEnd` can live safely inside a single `Mutex` without exposing any internal handles.
pub(super) struct SendAecPipeline(pub(super) LinearPipeline);
// SAFETY: `LinearPipeline` owns its entire runtime graph privately and never shares `Rc` clones
// across threads; all accesses to `SendAecPipeline` are strictly serialized through `&mut self`.
unsafe impl Send for SendAecPipeline {}

pub(super) fn build_aec_pipeline() -> Option<SendAecPipeline> {
    let fmt = AudioFormat::ten_ms(WORK_SR, 1);
    aec_linear::builder(fmt, fmt)
        .enable_high_pass_filter(true)
        // Moderate 12 dB WebRTC noise suppression analyzed on linear AEC output suppresses
        // AC/fan/office background noise cleanly while preserving Mandarin tones and voice formants.
        .enable_noise_suppression(true)
        .noise_suppression_config(NsConfig {
            target_level: SuppressionLevel::K12dB,
            analyze_linear_aec_output_when_available: true,
        })
        // Disable AGC2 to avoid pumping room noise during quiet pauses; Realtime models handle
        // natural microphone dynamics cleanly.
        .enable_gain_controller2(false)
        .enable_post_filter(false)
        // Aligned with 4 x 20 ms AudioQueue output ring + macOS HAL acoustic latency.
        .initial_delay_ms(60)
        .build()
        .ok()
        .map(SendAecPipeline)
}

