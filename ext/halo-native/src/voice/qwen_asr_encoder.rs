//! Pure-Rust Candle Qwen3-ASR audio encoder (`thinker.audio_tower`).
//! Runs in `DType::F32` on Metal/CPU for exact parity with `qwen_asr_encoder.c`:
//! 3x stride-2 Conv2D + GELU → linear `conv_out` → per-chunk sinusoidal PE
//! → windowed bidirectional multi-head self-attention → `ln_post` → `proj1` (GELU) → `proj2`.

use candle_core::{DType, Device, Module, Result, Tensor};
use candle_nn::{Conv2d, Conv2dConfig, LayerNorm, Linear, VarBuilder, conv2d, layer_norm, linear, linear_no_bias, ops};

use super::qwen_asr_audio::N_MEL;

#[derive(Clone, Debug)]
pub(super) struct QwenAsrConfig {
    pub(super) enc_d_model: usize,
    pub(super) enc_layers: usize,
    pub(super) enc_heads: usize,
    pub(super) enc_head_dim: usize,
    pub(super) enc_ffn_dim: usize,
    pub(super) enc_output_dim: usize,
    pub(super) enc_n_window_infer: usize,
    pub(super) enc_chunk_size: usize,
    pub(super) conv_hidden: usize,
    pub(super) dec_hidden: usize,
    pub(super) dec_layers: usize,
    pub(super) dec_heads: usize,
    pub(super) dec_kv_heads: usize,
    pub(super) dec_head_dim: usize,
    pub(super) dec_intermediate: usize,
    pub(super) vocab_size: usize,
    pub(super) dec_rms_norm_eps: f64,
    pub(super) dec_rope_theta: f32,
}

impl QwenAsrConfig {
    pub(super) fn qwen3_asr_0_6b() -> Self {
        Self {
            enc_d_model: 896,
            enc_layers: 18,
            enc_heads: 14,
            enc_head_dim: 64,
            enc_ffn_dim: 3584,
            enc_output_dim: 1024,
            enc_n_window_infer: 800,
            enc_chunk_size: 100,
            conv_hidden: 480,
            dec_hidden: 1024,
            dec_layers: 28,
            dec_heads: 16,
            dec_kv_heads: 8,
            dec_head_dim: 128,
            dec_intermediate: 3072,
            vocab_size: 151_936,
            dec_rms_norm_eps: 1e-6,
            dec_rope_theta: 1_000_000.0,
        }
    }

    pub(super) fn qwen3_asr_1_7b() -> Self {
        Self {
            enc_d_model: 1024,
            enc_layers: 24,
            enc_heads: 16,
            enc_head_dim: 64,
            enc_ffn_dim: 4096,
            enc_output_dim: 2048,
            enc_n_window_infer: 800,
            enc_chunk_size: 100,
            conv_hidden: 480,
            dec_hidden: 2048,
            dec_layers: 28,
            dec_heads: 16,
            dec_kv_heads: 8,
            dec_head_dim: 128,
            dec_intermediate: 6144,
            vocab_size: 151_936,
            dec_rms_norm_eps: 1e-6,
            dec_rope_theta: 1_000_000.0,
        }
    }
}

/// Output time length after three `kernel=3, stride=2, padding=1` convolutions.
pub(super) fn conv_out_len(n: usize) -> usize {
    let mut x = n;
    for _ in 0..3 {
        if x == 0 {
            return 0;
        }
        x = (x - 1) / 2 + 1;
    }
    x
}

fn sinusoidal_pe(n_pos: usize, d_model: usize, device: &Device) -> Result<Tensor> {
    let half = d_model / 2;
    let denom = half.saturating_sub(1).max(1) as f32;
    let log_timescale = 10_000.0_f32.ln() / denom;
    let mut data = vec![0.0_f32; n_pos * d_model];
    for p in 0..n_pos {
        let row = &mut data[p * d_model..(p + 1) * d_model];
        for d in 0..half {
            let angle = p as f32 * (-(d as f32) * log_timescale).exp();
            row[d] = angle.sin();
            row[half + d] = angle.cos();
        }
    }
    Tensor::from_vec(data, (n_pos, d_model), device)
}

