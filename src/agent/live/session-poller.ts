import { settings } from "../../llm/providers";
import { Native } from "../../native";
import { logEvent } from "../system/logger";
import { isFastSenseVoiceReady } from "../voice";
import {
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  notifyActiveSpeechSchedulers,
} from "./audio-telemetry";
import { syncLiveCursorState } from "./cursor-state";
import { isIncompleteTrailingUtterance, isLikelyNoiseTranscript } from "./interrupt";
import {
  liveCtx,
  realtimeLiveMuted,
  realtimeLivePausedInfo,
  realtimeLiveStatus,
} from "./state";
import type { LocalLiveCallbacks, LocalLiveSessionState } from "./types";

export interface LiveAudioCaptureBuffers {
  preRoll: Uint8Array[];
  preRollBytes: number;
  liveSpeechChunks: Uint8Array[];
  liveSpeechBytes: number;
  prevGateOpen: boolean;
  prevSpeaking: boolean;
  pendingIncompleteText: string;
  pendingIncompleteTimer: ReturnType<typeof setTimeout> | null;
}

export function createLiveAudioBuffers(): LiveAudioCaptureBuffers {
  return {
    preRoll: [],
    preRollBytes: 0,
    liveSpeechChunks: [],
    liveSpeechBytes: 0,
    prevGateOpen: false,
    prevSpeaking: false,
    pendingIncompleteText: "",
    pendingIncompleteTimer: null,
  };
}

export function runLiveAudioPoller(opts: {
  sessionId: number;
  state: LocalLiveSessionState;
  buf: LiveAudioCaptureBuffers;
  callbacks: LocalLiveCallbacks;
  isAssistantBusy: () => boolean;
  isExecutingTools?: () => boolean;
  enqueueAsrPcm: (pcm16k: Uint8Array) => void;
  restoreIdleStatusAndCursor: () => void;
  onInterruptSpeech: () => void;
  onSessionExit: () => Promise<void>;
}): void {
  const {
    sessionId,
    state,
    buf,
    callbacks,
    isAssistantBusy,
    isExecutingTools,
    enqueueAsrPcm,
    restoreIdleStatusAndCursor,
    onInterruptSpeech,
    onSessionExit,
  } = opts;
  const MAX_PREROLL_BYTES = 9600;
  const MAX_LIVE_UTTERANCE_BYTES = 576_000;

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
            callbacks.onSystemNote?.(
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
        liveCtx.latestBufferedMs =
          typeof poll.bufferedMs === "number" ? Math.max(0, poll.bufferedMs) : 0;
        notifyActiveSpeechSchedulers({
          speaking: liveCtx.latestSpeakerActive,
          ttsInFlight: liveCtx.latestTtsInFlight,
          bufferedMs: liveCtx.latestBufferedMs,
        });

        if (speakerActive !== buf.prevSpeaking) {
          buf.prevSpeaking = speakerActive;
          logEvent({
            level: "debug",
            module: "tts",
            event: speakerActive ? "tts.playback_start" : "tts.playback_end",
            mode: state.mode === "ptt" ? "ptt" : "realtime",
            ok: true,
            msg: speakerActive
              ? "CoreAudio TTS playback started"
              : "CoreAudio TTS playback ended",
          });
          const toolsRunning = Boolean(isExecutingTools?.());
          if (speakerActive && !realtimeLiveMuted()) {
            realtimeLiveStatus.set("说话中…");
            if (!toolsRunning) syncLiveCursorState("speaking");
          } else if (!speakerActive && !isAssistantBusy() && !state.transcribing) {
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
                      partialText.length > 18 ? `…${partialText.slice(-17)}` : partialText;
                    realtimeLiveStatus.set(`聆听：${partialText}`);
                    if (!isExecutingTools?.()) {
                      syncLiveCursorState("ptt_hold", { label: compact });
                    }
                  }
                })
                .catch(() => undefined)
                .finally(() => {
                  pttPartialInFlight = false;
                });
            } else if (!isExecutingTools?.() && !pttPartialInFlight && lastPttPartialAt === 0) {
              syncLiveCursorState("ptt_hold");
            }
          }
          continue;
        }

        if (!realtimeLiveMuted()) {
          const toolsRunning = Boolean(isExecutingTools?.());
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
            onInterruptSpeech();
            state.callbacks.onBargeIn?.("speech_barge_in");
          } else if (gateOpen && !buf.prevGateOpen && speakerActive) {
            logEvent({
              level: "debug",
              module: "tts",
              event: "tts.barge_in",
              mode: "realtime",
              ok: true,
              msg: "User speech onset interrupted audible TTS",
              data: { reason: "user_speech_start", speakerActive },
            });
            onInterruptSpeech();
            state.callbacks.onBargeIn?.("user_speech_start");
          }
          if (gateOpen && !buf.prevGateOpen) {
            state.callbacks.onUserSpeechStart?.();
          }

          state.userSpeaking = gateOpen;
          if (gateOpen && buf.pendingIncompleteTimer) {
            clearTimeout(buf.pendingIncompleteTimer);
            buf.pendingIncompleteTimer = null;
          }
          if (gateOpen) {
            if (!buf.prevGateOpen && buf.preRoll.length > 0) {
              for (const c of buf.preRoll) {
                buf.liveSpeechChunks.push(c);
                buf.liveSpeechBytes += c.byteLength;
              }
              buf.preRoll.length = 0;
              buf.preRollBytes = 0;
            }
            for (const c of rawChunks) {
              buf.liveSpeechChunks.push(c);
              buf.liveSpeechBytes += c.byteLength;
            }
            syncLiveCursorState("hearing");
            if (buf.liveSpeechBytes >= MAX_LIVE_UTTERANCE_BYTES) {
              const pcm = concatBytes(buf.liveSpeechChunks);
              buf.liveSpeechChunks = [];
              buf.liveSpeechBytes = 0;
              enqueueAsrPcm(pcm);
            }
          } else {
            if (buf.prevGateOpen && buf.liveSpeechChunks.length > 0) {
              const pcm = concatBytes(buf.liveSpeechChunks);
              buf.liveSpeechChunks = [];
              buf.liveSpeechBytes = 0;
              if (pcm.byteLength >= 4800) {
                enqueueAsrPcm(pcm);
              } else {
                restoreIdleStatusAndCursor();
              }
            } else if (
              buf.prevGateOpen &&
              !toolsRunning &&
              !isAssistantBusy() &&
              !speakerActive
            ) {
              const paused = realtimeLivePausedInfo();
              if (paused) {
                realtimeLiveStatus.set(paused.statusLabel);
                syncLiveCursorState("paused", { label: paused.cursorLabel });
              } else {
                syncLiveCursorState("listening");
              }
            }
            for (const c of rawChunks) {
              buf.preRoll.push(c);
              buf.preRollBytes += c.byteLength;
              while (buf.preRollBytes > MAX_PREROLL_BYTES && buf.preRoll.length > 0) {
                const dropped = buf.preRoll.shift();
                buf.preRollBytes -= dropped?.byteLength ?? 0;
              }
            }
          }
        }
        buf.prevGateOpen = gateOpen;
      }
    } catch (err) {
      if (!state.stopped) {
        const detail = err instanceof Error ? err.message : String(err);
        callbacks.onSystemNote?.("本地语音流中断", detail, false);
        callbacks.onAbnormalDisconnect?.("本地语音流中断", detail);
      }
    } finally {
      if (liveCtx.activeSession?.id === sessionId) {
        await onSessionExit();
      }
    }
  })();
}

