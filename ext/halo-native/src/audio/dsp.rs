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

pub use super::dsp_aec::ProcessedMicChunk;
pub use super::dsp_aec::push_render_reference_pcm;
use super::dsp_aec::*;

pub struct VoiceFrontEnd {
    sample_rate: u32,
    aec: Option<SendAecPipeline>,
    earshot: EarshotDetector,
    earshot_accum: Vec<f32>,
    last_earshot_prob: f32,
    in_resampler: StatefulResampler,
    out_resampler: StatefulResampler,
    capture_16k_accum: VecDeque<f32>,
    noise_floor: f32,
    speech_onset_10ms: usize,
    speech_hangover_10ms: usize,
    speech_active: bool,
    prev_ai_speaking: bool,
}

impl VoiceFrontEnd {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.clamp(8_000, 48_000);
        Self {
            sample_rate: sr,
            aec: build_aec_pipeline(),
            earshot: EarshotDetector::default(),
            earshot_accum: Vec::with_capacity(EARSHOT_FRAME_16MS * 2),
            last_earshot_prob: 0.0,
            in_resampler: StatefulResampler::new(sr, WORK_SR),
            out_resampler: StatefulResampler::new(WORK_SR, sr),
            capture_16k_accum: VecDeque::with_capacity(AEC_FRAME_10MS * 8),
            noise_floor: 0.005,
            speech_onset_10ms: 0,
            speech_hangover_10ms: 0,
            speech_active: false,
            prev_ai_speaking: false,
        }
    }

    pub fn reset(&mut self, sample_rate: u32) {
        clear_render_reference_queue();
        *self = Self::new(sample_rate);
    }

    #[cfg(test)]
    pub fn process_chunk(
        &mut self,
        raw_pcm_bytes: &[u8],
        sample_rate: u32,
        playback_rms: f32,
    ) -> ProcessedMicChunk {
        self.process_chunk_with_speaking(
            raw_pcm_bytes,
            sample_rate,
            playback_rms,
            playback_rms > 0.003,
        )
    }

    pub fn process_chunk_with_speaking(
        &mut self,
        raw_pcm_bytes: &[u8],
        sample_rate: u32,
        playback_rms: f32,
        tts_active: bool,
    ) -> ProcessedMicChunk {
        let sr = sample_rate.clamp(8_000, 48_000);
        if self.sample_rate != sr {
            self.reset(sr);
        }

        let raw_f32: Vec<f32> = raw_pcm_bytes
            .chunks_exact(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0)
            .collect();

        if raw_f32.is_empty() {
            return ProcessedMicChunk {
                pcm_bytes: Vec::new(),
                gated_level: 0.0,
                gate_open: self.speech_active,
                barge_in: false,
            };
        }

        let in_16k = self.in_resampler.process(&raw_f32);
        self.capture_16k_accum.extend(in_16k);

        let available_10ms = self.capture_16k_accum.len() / AEC_FRAME_10MS;
        let mut out_16k: Vec<f32> = Vec::with_capacity(available_10ms * AEC_FRAME_10MS);
        let mut peak_rms = 0.0_f32;
        let speaker_audible = playback_rms > 0.003;
        let ai_speaking = tts_active || speaker_audible;
        let silent_render = [0.0_f32; AEC_FRAME_10MS];
        let mut triggered_barge_in = false;

        while self.capture_16k_accum.len() >= AEC_FRAME_10MS {
            let mut raw_10ms = [0.0_f32; AEC_FRAME_10MS];
            for slot in &mut raw_10ms {
                *slot = self.capture_16k_accum.pop_front().unwrap_or(0.0);
            }

            // Strict 1:1 render/capture lockstep: always feed a render frame (actual speaker
            // audio when playing, explicit silence when idle) so AEC3 delay tracking stays locked.
            let mut clean_10ms = [0.0_f32; AEC_FRAME_10MS];
            let aec_produced = if let Some(ref mut aec) = self.aec {
                let render_frame = pop_render_reference_10ms().unwrap_or(silent_render);
                let _ = aec.0.handle_render_frame(&render_frame);
                aec.0
                    .process_capture_frame(&raw_10ms, &mut clean_10ms)
                    .unwrap_or(false)
            } else {
                false
            };
            if !aec_produced {
                clean_10ms = raw_10ms;
            }

            // Earshot neural VAD on 16ms chunks @ 16 kHz
            self.earshot_accum.extend_from_slice(&clean_10ms);
            while self.earshot_accum.len() >= EARSHOT_FRAME_16MS {
                let p = self.earshot.predict(&self.earshot_accum[..EARSHOT_FRAME_16MS]).as_f32();
                self.last_earshot_prob = 0.72 * p + 0.28 * self.last_earshot_prob;
                self.earshot_accum.drain(0..EARSHOT_FRAME_16MS);
            }

            let rms = frame_rms_f32(&clean_10ms);
            peak_rms = peak_rms.max(rms);
            let vocal_ok = is_vocal_texture(&clean_10ms, rms);

            // Distinguish real audible speaker playback (`speaker_audible`) from silent TTS
            // synthesis pre-roll (`tts_active && !speaker_audible`): only apply echo-adaptive
            // gating when acoustic speaker energy is actually present, and keep barge-in onset
            // snappy (70ms during playback, 30ms when silent) so short interjections ("停/等等/不对")
            // interrupt immediately without clipping opening syllables.
            let is_voiced = if speaker_audible {
                let energy_thresh = (self.noise_floor * 3.0)
                    .max(0.018)
                    .max(playback_rms * 0.18);
                let strong_nearfield = energy_thresh.max(0.14).max(playback_rms * 0.48);
                vocal_ok
                    && rms >= energy_thresh
                    && (self.last_earshot_prob >= 0.55 || rms >= strong_nearfield)
            } else if tts_active {
                // During silent TTS GPU synthesis pre-roll, require slightly firmer voice energy
                // and neural VAD confidence so brief Halo SFX clicks or quiet background leakage
                // don't silently abort incoming TTS before its first word plays.
                let energy_thresh = (self.noise_floor * 3.0).max(0.015);
                vocal_ok
                    && rms >= energy_thresh
                    && (self.last_earshot_prob >= 0.52 || rms >= (energy_thresh * 3.2).max(0.075))
            } else {
                let energy_thresh = (self.noise_floor * 2.6).max(0.011);
                vocal_ok
                    && rms >= energy_thresh
                    && (self.last_earshot_prob >= 0.45 || rms >= (energy_thresh * 3.2).max(0.07))
            };

            // If user was already actively speaking when AI began talking, trigger immediate barge-in
            // so Halo never talks over an in-progress user utterance.
            if self.speech_active && !self.prev_ai_speaking && ai_speaking && is_voiced {
                triggered_barge_in = true;
            }

            if is_voiced {
                self.speech_onset_10ms = self.speech_onset_10ms.saturating_add(1);
                // 70ms during audible speaker output, 50ms during silent TTS pre-roll/inter-clause
                // gap (rejects 30-40ms transient knocks while catching crisp short interjections),
                // and 30ms when idle.
                let required_onset = if speaker_audible {
                    7
                } else if tts_active {
                    5
                } else {
                    3
                };
                if self.speech_active || self.speech_onset_10ms >= required_onset {
                    if !self.speech_active && ai_speaking {
                        triggered_barge_in = true;
                    }
                    self.speech_active = true;
                    self.speech_hangover_10ms = 32; // 320 ms crisp natural pause hangover
                }
            } else {
                let decay = 1;
                self.speech_onset_10ms = self.speech_onset_10ms.saturating_sub(decay);
                if self.speech_hangover_10ms > 0 {
                    self.speech_hangover_10ms -= 1;
                    if self.speech_hangover_10ms == 0 {
                        self.speech_active = false;
                    }
                } else {
                    self.speech_active = false;
                }
            }
            self.prev_ai_speaking = ai_speaking;

            if !self.speech_active && !ai_speaking {
                let alpha = if rms < self.noise_floor { 0.10 } else { 0.020 };
                self.noise_floor = (self.noise_floor * (1.0 - alpha) + rms * alpha)
                    .clamp(0.0015, 0.040);
            }

            // Always stream continuous, unbroken PCM
            out_16k.extend_from_slice(&clean_10ms);
        }

        let pcm_bytes = if out_16k.is_empty() {
            Vec::new()
        } else {
            let out_native = self.out_resampler.process(&out_16k);
            let mut bytes = Vec::with_capacity(out_native.len() * 2);
            for s in out_native {
                let q = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
                bytes.extend_from_slice(&q.to_le_bytes());
            }
            bytes
        };

        ProcessedMicChunk {
            pcm_bytes,
            gated_level: if self.speech_active {
                (peak_rms as f64 * 4.5).clamp(0.06, 1.0)
            } else {
                (peak_rms as f64 * 2.2).clamp(0.0, 0.12)
            },
            gate_open: self.speech_active,
            barge_in: triggered_barge_in,
        }
    }
}

