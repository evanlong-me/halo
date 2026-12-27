import { batchCursorUpdates, clearCursorActivity, CURSOR_PRIORITY, invalidateCursorSyncCache, setCursorActivity } from "../cursor/status";
import { registerLiveCursorOwnerCheck } from "../voice";
import { liveCtx, realtimeLiveActive, realtimeLiveConnecting, realtimeLiveMuted, realtimeLivePausedInfo, realtimePttHolding, realtimePttStandby, realtimeSessionMode } from "./state";
import type { LiveCursorPhase } from "./types";

export type { LiveCursorPhase };

export function resetLiveCursorStateCache(): void {
  invalidateCursorSyncCache();
}

export function isRealtimeActivelyBusy(): boolean {
  if (realtimeLiveConnecting()) return true;
  if (!realtimeLiveActive()) return false;
  if (realtimeSessionMode() === "live") return true;
  return (
    realtimePttHolding() ||
    liveCtx.latestSpeakerActive ||
    Boolean(liveCtx.activeSession?.transcribing)
  );
}

/**
 * Returns true while the user is actively speaking (VAD gate open), holding PTT, or an ASR
 * transcription chunk is still in flight — used by the pre-action commit gate to avoid firing
 * a GUI click during the exact millisecond the user says "stop" or corrects the target.
 */
export function isUserCurrentlySpeakingOrTranscribing(): boolean {
  const cur = liveCtx.activeSession;
  if (!cur || cur.stopped) return false;
  return cur.userSpeaking || cur.pttHolding || cur.transcribing || cur.hasPendingAsr;
}

/**
 * Returns true ONLY when an ASR transcription chunk is actively in flight or queued (i.e. the
 * user just finished saying something that could be "stop!" / a target correction), without
 * blocking desktop actions while the user is casually chatting mid-sentence.
 */
export function isAsrTranscribingOrQueued(): boolean {
  const cur = liveCtx.activeSession;
  if (!cur || cur.stopped) return false;
  return cur.transcribing || cur.hasPendingAsr;
}

export function isLocalUserSpeaking(): boolean {
  const cur = liveCtx.activeSession;
  if (!cur || cur.stopped) return false;
  return cur.userSpeaking || cur.pttHolding;
}

registerLiveCursorOwnerCheck(() => isRealtimeActivelyBusy());

export interface LiveCursorPayload {
  cmd: "mode" | "hide";
  mode?: "live" | "waveform" | "spinner";
  follow?: boolean;
  forceFollow?: boolean;
  level?: number;
  label?: string;
  badge?: string;
}

/**
 * Pure builder for full-duplex virtual cursor visual commands.
 * Guarantees that whenever the mouse is NOT actively operating desktop UI (listening, hearing,
 * transcribing, speaking, muted, or non-spatial thinking), `follow: true` + `forceFollow: true`
 * are set so NO simulated pointer appears—only the clean minimalist status copy right beside the
 * user's real mouse, using animated three-dot ellipsis (`…`) as the sole in-progress indicator.
 */
export function buildLiveCursorPayload(
  phase: LiveCursorPhase,
  opts?: { label?: string; level?: number; keepDetached?: boolean; badge?: string },
): LiveCursorPayload {
  const label =
    opts?.label ??
    (phase === "connecting"
      ? "准备本地语音…"
      : phase === "listening"
        ? "实时聆听中…"
        : phase === "paused"
          ? realtimeLivePausedInfo()?.cursorLabel || "已暂停 · 说「继续」恢复"
          : phase === "hearing"
          ? "正在听你说…"
          : phase === "transcribing"
            ? "听写识别中…"
            : phase === "thinking"
              ? "思考中…"
              : phase === "speaking"
                ? "正在说话…"
                : phase === "muted"
                  ? "通话已静音"
                  : phase === "ptt_hold"
                    ? "按住聆听中…"
                    : "");

  if (phase === "ptt_standby") {
    return { cmd: "hide" };
  }

  const badge = opts?.badge;

  return {
    cmd: "mode",
    mode: "live",
    follow: true,
    forceFollow: true,
    label,
    ...(badge !== undefined ? { badge } : {}),
  };
}

/**
 * Synchronizes the unified single-line virtual cursor coordinator with the current
 * full-duplex realtime voice phase. Active background/concurrent tasks automatically
 * compose into a single line with a compact `+N` badge instead of clobbering each other.
 */
export function syncLiveCursorState(
  phase: LiveCursorPhase,
  opts?: { label?: string; level?: number; force?: boolean; keepDetached?: boolean },
): void {
  if (phase === "ptt_standby") {
    clearCursorActivity("live_voice", { force: opts?.force });
    return;
  }
  const payload = buildLiveCursorPayload(phase, opts);
  const isPassive = phase === "listening" || phase === "muted" || phase === "paused";
  setCursorActivity(
    {
      id: "live_voice",
      label: payload.label ?? "",
      mode: payload.mode ?? "live",
      priority: isPassive ? CURSOR_PRIORITY.PASSIVE_LIVE : CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: Boolean(opts?.keepDetached),
      level: payload.level,
      isWork: !isPassive,
    },
    { force: opts?.force },
  );
}
