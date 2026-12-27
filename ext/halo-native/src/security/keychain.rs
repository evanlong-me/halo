use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use std::collections::BTreeMap;
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use sha2::{Digest, Sha256};
use crate::workspace_fs;
use super::integrity::*;

pub(super) static VAULT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

pub(super) fn vault_lock() -> &'static Mutex<()> {
    VAULT_LOCK.get_or_init(|| Mutex::new(()))
}

pub(super) fn default_vault_path() -> PathBuf {
    workspace_fs::home_dir()
        .join("Library")
        .join("Application Support")
        .join("me.evanlong.halo")
        .join(".vault")
}

pub(super) fn current_uid_tag() -> u32 {
    #[cfg(target_os = "macos")]
    {
        unsafe { getuid() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

pub(super) fn derive_vault_keys(device_fingerprint: &str, uid: u32) -> ([u8; 32], [u8; 32]) {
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
pub(super) fn seal_vault_bytes(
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
pub(super) fn open_vault_bytes(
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
pub(super) fn read_vault_map(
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
pub(super) fn write_vault_map(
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
pub(super) fn vault_set_at(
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
pub(super) fn vault_get_at(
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
pub(super) fn vault_delete_at(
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
