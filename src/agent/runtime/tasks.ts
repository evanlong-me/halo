import { batch, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { callModel, formatFriendlyError, warmUpProviderTls, type ChatMessage, type ImageAttachment, type TokenUsage, type ToolCall } from "../../llm/protocol";
import { getBackgroundProvider, getControlProvider, getDecisionProvider, hasCredentialsAuth, isProviderUsingOAuth, isVoiceInteractionMode, resolveEffectiveBaseUrl, settings, type MouseSpeed } from "../../llm/providers";
import { Native, type CapturedScreen, type CompositeDisplayLayout, type ProtectedWindowInfo, type ScreenCaptureResult } from "../../native";
import { judgeLiveInterruptIntent, judgePostActionVisualOutcome, judgeTurnExecutionLane } from "../decision/router";
import { classifyExecutionPromptLane, DualSpeedExecutionController } from "../decision/dual-speed";
import { SpeculativeCursorController } from "../cursor/speculative";
import {
  beginLocalPttPress, cancelLocalPttTurn, classifyRealtimeInterruption, commitLocalPttRelease,
  formatLiveVideoStreamTelemetry, interruptLocalSpeech, isAsrTranscribingOrQueued, isLiveActionCancelIntent,
  isLocalSpeakerActive, isLocalSpeechBusy, isLocalUserSpeaking, isRealtimeActivelyBusy,
  LiveSpeechBeatScheduler, LiveVisualSyncController, LocalSpeechPipeline, nextLocalTurnGen,
  parseSemanticVoiceDirective, realtimeLiveActive, realtimeLiveConnecting, realtimeLiveMuted,
  realtimeLivePausedInfo, realtimeLiveStatus, realtimePttHolding, realtimePttStandby, realtimeSessionMode,
  resetLiveCursorStateCache, startLocalLiveSession, stopLocalLiveSession, syncLiveCursorState,
  toggleLocalLiveMute, waitForLocalSpeechBacklogBelow, waitForLocalSpeechIdle, type LocalRealtimeMode,
} from "../live";
import {
  beginSpatialCursorAction, clearAllCursorActivities, clearCursorActivitiesByPrefix, clearCursorActivity,
  CURSOR_PRIORITY, dispatchCursorCommand, endSpatialCursorAction, flashCursorStatus, invalidateCursorSyncCache,
  releaseSpatialCursorDwell, retainSpatialCursorDwell, scheduleSpatialCursorDwellRelease, setCursorActivity,
  setCursorCircleHoldActive,
} from "../cursor/status";
import { circleVirtualCursorAt, clearVirtualCursorAll, clearVirtualCursorCircleOnly, hideVirtualCursor, refreshVirtualCursorCircleHold, resolveTargetCoords, setCursorStatus, triggerCursorPointFromTag } from "../cursor/coords";
import { showSilentVisualFallbackNote } from "../cursor/fallback-note";
import { HandMotorBus, isSoftLiftCapableTool, type BrushWeight } from "../cursor/hand-bus";
import { StreamingActionQueue } from "../tools/action-queue";
import { getToolsForMode, type ExecutionToolsetGroup } from "../tools/catalog";
import { buildEffectiveSystemPrompt, buildSplitSystemPrompt, compactConversationIfNeeded, IMAGE_PRUNE_HIGH_WATER, isContextOverflowError, refineCompactedSummaryAsync, sanitizeMessageHistory, type PlanStepStatus, type TaskPlanStep } from "../memory/context";
import {
  activeAgent, activeAgentId, agents, appendSessionPrompt, buildReplayPrompt, buildTrajectoryHintForPrompt,
  clearAllAgents, clearEphemeralAgent, closeActiveAgent, createAgent, createEphemeralAgent, deleteAgent,
  findAgentById, generateSessionId, isSessionPersisted, promoteEphemeralAgent, recordSessionTokenUsage,
  resetSessionTokenUsage, selectAgent, setSessionDuration, TRAJECTORY_TOOLS, updateAgent,
  type RecordedStep, type TimelineItem,
} from "../memory/sessions";
import { workspaceContextVersion } from "../memory/live-sync";
import { schedulePostTaskEvolution, scheduleRealtimeCallEvolution } from "../memory/evolution";
import { markUserInteraction } from "../memory/proactive";
import { decideTaskRouting, isSubstantiveActionTool, parseSoftResetIntent, selectHomeReusableWorkflows, shouldPersistTaskAsAction, shouldReturnHomeOnWake, upsertWorkingMemoryEcho, type WorkingMemoryEcho } from "../memory/flow";
import { playSfx } from "../voice/sfx";
import { isTtsReady, outcomeSpeaking, parsePointTag, parseTimingTag, parseVoiceToneTag, resolveBeatClauseInstruct, speakTextIfReady, stopVoiceAll, StreamingSpeechChunker, voiceNotice, waitForStandaloneSpeechIdle, type ParsedPointTag, type SpeechTimingMode } from "../voice";
import { createRunId, createTurnId, logEvent, patchActiveLogContext, queryLogs, setActiveLogContext, summarizeToolArgsForLog } from "../system/logger";
import { resolveActionGuard } from "./action-guard";
import { captureObservationMessage } from "./capture";
import { buildPlanProgressLabel } from "./prompt-builder";
import { formatTurnContextAnchor, getLiveContextSession, schedulePersistContinuousConversation } from "./conversation-store";
import { runLoop } from "./control-loop/loop";
import { stopRealtimeActionOnly, stopRealtimeLiveCall } from "./realtime/session";
import { appendTimeline, type AgentStatus, activeReplayStepIndex, agentStatus, agentStatusText, completedReplaySteps, controlInputGuard, liveTaskPlan, liveTimeline, pendingActionGuard, realtimeActionRunning, replayStage, resetLiveSessionMemory, resetRunTransientState, runtimeState } from "./state";

export function steerTask(instruction: string): boolean {
  const trimmed = instruction.trim();
  if (!trimmed) return false;

  const status = agentStatus();
  if (status === "running" || status === "paused") {
    if (isLiveActionCancelIntent(trimmed)) {
      stopTask();
      return true;
    }
  }

  if (status === "running") {
    runtimeState.livePendingSteers.push(trimmed);
    runtimeState.liveCorrectionNotes.push(trimmed);
    runtimeState.liveHadUserCorrection = true;
    runtimeState.liveOriginalGoal = runtimeState.liveOriginalGoal
      ? appendSessionPrompt(runtimeState.liveOriginalGoal, trimmed)
      : trimmed;
    const targetId = runtimeState.runningSessionId ?? runtimeState.liveContextSessionId ?? activeAgentId();
    if (targetId) {
      updateAgent(targetId, (prev) => ({
        ...prev,
        prompt: appendSessionPrompt(prev.prompt, trimmed),
        hadUserCorrection: true,
        updatedAt: Date.now(),
      }));
    }
    appendTimeline({
      kind: "user",
      title: `补充：${trimmed}`,
    });
    playSfx("confirm");
    // Immediately interrupt any running drag/scroll/wait, invalidate queued streaming actions,
    // and abort the stale LLM step so the new steering instruction takes effect immediately.
    controlInputGuard.invalidate("user_steer");
    void Native.cancelActiveExecution().catch(() => undefined);
    runtimeState.currentControlStepAbort?.abort("steered");
    return true;
  }

  if (status === "paused") {
    void resumeTask(trimmed);
    return true;
  }

  return false;
}

export function resetWorkingContext(opts?: {
  clearEchoes?: boolean;
  showCursorHint?: boolean;
  silent?: boolean;
}): void {
  if (agentStatus() === "running") {
    stopTask();
  } else {
    runtimeState.activeRunId += 1;
    clearVirtualCursorAll();
  }
  runtimeState.liveContextSessionId = null;
  runtimeState.lastCompletedAt = 0;
  runtimeState.lastCompletedApp = "";
  if (opts?.clearEchoes !== false) {
    runtimeState.recentTaskEchoes = [];
  }
  clearEphemeralAgent();
  closeActiveAgent();
  resetRunTransientState({ clearVisualCache: false });
  runtimeState.liveOriginalGoal = "";
  liveTimeline.set([]);
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set("idle");
  agentStatus.set("idle");
  agentStatusText.set("就绪");

  if (!opts?.silent) {
    playSfx("confirm");
    voiceNotice.set({ ok: true, text: "已重新开始" });
  }
  if (opts?.showCursorHint) {
    flashCursorStatus("已重新开始", 1150);
  }
}

export async function startTask(
  prompt: string,
  opts?: {
    allowBargeIn?: boolean;
    replaceSessionId?: string;
    executionPrompt?: string;
    forceSpeakOutcome?: boolean;
    isReplay?: boolean;
    forceNewTask?: boolean;
  },
): Promise<void> {
  const rawTrimmed = prompt.trim();
  if (!rawTrimmed) return;
  markUserInteraction();
  stopVoiceAll();

  // Natural-language escape valve ("算了，重来" / "忘了刚才的，帮我...") — zero LLM latency
  let trimmed = rawTrimmed;
  let effectiveForceNew = Boolean(opts?.forceNewTask);
  if (!opts?.replaceSessionId && !opts?.isReplay) {
    const resetIntent = parseSoftResetIntent(rawTrimmed);
    if (resetIntent.isReset) {
      if (!resetIntent.remainingPrompt) {
        resetWorkingContext({ clearEchoes: true, showCursorHint: true });
        return;
      }
      runtimeState.recentTaskEchoes = [];
      effectiveForceNew = true;
      trimmed = resetIntent.remainingPrompt;
    }
  }

  const prevStatusBeforeRun = agentStatus();
  if (prevStatusBeforeRun === "running") {
    if (opts?.allowBargeIn) {
      stopTask();
    } else {
      steerTask(trimmed);
      return;
    }
  }

  const { preset, creds } = getControlProvider();
  warmUpProviderTls(preset, creds);

  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLocalLiveSession();
  }

  const runId = ++runtimeState.activeRunId;
  // Set running guard synchronously BEFORE any `await` so rapid double-submits cannot race!
  agentStatus.set("running");
  agentStatusText.set("准备中…");

  liveTimeline.set([]);
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set(opts?.isReplay ? "intent" : "idle");

  let session = null;
  let isContinuingSession = false;
  if (opts?.replaceSessionId) {
    session = selectAgent(opts.replaceSessionId);
    if (!session) {
      if (runId === runtimeState.activeRunId) {
        agentStatus.set("idle");
        agentStatusText.set("就绪");
      }
      return;
    }
    resetRunTransientState({ clearVisualCache: false });
    resetSessionTokenUsage(session.id);
    clearVirtualCursorAll();
    runtimeState.liveOriginalGoal = trimmed;
    runtimeState.liveContextSessionId = session.id;
    runtimeState.pendingReplaceStepsSessionId = session.id;
    updateAgent(session.id, (prev) => ({
      ...prev,
      updatedAt: Date.now(),
    }));
  } else {
    const liveSession = getLiveContextSession();
    const effectivePrevStatus: AgentStatus =
      prevStatusBeforeRun === "running" && opts?.allowBargeIn ? "idle" : prevStatusBeforeRun;
    let currentFrontmostApp = "";
    if (!effectiveForceNew && liveSession && effectivePrevStatus === "idle") {
      const info = await Native.getFrontmostInfo().catch(() => null);
      if (runId !== runtimeState.activeRunId) return;
      currentFrontmostApp = info?.appName ?? "";
    }

    const routing = decideTaskRouting({
      prompt: trimmed,
      hasActiveLiveContext: liveSession !== null,
      liveContextStatus: effectivePrevStatus,
      lastCompletedAt: runtimeState.lastCompletedAt,
      lastCompletedApp: runtimeState.lastCompletedApp,
      currentFrontmostApp,
      nowMs: Date.now(),
      forceNewTask: effectiveForceNew,
    });

    if (routing.action === "continue" && liveSession) {
      session = liveSession;
      selectAgent(session.id);
      isContinuingSession = true;
      runtimeState.liveContextSessionId = session.id;
      runtimeState.pendingReplaceStepsSessionId = null;
      runtimeState.liveOriginalGoal = trimmed;
      updateAgent(session.id, (prev) => ({
        ...prev,
        prompt: appendSessionPrompt(prev.prompt, trimmed),
        updatedAt: Date.now(),
      }));
    } else {
      // Single continuous conversation: slice ONLY the reusable trajectory record, NEVER wipe conversation history!
      resetRunTransientState({ clearVisualCache: false });
      clearVirtualCursorAll();
      runtimeState.liveOriginalGoal = trimmed;
      runtimeState.pendingReplaceStepsSessionId = null;
      // Lazily keep in memory until substantive desktop steps, heavy tools, or deep deliverables occur
      session = createEphemeralAgent(trimmed, "control");
      runtimeState.liveContextSessionId = session.id;
    }
  }

  const sessionId = session.id;
  const effectivePromptText = (opts?.executionPrompt ?? trimmed).trim();

  if (!hasCredentialsAuth(preset, creds)) {
    const useOAuth = isProviderUsingOAuth(preset, creds);
    if (runId === runtimeState.activeRunId) {
      agentStatus.set("idle");
      agentStatusText.set(useOAuth ? "请先登录订阅账号" : "请先配置模型密钥");
    }
    playSfx("error");
    appendTimeline({
      kind: "system",
      title: useOAuth
        ? `请先在 Agent 设置中登录 ${preset.shortName} 订阅账号`
        : `请先在 Agent 设置中配置 ${preset.shortName} 的 API Key`,
      ok: false,
    });
    return;
  }

  playSfx("send");
  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== runtimeState.activeRunId) return;

  agentStatusText.set("观察屏幕…");
  setCursorStatus("观察屏幕…", undefined, "spinner", undefined, {
    resumeFromLast: isContinuingSession,
  });

  const turnAnchor = formatTurnContextAnchor(runtimeState.lastFrontmostApp);
  const execTrajectoryHint =
    !isVoiceInteractionMode() && !opts?.isReplay
      ? buildTrajectoryHintForPrompt(trimmed, {
          currentApp: runtimeState.lastFrontmostApp,
          excludeSessionId: sessionId,
        })
      : "";
  const requestBody = `${turnAnchor} User request: ${effectivePromptText}`;
  const initialMsg = await captureObservationMessage(
    execTrajectoryHint ? `${requestBody}\n\n${execTrajectoryHint}` : requestBody,
  );
  if (runId !== runtimeState.activeRunId) return;

  runtimeState.liveMessages.push(initialMsg);
  void runLoop(runId, sessionId, Boolean(opts?.forceSpeakOutcome), Boolean(opts?.isReplay));
}

