import { settings } from "../../llm/providers";
import { Native } from "../../native";
import { batchCursorUpdates, clearCursorActivity } from "../cursor/status";
import { logEvent } from "../system/logger";
import { isFastSenseVoiceReady, isLocalVoiceReady, refreshVoiceStatus, registerLiveCursorOwnerCheck, registerVoiceStopHook } from "../voice";
import { base64ToBytes, bytesToBase64, cancelAllActiveSpeechSchedulers, concatBytes, notifyActiveSpeechSchedulers } from "./audio-telemetry";
import { resetLiveCursorStateCache, syncLiveCursorState } from "./cursor-state";
import { isIncompleteTrailingUtterance, isLikelyNoiseTranscript } from "./interrupt";
import { liveCtx, realtimeLiveActive, realtimeLiveConnecting, realtimeLiveMuted, realtimeLivePausedInfo, realtimeLiveStatus, realtimePttHolding, realtimePttStandby, realtimeSessionMode, type LocalRealtimeMode } from "./state";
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
  // 300ms pre-roll ring @ 16kHz PCM16 (9600 bytes)
  const preRoll: Uint8Array[] = [];
  let preRollBytes = 0;
  const MAX_PREROLL_BYTES = 9600;
  // Progressive live utterance cap: 18 seconds @ 16kHz PCM16 (576,000 bytes) so marathon
  // monologues begin transcribing earlier instead of stalling 8-9s after stopping.
  const MAX_LIVE_UTTERANCE_BYTES = 576_000;
  let liveSpeechChunks: Uint8Array[] = [];
  let liveSpeechBytes = 0;
  let prevGateOpen = false;
  let prevSpeaking = false;

  const asrQueue: Uint8Array[] = [];
  let drainingAsrQueue = false;
  let pendingIncompleteText = "";
  let pendingIncompleteTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPendingIncomplete = () => {
    pendingIncompleteText = "";
    if (pendingIncompleteTimer) {
      clearTimeout(pendingIncompleteTimer);
      pendingIncompleteTimer = null;
    }
  };

  const flushPendingIncomplete = () => {
    if (pendingIncompleteTimer) {
      clearTimeout(pendingIncompleteTimer);
      pendingIncompleteTimer = null;
    }
    const text = pendingIncompleteText.trim();
    pendingIncompleteText = "";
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
        // Clear partial capture buffers so unmuting never stitches pre-mute audio onto new speech
        liveSpeechChunks = [];
        liveSpeechBytes = 0;
        preRoll.length = 0;
        preRollBytes = 0;
        prevGateOpen = false;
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
      // Preserve live-call mode when the user holds PTT mid-call as a temporary barge-in override
      state.pttReturnToLive = state.mode === "live" || state.pttReturnToLive;
      state.mode = "ptt";
      state.pttHolding = true;
      state.pttChunks = [];
      realtimeSessionMode.set("ptt");
      realtimePttStandby.set(false);
      realtimePttHolding.set(true);
      realtimeLiveStatus.set("聆听中…");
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

  const enqueueAsrPcm = (pcm16k: Uint8Array) => {
    if (state.stopped || liveCtx.activeSession?.id !== sessionId || pcm16k.byteLength < 5120) return;
    if (asrQueue.length >= 3) {
      asrQueue.shift();
    }
    asrQueue.push(pcm16k);
    state.hasPendingAsr = true;
    if (!drainingAsrQueue) {
      void drainAsrQueue();
    }
  };

  const drainAsrQueue = async () => {
    if (drainingAsrQueue) return;
    drainingAsrQueue = true;
    try {
      while (!state.stopped && liveCtx.activeSession?.id === sessionId && asrQueue.length > 0) {
        const pcm16k = asrQueue.shift();
        state.hasPendingAsr = asrQueue.length > 0;
        if (!pcm16k || pcm16k.byteLength < 5120) continue;
        state.transcribing = true;
        realtimeLiveStatus.set("识别中…");
        if (!params.isExecutingTools?.()) {
          syncLiveCursorState("transcribing");
        }
        try {
          const asrStartedAt = Date.now();
          const audioMs = Math.round((pcm16k.byteLength / (16000 * 2)) * 1000);
          const b64 = bytesToBase64(pcm16k);
          const preferredEngine = settings().localAsrEngine ?? "sensevoice";
          const res = await Native.voiceTranscribePcm(b64, 16000, preferredEngine);
          const asrMs = Date.now() - asrStartedAt;
          const text = (res.text ?? "").trim();
          if (state.stopped || liveCtx.activeSession?.id !== sessionId) return;
          const isNoise = !text || isLikelyNoiseTranscript(text);
          logEvent({
            level: isNoise ? "debug" : "info",
            module: "asr",
            event: "asr.transcribe",
            mode: state.mode === "ptt" ? "ptt" : "realtime",
            ok: res.ok !== false,
            durationMs: asrMs,
            msg: isNoise
              ? `ASR ignored (${text ? "noise" : "empty"}, ${audioMs}ms audio)`
              : `ASR(${res.engine || preferredEngine}) transcribed ${text.length} chars (${asrMs}ms)`,
            data: {
              engine: res.engine || preferredEngine,
              audioMs,
              chars: text.length,
              ...(text ? { textPreview: text.slice(0, 100) } : {}),
              ...(isNoise ? { filteredReason: text ? "noise" : "empty" } : {}),
            },
          });
          if (!isNoise) {
            if (pendingIncompleteTimer) {
              clearTimeout(pendingIncompleteTimer);
              pendingIncompleteTimer = null;
            }
            const stitched = pendingIncompleteText ? `${pendingIncompleteText}${text}` : text;
            pendingIncompleteText = "";

            // In live mode when idle, hold clearly unfinished trailing fragments (e.g. "帮我把…",
            // "点一下那个…") briefly (~450ms) so the user's continuation stitches seamlessly;
            // never add extra hold latency while interrupting active speech/tasks.
            if (
              state.mode === "live" &&
              !params.isAssistantBusy() &&
              !liveCtx.latestSpeakerActive &&
              stitched.length <= 24 &&
              asrQueue.length === 0 &&
              isIncompleteTrailingUtterance(stitched)
            ) {
              pendingIncompleteText = stitched;
              pendingIncompleteTimer = setTimeout(() => {
                flushPendingIncomplete();
              }, 450);
              realtimeLiveStatus.set("继续说…");
            } else {
              state.callbacks.onUserUtterance(stitched);
            }
          } else {
            if (pendingIncompleteText && !pendingIncompleteTimer) {
              flushPendingIncomplete();
            } else {
              restoreIdleStatusAndCursor();
              if (
                !state.stopped &&
                state.mode === "ptt" &&
                !state.pttHolding &&
                asrQueue.length === 0 &&
                !params.isAssistantBusy()
              ) {
                state.callbacks.onPttIdleWithoutTurn?.("noise_or_empty");
              }
            }
          }
        } catch (err) {
          logEvent({
            level: "error",
            module: "asr",
            event: "asr.transcribe_error",
            mode: state.mode === "ptt" ? "ptt" : "realtime",
            ok: false,
            msg: "Local ASR transcription failed",
            error: err,
          });
          if (!state.stopped) {
            state.callbacks.onSystemNote?.(
              "本地语音识别失败",
              err instanceof Error ? err.message : String(err),
              false,
            );
            restoreIdleStatusAndCursor();
            if (
              state.mode === "ptt" &&
              !state.pttHolding &&
              asrQueue.length === 0 &&
              !params.isAssistantBusy()
            ) {
              state.callbacks.onPttIdleWithoutTurn?.("asr_error");
            }
          }
        } finally {
          state.transcribing = false;
          state.hasPendingAsr = asrQueue.length > 0;
        }
      }
    } finally {
      drainingAsrQueue = false;
      state.hasPendingAsr = asrQueue.length > 0;
    }
  };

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

    // Run full-duplex polling loop asynchronously so callers resolve as soon as the mic is live
    void (async () => {
      let consecutivePollFailures = 0;
      let lastPttPartialAt = 0;
      let pttPartialInFlight = false;
      try {
        while (!state.stopped && liveCtx.activeSession?.id === sessionId) {
          await new Promise((r) => setTimeout(r, 30));
          if (state.stopped || liveCtx.activeSession?.id !== sessionId) break;

          const poll = await Native.voiceStreamPoll().catch(() => null);
          if (state.stopped) break;
          if (!poll) {
            consecutivePollFailures += 1;
            if (consecutivePollFailures >= 5) {
              params.callbacks.onSystemNote?.(
                "实时语音连接中断",
                "麦克风音频流连续异常，已自动结束实时语音。",
                false,
              );
              break;
            }
            continue;
          }
          consecutivePollFailures = 0;

          const rawChunks = (poll.chunks ?? []).map(base64ToBytes).filter((c) => c.byteLength > 0);
          const gateOpen = Boolean(poll.gateOpen);
          const bargeIn = Boolean(poll.bargeIn);
          const speakerActive = Boolean(poll.speaking);
          liveCtx.latestSpeakerActive = speakerActive;
          liveCtx.latestTtsInFlight = Boolean(poll.ttsInFlight);
          liveCtx.latestBufferedMs = typeof poll.bufferedMs === "number" ? Math.max(0, poll.bufferedMs) : 0;
          notifyActiveSpeechSchedulers({
            speaking: liveCtx.latestSpeakerActive,
            ttsInFlight: liveCtx.latestTtsInFlight,
            bufferedMs: liveCtx.latestBufferedMs,
          });

          if (speakerActive !== prevSpeaking) {
            prevSpeaking = speakerActive;
            logEvent({
              level: "debug",
              module: "tts",
              event: speakerActive ? "tts.playback_start" : "tts.playback_end",
              mode: state.mode === "ptt" ? "ptt" : "realtime",
              ok: true,
              msg: speakerActive ? "CoreAudio TTS playback started" : "CoreAudio TTS playback ended",
            });
            const toolsRunning = Boolean(params.isExecutingTools?.());
            if (speakerActive && !realtimeLiveMuted()) {
              realtimeLiveStatus.set("说话中…");
              if (!toolsRunning) {
                syncLiveCursorState("speaking");
              }
            } else if (!speakerActive && !params.isAssistantBusy() && !state.transcribing) {
              const paused = realtimeLivePausedInfo();
              realtimeLiveStatus.set(
                realtimeLiveMuted()
                  ? "已静音"
                  : state.mode === "ptt" && !state.pttHolding
                    ? "松手待命"
                    : paused
                      ? paused.statusLabel
                      : "聆听中…",
              );
              if (!toolsRunning) {
                syncLiveCursorState(
                  realtimeLiveMuted()
                    ? "muted"
                    : state.mode === "ptt" && !state.pttHolding
                      ? "ptt_standby"
                      : paused
                        ? "paused"
                        : "listening",
                  paused ? { label: paused.cursorLabel } : undefined,
                );
              }
            }
          }

          if (state.mode === "ptt") {
            if (state.pttHolding && rawChunks.length > 0) {
              state.pttChunks.push(...rawChunks);
              const nowMs = Date.now();
              const bufferedBytes = state.pttChunks.reduce((sum, c) => sum + c.byteLength, 0);
              // Real-time streaming partial preview (~40ms) during PTT hold when fast SenseVoice is active
              if (
                !pttPartialInFlight &&
                bufferedBytes >= 16_000 &&
                nowMs - lastPttPartialAt >= 420 &&
                isFastSenseVoiceReady() &&
                settings().localAsrEngine === "sensevoice"
              ) {
                pttPartialInFlight = true;
                lastPttPartialAt = nowMs;
                const snapshotPcm = concatBytes(state.pttChunks);
                const partialB64 = bytesToBase64(snapshotPcm);
                void Native.voiceTranscribePcm(partialB64, 16000, "sensevoice")
                  .then((partialRes) => {
                    if (
                      state.stopped ||
                      !state.pttHolding ||
                      liveCtx.activeSession?.id !== sessionId
                    ) {
                      return;
                    }
                    const partialText = (partialRes?.text ?? "").trim();
                    if (partialText && !isLikelyNoiseTranscript(partialText)) {
                      const compact =
                        partialText.length > 18
                          ? `…${partialText.slice(-17)}`
                          : partialText;
                      realtimeLiveStatus.set(`聆听：${partialText}`);
                      if (!params.isExecutingTools?.()) {
                        syncLiveCursorState("ptt_hold", { label: compact });
                      }
                    }
                  })
                  .catch(() => undefined)
                  .finally(() => {
                    pttPartialInFlight = false;
                  });
              } else if (!params.isExecutingTools?.() && !pttPartialInFlight && lastPttPartialAt === 0) {
                syncLiveCursorState("ptt_hold");
              }
            }
            continue;
          }

          // Live Full-Duplex mode
          if (!realtimeLiveMuted()) {
            const toolsRunning = Boolean(params.isExecutingTools?.());
            // Ensure realtime mode responds to genuine user interruption without false silent-TTS kills:
            // 1. Verified Rust DSP bargeIn during AI playback or synthesis -> cuts TTS in <2ms.
            // 2. Fresh voice onset (gateOpen rising edge) while speaker is audibly playing -> cuts immediately.
            //    (When speaker is NOT yet audible, Rust DSP bargeIn's 90ms earshot check protects incoming
            //    TTS from being silently aborted by brief clicks, SFX, or empty-ASR room noise.)
            if (bargeIn) {
              logEvent({
                level: "debug",
                module: "tts",
                event: "tts.barge_in",
                mode: "realtime",
                ok: true,
                msg: "Voice barge-in interrupted TTS",
                data: { reason: "speech_barge_in", speakerActive },
              });
              interruptLocalSpeech();
              state.callbacks.onBargeIn?.("speech_barge_in");
            } else if (gateOpen && !prevGateOpen && speakerActive) {
              logEvent({
                level: "debug",
                module: "tts",
                event: "tts.barge_in",
                mode: "realtime",
                ok: true,
                msg: "User speech onset interrupted audible TTS",
                data: { reason: "user_speech_start", speakerActive },
              });
              interruptLocalSpeech();
              state.callbacks.onBargeIn?.("user_speech_start");
            }
            if (gateOpen && !prevGateOpen) {
              state.callbacks.onUserSpeechStart?.();
            }

            state.userSpeaking = gateOpen;
            if (gateOpen && pendingIncompleteTimer) {
              // User resumed speaking within the continuation window — cancel flush timer and wait to stitch!
              clearTimeout(pendingIncompleteTimer);
              pendingIncompleteTimer = null;
            }
            if (gateOpen) {
              if (!prevGateOpen && preRoll.length > 0) {
                for (const c of preRoll) {
                  liveSpeechChunks.push(c);
                  liveSpeechBytes += c.byteLength;
                }
                preRoll.length = 0;
                preRollBytes = 0;
              }
              for (const c of rawChunks) {
                liveSpeechChunks.push(c);
                liveSpeechBytes += c.byteLength;
              }
              // Always sync hearing state (cursor coordinator keeps detached tools anchored & shows +N badge)
              syncLiveCursorState("hearing");
              if (liveSpeechBytes >= MAX_LIVE_UTTERANCE_BYTES) {
                const pcm = concatBytes(liveSpeechChunks);
                liveSpeechChunks = [];
                liveSpeechBytes = 0;
                enqueueAsrPcm(pcm);
              }
            } else {
              if (prevGateOpen && liveSpeechChunks.length > 0) {
                const pcm = concatBytes(liveSpeechChunks);
                liveSpeechChunks = [];
                liveSpeechBytes = 0;
                // 4800 bytes = 150ms @ 16kHz PCM16: preserves crisp short interjections ("停/好/不对")
                if (pcm.byteLength >= 4800) {
                  enqueueAsrPcm(pcm);
                } else {
                  restoreIdleStatusAndCursor();
                }
              } else if (prevGateOpen && !toolsRunning && !params.isAssistantBusy() && !speakerActive) {
                const paused = realtimeLivePausedInfo();
                if (paused) {
                  realtimeLiveStatus.set(paused.statusLabel);
                  syncLiveCursorState("paused", { label: paused.cursorLabel });
                } else {
                  syncLiveCursorState("listening");
                }
              }
              for (const c of rawChunks) {
                preRoll.push(c);
                preRollBytes += c.byteLength;
                while (preRollBytes > MAX_PREROLL_BYTES && preRoll.length > 0) {
                  const dropped = preRoll.shift();
                  preRollBytes -= dropped?.byteLength ?? 0;
                }
              }
            }
          }
          prevGateOpen = gateOpen;
        }
      } catch (err) {
        if (!state.stopped) {
          const detail = err instanceof Error ? err.message : String(err);
          params.callbacks.onSystemNote?.("本地语音流中断", detail, false);
          params.callbacks.onAbnormalDisconnect?.("本地语音流中断", detail);
        }
      } finally {
        if (liveCtx.activeSession?.id === sessionId) {
          await stopLocalLiveSession();
        }
      }
    })();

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
