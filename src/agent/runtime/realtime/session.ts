import { signal } from "nsh";
import { formatFriendlyError, warmUpProviderTls } from "../../../llm/protocol";
import { getControlProvider, hasCredentialsAuth, isProviderUsingOAuth, isVoiceInteractionMode } from "../../../llm/providers";
import { Native } from "../../../native";
import { beginLocalPttPress, cancelLocalPttTurn, commitLocalPttRelease, nextLocalTurnGen, realtimeLiveActive, realtimeLiveConnecting, realtimeSessionMode, startLocalLiveSession, stopLocalLiveSession, type LocalRealtimeMode } from "../../live";
import { clearCursorActivitiesByPrefix, clearCursorActivity, flashCursorStatus, releaseSpatialCursorDwell } from "../../cursor/status";
import { clearVirtualCursorCircleOnly } from "../../cursor/coords";
import { scheduleRealtimeCallEvolution } from "../../memory/evolution";
import { playSfx } from "../../voice/sfx";
import { speakTextIfReady, voiceNotice } from "../../voice";
import { logEvent } from "../../system/logger";
import { resolveActionGuard } from "../action-guard";
import { grabLiveSharedScreenFrame } from "../capture";
import { annotateInterruptedAssistantHistory, recordTaskEcho, schedulePersistContinuousConversation } from "../conversation-store";
import { stopTask } from "../tasks";
import { buildAbnormalDisconnectNotice } from "../prompt-builder";
import { agentStatus, appendTimeline, liveTaskPlan, liveTimeline, realtimeActionRunning, runtimeState } from "../state";
import { createRealtimeSessionCtx } from "./context";
import { attachSideChannelHandlers } from "./side-channel";
import { attachVoiceTurnRunner } from "./voice-turn";
import { attachUserInputControls } from "./user-input/controls";
import { attachUserInputHandler } from "./user-input";

export function shouldAutoClosePttSession(state: {
  liveActive: boolean;
  sessionMode: "idle" | "live" | "ptt";
  pttHolding: boolean;
  isTurnBusy: boolean;
  hasSideReply: boolean;
  isAsrBusy: boolean;
  voiceTakeoverPaused: boolean;
}): boolean {
  return (
    state.liveActive &&
    state.sessionMode === "ptt" &&
    !state.pttHolding &&
    !state.isTurnBusy &&
    !state.hasSideReply &&
    !state.isAsrBusy &&
    !state.voiceTakeoverPaused
  );
}

let activeLiveActionCancelHook: (() => boolean) | null = null;
let activeLiveSpeechInterruptHook: (() => boolean) | null = null;
let activeLiveTextInjectHook: ((text: string) => void) | null = null;
let activeLiveTurnSpeakHook: ((text: string) => void) | null = null;

/** Routes typed text directly into an active live voice session when one is running. */
export function injectRealtimeTextTurn(text: string): boolean {
  const clean = text.trim();
  if (!clean || !runtimeState.activeLiveTextInjectHook || !realtimeLiveActive()) return false;
  runtimeState.activeLiveTextInjectHook(clean);
  return true;
}

/**
 * Interrupts active speech or active task execution during a realtime session without
 * hanging up the live call (used by Escape and UI stop controls).
 */
export function stopRealtimeActionOnly(): boolean {
  const wasLiveActionRunning = runtimeState.activeLiveActionCancelHook ? runtimeState.activeLiveActionCancelHook() : false;
  const wasLiveSpeechInterrupted = runtimeState.activeLiveSpeechInterruptHook
    ? runtimeState.activeLiveSpeechInterruptHook()
    : false;
  const wasTaskRunning = agentStatus() === "running" || agentStatus() === "paused";
  if (wasTaskRunning && !wasLiveSpeechInterrupted) {
    stopTask({ keepLiveCall: true });
  }
  resolveActionGuard(false);
  realtimeActionRunning.set(false);
  const stoppedAny = wasTaskRunning || wasLiveActionRunning || wasLiveSpeechInterrupted;
  if (stoppedAny) {
    playSfx("stop");
    clearVirtualCursorCircleOnly();
  }
  return stoppedAny;
}


