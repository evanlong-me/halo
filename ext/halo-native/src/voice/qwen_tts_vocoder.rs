//! Metal-friendly fast stateful decoder for Qwen3-TTS 12.5Hz `TokenizerV2`.
//! Replaces four bottlenecks from upstream `qwen_tts::audio::decoder::v2`:
//!  1. `ConvNeXtBlock`'s depthwise `CausalConv1d(dim=1024, groups=1024)` (which `candle-core 0.9`
//!     splits into 1,024 separate single-channel GPU convs + `Tensor::cat`) -> 7-tap vectorized
//!     causal broadcast-mul accumulation.
//!  2. 29 un-cached `SnakeBeta` `exp(alpha)` / `1 / (exp(beta) + 1e-9)` chains -> precomputed once
//!     at load time in `F32`.
//!  3. 12 `1x1` `CausalConv1d` im2col/transpose round-trips in residual units -> direct contiguous
//!     matrix multiplication.
//!  4. Upstream `CausalConvTranspose1d` left-pad trim bug (`23.1ms` dropped per chunk) & redundant
//!     left-context re-vocoding -> exact right-only causal trim + stateful overlap-add streaming
//!     (`streaming_step`) so every frame is vocoded exactly once with zero chunk boundary seams.

use candle_core::{DType, Device, Result, Tensor};
use candle_nn::{
    Conv1d, Conv1dConfig, ConvTranspose1d, ConvTranspose1dConfig, LayerNorm, Linear, Module,
    VarBuilder, conv_transpose1d, conv1d, layer_norm, linear, linear_no_bias, ops,
};
use qwen_tts::audio::decoder::config::TokenizerV2DecoderConfig;
use qwen_tts::audio::quantizer::SplitResidualVectorQuantizer;
use qwen_tts::audio::tokenizer::v2::config::TokenizerV2Config;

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

