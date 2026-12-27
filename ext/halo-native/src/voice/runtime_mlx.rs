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

pub(super) fn setup_tts_mlx_runtime(which: &str, cancel: &Arc<AtomicBool>) -> Result<(), String> {
    if tts_venv_python().exists() && tts_venv_marker().exists() {
        return Ok(());
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("已取消下载".to_string());
    }

    let (pypi_label, pypi_url) = select_fastest_pypi_mirror();
    let is_china_mirror = pypi_url.contains("aliyun") || pypi_url.contains("tsinghua");

    if let Ok(mut map) = downloads_map().lock()
        && let Some(dl) = map.get_mut(which)
    {
        dl.source_label = pypi_label.to_string();
        dl.speed_bytes_per_sec = 0;
        dl.current_file = "正在准备本地语音运行环境…".to_string();
    }

    let venv = tts_venv_dir();
    let uv = find_executable(&[
        "~/.local/bin/uv",
        "/opt/homebrew/bin/uv",
        "/usr/local/bin/uv",
    ]);
    let local_py = find_executable(&[
        "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3",
        "/opt/homebrew/opt/python@3.12/bin/python3.12",
        "/Library/Frameworks/Python.framework/Versions/3.11/bin/python3",
        "/Library/Frameworks/Python.framework/Versions/3.13/bin/python3",
    ]);

    if let Some(uv_bin) = uv {
        // Prefer user's already-installed local Python 3.11+ so uv doesn't download Python from GitHub
        let mut venv_cmd = Command::new(&uv_bin);
        venv_cmd.arg("venv");
        if let Some(ref py) = local_py {
            venv_cmd.arg("--python").arg(py);
        } else {
            venv_cmd.args(["--python", "3.12"]);
            if is_china_mirror {
                venv_cmd.env(
                    "UV_PYTHON_INSTALL_MIRROR",
                    "https://registry.npmmirror.com/-/binary/python-build-standalone",
                );
            }
        }
        venv_cmd
            .arg(&venv)
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        let st_venv = venv_cmd
            .status()
            .map_err(|e| format!("准备本地语音环境失败: {e}"))?;
        if !st_venv.success() {
            return Err("准备本地语音环境失败".to_string());
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }

        let st_pip = Command::new(&uv_bin)
            .args(["pip", "install", "--python"])
            .arg(tts_venv_python())
            .args(["--index-url", pypi_url, "mlx-audio", "soundfile", "numpy"])
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("安装语音组件失败: {e}"))?;
        if !st_pip.status.success() {
            // Fallback to official PyPI if mirror missed a brand-new wheel
            let st_retry = Command::new(&uv_bin)
                .args(["pip", "install", "--python"])
                .arg(tts_venv_python())
                .args(["mlx-audio", "soundfile", "numpy"])
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .output()
                .map_err(|e| format!("安装语音组件失败: {e}"))?;
            if !st_retry.status.success() {
                let err = String::from_utf8_lossy(&st_retry.stderr);
                return Err(format!(
                    "安装语音组件失败: {}",
                    err.lines().last().unwrap_or("unknown").trim()
                ));
            }
        }
    } else {
        let py = local_py
            .ok_or_else(|| "未检测到本地语音运行环境，请重试或联系支持".to_string())?;

        let st_venv = Command::new(&py)
            .args(["-m", "venv"])
            .arg(&venv)
            .status()
            .map_err(|e| format!("准备本地语音环境失败: {e}"))?;
        if !st_venv.success() {
            return Err("准备本地语音环境失败".to_string());
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }
        let st_pip = Command::new(tts_venv_python())
            .args([
                "-m",
                "pip",
                "install",
                "--quiet",
                "-i",
                pypi_url,
                "mlx-audio",
                "soundfile",
                "numpy",
            ])
            .output()
            .map_err(|e| format!("安装语音组件失败: {e}"))?;
        if !st_pip.status.success() {
            let err = String::from_utf8_lossy(&st_pip.stderr);
            return Err(format!(
                "安装语音组件失败: {}",
                err.lines().last().unwrap_or("unknown").trim()
            ));
        }
    }

    fs::write(tts_venv_marker(), "ok").map_err(|e| format!("保存语音环境状态失败: {e}"))?;
    Ok(())
}

