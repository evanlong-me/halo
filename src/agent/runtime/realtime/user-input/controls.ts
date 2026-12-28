import { Native } from "../../../../native";
import { interruptLocalSpeech, isLocalSpeakerActive, nextLocalTurnGen, realtimeLiveActive, realtimeLiveMuted, realtimeLivePausedInfo, realtimeSessionMode, syncLiveCursorState } from "../../../live";
import { clearCursorActivitiesByPrefix, clearCursorActivity, releaseSpatialCursorDwell } from "../../../cursor/status";
import { sanitizeMessageHistory } from "../../../memory/context";
import { annotateInterruptedAssistantHistory } from "../../conversation-store";
import { appendTimeline, liveTaskPlan, realtimeActionRunning, runtimeState } from "../../state";
import type { RealtimeSessionCtx } from "../context";

export function attachUserInputControls(ctx: RealtimeSessionCtx): void {
  const scheduleVoiceTurn = (
    effectiveSpoken: string,
    opts?: { interruptedPivot?: boolean; coalesceReplace?: boolean },
  ) => {
    ctx.cancelPendingPttAutoClose();
    const myTurnRunId = ++ctx.turnRunSeq;
    ctx.activeTurnRunId = myTurnRunId;
    ctx.lastUserInputAtMs = Date.now();
    ctx.lastPendingUserText = effectiveSpoken;
    const wasPreemptingBusy = ctx.isTurnBusy;
    if (wasPreemptingBusy) {
      const partial = ctx.estimateInterruptedExcerpt();
      if (partial && !ctx.lastInterruptedAssistantSnippet) {
        ctx.lastInterruptedAssistantSnippet = partial;
      }
      ctx.lastSpokenTurnState = null;
      ctx.activeTurnScheduler?.cancelAll();
      ctx.activeTurnScheduler = null;
      ctx.activeSpeech?.cancel();
      ctx.activeSpeech = null;
      ctx.activeStepAbort?.abort("preempted");
      ctx.activeStepAbort = null;
      ctx.activeTurnAbort?.abort("preempted");
      void Native.cancelActiveExecution().catch(() => undefined);
    }
    // Wait briefly (<= 180ms when preempting a slow tool) so normal cleanup completes first
    // without ever letting a sluggish shell/app tool block a fresh user voice intent!
    const prevChain = ctx.turnExecutionChain.catch(() => undefined);
    const gate = wasPreemptingBusy
      ? Promise.race([prevChain, new Promise<void>((r) => setTimeout(r, 180))])
      : prevChain;
    ctx.turnExecutionChain = gate.then(() => {
      if (ctx.activeTurnRunId !== myTurnRunId) return;
      runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);
      return ctx.runVoiceTurn(effectiveSpoken, myTurnRunId, opts);
    });
  };

  const cancelLiveActionOnly = (): boolean => {
    const hadSide = ctx.cancelSideChannelReply();
    const hadTask = ctx.isTurnBusy || ctx.isExecutingTools || realtimeActionRunning();
    if (!hadTask && !hadSide) return false;
    if (hadTask) {
      ctx.activeTurnRunId = ++ctx.turnRunSeq;
      ctx.activeSpeech?.cancel();
      ctx.activeSpeech = null;
      ctx.activeStepAbort?.abort("user_stop");
      ctx.activeStepAbort = null;
      ctx.activeTurnAbort?.abort("user_stop");
      ctx.activeTurnAbort = null;
      ctx.isTurnBusy = false;
      ctx.isExecutingTools = false;
      ctx.activeStepIndex = 0;
      ctx.liveTurnSteers.length = 0;
      liveTaskPlan.set([]);
      ctx.pausedVoiceTask = null;
      realtimeLivePausedInfo.set(null);
      runtimeState.lastCaptureMeta = null;
      runtimeState.lastCaptureScreens = [];
      realtimeActionRunning.set(false);
      clearCursorActivity("fg_task");
      clearCursorActivitiesByPrefix("tool:");
      releaseSpatialCursorDwell({ force: true });
      void Native.cancelActiveExecution().catch(() => undefined);
      appendTimeline({ kind: "system", title: "已停止当前桌面操作", ok: true });
    }
    if (realtimeLiveActive()) {
      syncLiveCursorState(
        realtimeLiveMuted()
          ? "muted"
          : realtimeSessionMode() === "ptt"
            ? "ptt_standby"
            : "listening",
        { force: true },
      );
      if (realtimeSessionMode() === "ptt") {
        ctx.schedulePttAutoCloseIfIdle("task_cancelled");
      }
    }
    return true;
  };

  const interruptLiveSpeechOnly = (): boolean => {
    const hadSide = ctx.cancelSideChannelReply();
    const hadSpeech = Boolean(ctx.activeSpeech) || isLocalSpeakerActive();
    if (!hadSide && !hadSpeech) return false;
    const partial = ctx.estimateInterruptedExcerpt();
    if (partial) {
      ctx.lastInterruptedAssistantSnippet = partial;
      runtimeState.liveMessages = annotateInterruptedAssistantHistory(runtimeState.liveMessages, partial);
    }
    ctx.lastSpokenTurnState = null;
    ctx.activeSpeech?.cancel();
    ctx.activeSpeech = null;
    ctx.activeSharedTurnGen = nextLocalTurnGen();
    interruptLocalSpeech();
    return true;
  };

  Object.assign(ctx.hooks, {
    scheduleVoiceTurn,
    cancelLiveActionOnly,
    interruptLiveSpeechOnly,
  });
}
