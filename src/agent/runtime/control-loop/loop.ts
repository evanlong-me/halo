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

export async function runLoop(
  runId: number,
  sessionId: string,
  forceSpeakOutcome = false,
  isReplay = false,
): Promise<void> {
  if (runId !== runtimeState.activeRunId) return;

  const traceRunId = createRunId(isReplay ? "replay" : "run");
  const traceMode = isReplay ? "replay" : "control";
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
      slimExecutionTools: !voiceMode,
      promptHint: runtimeState.liveOriginalGoal || runSessionObj()?.prompt || "",
      extraToolGroups: runUnlockedGroups,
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

  try {
    while (true) {
      const controlTurnBeatId = ++controlBeatSeq;
      activeControlBeatId = controlTurnBeatId;
      let controlTurnSuperseded = false;
      let controlStepMutatedScreen = false;
      let controlStepLaunchedApp = false;
      const advanceControlBeat = (reason: string) => {
        if (controlTurnBeatId > 1 && !controlTurnSuperseded && controlSpeechScheduler) {
          controlTurnSuperseded = true;
          controlSpeechScheduler.supersedeOlderBeats(controlTurnBeatId, reason);
        }
      };

      const executeControlToolWithVisualSync = async (
        tc: ToolCall,
        onDriftHalt?: () => void,
      ): Promise<ToolExecOutcome> => {
        if (controlVisualSync && isVisibleDesktopActionTool(tc.name)) {
          const guard = await controlVisualSync.checkPreActionGuard({
            toolName: tc.name,
            stepAlreadyMutatedScreen: controlStepMutatedScreen,
            batchLaunchedApp: controlStepLaunchedApp,
          });
          if (!guard.allow) {
            onDriftHalt?.();
            advanceControlBeat("visual_drift_guard");
            const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
            if (fresh) {
              controlVisualSync.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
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
        const trackSelfVisual = Boolean(controlVisualSync && isVisibleDesktopActionTool(tc.name));
        if (trackSelfVisual) controlVisualSync!.beginSelfAction(tc.name);
        try {
          const runMotorAction = () => executeTool(tc.name, tc.arguments, signalRef);
          let res: ToolExecOutcome;
          if (isVisibleDesktopActionTool(tc.name)) {
            const busOutcome = await controlHandBus.enqueue<ToolExecOutcome>({
              id: tc.id,
              beatId: activeControlBeatId,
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
                controlVisualSync?.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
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
              controlVisualSync?.markAnnotationActive(!isVisualTeardownToolCall(tc.name, tc.arguments));
            }
          }
          return res;
        } finally {
          if (trackSelfVisual) {
            controlVisualSync!.endSelfAction({ updatedFrontmostApp: runtimeState.lastFrontmostApp });
          }
        }
      };
      if (signalRef.aborted || runId !== runtimeState.activeRunId) {
        if (runId === runtimeState.activeRunId) {
          agentStatus.set("idle");
          agentStatusText.set("已停止");
        }
        return;
      }

      // Hot-refresh Skills / MCP tools / Agent prompt if workspace, Execution/Voice mode, or unlocked toolsets updated
      const curCtxVer = workspaceContextVersion();
      const curControlVoiceMode = isVoiceInteractionMode();
      if (
        curCtxVer !== lastContextVersion ||
        curControlVoiceMode !== lastControlVoiceMode ||
        runtimeState.activeToolsetChangedFlag
      ) {
        lastContextVersion = curCtxVer;
        lastControlVoiceMode = curControlVoiceMode;
        runtimeState.activeToolsetChangedFlag = false;
        tools = buildControlTools(curControlVoiceMode);
        promptParts = buildSystemPromptParts(
          effectiveVision,
          false,
          runtimeState.liveOriginalGoal || runSessionObj()?.prompt || "",
          sessionId,
        );
        baseSystemPrompt = buildSystemPrompt(
          effectiveVision,
          false,
          runtimeState.liveOriginalGoal || runSessionObj()?.prompt || "",
          sessionId,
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
        if (signalRef.aborted || runId !== runtimeState.activeRunId) return;
        runtimeState.liveMessages.push(steerMsg);
      }

      turnCount += 1;
      const traceTurnId = createTurnId(traceRunId, turnCount);
      patchActiveLogContext({ turnId: traceTurnId, step: turnCount });

      // Refresh control provider slot (model / thinkingLevel) so mid-task setting edits take effect immediately.
      const latestCtrl = getControlProvider();
      preset = latestCtrl.preset;
      creds = latestCtrl.creds;

      // Always heal history before compaction/model call to guarantee valid tool_calls pairing.
      // Long tasks have NO hard step limit; rolling context compaction keeps memory & tokens bounded indefinitely.
      runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);

      const compacted = await compactConversationIfNeeded({
        preset,
        creds,
        baseSystemPrompt,
        messages: runtimeState.liveMessages,
        existingSummary: runtimeState.liveMemorySummary,
        compactedCount: runtimeState.liveCompactedCount,
        originalGoal: runtimeState.liveOriginalGoal,
        plan: liveTaskPlan(),
        signal: signalRef,
      });

      if (compacted.usage) {
        recordSessionTokenUsage(sessionId, compacted.usage, activeModelName, {
          baseUrl: resolveEffectiveBaseUrl(preset, creds),
          defaultBaseUrl: preset.defaultBaseUrl,
          providerId: preset.id,
        });
      }
      if (signalRef.aborted || runId !== runtimeState.activeRunId) return;

      runtimeState.liveMessages = compacted.messages;
      if (compacted.compacted) {
        runtimeState.liveMemorySummary = compacted.memorySummary;
        runtimeState.liveCompactedCount = compacted.compactedCount;
        schedulePersistContinuousConversation();
        logEvent({
          level: "info",
          module: "session",
          event: "context.compacted",
          sessionId,
          runId: traceRunId,
          turnId: traceTurnId,
          step: turnCount,
          mode: traceMode,
          ok: true,
          msg: `Auto-compacted long-task context (${compacted.compactedCount} msgs archived)`,
          data: {
            compactedCount: compacted.compactedCount,
            remainingMessages: runtimeState.liveMessages.length,
            summaryChars: runtimeState.liveMemorySummary.length,
          },
        });
      }

      const currentSession = runSessionObj();
      const recorded = currentSession?.recordedSteps.length ?? 0;
      const planCursorLabel = buildPlanProgressLabel("思考中…");
      agentStatusText.set(
        liveTaskPlan().length > 0
          ? planCursorLabel
          : recorded > 0
            ? `${activeModelName} · 已记录 ${recorded} 步`
            : activeModelName || "执行中…",
      );
      setCursorStatus(planCursorLabel, undefined, "spinner");

      const controlExecutionMode = !isVoiceInteractionMode();
      if (turnCount === 1 && controlExecutionMode && getDecisionProvider().configured) {
        const laneDecision = await judgeTurnExecutionLane({
          sessionId,
          goal: runtimeState.liveOriginalGoal || runSessionObj()?.prompt || "",
          frontmostApp: runtimeState.lastFrontmostApp,
          signal: signalRef,
        }).catch(() => null);
        if (laneDecision?.confident) {
          controlDualSpeed.applyDecisionLaneVerdict(laneDecision.lane);
        }
      }
      const controlSpeedChoice = controlDualSpeed.resolveThinkingLevel({
        executionMode: controlExecutionMode,
        fastThinkingLevel: latestCtrl.fastThinkingLevel,
        deepThinkingLevel: latestCtrl.thinkingLevel,
      });
      const controlEscalationNote = controlDualSpeed.consumeEscalationNote();
      const controlPromptCacheKey = `halo:continuous:${controlExecutionMode ? "exec" : "voice"}`;
      // In Execution Mode, avoid repeating `originalGoal` inside a moving trailing `[Runtime Context]`
      // so normal steps have `dynamicTail === ""` -> 100% pure append-only Prefix KV-Cache reuse!
      const splitPrompt = buildSplitSystemPrompt(promptParts.staticPrefix, runtimeState.liveMemorySummary, {
        originalGoal: controlExecutionMode ? "" : runtimeState.liveOriginalGoal,
        plan: liveTaskPlan(),
        extraDynamicSections: [
          ...promptParts.dynamicSections,
          controlEscalationNote,
        ].filter(Boolean),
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
        if (signalRef.aborted || runId !== runtimeState.activeRunId) return;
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
      const onTextDelta = (delta: string) => {
        if (!delta || signalRef.aborted || runId !== runtimeState.activeRunId) return;
        if (!llmFirstDeltaAt) llmFirstDeltaAt = Date.now();
        streamRawText += delta;
        const elapsed = Date.now() - lastStreamPaintAt;
        if (elapsed >= 65) {
          flushStreamPreview();
        } else if (!streamFlushTimer) {
          streamFlushTimer = setTimeout(flushStreamPreview, 65 - elapsed);
        }
      };

      const onToolCallStart = (toolName: string) => {
        if (signalRef.aborted || runId !== runtimeState.activeRunId) return;
        if (!llmFirstDeltaAt) llmFirstDeltaAt = Date.now();
        const label = friendlyToolStatus(toolName);
        agentStatusText.set(label);
        setCursorStatus(label, undefined, "spinner");
      };

      const controlStepAbort = new AbortController();
      runtimeState.currentControlStepAbort = controlStepAbort;
      const onParentAbortForControl = () => controlStepAbort.abort("cancelled");
      signalRef.addEventListener("abort", onParentAbortForControl, { once: true });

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
            const activeCtrlSched = controlSpeechScheduler as LiveSpeechBeatScheduler | null;
            if (
              (spokeInPreviousToolTurn ||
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
          !signalRef.aborted &&
          !controlStepAbort.signal.aborted &&
          !takeoverPausedInRun &&
          runId === runtimeState.activeRunId &&
          !streamActionQueue.hasStreamedActions,
        performPreMove: triggerSpeculativeCursorPreMove,
      });

      const onToolCallDelta = (toolName: string, partialArgsJson: string, index: number) => {
        if (signalRef.aborted || controlStepAbort.signal.aborted || runId !== runtimeState.activeRunId) return;
        controlSpecCursor.onToolCallDelta(toolName, partialArgsJson, index);
      };

      const onToolCallReady = (tc: ToolCall) => {
        if (signalRef.aborted || controlStepAbort.signal.aborted || runId !== runtimeState.activeRunId) return;
        if (!llmFirstDeltaAt) llmFirstDeltaAt = Date.now();
        controlSpecCursor.dispose();
        streamActionQueue.enqueueFromStream(tc);
      };

      try {
        response = await callModel({
          preset,
          creds,
          systemPrompt: splitPrompt.staticPrefix,
          systemPromptDynamic: splitPrompt.dynamicTail || undefined,
          promptCacheKey: controlPromptCacheKey,
          messages: runtimeState.liveMessages,
          tools,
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
          takeoverPausedInRun
        ) {
          pauseControlRunForTakeover();
          return;
        }
        // Mid-run user steering aborted this stale LLM turn: immediately loop around to consume
        // `runtimeState.livePendingSteers` + fresh screen frame without losing task context or plan!
        if (
          controlStepAbort.signal.aborted &&
          controlStepAbort.signal.reason === "steered" &&
          !signalRef.aborted &&
          runId === runtimeState.activeRunId
        ) {
          continue;
        }
        if (!signalRef.aborted && runId === runtimeState.activeRunId && isContextOverflowError(callErr)) {
          llmCompactedRetry = true;
          logEvent({
            level: "warn",
            module: "llm",
            event: "llm.context_overflow_retry",
            sessionId,
            runId: traceRunId,
            turnId: traceTurnId,
            step: turnCount,
            mode: traceMode,
            msg: `Context overflow on ${activeModelName || preset.id}; compacting & retrying`,
            data: { provider: preset.id, model: activeModelName },
          });
          streamRawText = "";
          agentStatusText.set("整理对话记录…");
          setCursorStatus("整理上下文…");
          const forced = await compactConversationIfNeeded({
            preset,
            creds,
            baseSystemPrompt,
            messages: runtimeState.liveMessages,
            existingSummary: runtimeState.liveMemorySummary,
            compactedCount: runtimeState.liveCompactedCount,
            originalGoal: runtimeState.liveOriginalGoal,
            plan: liveTaskPlan(),
            signal: controlStepAbort.signal,
            force: true,
          });
          if (forced.usage) {
            recordSessionTokenUsage(sessionId, forced.usage, activeModelName, {
              baseUrl: resolveEffectiveBaseUrl(preset, creds),
              defaultBaseUrl: preset.defaultBaseUrl,
              providerId: preset.id,
            });
          }
          if (signalRef.aborted || runId !== runtimeState.activeRunId) return;
          if (controlStepAbort.signal.aborted && controlStepAbort.signal.reason === "steered") {
            continue;
          }
          runtimeState.liveMessages = forced.messages;
          runtimeState.liveMemorySummary = forced.memorySummary;
          runtimeState.liveCompactedCount = forced.compactedCount;
          schedulePersistContinuousConversation();
          setCursorStatus(buildPlanProgressLabel("思考中…"));
          const retrySplit = buildSplitSystemPrompt(promptParts.staticPrefix, runtimeState.liveMemorySummary, {
            originalGoal: runtimeState.liveOriginalGoal,
            plan: liveTaskPlan(),
            extraDynamicSections: promptParts.dynamicSections,
          });
          response = await callModel({
            preset,
            creds,
            systemPrompt: retrySplit.staticPrefix,
            systemPromptDynamic: retrySplit.dynamicTail,
            messages: runtimeState.liveMessages,
            tools,
            signal: controlStepAbort.signal,
            onTextDelta,
            onToolCallStart,
          });
        } else {
          logEvent({
            level: "error",
            module: "llm",
            event: "llm.call_error",
            sessionId,
            runId: traceRunId,
            turnId: traceTurnId,
            step: turnCount,
            mode: traceMode,
            ok: false,
            durationMs: Date.now() - llmStartedAt,
            msg: `Model call failed (${preset.id}/${activeModelName})`,
            data: { provider: preset.id, model: activeModelName, thinkingLevel: creds.thinkingLevel },
            error: callErr,
          });
          throw callErr;
        }
      } finally {
        signalRef.removeEventListener("abort", onParentAbortForControl);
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
        sessionId,
        runId: traceRunId,
        turnId: traceTurnId,
        step: turnCount,
        mode: traceMode,
        ok: true,
        durationMs: Date.now() - llmStartedAt,
        msg: `${activeModelName || preset.id} replied (${response.toolCalls.length} tools, ${Date.now() - llmStartedAt}ms)`,
        data: {
          provider: preset.id,
          model: activeModelName,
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
          toolCalls: response.toolCalls.map((t) => t.name).slice(0, 8),
          ...(llmCompactedRetry ? { compacted: true } : {}),
        },
      });

      if (response.usage) {
        recordSessionTokenUsage(sessionId, response.usage, activeModelName, {
          baseUrl: resolveEffectiveBaseUrl(preset, creds),
          defaultBaseUrl: preset.defaultBaseUrl,
          providerId: preset.id,
        });
      }
      if (signalRef.aborted || runId !== runtimeState.activeRunId) return;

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
        pointedToTarget = triggerCursorPointFromTag(parsedPoint, undefined, sessionId);
      }

      if (response.toolCalls.length === 0) {
        // Mark any still-in-progress plan steps cleanly if the model wrapped up
        if (liveTaskPlan().some((st) => st.status === "in_progress")) {
          liveTaskPlan.update((prev) =>
            prev.map((st) => (st.status === "in_progress" ? { ...st, status: "done" } : st)),
          );
        }
        if (displayText) {
          saveSessionOutcome(sessionId, displayText);
        }
        const prePromoteSession = runSessionObj();
        const recordedStepCount = prePromoteSession?.recordedSteps.length ?? 0;
        const shouldPersist =
          isSessionPersisted(sessionId) ||
          shouldPersistTaskAsAction({
            recordedStepCount,
            usedSubstantiveTool: runUsedSubstantiveTool,
            usedWebSearch: runUsedWebSearch,
            planStepCount: liveTaskPlan().length,
            turnCount,
            outcomeText: displayText || prePromoteSession?.lastOutcome || "",
          });
        if (shouldPersist) {
          promoteEphemeralAgent(sessionId, recordedStepCount > 0 ? "desktop" : "deep");
        }
        if (displayText) {
          const completedSession = runSessionObj();
          schedulePostTaskEvolution({
            session: isSessionPersisted(sessionId) ? completedSession : null,
            userPrompt: runtimeState.liveOriginalGoal || completedSession?.prompt || "",
            assistantReply: displayText,
            usedWebSearch: runUsedWebSearch,
            usedWebFetch: runUsedWebFetch,
            fetchedSources: runFetchedSources,
            hadUserCorrection: runtimeState.liveHadUserCorrection,
            correctionNotes: [...runtimeState.liveCorrectionNotes],
            recoveredFromErrors: runHadToolFailure,
            onUsage: (u, bgModel) =>
              recordSessionTokenUsage(sessionId, u, bgModel, { isBackground: true }),
          });
        }
        const completedNow = Date.now();
        const completedSession = runSessionObj();
        runtimeState.lastCompletedAt = completedNow;
        runtimeState.lastCompletedApp = runtimeState.lastFrontmostApp;
        recordTaskEcho({
          sessionId,
          prompt: runtimeState.liveOriginalGoal || completedSession?.prompt || "",
          outcome: displayText || completedSession?.lastOutcome || "",
          app: runtimeState.lastFrontmostApp,
          completedAt: completedNow,
        });
        playSfx("done");
        if (displayText && !spokeInPreviousToolTurn) {
          const lastUserText =
            runtimeState.liveOriginalGoal ||
            ([...runtimeState.liveMessages].reverse().find((m) => m.role === "user")?.text ?? "");
          // If an earlier tool call already traced an annotation, gently extend its hold
          // WITHOUT re-drawing or flashing it from scratch!
          if (lastAnnotatedTarget && parsedPoint.x === null) {
            setCursorCircleHoldActive(true);
            refreshVirtualCursorCircleHold(5.6);
          }
          if (isVoiceInteractionMode()) {
            handoffToSpeech = true;
            const spokenText = extractSpokenSummary(displayText) || displayText;
            speakControlBeat(spokenText, {
              beatId: controlTurnBeatId,
              droppable: false,
              toneInstruct: parsedTone.toneInstruct ?? undefined,
              contextHint: lastUserText,
              allowSystemFallback: forceSpeakOutcome,
            });
          } else if (!lastAnnotatedTarget && !pointedToTarget) {
            const mainState = Window.get("main")?.state();
            const mainVisibleAndFocused = Boolean(mainState?.visible && mainState?.focused);
            if (!mainVisibleAndFocused) {
              void showSilentVisualFallbackNote(displayText);
            }
          }
        }
        if (runId === runtimeState.activeRunId) {
          replayStage.set("idle");
          if (!signalRef.aborted) {
            agentStatus.set("idle");
            agentStatusText.set("已完成");
            if (!handoffToSpeech && !pointedToTarget && !lastAnnotatedTarget) {
              flashCursorStatus("已完成");
            }
          }
        }
        logEvent({
          level: "info",
          module: "session",
          event: "session.complete",
          sessionId,
          runId: traceRunId,
          mode: traceMode,
          ok: true,
          durationMs: Date.now() - runStartedAt,
          msg: `Completed ${traceMode} run in ${turnCount} turn(s)`,
          data: { turns: turnCount, recordedSteps: recordedStepCount, hadToolFailure: runHadToolFailure },
        });
        return;
      }

      // Reset per-turn simultaneous-speech guard whenever a new tool batch begins
      spokeInPreviousToolTurn = false;
      let ranGuiMutationInBatch = false;
      let ranAppLaunchInBatch = false;
      let ranWaitInBatch = false;
      let capturedScreenAfterGuiMutation = false;
      let controlExecutedGuiCount = 0;
      let controlLastGuiToolName: string | undefined;
      let controlLastGuiToolArgs: Record<string, unknown> | undefined;
      let controlLastGuiHitRole: string | undefined;
      let controlBatchFrontmostChanged = false;
      let controlBatchGuiTrace: GuiActionTraceMeta | null = null;
      let controlBatchGuiOk = true;
      const controlFrontmostBefore = runtimeState.lastFrontmostApp;

      const toolGroups = partitionToolCallBatch(response.toolCalls);
      let processedCount = 0;

      for (const group of toolGroups) {
        if (signalRef.aborted || runId !== runtimeState.activeRunId) {
          appendMissingToolPlaceholders(
            response.toolCalls.slice(processedCount),
            "Task stopped by user before tool execution.",
          );
          if (runId === runtimeState.activeRunId) {
            batch(() => {
              agentStatus.set("idle");
              agentStatusText.set("已停止");
            });
          }
          return;
        }

        // If the user sent a live steering edit mid-batch, skip obsolete remaining tools immediately!
        if (processedCount > 0 && runtimeState.livePendingSteers.length > 0) {
          appendMissingToolPlaceholders(
            response.toolCalls.slice(processedCount),
            "User updated the task mid-run; skipped remaining obsolete tools to adapt immediately.",
          );
          break;
        }

        // High-concurrency read-only tool group (parallel web_search / web_fetch / kb_search / get_ui_tree)
        if (group.parallel && group.calls.length >= 2) {
          batch(() => {
            if (replayStage() === "intent") {
              replayStage.set("steps");
            }
            agentStatusText.set(`并行执行 ${group.calls.length} 项查询…`);
          });
          // Register each concurrent tool as its own slot so the cursor displays ONE compact line + `+N` badge
          clearCursorActivity("fg_task");
          for (const tc of group.calls) {
            const hint = cursorHintForTool(tc.name, tc.arguments) ?? friendlyToolStatus(tc.name);
            setCursorActivity({
              id: `tool:${tc.id}`,
              label: hint,
              mode: "spinner",
              priority: CURSOR_PRIORITY.FOREGROUND_TASK,
              keepDetached: true,
              isWork: true,
            });
          }

          const settled = await runWithConcurrencyLimit(
            group.calls,
            MAX_CONCURRENT_TOOLS,
            async (tc) => {
              try {
                const res = await executeTool(tc.name, tc.arguments, signalRef, {
                  skipCursorHint: true,
                });
                return { tc, result: res, error: null as unknown };
              } catch (err) {
                return { tc, result: null as ToolExecOutcome | null, error: err };
              } finally {
                clearCursorActivity(`tool:${tc.id}`);
              }
            },
          );
          clearCursorActivitiesByPrefix("tool:");
          if (runId !== runtimeState.activeRunId) return;

          batch(() => {
            for (const entry of settled) {
              const { tc, result, error } = entry;
              if (error || !result) {
                const msg = error instanceof Error ? error.message : String(error ?? "Tool execution failed");
                runHadToolFailure = true;
                appendTimeline({ kind: "tool", title: `${tc.name} 失败`, detail: msg, ok: false });
                runtimeState.liveMessages.push({
                  role: "tool",
                  toolCallId: tc.id,
                  toolName: tc.name,
                  content: JSON.stringify({ error: msg }),
                });
                continue;
              }
              if (tc.name === "capture_screen" && result.ok && ranGuiMutationInBatch) {
                capturedScreenAfterGuiMutation = true;
              }
              if (isSubstantiveActionTool(tc.name)) {
                runUsedSubstantiveTool = true;
                promoteEphemeralAgent(sessionId, "deep");
              }
              if (tc.name === "web_search" && result.ok) {
                runUsedWebSearch = true;
              } else if (tc.name === "web_fetch" && result.ok) {
                runUsedWebFetch = true;
                try {
                  const parsedFetch = JSON.parse(result.content) as {
                    title?: string;
                    url?: string;
                    content?: string;
                  };
                  if (parsedFetch.url && parsedFetch.content && runFetchedSources.length < 3) {
                    runFetchedSources.push({
                      title: parsedFetch.title || parsedFetch.url,
                      url: parsedFetch.url,
                      content: parsedFetch.content.slice(0, 12_000),
                    });
                  }
                } catch {
                  // Ignore non-JSON fetch output
                }
              }
              if (!result.ok) {
                runHadToolFailure = true;
              }
              appendTimeline({
                kind: "tool",
                title: result.summary,
                ok: result.ok,
              });
              runtimeState.liveMessages.push({
                role: "tool",
                toolCallId: tc.id,
                toolName: tc.name,
                content: result.content,
                images: result.images,
              });
            }
          });

          processedCount += group.calls.length;
          continue;
        }

        const tc = group.calls[0];
        const tcIdx = processedCount;
        processedCount += 1;

        const streamedPromise = streamActionQueue.getPromise(tc.id);

        if (!tc.name || tc.parseError) {
          const errDetail = tc.parseError || "Tool call name was empty";
          appendTimeline({
            kind: "tool",
            title: `${tc.name || "工具"} 参数解析失败`,
            detail: errDetail,
            ok: false,
          });
          runtimeState.liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name || "unknown",
            content: JSON.stringify({
              error: errDetail,
              hint: "Retry with valid JSON object arguments matching the tool schema.",
            }),
          });
          continue;
        }

        let result: ToolExecOutcome;
        let readyToStartMs = 0;
        let executionMs = 0;
        try {
          if (streamedPromise) {
            const settled = await streamedPromise;
            if (runId !== runtimeState.activeRunId) return;
            readyToStartMs = settled.timing.readyToStartMs;
            executionMs = settled.timing.executionMs;
            if (settled.status === "cancelled") {
              appendMissingToolPlaceholders(
                response.toolCalls.slice(tcIdx),
                "Task stopped by user before tool execution.",
              );
              return;
            }
            if (settled.status === "error") {
              throw settled.error ?? new Error("Streamed tool execution failed");
            }
            result = settled.value!;
          } else {
            batch(() => {
              if (replayStage() === "intent") {
                replayStage.set("steps");
              }
              agentStatusText.set(friendlyToolStatus(tc.name));
            });
            // Control Mode speech-action sync (Voice Mode only; Execution Mode fires with 0ms speech barrier):
            const activeCtrlSched = controlSpeechScheduler as LiveSpeechBeatScheduler | null;
            const controlSpeechActive =
              !controlExecutionMode &&
              (Boolean(activeCtrlSched?.hasPendingWork()) ||
                isLocalSpeechBusy() ||
                spokeInPreviousToolTurn ||
                outcomeSpeaking());
            if (
              !controlExecutionMode &&
              (isVisualTeardownToolCall(tc.name, tc.arguments) ||
                tc.arguments?.wait_for_speech === true ||
                (isVisibleDesktopActionTool(tc.name) && controlSpeechActive))
            ) {
              if (controlSpeechScheduler) {
                await waitForLocalSpeechIdle(180_000, signalRef, {
                  minGraceMs: 220,
                  settleQuietMs: 240,
                });
              } else if (spokeInPreviousToolTurn || outcomeSpeaking()) {
                await waitForStandaloneSpeechIdle(180_000, signalRef);
              }
              if (signalRef.aborted || runId !== runtimeState.activeRunId) {
                appendMissingToolPlaceholders(
                  response.toolCalls.slice(tcIdx),
                  "Task stopped by user before tool execution.",
                );
                return;
              }
              if (isVisibleDesktopActionTool(tc.name)) {
                advanceControlBeat("control_action");
              }
            } else if (isVisibleDesktopActionTool(tc.name)) {
              advanceControlBeat("control_action");
            }
            const tExec0 = Date.now();
            result = await executeControlToolWithVisualSync(tc);
            executionMs = Math.max(0, Date.now() - tExec0);
            if (runId !== runtimeState.activeRunId) return;
          }

          controlInputGuard.recordConfirmedCommand({
            id: tc.id,
            tool: tc.name,
            summary: result.summary,
            ok: result.ok,
            readyToStartMs,
            executionMs,
          });

          if (result.ok && isGuiStateMutationTool(tc.name)) {
            ranGuiMutationInBatch = true;
            hasRunGuiActionInRun = true;
            ensureTakeoverWatcher();
            controlExecutedGuiCount += 1;
            controlLastGuiToolName = tc.name;
            controlLastGuiToolArgs = tc.arguments;
            controlLastGuiHitRole = result.guiTrace?.hitRole;
            if (
              result.guiTrace?.windowApp &&
              controlFrontmostBefore &&
              result.guiTrace.windowApp !== controlFrontmostBefore
            ) {
              controlBatchFrontmostChanged = true;
            }
            capturedScreenAfterGuiMutation = tc.name === "screen_sweep_sample" && Boolean(result.images?.length);
            controlBatchGuiOk = result.ok;
            controlBatchGuiTrace = result.guiTrace ?? { tool: tc.name };
            if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) {
              ranAppLaunchInBatch = true;
            }
          } else if (tc.name === "capture_screen" && result.ok && ranGuiMutationInBatch) {
            capturedScreenAfterGuiMutation = true;
          } else if (tc.name === "wait") {
            ranWaitInBatch = true;
          }

          if (isSubstantiveActionTool(tc.name)) {
            runUsedSubstantiveTool = true;
            promoteEphemeralAgent(sessionId, "deep");
          }
          if (tc.name === "web_search" && result.ok) {
            runUsedWebSearch = true;
          } else if (tc.name === "web_fetch" && result.ok) {
            runUsedWebFetch = true;
            try {
              const parsedFetch = JSON.parse(result.content) as {
                title?: string;
                url?: string;
                content?: string;
              };
              if (parsedFetch.url && parsedFetch.content && runFetchedSources.length < 3) {
                runFetchedSources.push({
                  title: parsedFetch.title || parsedFetch.url,
                  url: parsedFetch.url,
                  content: parsedFetch.content.slice(0, 12_000),
                });
              }
            } catch {
              // Ignore non-JSON fetch output
            }
          }
          if (!result.ok) {
            runHadToolFailure = true;
          }

          if (tc.name === "annotate_screen" && result.ok) {
            pointedToTarget = true;
            if (result.annotatedTarget) {
              lastAnnotatedTarget = result.annotatedTarget;
            }
            if (result.spokenText) {
              saveSessionOutcome(sessionId, result.spokenText);
              appendTimeline({
                kind: "assistant",
                title: result.spokenText,
              });
              if (settings().autoSpeakOutcome) {
                spokeInPreviousToolTurn = true;
                speakControlBeat(result.spokenText, {
                  beatId: controlTurnBeatId,
                  droppable: false,
                  contextHint: runtimeState.liveOriginalGoal,
                  allowSystemFallback: forceSpeakOutcome,
                });
              }
            }
          }
          appendTimeline({
            kind: "tool",
            title: result.summary,
            ok: result.ok,
          });
          if (result.ok && result.recordedStep) {
            appendRecordedStep(sessionId, result.recordedStep);
          }

          runtimeState.liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: result.content,
            images: result.images,
          });
        } catch (err) {
          if (
            (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") ||
            takeoverPausedInRun
          ) {
            streamActionQueue.haltPending();
            pauseControlRunForTakeover(response.toolCalls.slice(tcIdx));
            return;
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          appendTimeline({
            kind: "tool",
            title: `${tc.name} 失败`,
            detail: errMsg,
            ok: false,
          });
          runtimeState.liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify({ error: errMsg }),
          });
        }
      }

      if (takeoverPausedInRun && !signalRef.aborted && runId === runtimeState.activeRunId) {
        pauseControlRunForTakeover();
        return;
      }

      // Attach a fresh live screen frame after GUI mutations when the model didn't already call `capture_screen`.
      if (
        ranGuiMutationInBatch &&
        !capturedScreenAfterGuiMutation &&
        effectiveVision &&
        !signalRef.aborted &&
        runId === runtimeState.activeRunId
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
          controlVisualSync?.onFrameAnchored(freshFrame.frontmostApp, freshFrame.streamSeq);
        }
        const postChanged = Boolean(freshFrame?.screenChanged || freshFrame?.roiChanged);
        controlInputGuard.annotateLatestScreenChange(postChanged);
        controlDualSpeed.recordStepOutcome({
          ranGuiMutation: true,
          screenChanged: postChanged,
          hadToolError: !controlBatchGuiOk,
          toolSignature: response.toolCalls
            .map((tc) => `${tc.name}:${JSON.stringify(tc.arguments ?? {})}`)
            .join("|"),
        });
        if (controlExecutionMode && getDecisionProvider().configured && !signalRef.aborted) {
          void (async () => {
            const pulse = await Native.screenStreamPulse().catch(() => null);
            const verdict = await judgePostActionVisualOutcome({
              sessionId,
              goal: runtimeState.liveOriginalGoal || runSessionObj()?.prompt || "",
              toolName: controlLastGuiToolName || "gui_action",
              toolSummary: controlBatchGuiTrace?.label || controlLastGuiToolName || "desktop action",
              pulse,
              signal: signalRef,
            }).catch(() => null);
            if (verdict?.confident) {
              controlDualSpeed.applyDecisionVisualVerdict(verdict.verdict);
            }
          })();
        }
        if (controlBatchGuiTrace) {
          recordGuiTraceAsync(
            buildGuiTraceEntry({
              mode: "control",
              turnId: turnCount,
              step: turnCount,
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
            { sessionId, runId: traceRunId, turnId: traceTurnId },
          );
        }
        if (freshFrame && !signalRef.aborted && runId === runtimeState.activeRunId && runtimeState.liveMessages.length > 0) {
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
              runStartedAtMs: runStartedAt,
              appMemoryHint: getAppAwareMemoryHintForApp(freshFrame.frontmostApp || runtimeState.lastFrontmostApp),
            });
            const shiftNote = controlVisualSync?.consumePendingShiftNote();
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
        effectiveVision &&
        !signalRef.aborted &&
        runId === runtimeState.activeRunId &&
        runtimeState.liveMessages.length > 0
      ) {
        const freshFrame = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 350 });
        if (freshFrame && !signalRef.aborted && runId === runtimeState.activeRunId) {
          controlVisualSync?.onFrameAnchored(freshFrame.frontmostApp, freshFrame.streamSeq);
          const lastIdx = runtimeState.liveMessages.length - 1;
          const lastMsg = runtimeState.liveMessages[lastIdx];
          if (lastMsg && lastMsg.role === "tool") {
            const shiftNote = controlVisualSync?.consumePendingShiftNote();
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
        controlDualSpeed.recordStepOutcome({
          ranGuiMutation: false,
          hadToolError: runHadToolFailure,
          toolSignature: response.toolCalls
            .map((tc) => `${tc.name}:${JSON.stringify(tc.arguments ?? {})}`)
            .join("|"),
        });
      }
    }
  } catch (err) {
    if (runId !== runtimeState.activeRunId) return;
    if (signalRef.aborted) {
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
      sessionId,
      runId: traceRunId,
      mode: traceMode,
      ok: false,
      durationMs: Date.now() - runStartedAt,
      msg: `Run failed: ${msg}`,
      error: err,
    });
    updateAgent(sessionId, (prev) => ({
      ...prev,
      lastRunId: traceRunId,
      lastErrorSummary: msg.slice(0, 220),
    }));
    runtimeState.lastFailedTaskPrompt = runtimeState.liveOriginalGoal || runSessionObj()?.prompt || "";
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
    if (runtimeState.activeUnlockedToolGroups === runUnlockedGroups) {
      runtimeState.activeUnlockedToolGroups = null;
      runtimeState.activeToolsetChangedFlag = false;
    }
    stopTakeoverWatcher();
    controlVisualSync?.stop();
    const activeControlScheduler = controlSpeechScheduler as LiveSpeechBeatScheduler | null;
    if (signalRef.aborted || takeoverPausedInRun) {
      activeControlScheduler?.cancelAll();
    } else {
      activeControlScheduler?.disposeWhenIdle();
    }
    if (runId === runtimeState.activeRunId) {
      setSessionDuration(sessionId, Date.now() - runStartedAt);
      if (runtimeState.currentAbort === abortCtrl) {
        runtimeState.currentAbort = null;
      }
      runtimeState.runningSessionId = null;
      runtimeState.pendingReplaceStepsSessionId = null;
      replayStage.set("idle");
      if (pointedToTarget && !lastAnnotatedTarget) {
        setCursorCircleHoldActive(true);
      }
      hideVirtualCursor();
      if (!takeoverPausedInRun) {
        scheduleSpatialCursorDwellRelease(3500);
      }
    }
  }
}

const LIVE_GUI_MUTATION_TOOLS = new Set([
  "mouse_click",
  "mouse_drag",
  "mouse_sketch",
  "mouse_scroll",
  "screen_sweep_sample",
  "keyboard_type",
  "keyboard_hotkey",
  "open_app",
  "open_url",
  "open_path",
]);

/** Visual companion tools (`annotate_screen`, `mouse_sketch`) whose narration can flow alongside drawing. */
const LIVE_VISUAL_COMPANION_TOOLS = new Set([
  "annotate_screen",
  "mouse_sketch",
]);

/** Desktop/app/navigation tools gated by speech pacing under `speak_first`. */
const LIVE_SPEAK_FIRST_GATED_TOOLS = new Set([
  ...LIVE_GUI_MUTATION_TOOLS,
  "mouse_move",
  "annotate_screen",
  "end_voice_session",
]);

/**
 * Returns true when a tool tears down visible content or ends the live session
 * (e.g. clearing on-screen annotations or hanging up), which MUST wait for active
 * speech to finish so visuals never vanish mid-sentence.
 */
