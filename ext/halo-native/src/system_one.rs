//! 100% Pure-Rust In-Process System One Decision Engine for Halo (`Qwen3-0.6B-Q4_K_M.gguf`).
//!
//! Powered by Hugging Face `candle` (`quantized_qwen3` on Apple Silicon Metal / CPU fallback)
//! and pure-Rust `tokenizers` — ZERO Python, ZERO virtualenv, ZERO subprocess IPC.
//!
//! Architecture:
//!  - Non-autoregressive single-pass Shared KV-Cache + 1-token Logits softmax:
//!    1) Prefills `[system + state]` ONCE into the model's KV cache.
//!    2) Evaluates N structured questions by zero-copy cloning the prefilled `ModelWeights`
//!       (`ConcatKvCache` holds `Arc`-backed tensors on Metal) and running 1 forward pass per
//!       question suffix ending in `<|im_start|>assistant\n<think>\n\n</think>\n`.
//!    3) Reads exact calibrated softmax probabilities over candidate option letters (`A`/`B`/`C`/`D`).
//!  - Zero TTS GPU contention: checks `voice::is_tts_in_flight()` before running on Metal so
//!    Qwen3-TTS audio playback is never starved.
//!  - Idle auto-unload after 10 minutes to keep unified memory footprint minimal.

use candle_core::quantized::gguf_file;
use candle_core::{DType, Device, Tensor};
use candle_transformers::models::quantized_qwen3::ModelWeights;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock, mpsc};
use std::time::{Duration, Instant};
use tokenizers::{EncodeOptions, Tokenizer};

pub const GGUF_FILENAME: &str = "Qwen3-0.6B-Q4_K_M.gguf";
pub const TOKENIZER_FILENAME: &str = "tokenizer.json";
const IDLE_UNLOAD_SECS: u64 = 600;
const MAX_PREFIX_TOKENS: usize = 420;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemOneDecideArgs {
    pub state: String,
    pub questions: serde_json::Value,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemOneDecideResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answers: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

enum WorkerCommand {
    Prewarm {
        model_dir: PathBuf,
    },
    Decide {
        model_dir: PathBuf,
        state: String,
        questions: serde_json::Value,
        reply: mpsc::Sender<SystemOneDecideResult>,
    },
    Unload,
}

struct LoadedEngine {
    model_dir: PathBuf,
    device: Device,
    device_label: &'static str,
    model: ModelWeights,
    tokenizer: Tokenizer,
    option_token_cache: HashMap<String, Vec<u32>>,
    last_used: Instant,
}

static WORKER_TX: OnceLock<Mutex<Option<mpsc::Sender<WorkerCommand>>>> = OnceLock::new();
static PREWARM_QUEUED: AtomicBool = AtomicBool::new(false);

fn worker_slot() -> &'static Mutex<Option<mpsc::Sender<WorkerCommand>>> {
    WORKER_TX.get_or_init(|| Mutex::new(None))
}

fn select_inference_device() -> (Device, &'static str) {
    #[cfg(target_os = "macos")]
    {
        if let Ok(metal) = Device::new_metal(0) {
            return (metal, "gpu");
        }
    }
    (Device::Cpu, "cpu")
}

fn encode_no_specials(tokenizer: &Tokenizer, text: &str) -> Result<Vec<u32>, String> {
    let encodings = tokenizer
        .encode(text, &EncodeOptions::no_specials())
        .wait()
        .map_err(|e| format!("tokenize failed: {e}"))?;
    let Some(first) = encodings.first() else {
        return Ok(Vec::new());
    };
    Ok(first.ids().to_vec())
}

impl LoadedEngine {
    fn load(model_dir: &Path) -> Result<Self, String> {
        let gguf_path = model_dir.join(GGUF_FILENAME);
        let tok_path = model_dir.join(TOKENIZER_FILENAME);

        if !gguf_path.is_file() || !tok_path.is_file() {
            return Err("本地决策模型文件不完整".to_string());
        }

        let tokenizer = tokenizers::from_file(&tok_path)
            .map_err(|e| format!("加载 Qwen3 tokenizer 失败: {e}"))?;

        let (device, device_label) = select_inference_device();
        let mut file =
            File::open(&gguf_path).map_err(|e| format!("打开 GGUF 模型文件失败: {e}"))?;
        let content = gguf_file::Content::read(&mut file)
            .map_err(|e| format!("解析 GGUF 文件头失败: {e}"))?;
        let mut model = ModelWeights::from_gguf(content, &mut file, &device)
            .map_err(|e| format!("载入 Qwen3-0.6B GGUF 权重失败: {e}"))?;

        // Warm up compute pipelines on tiny 3-token prefill so the first live turn stays snappy
        if let Ok(warm) = Tensor::new(&[151644u32, 8948u32, 198u32], &device)
            && let Ok(warm_2d) = warm.unsqueeze(0)
        {
            let _ = model.forward(&warm_2d, 0);
            model.clear_kv_cache();
        }

        Ok(Self {
            model_dir: model_dir.to_path_buf(),
            device,
            device_label,
            model,
            tokenizer,
            option_token_cache: HashMap::new(),
            last_used: Instant::now(),
        })
    }

