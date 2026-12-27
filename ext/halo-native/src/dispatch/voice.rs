use crate::{audio_native, ptt_daemon, sfx_daemon};
use crate::voice as voice_mod;
use super::*;

pub(super) fn try_dispatch(action: &str, payload: &str) -> Option<Result<String, String>> {
    if !matches!(action, "voice_status" | "voice_download" | "voice_cancel_download" | "voice_delete_model" | "voice_prewarm" | "voice_transcribe_pcm" | "voice_tts_enqueue" | "voice_speak" | "voice_stop_speak" | "voice_stream_start" | "voice_stream_poll" | "voice_stream_set_muted" | "voice_stream_set_barge_in_enabled" | "voice_stream_stop" | "ptt_start" | "ptt_poll" | "ptt_capture_start" | "ptt_capture_cancel" | "sfx_play" | "sfx_set_enabled") { return None; }
    Some(dispatch_matched(action, payload))
}

fn dispatch_matched(action: &str, payload: &str) -> Result<String, String> {
    match action {
        "voice_status" => to_json(&voice_mod::get_status()),
        "voice_download" => {
            let args: voice_mod::VoiceModelArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&voice_mod::start_download(&args.model)?)
        }
        "voice_cancel_download" => {
            let args: voice_mod::VoiceModelArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&voice_mod::cancel_download(&args.model)?)
        }
        "voice_delete_model" => {
            let args: voice_mod::VoiceModelArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&voice_mod::delete_model(&args.model)?)
        }
        "voice_prewarm" => {
            voice_mod::prewarm_voice_engines_async();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_transcribe_pcm" => {
            let args: VoiceTranscribePcmArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            to_json(&voice_mod::transcribe_pcm_base64(
                &args.base64_pcm,
                args.sample_rate.unwrap_or(16_000),
                args.engine.as_deref(),
            )?)
        }
        "voice_tts_enqueue" => {
            let args: VoiceTtsEnqueueArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let accepted = voice_mod::tts_stream_enqueue(
                args.turn_gen,
                &args.text,
                args.voice.as_deref(),
                args.instruct.as_deref(),
            )?;
            Ok(format!(r#"{{"ok":true,"accepted":{accepted}}}"#))
        }
        "voice_speak" => {
            let args: voice_mod::VoiceSpeakArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            voice_mod::speak(
                &args.text,
                args.voice.as_deref(),
                args.instruct.as_deref(),
                args.allow_system_fallback.unwrap_or(false),
            )?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stop_speak" => {
            voice_mod::stop_speaking();
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_start" => {
            let args: StreamMicArgs = parse_or_default(payload)?;
            audio_native::stream_mic_start(args.sample_rate.unwrap_or(16_000))?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_poll" => to_json(&audio_native::stream_mic_poll()),
        "voice_stream_set_muted" => {
            let args: StreamMicMuteArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            audio_native::stream_mic_set_muted(args.muted);
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_set_barge_in_enabled" => {
            let args: StreamMicBargeInArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            audio_native::stream_mic_set_barge_in_enabled(args.enabled);
            Ok(r#"{"ok":true}"#.to_string())
        }
        "voice_stream_stop" => {
            audio_native::stream_mic_stop()?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "ptt_start" => {
            let args: PttStartArgs = parse_or_default(payload)?;
            to_json(&ptt_daemon::start(
                args.config,
                args.ptt_enabled,
                args.live_toggle_config,
                args.live_toggle_enabled,
                args.window_toggle_config,
                args.window_toggle_enabled,
                args.stop_back_config,
                args.stop_back_enabled,
            )?)
        }
        "ptt_poll" => to_json(&ptt_daemon::poll()),
        "ptt_capture_start" => {
            let args: PttCaptureArgs = parse_or_default(payload)?;
            let ok = ptt_daemon::begin_capture(args.target)?;
            to_json(&serde_json::json!({ "ok": ok }))
        }
        "ptt_capture_cancel" => {
            ptt_daemon::cancel_capture()?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "sfx_play" => {
            let args: SfxPlayArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            sfx_daemon::play(&args.sound)?;
            Ok(r#"{"ok":true}"#.to_string())
        }
        "sfx_set_enabled" => {
            let args: SfxToggleArgs =
                serde_json::from_str(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            sfx_daemon::set_enabled(args.enabled);
            Ok(r#"{"ok":true}"#.to_string())
        }
        _ => Err(format!("Unknown MacBridge action: {action}")),
    }
}
