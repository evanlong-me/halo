//! Fast pure-Rust quantized (`Q8_0` Metal) Qwen3-TTS Talker, CodePredictor & Single-Sync Sampler.
//! Eliminates `qwen_tts`'s 3 major M1 Pro bottlenecks:
//!  1. Software-emulated BF16 -> native `Q8_0` Metal `QMatMul` + `F32` norms/activations
//!  2. Eager `repeat_kv` + CPU mask uploads -> fused Metal `sdpa_vector` / `sdpa_full`
//!  3. 60 GPU->CPU sync stalls/frame in `sample_token` -> 1 single `to_vec1` sync per codebook

use candle_core::{DType, Device, IndexOp, Module, Result, Tensor};
use candle_nn::{Embedding, ops};
use qwen_tts::config::tts_config::Config as QwenTtsConfig;
use qwen_tts::nn::sampling::SamplingConfig;

use super::qwen_tts_weights::{MmapTextEmbedding, QLinear, SafetensorsLoader};

const MAX_ROPE_SEQ: usize = 2048;

pub(super) struct FastRng(u64);

impl FastRng {
    pub(super) fn from_clock() -> Self {
        let seed = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x9E37_79B9_7F4A_7C15)
            ^ 0xBF58_476D_1CE4_E5B9;
        Self(if seed == 0 { 0xD1B5_4A32_D192_ED03 } else { seed })
    }

    #[inline]
    pub(super) fn next_f32(&mut self) -> f32 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        let v = x.wrapping_mul(0x2545_F491_4F6C_DD1D);
        ((v >> 40) as f32) * (1.0 / ((1u64 << 24) as f32))
    }
}

/// Single-sync pure-CPU token sampler matching PyTorch/Qwen3-TTS ordering:
/// repetition_penalty -> suppress_tokens/min_new_tokens -> greedy|temperature -> top_k -> top_p -> sample.
pub(super) fn sample_logits_fast(
    logits: &Tensor,
    cfg: &SamplingConfig,
    generated_tokens: &[i64],
    current_step: usize,
    rng: &mut FastRng,
) -> Result<i64> {
    let mut vals = logits.to_dtype(DType::F32)?.to_vec1::<f32>()?;
    let vocab = vals.len();
    if vocab == 0 {
        return Ok(0);
    }

    if cfg.repetition_penalty != 1.0 && !generated_tokens.is_empty() {
        let pen = cfg.repetition_penalty as f32;
        let inv_pen = 1.0 / pen;
        for &tok in generated_tokens {
            let idx = tok as usize;
            if idx < vocab {
                if vals[idx] > 0.0 {
                    vals[idx] *= inv_pen;
                } else {
                    vals[idx] *= pen;
                }
            }
        }
    }

    for &tok in &cfg.suppress_tokens {
        if tok < vocab {
            vals[tok] = f32::NEG_INFINITY;
        }
    }
    if current_step < cfg.min_new_tokens
        && let Some(eos) = cfg.eos_token_id
        && eos < vocab
    {
        vals[eos] = f32::NEG_INFINITY;
    }

    let argmax_of = |slice: &[f32]| -> i64 {
        let mut best_i = 0usize;
        let mut best_v = f32::NEG_INFINITY;
        for (i, &v) in slice.iter().enumerate() {
            if v > best_v {
                best_v = v;
                best_i = i;
            }
        }
        best_i as i64
    };

    if !cfg.do_sample {
        return Ok(argmax_of(&vals));
    }

    let inv_temp = if cfg.temperature > 0.0 && cfg.temperature != 1.0 {
        (1.0 / cfg.temperature) as f32
    } else {
        1.0
    };
    if inv_temp != 1.0 {
        for v in &mut vals {
            if v.is_finite() {
                *v *= inv_temp;
            }
        }
    }

    let mut cands: Vec<(usize, f32)> = vals
        .iter()
        .enumerate()
        .filter(|(_, v)| v.is_finite())
        .map(|(i, &v)| (i, v))
        .collect();
    if cands.is_empty() {
        return Ok(0);
    }

    if cfg.top_k > 0 && cfg.top_k < cands.len() {
        let k = cfg.top_k;
        cands.select_nth_unstable_by(k - 1, |a, b| {
            b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal)
        });
        cands.truncate(k);
    }

    if cfg.top_p < 1.0 {
        cands.sort_unstable_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    }

    let max_l = cands.iter().map(|(_, v)| *v).fold(f32::NEG_INFINITY, f32::max);
    let mut sum = 0.0_f32;
    let mut probs = Vec::with_capacity(cands.len());
    for &(idx, v) in &cands {
        let p = (v - max_l).exp();
        sum += p;
        probs.push((idx, p));
    }
    if sum <= 0.0 || !sum.is_finite() {
        return Ok(cands[0].0 as i64);
    }

    if cfg.top_p < 1.0 {
        let cutoff = (cfg.top_p as f32) * sum;
        let mut cum = 0.0_f32;
        let mut keep = probs.len();
        for (i, &(_, p)) in probs.iter().enumerate() {
            cum += p;
            if cum > cutoff {
                keep = i + 1;
                break;
            }
        }
        probs.truncate(keep.max(1));
        sum = probs.iter().map(|(_, p)| *p).sum();
    }

    let target = rng.next_f32() * sum;
    let mut cum = 0.0_f32;
    for &(idx, p) in &probs {
        cum += p;
        if target < cum {
            return Ok(idx as i64);
        }
    }
    Ok(probs
        .iter()
        .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
        .map(|(i, _)| *i as i64)
        .unwrap_or(0))
}