struct EncoderLayer {
    attn_norm: LayerNorm,
    q_proj: Linear,
    k_proj: Linear,
    v_proj: Linear,
    out_proj: Linear,
    ffn_norm: LayerNorm,
    fc1: Linear,
    fc2: Linear,
}

impl EncoderLayer {
    fn load(cfg: &QwenAsrConfig, vb: VarBuilder) -> Result<Self> {
        let d = cfg.enc_d_model;
        let sa = vb.pp("self_attn");
        Ok(Self {
            attn_norm: layer_norm(d, 1e-5, vb.pp("self_attn_layer_norm"))?,
            q_proj: linear(d, d, sa.pp("q_proj"))?,
            k_proj: linear(d, d, sa.pp("k_proj"))?,
            v_proj: linear(d, d, sa.pp("v_proj"))?,
            out_proj: linear(d, d, sa.pp("out_proj"))?,
            ffn_norm: layer_norm(d, 1e-5, vb.pp("final_layer_norm"))?,
            fc1: linear(d, cfg.enc_ffn_dim, vb.pp("fc1"))?,
            fc2: linear(cfg.enc_ffn_dim, d, vb.pp("fc2"))?,
        })
    }

    fn forward(
        &self,
        x: &Tensor,
        n_heads: usize,
        head_dim: usize,
        window_token_size: usize,
    ) -> Result<Tensor> {
        let total_tokens = x.dim(0)?;
        let d_model = n_heads * head_dim;
        let scale = 1.0 / (head_dim as f64).sqrt();

        let h = self.attn_norm.forward(x)?;
        let q_all = self.q_proj.forward(&h)?;
        let k_all = self.k_proj.forward(&h)?;
        let v_all = self.v_proj.forward(&h)?;

        let mut win_outs = Vec::with_capacity(total_tokens.div_ceil(window_token_size));
        let mut ws = 0;
        while ws < total_tokens {
            let wlen = window_token_size.min(total_tokens - ws);
            let q = q_all
                .narrow(0, ws, wlen)?
                .reshape((wlen, n_heads, head_dim))?
                .transpose(0, 1)?
                .contiguous()?;
            let k = k_all
                .narrow(0, ws, wlen)?
                .reshape((wlen, n_heads, head_dim))?
                .transpose(0, 1)?
                .contiguous()?;
            let v = v_all
                .narrow(0, ws, wlen)?
                .reshape((wlen, n_heads, head_dim))?
                .transpose(0, 1)?
                .contiguous()?;

            let scores = (q.matmul(&k.transpose(1, 2)?.contiguous()?)? * scale)?;
            let probs = ops::softmax_last_dim(&scores)?;
            let out = probs
                .matmul(&v)?
                .transpose(0, 1)?
                .contiguous()?
                .reshape((wlen, d_model))?;
            win_outs.push(out);
            ws += wlen;
        }

        let attn_cat = if win_outs.len() == 1 {
            win_outs.pop().unwrap()
        } else {
            let refs: Vec<&Tensor> = win_outs.iter().collect();
            Tensor::cat(&refs, 0)?
        };

        let x = (x + self.out_proj.forward(&attn_cat)?)?;
        let h2 = self.ffn_norm.forward(&x)?;
        let ffn = self.fc2.forward(&self.fc1.forward(&h2)?.gelu()?)?;
        x + ffn
    }
}

pub(super) struct QwenAsrEncoder {
    cfg: QwenAsrConfig,
    device: Device,
    conv1: Conv2d,
    conv2: Conv2d,
    conv3: Conv2d,
    conv_out: Linear,
    layers: Vec<EncoderLayer>,
    ln_post: LayerNorm,
    proj1: Linear,
    proj2: Linear,
}

