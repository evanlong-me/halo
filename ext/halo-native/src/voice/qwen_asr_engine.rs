//! In-process pure-Rust Qwen3-ASR engine (Candle + Metal).
//! Replaces the C `vendor/qwen-asr/` engine, `halo-qwen-asr` subprocess, and `build.rs` clang step.
//! Supports both Qwen3-ASR 0.6B and 1.7B safetensors checkpoints (single or sharded).

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use candle_core::{DType, Device, Tensor};
use candle_nn::VarBuilder;

use super::qwen_asr_audio::{SAMPLE_RATE, compact_silence, mel_spectrogram, pcm16_le_to_f32};
use super::qwen_asr_decoder::{DecoderKvCache, QwenAsrDecoder};
use super::qwen_asr_encoder::{QwenAsrConfig, QwenAsrEncoder};
use super::types::{TranscribeResult, is_model_ready, model_dir};

const PROMPT_PREFIX: &[u32] = &[151_644, 8_948, 198, 151_645, 198, 151_644, 872, 198, 151_669];
const PROMPT_SUFFIX: &[u32] = &[151_670, 151_645, 198, 151_644, 77_091, 198];
const TOKEN_ENDOFTEXT: u32 = 151_643;
const TOKEN_IM_END: u32 = 151_645;
const TOKEN_ASR_TEXT: u32 = 151_704;
const MAX_DECODE_TOKENS: usize = 2048;
const MAX_SEGMENT_SAMPLES: usize = SAMPLE_RATE * 120; // 120s

/// Lightweight GPT-2 byte-level BPE decoder backed by `vocab.json`.
pub(super) struct QwenAsrVocab {
    id_to_bytes: Vec<Vec<u8>>,
}

impl QwenAsrVocab {
    fn gpt2_unicode_to_byte() -> HashMap<char, u8> {
        let mut map = HashMap::with_capacity(256);
        let mut extra = 0u32;
        for b in 0u8..=255 {
            let is_normal = (33..=126).contains(&b) || (161..=172).contains(&b) || b >= 174;
            let cp = if is_normal {
                b as u32
            } else {
                let c = 256 + extra;
                extra += 1;
                c
            };
            if let Some(ch) = char::from_u32(cp) {
                map.insert(ch, b);
            }
        }
        map
    }

    pub(super) fn from_json_str(raw: &str) -> Result<Self, String> {
        let parsed: HashMap<String, u32> =
            serde_json::from_str(raw).map_err(|e| format!("parse vocab.json failed: {e}"))?;
        let max_id = parsed.values().copied().max().unwrap_or(0) as usize;
        let mut id_to_bytes = vec![Vec::new(); max_id + 1];
        let u2b = Self::gpt2_unicode_to_byte();
        for (tok, id) in parsed {
            let mut bytes = Vec::with_capacity(tok.len());
            for ch in tok.chars() {
                if let Some(&b) = u2b.get(&ch) {
                    bytes.push(b);
                } else {
                    let mut tmp = [0u8; 4];
                    bytes.extend_from_slice(ch.encode_utf8(&mut tmp).as_bytes());
                }
            }
            if (id as usize) < id_to_bytes.len() {
                id_to_bytes[id as usize] = bytes;
            }
        }
        Ok(Self { id_to_bytes })
    }

    fn from_dir(model_dir: &Path) -> Result<Self, String> {
        let raw = fs::read_to_string(model_dir.join("vocab.json"))
            .map_err(|e| format!("read vocab.json failed: {e}"))?;
        Self::from_json_str(&raw)
    }

    pub(super) fn decode(&self, ids: &[u32]) -> String {
        let mut buf = Vec::with_capacity(ids.len() * 4);
        for &id in ids {
            if let Some(bytes) = self.id_to_bytes.get(id as usize) {
                buf.extend_from_slice(bytes);
            }
        }
        String::from_utf8_lossy(&buf).trim().to_string()
    }
}

fn discover_safetensors_shards(dir: &Path) -> Result<Vec<PathBuf>, String> {
    let single = dir.join("model.safetensors");
    if single.is_file() {
        return Ok(vec![single]);
    }
    let mut shards: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| format!("read model dir failed: {e}"))?
        .filter_map(|e| e.ok().map(|ent| ent.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|name| name.starts_with("model-") && name.ends_with(".safetensors"))
        })
        .collect();
    shards.sort();
    if shards.is_empty() {
        return Err(format!("No safetensors weights found in {}", dir.display()));
    }
    Ok(shards)
}

