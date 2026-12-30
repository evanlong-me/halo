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
import { shouldShowExecutionVisualReply, showSilentVisualFallbackNote } from "../../cursor/fallback-note";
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

export async function handleControlFinalReply(ctx: ControlLoopCtx, step: any): Promise<boolean> {
  const {
    controlTurnBeatId, controlExecutionMode, displayText, parsedPoint, parsedTone,
    streamActionQueue, response, traceTurnId, controlSpeedChoice, visualStreamer,
  } = step;
      if (response.toolCalls.length > 0 && visualStreamer) {
        const shown = await visualStreamer.finish({ flushRemainder: false });
        if (shown) {
          ctx.lastWrittenNoteText = ctx.lastWrittenNoteText ? `${ctx.lastWrittenNoteText}\n${shown}` : shown;
        }
      }
      if (response.toolCalls.length === 0) {
        let streamedVisualReply = false;
        if (visualStreamer) {
          const shown = await visualStreamer.finish({ flushRemainder: true });
          if (shown) {
            streamedVisualReply = true;
            ctx.lastWrittenNoteText = ctx.lastWrittenNoteText ? `${ctx.lastWrittenNoteText}\n${shown}` : shown;
          }
        }
        // Mark any still-in-progress plan steps cleanly if the model wrapped up
        if (liveTaskPlan().some((st) => st.status === "in_progress")) {
          liveTaskPlan.update((prev) =>
            prev.map((st) => (st.status === "in_progress" ? { ...st, status: "done" } : st)),
          );
        }
        if (displayText) {
          saveSessionOutcome(ctx.sessionId, displayText);
        }
        const prePromoteSession = ctx.runSessionObj();
        const recordedStepCount = prePromoteSession?.recordedSteps.length ?? 0;
        const shouldPersist =
          isSessionPersisted(ctx.sessionId) ||
          shouldPersistTaskAsAction({
            recordedStepCount,
            usedSubstantiveTool: ctx.runUsedSubstantiveTool,
            usedWebSearch: ctx.runUsedWebSearch,
            planStepCount: liveTaskPlan().length,
            turnCount: ctx.turnCount,
            outcomeText: displayText || prePromoteSession?.lastOutcome || "",
          });
        if (shouldPersist) {
          promoteEphemeralAgent(ctx.sessionId, recordedStepCount > 0 ? "desktop" : "deep");
        }
        if (displayText) {
          const completedSession = ctx.runSessionObj();
          schedulePostTaskEvolution({
            session: isSessionPersisted(ctx.sessionId) ? completedSession : null,
            userPrompt: runtimeState.liveOriginalGoal || completedSession?.prompt || "",
            assistantReply: displayText,
            usedWebSearch: ctx.runUsedWebSearch,
            usedWebFetch: ctx.runUsedWebFetch,
            fetchedSources: ctx.runFetchedSources,
            hadUserCorrection: runtimeState.liveHadUserCorrection,
            correctionNotes: [...runtimeState.liveCorrectionNotes],
            recoveredFromErrors: ctx.runHadToolFailure,
            onUsage: (u, bgModel) =>
              recordSessionTokenUsage(ctx.sessionId, u, bgModel, { isBackground: true }),
          });
        }
        const completedNow = Date.now();
        const completedSession = ctx.runSessionObj();
        runtimeState.lastCompletedAt = completedNow;
        runtimeState.lastCompletedApp = runtimeState.lastFrontmostApp;
        recordTaskEcho({
          sessionId: ctx.sessionId,
          prompt: runtimeState.liveOriginalGoal || completedSession?.prompt || "",
          outcome: displayText || completedSession?.lastOutcome || "",
          app: runtimeState.lastFrontmostApp,
          completedAt: completedNow,
        });
        playSfx("done");
        let showedVisualReply = streamedVisualReply;
        if (displayText && !ctx.spokeInPreviousToolTurn) {
          const lastUserText =
            runtimeState.liveOriginalGoal ||
            ([...runtimeState.liveMessages].reverse().find((m) => m.role === "user")?.text ?? "");
          // If an earlier tool call already traced an annotation, gently extend its hold
          // WITHOUT re-drawing or flashing it from scratch!
          if (ctx.lastAnnotatedTarget && parsedPoint.x === null) {
            setCursorCircleHoldActive(true);
            refreshVirtualCursorCircleHold(5.6);
          }
          if (isVoiceInteractionMode()) {
            ctx.handoffToSpeech = true;
            const spokenText = extractSpokenSummary(displayText) || displayText;
            ctx.speakControlBeat(spokenText, {
              beatId: controlTurnBeatId,
              droppable: false,
              toneInstruct: parsedTone.toneInstruct ?? undefined,
              contextHint: lastUserText,
              allowSystemFallback: ctx.forceSpeakOutcome,
            });
          } else if (
            shouldShowExecutionVisualReply({
              voiceMode: false,
              replyText: displayText,
              lastWrittenNoteText: ctx.lastWrittenNoteText,
            })
          ) {
            showedVisualReply = await showSilentVisualFallbackNote(displayText, {
              keepExisting: Boolean(ctx.lastAnnotatedTarget || ctx.pointedToTarget || streamedVisualReply),
              signal: ctx.signalRef,
            });
          }
        }
        if (ctx.runId === runtimeState.activeRunId) {
          replayStage.set("idle");
          if (!ctx.signalRef.aborted) {
            agentStatus.set("idle");
            agentStatusText.set("已完成");
            if (!ctx.handoffToSpeech && !ctx.pointedToTarget && !ctx.lastAnnotatedTarget && !showedVisualReply) {
              flashCursorStatus("已完成");
            }
          }
        }
        logEvent({
          level: "info",
          module: "session",
          event: "session.complete",
          sessionId: ctx.sessionId,
          runId: ctx.traceRunId,
          mode: ctx.traceMode,
          ok: true,
          durationMs: Date.now() - ctx.runStartedAt,
          msg: `Completed ${ctx.traceMode} run in ${ctx.turnCount} turn(s)`,
          data: { turns: ctx.turnCount, recordedSteps: recordedStepCount, hadToolFailure: ctx.runHadToolFailure },
        });
        return true;
      }

  return false;
}