fn build_rope_tables(max_seq: usize, head_dim: usize, theta: f64, device: &Device) -> Result<(Tensor, Tensor)> {
    let half = head_dim / 2;
    let mut cos = vec![0.0_f32; max_seq * half];
    let mut sin = vec![0.0_f32; max_seq * half];
    for pos in 0..max_seq {
        let base = pos * half;
        for i in 0..half {
            let inv_freq = 1.0 / theta.powf((2 * i) as f64 / head_dim as f64);
            let angle = (pos as f64) * inv_freq;
            cos[base + i] = angle.cos() as f32;
            sin[base + i] = angle.sin() as f32;
        }
    }
    Ok((
        Tensor::from_vec(cos, (max_seq, half), device)?,
        Tensor::from_vec(sin, (max_seq, half), device)?,
    ))
}

fn rms_norm_f32(x: &Tensor, weight: &Tensor, eps: f64) -> Result<Tensor> {
    if x.device().is_metal() {
        return ops::rms_norm(x, weight, eps as f32);
    }
    let var = x.sqr()?.mean_keepdim(candle_core::D::Minus1)?;
    let inv = (var + eps)?.sqrt()?.recip()?;
    x.broadcast_mul(&inv)?.broadcast_mul(weight)
}

fn repeat_kv(x: &Tensor, n_rep: usize) -> Result<Tensor> {
    if n_rep == 1 {
        return x.contiguous();
    }
    let (b, h_kv, s, d) = x.dims4()?;
    x.unsqueeze(2)?
        .expand((b, h_kv, n_rep, s, d))?
        .reshape((b, h_kv * n_rep, s, d))?
        .contiguous()
}