fn shard_header_contains(shards: &[PathBuf], tensor_name: &str) -> bool {
    for path in shards {
        let Ok(mut f) = File::open(path) else {
            continue;
        };
        let mut len_buf = [0u8; 8];
        if f.read_exact(&mut len_buf).is_err() {
            continue;
        }
        let header_len = u64::from_le_bytes(len_buf) as usize;
        if header_len == 0 || header_len > 64 * 1024 * 1024 {
            continue;
        }
        let mut header_buf = vec![0u8; header_len];
        if f.read_exact(&mut header_buf).is_err() {
            continue;
        }
        if let Ok(json_str) = std::str::from_utf8(&header_buf)
            && json_str.contains(tensor_name)
        {
            return true;
        }
    }
    false
}

fn find_split_point(samples: &[f32], target: usize) -> usize {
    let search_half = SAMPLE_RATE * 5;
    let lo = target.saturating_sub(search_half);
    let hi = (target + search_half).min(samples.len());
    let win = SAMPLE_RATE / 10; // 100ms
    let mut best_energy = f32::INFINITY;
    let mut best_center = target.min(samples.len());

    let mut pos = lo;
    while pos + win <= hi {
        let slice = &samples[pos..pos + win];
        let energy: f32 = slice.iter().map(|&v| v * v).sum::<f32>() / slice.len().max(1) as f32;
        if energy < best_energy {
            best_energy = energy;
            best_center = pos + slice.len() / 2;
        }
        pos += win / 2;
    }
    best_center
}

struct LoadedQwenAsr {
    encoder: QwenAsrEncoder,
    decoder: QwenAsrDecoder,
    vocab: QwenAsrVocab,
}

impl LoadedQwenAsr {
    fn load(dir: &Path) -> Result<Self, String> {
        let shards = discover_safetensors_shards(dir)?;
        let cfg = if shard_header_contains(
            &shards,
            "thinker.audio_tower.layers.18.self_attn.q_proj.weight",
        ) {
            QwenAsrConfig::qwen3_asr_1_7b()
        } else {
            QwenAsrConfig::qwen3_asr_0_6b()
        };

        let device = Device::new_metal(0).unwrap_or(Device::Cpu);
        let dec_dtype = if device.is_metal() {
            DType::BF16
        } else {
            DType::F32
        };

        // Safety: safetensors shards remain immutable on disk for the lifetime of the engine.
        let enc_vb = unsafe {
            VarBuilder::from_mmaped_safetensors(&shards, DType::F32, &device)
                .map_err(|e| format!("mmap encoder safetensors failed: {e}"))?
        };
        let dec_vb = unsafe {
            VarBuilder::from_mmaped_safetensors(&shards, dec_dtype, &device)
                .map_err(|e| format!("mmap decoder safetensors failed: {e}"))?
        };

        let encoder = QwenAsrEncoder::load(&cfg, enc_vb, device.clone())
            .map_err(|e| format!("load Qwen3-ASR encoder failed: {e}"))?;
        let decoder = QwenAsrDecoder::load(&cfg, dec_vb, device, dec_dtype)
            .map_err(|e| format!("load Qwen3-ASR decoder failed: {e}"))?;
        let vocab = QwenAsrVocab::from_dir(dir)?;

        Ok(Self {
            encoder,
            decoder,
            vocab,
        })
    }

