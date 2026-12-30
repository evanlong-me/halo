import { batch, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { callModel, formatFriendlyError, warmUpProviderTls, type ChatMessage, type ImageAttachment, type TokenUsage, type ToolCall } from "../../../llm/protocol";
import { getBackgroundProvider, getControlProvider, getDecisionProvider, hasCredentialsAuth, isProviderUsingOAuth, isVoiceInteractionMode, resolveEffectiveBaseUrl, settings, type MouseSpeed } from "../../../llm/providers";
import { Native, type CapturedScreen, type CompositeDisplayLayout, type ProtectedWindowInfo, type ScreenCaptureResult } from "../../../native";
import { judgeLiveInterruptIntent, judgePostActionVisualOutcome, judgeTurnExecutionLane } from "../../decision/router";
import { classifyExecutionPromptLane, DualSpeedExecutionController } from "../../decision/dual-speed";
import { SpeculativeCursorController } from "../../cursor/speculative";
import {
  beginLocalPttPress, cancelLocalPttTurn, classifyRealtimeInterruption, commitLocalPttRelease,
  formatLiveVideoStreamTelemetry, interruptLocalSpeech, isAsrTranscribingOrQueued, isLiveActionCancelIntent,
  isLocalSpeakerActive, isLocalSpeechBusy, isLocalUserSpeaking, isRealtimeActivelyBusy,
  LiveSpeechBeatScheduler, LiveVisualSyncController, LocalSpeechPipeline, nextLocalTurnGen,
  parseSemanticVoiceDirective, realtimeLiveActive, realtimeLiveConnecting, realtimeLiveMuted,
  realtimeLivePausedInfo, realtimeLiveStatus, realtimePttHolding, realtimePttStandby, realtimeSessionMode,
  resetLiveCursorStateCache, startLocalLiveSession, stopLocalLiveSession, syncLiveCursorState,
  toggleLocalLiveMute, waitForLocalSpeechBacklogBelow, waitForLocalSpeechIdle, type LocalRealtimeMode,
} from "../../live";
import {
  beginSpatialCursorAction, clearAllCursorActivities, clearCursorActivitiesByPrefix, clearCursorActivity,
  CURSOR_PRIORITY, dispatchCursorCommand, endSpatialCursorAction, flashCursorStatus, invalidateCursorSyncCache,
  releaseSpatialCursorDwell, retainSpatialCursorDwell, scheduleSpatialCursorDwellRelease, setCursorActivity,
  setCursorCircleHoldActive,
} from "../../cursor/status";
import { circleVirtualCursorAt, clearVirtualCursorAll, clearVirtualCursorCircleOnly, hideVirtualCursor, refreshVirtualCursorCircleHold, resolveTargetCoords, setCursorStatus, triggerCursorPointFromTag } from "../../cursor/coords";
import { showSilentVisualFallbackNote } from "../../cursor/fallback-note";
import { HandMotorBus, isSoftLiftCapableTool, type BrushWeight } from "../../cursor/hand-bus";
import { StreamingActionQueue } from "../../tools/action-queue";
import { getToolsForMode, type ExecutionToolsetGroup } from "../../tools/catalog";
import { buildEffectiveSystemPrompt, buildSplitSystemPrompt, compactConversationIfNeeded, IMAGE_PRUNE_HIGH_WATER, isContextOverflowError, refineCompactedSummaryAsync, sanitizeMessageHistory, type PlanStepStatus, type TaskPlanStep } from "../../memory/context";
import {
  activeAgent, activeAgentId, agents, appendSessionPrompt, buildReplayPrompt, buildTrajectoryHintForPrompt,
  clearAllAgents, clearEphemeralAgent, closeActiveAgent, createAgent, createEphemeralAgent, deleteAgent,
  findAgentById, generateSessionId, isSessionPersisted, promoteEphemeralAgent, recordSessionTokenUsage,
  resetSessionTokenUsage, selectAgent, setSessionDuration, TRAJECTORY_TOOLS, updateAgent,
  type RecordedStep, type TimelineItem,
} from "../../memory/sessions";
import { workspaceContextVersion } from "../../memory/live-sync";
import { schedulePostTaskEvolution, scheduleRealtimeCallEvolution } from "../../memory/evolution";
import { markUserInteraction } from "../../memory/proactive";
import { decideTaskRouting, isSubstantiveActionTool, parseSoftResetIntent, selectHomeReusableWorkflows, shouldPersistTaskAsAction, upsertWorkingMemoryEcho, type WorkingMemoryEcho } from "../../memory/flow";
import { playSfx } from "../../voice/sfx";
import { isTtsReady, outcomeSpeaking, parsePointTag, parseTimingTag, parseVoiceToneTag, resolveBeatClauseInstruct, speakTextIfReady, stopVoiceAll, StreamingSpeechChunker, voiceNotice, waitForStandaloneSpeechIdle, type ParsedPointTag, type SpeechTimingMode } from "../../voice";
import { createRunId, createTurnId, logEvent, patchActiveLogContext, queryLogs, setActiveLogContext, summarizeToolArgsForLog } from "../../system/logger";
import { resolveActionGuard, shouldConfirmHumanTakeover } from "../action-guard";
import { captureObservationMessage, formatCompositeLayoutSummary, formatProtectedWindowsNotice } from "../capture";
import { appendMissingToolPlaceholders, formatTurnContextAnchor, getAppAwareMemoryHintForApp, getLiveContextSession, recordTaskEcho, schedulePersistContinuousConversation } from "../conversation-store";
import { executeTool } from "../executors";
import { buildAbnormalDisconnectNotice, buildGuiTraceEntry, buildPlanProgressLabel, buildSystemPrompt, buildSystemPromptParts, cursorHintForTool, extractSpokenSummary, friendlyToolStatus, recordGuiTraceAsync, resolveEffectiveActionSpeed, type GuiActionTraceMeta, shouldAutoContinueUnfinishedPlan } from "../prompt-builder";
import { assessToolRisk } from "../action-guard";
import { grabLiveSharedScreenFrame } from "../capture";
import { normalizeBrushWeight, type ScreenAnnotationStyle } from "../../cursor/coords";
import { type ToolExecOutcome } from "../state";
import { LIVE_APP_LAUNCH_TOOLS } from "../tool-policy";
import { activeReplayStepIndex, agentStatus, agentStatusText, appendRecordedStep, appendTimeline, completedReplaySteps, controlInputGuard, HUMAN_TAKEOVER_CONFIRM_POLLS, HUMAN_TAKEOVER_GUARDED_TOOLS, HUMAN_TAKEOVER_INSTANT_SWEEP_PX, HUMAN_TAKEOVER_THRESHOLD_PX, HUMAN_TAKEOVER_WATCH_INTERVAL_MS, liveTaskPlan, liveTimeline, nextId, replayStage, resetRunTransientState, runtimeState, saveSessionOutcome, sleepAbortable, updateTimelineTitle } from "../state";
import { decidePreToolSpeechGate, isConcurrentSafeTool, isGuiStateMutationTool, isVisibleDesktopActionTool, isVisualTeardownToolCall, MAX_CONCURRENT_TOOLS, partitionToolCallBatch, runWithConcurrencyLimit } from "../tool-policy";
import type { ControlLoopCtx } from "./context";

export async function streamControlStep(ctx: ControlLoopCtx, step: any): Promise<"ok" | "continue" | "stop"> {
  const {
    advanceControlBeat, compacted, controlExecutionMode, controlPromptCacheKey,
    controlSpeedChoice, controlStepAbort, controlTurnBeatId,
    executeControlToolWithVisualSync, onParentAbortForControl, onTextDelta, onToolCallStart,
    splitPrompt, streamBubbleId, traceTurnId,
  } = step;
  let { llmCompactedRetry, llmFirstDeltaAt, llmStartedAt, response, streamFlushTimer, streamRawText } = step;
      // Streaming ActionQueue: begins executing eligible desktop/stateful commands
      // the instant SSE finishes decoding their arguments — overlapping LLM decoding with 120Hz
      // Streaming ActionQueue: overlaps LLM SSE tool-call decoding with sequential local execution
      // with zero artificial batch cutoffs or conflict barriers.
      let streamSeenParallelReadOnly = false;
      const streamActionQueue = new StreamingActionQueue<ToolExecOutcome>({
        signal: controlStepAbort.signal,
        canStreamExecute: (tc) => {
          if (streamSeenParallelReadOnly) return false;
          if (isConcurrentSafeTool(tc.name)) {
            streamSeenParallelReadOnly = true;
            return false;
          }
          if (assessToolRisk(tc.name, tc.arguments).requiresConfirmation) return false;
          if (!controlExecutionMode) {
            const activeCtrlSched = ctx.controlSpeechScheduler as LiveSpeechBeatScheduler | null;
            if (
              (ctx.spokeInPreviousToolTurn ||
                outcomeSpeaking() ||
                isLocalSpeechBusy() ||
                Boolean(activeCtrlSched?.hasPendingWork())) &&
              (isVisibleDesktopActionTool(tc.name) ||
                isVisualTeardownToolCall(tc.name, tc.arguments))
            ) {
              return false;
            }
          }
          return true;
        },
        executor: async (tc) => {
          if (isVisibleDesktopActionTool(tc.name)) {
            advanceControlBeat("control_stream_action");
          }
          batch(() => {
            if (replayStage() === "intent") {
              replayStage.set("steps");
            }
            agentStatusText.set(friendlyToolStatus(tc.name));
          });
          return executeControlToolWithVisualSync(tc, () => streamActionQueue.haltPending());
        },
      });

      const controlSpecCursor = new SpeculativeCursorController({
        canPreMove: () =>
          !ctx.signalRef.aborted &&
          !controlStepAbort.signal.aborted &&
          !ctx.takeoverPausedInRun &&
          ctx.runId === runtimeState.activeRunId &&
          !streamActionQueue.hasStreamedActions,
        performPreMove: ctx.triggerSpeculativeCursorPreMove,
      });

      const onToolCallDelta = (toolName: string, partialArgsJson: string, index: number) => {
        if (ctx.signalRef.aborted || controlStepAbort.signal.aborted || ctx.runId !== runtimeState.activeRunId) return;
        controlSpecCursor.onToolCallDelta(toolName, partialArgsJson, index);
      };

      const onToolCallReady = (tc: ToolCall) => {
        if (ctx.signalRef.aborted || controlStepAbort.signal.aborted || ctx.runId !== runtimeState.activeRunId) return;
        if (!llmFirstDeltaAt) llmFirstDeltaAt = Date.now();
        controlSpecCursor.dispose();
        streamActionQueue.enqueueFromStream(tc);
      };

      try {
        response = await callModel({
          preset: ctx.preset,
          creds: ctx.creds,
          systemPrompt: splitPrompt.staticPrefix,
          systemPromptDynamic: splitPrompt.dynamicTail || undefined,
          promptCacheKey: controlPromptCacheKey,
          messages: runtimeState.liveMessages,
          tools: ctx.tools,
          thinkingLevelOverride: controlSpeedChoice.level,
          signal: controlStepAbort.signal,
          onTextDelta,
          onToolCallStart,
          onToolCallDelta,
          onToolCallReady,
        });
      } catch (callErr) {
        controlSpecCursor.dispose();
        streamActionQueue.haltPending();
        if (streamFlushTimer) {
          clearTimeout(streamFlushTimer);
          streamFlushTimer = null;
        }
        if (
          (controlStepAbort.signal.aborted && controlStepAbort.signal.reason === "human_takeover") ||
          ctx.takeoverPausedInRun
        ) {
          step.visualStreamer?.cancel();
          ctx.pauseControlRunForTakeover();
          return "stop";
        }
        // Mid-run user steering aborted this stale LLM turn: immediately loop around to consume
        // `runtimeState.livePendingSteers` + fresh screen frame without losing task context or plan!
        if (
          controlStepAbort.signal.aborted &&
          controlStepAbort.signal.reason === "steered" &&
          !ctx.signalRef.aborted &&
          ctx.runId === runtimeState.activeRunId
        ) {
          step.visualStreamer?.cancel();
          return "continue";
        }
        if (!ctx.signalRef.aborted && ctx.runId === runtimeState.activeRunId && isContextOverflowError(callErr)) {
          step.visualStreamer?.cancel();
          llmCompactedRetry = true;
          logEvent({
            level: "warn",
            module: "llm",
            event: "llm.context_overflow_retry",
            sessionId: ctx.sessionId,
            runId: ctx.traceRunId,
            turnId: traceTurnId,
            step: ctx.turnCount,
            mode: ctx.traceMode,
            msg: `Context overflow on ${ctx.activeModelName || ctx.preset.id}; compacting & retrying`,
            data: { provider: ctx.preset.id, model: ctx.activeModelName },
          });
          streamRawText = "";
          agentStatusText.set("整理对话记录…");
          setCursorStatus("整理上下文…");
          const forced = await compactConversationIfNeeded({
            preset: ctx.preset,
            creds: ctx.creds,
            baseSystemPrompt: ctx.baseSystemPrompt,
            messages: runtimeState.liveMessages,
            existingSummary: runtimeState.liveMemorySummary,
            compactedCount: runtimeState.liveCompactedCount,
            originalGoal: runtimeState.liveOriginalGoal,
            plan: liveTaskPlan(),
            signal: controlStepAbort.signal,
            force: true,
          });
          if (forced.usage) {
            recordSessionTokenUsage(ctx.sessionId, forced.usage, ctx.activeModelName, {
              baseUrl: resolveEffectiveBaseUrl(ctx.preset, ctx.creds),
              defaultBaseUrl: ctx.preset.defaultBaseUrl,
              providerId: ctx.preset.id,
            });
          }
          if (ctx.signalRef.aborted || ctx.runId !== runtimeState.activeRunId) return "stop";
          if (controlStepAbort.signal.aborted && controlStepAbort.signal.reason === "steered") {
            return "continue";
          }
          runtimeState.liveMessages = forced.messages;
          runtimeState.liveMemorySummary = forced.memorySummary;
          runtimeState.liveCompactedCount = forced.compactedCount;
          schedulePersistContinuousConversation();
          setCursorStatus(buildPlanProgressLabel("思考中…"));
          const retrySplit = buildSplitSystemPrompt(ctx.promptParts.staticPrefix, runtimeState.liveMemorySummary, {
            originalGoal: runtimeState.liveOriginalGoal,
            plan: liveTaskPlan(),
            extraDynamicSections: ctx.promptParts.dynamicSections,
          });
          response = await callModel({
            preset: ctx.preset,
            creds: ctx.creds,
            systemPrompt: retrySplit.staticPrefix,
            systemPromptDynamic: retrySplit.dynamicTail,
            messages: runtimeState.liveMessages,
            tools: ctx.tools,
            signal: controlStepAbort.signal,
            onTextDelta,
            onToolCallStart,
          });
        } else {
          step.visualStreamer?.cancel();
          logEvent({
            level: "error",
            module: "llm",
            event: "llm.call_error",
            sessionId: ctx.sessionId,
            runId: ctx.traceRunId,
            turnId: traceTurnId,
            step: ctx.turnCount,
            mode: ctx.traceMode,
            ok: false,
            durationMs: Date.now() - llmStartedAt,
            msg: `Model call failed (${ctx.preset.id}/${ctx.activeModelName})`,
            data: { provider: ctx.preset.id, model: ctx.activeModelName, thinkingLevel: ctx.creds.thinkingLevel },
            error: callErr,
          });
          throw callErr;
        }
      } finally {
        ctx.signalRef.removeEventListener("abort", onParentAbortForControl);
        if (runtimeState.currentControlStepAbort === controlStepAbort) {
          runtimeState.currentControlStepAbort = null;
        }
        if (streamFlushTimer) {
          clearTimeout(streamFlushTimer);
          streamFlushTimer = null;
        }
      }

      controlInputGuard.recordLlmRtt(Date.now() - llmStartedAt);
      logEvent({
        level: "info",
        module: "llm",
        event: "llm.call",
        sessionId: ctx.sessionId,
        runId: ctx.traceRunId,
        turnId: traceTurnId,
        step: ctx.turnCount,
        mode: ctx.traceMode,
        ok: true,
        durationMs: Date.now() - llmStartedAt,
        msg: `${ctx.activeModelName || ctx.preset.id} replied (${response.toolCalls.length} tools, ${Date.now() - llmStartedAt}ms)`,
        data: {
          provider: ctx.preset.id,
          model: ctx.activeModelName,
          thinkingLevel: controlSpeedChoice.level,
          speedLane: controlSpeedChoice.lane,
          ...(llmFirstDeltaAt ? { ttftMs: llmFirstDeltaAt - llmStartedAt } : {}),
          ...(response.usage
            ? {
                inputTokens: response.usage.inputTokens,
                outputTokens: response.usage.outputTokens,
                cachedTokens: response.usage.cachedTokens ?? 0,
              }
            : {}),
          toolCalls: response.toolCalls.map((t: ToolCall) => t.name).slice(0, 8),
          ...(llmCompactedRetry ? { compacted: true } : {}),
        },
      });

      if (response.usage) {
        recordSessionTokenUsage(ctx.sessionId, response.usage, ctx.activeModelName, {
          baseUrl: resolveEffectiveBaseUrl(ctx.preset, ctx.creds),
          defaultBaseUrl: ctx.preset.defaultBaseUrl,
          providerId: ctx.preset.id,
        });
      }
      if (ctx.signalRef.aborted || ctx.runId !== runtimeState.activeRunId) return "stop";

      const parsedPoint = parsePointTag(response.text);
      const parsedTiming = parseTimingTag(parsedPoint.spokenText);
      const parsedTone = parseVoiceToneTag(parsedTiming.cleanText);
      const displayText = parsedTone.cleanText;

      if (displayText) {
        if (streamBubbleId) {
          updateTimelineTitle(streamBubbleId, displayText);
        } else {
          appendTimeline({
            kind: "assistant",
            title: displayText,
          });
        }
      }

      runtimeState.liveMessages.push({
        role: "assistant",
        text: displayText || response.text,
        toolCalls: response.toolCalls.length > 0 ? response.toolCalls : undefined,
      });
      if (response.toolCalls.length === 0) {
        schedulePersistContinuousConversation();
      }

      if (parsedPoint.x !== null && parsedPoint.y !== null) {
        ctx.pointedToTarget = triggerCursorPointFromTag(parsedPoint, undefined, ctx.sessionId);
      }

  Object.assign(step, {
    response, llmCompactedRetry, llmFirstDeltaAt, llmStartedAt, streamFlushTimer, streamRawText,
    displayText, parsedPoint, parsedTone, streamActionQueue,
  });
  return "ok";
}
