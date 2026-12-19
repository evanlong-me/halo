//! Hardware-locked device identity, hardware-bound encrypted local credential vault,
//! Ed25519 license verification, and macOS anti-reverse-engineering / runtime integrity checks.

use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::Write;
use std::os::raw::c_char;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::permissions;
use crate::workspace_fs;

const CLOCK_HWM_KEYCHAIN_ACCOUNT: &str = "clock_hwm";
const VAULT_MAGIC: &[u8; 4] = b"HLV1";
const VAULT_IV_LEN: usize = 16;
const VAULT_TAG_LEN: usize = 32;
const VAULT_MAX_FILE_BYTES: usize = 256 * 1024;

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
    fn halo_sec_random_bytes(buf: *mut u8, len: usize) -> i32;
    fn halo_sec_aes256_cbc_encrypt(
        key32: *const u8,
        iv16: *const u8,
        pt: *const u8,
        pt_len: usize,
        out_buf: *mut u8,
        out_cap: usize,
        out_len: *mut usize,
    ) -> i32;
    fn halo_sec_aes256_cbc_decrypt(
        key32: *const u8,
        iv16: *const u8,
        ct: *const u8,
        ct_len: usize,
        out_buf: *mut u8,
        out_cap: usize,
        out_len: *mut usize,
    ) -> i32;
    fn halo_sec_hmac_sha256(
        key: *const u8,
        key_len: usize,
        data: *const u8,
        data_len: usize,
        out32: *mut u8,
    ) -> i32;
    fn halo_sec_consttime_eq(a: *const u8, b: *const u8, len: usize) -> i32;
    fn getuid() -> u32;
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

static VAULT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn vault_lock() -> &'static Mutex<()> {
    VAULT_LOCK.get_or_init(|| Mutex::new(()))
}

fn default_vault_path() -> PathBuf {
    workspace_fs::home_dir()
        .join("Library")
        .join("Application Support")
        .join("me.evanlong.halo")
        .join(".vault")
}