fn eager_causal_attention(
    q: &Tensor,
    k: &Tensor,
    v: &Tensor,
    num_kv_groups: usize,
    scale: f64,
    offset: usize,
) -> Result<Tensor> {
    let (_, _, q_len, _) = q.dims4()?;
    let (_, _, kv_len, _) = k.dims4()?;
    let k_rep = repeat_kv(k, num_kv_groups)?;
    let v_rep = repeat_kv(v, num_kv_groups)?;
    let mut scores = q.matmul(&k_rep.transpose(2, 3)?)?.affine(scale, 0.0)?;
    if q_len > 1 {
        let mut mask = vec![0.0_f32; q_len * kv_len];
        for i in 0..q_len {
            let max_j = offset + i;
            for j in (max_j + 1)..kv_len {
                mask[i * kv_len + j] = f32::NEG_INFINITY;
            }
        }
        let m = Tensor::from_vec(mask, (1, 1, q_len, kv_len), q.device())?;
        scores = scores.broadcast_add(&m)?;
    }
    ops::softmax_last_dim(&scores)?.matmul(&v_rep)
}

pub(super) struct FastKvCache {
    layers: Vec<Option<(Tensor, Tensor)>>,
    pub(super) seq_len: usize,
}

impl FastKvCache {
    pub(super) fn new(num_layers: usize) -> Self {
        Self { layers: vec![None; num_layers], seq_len: 0 }
    }

    fn update(&mut self, layer_idx: usize, k: Tensor, v: Tensor) -> Result<(Tensor, Tensor)> {
        let new_len = k.dim(2)?;
        let out = match self.layers[layer_idx].take() {
            Some((pk, pv)) => {
                let fk = Tensor::cat(&[&pk, &k], 2)?;
                let fv = Tensor::cat(&[&pv, &v], 2)?;
                (fk, fv)
            }
            None => (k, v),
        };
        if layer_idx == 0 {
            self.seq_len += new_len;
        }
        self.layers[layer_idx] = Some((out.0.clone(), out.1.clone()));
        Ok(out)
    }
}

struct FastDecoderLayer {
    input_norm: Tensor,
    q_proj: QLinear,
    k_proj: QLinear,
    v_proj: QLinear,
    o_proj: QLinear,
    q_norm: Tensor,
    k_norm: Tensor,
    post_attn_norm: Tensor,
    gate_proj: QLinear,
    up_proj: QLinear,
    down_proj: QLinear,
    num_heads: usize,
    num_kv_heads: usize,
    head_dim: usize,
    rms_eps: f64,
    scale: f32,
}

impl FastDecoderLayer {
    fn load(
        prefix: &str,
        num_heads: usize,
        num_kv_heads: usize,
        head_dim: usize,
        rms_eps: f64,
        loader: &SafetensorsLoader,
    ) -> Result<Self> {
        let sa = format!("{prefix}.self_attn");
        let mlp = format!("{prefix}.mlp");
        Ok(Self {
            input_norm: loader.load_f32(&format!("{prefix}.input_layernorm.weight"))?,
            q_proj: loader.load_qlinear(&format!("{sa}.q_proj"), false)?,
            k_proj: loader.load_qlinear(&format!("{sa}.k_proj"), false)?,
            v_proj: loader.load_qlinear(&format!("{sa}.v_proj"), false)?,
            o_proj: loader.load_qlinear(&format!("{sa}.o_proj"), false)?,
            q_norm: loader.load_f32(&format!("{sa}.q_norm.weight"))?,
            k_norm: loader.load_f32(&format!("{sa}.k_norm.weight"))?,
            post_attn_norm: loader.load_f32(&format!("{prefix}.post_attention_layernorm.weight"))?,
            gate_proj: loader.load_qlinear(&format!("{mlp}.gate_proj"), false)?,
            up_proj: loader.load_qlinear(&format!("{mlp}.up_proj"), false)?,
            down_proj: loader.load_qlinear(&format!("{mlp}.down_proj"), false)?,
            num_heads,
            num_kv_heads,
            head_dim,
            rms_eps,
            scale: (head_dim as f32).powf(-0.5),
        })
    }

