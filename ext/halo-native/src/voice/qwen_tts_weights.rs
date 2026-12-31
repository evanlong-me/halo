//! Pure-Rust MLX 8-bit affine -> Candle `Q8_0` weight loader for Qwen3-TTS (Candle + Metal).
//! Converts `U32` packed weights + `BF16` `.scales` / `.biases` (`group_size = 64`) in parallel
//! directly into Candle `BlockQ8_0` Metal buffers (cutting GPU footprint from ~4.65 GB to ~2.4 GB
//! and cold load time from ~16s to ~2-3s on Apple Silicon). Keeps `text_embedding` (`[151936, 2048]`,
//! 622 MB) strictly CPU-mmap'd with zero GPU memory cost.

use std::borrow::Cow;
use std::collections::HashMap;
use std::fs::File;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use candle_core::quantized::{GgmlDType, QMatMul, QStorage, QTensor};
use candle_core::{DType, Device, Error as CError, Module, Result as CResult, Tensor};
use candle_nn::{Embedding, VarBuilder};
use memmap2::Mmap;
use qwen_tts::audio::tokenizer::v2::config::TokenizerV2Config;
use qwen_tts::config::tts_config::Config as QwenTtsConfig;
use qwen_tts::model::config::GenerateConfig;
use qwen_tts::text::processing::TextProcessor;
use safetensors::Dtype as SDtype;

use super::qwen_tts_talker::FastTalker;
use super::qwen_tts_vocoder::FastAudioDecoder;
use super::types::{TTS_SYNTH_UPDATED_MS, now_epoch_ms};

pub(super) const Q8_0_BLOCK_SIZE: usize = 32;
pub(super) const Q8_0_BLOCK_BYTES: usize = 34;

pub(super) struct LoadedQwenTts {
    pub(super) talker: FastTalker,
    pub(super) audio_tokenizer: FastAudioDecoder,
    pub(super) text_processor: TextProcessor,
    pub(super) generate_config: GenerateConfig,
    pub(super) config: QwenTtsConfig,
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
pub(super) fn f16_bytes_to_f32(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(2)
        .map(|c| f16_to_f32(u16::from_le_bytes([c[0], c[1]])))
        .collect()
}

#[inline]
pub(super) fn f16_to_f32(bits: u16) -> f32 {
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
        f32::from_bits(sign | (((e + 127) as u32) << 23) | (m << 13))
    } else if exp == 31 {
        f32::from_bits(sign | 0x7F80_0000 | (mant << 13))
    } else {
        f32::from_bits(sign | (((exp - 15 + 127) as u32) << 23) | (mant << 13))
    }
}

/// Converts an F32 value to IEEE 754 binary16 little-endian bytes (round-to-nearest-even).
#[inline]
pub(super) fn f32_to_f16_le(v: f32) -> [u8; 2] {
    let bits = v.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xFF) as i32;
    let mant = bits & 0x007F_FFFF;

    let h = if exp == 0xFF {
        // Inf or NaN
        if mant == 0 {
            sign | 0x7C00
        } else {
            sign | 0x7E00 | ((mant >> 13) as u16)
        }
    } else {
        let unbiased = exp - 127;
        if unbiased > 15 {
            // Overflow -> +/- Inf
            sign | 0x7C00
        } else if unbiased >= -14 {
            // Normal FP16 with round-to-nearest-even
            let h_exp = ((unbiased + 15) as u16) << 10;
            let shift_mant = mant >> 13;
            let rem = mant & 0x1FFF;
            let round = if rem > 0x1000 || (rem == 0x1000 && (shift_mant & 1) == 1) {
                1u32
            } else {
                0u32
            };
            sign | h_exp.wrapping_add((shift_mant + round) as u16)
        } else if unbiased >= -24 {
            // Subnormal FP16 with round-to-nearest-even
            let full_mant = mant | 0x0080_0000;
            let shift = (-14 - unbiased) + 13; // 14..=23
            let sub = full_mant >> shift;
            let rem_mask = (1u32 << shift) - 1;
            let half = 1u32 << (shift - 1);
            let rem = full_mant & rem_mask;
            let round = if rem > half || (rem == half && (sub & 1) == 1) {
                1u32
            } else {
                0u32
            };
            sign | (sub + round) as u16
        } else {
            // Underflow -> signed zero
            sign
        }
    };
    h.to_le_bytes()
}