fn current_uid_tag() -> u32 {
    #[cfg(target_os = "macos")]
    {
        unsafe { getuid() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

fn derive_vault_keys(device_fingerprint: &str, uid: u32) -> ([u8; 32], [u8; 32]) {
    let fp = device_fingerprint.trim().to_lowercase();
    let mut enc_hasher = Sha256::new();
    enc_hasher.update(b"halo:vault:enc:v1:");
    enc_hasher.update(fp.as_bytes());
    enc_hasher.update(b":");
    enc_hasher.update(uid.to_le_bytes());
    let enc_key: [u8; 32] = enc_hasher.finalize().into();

    let mut mac_hasher = Sha256::new();
    mac_hasher.update(b"halo:vault:mac:v1:");
    mac_hasher.update(fp.as_bytes());
    mac_hasher.update(b":");
    mac_hasher.update(uid.to_le_bytes());
    let mac_key: [u8; 32] = mac_hasher.finalize().into();

    (enc_key, mac_key)
}

#[cfg(target_os = "macos")]
fn seal_vault_bytes(
    plaintext: &[u8],
    enc_key: &[u8; 32],
    mac_key: &[u8; 32],
) -> Result<Vec<u8>, String> {
    let mut iv = [0u8; VAULT_IV_LEN];
    if unsafe { halo_sec_random_bytes(iv.as_mut_ptr(), iv.len()) } != 1 {
        return Err("Failed to generate random IV for vault".into());
    }
    let mut ct = vec![0u8; plaintext.len() + 32];
    let mut ct_len: usize = 0;
    let rc = unsafe {
        halo_sec_aes256_cbc_encrypt(
            enc_key.as_ptr(),
            iv.as_ptr(),
            plaintext.as_ptr(),
            plaintext.len(),
            ct.as_mut_ptr(),
            ct.len(),
            &raw mut ct_len,
        )
    };
    if rc != 1 || ct_len == 0 || ct_len > ct.len() {
        return Err("Vault AES-256 encryption failed".into());
    }
    ct.truncate(ct_len);

    // Encrypt-then-MAC: HMAC-SHA256 over magic || iv || ciphertext
    let mut body = Vec::with_capacity(VAULT_MAGIC.len() + VAULT_IV_LEN + ct.len() + VAULT_TAG_LEN);
    body.extend_from_slice(VAULT_MAGIC);
    body.extend_from_slice(&iv);
    body.extend_from_slice(&ct);

    let mut tag = [0u8; VAULT_TAG_LEN];
    if unsafe {
        halo_sec_hmac_sha256(
            mac_key.as_ptr(),
            mac_key.len(),
            body.as_ptr(),
            body.len(),
            tag.as_mut_ptr(),
        )
    } != 1
    {
        return Err("Vault HMAC-SHA256 failed".into());
    }
    body.extend_from_slice(&tag);
    Ok(body)
}

#[cfg(target_os = "macos")]
fn open_vault_bytes(
    blob: &[u8],
    enc_key: &[u8; 32],
    mac_key: &[u8; 32],
) -> Option<Vec<u8>> {
    let min_len = VAULT_MAGIC.len() + VAULT_IV_LEN + 16 + VAULT_TAG_LEN;
    if blob.len() < min_len || blob.len() > VAULT_MAX_FILE_BYTES {
        return None;
    }
    if &blob[..VAULT_MAGIC.len()] != VAULT_MAGIC {
        return None;
    }
    let body_end = blob.len() - VAULT_TAG_LEN;
    let body = &blob[..body_end];
    let provided_tag = &blob[body_end..];

    let mut expected_tag = [0u8; VAULT_TAG_LEN];
    if unsafe {
        halo_sec_hmac_sha256(
            mac_key.as_ptr(),
            mac_key.len(),
            body.as_ptr(),
            body.len(),
            expected_tag.as_mut_ptr(),
        )
    } != 1
    {
        return None;
    }
    if unsafe { halo_sec_consttime_eq(expected_tag.as_ptr(), provided_tag.as_ptr(), VAULT_TAG_LEN) }
        != 1
    {
        return None;
    }

    let iv = &body[VAULT_MAGIC.len()..VAULT_MAGIC.len() + VAULT_IV_LEN];
    let ct = &body[VAULT_MAGIC.len() + VAULT_IV_LEN..];
    if ct.is_empty() || ct.len() % 16 != 0 {
        return None;
    }

    let mut pt = vec![0u8; ct.len() + 16];
    let mut pt_len: usize = 0;
    let rc = unsafe {
        halo_sec_aes256_cbc_decrypt(
            enc_key.as_ptr(),
            iv.as_ptr(),
            ct.as_ptr(),
            ct.len(),
            pt.as_mut_ptr(),
            pt.len(),
            &raw mut pt_len,
        )
    };
    if rc != 1 || pt_len > pt.len() {
        return None;
    }
    pt.truncate(pt_len);
    Some(pt)
}

#[cfg(target_os = "macos")]
fn read_vault_map(
    path: &Path,
    enc_key: &[u8; 32],
    mac_key: &[u8; 32],
) -> BTreeMap<String, String> {
    let Ok(blob) = std::fs::read(path) else {
        return BTreeMap::new();
    };
    let Some(pt) = open_vault_bytes(&blob, enc_key, mac_key) else {
        return BTreeMap::new();
    };
    serde_json::from_slice::<BTreeMap<String, String>>(&pt).unwrap_or_default()
}

#[cfg(target_os = "macos")]
fn write_vault_map(
    path: &Path,
    enc_key: &[u8; 32],
    mac_key: &[u8; 32],
    map: &BTreeMap<String, String>,
) -> Result<(), String> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create vault directory: {e}"))?;
    }
    let pt = serde_json::to_vec(map).map_err(|e| format!("Vault serialize failed: {e}"))?;
    let sealed = seal_vault_bytes(&pt, enc_key, mac_key)?;

    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(
        ".vault.tmp.{}.{}",
        std::process::id(),
        nonce
    );
    let tmp_path = path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(tmp_name);

    {
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .mode(0o600)
            .open(&tmp_path)
            .map_err(|e| format!("Failed to open temp vault file: {e}"))?;
        let _ = f.set_permissions(std::fs::Permissions::from_mode(0o600));
        f.write_all(&sealed)
            .map_err(|e| format!("Failed to write vault file: {e}"))?;
        let _ = f.sync_all();
    }

    std::fs::rename(&tmp_path, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("Failed to commit vault file: {e}")
    })?;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    Ok(())
}

#[cfg(target_os = "macos")]
fn vault_set_at(
    path: &Path,
    enc_key: &[u8; 32],
    mac_key: &[u8; 32],
    account: &str,
    value: &str,
) -> Result<(), String> {
    let _guard = vault_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut map = read_vault_map(path, enc_key, mac_key);
    map.insert(account.to_string(), value.to_string());
    write_vault_map(path, enc_key, mac_key, &map)
}

#[cfg(target_os = "macos")]
fn vault_get_at(
    path: &Path,
    enc_key: &[u8; 32],
    mac_key: &[u8; 32],
    account: &str,
) -> Option<String> {
    let _guard = vault_lock().lock().unwrap_or_else(|e| e.into_inner());
    let map = read_vault_map(path, enc_key, mac_key);
    map.get(account).cloned()
}

