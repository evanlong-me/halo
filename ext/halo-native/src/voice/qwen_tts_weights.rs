//! Pure-Rust MLX 8-bit affine safetensors weight loader for Qwen3-TTS (Candle + Metal).
//! Supports both Halo's existing on-disk `qwen3-tts-1.7b-customvoice-8bit` model
//! (`U32` packed weights + `BF16` `.scales` / `.biases`, `group_size = 64`) and
//! standard unquantized safetensors checkpoints transparently — zero re-download required.

use std::collections::HashMap;
use std::fs::File;
use std::path::Path;
use std::sync::Arc;

use candle_core::{DType, Device, Error as CError, Result as CResult, Shape, Tensor};
use candle_nn::var_builder::{SimpleBackend, VarBuilder};
use candle_nn::Init;
use memmap2::Mmap;
use qwen_tts::audio::tokenizer::v2::{TokenizerV2, config::TokenizerV2Config};
use qwen_tts::config::tts_config::Config as QwenTtsConfig;
use qwen_tts::model::config::GenerateConfig;
use qwen_tts::nn::generation::ConditionalGeneration;
use qwen_tts::text::processing::TextProcessor;
use safetensors::Dtype as SDtype;

pub(super) struct LoadedQwenTts {
    pub(super) model: ConditionalGeneration,
    pub(super) audio_tokenizer: TokenizerV2,
    pub(super) text_processor: TextProcessor,
    pub(super) generate_config: GenerateConfig,
    pub(super) device: Device,
    pub(super) sample_rate: u32,
}

/// Converts little-endian BF16 bytes into F32 values.
#[inline]
pub(super) fn bf16_bytes_to_f32(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(2)
        .map(|c| {
            let bits = u16::from_le_bytes([c[0], c[1]]) as u32;
            f32::from_bits(bits << 16)
        })
        .collect()
}

/// Converts little-endian F16 bytes into F32 values (IEEE 754 binary16).
#[inline]
fn f16_bytes_to_f32(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(2)
        .map(|c| f16_to_f32(u16::from_le_bytes([c[0], c[1]])))
        .collect()
}

#[inline]
fn f16_to_f32(bits: u16) -> f32 {
    let sign = ((bits >> 15) as u32) << 31;
    let exp = ((bits >> 10) & 0x1F) as i32;
    let mant = (bits & 0x03FF) as u32;
    if exp == 0 {
        if mant == 0 {
            return f32::from_bits(sign);
        }
        let mut m = mant;
        let mut e = -14i32;
        while (m & 0x0400) == 0 {
            m <<= 1;
            e -= 1;
        }
        m &= 0x03FF;
        let f_exp = ((e + 127) as u32) << 23;
        f32::from_bits(sign | f_exp | (m << 13))
    } else if exp == 31 {
        f32::from_bits(sign | 0x7F80_0000 | (mant << 13))
    } else {
        let f_exp = ((exp - 15 + 127) as u32) << 23;
        f32::from_bits(sign | f_exp | (mant << 13))
    }
}

/// Converts an F32 value to IEEE/BF16 little-endian bytes (round-to-nearest-even).
#[inline]
pub(super) fn f32_to_bf16_le(v: f32) -> [u8; 2] {
    let bits = v.to_bits();
    let lsb = (bits >> 16) & 1;
    let rounding_bias = 0x7FFF_u32 + lsb;
    let bf16 = ((bits.wrapping_add(rounding_bias)) >> 16) as u16;
    bf16.to_le_bytes()
}

/// Dequantizes MLX 8-bit affine packed weights directly into BF16 little-endian bytes
/// (2 bytes/element instead of 4), halving peak RAM and avoiding an extra GPU F32->BF16 cast.
pub(super) fn dequantize_mlx_affine_u8_to_bf16_bytes(
    packed_u32_le: &[u8],
    scales_f32: &[f32],
    biases_f32: &[f32],
    rows: usize,
    packed_cols: usize,
    group_size: usize,
) -> Result<Vec<u8>, String> {
    if group_size == 0 || group_size % 4 != 0 {
        return Err(format!("invalid MLX group_size: {group_size}"));
    }
    let cols = packed_cols * 4;
    let groups_per_row = cols / group_size;
    let expected_packed_bytes = rows * packed_cols * 4;
    if packed_u32_le.len() != expected_packed_bytes {
        return Err(format!(
            "packed weight size mismatch: got {} expected {}",
            packed_u32_le.len(),
            expected_packed_bytes
        ));
    }
    let expected_params = rows * groups_per_row;
    if scales_f32.len() != expected_params || biases_f32.len() != expected_params {
        return Err(format!(
            "scale/bias size mismatch: scales={} biases={} expected={expected_params}",
            scales_f32.len(),
            biases_f32.len()
        ));
    }

    let mut out = vec![0u8; rows * cols * 2];
    let row_out_bytes = cols * 2;
    for r in 0..rows {
        let row_out = &mut out[r * row_out_bytes..(r + 1) * row_out_bytes];
        let row_pack = &packed_u32_le[r * packed_cols * 4..(r + 1) * packed_cols * 4];
        let row_scales = &scales_f32[r * groups_per_row..(r + 1) * groups_per_row];
        let row_biases = &biases_f32[r * groups_per_row..(r + 1) * groups_per_row];
        for (p_idx, chunk) in row_pack.chunks_exact(4).enumerate() {
            let col_base = p_idx * 4;
            let g = col_base / group_size;
            let s = row_scales[g];
            let b = row_biases[g];
            let o = col_base * 2;
            row_out[o..o + 2].copy_from_slice(&f32_to_bf16_le(chunk[0] as f32 * s + b));
            row_out[o + 2..o + 4].copy_from_slice(&f32_to_bf16_le(chunk[1] as f32 * s + b));
            row_out[o + 4..o + 6].copy_from_slice(&f32_to_bf16_le(chunk[2] as f32 * s + b));
            row_out[o + 6..o + 8].copy_from_slice(&f32_to_bf16_le(chunk[3] as f32 * s + b));
        }
    }
    Ok(out)
}