pub(super) fn setup_sensevoice_runtime(which: &str, cancel: &Arc<AtomicBool>) -> Result<(), String> {
    if tts_venv_python().exists() && sensevoice_venv_marker().exists() {
        return Ok(());
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("已取消下载".to_string());
    }

    let (pypi_label, pypi_url) = select_fastest_pypi_mirror();
    let is_china_mirror = pypi_url.contains("aliyun") || pypi_url.contains("tsinghua");

    if let Ok(mut map) = downloads_map().lock()
        && let Some(dl) = map.get_mut(which)
    {
        dl.source_label = pypi_label.to_string();
        dl.speed_bytes_per_sec = 0;
        dl.current_file = "正在准备极速识别引擎…".to_string();
    }

    let venv = tts_venv_dir();
    let uv = find_executable(&[
        "~/.local/bin/uv",
        "/opt/homebrew/bin/uv",
        "/usr/local/bin/uv",
    ]);
    let local_py = find_executable(&[
        "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3",
        "/opt/homebrew/opt/python@3.12/bin/python3.12",
        "/Library/Frameworks/Python.framework/Versions/3.11/bin/python3",
        "/Library/Frameworks/Python.framework/Versions/3.13/bin/python3",
    ]);

    if let Some(uv_bin) = uv {
        if !tts_venv_python().exists() {
            let mut venv_cmd = Command::new(&uv_bin);
            venv_cmd.arg("venv");
            if let Some(ref py) = local_py {
                venv_cmd.arg("--python").arg(py);
            } else {
                venv_cmd.args(["--python", "3.12"]);
                if is_china_mirror {
                    venv_cmd.env(
                        "UV_PYTHON_INSTALL_MIRROR",
                        "https://registry.npmmirror.com/-/binary/python-build-standalone",
                    );
                }
            }
            let st_venv = venv_cmd
                .arg(&venv)
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .status()
                .map_err(|e| format!("准备本地识别环境失败: {e}"))?;
            if !st_venv.success() {
                return Err("准备本地识别环境失败".to_string());
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }
        let st_pip = Command::new(&uv_bin)
            .args(["pip", "install", "--python"])
            .arg(tts_venv_python())
            .args(["--index-url", pypi_url, "sherpa-onnx", "numpy"])
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("安装 SenseVoice 组件失败: {e}"))?;
        if !st_pip.status.success() {
            let st_retry = Command::new(&uv_bin)
                .args(["pip", "install", "--python"])
                .arg(tts_venv_python())
                .args(["sherpa-onnx", "numpy"])
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .output()
                .map_err(|e| format!("安装 SenseVoice 组件失败: {e}"))?;
            if !st_retry.status.success() {
                let err = String::from_utf8_lossy(&st_retry.stderr);
                return Err(format!(
                    "安装 SenseVoice 组件失败: {}",
                    err.lines().last().unwrap_or("unknown").trim()
                ));
            }
        }
    } else {
        if !tts_venv_python().exists() {
            let py = local_py
                .ok_or_else(|| "未检测到本地 Python 运行环境，请重试或使用 Qwen3-ASR 识别".to_string())?;
            let st_venv = Command::new(&py)
                .args(["-m", "venv"])
                .arg(&venv)
                .status()
                .map_err(|e| format!("准备本地识别环境失败: {e}"))?;
            if !st_venv.success() {
                return Err("准备本地识别环境失败".to_string());
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消下载".to_string());
        }
        let st_pip = Command::new(tts_venv_python())
            .args(["-m", "pip", "install", "--quiet", "-i", pypi_url, "sherpa-onnx", "numpy"])
            .output()
            .map_err(|e| format!("安装 SenseVoice 组件失败: {e}"))?;
        if !st_pip.status.success() {
            let err = String::from_utf8_lossy(&st_pip.stderr);
            return Err(format!(
                "安装 SenseVoice 组件失败: {}",
                err.lines().last().unwrap_or("unknown").trim()
            ));
        }
    }

    fs::write(sensevoice_venv_marker(), "ok")
        .map_err(|e| format!("保存极速识别环境状态失败: {e}"))?;
    Ok(())
}

