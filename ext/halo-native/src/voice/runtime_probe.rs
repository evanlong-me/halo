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


pub(super) fn ensure_embedded_binary(name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let cache = EXTRACTED_BINARIES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock()
        && let Some(cached) = guard.get(name)
        && cached.exists()
    {
        return Ok(cached.clone());
    }

    let base = app_support_dir();
    fs::create_dir_all(&base).map_err(|e| format!("create helper dir failed: {e}"))?;
    let bin_path = base.join(name);

    let needs_write = match fs::read(&bin_path) {
        Ok(existing) => existing != bytes,
        Err(_) => true,
    };

    if needs_write {
        let tmp_path = base.join(format!("{name}.tmp.{}", std::process::id()));
        fs::write(&tmp_path, bytes).map_err(|e| format!("write {name} failed: {e}"))?;
        let mut perms = fs::metadata(&tmp_path)
            .map_err(|e| format!("metadata failed: {e}"))?
            .permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&tmp_path, perms).map_err(|e| format!("chmod failed: {e}"))?;
        fs::rename(&tmp_path, &bin_path).map_err(|e| format!("rename failed: {e}"))?;
    }

    if let Ok(mut guard) = cache.lock() {
        guard.insert(name.to_string(), bin_path.clone());
    }

    Ok(bin_path)
}

pub(super) fn ensure_tts_script() -> Result<PathBuf, String> {
    let base = app_support_dir();
    fs::create_dir_all(&base).map_err(|e| format!("create helper dir failed: {e}"))?;
    let script_path = base.join("halo_qwen_tts.py");
    let needs_write = match fs::read_to_string(&script_path) {
        Ok(existing) => existing != QWEN_TTS_SCRIPT,
        Err(_) => true,
    };
    if needs_write {
        fs::write(&script_path, QWEN_TTS_SCRIPT)
            .map_err(|e| format!("write halo_qwen_tts.py failed: {e}"))?;
    }
    Ok(script_path)
}

pub(super) fn ensure_sensevoice_script() -> Result<PathBuf, String> {
    let base = app_support_dir();
    fs::create_dir_all(&base).map_err(|e| format!("create helper dir failed: {e}"))?;
    let script_path = base.join("halo_sensevoice_asr.py");
    let needs_write = match fs::read_to_string(&script_path) {
        Ok(existing) => existing != SENSEVOICE_ASR_SCRIPT,
        Err(_) => true,
    };
    if needs_write {
        fs::write(&script_path, SENSEVOICE_ASR_SCRIPT)
            .map_err(|e| format!("write halo_sensevoice_asr.py failed: {e}"))?;
    }
    Ok(script_path)
}

pub(super) fn find_executable(candidates: &[&str]) -> Option<PathBuf> {
    for c in candidates {
        let expanded = if let Some(rest) = c.strip_prefix("~/") {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .map(|h| h.join(rest))
        } else {
            Some(PathBuf::from(c))
        };
        if let Some(p) = expanded
            && p.exists()
        {
            return Some(p);
        }
    }
    None
}

/// Races global & China mirrors in parallel using a 256 KB Range burst to rank them by real
/// measured throughput (bytes/sec). Mainland China automatically selects ModelScope; overseas
/// automatically selects HuggingFace's global CDN.
pub(super) fn rank_mirrors_by_speed(mirrors: &'static [MirrorHost], probe_file: &'static str) -> Vec<MirrorHost> {
    let handles: Vec<_> = mirrors
        .iter()
        .copied()
        .map(|mirror| {
            std::thread::spawn(move || {
                let url = format!("{}/{probe_file}", mirror.base_url);
                let mut cmd = Command::new("/usr/bin/curl");
                crate::network::apply_to_curl(&mut cmd);
                let out = cmd
                    .args([
                        "-sL",
                        "--connect-timeout",
                        "3",
                        "--max-time",
                        "5",
                        "-r",
                        "0-262143",
                        "-o",
                        "/dev/null",
                        "-w",
                        "%{http_code} %{speed_download}",
                    ])
                    .arg(&url)
                    .output();

                let score: f64 = match out {
                    Ok(o) if o.status.success() => {
                        let s = String::from_utf8_lossy(&o.stdout);
                        let mut parts = s.split_whitespace();
                        let code = parts.next().and_then(|c| c.parse::<u16>().ok()).unwrap_or(0);
                        let speed = parts.next().and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
                        if code == 200 || code == 206 {
                            speed.max(1.0)
                        } else {
                            0.0
                        }
                    }
                    _ => 0.0,
                };
                (mirror, score)
            })
        })
        .collect();

    let mut ranked: Vec<(MirrorHost, f64)> = handles
        .into_iter()
        .filter_map(|h| h.join().ok())
        .collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    ranked.into_iter().map(|(m, _)| m).collect()
}