export async function startRealtimeSession(
  interactionMode: LocalRealtimeMode = "live",
): Promise<void> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) return;

  let { preset, creds, model: activeModelName, thinkingLevel, fastThinkingLevel } = getControlProvider();
  warmUpProviderTls(preset, creds);
  voiceNotice.set(null);
  if (agentStatus() !== "running") {
    liveTimeline.set([]);
    liveTaskPlan.set([]);
  }

  if (!hasCredentialsAuth(preset, creds)) {
    const title = isProviderUsingOAuth(preset, creds)
      ? `请先在 Agent 设置中登录 ${preset.shortName} 订阅账号`
      : `请先在 Agent 设置中配置 ${preset.shortName} 的 API Key`;
    voiceNotice.set({ ok: false, text: title });
    appendTimeline({
      kind: "system",
      title,
      ok: false,
    });
    return;
  }

  await Native.resetCursorTracking().catch(() => undefined);


  const ctx = createRealtimeSessionCtx(interactionMode, {
    preset, creds, model: activeModelName, thinkingLevel, fastThinkingLevel,
  });
  attachSideChannelHandlers(ctx);
  attachVoiceTurnRunner(ctx);
  attachUserInputControls(ctx);
  attachUserInputHandler(ctx);

  runtimeState.activeLiveSpeechInterruptHook = ctx.interruptLiveSpeechOnly;
  runtimeState.activeLiveTextInjectHook = ctx.handleIncomingUserInput;
  runtimeState.activeLiveTurnSpeakHook = ctx.enqueueLiveSystemVoice;

  if (ctx.interactionMode === "live") {
    playSfx("ptt_start");
  }

  try {
    const started = await startLocalLiveSession({
      interactionMode: ctx.interactionMode,
      isAssistantBusy: () => ctx.isTurnBusy || Boolean(ctx.activeSideAbort),
      isExecutingTools: () => ctx.isExecutingTools,
      callbacks: {
        onUserSpeechStart: () => {
          // Pre-warm SCStream & content filter as soon as the user begins speaking so the live
          // frame is hot and zero-latency when ASR completes a second later.
          const now = Date.now();
          if (ctx.effectiveVision && !ctx.sessionAbort.signal.aborted && now - ctx.lastSpeechPrewarmAt >= 1200) {
            ctx.lastSpeechPrewarmAt = now;
            void grabLiveSharedScreenFrame({ maxFrameAgeMs: 350, liveVoiceFast: true }).catch(
              () => undefined,
            );
          }
        },
        onBargeIn: () => {
          ctx.cancelPendingPttAutoClose();
          // Immediately silence outgoing TTS (both foreground & side-channel) in ANY state,
          // accurately capturing the interrupted spoken excerpt even after LLM streaming finished,
          // WITHOUT destructively aborting an ongoing multi-step task before ASR classifies intent!
          const partial = ctx.estimateInterruptedExcerpt();
          if (partial) {
            ctx.lastInterruptedAssistantSnippet = partial;
            runtimeState.liveMessages = annotateInterruptedAssistantHistory(runtimeState.liveMessages, partial);
          }
          ctx.lastSpokenTurnState = null;
          ctx.cancelPendingPttAutoClose();
          ctx.cancelSideChannelReply();
          ctx.activeTurnScheduler?.cancelAll();
          ctx.activeTurnScheduler = null;
          ctx.activeSpeech?.cancel();
          ctx.activeSpeech = null;
          ctx.activeSharedTurnGen = nextLocalTurnGen();
        },
        onUserUtterance: ctx.handleIncomingUserInput,
        onPttIdleWithoutTurn: (reason) => {
          ctx.schedulePttAutoCloseIfIdle(reason);
        },
        onSystemNote: (title, detail, ok) => {
          appendTimeline({ kind: "system", title, detail, ok });
          if (ok === false) {
            voiceNotice.set({ ok: false, text: detail || title });
          }
        },
        onAbnormalDisconnect: (reason, detail) => {
          const alert = buildAbnormalDisconnectNotice(detail ? `${reason}: ${detail}` : reason);
          playSfx("error");
          flashCursorStatus(reason);
          if (isVoiceInteractionMode()) {
            void speakTextIfReady(alert.spoken, true);
          } else {
            voiceNotice.set({ ok: false, text: alert.visual });
          }
        },
        onSessionStopped: () => {
          if (runtimeState.activeLiveActionCancelHook === ctx.cancelLiveActionOnly) {
            runtimeState.activeLiveActionCancelHook = null;
          }
          if (runtimeState.activeLiveSpeechInterruptHook === ctx.interruptLiveSpeechOnly) {
            runtimeState.activeLiveSpeechInterruptHook = null;
          }
          if (runtimeState.activeLiveTextInjectHook === ctx.handleIncomingUserInput) {
            runtimeState.activeLiveTextInjectHook = null;
          }
          if (runtimeState.activeLiveTurnSpeakHook === ctx.enqueueLiveSystemVoice) {
            runtimeState.activeLiveTurnSpeakHook = null;
          }
          ctx.cancelPendingPttAutoClose();
          ctx.cancelSideChannelReply();
          if (!ctx.sessionAbort.signal.aborted) {
            ctx.sessionAbort.abort("session_stopped");
          }
          ctx.activeTurnRunId = ++ctx.turnRunSeq;
          ctx.activeTurnScheduler?.cancelAll();
          ctx.activeTurnScheduler = null;
          ctx.activeSpeech?.cancel();
          ctx.activeSpeech = null;
          ctx.activeStepAbort?.abort("session_stopped");
          ctx.activeStepAbort = null;
          ctx.activeTurnAbort?.abort("session_stopped");
          ctx.activeTurnAbort = null;
          const wasExecuting = ctx.isExecutingTools || realtimeActionRunning();
          ctx.isTurnBusy = false;
          ctx.isExecutingTools = false;
          realtimeActionRunning.set(false);
          liveTaskPlan.set([]);
          if (wasExecuting) {
            void Native.cancelActiveExecution().catch(() => undefined);
          }
          clearCursorActivity("fg_task");
          clearCursorActivitiesByPrefix("tool:");
          clearCursorActivity("spatial_action");
          clearCursorActivity("transient_feedback");
          releaseSpatialCursorDwell({ force: true });
        },
      },
    });
    if (!started) {
      if (runtimeState.activeLiveActionCancelHook === ctx.cancelLiveActionOnly) {
        runtimeState.activeLiveActionCancelHook = null;
      }
      if (runtimeState.activeLiveSpeechInterruptHook === ctx.interruptLiveSpeechOnly) {
        runtimeState.activeLiveSpeechInterruptHook = null;
      }
      if (runtimeState.activeLiveTextInjectHook === ctx.handleIncomingUserInput) {
        runtimeState.activeLiveTextInjectHook = null;
      }
      if (runtimeState.activeLiveTurnSpeakHook === ctx.enqueueLiveSystemVoice) {
        runtimeState.activeLiveTurnSpeakHook = null;
      }
      return;
    }
    // Pre-warm persistent SCStream live screen-share cache immediately in the background,
    // guarding against fast start/stop so a stopped session never leaks an active SCStream.
    if (ctx.effectiveVision && !ctx.sessionAbort.signal.aborted) {
      void grabLiveSharedScreenFrame()
        .then(() => {
          if (ctx.sessionAbort.signal.aborted) {
            void Native.stopCaptureStream().catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }
    if (ctx.interactionMode === "live") {
      playSfx("call_start");
    }
  } catch (err) {
    if (runtimeState.activeLiveActionCancelHook === ctx.cancelLiveActionOnly) {
      runtimeState.activeLiveActionCancelHook = null;
    }
    if (runtimeState.activeLiveSpeechInterruptHook === ctx.interruptLiveSpeechOnly) {
      runtimeState.activeLiveSpeechInterruptHook = null;
    }
    if (runtimeState.activeLiveTextInjectHook === ctx.handleIncomingUserInput) {
      runtimeState.activeLiveTextInjectHook = null;
    }
    if (runtimeState.activeLiveTurnSpeakHook === ctx.enqueueLiveSystemVoice) {
      runtimeState.activeLiveTurnSpeakHook = null;
    }
    const msg = formatFriendlyError(err);
    playSfx("error");
    voiceNotice.set({ ok: false, text: msg || "无法启动实时对话" });
    appendTimeline({
      kind: "system",
      title: "无法启动实时对话",
      detail: msg,
      ok: false,
    });
  }
}

let liveToggleInFlight = false;
let activeStopLiveCallPromise: Promise<void> | null = null;

export async function stopRealtimeLiveCall(opts?: { silentSfx?: boolean }): Promise<void> {
  if (activeStopLiveCallPromise) {
    await activeStopLiveCallPromise;
    return;
  }
  const stopPromise = (async () => {
    const wasActive = realtimeLiveActive() || realtimeLiveConnecting();
    const prevMode = realtimeSessionMode();
    realtimeActionRunning.set(false);
    await stopLocalLiveSession();
    if (wasActive) {
      logEvent({
        level: "info",
        module: "session",
        event: "session.stop",
        mode: prevMode === "ptt" ? "ptt" : "realtime",
        ok: true,
        msg: `Stopped ${prevMode} voice session`,
      });
    }
    if (runtimeState.lastRealtimeCallPrompt || runtimeState.lastRealtimeCallOutcome) {
      recordTaskEcho({
        sessionId: `live_${Date.now()}`,
        prompt: runtimeState.lastRealtimeCallPrompt,
        outcome: runtimeState.lastRealtimeCallOutcome,
        app: runtimeState.lastFrontmostApp,
        completedAt: Date.now(),
      });
      runtimeState.lastRealtimeCallPrompt = "";
      runtimeState.lastRealtimeCallOutcome = "";
    }
    if (runtimeState.liveRealtimeTranscriptBuffer.length > 0) {
      const flushed = runtimeState.liveRealtimeTranscriptBuffer.splice(0, runtimeState.liveRealtimeTranscriptBuffer.length);
      scheduleRealtimeCallEvolution({ transcriptTurns: flushed });
    }
    schedulePersistContinuousConversation();
    if (wasActive && !opts?.silentSfx) {
      playSfx("call_end");
    }
  })();
  activeStopLiveCallPromise = stopPromise;
  try {
    await stopPromise;
  } finally {
    if (activeStopLiveCallPromise === stopPromise) {
      activeStopLiveCallPromise = null;
    }
  }
}

export async function toggleRealtimeLiveCall(): Promise<void> {
  if (liveToggleInFlight) return;
  liveToggleInFlight = true;
  try {
    if (activeStopLiveCallPromise) {
      await activeStopLiveCallPromise;
    }
    if (realtimeLiveActive() || realtimeLiveConnecting()) {
      const curMode = realtimeSessionMode();
      await stopRealtimeLiveCall();
      if (curMode === "ptt") {
        await startRealtimeSession("live");
      }
    } else {
      await startRealtimeSession("live");
    }
  } finally {
    liveToggleInFlight = false;
  }
}

export function handleRealtimePttPress(): void {
  // Never kill an active background Control task on PTT press — user may be doing a
  // normal interruption (side question) or explicit voice steering!
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    beginLocalPttPress();
    return;
  }
  void startRealtimeSession("ptt");
}

export function handleRealtimePttRelease(_heldMs: number, cancelledShortTap: boolean): void {
  if (cancelledShortTap) {
    cancelLocalPttTurn();
    return;
  }
  void commitLocalPttRelease();
}

/**
 * Mid-flight steering for running or paused long tasks:
 * - While `running`: queues the user's instruction so the very next LLM turn naturally adapts
 *   without discarding in-progress work.
 * - While `paused`: resumes immediately with the user's new instruction attached.
 */

