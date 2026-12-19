//! Hardware-locked device identity, Keychain credential store, Ed25519 license
//! verification, and macOS anti-reverse-engineering / runtime integrity checks.

use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::path::Path;
use std::sync::Once;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::permissions;

const CLOCK_HWM_KEYCHAIN_ACCOUNT: &str = "clock_hwm";

// XOR-masked 32-byte Ed25519 license public key (unmasked at runtime to avoid plain string literals).
const MASKED_LICENSE_PUBKEY: [u8; 32] = [
    0xe2, 0xc5, 0x1c, 0xb1, 0xa1, 0x02, 0x23, 0xd8, 0xfd, 0x50, 0xfe, 0x7c, 0xe5, 0x5b, 0xd0, 0x2f,
    0xab, 0x69, 0xc0, 0xdb, 0x3b, 0xd5, 0x9e, 0x7b, 0x89, 0xc8, 0x16, 0x38, 0x4a, 0xb7, 0x0c, 0x7b,
];

fn unmask_license_pubkey() -> [u8; 32] {
    let mut out = [0u8; 32];
    for (i, &b) in MASKED_LICENSE_PUBKEY.iter().enumerate() {
        out[i] = b ^ 0x5A ^ ((i.wrapping_mul(31)) as u8);
    }
    out
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn halo_sec_get_platform_info(
        uuid_buf: *mut c_char,
        uuid_cap: usize,
        serial_buf: *mut c_char,
        serial_cap: usize,
        model_buf: *mut c_char,
        model_cap: usize,
        cpu_buf: *mut c_char,
        cpu_cap: usize,
        os_buf: *mut c_char,
        os_cap: usize,
    ) -> i32;
    #[allow(dead_code)]
    fn halo_sec_deny_attach();
    fn halo_sec_is_debugger_attached() -> i32;
    fn halo_sec_check_dyld_images(out_buf: *mut c_char, out_cap: usize) -> i32;
    fn halo_sec_check_code_signature() -> i32;
    fn halo_sec_keychain_set(account: *const c_char, value: *const c_char) -> i32;
    fn halo_sec_keychain_get(account: *const c_char, out_buf: *mut c_char, out_cap: usize) -> i32;
    fn halo_sec_keychain_delete(account: *const c_char) -> i32;
}

static HARDEN_ONCE: Once = Once::new();

