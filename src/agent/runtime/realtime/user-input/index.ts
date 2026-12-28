import { signal } from "nsh";
import { getDecisionProvider } from "../../../../llm/providers";
import { Native } from "../../../../native";
import { judgeLiveInterruptIntent } from "../../../decision/router";
import { classifyRealtimeInterruption, interruptLocalSpeech } from "../../../live";
import { clearCursorActivitiesByPrefix, clearCursorActivity, flashCursorStatus, releaseSpatialCursorDwell } from "../../../cursor/status";
import { clearVirtualCursorCircleOnly } from "../../../cursor/coords";
import { agents, appendSessionPrompt, generateSessionId } from "../../../memory/sessions";
import { scheduleRealtimeCallEvolution } from "../../../memory/evolution";
import { decideTaskRouting, parseSoftResetIntent } from "../../../memory/flow";
import { playSfx } from "../../../voice/sfx";
import { createRunId, logEvent, setActiveLogContext } from "../../../system/logger";
import { recordTaskEcho } from "../../conversation-store";
import { steerTask, stopTask } from "../../tasks";
import { agentStatus, agentStatusText, appendTimeline, liveTaskPlan, pendingActionGuard, realtimeActionRunning, runtimeState } from "../../state";
import type { RealtimeSessionCtx } from "../context";
import { runSemanticActionGuardInterpreter } from "./guard";

