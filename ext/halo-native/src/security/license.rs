use std::time::{SystemTime, UNIX_EPOCH};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use super::integrity::{device_identity, unmask_license_pubkey, VerifiedLicenseResult};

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
    _now_sec: u64,
    _clock_hwm_sec: Option<u64>,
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
    let pubkey = unmask_license_pubkey();
    verify_license_with_pubkey(
        canonical,
        signature_b64,
        &id.device_fingerprint,
        &pubkey,
        now,
        None,
    )
}
