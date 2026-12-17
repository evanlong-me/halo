//! Mature On-Device Neural Speaker Verification Engine (3D-Speaker CAM++ via pure-Rust `tract-onnx`).
//!
//! Model: `iic/speech_campplus_sv_zh_en_16k-common_advanced` (27 MB ONNX, 192-dim speaker embedding).
//! Feature extraction matches Kaldi / sherpa-onnx 80-bin log-Mel FBank:
//!   - 16 kHz mono, normalized to `[-1.0, 1.0]`
//!   - 25 ms frame (400 samples), 10 ms hop (160 samples), 512-pt FFT
//!   - Per-frame DC removal, pre-emphasis `0.97`, Povey window `(0.5 - 0.5*cos)^0.85`
//!   - 80 triangular Mel filters (20 Hz .. 7600 Hz), natural log energy
//!   - Global per-bin mean normalization across time axis `T`
//!   - ONNX input `[1, T, 80]` -> output `[1, 192]` L2-normalized embedding.

use rustfft::num_complex::Complex;
use rustfft::FftPlanner;
use std::f32::consts::PI;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tract_onnx::prelude::*;

pub const CAMPPLUS_EMBED_DIM: usize = 192;
pub const CAMPPLUS_SAMPLE_RATE: u32 = 16_000;
const FBANK_NUM_BINS: usize = 80;
const FBANK_FRAME_LEN: usize = 400; // 25 ms @ 16kHz
const FBANK_FRAME_SHIFT: usize = 160; // 10 ms @ 16kHz
const FBANK_FFT_SIZE: usize = 512;
const CAMPPLUS_APPROX_BYTES: u64 = 28_281_165;
const CAMPPLUS_MIN_VALID_BYTES: u64 = 20_000_000;

const CAMPPLUS_MIRRORS: &[(&str, &str)] = &[
    (
        "HF-Mirror 镜像",
        "https://hf-mirror.com/csukuangfj/speaker-embedding-models/resolve/main/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
    ),
    (
        "GitHub Releases",
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
    ),
    (
        "HuggingFace 全球节点",
        "https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/main/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
    ),
];

pub fn campplus_model_path() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Application Support/me.evanlong.halo/models/voiceprint/campplus.onnx")
}

pub fn is_campplus_model_present() -> bool {
    std::fs::metadata(campplus_model_path())
        .map(|m| m.len() >= CAMPPLUS_MIN_VALID_BYTES)
        .unwrap_or(false)
}

#[derive(Debug, Clone)]
pub struct ModelPrepState {
    pub ready: bool,
    pub downloading: bool,
    pub progress: f32,
}

static PREP_DOWNLOADING: AtomicBool = AtomicBool::new(false);
static PREP_DOWNLOADED_BYTES: AtomicU64 = AtomicU64::new(0);
static PREP_ERROR: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn prep_error_slot() -> &'static Mutex<Option<String>> {
    PREP_ERROR.get_or_init(|| Mutex::new(None))
}

pub fn model_prep_state() -> ModelPrepState {
    let ready = is_campplus_model_present();
    let downloading = PREP_DOWNLOADING.load(Ordering::Acquire);
    let progress = if ready {
        1.0
    } else if downloading {
        let cur = PREP_DOWNLOADED_BYTES.load(Ordering::Relaxed);
        (cur as f32 / CAMPPLUS_APPROX_BYTES as f32).clamp(0.02, 0.99)
    } else {
        0.0
    };
    ModelPrepState {
        ready,
        downloading,
        progress,
    }
}

