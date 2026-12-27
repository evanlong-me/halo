import type { LocalRealtimeMode } from "./state";

export interface LocalLiveCallbacks {
  onUserUtterance: (text: string) => void;
  onUserSpeechStart?: () => void;
  onBargeIn?: (reason?: "speech_barge_in" | "user_speech_start" | "ptt_press") => void;
  onPttIdleWithoutTurn?: (reason: "short_audio" | "cancelled" | "noise_or_empty" | "asr_error") => void;
  onSystemNote?: (title: string, detail?: string, ok?: boolean) => void;
  onAbnormalDisconnect?: (reason: string, detail?: string) => void;
  onSessionStopped?: () => void;
}


export interface LocalLiveSessionState {
  id: number;
  mode: LocalRealtimeMode;
  pttReturnToLive: boolean;
  stopped: boolean;
  callbacks: LocalLiveCallbacks;
  pttHolding: boolean;
  pttChunks: Uint8Array[];
  transcribing: boolean;
  userSpeaking: boolean;
  hasPendingAsr: boolean;
  clearPendingIncomplete: () => void;
  onMuteChanged: (muted: boolean) => void;
  beginPttPress: () => void;
  commitPttRelease: () => Promise<void>;
  cancelPttTurn: () => void;
}


export type LiveCursorPhase =
  | "connecting"
  | "listening"
  | "paused"
  | "hearing"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "muted"
  | "ptt_hold"
  | "ptt_standby";
