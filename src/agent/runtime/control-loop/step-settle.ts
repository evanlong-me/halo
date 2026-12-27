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
import { decideTaskRouting, isSubstantiveActionTool, parseSoftResetIntent, selectHomeReusableWorkflows, shouldPersistTaskAsAction, shouldReturnHomeOnWake, upsertWorkingMemoryEcho, type WorkingMemoryEcho } from "../../memory/flow";
import { playSfx } from "../../voice/sfx";
import { isTtsReady, outcomeSpeaking, parsePointTag, parseTimingTag, parseVoiceToneTag, resolveBeatClauseInstruct, speakTextIfReady, stopVoiceAll, StreamingSpeechChunker, voiceNotice, waitForStandaloneSpeechIdle, type ParsedPointTag, type SpeechTimingMode } from "../../voice";
import { createRunId, createTurnId, logEvent, patchActiveLogContext, queryLogs, setActiveLogContext, summarizeToolArgsForLog } from "../../system/logger";
import { resolveActionGuard, shouldConfirmHumanTakeover } from "../action-guard";
import { captureObservationMessage, formatCompositeLayoutSummary, formatProtectedWindowsNotice } from "../capture";
import { appendMissingToolPlaceholders, formatTurnContextAnchor, getAppAwareMemoryHintForApp, getLiveContextSession, recordTaskEcho, schedulePersistContinuousConversation } from "../conversation-store";
import { executeTool } from "../executors";
import { buildAbnormalDisconnectNotice, buildGuiTraceEntry, buildNaturalToolLeadIn, buildPlanProgressLabel, buildSystemPrompt, buildSystemPromptParts, cursorHintForTool, extractSpokenSummary, friendlyToolStatus, recordGuiTraceAsync, resolveEffectiveActionSpeed, type GuiActionTraceMeta, shouldAutoContinueUnfinishedPlan } from "../prompt-builder";
import { assessToolRisk } from "../action-guard";
import { grabLiveSharedScreenFrame } from "../capture";
import { normalizeBrushWeight, type ScreenAnnotationStyle } from "../../cursor/coords";
import { type ToolExecOutcome } from "../state";
import { LIVE_APP_LAUNCH_TOOLS } from "../tool-policy";
import { activeReplayStepIndex, agentStatus, agentStatusText, appendRecordedStep, appendTimeline, completedReplaySteps, controlInputGuard, HUMAN_TAKEOVER_CONFIRM_POLLS, HUMAN_TAKEOVER_GUARDED_TOOLS, HUMAN_TAKEOVER_INSTANT_SWEEP_PX, HUMAN_TAKEOVER_THRESHOLD_PX, HUMAN_TAKEOVER_WATCH_INTERVAL_MS, liveTaskPlan, liveTimeline, nextId, replayStage, resetRunTransientState, runtimeState, saveSessionOutcome, sleepAbortable, updateTimelineTitle } from "../state";
import { decidePreToolSpeechGate, isConcurrentSafeTool, isGuiStateMutationTool, isVisibleDesktopActionTool, isVisualTeardownToolCall, MAX_CONCURRENT_TOOLS, partitionToolCallBatch, runWithConcurrencyLimit } from "../tool-policy";
import type { ControlLoopCtx } from "./context";