    fn transcribe_segment(&self, samples: &[f32]) -> Result<String, String> {
        let (mel, n_frames) = mel_spectrogram(samples)?;
        let enc_out = self
            .encoder
            .forward(&mel, n_frames)
            .and_then(|t| t.to_dtype(self.decoder.dtype()))
            .map_err(|e| format!("Qwen3-ASR encoder forward failed: {e}"))?;

        let prefix = self
            .decoder
            .embed_tokens(PROMPT_PREFIX)
            .map_err(|e| format!("embed prefix failed: {e}"))?;
        let suffix = self
            .decoder
            .embed_tokens(PROMPT_SUFFIX)
            .map_err(|e| format!("embed suffix failed: {e}"))?;

        let input_embeds = Tensor::cat(&[&prefix, &enc_out, &suffix], 0)
            .map_err(|e| format!("concat input embeds failed: {e}"))?;
        let total_seq = input_embeds
            .dim(0)
            .map_err(|e| format!("read input seq failed: {e}"))?;
        if total_seq < 2 {
            return Ok(String::new());
        }

        let mut cache = DecoderKvCache::new(28);
        let prefill = input_embeds
            .narrow(0, 0, total_seq - 1)
            .map_err(|e| format!("narrow prefill failed: {e}"))?;
        self.decoder
            .forward_embeds(&prefill, &mut cache)
            .map_err(|e| format!("decoder prefill failed: {e}"))?;

        let mut step_embed = input_embeds
            .narrow(0, total_seq - 1, 1)
            .map_err(|e| format!("narrow last embed failed: {e}"))?;
        let mut past_asr_text = false;
        let mut out_ids = Vec::with_capacity(64);

        for _ in 0..MAX_DECODE_TOKENS {
            let hidden = self
                .decoder
                .forward_embeds(&step_embed, &mut cache)
                .map_err(|e| format!("decoder step failed: {e}"))?;
            let token = self
                .decoder
                .next_token_greedy(&hidden)
                .map_err(|e| format!("greedy argmax failed: {e}"))?;
            if token == TOKEN_ENDOFTEXT || token == TOKEN_IM_END {
                break;
            }
            if token == TOKEN_ASR_TEXT {
                past_asr_text = true;
            } else if past_asr_text {
                out_ids.push(token);
            }
            step_embed = self
                .decoder
                .embed_tokens(&[token])
                .map_err(|e| format!("embed token failed: {e}"))?;
        }

        Ok(self.vocab.decode(&out_ids))
    }

    fn transcribe_samples(&self, samples: &[f32]) -> Result<String, String> {
        let compacted = compact_silence(samples);
        if compacted.len() <= MAX_SEGMENT_SAMPLES {
            return self.transcribe_segment(&compacted);
        }

        let mut parts = Vec::new();
        let mut start = 0;
        while start < compacted.len() {
            let remaining = compacted.len() - start;
            let end = if remaining <= MAX_SEGMENT_SAMPLES {
                compacted.len()
            } else {
                find_split_point(&compacted, start + MAX_SEGMENT_SAMPLES)
                    .max(start + SAMPLE_RATE)
                    .min(compacted.len())
            };
            let text = self.transcribe_segment(&compacted[start..end])?;
            if !text.is_empty() {
                parts.push(text);
            }
            start = end;
        }
        Ok(parts.join(" "))
    }
}

static QWEN_ASR_ENGINE: OnceLock<Mutex<Option<LoadedQwenAsr>>> = OnceLock::new();

fn engine_slot() -> &'static Mutex<Option<LoadedQwenAsr>> {
    QWEN_ASR_ENGINE.get_or_init(|| Mutex::new(None))
}

fn ensure_loaded(slot: &mut Option<LoadedQwenAsr>) -> Result<&LoadedQwenAsr, String> {
    if slot.is_none() {
        if !is_model_ready("asr") {
            return Err("请先在「软件设置 → 语音」中下载语音识别包".to_string());
        }
        let dir = model_dir("asr")?;
        *slot = Some(LoadedQwenAsr::load(&dir)?);
    }
    Ok(slot.as_ref().unwrap())
}

pub(super) fn prewarm_qwen_asr() {
    if let Ok(mut slot) = engine_slot().lock() {
        let _ = ensure_loaded(&mut slot);
    }
}

pub(super) fn shutdown_qwen_asr() {
    if let Ok(mut slot) = engine_slot().lock() {
        *slot = None;
    }
}

pub(super) fn transcribe_qwen_asr_pcm16(pcm_16k: &[u8]) -> Result<TranscribeResult, String> {
    let samples = pcm16_le_to_f32(pcm_16k);
    if samples.len() < 160 {
        return Ok(TranscribeResult {
            ok: true,
            text: String::new(),
            engine: Some("qwen".to_string()),
        });
    }
    let mut slot = engine_slot()
        .lock()
        .map_err(|_| "qwen asr engine lock poisoned".to_string())?;
    let engine = ensure_loaded(&mut slot)?;
    let text = engine.transcribe_samples(&samples)?;
    Ok(TranscribeResult {
        ok: true,
        text,
        engine: Some("qwen".to_string()),
    })
}