/// Converts an F32 value to IEEE/BF16 little-endian bytes (round-to-nearest-even).
#[cfg(test)]
#[inline]
pub(super) fn f32_to_bf16_le(v: f32) -> [u8; 2] {
    let bits = v.to_bits();
    let lsb = (bits >> 16) & 1;
    let rounding_bias = 0x7FFF_u32 + lsb;
    let bf16 = ((bits.wrapping_add(rounding_bias)) >> 16) as u16;
    bf16.to_le_bytes()
}

/// Converts MLX 8-bit affine packed weights directly into Candle `BlockQ8_0` bytes
/// (`2B f16 d` + `32B [i8; 32]` = 34B per 32-element block), parallelized across rows.
pub(super) fn mlx_affine_u8_to_q8_0_bytes(
    packed_u32_le: &[u8],
    scales_f32: &[f32],
    biases_f32: &[f32],
    rows: usize,
    packed_cols: usize,
    group_size: usize,
) -> Result<Vec<u8>, String> {
    if group_size == 0 || group_size % Q8_0_BLOCK_SIZE != 0 {
        return Err(format!("invalid MLX group_size for Q8_0: {group_size}"));
    }
    let cols = packed_cols * 4;
    if cols % Q8_0_BLOCK_SIZE != 0 {
        return Err(format!("cols ({cols}) not divisible by {Q8_0_BLOCK_SIZE}"));
    }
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

    let blocks_per_row = cols / Q8_0_BLOCK_SIZE;
    let row_out_bytes = blocks_per_row * Q8_0_BLOCK_BYTES;
    let row_pack_bytes = packed_cols * 4;
    let mut out = vec![0u8; rows * row_out_bytes];

    let convert_slice = |row_start: usize, out_chunk: &mut [u8]| {
        let mut vals = [0.0_f32; Q8_0_BLOCK_SIZE];
        let chunk_rows = out_chunk.len() / row_out_bytes;
        for local_r in 0..chunk_rows {
            let r = row_start + local_r;
            let row_pack = &packed_u32_le[r * row_pack_bytes..(r + 1) * row_pack_bytes];
            let row_scales = &scales_f32[r * groups_per_row..(r + 1) * groups_per_row];
            let row_biases = &biases_f32[r * groups_per_row..(r + 1) * groups_per_row];
            let row_out = &mut out_chunk[local_r * row_out_bytes..(local_r + 1) * row_out_bytes];

            for b_idx in 0..blocks_per_row {
                let col_base = b_idx * Q8_0_BLOCK_SIZE;
                let g = col_base / group_size;
                let s = row_scales[g];
                let b = row_biases[g];
                let p_off = col_base;
                let mut amax = 0.0_f32;
                for i in 0..Q8_0_BLOCK_SIZE {
                    let v = row_pack[p_off + i] as f32 * s + b;
                    vals[i] = v;
                    let a = v.abs();
                    if a > amax {
                        amax = a;
                    }
                }
                let d = if amax > 0.0 { amax / 127.0 } else { 0.0 };
                let inv_d = if d > 0.0 { 1.0 / d } else { 0.0 };
                let dst = &mut row_out[b_idx * Q8_0_BLOCK_BYTES..(b_idx + 1) * Q8_0_BLOCK_BYTES];
                let d_le = f32_to_f16_le(d);
                dst[0] = d_le[0];
                dst[1] = d_le[1];
                for i in 0..Q8_0_BLOCK_SIZE {
                    let q = (vals[i] * inv_d).round().clamp(-127.0, 127.0) as i8;
                    dst[2 + i] = q as u8;
                }
            }
        }
    };

    let n_threads = if rows >= 256 {
        std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 8))
            .unwrap_or(4)
    } else {
        1
    };

    if n_threads <= 1 {
        convert_slice(0, &mut out);
    } else {
        let rows_per_thread = rows.div_ceil(n_threads);
        std::thread::scope(|scope| {
            let mut row_start = 0usize;
            for out_chunk in out.chunks_mut(rows_per_thread * row_out_bytes) {
                let start = row_start;
                row_start += out_chunk.len() / row_out_bytes;
                scope.spawn(move || convert_slice(start, out_chunk));
            }
        });
    }

    Ok(out)
}

#[cfg(test)]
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

/// Dequantizes MLX 8-bit affine packed weights (`U32`, 4 x `u8` per word, little-endian).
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

#[derive(Clone)]
pub(super) struct TensorMeta {
    pub(super) dtype: SDtype,
    pub(super) shape: Vec<usize>,
    pub(super) start: usize,
    pub(super) end: usize,
}

