#![allow(unused_imports)]
use super::asr::{shutdown_asr_daemon, shutdown_sensevoice_daemon, shutdown_tts_daemon};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};
use super::types::*;

pub(super) use super::runtime_probe::*;
pub use super::runtime_probe::parse_content_range_total;
pub(super) use super::runtime_mlx::*;
pub(super) use super::download_chunked::*;

pub(super) fn download_single_stream(
    which: &str,
    dir: &Path,
    spec: &ModelFileSpec,
    url: &str,
    prior_bytes: u64,
    total_bytes: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    let final_path = dir.join(spec.name);
    let part_path = part_path_for(dir, spec.name);

    let mut cmd = Command::new("/usr/bin/curl");
    crate::network::apply_to_curl(&mut cmd);
    let mut child = cmd
        .args([
            "-fL",
            "-sS",
            "--connect-timeout",
            "12",
            "--speed-time",
            "15",
            "--speed-limit",
            "32768",
            "--retry",
            "1",
            "-C",
            "-",
            "-o",
        ])
        .arg(&part_path)
        .arg(url)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动 curl: {e}"))?;

    let mut last_bytes = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
    let mut last_time = Instant::now();
    let mut cancelled = false;

    let exit_ok = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            cancelled = true;
            break false;
        }
        let part_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        let now = Instant::now();
        let dt = now.duration_since(last_time).as_secs_f64();
        let mut speed_opt = None;
        if dt >= 0.45 {
            speed_opt = Some((part_len.saturating_sub(last_bytes) as f64 / dt) as u64);
            last_bytes = part_len;
            last_time = now;
        }
        if let Ok(mut map) = downloads_map().lock()
            && let Some(dl) = map.get_mut(which)
        {
            dl.downloaded_bytes = (prior_bytes + part_len).min(total_bytes);
            if let Some(sp) = speed_opt {
                dl.speed_bytes_per_sec = sp;
            }
        }
        match child.try_wait() {
            Ok(Some(st)) => break st.success(),
            Ok(None) => std::thread::sleep(Duration::from_millis(200)),
            Err(_) => break false,
        }
    };

    if cancelled {
        return Err("已取消下载".to_string());
    }

    if exit_ok {
        let final_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        if final_len >= spec.min_valid_bytes {
            fs::rename(&part_path, &final_path)
                .map_err(|e| format!("保存 {} 失败: {e}", spec.name))?;
            return Ok(());
        }
        let _ = fs::remove_file(&part_path);
        return Err(format!("{} 文件不完整 ({final_len} B)", spec.name));
    }

    let mut err_buf = String::new();
    if let Some(mut se) = child.stderr.take() {
        let _ = se.read_to_string(&mut err_buf);
    }
    if err_buf.contains("416") || err_buf.contains("404") {
        let _ = fs::remove_file(&part_path);
    }
    Err(if err_buf.trim().is_empty() {
        format!("下载 {} 失败", spec.name)
    } else {
        err_buf.lines().last().unwrap_or("下载失败").trim().to_string()
    })
}

pub(super) fn download_file_accelerated(
    which: &str,
    dir: &Path,
    spec: &ModelFileSpec,
    ranked_mirrors: &[MirrorHost],
    prior_bytes: u64,
    total_bytes: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    let final_path = dir.join(spec.name);
    if let Some(parent) = final_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建子目录失败: {e}"))?;
    }
    if fs::metadata(&final_path)
        .map(|m| m.is_file() && m.len() >= spec.min_valid_bytes)
        .unwrap_or(false)
    {
        return Ok(());
    }

    let mut last_err = String::from("下载失败");

    for mirror in ranked_mirrors {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }

        let url = format!("{}/{}", mirror.base_url, spec.name);
        if let Ok(mut map) = downloads_map().lock()
            && let Some(dl) = map.get_mut(which)
        {
            dl.source_label = mirror.label.to_string();
            dl.current_file = spec.name.to_string();
        }

        // For large files (>= 8 MB), probe exact size & Range support and run 8-stream parallel download
        if spec.approx_bytes >= CHUNKED_MIN_BYTES {
            if let Some((remote_len, accepts_ranges)) = probe_remote_length(&url)
                && accepts_ranges
                && remote_len >= spec.min_valid_bytes
            {
                match download_chunked_parallel(
                    which,
                    dir,
                    spec,
                    &url,
                    remote_len,
                    prior_bytes,
                    total_bytes,
                    cancel,
                ) {
                    Ok(()) => return Ok(()),
                    Err(e) => {
                        if cancel.load(Ordering::Relaxed) {
                            return Err(e);
                        }
                        last_err = e;
                        continue;
                    }
                }
            }
        }

        match download_single_stream(which, dir, spec, &url, prior_bytes, total_bytes, cancel) {
            Ok(()) => return Ok(()),
            Err(e) => {
                if cancel.load(Ordering::Relaxed) {
                    return Err(e);
                }
                last_err = e;
            }
        }
    }

    Err(last_err)
}

