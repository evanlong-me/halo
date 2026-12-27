import { formatFriendlyError } from "../../../llm/protocol";
import { isVoiceInteractionMode } from "../../../llm/providers";
import { setCursorCircleHoldActive, scheduleSpatialCursorDwellRelease, flashCursorStatus } from "../../cursor/status";
import { hideVirtualCursor } from "../../cursor/coords";
import { setSessionDuration, updateAgent } from "../../memory/sessions";
import { playSfx } from "../../voice/sfx";
import { speakTextIfReady, voiceNotice } from "../../voice";
import { logEvent } from "../../system/logger";
import { buildAbnormalDisconnectNotice } from "../prompt-builder";
import { agentStatus, agentStatusText, appendTimeline, replayStage, runtimeState } from "../state";
import type { LiveSpeechBeatScheduler } from "../../live";
import { createControlLoopCtx } from "./context";
import { prepareControlStep } from "./step-prep";
import { streamControlStep } from "./step-stream";
import { handleControlFinalReply } from "./step-complete";
import { executeControlToolBatch } from "./step-tools";
import { settleControlPostGui } from "./step-settle";

export async function runLoop(
  runId: number,
  sessionId: string,
  forceSpeakOutcome = false,
  isReplay = false,
): Promise<void> {
  if (runId !== runtimeState.activeRunId) return;
  const ctx = createControlLoopCtx(runId, sessionId, forceSpeakOutcome, isReplay);

  try {
    while (true) {
      const step = await prepareControlStep(ctx);
      if (!step) return;
      const streamStatus = await streamControlStep(ctx, step);
      if (streamStatus === "continue") continue;
      if (streamStatus === "stop") return;
      const finished = await handleControlFinalReply(ctx, step);
      if (finished) return;
      const batchOk = await executeControlToolBatch(ctx, step);
      if (!batchOk) return;
      await settleControlPostGui(ctx, step);
    }
  } catch (err) {
    if (ctx.runId !== runtimeState.activeRunId) return;
    if (ctx.signalRef.aborted) {
      agentStatus.set("idle");
      agentStatusText.set("已停止");
      return;
    }
    const msg = formatFriendlyError(err);
    const disconnectAlert = buildAbnormalDisconnectNotice(err);
    logEvent({
      level: "error",
      module: "session",
      event: "session.error",
      sessionId: ctx.sessionId,
      runId: ctx.traceRunId,
      mode: ctx.traceMode,
      ok: false,
      durationMs: Date.now() - ctx.runStartedAt,
      msg: `Run failed: ${msg}`,
      error: err,
    });
    updateAgent(ctx.sessionId, (prev) => ({
      ...prev,
      lastRunId: ctx.traceRunId,
      lastErrorSummary: msg.slice(0, 220),
    }));
    runtimeState.lastFailedTaskPrompt = runtimeState.liveOriginalGoal || ctx.runSessionObj()?.prompt || "";
    runtimeState.lastCompletedAt = Date.now();
    runtimeState.lastCompletedApp = runtimeState.lastFrontmostApp;
    agentStatus.set("error");
    agentStatusText.set("未能完成");
    flashCursorStatus("未能完成");
    playSfx("error");
    appendTimeline({
      kind: "system",
      title: "执行未能完成",
      detail: msg,
      ok: false,
    });
    if (isVoiceInteractionMode()) {
      void speakTextIfReady(disconnectAlert.spoken, true);
    } else {
      voiceNotice.set({ ok: false, text: disconnectAlert.visual });
    }
  } finally {
    if (runtimeState.activeUnlockedToolGroups === ctx.runUnlockedGroups) {
      runtimeState.activeUnlockedToolGroups = null;
      runtimeState.activeToolsetChangedFlag = false;
    }
    ctx.stopTakeoverWatcher();
    ctx.controlVisualSync?.stop();
    const activeControlScheduler = ctx.controlSpeechScheduler as LiveSpeechBeatScheduler | null;
    if (ctx.signalRef.aborted || ctx.takeoverPausedInRun) {
      activeControlScheduler?.cancelAll();
    } else {
      activeControlScheduler?.disposeWhenIdle();
    }
    if (ctx.runId === runtimeState.activeRunId) {
      setSessionDuration(ctx.sessionId, Date.now() - ctx.runStartedAt);
      if (runtimeState.currentAbort === ctx.abortCtrl) {
        runtimeState.currentAbort = null;
      }
      runtimeState.runningSessionId = null;
      runtimeState.pendingReplaceStepsSessionId = null;
      replayStage.set("idle");
      if (ctx.pointedToTarget && !ctx.lastAnnotatedTarget) {
        setCursorCircleHoldActive(true);
      }
      hideVirtualCursor();
      if (!ctx.takeoverPausedInRun) {
        scheduleSpatialCursorDwellRelease(3500);
      }
    }
  }
}
