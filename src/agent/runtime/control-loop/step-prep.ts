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
import { ExecutionVisualNoteStreamer } from "../../cursor/visual-streamer";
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

export async function prepareControlStep(ctx: ControlLoopCtx): Promise<any | null> {
      const controlTurnBeatId = ++ctx.controlBeatSeq;
      ctx.activeControlBeatId = controlTurnBeatId;
      let controlTurnSuperseded = false;
      let controlStepMutatedScreen = false;
      let controlStepLaunchedApp = false;
      const advanceControlBeat = (reason: string) => {
        if (controlTurnBeatId > 1 && !controlTurnSuperseded && ctx.controlSpeechScheduler) {
          controlTurnSuperseded = true;
          ctx.controlSpeechScheduler.supersedeOlderBeats(controlTurnBeatId, reason);
        }
      };

      const executeControlToolWithVisualSync = async (
        tc: ToolCall,
        onDriftHalt?: () => void,
      ): Promise<ToolExecOutcome> => {
        if (ctx.controlVisualSync && isVisibleDesktopActionTool(tc.name)) {
          const guard = await ctx.controlVisualSync.checkPreActionGuard({
            toolName: tc.name,
            stepAlreadyMutatedScreen: controlStepMutatedScreen,
            batchLaunchedApp: controlStepLaunchedApp,
          });
          if (!guard.allow) {
            onDriftHalt?.();
            advanceControlBeat("visual_drift_guard");
            const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
            if (fresh) {
              ctx.controlVisualSync.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
            }
            return {
              ok: false,
              summary: "画面已变化，已暂停盲操作并同步最新画面",
              content: JSON.stringify({
                ok: false,
                visualDrift: true,
                kind: guard.kind,
                reason: guard.reason,
                currentFrontmostApp: fresh?.frontmostApp || guard.pulse?.frontmostApp || runtimeState.lastFrontmostApp,
              }),
              images: fresh?.images,
            };
          }
        }
        const trackSelfVisual = Boolean(ctx.controlVisualSync && isVisibleDesktopActionTool(tc.name));
        if (trackSelfVisual) ctx.controlVisualSync!.beginSelfAction(tc.name);
        try {
          const runMotorAction = () => executeTool(tc.name, tc.arguments, ctx.signalRef);
          let res: ToolExecOutcome;
          if (isVisibleDesktopActionTool(tc.name)) {
            const busOutcome = await ctx.controlHandBus.enqueue<ToolExecOutcome>({
              id: tc.id,
              beatId: ctx.activeControlBeatId,
              toolName: tc.name,
              label: typeof tc.arguments.label === "string" ? tc.arguments.label : undefined,
              weight: normalizeBrushWeight(tc.arguments.weight),
              softLiftCapable: isSoftLiftCapableTool(tc.name),
              interruptible: true,
              execute: runMotorAction,
            });
            if (busOutcome.status === "error") throw busOutcome.error;
            if (busOutcome.status === "superseded" || busOutcome.status === "aborted") {
              const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
              return {
                ok: false,
                summary: "画面或指令已更新，已平滑收手并同步最新画面",
                content: JSON.stringify({ ok: false, superseded: true }),
                images: fresh?.images,
              };
            }
            res = busOutcome.value!;
            if (busOutcome.softLifted) {
              const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
              if (fresh) {
                ctx.controlVisualSync?.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
              }
              res = {
                ...res,
                summary: `${res.summary}（中途平滑收锋）`,
                images: fresh?.images ?? res.images,
              };
            }
          } else {
            res = await runMotorAction();
          }
          if (res.ok && isVisibleDesktopActionTool(tc.name)) {
            controlStepMutatedScreen = true;
            if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) controlStepLaunchedApp = true;
            if (tc.name === "annotate_screen") {
              ctx.controlVisualSync?.markAnnotationActive(!isVisualTeardownToolCall(tc.name, tc.arguments));
            }
          }
          return res;
        } finally {
          if (trackSelfVisual) {
            ctx.controlVisualSync!.endSelfAction({ updatedFrontmostApp: runtimeState.lastFrontmostApp });
          }
        }
      };
      if (ctx.signalRef.aborted || ctx.runId !== runtimeState.activeRunId) {
        if (ctx.runId === runtimeState.activeRunId) {
          agentStatus.set("idle");
          agentStatusText.set("已停止");
        }
        return null;
      }

      // Hot-refresh Skills / MCP tools / Agent prompt if workspace, Execution/Voice mode, or unlocked toolsets updated
      const curCtxVer = workspaceContextVersion();
      const curControlVoiceMode = isVoiceInteractionMode();
      if (
        curCtxVer !== ctx.lastContextVersion ||
        curControlVoiceMode !== ctx.lastControlVoiceMode ||
        runtimeState.activeToolsetChangedFlag
      ) {
        ctx.lastContextVersion = curCtxVer;
        ctx.lastControlVoiceMode = curControlVoiceMode;
        runtimeState.activeToolsetChangedFlag = false;
        ctx.tools = ctx.buildControlTools(curControlVoiceMode);
        ctx.promptParts = buildSystemPromptParts(
          ctx.effectiveVision,
          false,
          runtimeState.liveOriginalGoal || ctx.runSessionObj()?.prompt || "",
          ctx.sessionId,
        );
        ctx.baseSystemPrompt = buildSystemPrompt(
          ctx.effectiveVision,
          false,
          runtimeState.liveOriginalGoal || ctx.runSessionObj()?.prompt || "",
          ctx.sessionId,
        );
      }

      // Inject any mid-flight user steering messages queued while Halo was executing tools
      if (runtimeState.livePendingSteers.length > 0) {
        const steers = runtimeState.livePendingSteers.splice(0, runtimeState.livePendingSteers.length);
        const mergedSteer = steers.join("\n");
        agentStatusText.set("按引导调整中…");
        setCursorStatus("按引导调整…", undefined, "spinner");
        const steerMsg = await captureObservationMessage(
          `[用户中途实时修改/调整指令 — 请立刻采纳，直接修改剩余步骤并调用 update_plan 更新计划，严禁拒绝或反问]: ${mergedSteer}`,
        );
        if (ctx.signalRef.aborted || ctx.runId !== runtimeState.activeRunId) return null;
        runtimeState.liveMessages.push(steerMsg);
      }

      ctx.turnCount += 1;
      const traceTurnId = createTurnId(ctx.traceRunId, ctx.turnCount);
      patchActiveLogContext({ turnId: traceTurnId, step: ctx.turnCount });

      // Refresh control provider slot (model / thinkingLevel) so mid-task setting edits take effect immediately.
      const latestCtrl = getControlProvider();
      ctx.preset = latestCtrl.preset;
      ctx.creds = latestCtrl.creds;

      // Always heal history before compaction/model call to guarantee valid tool_calls pairing.
      // Long tasks have NO hard step limit; rolling context compaction keeps memory & tokens bounded indefinitely.
      runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);

      const compacted = await compactConversationIfNeeded({
        preset: ctx.preset,
        creds: ctx.creds,
        baseSystemPrompt: ctx.baseSystemPrompt,
        messages: runtimeState.liveMessages,
        existingSummary: runtimeState.liveMemorySummary,
        compactedCount: runtimeState.liveCompactedCount,
        originalGoal: runtimeState.liveOriginalGoal,
        plan: liveTaskPlan(),
        signal: ctx.signalRef,
      });

      if (compacted.usage) {
        recordSessionTokenUsage(ctx.sessionId, compacted.usage, ctx.activeModelName, {
          baseUrl: resolveEffectiveBaseUrl(ctx.preset, ctx.creds),
          defaultBaseUrl: ctx.preset.defaultBaseUrl,
          providerId: ctx.preset.id,
        });
      }
      if (ctx.signalRef.aborted || ctx.runId !== runtimeState.activeRunId) return null;

      runtimeState.liveMessages = compacted.messages;
      if (compacted.compacted) {
        runtimeState.liveMemorySummary = compacted.memorySummary;
        runtimeState.liveCompactedCount = compacted.compactedCount;
        schedulePersistContinuousConversation();
        logEvent({
          level: "info",
          module: "session",
          event: "context.compacted",
          sessionId: ctx.sessionId,
          runId: ctx.traceRunId,
          turnId: traceTurnId,
          step: ctx.turnCount,
          mode: ctx.traceMode,
          ok: true,
          msg: `Auto-compacted long-task context (${compacted.compactedCount} msgs archived)`,
          data: {
            compactedCount: compacted.compactedCount,
            remainingMessages: runtimeState.liveMessages.length,
            summaryChars: runtimeState.liveMemorySummary.length,
          },
        });
      }

      const currentSession = ctx.runSessionObj();
      const recorded = currentSession?.recordedSteps.length ?? 0;
      const planCursorLabel = buildPlanProgressLabel("思考中…");
      agentStatusText.set(
        liveTaskPlan().length > 0
          ? planCursorLabel
          : recorded > 0
            ? `${ctx.activeModelName} · 已记录 ${recorded} 步`
            : ctx.activeModelName || "执行中…",
      );
      setCursorStatus(planCursorLabel, undefined, "spinner");

      const controlExecutionMode = !isVoiceInteractionMode();
      if (ctx.turnCount === 1 && controlExecutionMode && getDecisionProvider().configured) {
        const laneDecision = await judgeTurnExecutionLane({
          sessionId: ctx.sessionId,
          goal: runtimeState.liveOriginalGoal || ctx.runSessionObj()?.prompt || "",
          frontmostApp: runtimeState.lastFrontmostApp,
          signal: ctx.signalRef,
        }).catch(() => null);
        if (laneDecision?.confident) {
          ctx.controlDualSpeed.applyDecisionLaneVerdict(laneDecision.lane);
        }
      }
      const controlSpeedChoice = ctx.controlDualSpeed.resolveThinkingLevel({
        executionMode: controlExecutionMode,
        fastThinkingLevel: latestCtrl.fastThinkingLevel,
        deepThinkingLevel: latestCtrl.thinkingLevel,
      });
      const controlEscalationNote = ctx.controlDualSpeed.consumeEscalationNote();
      const safeModelTag = (ctx.activeModelName || "default")
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "_")
        .slice(0, 48);
      const controlPromptCacheKey = `halo:v1:${controlExecutionMode ? "exec" : "voice"}:${safeModelTag}`;
      // Pure append-only prefix caching: `memorySummary` is anchored in `liveMessages[0]` upon compaction,
      // and per-turn query recall/plan live in `liveMessages`, so normal steps keep `dynamicTail === ""`!
      const splitPrompt = buildSplitSystemPrompt(ctx.promptParts.staticPrefix, "", {
        originalGoal: "",
        plan: [],
        extraDynamicSections: [controlEscalationNote].filter(Boolean),
      });

      let response;
      let streamBubbleId: string | null = null;
      let streamRawText = "";
      let lastStreamPaintAt = 0;
      let streamFlushTimer: ReturnType<typeof setTimeout> | null = null;

      const flushStreamPreview = () => {
        if (streamFlushTimer) {
          clearTimeout(streamFlushTimer);
          streamFlushTimer = null;
        }
        if (ctx.signalRef.aborted || ctx.runId !== runtimeState.activeRunId) return;
        const cleanPreview = parseVoiceToneTag(
          parseTimingTag(parsePointTag(streamRawText).spokenText).cleanText,
        )
          .cleanText.replace(/\[(?:POINT|TONE|TIMING)[^\]]*$/i, "")
          .trim();
        if (!cleanPreview) return;
        lastStreamPaintAt = Date.now();
        if (!streamBubbleId) {
          streamBubbleId = appendTimeline({
            kind: "assistant",
            title: cleanPreview,
          });
        } else {
          updateTimelineTitle(streamBubbleId, cleanPreview);
        }
      };

      const llmStartedAt = Date.now();
      let llmFirstDeltaAt = 0;
      let llmCompactedRetry = false;
      const controlStepAbort = new AbortController();
      runtimeState.currentControlStepAbort = controlStepAbort;
      const onParentAbortForControl = () => controlStepAbort.abort("cancelled");
      ctx.signalRef.addEventListener("abort", onParentAbortForControl, { once: true });

      const visualStreamer: ExecutionVisualNoteStreamer | null = controlExecutionMode
        ? new ExecutionVisualNoteStreamer({
            signal: controlStepAbort.signal,
            keepExisting: Boolean(ctx.lastAnnotatedTarget || ctx.pointedToTarget),
          })
        : null;

      const onTextDelta = (delta: string) => {
        if (!delta || ctx.signalRef.aborted || ctx.runId !== runtimeState.activeRunId) return;
        if (!llmFirstDeltaAt) llmFirstDeltaAt = Date.now();
        streamRawText += delta;
        visualStreamer?.pushDelta(delta);
        const elapsed = Date.now() - lastStreamPaintAt;
        if (elapsed >= 65) {
          flushStreamPreview();
        } else if (!streamFlushTimer) {
          streamFlushTimer = setTimeout(flushStreamPreview, 65 - elapsed);
        }
      };

      const onToolCallStart = (toolName: string) => {
        if (ctx.signalRef.aborted || ctx.runId !== runtimeState.activeRunId) return;
        if (!llmFirstDeltaAt) llmFirstDeltaAt = Date.now();
        visualStreamer?.markToolCallStarted(toolName);
        const label = friendlyToolStatus(toolName);
        agentStatusText.set(label);
        setCursorStatus(label, undefined, "spinner");
      };

  return {
    advanceControlBeat, compacted, controlExecutionMode, controlPromptCacheKey,
    controlSpeedChoice, controlStepAbort, controlTurnBeatId,
    executeControlToolWithVisualSync, llmCompactedRetry, llmFirstDeltaAt,
    llmStartedAt, onParentAbortForControl, onTextDelta, onToolCallStart,
    response, splitPrompt, streamBubbleId, streamFlushTimer, streamRawText,
    traceTurnId, visualStreamer,
  };
}