/// Applies process-level anti-attach hardening (`PT_DENY_ATTACH`) strictly in bundled release builds.
/// Keeps `cargo test` and local `nsh dev` debugging completely unaffected.
pub fn harden_process_once() {
    HARDEN_ONCE.call_once(|| {
        #[cfg(all(target_os = "macos", not(debug_assertions)))]
        {
            if permissions::runtime_identity().is_bundled {
                unsafe {
                    halo_sec_deny_attach();
                }
            }
        }
    });
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceIdentity {
    pub device_fingerprint: String,
    pub device_name: String,
    pub model: String,
    pub cpu_brand: String,
    pub os_version: String,
    pub arch: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeIntegrityReport {
    pub ok: bool,
    pub is_bundled: bool,
    pub debugger_attached: bool,
    pub injection_env_detected: bool,
    pub suspicious_dylibs: Vec<String>,
    pub code_signature_valid: bool,
    pub bundle_sha256: Option<String>,
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedLicenseResult {
    pub valid: bool,
    pub reason: String,
    pub member_id: Option<u64>,
    pub position: Option<u64>,
    pub masked_email: Option<String>,
    pub issued_at: Option<u64>,
    pub expires_at: Option<u64>,
}

fn cbuf_to_string(buf: &[u8]) -> String {
    let nul = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..nul]).trim().to_string()
}

fn sha256_hex_bytes(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn derive_hardware_fingerprint(platform_uuid: &str, serial: &str) -> String {
    let canonical = format!(
        "halo:hw:v1:{}|{}",
        platform_uuid.trim().to_uppercase(),
        serial.trim().to_uppercase()
    );
    sha256_hex_bytes(canonical.as_bytes())
}

fn friendly_device_name(model: &str, cpu_brand: &str) -> String {
    let family = if model.starts_with("MacBookPro") || model.starts_with("Mac14,") || model.starts_with("Mac15,") || model.starts_with("Mac16,") {
        if model.starts_with("MacBookPro") {
            "MacBook Pro"
        } else {
            model
        }
    } else if model.starts_with("MacBookAir") {
        "MacBook Air"
    } else if model.starts_with("Macmini") {
        "Mac mini"
    } else if model.starts_with("MacStudio") {
        "Mac Studio"
    } else if model.starts_with("iMac") {
        "iMac"
    } else if !model.is_empty() {
        model
    } else {
        "Mac"
    };

    let clean_cpu = cpu_brand.trim();
    if !clean_cpu.is_empty() && !family.contains(clean_cpu) {
        format!("{family} ({clean_cpu})")
    } else {
        family.to_string()
    }
}

pub fn device_identity() -> DeviceIdentity {
    harden_process_once();

    #[cfg(target_os = "macos")]
    {
        let mut uuid_buf = [0u8; 128];
        let mut serial_buf = [0u8; 128];
        let mut model_buf = [0u8; 128];
        let mut cpu_buf = [0u8; 128];
        let mut os_buf = [0u8; 64];

        unsafe {
            halo_sec_get_platform_info(
                uuid_buf.as_mut_ptr() as *mut c_char,
                uuid_buf.len(),
                serial_buf.as_mut_ptr() as *mut c_char,
                serial_buf.len(),
                model_buf.as_mut_ptr() as *mut c_char,
                model_buf.len(),
                cpu_buf.as_mut_ptr() as *mut c_char,
                cpu_buf.len(),
                os_buf.as_mut_ptr() as *mut c_char,
                os_buf.len(),
            );
        }

        let uuid = cbuf_to_string(&uuid_buf);
        let serial = cbuf_to_string(&serial_buf);
        let model = cbuf_to_string(&model_buf);
        let cpu_brand = cbuf_to_string(&cpu_buf);
        let os_version = cbuf_to_string(&os_buf);
        let fp = derive_hardware_fingerprint(&uuid, &serial);

        DeviceIdentity {
            device_fingerprint: fp,
            device_name: friendly_device_name(&model, &cpu_brand),
            model,
            cpu_brand,
            os_version,
            arch: std::env::consts::ARCH.to_string(),
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        DeviceIdentity {
            device_fingerprint: derive_hardware_fingerprint("non-macos", "0000"),
            device_name: "Unknown Device".to_string(),
            model: String::new(),
            cpu_brand: String::new(),
            os_version: String::new(),
            arch: std::env::consts::ARCH.to_string(),
        }
    }
}

pub fn check_runtime_integrity() -> RuntimeIntegrityReport {
    harden_process_once();
    let rt = permissions::runtime_identity();
    let mut reasons = Vec::new();

    #[cfg(target_os = "macos")]
    let debugger_attached = unsafe { halo_sec_is_debugger_attached() != 0 };
    #[cfg(not(target_os = "macos"))]
    let debugger_attached = false;

    let forbidden_envs = [
        "DYLD_INSERT_LIBRARIES",
        "DYLD_FORCE_FLAT_NAMESPACE",
        "DYLD_LIBRARY_PATH",
        "DYLD_FRAMEWORK_PATH",
    ];
    let injection_env_detected = forbidden_envs
        .iter()
        .any(|k| std::env::var_os(k).is_some_and(|v| !v.is_empty()));

    #[cfg(target_os = "macos")]
    let suspicious_dylibs = {
        let mut buf = [0u8; 4096];
        let hits = unsafe { halo_sec_check_dyld_images(buf.as_mut_ptr() as *mut c_char, buf.len()) };
        if hits > 0 {
            cbuf_to_string(&buf)
                .lines()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        }
    };
    #[cfg(not(target_os = "macos"))]
    let suspicious_dylibs: Vec<String> = Vec::new();

    #[cfg(target_os = "macos")]
    let code_signature_valid = if rt.is_bundled {
        unsafe { halo_sec_check_code_signature() == 1 }
    } else {
        true
    };
    #[cfg(not(target_os = "macos"))]
    let code_signature_valid = true;

    let bundle_sha256 = rt.bundle_path.as_deref().and_then(|bp| {
        let nshc = Path::new(bp).join("Contents/Resources/nsh/bundle.nshc");
        std::fs::read(nshc).ok().map(|bytes| sha256_hex_bytes(&bytes))
    });

    // Enforce strict failures in bundled release builds (always report signals transparently)
    let strict = rt.is_bundled && !cfg!(debug_assertions);
    if debugger_attached {
        reasons.push("debugger_attached".to_string());
    }
    if injection_env_detected {
        reasons.push("injection_env_detected".to_string());
    }
    if !suspicious_dylibs.is_empty() {
        reasons.push("suspicious_dylib_loaded".to_string());
    }
    if rt.is_bundled && !code_signature_valid {
        reasons.push("invalid_code_signature".to_string());
    }

    let ok = if strict {
        reasons.is_empty()
    } else {
        suspicious_dylibs.is_empty() && !injection_env_detected
    };

    RuntimeIntegrityReport {
        ok,
        is_bundled: rt.is_bundled,
        debugger_attached,
        injection_env_detected,
        suspicious_dylibs,
        code_signature_valid,
        bundle_sha256,
        reasons,
    }
}

pub fn keychain_set(account: &str, value: &str) -> Result<(), String> {
    if account.trim().is_empty() || account.len() > 128 {
        return Err("Invalid keychain account".into());
    }
    #[cfg(target_os = "macos")]
    {
        let c_acct = CString::new(account).map_err(|_| "Invalid account string")?;
        let c_val = CString::new(value).map_err(|_| "Invalid value string")?;
        let rc = unsafe { halo_sec_keychain_set(c_acct.as_ptr(), c_val.as_ptr()) };
        if rc == 1 {
            Ok(())
        } else {
            Err(format!("Keychain set failed (OSStatus={rc})"))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (account, value);
        Err("Keychain unavailable on this platform".into())
    }
}

pub fn keychain_get(account: &str) -> Result<Option<String>, String> {
    if account.trim().is_empty() || account.len() > 128 {
        return Err("Invalid keychain account".into());
    }
    #[cfg(target_os = "macos")]
    {
        let c_acct = CString::new(account).map_err(|_| "Invalid account string")?;
        let mut buf = vec![0u8; 16 * 1024];
        let rc = unsafe {
            halo_sec_keychain_get(c_acct.as_ptr(), buf.as_mut_ptr() as *mut c_char, buf.len())
        };
        if rc == 0 {
            Ok(None)
        } else if rc == 1 {
            let cstr = unsafe { CStr::from_ptr(buf.as_ptr() as *const c_char) };
            Ok(Some(cstr.to_string_lossy().into_owned()))
        } else {
            Err(format!("Keychain get failed (rc={rc})"))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = account;
        Ok(None)
    }
}

pub fn keychain_delete(account: &str) -> Result<(), String> {
    if account.trim().is_empty() || account.len() > 128 {
        return Err("Invalid keychain account".into());
    }
    #[cfg(target_os = "macos")]
    {
        let c_acct = CString::new(account).map_err(|_| "Invalid account string")?;
        let rc = unsafe { halo_sec_keychain_delete(c_acct.as_ptr()) };
        if rc == 1 {
            Ok(())
        } else {
            Err(format!("Keychain delete failed (OSStatus={rc})"))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = account;
        Ok(())
    }
}

fn unix_now_sec() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn verify_license_with_pubkey(
    canonical: &str,
    signature_b64: &str,
    expected_fingerprint: &str,
    pubkey_bytes: &[u8; 32],
    now_sec: u64,
    clock_hwm_sec: Option<u64>,
) -> VerifiedLicenseResult {
    let fail = |reason: &str| VerifiedLicenseResult {
        valid: false,
        reason: reason.to_string(),
        member_id: None,
        position: None,
        masked_email: None,
        issued_at: None,
        expires_at: None,
    };

    let sig_raw = match base64::engine::general_purpose::STANDARD.decode(signature_b64.trim()) {
        Ok(b) if b.len() == 64 => b,
        _ => return fail("malformed_signature"),
    };
    let sig_arr: [u8; 64] = match sig_raw.try_into() {
        Ok(a) => a,
        Err(_) => return fail("malformed_signature"),
    };
    let vk = match VerifyingKey::from_bytes(pubkey_bytes) {
        Ok(k) => k,
        Err(_) => return fail("invalid_public_key"),
    };
    let sig = Signature::from_bytes(&sig_arr);
    if vk.verify_strict(canonical.as_bytes(), &sig).is_err() {
        return fail("invalid_signature");
    }

    // Format: v1|memberId|position|maskedEmail|deviceFingerprint|issuedAt|expiresAt|nonce
    let parts: Vec<&str> = canonical.split('|').collect();
    if parts.len() != 8 || parts[0] != "v1" {
        return fail("malformed_payload");
    }
    let member_id = match parts[1].parse::<u64>() {
        Ok(v) => v,
        Err(_) => return fail("malformed_payload"),
    };
    let position = match parts[2].parse::<u64>() {
        Ok(v) => v,
        Err(_) => return fail("malformed_payload"),
    };
    let masked_email = parts[3].to_string();
    let license_fp = parts[4].trim().to_lowercase();
    let issued_at = match parts[5].parse::<u64>() {
        Ok(v) => v,
        Err(_) => return fail("malformed_payload"),
    };
    let expires_at = match parts[6].parse::<u64>() {
        Ok(v) => v,
        Err(_) => return fail("malformed_payload"),
    };

    if license_fp != expected_fingerprint.trim().to_lowercase() {
        return fail("device_mismatch");
    }
    if let Some(hwm) = clock_hwm_sec
        && now_sec + 300 < hwm
    {
        return fail("clock_rollback");
    }
    if now_sec + 300 < issued_at {
        return fail("clock_skew");
    }
    if now_sec >= expires_at {
        return fail("license_expired");
    }

    VerifiedLicenseResult {
        valid: true,
        reason: "ok".to_string(),
        member_id: Some(member_id),
        position: Some(position),
        masked_email: Some(masked_email),
        issued_at: Some(issued_at),
        expires_at: Some(expires_at),
    }
}

pub fn verify_license(canonical: &str, signature_b64: &str) -> VerifiedLicenseResult {
    let id = device_identity();
    let now = unix_now_sec();
    let hwm = keychain_get(CLOCK_HWM_KEYCHAIN_ACCOUNT)
        .ok()
        .flatten()
        .and_then(|s| s.trim().parse::<u64>().ok());

    let pubkey = unmask_license_pubkey();
    let res = verify_license_with_pubkey(
        canonical,
        signature_b64,
        &id.device_fingerprint,
        &pubkey,
        now,
        hwm,
    );

    if res.valid && hwm.is_none_or(|prev| now > prev) {
        let _ = keychain_set(CLOCK_HWM_KEYCHAIN_ACCOUNT, &now.to_string());
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn unmasked_pubkey_matches_expected_base64() {
        let raw = unmask_license_pubkey();
        let b64 = base64::engine::general_purpose::STANDARD.encode(raw);
        assert_eq!(b64, "uIB4tofDw1tfHZJzy5I4pAE8tMwNBG7oO5VqJ3Ru9OA=");
    }

    #[test]
    fn device_identity_returns_stable_64_hex_fingerprint() {
        let id1 = device_identity();
        let id2 = device_identity();
        assert_eq!(id1.device_fingerprint.len(), 64);
        assert!(id1.device_fingerprint.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(id1.device_fingerprint, id2.device_fingerprint);
        assert!(!id1.device_name.is_empty());
    }

    #[test]
    fn verify_license_checks_signature_hardware_lock_expiry_and_clock_rollback() {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let pk = sk.verifying_key().to_bytes();
        let fp_a = "a".repeat(64);
        let fp_b = "b".repeat(64);
        let now = 1_765_900_000u64;
        let canonical = format!("v1|12|5|al***@example.com|{fp_a}|{}|{}|nonce1", now - 60, now + 3600);
        let sig = sk.sign(canonical.as_bytes());
        let sig_b64 = base64::engine::general_purpose::STANDARD.encode(sig.to_bytes());

        // Valid on matching device
        let ok = verify_license_with_pubkey(&canonical, &sig_b64, &fp_a, &pk, now, Some(now - 10));
        assert!(ok.valid, "expected valid license: {:?}", ok);
        assert_eq!(ok.member_id, Some(12));
        assert_eq!(ok.position, Some(5));

        // Rejected on another machine
        let wrong_hw = verify_license_with_pubkey(&canonical, &sig_b64, &fp_b, &pk, now, None);
        assert!(!wrong_hw.valid);
        assert_eq!(wrong_hw.reason, "device_mismatch");

        // Rejected if expired
        let expired = verify_license_with_pubkey(&canonical, &sig_b64, &fp_a, &pk, now + 4000, None);
        assert!(!expired.valid);
        assert_eq!(expired.reason, "license_expired");

        // Rejected if system clock rolled backwards past high-water mark
        let rollback = verify_license_with_pubkey(&canonical, &sig_b64, &fp_a, &pk, now, Some(now + 1000));
        assert!(!rollback.valid);
        assert_eq!(rollback.reason, "clock_rollback");

        // Rejected if canonical payload tampered
        let tampered = canonical.replace("|5|", "|1|");
        let bad_sig = verify_license_with_pubkey(&tampered, &sig_b64, &fp_a, &pk, now, None);
        assert!(!bad_sig.valid);
        assert_eq!(bad_sig.reason, "invalid_signature");
    }
}
