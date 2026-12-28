//! Pure-Rust audio preprocessing for Qwen3-ASR:
//! - PCM16 LE → `f32` conversion
//! - Adaptive RMS silence compaction (matching `qwen_asr.c --skip-silence`)
//! - 128-bin Slaney log-mel spectrogram via `rustfft` (WhisperFeatureExtractor with dynamic max)

use std::sync::OnceLock;

use rustfft::FftPlanner;
use rustfft::num_complex::Complex;

pub(super) const SAMPLE_RATE: usize = 16_000;
pub(super) const N_MEL: usize = 128;
pub(super) const HOP_LENGTH: usize = 160;
pub(super) const WIN_LENGTH: usize = 400;
pub(super) const N_FFT: usize = 400;
pub(super) const N_FREQ: usize = N_FFT / 2 + 1; // 201 bins

pub(super) fn pcm16_le_to_f32(pcm: &[u8]) -> Vec<f32> {
    pcm.chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0)
        .collect()
}

/// Drops long silent spans while preserving short pauses and speech edge margins.
/// Exact port of `compact_silence` in `qwen_asr.c`.
pub(super) fn compact_silence(samples: &[f32]) -> Vec<f32> {
    if samples.is_empty() {
        return Vec::new();
    }

    const WIN: usize = 160; // 10 ms at 16 kHz
    const BASE_THRESH: f32 = 0.002; // ~ -54 dBFS
    const MAX_THRESH: f32 = 0.025; // avoid over-aggressive clipping
    const SMOOTH_ALPHA: f32 = 0.2;
    const MIN_VOICE_WINDOWS: usize = 5; // reject <50ms spikes
    const PAD_VOICE_WINDOWS: usize = 3; // keep 30ms around speech edges
    const PASS_WINDOWS: usize = 60; // keep first 600ms of silence

    let n_win = samples.len().div_ceil(WIN);
    if n_win < 20 {
        return samples.to_vec();
    }

    let mut rms_vals = Vec::with_capacity(n_win);
    for w in 0..n_win {
        let start = w * WIN;
        let end = (start + WIN).min(samples.len());
        let slice = &samples[start..end];
        let energy: f32 = slice.iter().map(|&v| v * v).sum();
        rms_vals.push((energy / slice.len().max(1) as f32).sqrt());
    }

    let mut smooth_vals = Vec::with_capacity(n_win);
    let mut smooth = rms_vals[0];
    for &rms in &rms_vals {
        smooth = (1.0 - SMOOTH_ALPHA) * smooth + SMOOTH_ALPHA * rms;
        smooth_vals.push(smooth);
    }

    let mut sorted = smooth_vals.clone();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let p25 = ((n_win - 1) as f32 * 0.25) as usize;
    let thresh = (sorted[p25] * 1.8).clamp(BASE_THRESH, MAX_THRESH);

    let mut is_voice: Vec<bool> = smooth_vals.iter().map(|&v| v > thresh).collect();

    // Suppress very short impulsive spikes (<50ms).
    let mut i = 0;
    while i < n_win {
        if !is_voice[i] {
            i += 1;
            continue;
        }
        let mut j = i + 1;
        while j < n_win && is_voice[j] {
            j += 1;
        }
        if j - i < MIN_VOICE_WINDOWS {
            for flag in &mut is_voice[i..j] {
                *flag = false;
            }
        }
        i = j;
    }

    let mut padded = vec![false; n_win];
    for (w, &active) in is_voice.iter().enumerate() {
        if !active {
            continue;
        }
        let a = w.saturating_sub(PAD_VOICE_WINDOWS);
        let b = (w + PAD_VOICE_WINDOWS).min(n_win - 1);
        for flag in &mut padded[a..=b] {
            *flag = true;
        }
    }

    let mut out = Vec::with_capacity(samples.len());
    let mut silence_count = 0usize;
    for (w, &keep_voice) in padded.iter().enumerate() {
        let start = w * WIN;
        let end = (start + WIN).min(samples.len());
        if keep_voice {
            out.extend_from_slice(&samples[start..end]);
            silence_count = 0;
        } else {
            silence_count += 1;
            if silence_count <= PASS_WINDOWS {
                out.extend_from_slice(&samples[start..end]);
            }
        }
    }

    if out.is_empty() {
        let keep = samples.len().min(SAMPLE_RATE / 2);
        return samples[..keep].to_vec();
    }
    out
}

fn hertz_to_mel(freq: f64) -> f64 {
    const MIN_LOG_HERTZ: f64 = 1000.0;
    const MIN_LOG_MEL: f64 = 15.0;
    let logstep = 27.0 / 6.4_f64.ln();
    if freq >= MIN_LOG_HERTZ {
        MIN_LOG_MEL + (freq / MIN_LOG_HERTZ).ln() * logstep
    } else {
        3.0 * freq / 200.0
    }
}

fn mel_to_hertz(mels: f64) -> f64 {
    const MIN_LOG_HERTZ: f64 = 1000.0;
    const MIN_LOG_MEL: f64 = 15.0;
    let logstep = 6.4_f64.ln() / 27.0;
    if mels >= MIN_LOG_MEL {
        MIN_LOG_HERTZ * (logstep * (mels - MIN_LOG_MEL)).exp()
    } else {
        200.0 * mels / 3.0
    }
}