export async function retryLastTask(): Promise<void> {
  if (agentStatus() === "running") return;
  const session = getLiveContextSession() ?? activeAgent();
  if (!session) {
    if (runtimeState.lastFailedTaskPrompt) {
      await startTask(runtimeState.lastFailedTaskPrompt, { forceNewTask: true });
    }
    return;
  }
  runtimeState.liveContextSessionId = session.id;
  selectAgent(session.id);
  const runId = ++runtimeState.activeRunId;
  agentStatus.set("running");
  agentStatusText.set("重新观察屏幕…");
  setCursorStatus("重试中…", undefined, "spinner");

  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== runtimeState.activeRunId) return;

  runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);
  if (runtimeState.liveMessages.length === 0) {
    const initialMsg = await captureObservationMessage(
      `User request: ${session.prompt || session.title}`,
    );
    if (runId !== runtimeState.activeRunId) return;
    runtimeState.liveMessages.push(initialMsg);
  } else {
    const refreshMsg = await captureObservationMessage(
      "[重试恢复] 上一步请求或执行出错，以下是当前最新屏幕状态，请接着继续完成任务。",
    );
    if (runId !== runtimeState.activeRunId) return;
    runtimeState.liveMessages.push(refreshMsg);
  }
  void runLoop(runId, session.id);
}


