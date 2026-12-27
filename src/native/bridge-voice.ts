import { callBridge } from "./call-bridge";
import type {
  LocalModelId,
  PttHotkeyConfig,
  PttPollResult,
  SfxName,
  StreamMicPollResult,
  TranscribeResult,
  VoiceHotkeyTarget,
  VoiceStatusResult,
} from "./types/voice";

export const voiceBridge = {
  voiceStatus: () => callBridge<VoiceStatusResult>("voice_status"),
  voiceDownload: (model: LocalModelId) =>
    callBridge<VoiceStatusResult>("voice_download", { model }),
  voiceCancelDownload: (model: LocalModelId) =>
    callBridge<VoiceStatusResult>("voice_cancel_download", { model }),
  voiceDeleteModel: (model: LocalModelId) =>
    callBridge<VoiceStatusResult>("voice_delete_model", { model }),
  voicePrewarm: () => callBridge<{ ok: boolean }>("voice_prewarm"),
  voiceTranscribePcm: (
    base64Pcm: string,
    sampleRate = 16000,
    engine?: "auto" | "sensevoice" | "qwen",
  ) =>
    callBridge<TranscribeResult>("voice_transcribe_pcm", {
      base64Pcm,
      sampleRate,
      ...(engine ? { engine } : {}),
    }),
  voiceTtsEnqueue: (turnGen: number, text: string, voice?: string, instruct?: string) =>
    callBridge<{ ok: boolean; accepted?: boolean }>("voice_tts_enqueue", {
      turnGen,
      text,
      voice,
      instruct,
    }),
  voiceSpeak: (text: string, voice?: string, instruct?: string, allowSystemFallback = false) =>
    callBridge<{ ok: boolean }>("voice_speak", { text, voice, instruct, allowSystemFallback }),
  voiceStopSpeak: () => callBridge<{ ok: boolean }>("voice_stop_speak"),
  voiceStreamStart: (sampleRate = 16000) =>
    callBridge<{ ok: boolean }>("voice_stream_start", { sampleRate }),
  voiceStreamPoll: () => callBridge<StreamMicPollResult>("voice_stream_poll"),
  voiceStreamSetMuted: (muted: boolean) =>
    callBridge<{ ok: boolean }>("voice_stream_set_muted", { muted }),
  voiceStreamSetBargeInEnabled: (enabled: boolean) =>
    callBridge<{ ok: boolean }>("voice_stream_set_barge_in_enabled", { enabled }),
  voiceStreamStop: () => callBridge<{ ok: boolean }>("voice_stream_stop"),
  pttStart: (args?: {
    config?: PttHotkeyConfig;
    pttEnabled?: boolean;
    liveToggleConfig?: PttHotkeyConfig;
    liveToggleEnabled?: boolean;
    windowToggleConfig?: PttHotkeyConfig;
    windowToggleEnabled?: boolean;
    stopBackConfig?: PttHotkeyConfig;
    stopBackEnabled?: boolean;
  }) => callBridge<PttPollResult>("ptt_start", args ?? {}),
  pttPoll: () => callBridge<PttPollResult>("ptt_poll"),
  pttCaptureStart: (target: VoiceHotkeyTarget = "ptt") =>
    callBridge<{ ok: boolean }>("ptt_capture_start", { target }),
  pttCaptureCancel: () => callBridge<{ ok: boolean }>("ptt_capture_cancel"),
  sfxPlay: (sound: SfxName) => callBridge<{ ok: boolean }>("sfx_play", { sound }),
  sfxSetEnabled: (enabled: boolean) => callBridge<{ ok: boolean }>("sfx_set_enabled", { enabled }),
};
