use std::time::{SystemTime, UNIX_EPOCH};
use super::*;
use super::integrity::*;
use super::keychain::*;
use super::license::*;

#[cfg(test)]
mod tests {
    use base64::Engine as _;
    use std::time::{SystemTime, UNIX_EPOCH};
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
    fn verify_license_checks_signature_and_hardware_lock_without_offline_expiry() {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let pk = sk.verifying_key().to_bytes();
        let fp_a = "a".repeat(64);
        let fp_b = "b".repeat(64);
        let now = 1_765_900_000u64;
        let canonical = format!("v1|12|5|al***@example.com|{fp_a}|{}|{}|nonce1", now - 60, now + 3600);
        let sig = sk.sign(canonical.as_bytes());
        let sig_b64 = base64::engine::general_purpose::STANDARD.encode(sig.to_bytes());

        // Valid on matching device
        let ok = verify_license_with_pubkey(&canonical, &sig_b64, &fp_a, &pk, now, None);
        assert!(ok.valid, "expected valid license: {:?}", ok);
        assert_eq!(ok.member_id, Some(12));
        assert_eq!(ok.position, Some(5));

        // Remains valid offline indefinitely on the bound device (no offline grace expiry)
        let later = verify_license_with_pubkey(&canonical, &sig_b64, &fp_a, &pk, now + 365 * 86400, None);
        assert!(later.valid, "expected bound license to remain valid offline: {:?}", later);

        // Rejected on another machine
        let wrong_hw = verify_license_with_pubkey(&canonical, &sig_b64, &fp_b, &pk, now, None);
        assert!(!wrong_hw.valid);
        assert_eq!(wrong_hw.reason, "device_mismatch");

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