export function getReplayableCachedSteps(steps: RecordedStep[]): RecordedStep[] {
  return steps.filter((step) => Boolean(step.tool) && TRAJECTORY_TOOLS.has(step.tool));
}

/**
 * Resolves the spoken broadcast text at the end of a one-click trajectory replay.
 * Always prefers the genuine outcome captured when the task was recorded; falls back to
 * a natural spoken completion sentence derived from the original demand if empty.
 */
export function resolveReplaySpokenOutcome(
  session: { title: string; prompt: string; lastOutcome: string },
  stepCount: number,
): string {
  const saved = session.lastOutcome?.trim();
  if (saved) return saved;
  const rawDemand = (session.prompt || session.title || "这个任务").trim();
  const cleanDemand = rawDemand.replace(/[。？！?!\s]+$/g, "");
  return stepCount > 0
    ? `搞定了，${cleanDemand}已经按步骤帮你执行完了。`
    : `搞定了，${cleanDemand}已经处理好了。`;
}

export async function replayAgentSteps(sessionId: string): Promise<void> {
  if (agentStatus() === "running") return;
  const source = findAgentById(sessionId);
  if (!source) return;

  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLocalLiveSession();
  }

  selectAgent(source.id);
  updateAgent(source.id, (prev) => ({
    ...prev,
    replayCount: (prev.replayCount ?? 0) + 1,
  }));
  const originalIntent = source.prompt || source.title;
  const semanticPlaybook = buildReplayPrompt(source);

  await startTask(originalIntent, {
    replaceSessionId: source.id,
    executionPrompt: semanticPlaybook,
    isReplay: true,
  });
}