    fn forward(
        &self,
        xs: &Tensor,
        cos: &Tensor,
        sin: &Tensor,
        layer_idx: usize,
        offset: usize,
        cache: &mut FastKvCache,
    ) -> Result<Tensor> {
        let (b, s, _) = xs.dims3()?;
        let h = rms_norm_f32(xs, &self.input_norm, self.rms_eps)?;
        let q = self
            .q_proj
            .forward(&h)?
            .reshape((b, s, self.num_heads, self.head_dim))?;
        let k = self
            .k_proj
            .forward(&h)?
            .reshape((b, s, self.num_kv_heads, self.head_dim))?;
        let v = self
            .v_proj
            .forward(&h)?
            .reshape((b, s, self.num_kv_heads, self.head_dim))?;

        let q = rms_norm_f32(&q, &self.q_norm, self.rms_eps)?
            .transpose(1, 2)?
            .contiguous()?;
        let k = rms_norm_f32(&k, &self.k_norm, self.rms_eps)?
            .transpose(1, 2)?
            .contiguous()?;
        let v = v.transpose(1, 2)?.contiguous()?;

        let q = candle_nn::rotary_emb::rope(&q, cos, sin)?;
        let k = candle_nn::rotary_emb::rope(&k, cos, sin)?;
        let (k, v) = cache.update(layer_idx, k, v)?;

        // IMPORTANT: Metal `sdpa_vector` (q_len <= 8) does NOT apply a causal mask!
        // Use Metal SDPA only for q_len == 1 (do_causal=false) or q_len > 8 (do_causal=true).
        let attn = if q.device().is_metal() && s == 1 {
            ops::sdpa(&q, &k, &v, None, false, self.scale, 1.0)?
        } else if q.device().is_metal() && s > 8 {
            ops::sdpa(&q, &k, &v, None, true, self.scale, 1.0)?
        } else {
            eager_causal_attention(&q, &k, &v, self.num_heads / self.num_kv_heads, self.scale as f64, offset)?
        };
        let attn = attn
            .transpose(1, 2)?
            .contiguous()?
            .reshape((b, s, self.num_heads * self.head_dim))?;
        let xs = (xs + self.o_proj.forward(&attn)?)?;

        let h2 = rms_norm_f32(&xs, &self.post_attn_norm, self.rms_eps)?;
        let gate = ops::silu(&self.gate_proj.forward(&h2)?)?;
        let up = self.up_proj.forward(&h2)?;
        let mlp_out = self.down_proj.forward(&(gate * up)?)?;
        &xs + &mlp_out
    }
}

struct FastCodePredictor {
    layers: Vec<FastDecoderLayer>,
    norm: Tensor,
    cos: Tensor,
    sin: Tensor,
    codec_embeddings: Vec<Embedding>,
    lm_heads: Vec<QLinear>,
    small_to_mtp_projection: Option<QLinear>,
    num_code_groups: usize,
    rms_eps: f64,
}

impl FastCodePredictor {
    fn load(config: &QwenTtsConfig, loader: &SafetensorsLoader, device: &Device) -> Result<Self> {
        let tc = &config.talker_config;
        let cc = &tc.code_predictor_config;
        let base = "talker.code_predictor";
        let layers = (0..cc.num_hidden_layers)
            .map(|i| {
                FastDecoderLayer::load(
                    &format!("{base}.model.layers.{i}"),
                    cc.num_attention_heads,
                    cc.num_key_value_heads,
                    cc.head_dim,
                    cc.rms_norm_eps,
                    loader,
                )
            })
            .collect::<Result<Vec<_>>>()?;
        let norm = loader.load_f32(&format!("{base}.model.norm.weight"))?;
        let (cos, sin) = build_rope_tables(64, cc.head_dim, cc.rope_theta, device)?;
        let n_sub = cc.num_code_groups.saturating_sub(1);
        let codec_embeddings = (0..n_sub)
            .map(|i| loader.load_embedding_f32(&format!("{base}.model.codec_embedding.{i}.weight")))
            .collect::<Result<Vec<_>>>()?;
        let lm_heads = (0..n_sub)
            .map(|i| loader.load_qlinear(&format!("{base}.lm_head.{i}"), false))
            .collect::<Result<Vec<_>>>()?;
        let small_to_mtp_projection = if cc.hidden_size != tc.hidden_size {
            Some(loader.load_qlinear(&format!("{base}.small_to_mtp_projection"), true)?)
        } else {
            None
        };
        Ok(Self {
            layers,
            norm,
            cos,
            sin,
            codec_embeddings,
            lm_heads,
            small_to_mtp_projection,
            num_code_groups: cc.num_code_groups,
            rms_eps: cc.rms_norm_eps,
        })
    }