    fn candidate_token_ids(&mut self, key: &str) -> Vec<u32> {
        if let Some(cached) = self.option_token_cache.get(key) {
            return cached.clone();
        }
        let mut ids: Vec<u32> = Vec::new();
        for variant in [key.to_string(), format!(" {key}"), key.to_ascii_lowercase()] {
            if let Ok(toks) = encode_no_specials(&self.tokenizer, &variant)
                && toks.len() == 1
                && !ids.contains(&toks[0])
            {
                ids.push(toks[0]);
            }
        }
        if ids.is_empty()
            && let Ok(toks) = encode_no_specials(&self.tokenizer, key)
            && let Some(&first) = toks.first()
        {
            ids.push(first);
        }
        self.option_token_cache.insert(key.to_string(), ids.clone());
        ids
    }

    fn decide(&mut self, state: &str, questions: &serde_json::Value) -> SystemOneDecideResult {
        let Some(q_map) = questions.as_object() else {
            return SystemOneDecideResult {
                ok: false,
                device: Some(self.device_label.to_string()),
                latency_ms: None,
                answers: None,
                error: Some("Missing questions object".to_string()),
            };
        };
        if q_map.is_empty() {
            return SystemOneDecideResult {
                ok: false,
                device: Some(self.device_label.to_string()),
                latency_ms: None,
                answers: None,
                error: Some("Empty questions".to_string()),
            };
        }

        let started = Instant::now();
        let prefix_text = format!(
            "<|im_start|>system\n\
            你是 Halo 桌面语音助手的极速直觉分类器。\
            请严格根据给定上下文和问题，直接输出唯一最匹配的单个选项字母，不要解释。<|im_end|>\n\
            <|im_start|>user\n\
            [当前上下文]\n{}\n",
            state.trim()
        );
        let mut prefix_ids = match encode_no_specials(&self.tokenizer, &prefix_text) {
            Ok(ids) => ids,
            Err(err) => {
                return SystemOneDecideResult {
                    ok: false,
                    device: Some(self.device_label.to_string()),
                    latency_ms: None,
                    answers: None,
                    error: Some(err),
                };
            }
        };
        if prefix_ids.is_empty() {
            return SystemOneDecideResult {
                ok: false,
                device: Some(self.device_label.to_string()),
                latency_ms: None,
                answers: None,
                error: Some("Empty prefix tokens".to_string()),
            };
        }
        if prefix_ids.len() > MAX_PREFIX_TOKENS {
            prefix_ids.truncate(MAX_PREFIX_TOKENS);
        }
        let prefix_len = prefix_ids.len();

        // 1. Single shared prefix KV-cache prefill
        self.model.clear_kv_cache();
        let prefill_res = Tensor::new(prefix_ids.as_slice(), &self.device)
            .and_then(|t| t.unsqueeze(0))
            .and_then(|t| self.model.forward(&t, 0));
        if let Err(err) = prefill_res {
            self.model.clear_kv_cache();
            return SystemOneDecideResult {
                ok: false,
                device: Some(self.device_label.to_string()),
                latency_ms: Some(started.elapsed().as_millis() as u64),
                answers: None,
                error: Some(format!("prefix prefill failed: {err}")),
            };
        }

        // Collect valid question entries first so we know which question is the last one
        let mut valid_questions: Vec<(&str, String, Vec<(String, String)>)> = Vec::new();
        for (q_name, q_spec) in q_map {
            let Some(spec_obj) = q_spec.as_object() else {
                continue;
            };
            let Some(opt_obj) = spec_obj.get("options").and_then(|v| v.as_object()) else {
                continue;
            };
            let mut opts: Vec<(String, String)> = Vec::new();
            for (k, v) in opt_obj {
                let key_clean = k.trim();
                let val_clean = v.as_str().unwrap_or("").trim();
                if !key_clean.is_empty() && !val_clean.is_empty() {
                    opts.push((key_clean.to_string(), val_clean.to_string()));
                }
            }
            if opts.is_empty() {
                continue;
            }
            let prompt_text = spec_obj
                .get("prompt")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            valid_questions.push((q_name.as_str(), prompt_text, opts));
        }

        // 2. Evaluate each question via zero-copy shared prefix KV-cache branch + 1-token logits
        let total_q = valid_questions.len();
        let mut answers_map = serde_json::Map::new();

        for (idx, (q_name, prompt_text, opts)) in valid_questions.into_iter().enumerate() {
            let key_list: Vec<&str> = opts.iter().map(|(k, _)| k.as_str()).collect();
            let suffix_text = format!(
                "\n[判断问题]\n{prompt_text}\n请直接输出一个字母（{}）：<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n",
                key_list.join("/")
            );
            let Ok(suffix_ids) = encode_no_specials(&self.tokenizer, &suffix_text) else {
                continue;
            };
            if suffix_ids.is_empty() {
                continue;
            }

            let suffix_tensor = match Tensor::new(suffix_ids.as_slice(), &self.device)
                .and_then(|t| t.unsqueeze(0))
            {
                Ok(t) => t,
                Err(_) => continue,
            };

            let logits_res = if idx + 1 < total_q {
                // Zero-copy clone of quantized weights + Arc-backed prefix KV cache tensors
                let mut branch = self.model.clone();
                branch.forward(&suffix_tensor, prefix_len)
            } else {
                self.model.forward(&suffix_tensor, prefix_len)
            };

            let logits_vec = match logits_res
                .and_then(|t| t.to_dtype(DType::F32))
                .and_then(|t| t.squeeze(0))
                .and_then(|t| t.to_vec1::<f32>())
            {
                Ok(v) => v,
                Err(_) => continue,
            };

            let mut raw_scores: Vec<(String, f64)> = Vec::with_capacity(opts.len());
            for (opt_key, mapped_val) in opts {
                let cand_ids = self.candidate_token_ids(&opt_key);
                let best_logit = cand_ids
                    .into_iter()
                    .filter_map(|id| logits_vec.get(id as usize).copied())
                    .fold(f32::NEG_INFINITY, f32::max);
                if best_logit.is_finite() {
                    raw_scores.push((mapped_val, best_logit as f64));
                }
            }

            if let Some((best_val, best_prob, probs_map)) = score_option_logits(&raw_scores) {
                answers_map.insert(
                    q_name.to_string(),
                    serde_json::json!({
                        "value": best_val,
                        "confidence": best_prob,
                        "probs": probs_map,
                    }),
                );
            }
        }

        self.model.clear_kv_cache();
        self.last_used = Instant::now();

        SystemOneDecideResult {
            ok: !answers_map.is_empty(),
            device: Some(self.device_label.to_string()),
            latency_ms: Some(started.elapsed().as_millis() as u64),
            answers: Some(serde_json::Value::Object(answers_map)),
            error: None,
        }
    }
}