export function createLiveAsrDrainer(opts: {
  sessionId: number;
  state: LocalLiveSessionState;
  buf: LiveAudioCaptureBuffers;
  isAssistantBusy: () => boolean;
  isExecutingTools?: () => boolean;
  flushPendingIncomplete: () => void;
  restoreIdleStatusAndCursor: () => void;
}): (pcm16k: Uint8Array) => void {
  const {
    sessionId,
    state,
    buf,
    isAssistantBusy,
    isExecutingTools,
    flushPendingIncomplete,
    restoreIdleStatusAndCursor,
  } = opts;
  const asrQueue: Uint8Array[] = [];
  let draining = false;

  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      while (!state.stopped && liveCtx.activeSession?.id === sessionId && asrQueue.length > 0) {
        const pcm16k = asrQueue.shift();
        state.hasPendingAsr = asrQueue.length > 0;
        if (!pcm16k || pcm16k.byteLength < 5120) continue;
        state.transcribing = true;
        realtimeLiveStatus.set("识别中…");
        if (!isExecutingTools?.()) syncLiveCursorState("transcribing");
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
            if (buf.pendingIncompleteTimer) {
              clearTimeout(buf.pendingIncompleteTimer);
              buf.pendingIncompleteTimer = null;
            }
            const stitched = buf.pendingIncompleteText
              ? `${buf.pendingIncompleteText}${text}`
              : text;
            buf.pendingIncompleteText = "";
            if (
              state.mode === "live" &&
              !isAssistantBusy() &&
              !liveCtx.latestSpeakerActive &&
              stitched.length <= 24 &&
              asrQueue.length === 0 &&
              isIncompleteTrailingUtterance(stitched)
            ) {
              buf.pendingIncompleteText = stitched;
              buf.pendingIncompleteTimer = setTimeout(() => flushPendingIncomplete(), 450);
              realtimeLiveStatus.set("继续说…");
            } else {
              state.callbacks.onUserUtterance(stitched);
            }
          } else if (buf.pendingIncompleteText && !buf.pendingIncompleteTimer) {
            flushPendingIncomplete();
          } else {
            restoreIdleStatusAndCursor();
            if (
              !state.stopped &&
              state.mode === "ptt" &&
              !state.pttHolding &&
              asrQueue.length === 0 &&
              !isAssistantBusy()
            ) {
              state.callbacks.onPttIdleWithoutTurn?.("noise_or_empty");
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
              !isAssistantBusy()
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
      draining = false;
      state.hasPendingAsr = asrQueue.length > 0;
    }
  };

  return (pcm16k: Uint8Array) => {
    if (state.stopped || liveCtx.activeSession?.id !== sessionId || pcm16k.byteLength < 5120) {
      return;
    }
    if (asrQueue.length >= 3) asrQueue.shift();
    asrQueue.push(pcm16k);
    state.hasPendingAsr = true;
    if (!draining) void drain();
  };
}
