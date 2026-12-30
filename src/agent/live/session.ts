import { Native } from "../../native";
import { batchCursorUpdates, clearCursorActivity } from "../cursor/status";
import { isLocalVoiceReady, refreshVoiceStatus } from "../voice";
import {
  cancelAllActiveSpeechSchedulers,
  concatBytes,
} from "./audio-telemetry";
import { resetLiveCursorStateCache, syncLiveCursorState } from "./cursor-state";
import {
  createLiveAsrDrainer,
  createLiveAudioBuffers,
  runLiveAudioPoller,
} from "./session-poller";
import {
  liveCtx,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLivePausedInfo,
  realtimeLiveStatus,
  realtimePttHolding,
  realtimePttStandby,
  realtimeSessionMode,
  type LocalRealtimeMode,
} from "./state";
import type { LocalLiveCallbacks, LocalLiveSessionState } from "./types";

export function interruptLocalSpeech(): void {
  liveCtx.latestSpeakerActive = false;
  liveCtx.latestTtsInFlight = false;
  liveCtx.latestBufferedMs = 0;
  cancelAllActiveSpeechSchedulers();
  void Native.voiceStopSpeak().catch(() => undefined);
}

export function toggleLocalLiveMute(): boolean {
  const next = !realtimeLiveMuted();
  realtimeLiveMuted.set(next);
  void Native.voiceStreamSetMuted(next).catch(() => undefined);
  if (realtimeLiveActive() && liveCtx.activeSession && !liveCtx.activeSession.stopped) {
    liveCtx.activeSession.onMuteChanged(next);
  }
  return next;
}

export function beginLocalPttPress(): void {
  if (liveCtx.activeSession && !liveCtx.activeSession.stopped) {
    liveCtx.activeSession.beginPttPress();
    return;
  }
  if (realtimeLiveConnecting()) {
    liveCtx.pendingPttCancelDuringConnect = false;
    liveCtx.pendingPttCommitAfterConnect = false;
    realtimePttHolding.set(true);
  }
}

export async function commitLocalPttRelease(): Promise<void> {
  if (liveCtx.activeSession && !liveCtx.activeSession.stopped) {
    await liveCtx.activeSession.commitPttRelease();
    return;
  }
  if (realtimeLiveConnecting()) {
    liveCtx.pendingPttCommitAfterConnect = true;
    realtimePttHolding.set(false);
  }
}

export function cancelLocalPttTurn(): void {
  if (liveCtx.activeSession && !liveCtx.activeSession.stopped) {
    liveCtx.activeSession.cancelPttTurn();
    return;
  }
  if (realtimeLiveConnecting()) {
    liveCtx.pendingPttCancelDuringConnect = true;
    liveCtx.pendingPttCommitAfterConnect = false;
    realtimePttHolding.set(false);
  }
}

export async function stopLocalLiveSession(): Promise<void> {
  liveCtx.pendingPttCommitAfterConnect = false;
  liveCtx.pendingPttCancelDuringConnect = false;
  const cur = liveCtx.activeSession;
  liveCtx.activeSession = null;

  // Tear down live session state and ALL session-owned cursor slots atomically inside a single
  // cursor batch — clearing `live_voice` BEFORE `onSessionStopped` runs — so closing mid-tool
  // (e.g. Halo calling `end_voice_session`) emits ONE clean `hide` instead of flashing a stale
  // `mode` IPC right before `hide`.
  batchCursorUpdates(
    () => {
      realtimeLiveConnecting.set(false);
      realtimeLiveActive.set(false);
      realtimeSessionMode.set("idle");
      realtimePttHolding.set(false);
      realtimePttStandby.set(false);
      realtimeLiveMuted.set(false);
      realtimeLivePausedInfo.set(null);
      realtimeLiveStatus.set("未连接");
      liveCtx.latestSpeakerActive = false;
      liveCtx.latestTtsInFlight = false;
      liveCtx.latestBufferedMs = 0;
      cancelAllActiveSpeechSchedulers();
      clearCursorActivity("live_voice", { force: true });
      if (cur) {
        cur.stopped = true;
        cur.clearPendingIncomplete();
        cur.callbacks.onSessionStopped?.();
      }
      resetLiveCursorStateCache();
    },
    { force: true },
  );

  if (liveCtx.stopLocalLiveInFlight) {
    await liveCtx.stopLocalLiveInFlight;
    return;
  }

  const teardown = (async () => {
    await Native.voiceStopSpeak().catch(() => undefined);
    await Native.voiceStreamStop().catch(() => undefined);
    await Native.stopCaptureStream().catch(() => undefined);
  })();
  liveCtx.stopLocalLiveInFlight = teardown;
  try {
    await teardown;
  } finally {
    if (liveCtx.stopLocalLiveInFlight === teardown) {
      liveCtx.stopLocalLiveInFlight = null;
    }
  }
}