/// Races Aliyun, TUNA, and official PyPI mirrors in parallel and returns the fastest reachable one.
pub(super) fn select_fastest_pypi_mirror() -> (&'static str, &'static str) {
    let handles: Vec<_> = PYPI_MIRRORS
        .iter()
        .copied()
        .map(|(label, base)| {
            std::thread::spawn(move || {
                let probe = format!("{base}mlx-audio/");
                let mut cmd = Command::new("/usr/bin/curl");
                crate::network::apply_to_curl(&mut cmd);
                let out = cmd
                    .args([
                        "-sI",
                        "-L",
                        "--connect-timeout",
                        "3",
                        "--max-time",
                        "4",
                        "-o",
                        "/dev/null",
                        "-w",
                        "%{http_code} %{time_total}",
                    ])
                    .arg(&probe)
                    .output();
                let latency: f64 = match out {
                    Ok(o) if o.status.success() => {
                        let s = String::from_utf8_lossy(&o.stdout);
                        let mut parts = s.split_whitespace();
                        let code = parts.next().and_then(|c| c.parse::<u16>().ok()).unwrap_or(0);
                        let t = parts.next().and_then(|v| v.parse::<f64>().ok()).unwrap_or(99.0);
                        if code == 200 { t } else { 99.0 }
                    }
                    _ => 99.0,
                };
                (label, base, latency)
            })
        })
        .collect();

    let mut best = ("PyPI 全球节点", "https://pypi.org/simple/", 99.0_f64);
    for h in handles {
        if let Ok(cand) = h.join()
            && cand.2 < best.2
        {
            best = cand;
        }
    }
    (best.0, best.1)
}

/// Parses total byte length from an HTTP `Content-Range: bytes 0-0/<total>` header.
pub fn parse_content_range_total(headers: &str) -> Option<u64> {
    let mut total: Option<u64> = None;
    for line in headers.lines() {
        let low = line.trim().to_ascii_lowercase();
        if let Some(rest) = low.strip_prefix("content-range:") {
            if let Some((_, len_str)) = rest.trim().rsplit_once('/') {
                if let Ok(n) = len_str.trim().parse::<u64>()
                    && n > 0
                {
                    total = Some(n);
                }
            }
        }
    }
    total
}

/// Probes exact byte length and Range (`206 Partial Content`) support via a 1-byte `GET -r 0-0`
/// request — works reliably on ModelScope, HF-Mirror, and HuggingFace (even when HEAD omits Content-Length).
pub(super) fn probe_remote_length(url: &str) -> Option<(u64, bool)> {
    let mut cmd = Command::new("/usr/bin/curl");
    crate::network::apply_to_curl(&mut cmd);
    let out = cmd
        .args([
            "-sL",
            "-D",
            "-",
            "-r",
            "0-0",
            "-o",
            "/dev/null",
            "--connect-timeout",
            "8",
            "--max-time",
            "12",
        ])
        .arg(url)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let headers = String::from_utf8_lossy(&out.stdout);
    if let Some(total) = parse_content_range_total(&headers) {
        return Some((total, true));
    }
    // Fallback if server returned 200 without Range support
    let mut content_length: Option<u64> = None;
    for line in headers.lines() {
        let low = line.trim().to_ascii_lowercase();
        if let Some(rest) = low.strip_prefix("content-length:") {
            if let Ok(n) = rest.trim().parse::<u64>()
                && n > 1
            {
                content_length = Some(n);
            }
        }
    }
    content_length.map(|len| (len, false))
}

