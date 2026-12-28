//! Pure-Rust Candle Qwen3-ASR autoregressive LLM decoder (`thinker.model`).
//! Features RMSNorm, per-head Q/K RMSNorm, NeoX split-half RoPE (`theta = 1e6`),
//! grouped-query attention (GQA) with KV cache, SwiGLU MLP, and tied `lm_head`.

use candle_core::{DType, Device, Module, Result, Tensor};
use candle_nn::{Linear, VarBuilder, linear_no_bias, ops};

use super::qwen_asr_encoder::QwenAsrConfig;

fn rms_norm(x: &Tensor, weight: &Tensor, eps: f64) -> Result<Tensor> {
    let dtype = x.dtype();
    let xf = x.to_dtype(DType::F32)?;
    let var = xf.sqr()?.mean_keepdim(candle_core::D::Minus1)?;
    let inv = (var + eps)?.sqrt()?.recip()?;
    xf.broadcast_mul(&inv)?
        .to_dtype(dtype)?
        .broadcast_mul(weight)
}

fn build_rope_tables(
    max_seq: usize,
    head_dim: usize,
    theta: f32,
    device: &Device,
) -> Result<(Tensor, Tensor)> {
    let half = head_dim / 2;
    let mut cos_data = vec![0.0_f32; max_seq * head_dim];
    let mut sin_data = vec![0.0_f32; max_seq * head_dim];
    for pos in 0..max_seq {
        let c_row = &mut cos_data[pos * head_dim..(pos + 1) * head_dim];
        let s_row = &mut sin_data[pos * head_dim..(pos + 1) * head_dim];
        for d in 0..half {
            let freq = 1.0_f32 / theta.powf((2 * d) as f32 / head_dim as f32);
            let angle = pos as f32 * freq;
            let c = angle.cos();
            let s = angle.sin();
            c_row[d] = c;
            c_row[half + d] = c;
            s_row[d] = s;
            s_row[half + d] = s;
        }
    }
    let cos = Tensor::from_vec(cos_data, (max_seq, 1, head_dim), device)?;
    let sin = Tensor::from_vec(sin_data, (max_seq, 1, head_dim), device)?;
    Ok((cos, sin))
}

fn apply_rope_neox(x: &Tensor, cos: &Tensor, sin: &Tensor) -> Result<Tensor> {
    let dtype = x.dtype();
    let head_dim = x.dim(2)?;
    let half = head_dim / 2;
    let xf = x.to_dtype(DType::F32)?;
    let x1 = xf.narrow(2, 0, half)?;
    let x2 = xf.narrow(2, half, half)?;
    let rotated = Tensor::cat(&[&x2.neg()?, &x1], 2)?;
    let out = (xf.broadcast_mul(cos)? + rotated.broadcast_mul(sin)?)?;
    out.to_dtype(dtype)
}

fn causal_mask(seq_q: usize, seq_k: usize, q_offset: usize, device: &Device) -> Result<Tensor> {
    let mut mask = vec![0.0_f32; seq_q * seq_k];
    for i in 0..seq_q {
        let limit = q_offset + i;
        let row = &mut mask[i * seq_k..(i + 1) * seq_k];
        for (j, cell) in row.iter_mut().enumerate() {
            if j > limit {
                *cell = -1e9_f32;
            }
        }
    }
    Tensor::from_vec(mask, (1, seq_q, seq_k), device)
}

pub(super) struct DecoderKvCache {
    layers: Vec<Option<(Tensor, Tensor)>>,
    pub(super) pos: usize,
}

impl DecoderKvCache {
    pub(super) fn new(n_layers: usize) -> Self {
        Self {
            layers: vec![None; n_layers],
            pos: 0,
        }
    }
}

struct DecoderLayer {
    input_norm: Tensor,
    q_proj: Linear,
    k_proj: Linear,
    v_proj: Linear,
    o_proj: Linear,
    q_norm: Tensor,
    k_norm: Tensor,
    post_attn_norm: Tensor,
    gate_proj: Linear,
    up_proj: Linear,
    down_proj: Linear,
}