export async function startLocalLiveSession(params: {
  interactionMode: LocalRealtimeMode;
  callbacks: LocalLiveCallbacks;
  isAssistantBusy: () => boolean;
  isExecutingTools?: () => boolean;
}): Promise<boolean> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLocalLiveSession();
  }

  realtimeLiveConnecting.set(true);
  realtimeSessionMode.set(params.interactionMode);
  realtimePttStandby.set(params.interactionMode === "ptt");
  realtimePttHolding.set(params.interactionMode === "ptt");
  realtimeLiveStatus.set("准备本地语音…");
  syncLiveCursorState("connecting", { force: true });
  liveCtx.latestSpeakerActive = false;
  liveCtx.latestTtsInFlight = false;
  liveCtx.latestBufferedMs = 0;
  liveCtx.pendingPttCommitAfterConnect = false;
  liveCtx.pendingPttCancelDuringConnect = false;

  if (!isLocalVoiceReady()) {
    await refreshVoiceStatus();
  }
  if (!isLocalVoiceReady()) {
    realtimeLiveConnecting.set(false);
    realtimeSessionMode.set("idle");
    realtimePttHolding.set(false);
    realtimePttStandby.set(false);
    realtimeLiveStatus.set("未下载语音包");
    clearCursorActivity("live_voice", { force: true });
    params.callbacks.onSystemNote?.(
      "请先下载离线语音包",
      "前往「软件设置 → 语音」下载「语音识别」和「语音播报」即可开启实时语音。",
      false,
    );
    return false;
  }

  const sessionId = ++liveCtx.sessionSeq;
  const buf = createLiveAudioBuffers();

  const clearPendingIncomplete = () => {
    buf.pendingIncompleteText = "";
    if (buf.pendingIncompleteTimer) {
      clearTimeout(buf.pendingIncompleteTimer);
      buf.pendingIncompleteTimer = null;
    }
  };

  const flushPendingIncomplete = () => {
    if (buf.pendingIncompleteTimer) {
      clearTimeout(buf.pendingIncompleteTimer);
      buf.pendingIncompleteTimer = null;
    }
    const text = buf.pendingIncompleteText.trim();
    buf.pendingIncompleteText = "";
    if (!text || state.stopped || liveCtx.activeSession?.id !== sessionId) return;
    state.callbacks.onUserUtterance(text);
  };

  const restoreIdleStatusAndCursor = () => {
    const toolsRunning = Boolean(params.isExecutingTools?.());
    if (realtimeLiveMuted()) {
      realtimeLiveStatus.set("已静音");
      if (!toolsRunning) syncLiveCursorState("muted");
      return;
    }
    if (liveCtx.latestSpeakerActive) {
      realtimeLiveStatus.set("说话中…");
      if (!toolsRunning) syncLiveCursorState("speaking");
      return;
    }
    if (params.isAssistantBusy()) {
      if (!toolsRunning) syncLiveCursorState("thinking");
      return;
    }
    if (state.mode === "ptt" && !state.pttHolding) {
      realtimeLiveStatus.set("松手待命");
      if (!toolsRunning) syncLiveCursorState("ptt_standby");
    } else {
      const paused = realtimeLivePausedInfo();
      if (paused) {
        realtimeLiveStatus.set(paused.statusLabel);
        if (!toolsRunning) syncLiveCursorState("paused", { label: paused.cursorLabel });
      } else {
        realtimeLiveStatus.set("聆听中…");
        if (!toolsRunning) syncLiveCursorState("listening");
      }
    }
  };

  const state: LocalLiveSessionState = {
    id: sessionId,
    mode: params.interactionMode,
    pttReturnToLive: false,
    stopped: false,
    callbacks: params.callbacks,
    pttHolding: params.interactionMode === "ptt",
    pttChunks: [],
    transcribing: false,
    userSpeaking: false,
    hasPendingAsr: false,
    clearPendingIncomplete,
    onMuteChanged: (muted) => {
      if (muted) {
        buf.liveSpeechChunks = [];
        buf.liveSpeechBytes = 0;
        buf.preRoll.length = 0;
        buf.preRollBytes = 0;
        buf.prevGateOpen = false;
        state.userSpeaking = false;
        clearPendingIncomplete();
        realtimeLiveStatus.set("已静音");
        if (!params.isExecutingTools?.()) {
          syncLiveCursorState("muted");
        }
      } else {
        const paused = realtimeLivePausedInfo();
        if (paused) {
          realtimeLiveStatus.set(paused.statusLabel);
          if (!params.isExecutingTools?.()) {
            syncLiveCursorState("paused", { label: paused.cursorLabel });
          }
        } else {
          realtimeLiveStatus.set("聆听中…");
          if (!params.isExecutingTools?.()) {
            syncLiveCursorState("listening");
          }
        }
      }
    },
    beginPttPress: () => {
      if (state.stopped) return;
      state.pttReturnToLive = state.mode === "live" || state.pttReturnToLive;
      state.mode = "ptt";
      state.pttHolding = true;
      state.pttChunks = [];
      realtimeSessionMode.set("ptt");
      realtimePttStandby.set(false);
      realtimePttHolding.set(true);
      realtimeLiveStatus.set("正在听你说…");
      void Native.voiceStreamSetBargeInEnabled(false).catch(() => undefined);
      interruptLocalSpeech();
      state.callbacks.onBargeIn?.("ptt_press");
      syncLiveCursorState("ptt_hold", { force: true });
    },
    commitPttRelease: async () => {
      if (state.stopped || !state.pttHolding) return;
      state.pttHolding = false;
      realtimePttHolding.set(false);
      const returnToLive = state.pttReturnToLive;
      state.pttReturnToLive = false;
      if (returnToLive) {
        state.mode = "live";
        realtimeSessionMode.set("live");
        realtimePttStandby.set(false);
        void Native.voiceStreamSetBargeInEnabled(true).catch(() => undefined);
      } else {
        realtimePttStandby.set(true);
      }
      const chunks = state.pttChunks.splice(0, state.pttChunks.length);
      const pcm = concatBytes(chunks);
      if (pcm.byteLength < 5120) {
        restoreIdleStatusAndCursor();
        if (
          !returnToLive &&
          !state.stopped &&
          state.mode === "ptt" &&
          !state.pttHolding &&
          !state.hasPendingAsr &&
          !params.isAssistantBusy()
        ) {
          state.callbacks.onPttIdleWithoutTurn?.("short_audio");
        }
        return;
      }
      enqueueAsrPcm(pcm);
    },
    cancelPttTurn: () => {
      state.pttHolding = false;
      state.pttChunks = [];
      realtimePttHolding.set(false);
      const returnToLive = state.pttReturnToLive;
      state.pttReturnToLive = false;
      if (returnToLive) {
        state.mode = "live";
        realtimeSessionMode.set("live");
        realtimePttStandby.set(false);
        void Native.voiceStreamSetBargeInEnabled(true).catch(() => undefined);
      } else {
        realtimePttStandby.set(true);
      }
      restoreIdleStatusAndCursor();
      if (
        !returnToLive &&
        !state.stopped &&
        state.mode === "ptt" &&
        !state.pttHolding &&
        !state.hasPendingAsr &&
        !params.isAssistantBusy()
      ) {
        state.callbacks.onPttIdleWithoutTurn?.("cancelled");
      }
    },
  };

  liveCtx.activeSession = state;

  const enqueueAsrPcm = createLiveAsrDrainer({
    sessionId,
    state,
    buf,
    isAssistantBusy: params.isAssistantBusy,
    isExecutingTools: params.isExecutingTools,
    flushPendingIncomplete,
    restoreIdleStatusAndCursor,
  });

  try {
    void Native.voicePrewarm().catch(() => undefined);
    await Native.voiceStreamStart(16000);
    await Native.voiceStreamSetBargeInEnabled(params.interactionMode === "live").catch(
      () => undefined,
    );
    if (state.stopped || liveCtx.activeSession?.id !== sessionId) {
      await Native.voiceStreamStop().catch(() => undefined);
      return false;
    }

    realtimeLiveConnecting.set(false);
    realtimeLiveActive.set(true);
    realtimeLiveStatus.set("聆听中…");
    resetLiveCursorStateCache();
    syncLiveCursorState(params.interactionMode === "ptt" ? "ptt_hold" : "listening", {
      force: true,
    });

    if (params.interactionMode === "ptt") {
      if (liveCtx.pendingPttCancelDuringConnect) {
        liveCtx.pendingPttCancelDuringConnect = false;
        state.cancelPttTurn();
      } else if (liveCtx.pendingPttCommitAfterConnect) {
        liveCtx.pendingPttCommitAfterConnect = false;
        void state.commitPttRelease();
      }
    }

    runLiveAudioPoller({
      sessionId,
      state,
      buf,
      callbacks: params.callbacks,
      isAssistantBusy: params.isAssistantBusy,
      isExecutingTools: params.isExecutingTools,
      enqueueAsrPcm,
      restoreIdleStatusAndCursor,
      onInterruptSpeech: interruptLocalSpeech,
      onSessionExit: stopLocalLiveSession,
    });

    return true;
  } catch (err) {
    if (!state.stopped) {
      const detail = err instanceof Error ? err.message : String(err);
      params.callbacks.onSystemNote?.("本地语音启动失败", detail, false);
      params.callbacks.onAbnormalDisconnect?.("本地语音启动失败", detail);
    }
    if (liveCtx.activeSession?.id === sessionId) {
      await stopLocalLiveSession();
    }
    return false;
  }
}