impl QwenAsrEncoder {
    pub(super) fn load(cfg: &QwenAsrConfig, vb: VarBuilder, device: Device) -> Result<Self> {
        let ch = cfg.conv_hidden;
        let conv_cfg = Conv2dConfig {
            padding: 1,
            stride: 2,
            ..Default::default()
        };
        let vb = vb.pp("thinker.audio_tower");
        let conv1 = conv2d(1, ch, 3, conv_cfg, vb.pp("conv2d1"))?;
        let conv2 = conv2d(ch, ch, 3, conv_cfg, vb.pp("conv2d2"))?;
        let conv3 = conv2d(ch, ch, 3, conv_cfg, vb.pp("conv2d3"))?;
        let h3 = conv_out_len(N_MEL); // 16
        let conv_out = linear_no_bias(ch * h3, cfg.enc_d_model, vb.pp("conv_out"))?;

        let mut layers = Vec::with_capacity(cfg.enc_layers);
        for i in 0..cfg.enc_layers {
            layers.push(EncoderLayer::load(cfg, vb.pp(format!("layers.{i}")))?);
        }

        Ok(Self {
            cfg: cfg.clone(),
            device,
            conv1,
            conv2,
            conv3,
            conv_out,
            layers,
            ln_post: layer_norm(cfg.enc_d_model, 1e-5, vb.pp("ln_post"))?,
            proj1: linear(cfg.enc_d_model, cfg.enc_d_model, vb.pp("proj1"))?,
            proj2: linear(cfg.enc_d_model, cfg.enc_output_dim, vb.pp("proj2"))?,
        })
    }

    /// Encodes `[N_MEL, mel_frames]` row-major `f32` mel features into `[tokens, enc_output_dim]` (`F32`).
    pub(super) fn forward(&self, mel: &[f32], mel_frames: usize) -> Result<Tensor> {
        let chunk_size = self.cfg.enc_chunk_size;
        let ch = self.cfg.conv_hidden;
        let h3 = conv_out_len(N_MEL);
        let conv_proj_dim = ch * h3;

        let mut chunk_tensors = Vec::with_capacity(mel_frames.div_ceil(chunk_size));
        let mut start = 0;
        while start < mel_frames {
            let chunk_w = chunk_size.min(mel_frames - start);
            let mut chunk_buf = Vec::with_capacity(N_MEL * chunk_w);
            for m in 0..N_MEL {
                let row_start = m * mel_frames + start;
                chunk_buf.extend_from_slice(&mel[row_start..row_start + chunk_w]);
            }
            let inp = Tensor::from_vec(chunk_buf, (1, 1, N_MEL, chunk_w), &self.device)?
                .to_dtype(DType::F32)?;
            let c1 = self.conv1.forward(&inp)?.gelu()?;
            let c2 = self.conv2.forward(&c1)?.gelu()?;
            let c3 = self.conv3.forward(&c2)?.gelu()?; // [1, ch, h3, w3]
            let w3 = c3.dim(3)?;
            let reshaped = c3
                .squeeze(0)?
                .permute((2, 0, 1))?
                .contiguous()?
                .reshape((w3, conv_proj_dim))?;
            let projected = self.conv_out.forward(&reshaped)?;
            let pe = sinusoidal_pe(w3, self.cfg.enc_d_model, &self.device)?;
            chunk_tensors.push((projected + pe)?);
            start += chunk_w;
        }

        let mut x = if chunk_tensors.len() == 1 {
            chunk_tensors.pop().unwrap()
        } else {
            let refs: Vec<&Tensor> = chunk_tensors.iter().collect();
            Tensor::cat(&refs, 0)?
        };

        let tokens_per_chunk = conv_out_len(chunk_size);
        let window_token_size =
            (tokens_per_chunk * (self.cfg.enc_n_window_infer / chunk_size).max(1)).max(1);

        for layer in &self.layers {
            x = layer.forward(
                &x,
                self.cfg.enc_heads,
                self.cfg.enc_head_dim,
                window_token_size,
            )?;
        }

        let x = self.ln_post.forward(&x)?;
        let x = self.proj1.forward(&x)?.gelu()?;
        self.proj2.forward(&x)
    }
}