fn mel_filters() -> &'static [f32] {
    static FILTERS: OnceLock<Vec<f32>> = OnceLock::new();
    FILTERS.get_or_init(|| {
        let mut filters = vec![0.0_f32; N_MEL * N_FREQ];
        let fft_freqs: Vec<f64> = (0..N_FREQ)
            .map(|i| i as f64 * (SAMPLE_RATE as f64 / 2.0) / (N_FREQ - 1) as f64)
            .collect();

        let mel_min = hertz_to_mel(0.0);
        let mel_max = hertz_to_mel(SAMPLE_RATE as f64 / 2.0);
        let filter_freqs: Vec<f64> = (0..(N_MEL + 2))
            .map(|i| mel_to_hertz(mel_min + (mel_max - mel_min) * i as f64 / (N_MEL + 1) as f64))
            .collect();
        let filter_diff: Vec<f64> = (0..(N_MEL + 1))
            .map(|i| {
                let d = filter_freqs[i + 1] - filter_freqs[i];
                if d == 0.0 { 1e-6 } else { d }
            })
            .collect();

        for m in 0..N_MEL {
            let enorm = 2.0 / (filter_freqs[m + 2] - filter_freqs[m]);
            for f in 0..N_FREQ {
                let down = (fft_freqs[f] - filter_freqs[m]) / filter_diff[m];
                let up = (filter_freqs[m + 2] - fft_freqs[f]) / filter_diff[m + 1];
                let val = down.min(up).max(0.0) * enorm;
                filters[m * N_FREQ + f] = val as f32;
            }
        }
        filters
    })
}

fn hann_window() -> &'static [f32] {
    static WINDOW: OnceLock<Vec<f32>> = OnceLock::new();
    WINDOW.get_or_init(|| {
        (0..WIN_LENGTH)
            .map(|i| {
                0.5 * (1.0 - (2.0 * std::f32::consts::PI * i as f32 / WIN_LENGTH as f32).cos())
            })
            .collect()
    })
}

/// Computes Qwen3-ASR log-mel spectrogram in row-major `[N_MEL, n_frames]` layout.
/// Uses dynamic maximum clamping (`max(val, global_max - 8.0)`) and `(val + 4.0) / 4.0` scaling.
pub(super) fn mel_spectrogram(samples: &[f32]) -> Result<(Vec<f32>, usize), String> {
    let n_samples = samples.len();
    if n_samples == 0 {
        return Err("audio too short for mel spectrogram (0 samples)".to_string());
    }

    let pad_len = N_FFT / 2;
    let padded_len = n_samples + 2 * pad_len;
    let mut padded = vec![0.0_f32; padded_len];

    // Reflect padding on left edge
    for (i, dst) in padded[..pad_len].iter_mut().enumerate() {
        let src = pad_len - i;
        if src < n_samples {
            *dst = samples[src];
        }
    }
    padded[pad_len..pad_len + n_samples].copy_from_slice(samples);
    // Reflect padding on right edge
    for i in 0..pad_len {
        let src_offset = i + 2;
        if n_samples >= src_offset {
            padded[pad_len + n_samples + i] = samples[n_samples - src_offset];
        }
    }

    if padded_len < N_FFT {
        return Err(format!("audio too short for mel spectrogram ({n_samples} samples)"));
    }
    // Drops the trailing frame to match WhisperFeatureExtractor / qwen_asr_audio.c.
    let n_frames = (padded_len - N_FFT) / HOP_LENGTH;
    if n_frames == 0 {
        return Err(format!("audio too short for mel spectrogram ({n_samples} samples)"));
    }

    let filters = mel_filters();
    let window = hann_window();
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(N_FFT);

    let mut mel = vec![0.0_f32; N_MEL * n_frames];
    let mut buf = vec![Complex::new(0.0_f32, 0.0_f32); N_FFT];
    let mut power = [0.0_f32; N_FREQ];
    let mut global_max = f32::NEG_INFINITY;

    for t in 0..n_frames {
        let start = t * HOP_LENGTH;
        for (i, slot) in buf.iter_mut().enumerate() {
            slot.re = padded[start + i] * window[i];
            slot.im = 0.0;
        }
        fft.process(&mut buf);

        for (k, p) in power.iter_mut().enumerate() {
            let c = buf[k];
            *p = c.re * c.re + c.im * c.im;
        }

        for m in 0..N_MEL {
            let f_row = &filters[m * N_FREQ..(m + 1) * N_FREQ];
            let mut sum = 0.0_f32;
            for k in 0..N_FREQ {
                sum += f_row[k] * power[k];
            }
            let log_val = sum.max(1e-10).log10();
            if log_val > global_max {
                global_max = log_val;
            }
            mel[m * n_frames + t] = log_val;
        }
    }

    let floor = global_max - 8.0;
    for val in &mut mel {
        *val = (val.max(floor) + 4.0) / 4.0;
    }

    Ok((mel, n_frames))
}