    fn forward_layers(&self, xs: &Tensor, offset: usize, cache: &mut FastKvCache) -> Result<Tensor> {
        let seq = xs.dim(1)?;
        let cos = self.cos.narrow(0, offset, seq)?;
        let sin = self.sin.narrow(0, offset, seq)?;
        let mut h = xs.clone();
        for (i, layer) in self.layers.iter().enumerate() {
            h = layer.forward(&h, &cos, &sin, i, offset, cache)?;
        }
        rms_norm_f32(&h, &self.norm, self.rms_eps)
    }

    fn generate_codes(
        &self,
        pred_in: &Tensor,
        sampling: &SamplingConfig,
        rng: &mut FastRng,
    ) -> Result<Vec<u32>> {
        let hidden = if let Some(ref proj) = self.small_to_mtp_projection {
            proj.forward(pred_in)?
        } else {
            pred_in.clone()
        };
        let mut cache = FastKvCache::new(self.layers.len());
        let init_len = hidden.dim(1)?;
        let out = self.forward_layers(&hidden, 0, &mut cache)?;
        let last_h = out.i((0, init_len - 1, ..))?.unsqueeze(0)?;
        let logits0 = self.lm_heads[0].forward(&last_h)?.i((0, ..))?;
        let mut codes = Vec::with_capacity(self.num_code_groups.saturating_sub(1));
        codes.push(sample_logits_fast(&logits0, sampling, &[], 0, rng)? as u32);
        let mut pos = init_len;

        for cb_idx in 2..self.num_code_groups {
            let prev = Tensor::from_vec(vec![*codes.last().unwrap()], 1, hidden.device())?;
            let emb = self.codec_embeddings[cb_idx - 2].forward(&prev)?;
            let emb = if let Some(ref proj) = self.small_to_mtp_projection {
                proj.forward(&emb)?
            } else {
                emb
            }
            .unsqueeze(1)?;
            let step_out = self.forward_layers(&emb, pos, &mut cache)?;
            let h = step_out.i((0, 0, ..))?.unsqueeze(0)?;
            let logits = self.lm_heads[cb_idx - 1].forward(&h)?.i((0, ..))?;
            codes.push(sample_logits_fast(&logits, sampling, &[], cb_idx - 1, rng)? as u32);
            pos += 1;
        }
        Ok(codes)
    }
}

pub(super) struct FastTalker {
    layers: Vec<FastDecoderLayer>,
    norm: Tensor,
    cos: Tensor,
    sin: Tensor,
    codec_embedding: Embedding,
    text_embedding: MmapTextEmbedding,
    text_fc1: QLinear,
    text_fc2: QLinear,
    codec_head: QLinear,
    code_predictor: FastCodePredictor,
    config: QwenTtsConfig,
    device: Device,
}