export async function resumeTask(followUpNote?: string): Promise<void> {
  if (agentStatus() !== "paused") return;
  const session = getLiveContextSession() ?? activeAgent();
  if (!session) return;
  runtimeState.liveContextSessionId = session.id;
  selectAgent(session.id);

  const runId = ++runtimeState.activeRunId;
  agentStatus.set("running");
  agentStatusText.set("重新观察屏幕并恢复…");
  setCursorStatus(buildPlanProgressLabel("恢复执行…"), undefined, "spinner");

  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== runtimeState.activeRunId) return;

  runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);
  const cleanNote = followUpNote?.trim() ?? "";
  if (cleanNote) {
    runtimeState.liveOriginalGoal = appendSessionPrompt(runtimeState.liveOriginalGoal || session.prompt, cleanNote);
    updateAgent(session.id, (prev) => ({
      ...prev,
      prompt: appendSessionPrompt(prev.prompt, cleanNote),
      updatedAt: Date.now(),
    }));
    appendTimeline({ kind: "user", title: `补充：${cleanNote}` });
  }

  const resumePrompt = cleanNote
    ? `[恢复执行] 用户暂停接管后已点击继续，并补充指示：「${cleanNote}」。以下是最新屏幕状态，请结合已有进度继续完成任务：`
    : "[恢复执行] 用户刚刚手动接管操作后已点击继续。以下是当前最新屏幕状态，请检查屏幕变化并接着完成剩余步骤：";

  const obsMsg = await captureObservationMessage(resumePrompt);
  if (runId !== runtimeState.activeRunId) return;

  runtimeState.liveMessages.push(obsMsg);
  void runLoop(runId, session.id);
}