#[cfg(target_os = "macos")]
fn vault_delete_at(
    path: &Path,
    enc_key: &[u8; 32],
    mac_key: &[u8; 32],
    account: &str,
) -> Result<(), String> {
    let _guard = vault_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut map = read_vault_map(path, enc_key, mac_key);
    if map.remove(account).is_some() {
        write_vault_map(path, enc_key, mac_key, &map)?;
    }
    Ok(())
}

/// Stores a credential in Halo's hardware-bound encrypted local vault (`0600`, AES-256-CBC +
/// HMAC-SHA256 derived from this Mac's IOKit UUID/serial + UID). Avoids macOS legacy login
/// Keychain ACL password prompts on self-signed / OTA-updated builds.
pub fn keychain_set(account: &str, value: &str) -> Result<(), String> {
    if account.trim().is_empty() || account.len() > 128 {
        return Err("Invalid keychain account".into());
    }
    #[cfg(target_os = "macos")]
    {
        let id = device_identity();
        let (enc_key, mac_key) = derive_vault_keys(&id.device_fingerprint, current_uid_tag());
        let path = default_vault_path();
        vault_set_at(&path, &enc_key, &mac_key, account, value)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (account, value);
        Err("Vault unavailable on this platform".into())
    }
}

pub fn keychain_get(account: &str) -> Result<Option<String>, String> {
    if account.trim().is_empty() || account.len() > 128 {
        return Err("Invalid keychain account".into());
    }
    #[cfg(target_os = "macos")]
    {
        let id = device_identity();
        let (enc_key, mac_key) = derive_vault_keys(&id.device_fingerprint, current_uid_tag());
        let path = default_vault_path();
        Ok(vault_get_at(&path, &enc_key, &mac_key, account))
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
        let id = device_identity();
        let (enc_key, mac_key) = derive_vault_keys(&id.device_fingerprint, current_uid_tag());
        let path = default_vault_path();
        vault_delete_at(&path, &enc_key, &mac_key, account)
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

    #[cfg(target_os = "macos")]
    #[test]
    fn hardware_bound_vault_encrypts_authenticates_and_rejects_tamper_or_foreign_device() {
        use std::os::unix::fs::PermissionsExt;

        let tmp_dir = std::env::temp_dir().join(format!(
            "halo-vault-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let vault_path = tmp_dir.join(".vault");
        let _ = std::fs::remove_dir_all(&tmp_dir);

        let (enc_a, mac_a) = derive_vault_keys(&"a".repeat(64), 501);
        let (enc_b, mac_b) = derive_vault_keys(&"b".repeat(64), 501);

        // 1. Round-trip multi-account storage (beta_session + clock_hwm)
        let secret_token = "halo_beta_token_super_secret_987654321";
        vault_set_at(&vault_path, &enc_a, &mac_a, "beta_session", secret_token).unwrap();
        vault_set_at(&vault_path, &enc_a, &mac_a, "clock_hwm", "1797702000").unwrap();

        assert_eq!(
            vault_get_at(&vault_path, &enc_a, &mac_a, "beta_session").as_deref(),
            Some(secret_token)
        );
        assert_eq!(
            vault_get_at(&vault_path, &enc_a, &mac_a, "clock_hwm").as_deref(),
            Some("1797702000")
        );

        // 2. On-disk file is owner-only (0600) and never stores plaintext
        let meta = std::fs::metadata(&vault_path).unwrap();
        assert_eq!(meta.permissions().mode() & 0o777, 0o600);
        let raw_bytes = std::fs::read(&vault_path).unwrap();
        assert!(raw_bytes.starts_with(VAULT_MAGIC));
        assert!(
            !raw_bytes.windows(secret_token.len()).any(|w| w == secret_token.as_bytes()),
            "vault file must not contain plaintext token"
        );

        // 3. Copied to another Mac (different hardware fingerprint) -> rejected cleanly
        assert_eq!(vault_get_at(&vault_path, &enc_b, &mac_b, "beta_session"), None);

        // 4. Delete single account preserves sibling accounts
        vault_delete_at(&vault_path, &enc_a, &mac_a, "beta_session").unwrap();
        assert_eq!(vault_get_at(&vault_path, &enc_a, &mac_a, "beta_session"), None);
        assert_eq!(
            vault_get_at(&vault_path, &enc_a, &mac_a, "clock_hwm").as_deref(),
            Some("1797702000")
        );

        // 5. Any single-bit tamper in ciphertext or MAC tag -> rejected cleanly
        let mut corrupted = std::fs::read(&vault_path).unwrap();
        let mid = corrupted.len() / 2;
        corrupted[mid] ^= 0x01;
        std::fs::write(&vault_path, &corrupted).unwrap();
        assert_eq!(vault_get_at(&vault_path, &enc_a, &mac_a, "clock_hwm"), None);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