impl FastTalker {
    pub(super) fn load(config: &QwenTtsConfig, loader: &SafetensorsLoader, device: &Device) -> Result<Self> {
        let tc = &config.talker_config;
        let head_dim = tc.head_dim;
        let layers = (0..tc.num_hidden_layers)
            .map(|i| {
                FastDecoderLayer::load(
                    &format!("talker.model.layers.{i}"),
                    tc.num_attention_heads,
                    tc.num_key_value_heads,
                    head_dim,
                    tc.rms_norm_eps,
                    loader,
                )
            })
            .collect::<Result<Vec<_>>>()?;
        let norm = loader.load_f32("talker.model.norm.weight")?;
        let (cos, sin) = build_rope_tables(MAX_ROPE_SEQ, head_dim, tc.rope_theta, device)?;
        let codec_embedding = loader.load_embedding_f32("talker.model.codec_embedding.weight")?;
        let text_embedding = loader.load_mmap_text_embedding("talker.model.text_embedding.weight")?;
        let text_fc1 = loader.load_qlinear("talker.text_projection.linear_fc1", true)?;
        let text_fc2 = loader.load_qlinear("talker.text_projection.linear_fc2", true)?;
        let codec_head = loader.load_qlinear("talker.codec_head", false)?;
        let code_predictor = FastCodePredictor::load(config, loader, device)?;
        Ok(Self {
            layers,
            norm,
            cos,
            sin,
            codec_embedding,
            text_embedding,
            text_fc1,
            text_fc2,
            codec_head,
            code_predictor,
            config: config.clone(),
            device: device.clone(),
        })
    }

    pub(super) fn num_layers(&self) -> usize {
        self.layers.len()
    }

    pub(super) fn special_tokens(&self) -> (usize, usize, usize) {
        let tc = &self.config.talker_config;
        (tc.codec_eos_token_id, tc.codec_bos_id, tc.codec_pad_id)
    }

    pub(super) fn embed_code(&self, ids: &[u32]) -> Result<Tensor> {
        let t = Tensor::from_vec(ids.to_vec(), (1, ids.len()), &self.device)?;
        self.codec_embedding.forward(&t)
    }

    fn embed_and_project_text(&self, ids: &[u32]) -> Result<Tensor> {
        let emb = self.text_embedding.embed_ids(ids, &self.device)?;
        let h = ops::silu(&self.text_fc1.forward(&emb)?)?;
        self.text_fc2.forward(&h)
    }