/// Dequantizes MLX 8-bit affine packed weights (`U32`, 4 x `u8` per word, little-endian)
/// using per-group `scale` and `bias`: `w = q * scale + bias`.
pub(super) fn dequantize_mlx_affine_u8(
    packed_u32_le: &[u8],
    scales_f32: &[f32],
    biases_f32: &[f32],
    rows: usize,
    packed_cols: usize,
    group_size: usize,
) -> Result<Vec<f32>, String> {
    if group_size == 0 || group_size % 4 != 0 {
        return Err(format!("invalid MLX group_size: {group_size}"));
    }
    let cols = packed_cols * 4;
    let groups_per_row = cols / group_size;
    let expected_packed_bytes = rows * packed_cols * 4;
    if packed_u32_le.len() != expected_packed_bytes {
        return Err(format!(
            "packed weight size mismatch: got {} expected {}",
            packed_u32_le.len(),
            expected_packed_bytes
        ));
    }
    let expected_params = rows * groups_per_row;
    if scales_f32.len() != expected_params || biases_f32.len() != expected_params {
        return Err(format!(
            "scale/bias size mismatch: scales={} biases={} expected={expected_params}",
            scales_f32.len(),
            biases_f32.len()
        ));
    }

    let mut out = vec![0.0_f32; rows * cols];
    for r in 0..rows {
        let row_out = &mut out[r * cols..(r + 1) * cols];
        let row_pack = &packed_u32_le[r * packed_cols * 4..(r + 1) * packed_cols * 4];
        let row_scales = &scales_f32[r * groups_per_row..(r + 1) * groups_per_row];
        let row_biases = &biases_f32[r * groups_per_row..(r + 1) * groups_per_row];
        for (p_idx, chunk) in row_pack.chunks_exact(4).enumerate() {
            let col_base = p_idx * 4;
            let g = col_base / group_size;
            let s = row_scales[g];
            let b = row_biases[g];
            row_out[col_base] = chunk[0] as f32 * s + b;
            row_out[col_base + 1] = chunk[1] as f32 * s + b;
            row_out[col_base + 2] = chunk[2] as f32 * s + b;
            row_out[col_base + 3] = chunk[3] as f32 * s + b;
        }
    }
    Ok(out)
}

fn decode_view_to_f32(dtype: SDtype, data: &[u8]) -> Result<Vec<f32>, String> {
    match dtype {
        SDtype::F32 => Ok(data
            .chunks_exact(4)
            .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect()),
        SDtype::BF16 => Ok(bf16_bytes_to_f32(data)),
        SDtype::F16 => Ok(f16_bytes_to_f32(data)),
        other => Err(format!("unsupported safetensors float dtype: {other:?}")),
    }
}

struct TensorMeta {
    dtype: SDtype,
    shape: Vec<usize>,
    start: usize,
    end: usize,
}

struct MlxSafetensorsBackend {
    mmap: Arc<Mmap>,
    data_offset: usize,
    index: HashMap<String, TensorMeta>,
    group_size: usize,
    bits: usize,
}