// ============================================================================
// Global Shared DSP Manager
// ============================================================================

struct GlobalVoiceDsp {
    /// Lazily allocated only while a live realtime audio stream is active; released on stop.
    front_end: Option<VoiceFrontEnd>,
}

static GLOBAL_DSP: OnceLock<Mutex<GlobalVoiceDsp>> = OnceLock::new();

fn global_dsp() -> &'static Mutex<GlobalVoiceDsp> {
    GLOBAL_DSP.get_or_init(|| Mutex::new(GlobalVoiceDsp { front_end: None }))
}

pub fn reset_stream_state(sample_rate: u32) {
    clear_render_reference_queue();
    if let Ok(mut g) = global_dsp().lock() {
        g.front_end = Some(VoiceFrontEnd::new(sample_rate));
    }
}

/// Called on explicit stop / barge-in reset when speaker hardware output is immediately halted.
pub fn notify_playback_stopped() {
    clear_render_reference_queue();
}

pub fn release_stream_state() {
    clear_render_reference_queue();
    if let Ok(mut g) = global_dsp().lock() {
        g.front_end = None;
    }
}

pub fn process_live_mic_chunk_with_speaking(
    raw_pcm_bytes: &[u8],
    sample_rate: u32,
    playback_rms: f32,
    tts_active: bool,
) -> ProcessedMicChunk {
    if let Ok(mut g) = global_dsp().lock() {
        let fe = g
            .front_end
            .get_or_insert_with(|| VoiceFrontEnd::new(sample_rate));
        fe.process_chunk_with_speaking(raw_pcm_bytes, sample_rate, playback_rms, tts_active)
    } else {
        ProcessedMicChunk {
            pcm_bytes: raw_pcm_bytes.to_vec(),
            gated_level: 0.0,
            gate_open: false,
            barge_in: false,
        }
    }
}