export function attachUserInputHandler(ctx: RealtimeSessionCtx): void {
  const handleIncomingUserInput = (text: string) => {
    const cleanPrompt = text.trim();
    if (!cleanPrompt) return;

    const nowMs = Date.now();
    const resetIntent = parseSoftResetIntent(cleanPrompt);
    const interruptCtx = {
      hasActiveTask: ctx.hasAnyActiveBackgroundTask(),
      hasPendingActionGuard: pendingActionGuard() !== null,
      isSoftReset: resetIntent.isReset,
    };
    const initialIntent = classifyRealtimeInterruption(cleanPrompt, interruptCtx);

    if (initialIntent === "noise") {
      return;
    }

    const dispatchResolvedIntent = (intent: ReturnType<typeof classifyRealtimeInterruption>) => {
      if (ctx.sessionAbort.signal.aborted || intent === "noise") {
        return;
      }

      logEvent({
        level: "debug",
        module: "asr",
        event: "asr.intent_routed",
        sessionId: ctx.callSessionId ?? ctx.traceSessionId,
        runId: ctx.callRunId,
        mode: ctx.liveTraceMode,
        msg: `Voice input routed as ${intent}`,
        data: { intent, textPreview: cleanPrompt.slice(0, 100) },
      });

    /**
     * Pure LLM semantic voice confirmation while a high-risk Action Guard dialog is awaiting user
     * authorization (ZERO hardcoded approve/reject keyword lists). Understands consent, refusal,
     * or clarifying questions naturally in any phrasing or dialect.
     */

    if (intent === "action_guard_semantic") {
      const activeGuard = pendingActionGuard();
      if (activeGuard) {
        runSemanticActionGuardInterpreter(ctx, cleanPrompt, cleanPrompt, activeGuard, () => {});
        return;
      }
    }

    if (intent === "cancel") {
      ctx.liveTurnSteers.length = 0;
      liveTaskPlan.set([]);
      ctx.lastInterruptedAssistantSnippet = null;
      ctx.cancelSideChannelReply();
      let stoppedAny = false;
      if (ctx.isTurnBusy || ctx.isExecutingTools || realtimeActionRunning()) {
        stoppedAny = ctx.cancelLiveActionOnly() || stoppedAny;
      }
      if (agentStatus() === "running" || agentStatus() === "paused") {
        stopTask({ keepLiveCall: true });
        stoppedAny = true;
      }
      if (!stoppedAny) {
        interruptLocalSpeech();
      }
      flashCursorStatus("已停下");
      ctx.speakShortAck("好，先停下，你说。");
      return;
    }

    if (intent === "soft_reset") {
      ctx.cancelSideChannelReply();
      if (agentStatus() === "running" || agentStatus() === "paused") {
        stopTask({ keepLiveCall: true });
      }
      ctx.activeTurnRunId = ++ctx.turnRunSeq;
      ctx.activeSpeech?.cancel();
      ctx.activeSpeech = null;
      ctx.activeStepAbort?.abort("reset");
      ctx.activeStepAbort = null;
      ctx.activeTurnAbort?.abort("reset");
      ctx.activeTurnAbort = null;
      ctx.isTurnBusy = false;
      ctx.isExecutingTools = false;
      ctx.activeStepIndex = 0;
      realtimeActionRunning.set(false);
      clearCursorActivity("fg_task");
      clearCursorActivitiesByPrefix("tool:");
      releaseSpatialCursorDwell({ force: true });
      void Native.cancelActiveExecution().catch(() => undefined);
      ctx.turnExecutionChain = ctx.turnExecutionChain
        .catch(() => undefined)
        .then(() => {
          // Single continuous conversation: cancel only the active task & plan, never wipe conversation history
          ctx.liveVoiceOriginalGoal = "";
          ctx.lastPushedUserMsgRef = null;
          ctx.lastFedFrameHash = null;
          ctx.lastFedFrontmostApp = "";
          ctx.lastSpokenTurnState = null;
          liveTaskPlan.set([]);
        });
      if (runtimeState.liveRealtimeTranscriptBuffer.length > 0) {
        const flushed = runtimeState.liveRealtimeTranscriptBuffer.splice(
          0,
          runtimeState.liveRealtimeTranscriptBuffer.length,
        );
        scheduleRealtimeCallEvolution({ transcriptTurns: flushed });
      }
      if (ctx.callSessionId) {
        const prevCallSession = agents().find((a) => a.id === ctx.callSessionId);
        if (prevCallSession) {
          recordTaskEcho({
            sessionId: prevCallSession.id,
            prompt: prevCallSession.prompt,
            outcome: prevCallSession.lastOutcome,
            app: runtimeState.lastFrontmostApp,
            completedAt: Date.now(),
          });
        }
        ctx.callSessionId = null;
        ctx.traceSessionId = generateSessionId();
        ctx.callRunId = createRunId(ctx.interactionMode === "ptt" ? "ptt" : "live");
        setActiveLogContext({ sessionId: ctx.traceSessionId, runId: ctx.callRunId, mode: ctx.liveTraceMode });
        ctx.sessionActiveDurationMs = 0;
        ctx.turnIntentMerged = false;
      }
      ctx.pendingUsage.length = 0;
      if (!resetIntent.remainingPrompt) {
        runtimeState.recentTaskEchoes = [];
        appendTimeline({ kind: "user", title: cleanPrompt });
        flashCursorStatus("已重新开始");
        ctx.speakShortAck("好，我们重新开始。");
        return;
      }
      const nextSpoken = resetIntent.remainingPrompt;
      ctx.turnIntentMerged = false;
      ctx.lastSpokenPrompt = nextSpoken;
      runtimeState.lastRealtimeCallPrompt = nextSpoken;
      runtimeState.liveRealtimeTranscriptBuffer.push({ role: "user", text: nextSpoken });
      appendTimeline({ kind: "user", title: nextSpoken });
      ctx.scheduleVoiceTurn(nextSpoken, { interruptedPivot: true });
      return;
    }

    // Coalesce rapid split speech fragments (e.g. user paused 500ms mid-sentence before AI spoke
    // or ran any tool) into one unified intent so Halo never replies mechanically twice ("对念").
    if (
      ctx.isTurnBusy &&
      !ctx.turnHasSpokenOrActed &&
      !ctx.isExecutingTools &&
      ctx.activeStepIndex === 0 &&
      ctx.lastPendingUserText &&
      nowMs - ctx.lastUserInputAtMs <= 1600
    ) {
      const merged = `${ctx.lastPendingUserText}，${cleanPrompt}`;
      ctx.lastSpokenPrompt = merged;
      runtimeState.lastRealtimeCallPrompt = merged;
      appendTimeline({ kind: "user", title: `补充：${cleanPrompt}` });
      ctx.scheduleVoiceTurn(merged, {
        interruptedPivot: Boolean(ctx.lastInterruptedAssistantSnippet),
        coalesceReplace: true,
      });
      return;
    }

    // Explicit Task Steering: IMMEDIATELY interrupts in-flight input/LLM and adapts the active task!
    if (intent === "steer") {
      ctx.cancelSideChannelReply();
      if (ctx.isTurnBusy) {
        ctx.liveVoiceOriginalGoal = ctx.liveVoiceOriginalGoal
          ? appendSessionPrompt(ctx.liveVoiceOriginalGoal, cleanPrompt)
          : cleanPrompt;
        ctx.liveTurnSteers.push(cleanPrompt);
        runtimeState.liveRealtimeTranscriptBuffer.push({ role: "user", text: cleanPrompt });
        appendTimeline({ kind: "user", title: `引导：${cleanPrompt}` });
        playSfx("confirm");
        ctx.activeSpeech?.cancel();
        ctx.activeSpeech = null;
        // Gracefully feather-lift active brush strokes or cancel non-stroke actions so the new
        // steering instruction takes effect on the very next frame without waiting for stale actions.
        const steerSoftLifted = ctx.activeTurnHandBus?.supersedeOlderBeats(Number.MAX_SAFE_INTEGER, {
          softLiftActive: true,
          reason: "user_steer",
        }).softLiftedActive;
        if (!steerSoftLifted) {
          void Native.cancelActiveExecution().catch(() => undefined);
        }
        if (ctx.activeStepAbort) {
          ctx.activeStepAbort.abort("steered");
        }
        return;
      }
      if (agentStatus() === "running" || agentStatus() === "paused") {
        steerTask(cleanPrompt);
        flashCursorStatus("按引导调整…");
        ctx.speakShortAck("好，马上改。");
        return;
      }
    }

    // Explicit Abandon / Pivot: user explicitly cancelled the old task and switched to a new task
    if (intent === "pivot") {
      ctx.cancelSideChannelReply();
      if (agentStatus() === "running" || agentStatus() === "paused") {
        stopTask({ keepLiveCall: true });
      }
      ctx.liveTurnSteers.length = 0;
      liveTaskPlan.set([]);
      clearVirtualCursorCircleOnly();
      ctx.turnIntentMerged = false;
      ctx.lastSpokenPrompt = cleanPrompt;
      runtimeState.lastRealtimeCallPrompt = cleanPrompt;
      runtimeState.liveRealtimeTranscriptBuffer.push({ role: "user", text: cleanPrompt });
      appendTimeline({ kind: "user", title: cleanPrompt });
      ctx.scheduleVoiceTurn(cleanPrompt, { interruptedPivot: true });
      return;
    }

    // Normal Interruption while a background / multi-step task is running:
    // Answer concurrently on the lightweight side channel WITHOUT disturbing the running task!
    if (intent === "normal_interrupt" && ctx.hasAnyActiveBackgroundTask()) {
      runtimeState.liveRealtimeTranscriptBuffer.push({ role: "user", text: cleanPrompt });
      appendTimeline({ kind: "user", title: cleanPrompt });
      ctx.runSideChannelReply(cleanPrompt);
      return;
    }

    const effectiveSpoken = cleanPrompt;

    // In long-lived PTT standby sessions, slice unrelated tasks after idle window or standalone openers
    // so separate voice tasks never merge all their tokens & steps into the very first trajectory.
    if (ctx.callSessionId && ctx.interactionMode === "ptt" && !ctx.isTurnBusy) {
      const routing = decideTaskRouting({
        prompt: effectiveSpoken,
        hasActiveLiveContext: true,
        liveContextStatus: "idle",
        lastCompletedAt: ctx.lastTurnCompletedAt,
        lastCompletedApp: ctx.lastTurnCompletedApp,
        currentFrontmostApp: runtimeState.lastFrontmostApp,
        nowMs: Date.now(),
      });
      if (routing.action === "new_task") {
        const prevCallSession = agents().find((a) => a.id === ctx.callSessionId);
        if (prevCallSession) {
          recordTaskEcho({
            sessionId: prevCallSession.id,
            prompt: prevCallSession.prompt,
            outcome: prevCallSession.lastOutcome,
            app: ctx.lastTurnCompletedApp || runtimeState.lastFrontmostApp,
            completedAt: Date.now(),
          });
        }
        ctx.callSessionId = null;
        ctx.traceSessionId = generateSessionId();
        ctx.callRunId = createRunId("ptt");
        setActiveLogContext({ sessionId: ctx.traceSessionId, runId: ctx.callRunId, mode: ctx.liveTraceMode });
        ctx.sessionActiveDurationMs = 0;
        ctx.pendingUsage.length = 0;
      }
    }

    ctx.turnIntentMerged = false;
    ctx.lastSpokenPrompt = effectiveSpoken;
    runtimeState.lastRealtimeCallPrompt = effectiveSpoken;
    runtimeState.liveRealtimeTranscriptBuffer.push({ role: "user", text: effectiveSpoken });
    appendTimeline({ kind: "user", title: effectiveSpoken });
      ctx.scheduleVoiceTurn(effectiveSpoken, {
        interruptedPivot: Boolean(ctx.lastInterruptedAssistantSnippet),
      });
    };

    if (
      initialIntent === "normal_interrupt" &&
      interruptCtx.hasActiveTask &&
      getDecisionProvider().configured
    ) {
      void judgeLiveInterruptIntent({
        sessionId: ctx.callSessionId,
        utterance: cleanPrompt,
        activeGoal: ctx.liveVoiceOriginalGoal || runtimeState.liveOriginalGoal || agentStatusText() || "",
        hasPendingActionGuard: interruptCtx.hasPendingActionGuard,
        signal: ctx.sessionAbort.signal,
      })
        .then((decision) => {
          if (ctx.sessionAbort.signal.aborted) return;
          if (decision?.confident) {
            if (decision.kind === "cancel") {
              dispatchResolvedIntent("cancel");
              return;
            }
            if (decision.kind === "steer") {
              dispatchResolvedIntent("steer");
              return;
            }
            if (decision.kind === "pivot") {
              dispatchResolvedIntent("pivot");
              return;
            }
          }
          dispatchResolvedIntent(initialIntent);
        })
        .catch(() => {
          if (!ctx.sessionAbort.signal.aborted) {
            dispatchResolvedIntent(initialIntent);
          }
        });
      return;
    }

    dispatchResolvedIntent(initialIntent);
  };

  ctx.hooks.handleIncomingUserInput = handleIncomingUserInput;
}