/// Ensures the 27 MB CAM++ ONNX neural voiceprint model is downloaded locally (blocking).
/// Called transparently on first voiceprint enrollment so zero extra UI controls are needed.
pub fn ensure_campplus_model_blocking() -> Result<PathBuf, String> {
    let dst = campplus_model_path();
    if is_campplus_model_present() {
        return Ok(dst);
    }
    if cfg!(test) {
        return Err("test mode skips network download".to_string());
    }
    if PREP_DOWNLOADING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        // Another thread is already downloading; wait up to 90s for it.
        for _ in 0..900 {
            if !PREP_DOWNLOADING.load(Ordering::Acquire) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        if is_campplus_model_present() {
            return Ok(dst);
        }
        return Err(prep_error_slot()
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| "声纹模型下载未完成，请稍后重试".to_string()));
    }

    if let Ok(mut e) = prep_error_slot().lock() {
        *e = None;
    }
    PREP_DOWNLOADED_BYTES.store(0, Ordering::Relaxed);

    let result = (|| -> Result<PathBuf, String> {
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建声纹模型目录失败: {e}"))?;
        }
        let tmp = dst.with_extension("onnx.part");
        let _ = std::fs::remove_file(&tmp);

        let mut last_err = String::new();
        for (label, url) in CAMPPLUS_MIRRORS {
            let _ = std::fs::remove_file(&tmp);
            let mut child = match Command::new("/usr/bin/curl")
                .args([
                    "-fL",
                    "--connect-timeout",
                    "8",
                    "--max-time",
                    "120",
                    "-sS",
                    "-o",
                ])
                .arg(&tmp)
                .arg(url)
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
            {
                Ok(c) => c,
                Err(e) => {
                    last_err = format!("{label}: {e}");
                    continue;
                }
            };

            loop {
                if let Ok(meta) = std::fs::metadata(&tmp) {
                    PREP_DOWNLOADED_BYTES.store(meta.len(), Ordering::Relaxed);
                }
                match child.try_wait() {
                    Ok(Some(status)) => {
                        if status.success() {
                            let len = std::fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
                            if len >= CAMPPLUS_MIN_VALID_BYTES {
                                std::fs::rename(&tmp, &dst)
                                    .map_err(|e| format!("保存声纹模型失败: {e}"))?;
                                PREP_DOWNLOADED_BYTES.store(len, Ordering::Relaxed);
                                return Ok(dst);
                            }
                            last_err = format!("{label}: 文件不完整 ({len} bytes)");
                        } else {
                            last_err = format!("{label}: 下载失败 ({status})");
                        }
                        break;
                    }
                    Ok(None) => std::thread::sleep(std::time::Duration::from_millis(120)),
                    Err(e) => {
                        last_err = format!("{label}: {e}");
                        break;
                    }
                }
            }
        }
        let _ = std::fs::remove_file(&tmp);
        Err(format!("准备神经声纹引擎失败（{last_err}）"))
    })();

    if let Err(ref err) = result
        && let Ok(mut e) = prep_error_slot().lock()
    {
        *e = Some(err.clone());
    }
    PREP_DOWNLOADING.store(false, Ordering::Release);
    result
}

// ============================================================================
// Kaldi-Compatible 80-Bin Log-Mel Filterbank Extractor (16 kHz)
// ============================================================================

struct FbankExtractor {
    povey_window: [f32; FBANK_FRAME_LEN],
    mel_bins: Vec<(usize, Vec<f32>)>, // (start_fft_bin, weights)
    fft: Arc<dyn rustfft::Fft<f32>>,
}

impl FbankExtractor {
    fn new() -> Self {
        let mut povey_window = [0.0_f32; FBANK_FRAME_LEN];
        let denom = (FBANK_FRAME_LEN - 1) as f32;
        for (i, w) in povey_window.iter_mut().enumerate() {
            let hann = 0.5 - 0.5 * (2.0 * PI * i as f32 / denom).cos();
            *w = hann.max(0.0).powf(0.85);
        }

        let hz_to_mel = |hz: f32| -> f32 { 1127.0 * (1.0 + hz / 700.0).ln() };
        let sr = CAMPPLUS_SAMPLE_RATE as f32;
        let low_mel = hz_to_mel(20.0);
        let high_mel = hz_to_mel(sr * 0.5); // Kaldi default high_freq=0 -> Nyquist (8000 Hz)
        let mel_delta = (high_mel - low_mel) / (FBANK_NUM_BINS as f32 + 1.0);
        let fft_bin_width = sr / FBANK_FFT_SIZE as f32;
        let num_fft_bins = FBANK_FFT_SIZE / 2;

        let mut mel_bins = Vec::with_capacity(FBANK_NUM_BINS);
        for bin in 0..FBANK_NUM_BINS {
            let left_mel = low_mel + bin as f32 * mel_delta;
            let center_mel = low_mel + (bin as f32 + 1.0) * mel_delta;
            let right_mel = low_mel + (bin as f32 + 2.0) * mel_delta;

            let mut first = None;
            let mut weights = Vec::new();
            for j in 0..num_fft_bins {
                let freq = fft_bin_width * j as f32;
                let mel = hz_to_mel(freq);
                if mel > left_mel && mel < right_mel {
                    let w = if mel <= center_mel {
                        (mel - left_mel) / (center_mel - left_mel)
                    } else {
                        (right_mel - mel) / (right_mel - center_mel)
                    };
                    if first.is_none() {
                        first = Some(j);
                    }
                    weights.push(w);
                } else if first.is_some() {
                    break;
                }
            }
            mel_bins.push((first.unwrap_or(0), weights));
        }

        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FBANK_FFT_SIZE);

