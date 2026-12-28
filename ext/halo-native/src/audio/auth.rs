// Microphone TCC auth is implemented directly in `crate::macos_capture`.

// ============================================================================

pub fn check_microphone_auth() -> String {
    if cfg!(test) {
        return "unknown".to_string();
    }
    #[cfg(not(target_os = "macos"))]
    {
        "unknown".to_string()
    }
    #[cfg(target_os = "macos")]
    {
        let code = crate::macos_capture::mic_check_auth();
        match code {
            1 => "granted".to_string(),
            0 => "denied".to_string(),
            _ => "unknown".to_string(),
        }
    }
}

pub fn request_microphone_auth() {
    if cfg!(test) {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = crate::macos_capture::mic_request_auth();
    }
}

#[cfg(target_os = "macos")]
pub(super) fn ensure_mic_permission() -> Result<(), String> {
    let ok = crate::macos_capture::mic_request_auth();
    if ok == 1 {
        Ok(())
    } else {
        Err("麦克风权限未开启，请在系统设置 → 隐私与安全性 → 麦克风 中允许 Halo".to_string())
    }
}
