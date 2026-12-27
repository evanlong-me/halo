use crate::{network, oauth, security};
use super::*;

pub(super) fn try_dispatch(action: &str, payload: &str) -> Option<Result<String, String>> {
    if !matches!(action, "network_set_config" | "network_get_system_proxy" | "http_request_start" | "http_request_poll" | "http_request_abort" | "security_device_identity" | "security_runtime_integrity" | "security_verify_license" | "security_keychain_get" | "security_keychain_set" | "security_keychain_delete" | "oauth_pkce_generate" | "oauth_loopback_start" | "oauth_loopback_poll" | "oauth_loopback_cancel" | "oauth_read_codex_auth") { return None; }
    Some(dispatch_matched(action, payload))
}

fn dispatch_matched(action: &str, payload: &str) -> Result<String, String> {
    match action {
        "network_set_config" => {
            let args: network::NetworkConfig = parse_or_default(payload)?;
            to_json(&network::set_network_config(args))
        }
        "network_get_system_proxy" => network::get_system_proxy_json(),
        "http_request_start" => {
            let args: network::HttpRequestStartArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            network::http_request_start(args)
        }
        "http_request_poll" => {
            let args: network::HttpRequestPollArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            network::http_request_poll(args)
        }
        "http_request_abort" => {
            let args: network::HttpRequestAbortArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            network::http_request_abort(args.request_id);
            Ok(r#"{"ok":true}"#.to_string())
        }
        "security_device_identity" => to_json(&security::device_identity()),
        "security_runtime_integrity" => to_json(&security::check_runtime_integrity()),
        "security_verify_license" => {
            let args: VerifyLicenseArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&security::verify_license(&args.canonical, &args.signature))
        }
        "security_keychain_get" => {
            let args: KeychainAccountArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let val = security::keychain_get(&args.account)?;
            to_json(&serde_json::json!({ "value": val }))
        }
        "security_keychain_set" => {
            let args: KeychainSetArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            security::keychain_set(&args.account, &args.value)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "security_keychain_delete" => {
            let args: KeychainAccountArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            security::keychain_delete(&args.account)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "oauth_pkce_generate" => to_json(&oauth::generate_pkce_pair()),
        "oauth_loopback_start" => {
            let args: OAuthLoopbackStartArgs = parse_or_default(payload)?;
            to_json(&oauth::start_loopback(
                args.port.unwrap_or(1455),
                args.path.as_deref().unwrap_or("/auth/callback"),
                args.timeout_secs.unwrap_or(300),
            ))
        }
        "oauth_loopback_poll" => {
            let args: OAuthLoopbackPollArgs = parse_or_default(payload)?;
            to_json(&oauth::poll_loopback(args.session_id))
        }
        "oauth_loopback_cancel" => {
            oauth::cancel_loopback();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "oauth_read_codex_auth" => to_json(&oauth::read_codex_local_auth()),
        _ => Err(format!("Unknown MacBridge action: {action}")),
    }
}