        Self {
            povey_window,
            mel_bins,
            fft,
        }
    }

    /// Extracts `[num_frames, 80]` Kaldi log-Mel FBank features with global per-bin mean subtraction.
    fn compute_fbank(&self, samples_16k: &[f32]) -> Option<(usize, Vec<f32>)> {
        if samples_16k.len() < FBANK_FRAME_LEN {
            return None;
        }
        let num_frames = 1 + (samples_16k.len() - FBANK_FRAME_LEN) / FBANK_FRAME_SHIFT;
        if num_frames < 8 {
            return None;
        }

        let mut feats = vec![0.0_f32; num_frames * FBANK_NUM_BINS];
        let mut fft_buf = vec![Complex { re: 0.0_f32, im: 0.0_f32 }; FBANK_FFT_SIZE];
        let mut power = [0.0_f32; FBANK_FFT_SIZE / 2 + 1];
        let mut mean = [0.0_f64; FBANK_NUM_BINS];

        for t in 0..num_frames {
            let start = t * FBANK_FRAME_SHIFT;
            let frame = &samples_16k[start..start + FBANK_FRAME_LEN];

            // 1. Remove DC offset per frame (Kaldi default)
            let dc = frame.iter().copied().sum::<f32>() / FBANK_FRAME_LEN as f32;

            // 2. Pre-emphasis (0.97) + Povey window into FFT buffer
            let mut prev = frame[0] - dc;
            for i in 0..FBANK_FRAME_LEN {
                let x = frame[i] - dc;
                let emph = if i == 0 { x - 0.97 * x } else { x - 0.97 * prev };
                prev = x;
                fft_buf[i] = Complex {
                    re: emph * self.povey_window[i],
                    im: 0.0,
                };
            }
            for slot in fft_buf.iter_mut().skip(FBANK_FRAME_LEN) {
                *slot = Complex { re: 0.0, im: 0.0 };
            }

            // 3. 512-pt FFT + power spectrum
            self.fft.process(&mut fft_buf);
            for (k, p) in power.iter_mut().enumerate() {
                let c = fft_buf[k];
                *p = c.re * c.re + c.im * c.im;
            }

            // 4. Triangular 80-bin Mel filterbank + natural log energy
            let row = &mut feats[t * FBANK_NUM_BINS..(t + 1) * FBANK_NUM_BINS];
            for (b, (first_bin, weights)) in self.mel_bins.iter().enumerate() {
                let mut e = 0.0_f32;
                for (offset, &w) in weights.iter().enumerate() {
                    e += w * power[*first_bin + offset];
                }
                let log_e = e.max(1.192_092_9e-7).ln();
                row[b] = log_e;
                mean[b] += log_e as f64;
            }
        }

        // 5. Global per-bin mean normalization (required by 3D-Speaker CAM++ metadata: global-mean)
        let inv_t = 1.0 / num_frames as f64;
        for m in &mut mean {
            *m *= inv_t;
        }
        let mut energy_var = 0.0_f64;
        for t in 0..num_frames {
            let row = &mut feats[t * FBANK_NUM_BINS..(t + 1) * FBANK_NUM_BINS];
            for b in 0..FBANK_NUM_BINS {
                let centered = row[b] - mean[b] as f32;
                row[b] = centered;
                energy_var += (centered as f64) * (centered as f64);
            }
        }

        // Guard against 100% stationary tones/hum (e.g. fan buzz, beeps) whose global-mean
        // subtraction collapses to near-zero features and could yield spurious bias embeddings.
        let feat_rms = (energy_var / (num_frames * FBANK_NUM_BINS) as f64).sqrt();
        if feat_rms < 0.25 {
            return None;
        }

        Some((num_frames, feats))
    }
}