fn build_rope_tables(
    max_seq: usize,
    head_dim: usize,
    theta: f64,
    device: &Device,
) -> Result<(Tensor, Tensor)> {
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

/// Per-utterance streaming cache holding exact causal conv tails, transpose-conv overlap-add
/// tails, and sliding-window transformer KV history so frames are vocoded strictly once.
pub(super) struct FastAudioStreamState {
    pre_conv: Option<Tensor>,
    transformer: TransformerKvState,
    upsample_overflows: Vec<Option<Tensor>>,
    convnext_states: Vec<Option<Tensor>>,
    decoder_pre_conv: Option<Tensor>,
    block_states: Vec<DecoderBlockStreamState>,
    decoder_final_conv: Option<Tensor>,
}

struct TransformerKvState {
    kv: Vec<Option<(Tensor, Tensor)>>,
    offset: usize,
}

struct DecoderBlockStreamState {
    upsample_overflow: Option<Tensor>,
    res_conv1_states: [Option<Tensor>; 3],
}

/// Causal 1D convolution (`stride = 1, groups = 1`) with exact streaming tail buffer.
#[derive(Debug, Clone)]
pub(super) struct FastCausalConv1d {
    conv: Conv1d,
    padding: usize,
}

impl FastCausalConv1d {
    pub(super) fn new(
        in_channels: usize,
        out_channels: usize,
        kernel_size: usize,
        dilation: usize,
        stride: usize,
        vb: VarBuilder,
    ) -> Result<Self> {
        let effective_kernel = (kernel_size - 1) * dilation + 1;
        let padding = effective_kernel.saturating_sub(stride);
        let cfg = Conv1dConfig {
            padding: 0,
            dilation,
            stride,
            groups: 1,
            ..Default::default()
        };
        let conv = conv1d(in_channels, out_channels, kernel_size, cfg, vb.pp("conv"))?;
        Ok(Self { conv, padding })
    }

    pub(super) fn forward(&self, xs: &Tensor) -> Result<Tensor> {
        if self.padding > 0 {
            self.conv.forward(&xs.pad_with_zeros(2, self.padding, 0)?)
        } else {
            self.conv.forward(xs)
        }
    }

    pub(super) fn step(&self, xs: &Tensor, state: &mut Option<Tensor>) -> Result<Tensor> {
        if self.padding == 0 {
            return self.conv.forward(xs);
        }
        let padded = match state.take() {
            Some(prev) => Tensor::cat(&[&prev, xs], 2)?,
            None => xs.pad_with_zeros(2, self.padding, 0)?,
        };
        let p_len = padded.dim(2)?;
        *state = Some(padded.narrow(2, p_len - self.padding, self.padding)?.contiguous()?);
        self.conv.forward(&padded)
    }
}

/// Causal transposed 1D convolution matching Qwen3-TTS `trim_right_ratio = 1.0`
/// (`left_pad = 0`, `trim_right = kernel_size - stride`) with exact overlap-add streaming.
#[derive(Debug, Clone)]
pub(super) struct FastCausalTransposeConv1d {
    conv: ConvTranspose1d,
    trim_right: usize,
    bias_3d: Option<Tensor>,
}

impl FastCausalTransposeConv1d {
    pub(super) fn new(
        in_channels: usize,
        out_channels: usize,
        kernel_size: usize,
        stride: usize,
        vb: VarBuilder,
    ) -> Result<Self> {
        let cfg = ConvTranspose1dConfig {
            padding: 0,
            stride,
            dilation: 1,
            output_padding: 0,
            groups: 1,
        };
        let conv = conv_transpose1d(in_channels, out_channels, kernel_size, cfg, vb.pp("conv"))?;
        let bias_3d = conv
            .bias()
            .map(|b| b.reshape((1, out_channels, 1))?.contiguous())
            .transpose()?;
        let trim_right = kernel_size.saturating_sub(stride);
        Ok(Self {
            conv,
            trim_right,
            bias_3d,
        })
    }

    pub(super) fn step(&self, xs: &Tensor, overflow: &mut Option<Tensor>) -> Result<Tensor> {
        let mut y = self.conv.forward(xs)?;
        if let Some(ov) = overflow.take() {
            let ov_len = ov.dim(2)?;
            let y_len = y.dim(2)?;
            let head = (y.narrow(2, 0, ov_len)? + ov)?;
            let rest = y.narrow(2, ov_len, y_len - ov_len)?;
            y = Tensor::cat(&[&head, &rest], 2)?;
        }
        if self.trim_right > 0 {
            let y_len = y.dim(2)?;
            let tail_raw = y.narrow(2, y_len - self.trim_right, self.trim_right)?;
            let tail = match &self.bias_3d {
                Some(b) => tail_raw.broadcast_sub(b)?,
                None => tail_raw,
            };
            *overflow = Some(tail.contiguous()?);
            y = y.narrow(2, 0, y_len - self.trim_right)?;
        }
        Ok(y)
    }
}

/// Precomputes `exp(alpha)` and `1 / (exp(beta) + 1e-9)` once at load time.
#[derive(Debug, Clone)]
pub(super) struct FastSnakeBeta {
    alpha_exp: Tensor,
    inv_beta: Tensor,
}

impl FastSnakeBeta {
    pub(super) fn new(channels: usize, vb: VarBuilder) -> Result<Self> {
        let alpha = vb.get(channels, "alpha")?.to_dtype(DType::F32)?;
        let beta = vb.get(channels, "beta")?.to_dtype(DType::F32)?;
        let alpha_exp = alpha.exp()?.reshape((1, channels, 1))?.contiguous()?;
        let inv_beta = (beta.exp()? + 1e-9)?
            .recip()?
            .reshape((1, channels, 1))?
            .contiguous()?;
        Ok(Self {
            alpha_exp,
            inv_beta,
        })
    }

    pub(super) fn forward(&self, xs: &Tensor) -> Result<Tensor> {
        let original_dtype = xs.dtype();
        let xs_f32 = if original_dtype == DType::F32 {
            xs.clone()
        } else {
            xs.to_dtype(DType::F32)?
        };
        let sin_sq = xs_f32.broadcast_mul(&self.alpha_exp)?.sin()?.sqr()?;
        let out = (&xs_f32 + sin_sq.broadcast_mul(&self.inv_beta)?)?;
        if original_dtype == DType::F32 {
            Ok(out)
        } else {
            out.to_dtype(original_dtype)
        }
    }
}

/// Exact weight-compatible replacement for `CausalConv1d(dim, dim, kernel_size=1)`.
#[derive(Debug, Clone)]
pub(super) struct FastPointwiseConv1d {
    weight: Tensor,
    bias: Tensor,
}

impl FastPointwiseConv1d {
    pub(super) fn new(dim: usize, vb: VarBuilder) -> Result<Self> {
        let conv_vb = vb.pp("conv");
        let weight = conv_vb
            .get((dim, dim, 1), "weight")?
            .reshape((1, dim, dim))?
            .contiguous()?;
        let bias = conv_vb
            .get(dim, "bias")?
            .reshape((1, dim, 1))?
            .contiguous()?;
        Ok(Self { weight, bias })
    }

    pub(super) fn forward(&self, xs: &Tensor) -> Result<Tensor> {
        let xs_c = if xs.is_contiguous() {
            xs.clone()
        } else {
            xs.contiguous()?
        };
        let y = if xs_c.dim(0)? == 1 {
            self.weight.matmul(&xs_c)?
        } else {
            self.weight.broadcast_matmul(&xs_c)?
        };
        y.broadcast_add(&self.bias)
    }
}

/// Exact weight-compatible replacement for `ConvNeXtBlock` using vectorized 7-tap causal depthwise conv.
#[derive(Debug, Clone)]
pub(super) struct FastConvNeXtBlock {
    dw_taps: [Tensor; 7],
    dw_bias: Tensor,
    norm: LayerNorm,
    pwconv1: Linear,
    pwconv2: Linear,
    gamma: Tensor,
}

impl FastConvNeXtBlock {
    pub(super) fn new(dim: usize, vb: VarBuilder) -> Result<Self> {
        let dw_vb = vb.pp("dwconv").pp("conv");
        let w = dw_vb.get((dim, 1, 7), "weight")?;
        let dw_taps = [
            w.narrow(2, 0, 1)?.reshape((1, dim, 1))?.contiguous()?,
            w.narrow(2, 1, 1)?.reshape((1, dim, 1))?.contiguous()?,
            w.narrow(2, 2, 1)?.reshape((1, dim, 1))?.contiguous()?,
            w.narrow(2, 3, 1)?.reshape((1, dim, 1))?.contiguous()?,
            w.narrow(2, 4, 1)?.reshape((1, dim, 1))?.contiguous()?,
            w.narrow(2, 5, 1)?.reshape((1, dim, 1))?.contiguous()?,
            w.narrow(2, 6, 1)?.reshape((1, dim, 1))?.contiguous()?,
        ];
        let dw_bias = dw_vb
            .get(dim, "bias")?
            .reshape((1, dim, 1))?
            .contiguous()?;

        let norm = layer_norm(dim, 1e-6, vb.pp("norm"))?;
        let pwconv1 = linear(dim, 4 * dim, vb.pp("pwconv1"))?;
        let pwconv2 = linear(4 * dim, dim, vb.pp("pwconv2"))?;
        let gamma = vb
            .get_with_hints(dim, "gamma", candle_nn::Init::Const(1e-6))?
            .reshape((1, 1, dim))?
            .contiguous()?;

        Ok(Self {
            dw_taps,
            dw_bias,
            norm,
            pwconv1,
            pwconv2,
            gamma,
        })
    }

    fn apply_with_padded(&self, xs: &Tensor, padded: &Tensor) -> Result<Tensor> {
        let length = xs.dim(2)?;
        let mut hidden = padded.narrow(2, 0, length)?.broadcast_mul(&self.dw_taps[0])?;
        for k in 1..7 {
            let tap = padded.narrow(2, k, length)?.broadcast_mul(&self.dw_taps[k])?;
            hidden = (hidden + tap)?;
        }
        let hidden = hidden.broadcast_add(&self.dw_bias)?;
        let hidden = hidden.transpose(1, 2)?;
        let hidden = self.norm.forward(&hidden)?;
        let hidden = self.pwconv1.forward(&hidden)?;
        let hidden = hidden.gelu()?;
        let hidden = self.pwconv2.forward(&hidden)?;
        let hidden = hidden.broadcast_mul(&self.gamma)?;
        let hidden = hidden.transpose(1, 2)?;
        xs + hidden
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn forward(&self, xs: &Tensor) -> Result<Tensor> {
        let padded = xs.pad_with_zeros(2, 6, 0)?;
        self.apply_with_padded(xs, &padded)
    }

    pub(super) fn step(&self, xs: &Tensor, state: &mut Option<Tensor>) -> Result<Tensor> {
        let padded = match state.take() {
            Some(prev) => Tensor::cat(&[&prev, xs], 2)?,
            None => xs.pad_with_zeros(2, 6, 0)?,
        };
        let p_len = padded.dim(2)?;
        *state = Some(padded.narrow(2, p_len - 6, 6)?.contiguous()?);
        self.apply_with_padded(xs, &padded)
    }
}

#[derive(Debug, Clone)]
struct FastDecoderTransformerLayer {
    input_norm: Tensor,
    post_attn_norm: Tensor,
    attn_scale_vec: Tensor,
    mlp_scale_vec: Tensor,
    q_proj: Linear,
    k_proj: Linear,
    v_proj: Linear,
    o_proj: Linear,
    gate_proj: Linear,
    up_proj: Linear,
    down_proj: Linear,
    num_heads: usize,
    num_kv_heads: usize,
    head_dim: usize,
    rms_eps: f64,
    scale: f64,
}

impl FastDecoderTransformerLayer {
    fn new(cfg: &TokenizerV2DecoderConfig, vb: VarBuilder) -> Result<Self> {
        let head_dim = cfg
            .head_dim
            .unwrap_or(cfg.hidden_size / cfg.num_attention_heads);
        let sa_vb = vb.pp("self_attn");
        let make_attn_linear = |in_d: usize, out_d: usize, name: &str| {
            if cfg.attention_bias {
                linear(in_d, out_d, sa_vb.pp(name))
            } else {
                linear_no_bias(in_d, out_d, sa_vb.pp(name))
            }
        };
        let q_proj = make_attn_linear(cfg.hidden_size, cfg.num_attention_heads * head_dim, "q_proj")?;
        let k_proj = make_attn_linear(cfg.hidden_size, cfg.num_key_value_heads * head_dim, "k_proj")?;
        let v_proj = make_attn_linear(cfg.hidden_size, cfg.num_key_value_heads * head_dim, "v_proj")?;
        let o_proj = make_attn_linear(cfg.num_attention_heads * head_dim, cfg.hidden_size, "o_proj")?;

        let mlp_vb = vb.pp("mlp");
        let gate_proj = linear_no_bias(cfg.hidden_size, cfg.intermediate_size, mlp_vb.pp("gate_proj"))?;
        let up_proj = linear_no_bias(cfg.hidden_size, cfg.intermediate_size, mlp_vb.pp("up_proj"))?;
        let down_proj = linear_no_bias(cfg.intermediate_size, cfg.hidden_size, mlp_vb.pp("down_proj"))?;

        let input_norm = vb
            .pp("input_layernorm")
            .get(cfg.hidden_size, "weight")?
            .to_dtype(DType::F32)?;
        let post_attn_norm = vb
            .pp("post_attention_layernorm")
            .get(cfg.hidden_size, "weight")?
            .to_dtype(DType::F32)?;
        let attn_scale_vec = vb
            .pp("self_attn_layer_scale")
            .get_with_hints(
                cfg.hidden_size,
                "scale",
                candle_nn::Init::Const(cfg.layer_scale_initial_scale),
            )?
            .reshape((1, 1, cfg.hidden_size))?
            .contiguous()?;
        let mlp_scale_vec = vb
            .pp("mlp_layer_scale")
            .get_with_hints(
                cfg.hidden_size,
                "scale",
                candle_nn::Init::Const(cfg.layer_scale_initial_scale),
            )?
            .reshape((1, 1, cfg.hidden_size))?
            .contiguous()?;

        Ok(Self {
            input_norm,
            post_attn_norm,
            attn_scale_vec,
            mlp_scale_vec,
            q_proj,
            k_proj,
            v_proj,
            o_proj,
            gate_proj,
            up_proj,
            down_proj,
            num_heads: cfg.num_attention_heads,
            num_kv_heads: cfg.num_key_value_heads,
            head_dim,
            rms_eps: cfg.rms_norm_eps,
            scale: (head_dim as f64).powf(-0.5),
        })
    }

    fn step(
        &self,
        xs: &Tensor,
        cos: &Tensor,
        sin: &Tensor,
        attn_mask: Option<&Tensor>,
        kv_slot: &mut Option<(Tensor, Tensor)>,
    ) -> Result<Tensor> {
        let (b, q_len, _) = xs.dims3()?;
        let h = rms_norm_f32(xs, &self.input_norm, self.rms_eps)?;
        let q = self
            .q_proj
            .forward(&h)?
            .reshape((b, q_len, self.num_heads, self.head_dim))?
            .transpose(1, 2)?
            .contiguous()?;
        let k = self
            .k_proj
            .forward(&h)?
            .reshape((b, q_len, self.num_kv_heads, self.head_dim))?
            .transpose(1, 2)?
            .contiguous()?;
        let v = self
            .v_proj
            .forward(&h)?
            .reshape((b, q_len, self.num_kv_heads, self.head_dim))?
            .transpose(1, 2)?
            .contiguous()?;

        let q = candle_nn::rotary_emb::rope(&q, cos, sin)?;
        let k = candle_nn::rotary_emb::rope(&k, cos, sin)?;

        let (k_all, v_all) = match kv_slot.take() {
            Some((pk, pv)) => (Tensor::cat(&[&pk, &k], 2)?, Tensor::cat(&[&pv, &v], 2)?),
            None => (k, v),
        };
        *kv_slot = Some((k_all.clone(), v_all.clone()));

        let n_rep = self.num_heads / self.num_kv_heads;
        let k_rep = repeat_kv(&k_all, n_rep)?;
        let v_rep = repeat_kv(&v_all, n_rep)?;

        let mut scores = q.matmul(&k_rep.transpose(2, 3)?)?.affine(self.scale, 0.0)?;
        if let Some(mask) = attn_mask {
            scores = scores.broadcast_add(mask)?;
        }
        let attn = ops::softmax_last_dim(&scores)?
            .matmul(&v_rep)?
            .transpose(1, 2)?
            .contiguous()?
            .reshape((b, q_len, self.num_heads * self.head_dim))?;
        let attn_out = self.o_proj.forward(&attn)?.broadcast_mul(&self.attn_scale_vec)?;
        let xs = (xs + attn_out)?;

        let h2 = rms_norm_f32(&xs, &self.post_attn_norm, self.rms_eps)?;
        let gate = ops::silu(&self.gate_proj.forward(&h2)?)?;
        let up = self.up_proj.forward(&h2)?;
        let mlp_out = self
            .down_proj
            .forward(&(gate * up)?)?
            .broadcast_mul(&self.mlp_scale_vec)?;
        &xs + &mlp_out
    }
}

/// Fast causal sliding-window transformer sharing exact `forward` and KV-cached `step` paths.
#[derive(Debug, Clone)]
pub(super) struct FastDecoderTransformer {
    layers: Vec<FastDecoderTransformerLayer>,
    norm: Tensor,
    cos: Tensor,
    sin: Tensor,
    input_proj: Linear,
    output_proj: Linear,
    sliding_window: usize,
    rms_eps: f64,
}

impl FastDecoderTransformer {
    pub(super) fn new(cfg: &TokenizerV2DecoderConfig, vb: VarBuilder) -> Result<Self> {
        let head_dim = cfg
            .head_dim
            .unwrap_or(cfg.hidden_size / cfg.num_attention_heads);
        let max_pos = cfg.max_position_embeddings.clamp(2048, 8192);
        let (cos, sin) = build_rope_tables(max_pos, head_dim, cfg.rope_theta, vb.device())?;
        let input_proj = linear(cfg.latent_dim, cfg.hidden_size, vb.pp("input_proj"))?;
        let output_proj = linear(cfg.hidden_size, cfg.latent_dim, vb.pp("output_proj"))?;
        let norm = vb
            .pp("norm")
            .get(cfg.hidden_size, "weight")?
            .to_dtype(DType::F32)?;
        let layers = (0..cfg.num_hidden_layers)
            .map(|i| FastDecoderTransformerLayer::new(cfg, vb.pp(format!("layers.{i}"))))
            .collect::<Result<Vec<_>>>()?;
        Ok(Self {
            layers,
            norm,
            cos,
            sin,
            input_proj,
            output_proj,
            sliding_window: cfg.sliding_window,
            rms_eps: cfg.rms_norm_eps,
        })
    }

    fn new_kv_state(&self) -> TransformerKvState {
        TransformerKvState {
            kv: vec![None; self.layers.len()],
            offset: 0,
        }
    }

    fn step(&self, inputs_embeds: &Tensor, state: &mut TransformerKvState) -> Result<Tensor> {
        let (_b, q_len, _) = inputs_embeds.dims3()?;
        let offset = state.offset;
        let kv_len = offset + q_len;
        let mut h = self.input_proj.forward(inputs_embeds)?;
        let cos = self.cos.narrow(0, offset, q_len)?;
        let sin = self.sin.narrow(0, offset, q_len)?;

        let attn_mask = if q_len > 1 || kv_len > self.sliding_window {
            let mut mask = vec![0.0_f32; q_len * kv_len];
            for qi in 0..q_len {
                let q_pos = (offset + qi) as i64;
                for ki in 0..kv_len {
                    let dist = q_pos - ki as i64;
                    if dist < 0 || dist >= self.sliding_window as i64 {
                        mask[qi * kv_len + ki] = f32::NEG_INFINITY;
                    }
                }
            }
            Some(
                Tensor::from_vec(mask, (1, 1, q_len, kv_len), h.device())?.to_dtype(h.dtype())?,
            )
        } else {
            None
        };

        for (i, layer) in self.layers.iter().enumerate() {
            h = layer.step(&h, &cos, &sin, attn_mask.as_ref(), &mut state.kv[i])?;
        }
        state.offset = kv_len;

        let h = rms_norm_f32(&h, &self.norm, self.rms_eps)?;
        self.output_proj.forward(&h)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn forward(&self, inputs_embeds: &Tensor) -> Result<Tensor> {
        let mut st = self.new_kv_state();
        self.step(inputs_embeds, &mut st)
    }
}

#[derive(Debug, Clone)]
pub(super) struct FastDecoderResidualUnit {
    act1: FastSnakeBeta,
    conv1: FastCausalConv1d,
    act2: FastSnakeBeta,
    conv2: FastPointwiseConv1d,
}

impl FastDecoderResidualUnit {
    pub(super) fn new(dim: usize, dilation: usize, vb: VarBuilder) -> Result<Self> {
        let act1 = FastSnakeBeta::new(dim, vb.pp("act1"))?;
        let conv1 = FastCausalConv1d::new(dim, dim, 7, dilation, 1, vb.pp("conv1"))?;
        let act2 = FastSnakeBeta::new(dim, vb.pp("act2"))?;
        let conv2 = FastPointwiseConv1d::new(dim, vb.pp("conv2"))?;
        Ok(Self {
            act1,
            conv1,
            act2,
            conv2,
        })
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn forward(&self, xs: &Tensor) -> Result<Tensor> {
        let hidden = self.act1.forward(xs)?;
        let hidden = self.conv1.forward(&hidden)?;
        let hidden = self.act2.forward(&hidden)?;
        let hidden = self.conv2.forward(&hidden)?;
        xs + hidden
    }

    pub(super) fn step(&self, xs: &Tensor, conv1_state: &mut Option<Tensor>) -> Result<Tensor> {
        let hidden = self.act1.forward(xs)?;
        let hidden = self.conv1.step(&hidden, conv1_state)?;
        let hidden = self.act2.forward(&hidden)?;
        let hidden = self.conv2.forward(&hidden)?;
        xs + hidden
    }
}

#[derive(Debug, Clone)]
pub(super) struct FastDecoderBlock {
    act: FastSnakeBeta,
    upsample: FastCausalTransposeConv1d,
    residual_units: Vec<FastDecoderResidualUnit>,
}

impl FastDecoderBlock {
    pub(super) fn new(
        in_dim: usize,
        out_dim: usize,
        upsample_rate: usize,
        vb: VarBuilder,
    ) -> Result<Self> {
        let act = FastSnakeBeta::new(in_dim, vb.pp("block.0"))?;
        let upsample = FastCausalTransposeConv1d::new(
            in_dim,
            out_dim,
            2 * upsample_rate,
            upsample_rate,
            vb.pp("block.1"),
        )?;
        let residual_units = [1, 3, 9]
            .iter()
            .enumerate()
            .map(|(i, &dilation)| {
                FastDecoderResidualUnit::new(out_dim, dilation, vb.pp(format!("block.{}", i + 2)))
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Self {
            act,
            upsample,
            residual_units,
        })
    }

    fn step(&self, xs: &Tensor, state: &mut DecoderBlockStreamState) -> Result<Tensor> {
        let hidden = self.act.forward(xs)?;
        let mut hidden = self.upsample.step(&hidden, &mut state.upsample_overflow)?;
        for (i, unit) in self.residual_units.iter().enumerate() {
            hidden = unit.step(&hidden, &mut state.res_conv1_states[i])?;
        }
        Ok(hidden)
    }
}

/// Drop-in fast decoder matching `qwen_tts::audio::tokenizer::v2::TokenizerV2::decode` weight layout
/// with exact zero-overlap stateful streaming (`streaming_step`).
#[derive(Debug)]
pub(super) struct FastAudioDecoder {
    quantizer: SplitResidualVectorQuantizer,
    pre_conv: FastCausalConv1d,
    pre_transformer: FastDecoderTransformer,
    upsample_blocks: Vec<(FastCausalTransposeConv1d, FastConvNeXtBlock)>,
    decoder_pre_conv: FastCausalConv1d,
    decoder_blocks: Vec<FastDecoderBlock>,
    decoder_final_act: FastSnakeBeta,
    decoder_final_conv: FastCausalConv1d,
    decode_upsample_rate: usize,
}

impl FastAudioDecoder {
    pub(super) fn new(config: TokenizerV2Config, vb: VarBuilder) -> Result<Self> {
        let dec_cfg = &config.decoder_config;
        let vb_dec = vb.pp("decoder");

        let quantizer = SplitResidualVectorQuantizer::new(
            dec_cfg.num_quantizers,
            1,
            dec_cfg.codebook_dim / 2,
            Some(dec_cfg.codebook_dim),
            Some(dec_cfg.codebook_dim),
            dec_cfg.codebook_size,
            vb_dec.pp("quantizer"),
        )?;

        let pre_conv = FastCausalConv1d::new(
            dec_cfg.codebook_dim,
            dec_cfg.latent_dim,
            3,
            1,
            1,
            vb_dec.pp("pre_conv"),
        )?;

        let pre_transformer =
            FastDecoderTransformer::new(dec_cfg, vb_dec.pp("pre_transformer"))?;

        let upsample_blocks = dec_cfg
            .upsampling_ratios
            .iter()
            .enumerate()
            .map(|(i, &factor)| {
                let upsample = FastCausalTransposeConv1d::new(
                    dec_cfg.latent_dim,
                    dec_cfg.latent_dim,
                    factor,
                    factor,
                    vb_dec.pp(format!("upsample.{i}.0")),
                )?;
                let convnext = FastConvNeXtBlock::new(
                    dec_cfg.latent_dim,
                    vb_dec.pp(format!("upsample.{i}.1")),
                )?;
                Ok((upsample, convnext))
            })
            .collect::<Result<Vec<_>>>()?;

        let decoder_pre_conv = FastCausalConv1d::new(
            dec_cfg.latent_dim,
            dec_cfg.decoder_dim,
            7,
            1,
            1,
            vb_dec.pp("decoder.0"),
        )?;

        let mut decoder_blocks = Vec::with_capacity(dec_cfg.upsample_rates.len());
        let mut current_dim = dec_cfg.decoder_dim;
        for (i, &rate) in dec_cfg.upsample_rates.iter().enumerate() {
            let next_dim = current_dim / 2;
            decoder_blocks.push(FastDecoderBlock::new(
                current_dim,
                next_dim,
                rate,
                vb_dec.pp(format!("decoder.{}", i + 1)),
            )?);
            current_dim = next_dim;
        }

        let output_dim = dec_cfg.decoder_dim / (1 << dec_cfg.upsample_rates.len());
        let decoder_final_act = FastSnakeBeta::new(
            output_dim,
            vb_dec.pp(format!("decoder.{}", dec_cfg.upsample_rates.len() + 1)),
        )?;
        let decoder_final_conv = FastCausalConv1d::new(
            output_dim,
            1,
            7,
            1,
            1,
            vb_dec.pp(format!("decoder.{}", dec_cfg.upsample_rates.len() + 2)),
        )?;

        Ok(Self {
            quantizer,
            pre_conv,
            pre_transformer,
            upsample_blocks,
            decoder_pre_conv,
            decoder_blocks,
            decoder_final_act,
            decoder_final_conv,
            decode_upsample_rate: config.decode_upsample_rate,
        })
    }

    pub(super) fn decode_upsample_rate(&self) -> usize {
        self.decode_upsample_rate
    }

    pub(super) fn new_stream_state(&self) -> FastAudioStreamState {
        let n_up = self.upsample_blocks.len();
        let n_dec = self.decoder_blocks.len();
        FastAudioStreamState {
            pre_conv: None,
            transformer: self.pre_transformer.new_kv_state(),
            upsample_overflows: vec![None; n_up],
            convnext_states: vec![None; n_up],
            decoder_pre_conv: None,
            block_states: (0..n_dec)
                .map(|_| DecoderBlockStreamState {
                    upsample_overflow: None,
                    res_conv1_states: [None, None, None],
                })
                .collect(),
            decoder_final_conv: None,
        }
    }

    /// Incrementally decodes ONLY newly generated codec frames `(1, new_frames, num_quantizers)`
    /// into exact contiguous audio `(1, new_frames * decode_upsample_rate)` clamped to `[-1.0, 1.0]`.
    pub(super) fn streaming_step(
        &self,
        new_codes: &Tensor,
        state: &mut FastAudioStreamState,
    ) -> Result<Tensor> {
        let codes = new_codes.transpose(1, 2)?;
        let hidden = self.quantizer.decode(&codes)?;
        let hidden = self.pre_conv.step(&hidden, &mut state.pre_conv)?;
        let hidden = hidden.transpose(1, 2)?;
        let hidden = self.pre_transformer.step(&hidden, &mut state.transformer)?;
        let mut hidden = hidden.transpose(1, 2)?;
        for (i, (upsample, convnext)) in self.upsample_blocks.iter().enumerate() {
            hidden = upsample.step(&hidden, &mut state.upsample_overflows[i])?;
            hidden = convnext.step(&hidden, &mut state.convnext_states[i])?;
        }
        hidden = self
            .decoder_pre_conv
            .step(&hidden, &mut state.decoder_pre_conv)?;
        for (i, block) in self.decoder_blocks.iter().enumerate() {
            hidden = block.step(&hidden, &mut state.block_states[i])?;
        }
        hidden = self.decoder_final_act.forward(&hidden)?;
        let wav = self
            .decoder_final_conv
            .step(&hidden, &mut state.decoder_final_conv)?;
        wav.clamp(-1.0, 1.0)?.squeeze(1)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn decode(&self, codes: &Tensor) -> Result<Tensor> {
        self.streaming_step(codes, &mut self.new_stream_state())
    }
}
