//! Native in-process SenseVoice-Small int8 ASR via direct `sherpa-onnx` v1.12.9 C API bindings.
//! Statically linked by `build.rs` with zero Python runtime, zero `tts-venv`, and zero `bindgen`.

use super::types::TranscribeResult;
#[cfg(target_os = "macos")]
use super::asr::detect_asr_pcore_threads;
#[cfg(target_os = "macos")]
use super::types::{is_model_ready, model_dir, SENSEVOICE_PREWARM_STARTED};
#[cfg(target_os = "macos")]
use std::ffi::{c_char, c_void, CStr, CString};
#[cfg(target_os = "macos")]
use std::ptr;
#[cfg(target_os = "macos")]
use std::sync::atomic::Ordering;
#[cfg(target_os = "macos")]
use std::sync::{Mutex, OnceLock};

/// Strips SenseVoice metadata tags (`<|zh|>`, `<|NEUTRAL|>`, `<|Speech|>`, `<|withitn|>`, etc.)
/// and collapses consecutive whitespace.
pub(super) fn clean_sensevoice_text(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let mut stripped = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find("<|") {
        stripped.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        if let Some(end) = after_open.find("|>") {
            rest = &after_open[end + 2..];
        } else {
            stripped.push_str("<|");
            rest = after_open;
        }
    }
    stripped.push_str(rest);
    stripped.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxFeatureConfig {
    sample_rate: i32,
    feature_dim: i32,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineTransducerModelConfig {
    encoder: *const c_char,
    decoder: *const c_char,
    joiner: *const c_char,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineParaformerModelConfig {
    model: *const c_char,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineNemoEncDecCtcModelConfig {
    model: *const c_char,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineWhisperModelConfig {
    encoder: *const c_char,
    decoder: *const c_char,
    language: *const c_char,
    task: *const c_char,
    tail_paddings: i32,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineTdnnModelConfig {
    model: *const c_char,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineSenseVoiceModelConfig {
    model: *const c_char,
    language: *const c_char,
    use_itn: i32,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineMoonshineModelConfig {
    preprocessor: *const c_char,
    encoder: *const c_char,
    uncached_decoder: *const c_char,
    cached_decoder: *const c_char,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineFireRedAsrModelConfig {
    encoder: *const c_char,
    decoder: *const c_char,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineDolphinModelConfig {
    model: *const c_char,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineZipformerCtcModelConfig {
    model: *const c_char,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineCanaryModelConfig {
    encoder: *const c_char,
    decoder: *const c_char,
    src_lang: *const c_char,
    tgt_lang: *const c_char,
    use_pnc: i32,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineModelConfig {
    transducer: SherpaOnnxOfflineTransducerModelConfig,
    paraformer: SherpaOnnxOfflineParaformerModelConfig,
    nemo_ctc: SherpaOnnxOfflineNemoEncDecCtcModelConfig,
    whisper: SherpaOnnxOfflineWhisperModelConfig,
    tdnn: SherpaOnnxOfflineTdnnModelConfig,
    tokens: *const c_char,
    num_threads: i32,
    debug: i32,
    provider: *const c_char,
    model_type: *const c_char,
    modeling_unit: *const c_char,
    bpe_vocab: *const c_char,
    telespeech_ctc: *const c_char,
    sense_voice: SherpaOnnxOfflineSenseVoiceModelConfig,
    moonshine: SherpaOnnxOfflineMoonshineModelConfig,
    fire_red_asr: SherpaOnnxOfflineFireRedAsrModelConfig,
    dolphin: SherpaOnnxOfflineDolphinModelConfig,
    zipformer_ctc: SherpaOnnxOfflineZipformerCtcModelConfig,
    canary: SherpaOnnxOfflineCanaryModelConfig,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineLMConfig {
    model: *const c_char,
    scale: f32,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxHomophoneReplacerConfig {
    dict_dir: *const c_char,
    lexicon: *const c_char,
    rule_fsts: *const c_char,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineRecognizerConfig {
    feat_config: SherpaOnnxFeatureConfig,
    model_config: SherpaOnnxOfflineModelConfig,
    lm_config: SherpaOnnxOfflineLMConfig,
    decoding_method: *const c_char,
    max_active_paths: i32,
    hotwords_file: *const c_char,
    hotwords_score: f32,
    rule_fsts: *const c_char,
    rule_fars: *const c_char,
    blank_penalty: f32,
    hr: SherpaOnnxHomophoneReplacerConfig,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct SherpaOnnxOfflineRecognizerResult {
    text: *const c_char,
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn SherpaOnnxCreateOfflineRecognizer(
        config: *const SherpaOnnxOfflineRecognizerConfig,
    ) -> *const c_void;
    fn SherpaOnnxDestroyOfflineRecognizer(recognizer: *const c_void);
    fn SherpaOnnxCreateOfflineStream(recognizer: *const c_void) -> *const c_void;
    fn SherpaOnnxDestroyOfflineStream(stream: *const c_void);
    fn SherpaOnnxAcceptWaveformOffline(
        stream: *const c_void,
        sample_rate: i32,
        samples: *const f32,
        n: i32,
    );
    fn SherpaOnnxDecodeOfflineStream(recognizer: *const c_void, stream: *const c_void);
    fn SherpaOnnxGetOfflineStreamResult(
        stream: *const c_void,
    ) -> *const SherpaOnnxOfflineRecognizerResult;
    fn SherpaOnnxDestroyOfflineRecognizerResult(result: *const SherpaOnnxOfflineRecognizerResult);
}

#[cfg(target_os = "macos")]
struct NativeSenseVoice(*const c_void);

#[cfg(target_os = "macos")]
unsafe impl Send for NativeSenseVoice {}

#[cfg(target_os = "macos")]
impl Drop for NativeSenseVoice {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { SherpaOnnxDestroyOfflineRecognizer(self.0) };
        }
    }
}

#[cfg(target_os = "macos")]
impl NativeSenseVoice {
    fn load(model_path: &str, tokens_path: &str, num_threads: i32) -> Result<Self, String> {
        let c_model = CString::new(model_path).map_err(|e| format!("Invalid model path: {e}"))?;
        let c_tokens =
            CString::new(tokens_path).map_err(|e| format!("Invalid tokens path: {e}"))?;
        let c_lang = c"auto";
        let c_provider = c"cpu";
        let c_decoding = c"greedy_search";

        let mut cfg: SherpaOnnxOfflineRecognizerConfig = unsafe { std::mem::zeroed() };
        cfg.feat_config = SherpaOnnxFeatureConfig {
            sample_rate: 16_000,
            feature_dim: 80,
        };
        cfg.model_config.tokens = c_tokens.as_ptr();
        cfg.model_config.num_threads = num_threads;
        cfg.model_config.debug = 0;
        cfg.model_config.provider = c_provider.as_ptr();
        cfg.model_config.sense_voice = SherpaOnnxOfflineSenseVoiceModelConfig {
            model: c_model.as_ptr(),
            language: c_lang.as_ptr(),
            use_itn: 1,
        };
        cfg.decoding_method = c_decoding.as_ptr();

        let ptr = unsafe { SherpaOnnxCreateOfflineRecognizer(&raw const cfg) };
        if ptr.is_null() {
            return Err("SenseVoice 加载失败: SherpaOnnxCreateOfflineRecognizer returned null".into());
        }
        Ok(Self(ptr))
    }

    fn transcribe(&self, sample_rate: i32, samples: &[f32]) -> String {
        unsafe {
            let stream = SherpaOnnxCreateOfflineStream(self.0);
            if stream.is_null() {
                return String::new();
            }
            SherpaOnnxAcceptWaveformOffline(
                stream,
                sample_rate,
                if samples.is_empty() { ptr::null() } else { samples.as_ptr() },
                samples.len() as i32,
            );
            SherpaOnnxDecodeOfflineStream(self.0, stream);
            let res_ptr = SherpaOnnxGetOfflineStreamResult(stream);
            let text = if !res_ptr.is_null() && !(*res_ptr).text.is_null() {
                CStr::from_ptr((*res_ptr).text).to_string_lossy().into_owned()
            } else {
                String::new()
            };
            if !res_ptr.is_null() {
                SherpaOnnxDestroyOfflineRecognizerResult(res_ptr);
            }
            SherpaOnnxDestroyOfflineStream(stream);
            text
        }
    }
}

#[cfg(target_os = "macos")]
static SENSEVOICE_RECOGNIZER: OnceLock<Mutex<Option<NativeSenseVoice>>> = OnceLock::new();

#[cfg(target_os = "macos")]
fn recognizer_slot() -> &'static Mutex<Option<NativeSenseVoice>> {
    SENSEVOICE_RECOGNIZER.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "macos")]
fn ensure_warm_sensevoice_recognizer(
    slot: &mut Option<NativeSenseVoice>,
) -> Result<&NativeSenseVoice, String> {
    if slot.is_none() {
        if !is_model_ready("asr_fast") {
            return Err("请先下载极速语音识别包（SenseVoice-Small）".to_string());
        }
        let dir = model_dir("asr_fast")?;
        let model = dir.join("model.int8.onnx");
        let tokens = dir.join("tokens.txt");
        let threads = detect_asr_pcore_threads().min(4) as i32;
        let rec = NativeSenseVoice::load(&model.to_string_lossy(), &tokens.to_string_lossy(), threads)?;
        *slot = Some(rec);
    }
    Ok(slot.as_ref().unwrap())
}

#[cfg(target_os = "macos")]
pub(super) fn transcribe_sensevoice_pcm16(pcm_16k: &[u8]) -> Result<TranscribeResult, String> {
    let mut samples = Vec::with_capacity(pcm_16k.len() / 2);
    for chunk in pcm_16k.chunks_exact(2) {
        let s = i16::from_le_bytes([chunk[0], chunk[1]]);
        samples.push(s as f32 / 32768.0);
    }
    let mut slot = recognizer_slot()
        .lock()
        .map_err(|_| "sensevoice recognizer lock poisoned".to_string())?;
    let rec = ensure_warm_sensevoice_recognizer(&mut slot)?;
    let raw_text = rec.transcribe(16_000, &samples);
    Ok(TranscribeResult {
        ok: true,
        text: clean_sensevoice_text(&raw_text),
        engine: Some("sensevoice".to_string()),
    })
}

#[cfg(target_os = "macos")]
pub(super) fn prewarm_sensevoice_recognizer() {
    if let Ok(mut slot) = recognizer_slot().lock() {
        let _ = ensure_warm_sensevoice_recognizer(&mut slot);
    }
}

#[cfg(target_os = "macos")]
pub(super) fn shutdown_sensevoice_recognizer() {
    SENSEVOICE_PREWARM_STARTED.store(false, Ordering::SeqCst);
    if let Ok(mut slot) = recognizer_slot().lock() {
        *slot = None;
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn transcribe_sensevoice_pcm16(_pcm_16k: &[u8]) -> Result<TranscribeResult, String> {
    Err("本地语音识别仅支持 macOS".to_string())
}

#[cfg(not(target_os = "macos"))]
pub(super) fn prewarm_sensevoice_recognizer() {}

#[cfg(not(target_os = "macos"))]
pub(super) fn shutdown_sensevoice_recognizer() {}
