mod integrity;
mod keychain;
mod license;
#[cfg(target_os = "macos")]
mod macos_native;

pub use integrity::{check_runtime_integrity, device_identity, harden_process_once, DeviceIdentity, RuntimeIntegrityReport, VerifiedLicenseResult};
pub use keychain::{keychain_delete, keychain_get, keychain_set};
pub use license::{verify_license, verify_license_with_pubkey};

#[cfg(test)]
mod tests;