export function stopTask(opts?: { keepLiveCall?: boolean }): void {
  const keepLiveCall = Boolean(opts?.keepLiveCall);
  const wasRunning =
    agentStatus() === "running" ||
    agentStatus() === "paused" ||
    (!keepLiveCall && realtimeLiveActive());
  runtimeState.activeRunId += 1;
  controlInputGuard.invalidate("user_stop");
  resolveActionGuard(false);
  if (runtimeState.currentControlStepAbort) {
    runtimeState.currentControlStepAbort.abort("cancelled");
    runtimeState.currentControlStepAbort = null;
  }
  if (runtimeState.currentAbort) {
    runtimeState.currentAbort.abort();
    runtimeState.currentAbort = null;
  }
  runtimeState.runningSessionId = null;
  runtimeState.pendingReplaceStepsSessionId = null;
  runtimeState.livePendingSteers = [];
  void Native.cancelActiveExecution().catch(() => undefined);
  if (!keepLiveCall) {
    realtimeActionRunning.set(false);
    void Native.stopCaptureStream().catch(() => undefined);
    void stopLocalLiveSession();
  }
  clearVirtualCursorCircleOnly();
  hideVirtualCursor();
  releaseSpatialCursorDwell({ force: true });
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set("idle");
  agentStatus.set("idle");
  agentStatusText.set("已停止");
  if (wasRunning) {
    flashCursorStatus("已停止");
    playSfx("stop");
  }
}