pub fn start_download(which: &str) -> Result<VoiceStatusResult, String> {
    if which != "asr_fast" && which != "asr" && which != "tts" {
        return Err(format!("未知模型: {which}"));
    }
    if is_model_ready(which) {
        return Ok(get_status());
    }

    let dir = model_dir(which)?;
    let (_, specs, mirrors) = model_specs(which)?;
    let total = total_spec_bytes(specs);
    fs::create_dir_all(&dir).map_err(|e| format!("创建模型目录失败: {e}"))?;

    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut map = downloads_map()
            .lock()
            .map_err(|_| "download lock poisoned".to_string())?;
        if let Some(existing) = map.get(which)
            && existing.running
        {
            return Ok(get_status());
        }
        map.insert(
            which.to_string(),
            ActiveDownload {
                cancel: cancel.clone(),
                downloaded_bytes: installed_bytes(which),
                total_bytes: total,
                speed_bytes_per_sec: 0,
                source_label: "测速优选节点…".to_string(),
                current_file: "正在测速选择最快节点…".to_string(),
                error: None,
                running: true,
            },
        );
    }

    let which_owned = which.to_string();
    std::thread::spawn(move || {
        // Race ModelScope (China), HF-Mirror, and HuggingFace (Global) in parallel using the primary weight file
        let probe_file = specs
            .iter()
            .max_by_key(|s| s.approx_bytes)
            .map(|s| s.name)
            .unwrap_or("model.safetensors");
        let ranked = rank_mirrors_by_speed(mirrors, probe_file);
        let chosen_label = ranked
            .first()
            .map(|m| m.label)
            .unwrap_or("加速节点")
            .to_string();

        if let Ok(mut map) = downloads_map().lock()
            && let Some(dl) = map.get_mut(&which_owned)
        {
            dl.source_label = chosen_label;
        }

        let mut prior = 0u64;
        let mut failed: Option<String> = None;

        for spec in specs {
            if let Err(err) = download_file_accelerated(
                &which_owned,
                &dir,
                spec,
                &ranked,
                prior,
                total,
                &cancel,
            ) {
                failed = Some(err);
                break;
            }
            prior += fs::metadata(dir.join(spec.name))
                .map(|m| m.len())
                .unwrap_or(spec.approx_bytes);
            if let Ok(mut map) = downloads_map().lock()
                && let Some(dl) = map.get_mut(&which_owned)
            {
                dl.downloaded_bytes = prior.min(total);
            }
        }

        if failed.is_none() && which_owned == "tts" {
            if let Err(err) = setup_tts_mlx_runtime(&which_owned, &cancel) {
                failed = Some(err);
            }
        } else if failed.is_none() && which_owned == "asr_fast" {
            if let Err(err) = setup_sensevoice_runtime(&which_owned, &cancel) {
                failed = Some(err);
            }
        }

        if let Ok(mut map) = downloads_map().lock()
            && let Some(dl) = map.get_mut(&which_owned)
        {
            dl.running = false;
            dl.speed_bytes_per_sec = 0;
            if cancel.load(Ordering::Relaxed) {
                dl.error = None;
            } else {
                dl.error = failed;
                if dl.error.is_none() {
                    dl.downloaded_bytes = total;
                }
            }
        }
        if which_owned == "tts" && is_model_ready("tts") {
            TTS_PREWARM_STARTED.store(false, Ordering::SeqCst);
            prewarm_tts_async();
        } else if which_owned == "asr_fast" && is_model_ready("asr_fast") {
            SENSEVOICE_PREWARM_STARTED.store(false, Ordering::SeqCst);
            prewarm_sensevoice_async();
        } else if which_owned == "asr" && is_model_ready("asr") {
            ASR_PREWARM_STARTED.store(false, Ordering::SeqCst);
            prewarm_asr_async();
        }
    });

    Ok(get_status())
}

pub fn cancel_download(which: &str) -> Result<VoiceStatusResult, String> {
    if let Ok(mut map) = downloads_map().lock()
        && let Some(dl) = map.get_mut(which)
    {
        dl.cancel.store(true, Ordering::Relaxed);
        dl.running = false;
        dl.speed_bytes_per_sec = 0;
        dl.error = None;
    }
    Ok(get_status())
}
