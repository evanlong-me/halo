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

export function createControlLoopCtx(
  runId: number,
  sessionId: string,
  forceSpeakOutcome = false,
  isReplay = false,
) {
  const traceRunId = createRunId(isReplay ? "replay" : "run");
  const traceMode: "replay" | "control" = isReplay ? "replay" : "control";
  setActiveLogContext({ sessionId, runId: traceRunId, mode: traceMode });
  updateAgent(sessionId, (prev) => ({
    ...prev,
    lastRunId: traceRunId,
    lastErrorSummary: undefined,
  }));

  const s = settings();
  let { preset, creds } = getControlProvider();
  const effectiveVision = creds.visionEnabled;
  const runSessionObj = () => findAgentById(sessionId) ?? activeAgent();
  const initialGoalText = runtimeState.liveOriginalGoal || runSessionObj()?.prompt || "";
  const runUnlockedGroups = new Set<ExecutionToolsetGroup>();
  runtimeState.activeUnlockedToolGroups = runUnlockedGroups;
  runtimeState.activeToolsetChangedFlag = false;
  const buildControlTools = (voiceMode: boolean) =>
    getToolsForMode(effectiveVision, {
      executionMode: !voiceMode,
      slimExecutionTools: false,
      compactDescriptions: !voiceMode,
    });
  let lastControlVoiceMode = isVoiceInteractionMode();
  let tools = buildControlTools(lastControlVoiceMode);
  const controlDualSpeed = new DualSpeedExecutionController({
    initialLane: classifyExecutionPromptLane(initialGoalText),
  });
  let lastContextVersion = workspaceContextVersion();
  let promptParts = buildSystemPromptParts(
    effectiveVision,
    false,
    initialGoalText,
    sessionId,
  );
  let baseSystemPrompt = buildSystemPrompt(
    effectiveVision,
    false,
    initialGoalText,
    sessionId,
  );
  controlInputGuard.reset(Date.now());

  const abortCtrl = new AbortController();
  runtimeState.currentAbort = abortCtrl;
  runtimeState.runningSessionId = sessionId;
  const signalRef = abortCtrl.signal;

  agentStatus.set("running");
  let handoffToSpeech = false;
  let pointedToTarget = false;
  let lastAnnotatedTarget: {
    x: number;
    y: number;
    width: number;
    height: number;
    label: string;
    style?: Exclude<ScreenAnnotationStyle, "auto">;
  } | null = null;
  let lastWrittenNoteText = "";
  let spokeInPreviousToolTurn = false;
  let turnCount = 0;
  let runUsedWebSearch = false;
  let runUsedWebFetch = false;
  let runUsedSubstantiveTool = false;
  let runHadToolFailure = false;
  let hasRunGuiActionInRun = false;
  let takeoverPausedInRun = false;
  let takeoverWatchTimer: ReturnType<typeof setInterval> | null = null;
  let takeoverWatchInFlight = false;
  let takeoverConfirmStreak = 0;
  let lastControlTakeoverMeta: Record<string, unknown> | null = null;
  const runFetchedSources: Array<{ title: string; url: string; content: string }> = [];
  const runStartedAt = Date.now();
  const activeModelName = (creds.model || preset.defaultModel || "").trim();

  const stopTakeoverWatcher = () => {
    takeoverConfirmStreak = 0;
    if (takeoverWatchTimer) {
      clearInterval(takeoverWatchTimer);
      takeoverWatchTimer = null;
    }
  };

  const pauseControlRunForTakeover = (remainingCalls?: ToolCall[]) => {
    stopTakeoverWatcher();
    takeoverPausedInRun = true;
    runtimeState.liveHadUserCorrection = true;
    updateAgent(sessionId, (prev) => ({ ...prev, hadUserCorrection: true }));
    if (remainingCalls && remainingCalls.length > 0) {
      appendMissingToolPlaceholders(
        remainingCalls,
        "Paused automatically because the user moved the physical mouse to take over.",
      );
    }
    runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);
    void Native.cancelActiveExecution().catch(() => undefined);
    releaseSpatialCursorDwell({ force: true });
    hideVirtualCursor();
    if (runId === runtimeState.activeRunId) {
      replayStage.set("idle");
      agentStatus.set("paused");
      agentStatusText.set("检测到手动操作已暂停，点继续恢复");
      flashCursorStatus("已暂停");
      playSfx("stop");
      appendTimeline({
        kind: "system",
        title: "检测到手动操作，已自动暂停",
        detail: "已保留当前进度与任务计划，避免抢夺光标。忙完后点击「继续」或补充指示即可接着执行。",
      });
    }
    logEvent({
      level: "info",
      module: "session",
      event: "session.paused_human_takeover",
      sessionId,
      runId: traceRunId,
      mode: traceMode,
      ok: true,
      durationMs: Date.now() - runStartedAt,
      msg: "Paused control run automatically due to physical mouse takeover",
      data: {
        turns: turnCount,
        planSteps: liveTaskPlan().length,
        thresholdPx: HUMAN_TAKEOVER_THRESHOLD_PX,
        ...(lastControlTakeoverMeta ?? {}),
      },
    });
  };

  const ensureTakeoverWatcher = () => {
    if (takeoverWatchTimer || !settings().mouseTakeoverGuard) return;
    takeoverWatchTimer = setInterval(() => {
      if (
        takeoverWatchInFlight ||
        takeoverPausedInRun ||
        runtimeState.activeAnnotateScreenDepth > 0 ||
        !hasRunGuiActionInRun ||
        !settings().mouseTakeoverGuard ||
        signalRef.aborted ||
        runId !== runtimeState.activeRunId
      ) {
        takeoverConfirmStreak = 0;
        return;
      }
      takeoverWatchInFlight = true;
      void Native.checkHumanTakeover(HUMAN_TAKEOVER_THRESHOLD_PX)
        .then((res) => {
          const decision = shouldConfirmHumanTakeover(res, takeoverConfirmStreak);
          takeoverConfirmStreak = decision.nextStreak;
          if (decision.confirm && !takeoverPausedInRun && !signalRef.aborted && runId === runtimeState.activeRunId) {
            lastControlTakeoverMeta = {
              trigger: decision.reason ?? "watcher",
              distance: Math.round(res?.distance ?? 0),
              cursorX: Math.round(res?.cursorX ?? 0),
              cursorY: Math.round(res?.cursorY ?? 0),
              physicalEventVerified: Boolean(res?.physicalEventVerified),
              physicalMoveEvents: res?.physicalMoveEvents ?? 0,
              physicalDragOrClick: Boolean(res?.physicalDragOrClick),
            };
            takeoverPausedInRun = true;
            controlInputGuard.invalidate("human_takeover");
            void Native.cancelActiveExecution().catch(() => undefined);
            runtimeState.currentControlStepAbort?.abort("human_takeover");
          }
        })
        .catch(() => undefined)
        .finally(() => {
          takeoverWatchInFlight = false;
        });
    }, HUMAN_TAKEOVER_WATCH_INTERVAL_MS);
  };

  let controlSpeechScheduler: LiveSpeechBeatScheduler | null = null;
  let controlBeatSeq = 0;
  let activeControlBeatId = 0;
  const controlHandBus = new HandMotorBus({
    softLiftSink: () => Native.softFinishActiveStroke().catch(() => undefined),
    hardAbortSink: () => Native.cancelActiveExecution().catch(() => undefined),
  });
  const controlVisualSync = effectiveVision
    ? new LiveVisualSyncController({
        onExternalSceneShift: () => {
          const sched = controlSpeechScheduler as LiveSpeechBeatScheduler | null;
          if (sched && activeControlBeatId > 0) {
            sched.supersedeOlderBeats(activeControlBeatId, "visual_scene_shift");
          }
        },
        onMidActionAnomaly: (anomaly) => {
          controlHandBus.supersedeOlderBeats(activeControlBeatId + 1, {
            softLiftActive: true,
            reason: anomaly.summary,
          });
          const sched = controlSpeechScheduler as LiveSpeechBeatScheduler | null;
          if (sched && activeControlBeatId > 0) {
            sched.supersedeOlderBeats(activeControlBeatId + 1, "mid_action_anomaly");
          }
        },
        onClearStaleAnnotation: () => {
          setCursorCircleHoldActive(false);
          lastAnnotatedTarget = null;
          void Native.annotateScreen({ x: 0, y: 0, style: "clear" }).catch(() => undefined);
        },
      })
    : null;
  controlVisualSync?.onFrameAnchored(runtimeState.lastFrontmostApp);
  controlVisualSync?.start();

  const ensureControlSpeechScheduler = (): LiveSpeechBeatScheduler => {
    if (!controlSpeechScheduler) {
      controlSpeechScheduler = new LiveSpeechBeatScheduler({
        turnGen: nextLocalTurnGen(),
        enableStandalonePolling: true,
        onStandaloneSpeakingChange: (speaking) => {
          outcomeSpeaking.set(speaking);
          if (speaking) {
            if (!realtimeLiveActive()) {
              setCursorActivity({
                id: "standalone_speak",
                label: "正在说话…",
                mode: "live",
                priority: CURSOR_PRIORITY.STANDALONE_SPEAK,
                keepDetached: false,
                isWork: true,
              });
            }
          } else {
            clearCursorActivity("standalone_speak");
          }
        },
      });
    }
    return controlSpeechScheduler;
  };

  const speakControlBeat = (
    rawText: string,
    opts: {
      beatId: number;
      droppable: boolean;
      toneInstruct?: string;
      contextHint?: string;
      allowSystemFallback?: boolean;
    },
  ): boolean => {
    const clean = rawText.trim();
    if (!clean || !settings().autoSpeakOutcome) return false;
    if (isTtsReady() && !realtimeLiveActive()) {
      const scheduler = ensureControlSpeechScheduler();
      scheduler.supersedeOlderBeats(opts.beatId, opts.droppable ? "control_beat" : "control_final");
      const voice = settings().localTtsVoice || "Vivian";
      let lockedTone: string | null = null;
      let queuedAny = false;
      const chunker = new StreamingSpeechChunker({
        onClause: (clause, explicitTone) => {
          if (!clause.trim()) return;
          const resolved = resolveBeatClauseInstruct({
            clause,
            explicitToneInstruct: explicitTone ?? opts.toneInstruct ?? null,
            lockedBeatInstruct: lockedTone,
            contextHint: opts.contextHint ?? "",
            voiceId: voice,
          });
          lockedTone = resolved.nextLockedBeatInstruct;
          const id = scheduler.enqueue({
            turnGen: scheduler.turnGen,
            beatId: opts.beatId,
            clause,
            voice,
            instruct: resolved.instruct,
            droppable: opts.droppable,
            allowContinuityBridge: !(explicitTone ?? opts.toneInstruct),
            onDispatched: (accepted) => {
              if (accepted) {
                outcomeSpeaking.set(true);
              }
            },
          });
          if (id > 0) queuedAny = true;
        },
      });
      chunker.push(clean);
      chunker.flush();
      return queuedAny;
    }
    void speakTextIfReady(
      clean,
      false,
      undefined,
      opts.toneInstruct,
      opts.contextHint,
      Boolean(opts.allowSystemFallback),
    );
    return true;
  };

  logEvent({
    level: "info",
    module: "session",
    event: "session.start",
    sessionId,
    runId: traceRunId,
    mode: traceMode,
    msg: `Started ${traceMode} run (${activeModelName || preset.id})`,
    data: {
      provider: preset.id,
      model: activeModelName,
      visionEnabled: effectiveVision,
      interactionMode: settings().interactionMode,
      promptPreview: (runtimeState.liveOriginalGoal || runSessionObj()?.prompt || "").slice(0, 140),
    },
  });

  const triggerSpeculativeCursorPreMove = async (target: {
    x: number;
    y: number;
    coordinateSpace: "normalized" | "logical" | "image";
    screen?: number;
  }) => {
    const resolved = resolveTargetCoords({
      x: target.x,
      y: target.y,
      coordinateSpace: target.coordinateSpace,
      screen: target.screen,
    });
    const useLogical = resolved.coordinateSpace !== "image";
    await Native.mouseAction({
      action: "move",
      x: resolved.coordinateSpace === "image" ? target.x : resolved.logicalX,
      y: resolved.coordinateSpace === "image" ? target.y : resolved.logicalY,
      coordinateSpace: useLogical ? "logical" : "image",
      imageWidth: !useLogical ? resolved.screenMeta?.imageWidth : undefined,
      imageHeight: !useLogical ? resolved.screenMeta?.imageHeight : undefined,
      logicalOriginX: !useLogical ? resolved.screenMeta?.logicalOriginX : undefined,
      logicalOriginY: !useLogical ? resolved.screenMeta?.logicalOriginY : undefined,
      logicalWidth: !useLogical ? resolved.screenMeta?.logicalWidth : undefined,
      logicalHeight: !useLogical ? resolved.screenMeta?.logicalHeight : undefined,
      speed: resolveEffectiveActionSpeed(),
      skipAxProbe: true,
    });
  };


  return {
    runId,
    sessionId,
    forceSpeakOutcome,
    isReplay,
    traceRunId,
    traceMode,
    s,
    get preset() { return preset; }, set preset(v) { preset = v; },
    get creds() { return creds; }, set creds(v) { creds = v; },
    effectiveVision,
    runSessionObj,
    initialGoalText,
    runUnlockedGroups,
    buildControlTools,
    get lastControlVoiceMode() { return lastControlVoiceMode; }, set lastControlVoiceMode(v) { lastControlVoiceMode = v; },
    get tools() { return tools; }, set tools(v) { tools = v; },
    controlDualSpeed,
    get lastContextVersion() { return lastContextVersion; }, set lastContextVersion(v) { lastContextVersion = v; },
    get promptParts() { return promptParts; }, set promptParts(v) { promptParts = v; },
    get baseSystemPrompt() { return baseSystemPrompt; }, set baseSystemPrompt(v) { baseSystemPrompt = v; },
    abortCtrl,
    signalRef,
    get handoffToSpeech() { return handoffToSpeech; }, set handoffToSpeech(v) { handoffToSpeech = v; },
    get pointedToTarget() { return pointedToTarget; }, set pointedToTarget(v) { pointedToTarget = v; },
    get lastAnnotatedTarget() { return lastAnnotatedTarget; }, set lastAnnotatedTarget(v) { lastAnnotatedTarget = v; },
    get lastWrittenNoteText() { return lastWrittenNoteText; }, set lastWrittenNoteText(v) { lastWrittenNoteText = v; },
    get spokeInPreviousToolTurn() { return spokeInPreviousToolTurn; }, set spokeInPreviousToolTurn(v) { spokeInPreviousToolTurn = v; },
    get turnCount() { return turnCount; }, set turnCount(v) { turnCount = v; },
    get runUsedWebSearch() { return runUsedWebSearch; }, set runUsedWebSearch(v) { runUsedWebSearch = v; },
    get runUsedWebFetch() { return runUsedWebFetch; }, set runUsedWebFetch(v) { runUsedWebFetch = v; },
    get runUsedSubstantiveTool() { return runUsedSubstantiveTool; }, set runUsedSubstantiveTool(v) { runUsedSubstantiveTool = v; },
    get runHadToolFailure() { return runHadToolFailure; }, set runHadToolFailure(v) { runHadToolFailure = v; },
    get hasRunGuiActionInRun() { return hasRunGuiActionInRun; }, set hasRunGuiActionInRun(v) { hasRunGuiActionInRun = v; },
    get takeoverPausedInRun() { return takeoverPausedInRun; }, set takeoverPausedInRun(v) { takeoverPausedInRun = v; },
    get takeoverWatchTimer() { return takeoverWatchTimer; }, set takeoverWatchTimer(v) { takeoverWatchTimer = v; },
    get takeoverWatchInFlight() { return takeoverWatchInFlight; }, set takeoverWatchInFlight(v) { takeoverWatchInFlight = v; },
    get takeoverConfirmStreak() { return takeoverConfirmStreak; }, set takeoverConfirmStreak(v) { takeoverConfirmStreak = v; },
    get lastControlTakeoverMeta() { return lastControlTakeoverMeta; }, set lastControlTakeoverMeta(v) { lastControlTakeoverMeta = v; },
    runFetchedSources,
    runStartedAt,
    activeModelName,
    stopTakeoverWatcher,
    pauseControlRunForTakeover,
    ensureTakeoverWatcher,
    get controlSpeechScheduler() { return controlSpeechScheduler; }, set controlSpeechScheduler(v) { controlSpeechScheduler = v; },
    get controlBeatSeq() { return controlBeatSeq; }, set controlBeatSeq(v) { controlBeatSeq = v; },
    get activeControlBeatId() { return activeControlBeatId; }, set activeControlBeatId(v) { activeControlBeatId = v; },
    controlHandBus,
    controlVisualSync,
    ensureControlSpeechScheduler,
    speakControlBeat,
    triggerSpeculativeCursorPreMove,
  };
}

export type ControlLoopCtx = ReturnType<typeof createControlLoopCtx>;