/// Quantized linear layer (`Q8_0` Metal `QMatMul` + optional 1D `.bias`).
pub(super) struct QLinear {
    weight: QMatMul,
    bias: Option<Tensor>,
}

impl QLinear {
    pub(super) fn forward(&self, xs: &Tensor) -> CResult<Tensor> {
        let xs_c = if xs.is_contiguous() {
            xs.clone()
        } else {
            xs.contiguous()?
        };
        let y = self.weight.forward(&xs_c)?;
        if let Some(ref b) = self.bias {
            y.broadcast_add(b)
        } else {
            Ok(y)
        }
    }
}

/// Zero-GPU-RAM CPU-mmap'd embedding table for `talker.model.text_embedding.weight` (622 MB).
/// Slices and uploads only the requested token rows per utterance.
pub(super) struct MmapTextEmbedding {
    mmap: Arc<Mmap>,
    data_offset: usize,
    meta: TensorMeta,
    vocab_size: usize,
    hidden_size: usize,
}

impl MmapTextEmbedding {
    pub(super) fn embed_ids(&self, ids: &[u32], device: &Device) -> CResult<Tensor> {
        let elem_bytes = match self.meta.dtype {
            SDtype::BF16 | SDtype::F16 => 2usize,
            SDtype::F32 => 4usize,
            other => return Err(CError::Msg(format!("unsupported text_embedding dtype: {other:?}"))),
        };
        let row_bytes = self.hidden_size * elem_bytes;
        let base = self.data_offset + self.meta.start;
        let mut out = Vec::with_capacity(ids.len() * self.hidden_size);
        for &id in ids {
            let idx = (id as usize).min(self.vocab_size.saturating_sub(1));
            let s = base + idx * row_bytes;
            let e = s + row_bytes;
            let slice = self
                .mmap
                .get(s..e)
                .ok_or_else(|| CError::Msg("text_embedding mmap slice out of bounds".to_string()))?;
            match self.meta.dtype {
                SDtype::BF16 => out.extend(bf16_bytes_to_f32(slice)),
                SDtype::F16 => out.extend(f16_bytes_to_f32(slice)),
                SDtype::F32 => {
                    out.extend(slice.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])));
                }
                _ => unreachable!(),
            }
        }
        Tensor::from_vec(out, (1, ids.len(), self.hidden_size), device)
    }
}

pub(super) struct SafetensorsLoader {
    mmap: Arc<Mmap>,
    data_offset: usize,
    index: HashMap<String, TensorMeta>,
    group_size: usize,
    bits: usize,
    device: Device,
}