impl DecoderLayer {
    fn load(cfg: &QwenAsrConfig, vb: VarBuilder) -> Result<Self> {
        let h = cfg.dec_hidden;
        let q_dim = cfg.dec_heads * cfg.dec_head_dim;
        let kv_dim = cfg.dec_kv_heads * cfg.dec_head_dim;
        let sa = vb.pp("self_attn");
        let mlp = vb.pp("mlp");
        Ok(Self {
            input_norm: vb.pp("input_layernorm").get(h, "weight")?,
            q_proj: linear_no_bias(h, q_dim, sa.pp("q_proj"))?,
            k_proj: linear_no_bias(h, kv_dim, sa.pp("k_proj"))?,
            v_proj: linear_no_bias(h, kv_dim, sa.pp("v_proj"))?,
            o_proj: linear_no_bias(q_dim, h, sa.pp("o_proj"))?,
            q_norm: sa.pp("q_norm").get(cfg.dec_head_dim, "weight")?,
            k_norm: sa.pp("k_norm").get(cfg.dec_head_dim, "weight")?,
            post_attn_norm: vb.pp("post_attention_layernorm").get(h, "weight")?,
            gate_proj: linear_no_bias(h, cfg.dec_intermediate, mlp.pp("gate_proj"))?,
            up_proj: linear_no_bias(h, cfg.dec_intermediate, mlp.pp("up_proj"))?,
            down_proj: linear_no_bias(cfg.dec_intermediate, h, mlp.pp("down_proj"))?,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn forward(
        &self,
        x: &Tensor,
        cfg: &QwenAsrConfig,
        cos: &Tensor,
        sin: &Tensor,
        kv_slot: &mut Option<(Tensor, Tensor)>,
        q_offset: usize,
        mask: Option<&Tensor>,
    ) -> Result<Tensor> {
        let seq = x.dim(0)?;
        let dtype = x.dtype();
        let eps = cfg.dec_rms_norm_eps;
        let n_heads = cfg.dec_heads;
        let n_kv_heads = cfg.dec_kv_heads;
        let head_dim = cfg.dec_head_dim;
        let heads_per_kv = n_heads / n_kv_heads;
        let scale = 1.0 / (head_dim as f64).sqrt();

        let h = rms_norm(x, &self.input_norm, eps)?;
        let q = self.q_proj.forward(&h)?.reshape((seq, n_heads, head_dim))?;
        let k = self.k_proj.forward(&h)?.reshape((seq, n_kv_heads, head_dim))?;
        let v = self.v_proj.forward(&h)?.reshape((seq, n_kv_heads, head_dim))?;

        let q = apply_rope_neox(&rms_norm(&q, &self.q_norm, eps)?, cos, sin)?
            .transpose(0, 1)?
            .contiguous()?; // [n_heads, seq, head_dim]
        let k = apply_rope_neox(&rms_norm(&k, &self.k_norm, eps)?, cos, sin)?
            .transpose(0, 1)?
            .contiguous()?; // [n_kv_heads, seq, head_dim]
        let v = v.transpose(0, 1)?.contiguous()?; // [n_kv_heads, seq, head_dim]

        let (k_full, v_full) = match kv_slot.take() {
            Some((prev_k, prev_v)) => (
                Tensor::cat(&[&prev_k, &k], 1)?,
                Tensor::cat(&[&prev_v, &v], 1)?,
            ),
            None => (k, v),
        };
        let total_k = k_full.dim(1)?;
        *kv_slot = Some((k_full.clone(), v_full.clone()));

        let (k_rep, v_rep) = if heads_per_kv == 1 {
            (k_full, v_full)
        } else {
            let kr = k_full
                .unsqueeze(1)?
                .expand((n_kv_heads, heads_per_kv, total_k, head_dim))?
                .contiguous()?
                .reshape((n_heads, total_k, head_dim))?;
            let vr = v_full
                .unsqueeze(1)?
                .expand((n_kv_heads, heads_per_kv, total_k, head_dim))?
                .contiguous()?
                .reshape((n_heads, total_k, head_dim))?;
            (kr, vr)
        };

        let _ = q_offset;
        let qf = q.to_dtype(DType::F32)?;
        let kf = k_rep.to_dtype(DType::F32)?;
        let mut scores = (qf.matmul(&kf.transpose(1, 2)?.contiguous()?)? * scale)?;
        if let Some(m) = mask {
            scores = scores.broadcast_add(m)?;
        }
        let probs = ops::softmax_last_dim(&scores)?.to_dtype(dtype)?;
        let attn_out = probs
            .matmul(&v_rep)?
            .transpose(0, 1)?
            .contiguous()?
            .reshape((seq, n_heads * head_dim))?;

        let x = (x + self.o_proj.forward(&attn_out)?)?;
        let h2 = rms_norm(&x, &self.post_attn_norm, eps)?;
        let gate = self.gate_proj.forward(&h2)?.silu()?;
        let up = self.up_proj.forward(&h2)?;
        let ffn = self.down_proj.forward(&gate.mul(&up)?)?;
        x + ffn
    }
}

pub(super) struct QwenAsrDecoder {
    cfg: QwenAsrConfig,
    device: Device,
    dtype: DType,
    embed_tokens: Tensor,
    layers: Vec<DecoderLayer>,
    final_norm: Tensor,
    rope_cos: Tensor,
    rope_sin: Tensor,
}

impl QwenAsrDecoder {
    pub(super) fn load(
        cfg: &QwenAsrConfig,
        vb: VarBuilder,
        device: Device,
        dtype: DType,
    ) -> Result<Self> {
        let vb = vb.pp("thinker.model");
        let embed_tokens = vb
            .pp("embed_tokens")
            .get((cfg.vocab_size, cfg.dec_hidden), "weight")?;
        let mut layers = Vec::with_capacity(cfg.dec_layers);
        for i in 0..cfg.dec_layers {
            layers.push(DecoderLayer::load(cfg, vb.pp(format!("layers.{i}")))?);
        }
        let final_norm = vb.pp("norm").get(cfg.dec_hidden, "weight")?;
        let (rope_cos, rope_sin) =
            build_rope_tables(4096, cfg.dec_head_dim, cfg.dec_rope_theta, &device)?;
        Ok(Self {
            cfg: cfg.clone(),
            device,
            dtype,
            embed_tokens,
            layers,
            final_norm,
            rope_cos,
            rope_sin,
        })
    }

    pub(super) fn dtype(&self) -> DType {
        self.dtype
    }

    pub(super) fn embed_tokens(&self, ids: &[u32]) -> Result<Tensor> {
        let idx = Tensor::from_slice(ids, ids.len(), &self.device)?;
        self.embed_tokens.index_select(&idx, 0)
    }

    pub(super) fn forward_embeds(
        &self,
        embeds: &Tensor,
        cache: &mut DecoderKvCache,
    ) -> Result<Tensor> {
        let seq = embeds.dim(0)?;
        let q_offset = cache.pos;
        let end_pos = q_offset + seq;
        let (cos, sin) = if end_pos <= self.rope_cos.dim(0)? {
            (
                self.rope_cos.narrow(0, q_offset, seq)?,
                self.rope_sin.narrow(0, q_offset, seq)?,
            )
        } else {
            let (big_c, big_s) =
                build_rope_tables(end_pos + 256, self.cfg.dec_head_dim, self.cfg.dec_rope_theta, &self.device)?;
            (big_c.narrow(0, q_offset, seq)?, big_s.narrow(0, q_offset, seq)?)
        };

        let mask = if seq > 1 {
            Some(causal_mask(seq, q_offset + seq, q_offset, &self.device)?)
        } else {
            None
        };

        let mut h = embeds.to_dtype(self.dtype)?;
        for (i, layer) in self.layers.iter().enumerate() {
            h = layer.forward(
                &h,
                &self.cfg,
                &cos,
                &sin,
                &mut cache.layers[i],
                q_offset,
                mask.as_ref(),
            )?;
        }
        cache.pos += seq;
        Ok(h)
    }

    pub(super) fn next_token_greedy(&self, last_hidden: &Tensor) -> Result<u32> {
        let normed = rms_norm(last_hidden, &self.final_norm, self.cfg.dec_rms_norm_eps)?;
        let logits = normed.matmul(&self.embed_tokens.t()?.contiguous()?)?;
        logits
            .squeeze(0)?
            .to_dtype(DType::F32)?
            .argmax(0)?
            .to_scalar::<u32>()
    }
}
