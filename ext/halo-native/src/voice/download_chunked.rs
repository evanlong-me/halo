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

use super::runtime_probe::*;

pub(super) fn download_chunked_parallel(
    which: &str,
    dir: &Path,
    spec: &ModelFileSpec,
    url: &str,
    remote_len: u64,
    prior_bytes: u64,
    total_bytes: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    let chunk_size = remote_len.div_ceil(PARALLEL_CHUNKS as u64);
    let mut ranges: Vec<(usize, u64, u64)> = Vec::new();
    for i in 0..PARALLEL_CHUNKS {
        let start = i as u64 * chunk_size;
        if start >= remote_len {
            break;
        }
        let end = ((i as u64 + 1) * chunk_size - 1).min(remote_len - 1);
        ranges.push((i, start, end));
    }

    let chunk_done = Arc::new(AtomicBool::new(false));
    let failed_flag = Arc::new(AtomicBool::new(false));
    let first_err: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let active_bytes = Arc::new(AtomicU64::new(0));

    // Monitor thread: aggregates bytes across all parallel chunks & computes smooth real-time speed
    let mon_done = chunk_done.clone();
    let mon_cancel = cancel.clone();
    let mon_which = which.to_string();
    let mon_dir = dir.to_path_buf();
    let mon_name = spec.name;
    let mon_n = ranges.len();
    let mon_active = active_bytes.clone();
    let monitor = std::thread::spawn(move || {
        let mut last_bytes = 0u64;
        let mut last_time = Instant::now();
        let mut smooth_speed = 0.0f64;

        while !mon_done.load(Ordering::Relaxed) && !mon_cancel.load(Ordering::Relaxed) {
            let sum: u64 = (0..mon_n)
                .map(|i| {
                    fs::metadata(chunk_path_for(&mon_dir, mon_name, i))
                        .map(|m| m.len())
                        .unwrap_or(0)
                })
                .sum();
            mon_active.store(sum, Ordering::Relaxed);

            let now = Instant::now();
            let dt = now.duration_since(last_time).as_secs_f64();
            if dt >= 0.4 {
                let delta = sum.saturating_sub(last_bytes) as f64;
                let inst = delta / dt;
                smooth_speed = if smooth_speed <= 0.1 {
                    inst
                } else {
                    smooth_speed * 0.65 + inst * 0.35
                };
                last_bytes = sum;
                last_time = now;
            }

            if let Ok(mut map) = downloads_map().lock()
                && let Some(dl) = map.get_mut(&mon_which)
            {
                dl.downloaded_bytes = (prior_bytes + sum).min(total_bytes);
                dl.speed_bytes_per_sec = smooth_speed as u64;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    });

    // Spawn concurrent Range workers
    let mut workers = Vec::with_capacity(ranges.len());
    for (idx, start, end) in ranges.iter().copied() {
        let expected_len = end - start + 1;
        let cpath = chunk_path_for(dir, spec.name, idx);
        let url_owned = url.to_string();
        let w_cancel = cancel.clone();
        let w_failed = failed_flag.clone();
        let w_err = first_err.clone();

        workers.push(std::thread::spawn(move || {
            for attempt in 0..2 {
                if w_cancel.load(Ordering::Relaxed) || w_failed.load(Ordering::Relaxed) {
                    return;
                }
                let existing = fs::metadata(&cpath).map(|m| m.len()).unwrap_or(0);
                if existing == expected_len {
                    return;
                }
                if existing > expected_len {
                    let _ = fs::remove_file(&cpath);
                }
                let resume_offset = if existing < expected_len { existing } else { 0 };
                let range_str = format!("{}-{}", start + resume_offset, end);

                let mut cmd = Command::new("/usr/bin/curl");
                crate::network::apply_to_curl(&mut cmd);
                cmd.args([
                    "-fL",
                    "-sS",
                    "--connect-timeout",
                    "12",
                    "--speed-time",
                    "15",
                    "--speed-limit",
                    "32768",
                    "-r",
                    &range_str,
                ]);
                cmd.arg(&url_owned)
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());

                let mut child = match cmd.spawn() {
                    Ok(c) => c,
                    Err(e) => {
                        if attempt == 1 {
                            w_failed.store(true, Ordering::Relaxed);
                            if let Ok(mut g) = w_err.lock() {
                                g.get_or_insert(format!("启动并发下载失败: {e}"));
                            }
                        }
                        continue;
                    }
                };

                let mut file = match OpenOptions::new()
                    .create(true)
                    .append(resume_offset > 0)
                    .write(true)
                    .truncate(resume_offset == 0)
                    .open(&cpath)
                {
                    Ok(f) => f,
                    Err(e) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        w_failed.store(true, Ordering::Relaxed);
                        if let Ok(mut g) = w_err.lock() {
                            g.get_or_insert(format!("写入分片失败: {e}"));
                        }
                        return;
                    }
                };

                let mut stdout = child.stdout.take().unwrap();
                let mut buf = vec![0u8; 128 * 1024];
                let mut io_ok = true;
                loop {
                    if w_cancel.load(Ordering::Relaxed) || w_failed.load(Ordering::Relaxed) {
                        let _ = child.kill();
                        let _ = child.wait();
                        return;
                    }
                    match stdout.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            if file.write_all(&buf[..n]).is_err() {
                                io_ok = false;
                                break;
                            }
                        }
                        Err(_) => {
                            io_ok = false;
                            break;
                        }
                    }
                }
                let _ = file.flush();
                let st = child.wait();
                let final_len = fs::metadata(&cpath).map(|m| m.len()).unwrap_or(0);
                if io_ok && st.is_ok_and(|s| s.success()) && final_len == expected_len {
                    return;
                }
                if attempt == 1 {
                    let mut stderr_msg = String::new();
                    if let Some(mut se) = child.stderr.take() {
                        let _ = se.read_to_string(&mut stderr_msg);
                    }
                    w_failed.store(true, Ordering::Relaxed);
                    if let Ok(mut g) = w_err.lock() {
                        g.get_or_insert(if stderr_msg.trim().is_empty() {
                            format!("分片 {idx} 下载超时或中断")
                        } else {
                            stderr_msg.lines().last().unwrap_or("分片下载失败").trim().to_string()
                        });
                    }
                }
            }
        }));
    }

    for w in workers {
        let _ = w.join();
    }
    chunk_done.store(true, Ordering::Relaxed);
    let _ = monitor.join();

    if cancel.load(Ordering::Relaxed) {
        return Err("已取消下载".to_string());
    }
    if failed_flag.load(Ordering::Relaxed) {
        let msg = first_err
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| "分片下载失败".to_string());
        return Err(msg);
    }

    // Verify and assemble all chunks sequentially into final file
    if let Ok(mut map) = downloads_map().lock()
        && let Some(dl) = map.get_mut(which)
    {
        dl.current_file = format!("正在校验并合并 {}…", spec.name);
        dl.speed_bytes_per_sec = 0;
    }

    let assembled_part = part_path_for(dir, spec.name);
    {
        let out_file = File::create(&assembled_part)
            .map_err(|e| format!("创建合并文件失败: {e}"))?;
        let mut writer = BufWriter::with_capacity(1024 * 1024, out_file);
        let mut copy_buf = vec![0u8; 512 * 1024];

        for (idx, start, end) in &ranges {
            let expected = end - start + 1;
            let cpath = chunk_path_for(dir, spec.name, *idx);
            let actual = fs::metadata(&cpath).map(|m| m.len()).unwrap_or(0);
            if actual != expected {
                return Err(format!("分片 {idx} 校验失败 ({actual} != {expected})"));
            }
            let mut cf = File::open(&cpath).map_err(|e| format!("读取分片失败: {e}"))?;
            loop {
                let n = cf.read(&mut copy_buf).map_err(|e| format!("合并读取失败: {e}"))?;
                if n == 0 {
                    break;
                }
                writer
                    .write_all(&copy_buf[..n])
                    .map_err(|e| format!("合并写入失败: {e}"))?;
            }
        }
        writer.flush().map_err(|e| format!("刷新合并文件失败: {e}"))?;
    }

    for (idx, _, _) in &ranges {
        let _ = fs::remove_file(chunk_path_for(dir, spec.name, *idx));
    }

    let final_path = dir.join(spec.name);
    fs::rename(&assembled_part, &final_path)
        .map_err(|e| format!("保存 {} 失败: {e}", spec.name))?;
    Ok(())
}