    pub(super) fn build_prompt(
        &self,
        text_ids: &[u32],
        instruct_ids: Option<&[u32]>,
        language: &str,
        speaker: Option<&str>,
    ) -> Result<(Tensor, Option<Tensor>, Tensor)> {
        let tc = &self.config.talker_config;
        let tts_special = self.embed_and_project_text(&[
            self.config.tts_bos_token_id as u32,
            self.config.tts_eos_token_id as u32,
            self.config.tts_pad_token_id as u32,
        ])?;
        let tts_bos = tts_special.i((.., 0..1, ..))?.contiguous()?;
        let tts_eos = tts_special.i((.., 1..2, ..))?.contiguous()?;
        let tts_pad = tts_special.i((.., 2..3, ..))?.contiguous()?;

        let mut lang_lower = language.to_lowercase();
        if (lang_lower == "chinese" || lang_lower == "auto")
            && let (Some(spk), Some(dmap)) = (speaker, tc.spk_is_dialect.as_ref())
            && let Some(val) = dmap.get(&spk.to_lowercase())
            && let Some(dname) = val.as_dialect()
        {
            lang_lower = dname.to_lowercase();
        }
        let mut prefill_ids = if lang_lower != "auto"
            && let Some(lmap) = tc.codec_language_id.as_ref()
            && let Some(&lid) = lmap.get(&lang_lower)
        {
            vec![tc.codec_think_id as u32, tc.codec_think_bos_id as u32, lid as u32, tc.codec_think_eos_id as u32]
        } else {
            vec![tc.codec_nothink_id as u32, tc.codec_think_bos_id as u32, tc.codec_think_eos_id as u32]
        };
        if let (Some(spk), Some(smap)) = (speaker, tc.spk_id.as_ref())
            && let Some(&sid) = smap.get(&spk.to_lowercase())
        {
            prefill_ids.push(sid as u32);
        }
        prefill_ids.push(tc.codec_pad_id as u32);
        prefill_ids.push(tc.codec_bos_id as u32);

        let codec_input = self.embed_code(&prefill_ids)?;
        let codec_seq_len = prefill_ids.len();
        let role_embed = self.embed_and_project_text(&text_ids[..text_ids.len().min(3)])?;

        let pad_count = codec_seq_len.saturating_sub(2);
        let tts_layer = if pad_count > 0 {
            let p_exp = tts_pad.expand((1, pad_count, tc.hidden_size))?;
            Tensor::cat(&[&p_exp, &tts_bos], 1)?
        } else {
            tts_bos.clone()
        };
        let codec_no_last = codec_input.i((.., ..(codec_seq_len - 1), ..))?;
        let combined = (&tts_layer + &codec_no_last)?;
        let mut prompt = Tensor::cat(&[&role_embed, &combined], 1)?;

        if let Some(i_ids) = instruct_ids
            && !i_ids.is_empty()
        {
            let i_emb = self.embed_and_project_text(i_ids)?;
            prompt = Tensor::cat(&[&i_emb, &prompt], 1)?;
        }

        let trailing = if text_ids.len() > 8 {
            let content = &text_ids[3..text_ids.len() - 5];
            let content_emb = self.embed_and_project_text(content)?;
            let text_with_eos = Tensor::cat(&[&content_emb, &tts_eos], 1)?;
            let pad_ids = vec![tc.codec_pad_id as u32; content.len() + 1];
            let trail_embed = (&text_with_eos + &self.embed_code(&pad_ids)?)?;
            let final_bos = (&tts_pad + &self.embed_code(&[tc.codec_bos_id as u32])?)?;
            prompt = Tensor::cat(&[&prompt, &trail_embed, &final_bos], 1)?;
            Some(tts_pad.clone())
        } else if text_ids.len() > 3 {
            let first = self.embed_and_project_text(&text_ids[3..4])?;
            let last_c = codec_input.i((.., (codec_seq_len - 1).., ..))?;
            prompt = Tensor::cat(&[&prompt, &(&first + &last_c)?], 1)?;
            Some(tts_pad.clone())
        } else {
            Some(tts_pad.clone())
        };

        Ok((prompt, trailing, tts_pad))
    }

    pub(super) fn forward_with_cache(
        &self,
        xs: &Tensor,
        offset: usize,
        cache: &mut FastKvCache,
    ) -> Result<(Tensor, Tensor)> {
        let seq = xs.dim(1)?;
        let cos = self.cos.narrow(0, offset, seq)?;
        let sin = self.sin.narrow(0, offset, seq)?;
        let mut h = xs.clone();
        for (i, layer) in self.layers.iter().enumerate() {
            h = layer.forward(&h, &cos, &sin, i, offset, cache)?;
        }
        let h = rms_norm_f32(&h, &self.norm, self.config.talker_config.rms_norm_eps)?;
        let logits = self.codec_head.forward(&h)?;
        Ok((logits, h))
    }

    pub(super) fn predict_subcodes(
        &self,
        last_h: &Tensor,
        code0: u32,
        sub_sampling: &SamplingConfig,
        rng: &mut FastRng,
    ) -> Result<Vec<u32>> {
        let c0_emb = self.embed_code(&[code0])?;
        let pred_in = Tensor::cat(&[last_h, &c0_emb], 1)?;
        self.code_predictor.generate_codes(&pred_in, sub_sampling, rng)
    }

    pub(super) fn sum_code_embeddings(&self, all_codes: &[u32]) -> Result<Tensor> {
        let mut sum = self.embed_code(&[all_codes[0]])?;
        for (i, &c) in all_codes.iter().enumerate().skip(1) {
            if let Some(emb) = self.code_predictor.codec_embeddings.get(i - 1) {
                let ct = Tensor::from_vec(vec![c], (1, 1), &self.device)?;
                sum = (sum + emb.forward(&ct)?)?;
            }
        }
        Ok(sum)
    }
}