static FBANK: OnceLock<FbankExtractor> = OnceLock::new();

fn fbank() -> &'static FbankExtractor {
    FBANK.get_or_init(FbankExtractor::new)
}

// ============================================================================
// Pure-Rust `tract-onnx` Runner for 3D-Speaker CAM++
// ============================================================================

type TractModel = Arc<TypedRunnableModel>;

pub struct CamPlusEngine {
    model: TractModel,
}

impl CamPlusEngine {
    pub fn load_from_path(path: &Path) -> Result<Self, String> {
        let model = tract_onnx::onnx()
            .model_for_path(path)
            .map_err(|e| format!("加载 CAM++ ONNX 失败: {e}"))?;

        let sym_t = model.symbols.sym("T");
        let model = model
            .with_input_fact(
                0,
                InferenceFact::dt_shape(
                    f32::datum_type(),
                    tvec!(TDim::from(1), sym_t.into(), TDim::from(FBANK_NUM_BINS as i64)),
                ),
            )
            .map_err(|e| format!("配置 CAM++ 输入维度失败: {e}"))?
            .into_optimized()
            .map_err(|e| format!("优化 CAM++ 推理图失败: {e}"))?
            .into_runnable()
            .map_err(|e| format!("构建 CAM++ 推理引擎失败: {e}"))?;

        Ok(Self { model })
    }

    /// Extracts a 192-dim L2-normalized neural speaker embedding from 16 kHz mono audio (`[-1.0, 1.0]`).
    pub fn extract_embedding_f32(&self, samples_16k: &[f32]) -> Result<Vec<f32>, String> {
        let (num_frames, feats) = fbank()
            .compute_fbank(samples_16k)
            .ok_or_else(|| "语音片段过短，无法提取声纹".to_string())?;

        let input = Tensor::from_shape(&[1, num_frames, FBANK_NUM_BINS], &feats)
            .map_err(|e| format!("构建声纹特征张量失败: {e}"))?;

        let outputs = self
            .model
            .run(tvec!(input.into()))
            .map_err(|e| format!("CAM++ 推理失败: {e}"))?;

        let view = outputs[0]
            .to_plain_array_view::<f32>()
            .map_err(|e| format!("读取声纹向量失败: {e}"))?;

        let mut emb: Vec<f32> = view.iter().copied().collect();
        if emb.len() != CAMPPLUS_EMBED_DIM {
            return Err(format!(
                "声纹输出维度异常: 期望 {}, 实际 {}",
                CAMPPLUS_EMBED_DIM,
                emb.len()
            ));
        }
        l2_normalize(&mut emb);
        Ok(emb)
    }
}

static ENGINE_SLOT: OnceLock<Mutex<Option<Arc<CamPlusEngine>>>> = OnceLock::new();
static ENGINE_LOAD_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static ENGINE_PREWARM_STARTED: AtomicBool = AtomicBool::new(false);

fn engine_slot() -> &'static Mutex<Option<Arc<CamPlusEngine>>> {
    ENGINE_SLOT.get_or_init(|| Mutex::new(None))
}

fn engine_load_lock() -> &'static Mutex<()> {
    ENGINE_LOAD_LOCK.get_or_init(|| Mutex::new(()))
}

/// Pre-loads and optimizes `campplus.onnx` on a background thread so real-time audio callbacks
/// NEVER stall waiting for model parsing or ONNX graph optimization.
pub fn prewarm_engine_async() {
    if cfg!(test) || !is_campplus_model_present() {
        return;
    }
    if let Ok(guard) = engine_slot().lock()
        && guard.is_some()
    {
        return;
    }
    if ENGINE_PREWARM_STARTED
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("halo-campplus-prewarm".to_string())
        .spawn(|| {
            let _ = get_loaded_engine();
            ENGINE_PREWARM_STARTED.store(false, Ordering::Release);
        });
}

