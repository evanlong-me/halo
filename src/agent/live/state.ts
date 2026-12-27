import { signal } from "nsh";
import type { LocalLiveCallbacks, LocalLiveSessionState } from "./types";

export type LocalRealtimeMode = "live" | "ptt";

export const realtimeLiveConnecting = signal(false);
export const realtimeLiveActive = signal(false);
export const realtimeSessionMode = signal<"idle" | "live" | "ptt">("idle");
export const realtimePttHolding = signal(false);
export const realtimePttStandby = signal(false);
export const realtimeLiveStatus = signal<string>("未连接");
export const realtimeLiveMuted = signal(false);
export const realtimeLivePausedInfo = signal<{
  statusLabel: string;
  cursorLabel: string;
  remainingSteps: string[];
} | null>(null);


export const liveCtx = {
  globalTurnSeq: 100,
  latestSpeakerActive: false,
  latestTtsInFlight: false,
  latestBufferedMs: 0,
  sessionSeq: 0,
  activeSession: null as LocalLiveSessionState | null,
  pendingPttCommitAfterConnect: false,
  pendingPttCancelDuringConnect: false,
  stopLocalLiveInFlight: null as Promise<void> | null,
};