impl SafetensorsLoader {
    pub(super) fn open(path: &Path, group_size: usize, bits: usize, device: Device) -> Result<Self, String> {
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
            let Some(dtype_str) = val.get("dtype").and_then(|v| v.as_str()) else { continue };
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
                .map(|arr| arr.iter().filter_map(|x| x.as_u64().map(|u| u as usize)).collect())
                .unwrap_or_default();
            let Some(offsets) = val.get("data_offsets").and_then(|v| v.as_array()) else { continue };
            if offsets.len() != 2 { continue; }
            let (Some(start), Some(end)) = (offsets[0].as_u64(), offsets[1].as_u64()) else { continue };
            index.insert(name.clone(), TensorMeta { dtype, shape, start: start as usize, end: end as usize });
        }
        Ok(Self { mmap: Arc::new(mmap), data_offset: header_end, index, group_size, bits, device })
    }

    fn tensor_bytes(&self, meta: &TensorMeta) -> CResult<&[u8]> {
        let s = self.data_offset.checked_add(meta.start);
        let e = self.data_offset.checked_add(meta.end);
        match (s, e) {
            (Some(s), Some(e)) if s <= e && e <= self.mmap.len() => Ok(&self.mmap[s..e]),
            _ => Err(CError::Msg("safetensors data_offsets out of bounds".to_string())),
        }
    }

    pub(super) fn contains(&self, name: &str) -> bool {
        self.index.contains_key(name)
    }

    pub(super) fn load_f32(&self, name: &str) -> CResult<Tensor> {
        let meta = self.index.get(name).ok_or_else(|| CError::Msg(format!("missing tensor {name}")))?;
        let data = self.tensor_bytes(meta)?;
        let vals = decode_view_to_f32(meta.dtype, data).map_err(CError::Msg)?;
        Tensor::from_vec(vals, meta.shape.as_slice(), &self.device)
    }

    pub(super) fn load_embedding_f32(&self, name: &str) -> CResult<Embedding> {
        let w = self.load_f32(name)?;
        let hidden = w.dim(1)?;
        Ok(Embedding::new(w, hidden))
    }

    pub(super) fn load_mmap_text_embedding(&self, name: &str) -> CResult<MmapTextEmbedding> {
        let meta = self.index.get(name).ok_or_else(|| CError::Msg(format!("missing tensor {name}")))?.clone();
        if meta.shape.len() != 2 {
            return Err(CError::Msg(format!("expected 2D text embedding {name}, got {:?}", meta.shape)));
        }
        Ok(MmapTextEmbedding {
            mmap: Arc::clone(&self.mmap),
            data_offset: self.data_offset,
            vocab_size: meta.shape[0],
            hidden_size: meta.shape[1],
            meta,
        })
    }

    pub(super) fn load_qlinear(&self, prefix: &str, with_bias: bool) -> CResult<QLinear> {
        TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
        let weight_name = format!("{prefix}.weight");
        let meta = self.index.get(&weight_name).ok_or_else(|| CError::Msg(format!("missing tensor {weight_name}")))?;
        let data = self.tensor_bytes(meta)?;

        let weight = if self.bits == 8 && meta.dtype == SDtype::U32 && meta.shape.len() == 2 {
            let scales_name = format!("{prefix}.scales");
            let biases_name = format!("{prefix}.biases");
            if let (Some(s_meta), Some(b_meta)) = (self.index.get(&scales_name), self.index.get(&biases_name)) {
                let rows = meta.shape[0];
                let packed_cols = meta.shape[1];
                let cols = packed_cols * 4;
                let scales = decode_view_to_f32(s_meta.dtype, self.tensor_bytes(s_meta)?).map_err(CError::Msg)?;
                let biases = decode_view_to_f32(b_meta.dtype, self.tensor_bytes(b_meta)?).map_err(CError::Msg)?;
                if cols % Q8_0_BLOCK_SIZE == 0 && self.group_size % Q8_0_BLOCK_SIZE == 0 {
                    let q8_bytes = mlx_affine_u8_to_q8_0_bytes(data, &scales, &biases, rows, packed_cols, self.group_size)
                        .map_err(CError::Msg)?;
                    let storage = QStorage::from_data(Cow::Owned(q8_bytes), &self.device, GgmlDType::Q8_0)?;
                    let qt = QTensor::new(storage, (rows, cols))?;
                    QMatMul::from_qtensor(qt)?
                } else {
                    let w = dequantize_mlx_affine_u8(data, &scales, &biases, rows, packed_cols, self.group_size)
                        .map_err(CError::Msg)?;
                    QMatMul::Tensor(Tensor::from_vec(w, (rows, cols), &self.device)?)
                }
            } else {
                let w = decode_view_to_f32(meta.dtype, data).map_err(CError::Msg)?;
                QMatMul::Tensor(Tensor::from_vec(w, meta.shape.as_slice(), &self.device)?)
            }
        } else {
            let w = decode_view_to_f32(meta.dtype, data).map_err(CError::Msg)?;
            QMatMul::Tensor(Tensor::from_vec(w, meta.shape.as_slice(), &self.device)?)
        };

        // Check strictly for 1D `.bias` (distinct from MLX's 2D quantization `.biases`)
        let bias = if with_bias {
            let bias_name = format!("{prefix}.bias");
            if self.contains(&bias_name) {
                Some(self.load_f32(&bias_name)?)
            } else {
                None
            }
        } else {
            None
        };
        Ok(QLinear { weight, bias })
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
    let loader = SafetensorsLoader::open(&weights_path, group_size, bits, device.clone())?;
    let talker = FastTalker::load(&tts_config, &loader, &device)
        .map_err(|e| format!("load FastTalker failed: {e}"))?;

    TTS_SYNTH_UPDATED_MS.store(now_epoch_ms(), Ordering::Relaxed);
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
    let audio_tokenizer = FastAudioDecoder::new(tok_cfg, tok_vb)
        .map_err(|e| format!("init FastAudioDecoder failed: {e}"))?;

    let text_processor = TextProcessor::from_pretrained(model_dir)
        .map_err(|e| format!("load TextProcessor failed: {e}"))?;
    let generate_config = GenerateConfig::from_model_dir(model_dir);

    Ok(LoadedQwenTts {
        talker,
        audio_tokenizer,
        text_processor,
        generate_config,
        config: tts_config,
        device,
        sample_rate,
    })
}