impl MlxSafetensorsBackend {
    fn open(path: &Path, group_size: usize, bits: usize) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| format!("open {} failed: {e}", path.display()))?;
        let mmap = unsafe { Mmap::map(&file) }
            .map_err(|e| format!("mmap {} failed: {e}", path.display()))?;
        if mmap.len() < 8 {
            return Err("safetensors file too short".to_string());
        }
        let header_len = u64::from_le_bytes(mmap[..8].try_into().unwrap()) as usize;
        let header_end = 8usize
            .checked_add(header_len)
            .filter(|&e| e <= mmap.len())
            .ok_or_else(|| "invalid safetensors header length".to_string())?;
        let header: serde_json::Value = serde_json::from_slice(&mmap[8..header_end])
            .map_err(|e| format!("parse safetensors header failed: {e}"))?;
        let obj = header
            .as_object()
            .ok_or_else(|| "safetensors header is not an object".to_string())?;
        let mut index = HashMap::with_capacity(obj.len());
        for (name, val) in obj {
            if name == "__metadata__" {
                continue;
            }
            let Some(dtype_str) = val.get("dtype").and_then(|v| v.as_str()) else {
                continue;
            };
            let dtype = match dtype_str {
                "F32" => SDtype::F32,
                "F16" => SDtype::F16,
                "BF16" => SDtype::BF16,
                "U32" => SDtype::U32,
                "I64" => SDtype::I64,
                "I32" => SDtype::I32,
                "U8" => SDtype::U8,
                "I8" => SDtype::I8,
                "BOOL" => SDtype::BOOL,
                _ => continue,
            };
            let shape: Vec<usize> = val
                .get("shape")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_u64().map(|u| u as usize))
                        .collect()
                })
                .unwrap_or_default();
            let Some(offsets) = val.get("data_offsets").and_then(|v| v.as_array()) else {
                continue;
            };
            if offsets.len() != 2 {
                continue;
            }
            let (Some(start), Some(end)) = (offsets[0].as_u64(), offsets[1].as_u64()) else {
                continue;
            };
            index.insert(
                name.clone(),
                TensorMeta {
                    dtype,
                    shape,
                    start: start as usize,
                    end: end as usize,
                },
            );
        }
        Ok(Self {
            mmap: Arc::new(mmap),
            data_offset: header_end,
            index,
            group_size,
            bits,
        })
    }

    fn tensor_bytes(&self, meta: &TensorMeta) -> CResult<&[u8]> {
        let s = self.data_offset.checked_add(meta.start);
        let e = self.data_offset.checked_add(meta.end);
        match (s, e) {
            (Some(s), Some(e)) if s <= e && e <= self.mmap.len() => Ok(&self.mmap[s..e]),
            _ => Err(CError::Msg("safetensors data_offsets out of bounds".to_string())),
        }
    }

    fn load_tensor(&self, name: &str, dtype: DType, dev: &Device) -> CResult<Tensor> {
        let meta = self
            .index
            .get(name)
            .ok_or_else(|| CError::Msg(format!("missing tensor {name}")))?;
        let data = self.tensor_bytes(meta)?;

        // Check for MLX 8-bit affine quantized linear weight triplet: `.weight` + `.scales` + `.biases`
        if let Some(prefix) = name.strip_suffix(".weight")
            && self.bits == 8
            && meta.dtype == SDtype::U32
            && meta.shape.len() == 2
        {
            let scales_name = format!("{prefix}.scales");
            let biases_name = format!("{prefix}.biases");
            if let (Some(s_meta), Some(b_meta)) =
                (self.index.get(&scales_name), self.index.get(&biases_name))
            {
                let rows = meta.shape[0];
                let packed_cols = meta.shape[1];
                let scales = decode_view_to_f32(s_meta.dtype, self.tensor_bytes(s_meta)?)
                    .map_err(CError::Msg)?;
                let biases = decode_view_to_f32(b_meta.dtype, self.tensor_bytes(b_meta)?)
                    .map_err(CError::Msg)?;
                if dtype == DType::BF16 {
                    let bf16_bytes = dequantize_mlx_affine_u8_to_bf16_bytes(
                        data,
                        &scales,
                        &biases,
                        rows,
                        packed_cols,
                        self.group_size,
                    )
                    .map_err(CError::Msg)?;
                    return Tensor::from_raw_buffer(
                        &bf16_bytes,
                        DType::BF16,
                        &[rows, packed_cols * 4],
                        dev,
                    );
                }
                let weights = dequantize_mlx_affine_u8(
                    data,
                    &scales,
                    &biases,
                    rows,
                    packed_cols,
                    self.group_size,
                )
                .map_err(CError::Msg)?;
                let t = Tensor::from_vec(weights, (rows, packed_cols * 4), dev)?;
                return if t.dtype() == dtype {
                    Ok(t)
                } else {
                    t.to_dtype(dtype)
                };
            }
        }

        let shape = meta.shape.as_slice();
        match meta.dtype {
            SDtype::BF16 if dtype == DType::BF16 => {
                Tensor::from_raw_buffer(data, DType::BF16, shape, dev)
            }
            SDtype::F16 if dtype == DType::F16 => {
                Tensor::from_raw_buffer(data, DType::F16, shape, dev)
            }
            SDtype::F32 if dtype == DType::F32 => {
                Tensor::from_raw_buffer(data, DType::F32, shape, dev)
            }
            SDtype::F32 | SDtype::BF16 | SDtype::F16 => {
                let vals = decode_view_to_f32(meta.dtype, data).map_err(CError::Msg)?;
                let t = Tensor::from_vec(vals, shape, dev)?;
                if t.dtype() == dtype {
                    Ok(t)
                } else {
                    t.to_dtype(dtype)
                }
            }
            SDtype::U32 => {
                let vals: Vec<u32> = data
                    .chunks_exact(4)
                    .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
                    .collect();
                let t = Tensor::from_vec(vals, shape, dev)?;
                t.to_dtype(dtype)
            }
            SDtype::I64 => {
                let vals: Vec<i64> = data
                    .chunks_exact(8)
                    .map(|c| i64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]))
                    .collect();
                let t = Tensor::from_vec(vals, shape, dev)?;
                t.to_dtype(dtype)
            }
            other => Err(CError::Msg(format!(
                "unsupported safetensors dtype {other:?} for {name}"
            ))),
        }
    }
}