/// Returns the cached neural CAM++ engine if `campplus.onnx` is present on disk.
pub fn get_loaded_engine() -> Option<Arc<CamPlusEngine>> {
    if let Ok(guard) = engine_slot().lock()
        && let Some(ref eng) = *guard
    {
        return Some(Arc::clone(eng));
    }
    let _load_guard = engine_load_lock().lock().ok()?;
    if let Ok(guard) = engine_slot().lock()
        && let Some(ref eng) = *guard
    {
        return Some(Arc::clone(eng));
    }
    let path = campplus_model_path();
    if !is_campplus_model_present() {
        return None;
    }
    match CamPlusEngine::load_from_path(&path) {
        Ok(eng) => {
            let arc = Arc::new(eng);
            if let Ok(mut guard) = engine_slot().lock() {
                *guard = Some(Arc::clone(&arc));
            }
            Some(arc)
        }
        Err(e) => {
            eprintln!("[halo speaker_id] failed to load CAM++ model: {e}");
            None
        }
    }
}

pub fn extract_neural_embedding_f32(samples_16k: &[f32]) -> Option<Vec<f32>> {
    let eng = get_loaded_engine()?;
    eng.extract_embedding_f32(samples_16k).ok()
}

pub fn l2_normalize(v: &mut [f32]) {
    let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-8 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0_f32;
    let mut na = 0.0_f32;
    let mut nb = 0.0_f32;
    for (&x, &y) in a.iter().zip(b.iter()) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    let denom = (na * nb).sqrt();
    if denom > 1e-8 {
        (dot / denom).clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn campplus_onnx_loads_and_distinguishes_voices_when_present() {
        let path = campplus_model_path();
        if !is_campplus_model_present() {
            return;
        }
        let t0 = Instant::now();
        let eng = CamPlusEngine::load_from_path(&path).expect("load CAM++");
        let load_ms = t0.elapsed().as_millis();

        let synth = |f0: f32, dur_sec: f32, phase_mod: f32| -> Vec<f32> {
            let n = (CAMPPLUS_SAMPLE_RATE as f32 * dur_sec) as usize;
            (0..n)
                .map(|i| {
                    let t = i as f32 / CAMPPLUS_SAMPLE_RATE as f32;
                    let vib = f0 * (1.0 + 0.03 * (2.0 * PI * 4.5 * t + phase_mod).sin());
                    let s = 0.50 * (2.0 * PI * vib * t).sin()
                        + 0.28 * (2.0 * PI * vib * 2.0 * t + 0.4).sin()
                        + 0.16 * (2.0 * PI * vib * 3.0 * t + 1.1).sin()
                        + 0.10 * (2.0 * PI * vib * 5.0 * t).sin();
                    s * 0.28
                })
                .collect()
        };

        let a1 = synth(130.0, 0.8, 0.0);
        let a2 = synth(132.0, 0.8, 1.2);
        let b1 = synth(295.0, 0.8, 0.5);

        let t1 = Instant::now();
        let e_a1 = eng.extract_embedding_f32(&a1).expect("emb a1");
        let infer_ms = t1.elapsed().as_millis();
        let e_a2 = eng.extract_embedding_f32(&a2).expect("emb a2");
        let e_b1 = eng.extract_embedding_f32(&b1).expect("emb b1");

        let sim_same = cosine_similarity(&e_a1, &e_a2);
        let sim_diff = cosine_similarity(&e_a1, &e_b1);
        eprintln!(
            "[CAM++ benchmark] load={load_ms}ms, infer(0.8s)={infer_ms}ms, sim_same={sim_same:.3}, sim_diff={sim_diff:.3}"
        );
        assert_eq!(e_a1.len(), CAMPPLUS_EMBED_DIM);
        assert!(sim_same > sim_diff, "expected same ({sim_same}) > diff ({sim_diff})");
    }
}