export async function settleControlPostGui(ctx: ControlLoopCtx, step: any): Promise<void> {
  const {
    capturedScreenAfterGuiMutation, controlBatchGuiOk, controlBatchGuiTrace,
    controlExecutionMode, controlFrontmostBefore, controlLastGuiToolName,
    controlSpeedChoice, controlTurnBeatId, ranAppLaunchInBatch,
    ranGuiMutationInBatch, ranWaitInBatch, response, traceTurnId,
  } = step;
      // Attach a fresh live screen frame after GUI mutations when the model didn't already call `capture_screen`.
      if (
        ranGuiMutationInBatch &&
        !capturedScreenAfterGuiMutation &&
        ctx.effectiveVision &&
        !ctx.signalRef.aborted &&
        ctx.runId === runtimeState.activeRunId
      ) {
        setCursorStatus("同步画面…", undefined, "spinner");
        const freshFrame = await grabLiveSharedScreenFrame({
          requireFreshAfterAction: true,
          freshWaitBudgetMs: ranAppLaunchInBatch
            ? controlExecutionMode
              ? 520
              : 780
            : controlExecutionMode
              ? 220
              : 380,
        });
        if (freshFrame) {
          ctx.controlVisualSync?.onFrameAnchored(freshFrame.frontmostApp, freshFrame.streamSeq);
        }
        const postChanged = Boolean(freshFrame?.screenChanged || freshFrame?.roiChanged);
        controlInputGuard.annotateLatestScreenChange(postChanged);
        ctx.controlDualSpeed.recordStepOutcome({
          ranGuiMutation: true,
          screenChanged: postChanged,
          hadToolError: !controlBatchGuiOk,
          toolSignature: response.toolCalls
            .map((tc: ToolCall) => `${tc.name}:${JSON.stringify(tc.arguments ?? {})}`)
            .join("|"),
        });
        if (controlExecutionMode && getDecisionProvider().configured && !ctx.signalRef.aborted) {
          void (async () => {
            const pulse = await Native.screenStreamPulse().catch(() => null);
            const verdict = await judgePostActionVisualOutcome({
              sessionId: ctx.sessionId,
              goal: runtimeState.liveOriginalGoal || ctx.runSessionObj()?.prompt || "",
              toolName: controlLastGuiToolName || "gui_action",
              toolSummary: controlBatchGuiTrace?.label || controlLastGuiToolName || "desktop action",
              pulse,
              signal: ctx.signalRef,
            }).catch(() => null);
            if (verdict?.confident) {
              ctx.controlDualSpeed.applyDecisionVisualVerdict(verdict.verdict);
            }
          })();
        }
        if (controlBatchGuiTrace) {
          recordGuiTraceAsync(
            buildGuiTraceEntry({
              mode: "control",
              turnId: ctx.turnCount,
              step: ctx.turnCount,
              ok: controlBatchGuiOk,
              ...controlBatchGuiTrace,
              frontmostBefore: controlFrontmostBefore || undefined,
              frontmostAfter: freshFrame?.frontmostApp || runtimeState.lastFrontmostApp || undefined,
              frameSource: freshFrame?.frameSource,
              frameAgeMs: freshFrame?.frameAgeMs,
              captureMs: freshFrame?.captureMs,
              frameHash: freshFrame?.frameHash,
              screenChanged: freshFrame?.screenChanged,
              roiChanged: freshFrame?.roiChanged,
            }),
            { sessionId: ctx.sessionId, runId: ctx.traceRunId, turnId: traceTurnId },
          );
        }
        if (freshFrame && !ctx.signalRef.aborted && ctx.runId === runtimeState.activeRunId && runtimeState.liveMessages.length > 0) {
          const lastIdx = runtimeState.liveMessages.length - 1;
          const lastMsg = runtimeState.liveMessages[lastIdx];
          if (lastMsg && lastMsg.role === "tool") {
            const runtimeNote = controlInputGuard.formatTemporalContext({
              frontmostApp: freshFrame.frontmostApp || runtimeState.lastFrontmostApp,
              frontmostWindow: freshFrame.frontmostWindow,
              cursorX: runtimeState.lastCursorPos?.x,
              cursorY: runtimeState.lastCursorPos?.y,
              frameAgeMs: freshFrame.frameAgeMs,
              frameSource: freshFrame.frameSource,
              runStartedAtMs: ctx.runStartedAt,
              appMemoryHint: getAppAwareMemoryHintForApp(freshFrame.frontmostApp || runtimeState.lastFrontmostApp),
            });
            const shiftNote = ctx.controlVisualSync?.consumePendingShiftNote();
            const streamNote = formatLiveVideoStreamTelemetry({
              motionActive: freshFrame.motionActive,
              quietMs: freshFrame.quietMs,
              lastChangeRatio: freshFrame.lastChangeRatio,
              externalShiftNote: shiftNote,
            });
            runtimeState.liveMessages[lastIdx] = {
              ...lastMsg,
              content: `${lastMsg.content}\n[Live screen frame: ${freshFrame.metaLine}]${streamNote ? `\n${streamNote}` : ""}\n${runtimeNote}`,
              images: freshFrame.images,
            };
          }
        }
      } else if (
        ranWaitInBatch &&
        ctx.effectiveVision &&
        !ctx.signalRef.aborted &&
        ctx.runId === runtimeState.activeRunId &&
        runtimeState.liveMessages.length > 0
      ) {
        const freshFrame = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 350 });
        if (freshFrame && !ctx.signalRef.aborted && ctx.runId === runtimeState.activeRunId) {
          ctx.controlVisualSync?.onFrameAnchored(freshFrame.frontmostApp, freshFrame.streamSeq);
          const lastIdx = runtimeState.liveMessages.length - 1;
          const lastMsg = runtimeState.liveMessages[lastIdx];
          if (lastMsg && lastMsg.role === "tool") {
            const shiftNote = ctx.controlVisualSync?.consumePendingShiftNote();
            const streamNote = formatLiveVideoStreamTelemetry({
              motionActive: freshFrame.motionActive,
              quietMs: freshFrame.quietMs,
              lastChangeRatio: freshFrame.lastChangeRatio,
              externalShiftNote: shiftNote,
            });
            runtimeState.liveMessages[lastIdx] = {
              ...lastMsg,
              content: `${lastMsg.content}\n[Live screen frame: ${freshFrame.metaLine}]${streamNote ? `\n${streamNote}` : ""}`,
              images: freshFrame.images,
            };
          }
        }
      } else {
        ctx.controlDualSpeed.recordStepOutcome({
          ranGuiMutation: false,
          hadToolError: ctx.runHadToolFailure,
          toolSignature: response.toolCalls
            .map((tc: ToolCall) => `${tc.name}:${JSON.stringify(tc.arguments ?? {})}`)
            .join("|"),
        });
      }

}
