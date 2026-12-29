export interface StreamMicPollResult {
  active: boolean;
  level: number;
  gateOpen?: boolean;
  bargeIn?: boolean;
  speaking?: boolean;
  ttsInFlight?: boolean;
  bufferedMs?: number;
  chunks: string[];
}

export interface VoicePresetOption {
  id: string;
  label: string;
  note: string;
}

export interface VoiceModelState {
  id: string;
  name: string;
  status: "not_downloaded" | "downloading" | "ready" | "error";
  downloadedBytes: number;
  totalBytes: number;
  progress: number;
  speedBytesPerSec: number;
  sourceLabel: string;
  currentFile: string;
  error: string | null;
}

export type LocalModelId = "asr_fast" | "asr" | "tts";

export interface VoiceStatusResult {
  asrFast?: VoiceModelState;
  asr: VoiceModelState;
  tts: VoiceModelState;
  recording: boolean;
  speaking: boolean;
  voices: VoicePresetOption[];
}

export interface TranscribeResult {
  ok: boolean;
  text: string;
  engine?: string;
}

export type VoiceHotkeyTarget = "ptt" | "live_toggle" | "window_toggle" | "stop_back";

export interface PttHotkeyConfig {
  mode: "single_modifier" | "modifier_combo" | "key_combo";
  keyCode: number;
  modifiers: number;
  label: string;
}

export interface PttEvent {
  event:
    | "pressed"
    | "released"
    | "live_toggle"
    | "window_toggle"
    | "stop_back"
    | "captured"
    | "capture_cancelled"
    | "ready";
  target?: VoiceHotkeyTarget;
  timestampMs?: number;
  durationMs?: number;
  active?: boolean;
  spec?: PttHotkeyConfig;
}

export interface PttPollResult {
  active: boolean;
  tapMode?: "hid_active" | "session_active" | "session_listen_only";
  events: PttEvent[];
}

export type SfxName =
  | "send"
  | "back"
  | "confirm"
  | "click"
  | "key"
  | "point"
  | "ptt_start"
  | "ptt_stop"
  | "call_start"
  | "call_end"
  | "done"
  | "stop"
  | "error";