export function openAgent(id: string): void {
  if (agentStatus() === "running" && runtimeState.runningSessionId !== id) {
    return;
  }
  const found = selectAgent(id);
  if (!found) return;
  // Pure read-only trajectory inspection: NEVER bind `runtimeState.liveContextSessionId` or wipe working memory.
  if (agentStatus() !== "running" && id !== runtimeState.liveContextSessionId) {
    liveTimeline.set([]);
    activeReplayStepIndex.set(-1);
    completedReplaySteps.set(0);
    replayStage.set("idle");
  }
}

export function closeTrajectoryPreview(): void {
  const currentId = activeAgentId();
  closeActiveAgent();
  if (currentId && currentId !== runtimeState.liveContextSessionId && !isSessionPersisted(currentId)) {
    clearEphemeralAgent(currentId);
  }
}

export function backToAgentsHome(): void {
  if (agentStatus() === "running") {
    stopTask();
  } else {
    runtimeState.activeRunId += 1;
    clearVirtualCursorAll();
  }
  runtimeState.liveContextSessionId = null;
  runtimeState.lastCompletedAt = 0;
  runtimeState.lastCompletedApp = "";
  clearEphemeralAgent();
  closeActiveAgent();
  resetRunTransientState({ clearVisualCache: false });
  liveTimeline.set([]);
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set("idle");
  agentStatus.set("idle");
  agentStatusText.set("就绪");
}

export function removeAgent(id: string): void {
  if (runtimeState.runningSessionId === id) {
    stopTask();
  }
  const wasActive = activeAgentId() === id;
  const wasLiveContext = runtimeState.liveContextSessionId === id;
  runtimeState.recentTaskEchoes = runtimeState.recentTaskEchoes.filter((e) => e.sessionId !== id);
  deleteAgent(id);
  if (wasLiveContext) {
    runtimeState.liveContextSessionId = null;
    runtimeState.lastCompletedAt = 0;
    runtimeState.lastCompletedApp = "";
    resetRunTransientState({ clearVisualCache: false });
  }
  if (wasActive) {
    runtimeState.activeRunId += 1;
    liveTimeline.set([]);
    activeReplayStepIndex.set(-1);
    completedReplaySteps.set(0);
    replayStage.set("idle");
    agentStatus.set("idle");
    agentStatusText.set("就绪");
  }
}

export function removeAllAgents(): void {
  const keepId = agentStatus() === "running" ? runtimeState.runningSessionId : null;
  const activeId = activeAgentId();
  const clearedActive = Boolean(activeId && (!keepId || activeId !== keepId));
  clearAllAgents(keepId);
  if (clearedActive || !keepId) {
    if (!keepId) {
      runtimeState.activeRunId += 1;
      runtimeState.liveContextSessionId = null;
      runtimeState.lastCompletedAt = 0;
      runtimeState.lastCompletedApp = "";
      runtimeState.recentTaskEchoes = [];
      clearVirtualCursorAll();
      resetRunTransientState({ clearVisualCache: false });
      liveTimeline.set([]);
      activeReplayStepIndex.set(-1);
      completedReplaySteps.set(0);
      replayStage.set("idle");
      agentStatus.set("idle");
      agentStatusText.set("就绪");
    }
  }
}