/// Pure calibrated softmax over candidate option logits.
pub fn score_option_logits(
    raw_scores: &[(String, f64)],
) -> Option<(String, f64, serde_json::Map<String, serde_json::Value>)> {
    if raw_scores.is_empty() {
        return None;
    }
    let max_logit = raw_scores
        .iter()
        .map(|(_, l)| *l)
        .fold(f64::NEG_INFINITY, f64::max);
    let exps: Vec<f64> = raw_scores
        .iter()
        .map(|(_, l)| ((*l - max_logit).max(-40.0)).exp())
        .collect();
    let denom: f64 = exps.iter().sum::<f64>().max(1e-12);

    let mut probs = serde_json::Map::new();
    let mut best_val = raw_scores[0].0.clone();
    let mut best_prob = -1.0f64;

    for ((mapped_val, _), e) in raw_scores.iter().zip(exps.iter()) {
        let p = ((e / denom) * 10_000.0).round() / 10_000.0;
        probs.insert(mapped_val.clone(), serde_json::json!(p));
        if p > best_prob {
            best_prob = p;
            best_val = mapped_val.clone();
        }
    }

    Some((best_val, best_prob.clamp(0.0, 1.0), probs))
}

fn ensure_worker_sender() -> Option<mpsc::Sender<WorkerCommand>> {
    let Ok(mut guard) = worker_slot().lock() else {
        return None;
    };
    if let Some(ref tx) = *guard {
        return Some(tx.clone());
    }
    let (tx, rx) = mpsc::channel::<WorkerCommand>();
    std::thread::Builder::new()
        .name("halo-system-one".to_string())
        .spawn(move || {
            let mut engine: Option<LoadedEngine> = None;
            loop {
                match rx.recv_timeout(Duration::from_secs(60)) {
                    Ok(WorkerCommand::Prewarm { model_dir }) => {
                        let needs_load = engine
                            .as_ref()
                            .is_none_or(|e| e.model_dir != model_dir);
                        if needs_load {
                            match LoadedEngine::load(&model_dir) {
                                Ok(loaded) => engine = Some(loaded),
                                Err(_) => {
                                    PREWARM_QUEUED.store(false, Ordering::SeqCst);
                                }
                            }
                        }
                    }
                    Ok(WorkerCommand::Decide {
                        model_dir,
                        state,
                        questions,
                        reply,
                    }) => {
                        let needs_load = engine
                            .as_ref()
                            .is_none_or(|e| e.model_dir != model_dir);
                        if needs_load {
                            match LoadedEngine::load(&model_dir) {
                                Ok(loaded) => engine = Some(loaded),
                                Err(err) => {
                                    let _ = reply.send(SystemOneDecideResult {
                                        ok: false,
                                        device: None,
                                        latency_ms: None,
                                        answers: None,
                                        error: Some(err),
                                    });
                                    continue;
                                }
                            }
                        }
                        if let Some(ref mut eng) = engine {
                            let res = eng.decide(&state, &questions);
                            let _ = reply.send(res);
                        }
                    }
                    Ok(WorkerCommand::Unload) => {
                        engine = None;
                        PREWARM_QUEUED.store(false, Ordering::SeqCst);
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        if let Some(ref eng) = engine
                            && eng.last_used.elapsed().as_secs() >= IDLE_UNLOAD_SECS
                        {
                            engine = None;
                            PREWARM_QUEUED.store(false, Ordering::SeqCst);
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        })
        .ok()?;
    *guard = Some(tx.clone());
    Some(tx)
}

pub fn prewarm_async(model_dir: PathBuf) {
    if cfg!(test) {
        return;
    }
    if PREWARM_QUEUED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    if let Some(tx) = ensure_worker_sender() {
        let _ = tx.send(WorkerCommand::Prewarm { model_dir });
    } else {
        PREWARM_QUEUED.store(false, Ordering::SeqCst);
    }
}

pub fn unload_async() {
    PREWARM_QUEUED.store(false, Ordering::SeqCst);
    if let Ok(guard) = worker_slot().lock()
        && let Some(ref tx) = *guard
    {
        let _ = tx.send(WorkerCommand::Unload);
    }
}

/// Evaluates structured questions locally in-process on `Qwen3-0.6B-Q4_K_M.gguf` via `candle`.
/// Yields gracefully if Qwen3-TTS is actively synthesizing on Metal GPU to guarantee zero audio stutter.
pub fn decide(
    model_dir: PathBuf,
    state: &str,
    questions: serde_json::Value,
    timeout_ms: u64,
    tts_in_flight_probe: impl Fn() -> bool,
) -> SystemOneDecideResult {
    let clamped_ms = timeout_ms.clamp(60, 2_500);
    let started = Instant::now();

    // Yield up to 45ms if Qwen3-TTS is actively synthesizing a Metal chunk; never compete with live audio
    if tts_in_flight_probe() {
        let yield_until = Instant::now() + Duration::from_millis(45);
        while tts_in_flight_probe() && Instant::now() < yield_until {
            std::thread::sleep(Duration::from_millis(9));
        }
        if tts_in_flight_probe() {
            return SystemOneDecideResult {
                ok: false,
                device: Some("gpu".to_string()),
                latency_ms: Some(started.elapsed().as_millis() as u64),
                answers: None,
                error: Some("tts_gpu_busy".to_string()),
            };
        }
    }

    let Some(tx) = ensure_worker_sender() else {
        return SystemOneDecideResult {
            ok: false,
            device: None,
            latency_ms: None,
            answers: None,
            error: Some("system_one worker unavailable".to_string()),
        };
    };

    let (reply_tx, reply_rx) = mpsc::channel();
    if tx
        .send(WorkerCommand::Decide {
            model_dir,
            state: state.to_string(),
            questions,
            reply: reply_tx,
        })
        .is_err()
    {
        return SystemOneDecideResult {
            ok: false,
            device: None,
            latency_ms: None,
            answers: None,
            error: Some("worker channel closed".to_string()),
        };
    }

    let remaining_ms = clamped_ms.saturating_sub(started.elapsed().as_millis() as u64).max(40);
    match reply_rx.recv_timeout(Duration::from_millis(remaining_ms)) {
        Ok(res) => res,
        Err(_) => SystemOneDecideResult {
            ok: false,
            device: None,
            latency_ms: Some(started.elapsed().as_millis() as u64),
            answers: None,
            error: Some(format!("timeout({clamped_ms}ms)")),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::score_option_logits;

    #[test]
    fn option_logit_softmax_is_calibrated_and_numerically_stable() {
        let scores = vec![
            ("speak_first".to_string(), 102.0),
            ("concurrent".to_string(), 100.0),
            ("act_first".to_string(), 99.0),
        ];
        let (best, conf, probs) = score_option_logits(&scores).expect("softmax result");
        assert_eq!(best, "speak_first");
        assert!(conf > 0.8 && conf < 0.9, "unexpected conf: {conf}");
        let sum: f64 = probs
            .values()
            .filter_map(|v| v.as_f64())
            .sum();
        assert!((sum - 1.0).abs() < 0.01, "probabilities should sum to 1: {sum}");
    }
}