#[cfg(test)]
pub fn test_guard() -> std::sync::MutexGuard<'static, ()> {
    static TEST_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    let guard = TEST_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    clear_render_reference_queue();
    guard
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synth_voiced_pcm16(ms: usize, amp: f32) -> Vec<u8> {
        let samples = (WORK_SR as usize * ms) / 1000;
        let mut out = Vec::with_capacity(samples * 2);
        for i in 0..samples {
            let t = i as f32 / WORK_SR as f32;
            // Rich multi-harmonic human-like voiced waveform (220Hz + 440Hz + 660Hz)
            let v = (2.0 * std::f32::consts::PI * 220.0 * t).sin() * 0.55
                + (2.0 * std::f32::consts::PI * 440.0 * t).sin() * 0.30
                + (2.0 * std::f32::consts::PI * 660.0 * t).sin() * 0.15;
            let q = (v * amp * 32767.0).clamp(-32768.0, 32767.0) as i16;
            out.extend_from_slice(&q.to_le_bytes());
        }
        out
    }

    #[test]
    fn silent_tts_preroll_triggers_snappy_barge_in_within_70ms_and_rejects_30ms_knock() {
        let _guard = test_guard();
        let mut fe = VoiceFrontEnd::new(16_000);
        let brief_30ms = synth_voiced_pcm16(30, 0.25);
        let res_brief = fe.process_chunk_with_speaking(&brief_30ms, 16_000, 0.0, true);
        assert!(!res_brief.barge_in, "30ms transient must not false-barge-in during TTS pre-roll");

        let mut fe2 = VoiceFrontEnd::new(16_000);
        // 80ms of clear speech while TTS is synthesizing (`tts_active=true`) but speaker is silent
        let speech = synth_voiced_pcm16(80, 0.35);
        let res = fe2.process_chunk_with_speaking(&speech, 16_000, 0.0, true);
        assert!(res.gate_open, "should open VAD gate quickly during silent TTS pre-roll");
        assert!(res.barge_in, "should trigger immediate barge-in within 80ms during silent TTS pre-roll");
    }

    #[test]
    fn audible_playback_barge_in_triggers_within_80ms_and_rejects_quiet_noise() {
        let _guard = test_guard();
        let mut fe = VoiceFrontEnd::new(16_000);
        let quiet = synth_voiced_pcm16(80, 0.008);
        let res_quiet = fe.process_chunk_with_speaking(&quiet, 16_000, 0.08, true);
        assert!(!res_quiet.barge_in, "quiet residual signal must not false-barge-in");

        let nearfield = synth_voiced_pcm16(80, 0.35);
        let res_speech = fe.process_chunk_with_speaking(&nearfield, 16_000, 0.08, true);
        assert!(res_speech.gate_open, "nearfield speech should open gate during playback");
        assert!(res_speech.barge_in, "nearfield speech should trigger barge-in within 80ms");
    }
}