impl SimpleBackend for MlxSafetensorsBackend {
    fn get(
        &self,
        s: Shape,
        name: &str,
        _h: Init,
        dtype: DType,
        dev: &Device,
    ) -> CResult<Tensor> {
        let t = self.load_tensor(name, dtype, dev)?;
        if t.shape() != &s {
            return Err(CError::Msg(format!(
                "shape mismatch for {name}: got {:?}, expected {:?}",
                t.shape(),
                s
            )));
        }
        Ok(t)
    }

    fn get_unchecked(&self, name: &str, dtype: DType, dev: &Device) -> CResult<Tensor> {
        self.load_tensor(name, dtype, dev)
    }

    fn contains_tensor(&self, name: &str) -> bool {
        self.index.contains_key(name)
    }
}

pub(super) fn load_qwen_tts_components(model_dir: &Path) -> Result<LoadedQwenTts, String> {
    let device = Device::new_metal(0).unwrap_or(Device::Cpu);

    let cfg_path = model_dir.join("config.json");
    let cfg_raw = std::fs::read_to_string(&cfg_path)
        .map_err(|e| format!("read {} failed: {e}", cfg_path.display()))?;
    let cfg_json: serde_json::Value =
        serde_json::from_str(&cfg_raw).map_err(|e| format!("parse config.json failed: {e}"))?;
    let group_size = cfg_json
        .get("quantization")
        .or_else(|| cfg_json.get("quantization_config"))
        .and_then(|q| q.get("group_size"))
        .and_then(|v| v.as_u64())
        .unwrap_or(64) as usize;
    let bits = cfg_json
        .get("quantization")
        .or_else(|| cfg_json.get("quantization_config"))
        .and_then(|q| q.get("bits"))
        .and_then(|v| v.as_u64())
        .unwrap_or(8) as usize;
    let tts_config: QwenTtsConfig =
        serde_json::from_str(&cfg_raw).map_err(|e| format!("parse QwenTtsConfig failed: {e}"))?;

    let weights_path = model_dir.join("model.safetensors");
    let backend = MlxSafetensorsBackend::open(&weights_path, group_size, bits)?;
    let vb = VarBuilder::from_backend(Box::new(backend), DType::BF16, device.clone());
    let model = ConditionalGeneration::load(tts_config, false, vb)
        .map_err(|e| format!("load ConditionalGeneration failed: {e}"))?;

    let tok_cfg_path = model_dir.join("speech_tokenizer/config.json");
    let tok_cfg_raw = std::fs::read_to_string(&tok_cfg_path)
        .map_err(|e| format!("read {} failed: {e}", tok_cfg_path.display()))?;
    let tok_cfg: TokenizerV2Config = serde_json::from_str(&tok_cfg_raw)
        .map_err(|e| format!("parse TokenizerV2Config failed: {e}"))?;
    let sample_rate = tok_cfg.output_sample_rate as u32;
    let tok_weights_path = model_dir.join("speech_tokenizer/model.safetensors");
    let tok_vb = unsafe {
        VarBuilder::from_mmaped_safetensors(&[tok_weights_path], DType::F32, &device)
            .map_err(|e| format!("load speech_tokenizer safetensors failed: {e}"))?
    };
    let audio_tokenizer = TokenizerV2::new(tok_cfg, false, tok_vb)
        .map_err(|e| format!("init TokenizerV2 decoder failed: {e}"))?;

    let text_processor = TextProcessor::from_pretrained(model_dir)
        .map_err(|e| format!("load TextProcessor failed: {e}"))?;
    let generate_config = GenerateConfig::from_model_dir(model_dir);

    Ok(LoadedQwenTts {
        model,
        audio_tokenizer,
        text_processor,
        generate_config,
        device,
        sample_rate,
    })
}
