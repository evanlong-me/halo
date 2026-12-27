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
import { InputGuard } from "../../cursor/input-guard";
import { circleVirtualCursorAt, normalizeBrushWeight, clearVirtualCursorAll, clearVirtualCursorCircleOnly, hideVirtualCursor, refreshVirtualCursorCircleHold, resolveTargetCoords, setCursorStatus, triggerCursorPointFromTag } from "../../cursor/coords";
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
import { assessToolRisk, resolveActionGuard, shouldConfirmHumanTakeover } from "../action-guard";

import { captureLiveSharedScreenMessage, formatCompositeLayoutSummary, formatProtectedWindowsNotice, grabLiveSharedScreenFrame, isExplicitScreenQuery, shouldDedupeLiveScreenFrame } from "../capture";
import { annotateInterruptedAssistantHistory, appendMissingToolPlaceholders, formatTurnContextAnchor, getAppAwareMemoryHintForApp, getLiveContextSession, recordTaskEcho, schedulePersistContinuousConversation } from "../conversation-store";
import { executeTool } from "../executors";
import { steerTask, stopTask } from "../tasks";
const SPOKEN_OUTPUT_NOTE =
  "Output plain natural spoken prose matching the user's language, without markdown, emojis, or bracket tags.";

import { buildAbnormalDisconnectNotice, buildGuiTraceEntry, buildNaturalToolLeadIn, buildPlanProgressLabel, buildSystemPrompt, buildSystemPromptParts, cursorHintForTool, extractSpokenSummary, friendlyToolStatus, recordGuiTraceAsync, resolveEffectiveActionSpeed, type GuiActionTraceMeta, shouldAutoContinueUnfinishedPlan } from "../prompt-builder";
import { type PendingActionGuard, type ToolExecOutcome, activeReplayStepIndex, agentStatus, agentStatusText, appendRecordedStep, appendTimeline, completedReplaySteps, controlInputGuard, HUMAN_TAKEOVER_CONFIRM_POLLS, HUMAN_TAKEOVER_GUARDED_TOOLS, HUMAN_TAKEOVER_INSTANT_SWEEP_PX, HUMAN_TAKEOVER_THRESHOLD_PX, HUMAN_TAKEOVER_WATCH_INTERVAL_MS, liveTaskPlan, liveTimeline, nextId, pendingActionGuard, realtimeActionRunning, replayStage, resetRunTransientState, runtimeState, saveSessionOutcome, sleepAbortable, updateTimelineTitle, VOICE_RESUME_PAUSED_RE } from "../state";
import { LIVE_APP_LAUNCH_TOOLS, LIVE_GUI_MUTATION_TOOLS, LIVE_SPEAK_FIRST_GATED_TOOLS, LIVE_VISUAL_COMPANION_TOOLS, canStreamExecuteVoiceTool, decidePreToolSpeechGate, isConcurrentSafeTool, isGuiStateMutationTool, isVisibleDesktopActionTool, isVisualTeardownToolCall, MAX_CONCURRENT_TOOLS, partitionToolCallBatch, runWithConcurrencyLimit } from "../tool-policy";

export function shouldAutoClosePttSession(state: {
  liveActive: boolean;
  sessionMode: "idle" | "live" | "ptt";
  pttHolding: boolean;
  isTurnBusy: boolean;
  hasSideReply: boolean;
  isAsrBusy: boolean;
  voiceTakeoverPaused: boolean;
}): boolean {
  return (
    state.liveActive &&
    state.sessionMode === "ptt" &&
    !state.pttHolding &&
    !state.isTurnBusy &&
    !state.hasSideReply &&
    !state.isAsrBusy &&
    !state.voiceTakeoverPaused
  );
}

let activeLiveActionCancelHook: (() => boolean) | null = null;
let activeLiveSpeechInterruptHook: (() => boolean) | null = null;
let activeLiveTextInjectHook: ((text: string) => void) | null = null;
let activeLiveTurnSpeakHook: ((text: string) => void) | null = null;

/** Routes typed text directly into an active live voice session when one is running. */
export function injectRealtimeTextTurn(text: string): boolean {
  const clean = text.trim();
  if (!clean || !runtimeState.activeLiveTextInjectHook || !realtimeLiveActive()) return false;
  runtimeState.activeLiveTextInjectHook(clean);
  return true;
}

/**
 * Interrupts active speech or active task execution during a realtime session without
 * hanging up the live call (used by Escape and UI stop controls).
 */
export function stopRealtimeActionOnly(): boolean {
  const wasLiveActionRunning = runtimeState.activeLiveActionCancelHook ? runtimeState.activeLiveActionCancelHook() : false;
  const wasLiveSpeechInterrupted = runtimeState.activeLiveSpeechInterruptHook
    ? runtimeState.activeLiveSpeechInterruptHook()
    : false;
  const wasTaskRunning = agentStatus() === "running" || agentStatus() === "paused";
  if (wasTaskRunning && !wasLiveSpeechInterrupted) {
    stopTask({ keepLiveCall: true });
  }
  resolveActionGuard(false);
  realtimeActionRunning.set(false);
  const stoppedAny = wasTaskRunning || wasLiveActionRunning || wasLiveSpeechInterrupted;
  if (stoppedAny) {
    playSfx("stop");
    clearVirtualCursorCircleOnly();
  }
  return stoppedAny;
}


export async function startRealtimeSession(
  interactionMode: LocalRealtimeMode = "live",
): Promise<void> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) return;

  let { preset, creds, model: activeModelName, thinkingLevel, fastThinkingLevel } = getControlProvider();
  warmUpProviderTls(preset, creds);
  voiceNotice.set(null);
  if (agentStatus() !== "running") {
    liveTimeline.set([]);
    liveTaskPlan.set([]);
  }

  if (!hasCredentialsAuth(preset, creds)) {
    const title = isProviderUsingOAuth(preset, creds)
      ? `请先在 Agent 设置中登录 ${preset.shortName} 订阅账号`
      : `请先在 Agent 设置中配置 ${preset.shortName} 的 API Key`;
    voiceNotice.set({ ok: false, text: title });
    appendTimeline({
      kind: "system",
      title,
      ok: false,
    });
    return;
  }

  await Native.resetCursorTracking().catch(() => undefined);

  let effectiveVision = creds.visionEnabled;
  const refreshLiveControlProvider = () => {
    const latest = getControlProvider();
    preset = latest.preset;
    creds = latest.creds;
    activeModelName = latest.model;
    thinkingLevel = latest.thinkingLevel;
    fastThinkingLevel = latest.fastThinkingLevel;
    effectiveVision = latest.creds.visionEnabled;
  };
  const liveUnlockedGroups = new Set<ExecutionToolsetGroup>();
  const buildLiveTools = (goalHint: string, voiceMode: boolean) =>
    getToolsForMode(effectiveVision, {
      liveScreenShare: effectiveVision,
      liveVoiceMode: true,
      executionMode: !voiceMode,
      slimExecutionTools: !voiceMode,
      promptHint: goalHint,
      extraToolGroups: liveUnlockedGroups,
    });
  // In live voice mode with vision, SCStream screen sharing streams fresh frames automatically;
  // omit `capture_screen` so the model never wastes a round-trip taking manual screenshots.
  let tools = buildLiveTools("", isVoiceInteractionMode());
  let lastLiveToolsContextVersion = workspaceContextVersion();
  const callStartedAt = Date.now();
  markUserInteraction(callStartedAt);
  runtimeState.liveRealtimeTranscriptBuffer = [];
  runtimeState.lastRealtimeCallPrompt = "";
  runtimeState.lastRealtimeCallOutcome = "";
  const pendingUsage: Array<{ usage: TokenUsage; model: string }> = [];
  let lastSpokenPrompt = "";
  let callSessionId: string | null = null;
  let traceSessionId = generateSessionId();
  let callRunId = createRunId(interactionMode === "ptt" ? "ptt" : "live");
  const liveTraceMode = interactionMode === "ptt" ? "ptt" : "realtime";
  setActiveLogContext({
    sessionId: traceSessionId,
    runId: callRunId,
    mode: liveTraceMode,
  });
  logEvent({
    level: "info",
    module: "session",
    event: "session.start",
    sessionId: traceSessionId,
    runId: callRunId,
    mode: liveTraceMode,
    msg: `Started ${liveTraceMode} voice session (${activeModelName || preset.id})`,
    data: {
      provider: preset.id,
      model: activeModelName,
      visionEnabled: effectiveVision,
      voice: settings().localTtsVoice || "Vivian",
    },
  });
  let sessionActiveDurationMs = 0;
  let lastTurnCompletedAt = 0;
  let lastTurnCompletedApp = "";
  let turnIntentMerged = false;
  // Shares Halo's single continuous conversation (`runtimeState.liveMessages`, `runtimeState.liveMemorySummary`, `runtimeState.liveCompactedCount`)
  // across Panel text, Push-to-Talk, and Live Voice so PTT auto-close NEVER drops context.
  let liveVoiceOriginalGoal = "";
  let pausedVoiceTask: { goal: string; plan: TaskPlanStep[]; pausedAt: number } | null = null;
  let activeTurnAbort: AbortController | null = null;
  let activeStepAbort: AbortController | null = null;
  let activeSpeech: LocalSpeechPipeline | null = null;
  let activeTurnScheduler: LiveSpeechBeatScheduler | null = null;
  let activeTurnHandBus: HandMotorBus | null = null;
  let activeSideAbort: AbortController | null = null;
  let activeSideSpeech: LocalSpeechPipeline | null = null;
  let activeSideTurnGen = 0;
  let sideReplySeq = 0;
  let pttAutoCloseAbort: AbortController | null = null;

  const cancelPendingPttAutoClose = () => {
    if (pttAutoCloseAbort) {
      pttAutoCloseAbort.abort("cancelled");
      pttAutoCloseAbort = null;
    }
  };

  const canAutoClosePttNow = () =>
    shouldAutoClosePttSession({
      liveActive: realtimeLiveActive(),
      sessionMode: realtimeSessionMode(),
      pttHolding: realtimePttHolding(),
      isTurnBusy,
      hasSideReply: Boolean(activeSideAbort),
      isAsrBusy: isAsrTranscribingOrQueued(),
      voiceTakeoverPaused: pausedVoiceTask !== null,
    });

  /**
   * Automatically tears down a standalone Push-to-Talk session (mic stream, SCStream capture,
   * and floating status) once the task and its spoken reply complete, unless the user holds PTT
   * again or another turn starts.
   */
  const schedulePttAutoCloseIfIdle = (reason: string) => {
    if (!canAutoClosePttNow()) return;
    cancelPendingPttAutoClose();
    const ac = new AbortController();
    pttAutoCloseAbort = ac;
    const onStop = () => ac.abort("session_stopped");
    sessionAbort.signal.addEventListener("abort", onStop, { once: true });
    void (async () => {
      try {
        const mayHaveFreshSpeech =
          settings().autoSpeakOutcome &&
          (reason === "turn_completed" ||
            reason === "side_reply_completed" ||
            reason === "turn_error");
        if (mayHaveFreshSpeech || isLocalSpeechBusy()) {
          await waitForLocalSpeechIdle(20_000, ac.signal, {
            minGraceMs: mayHaveFreshSpeech ? 420 : 120,
          });
        }
        if (ac.signal.aborted || sessionAbort.signal.aborted) return;
        if (!canAutoClosePttNow() || isLocalSpeechBusy()) return;
        logEvent({
          level: "info",
          module: "session",
          event: "session.ptt_auto_close",
          sessionId: callSessionId ?? traceSessionId,
          runId: callRunId,
          mode: "ptt",
          ok: true,
          msg: `Auto-closed Push-to-Talk session (${reason})`,
          data: { reason },
        });
        await stopRealtimeLiveCall({ silentSfx: true });
      } finally {
        sessionAbort.signal.removeEventListener("abort", onStop);
        if (pttAutoCloseAbort === ac) {
          pttAutoCloseAbort = null;
        }
      }
    })();
  };
  let activeSharedTurnGen = nextLocalTurnGen();
  let isTurnBusy = false;
  let isExecutingTools = false;
  let turnHasSpokenOrActed = false;
  let activeStepIndex = 0;
  let turnRunSeq = 0;
  let activeTurnRunId = 0;
  let lastInterruptedAssistantSnippet: string | null = null;
  let lastSpokenTurnState: {
    turnGen: number;
    clauses: string[];
    fullText: string;
    startedAt: number;
  } | null = null;
  let lastFedFrameHash: string | null = null;
  let lastFedFrontmostApp = "";
  let lastSpeechPrewarmAt = 0;
  let lastUserInputAtMs = 0;
  let lastPendingUserText = "";
  let lastPushedUserMsgRef: ChatMessage | null = null;
  let turnExecutionChain: Promise<void> = Promise.resolve();
  const liveTurnSteers: string[] = [];
  const sessionAbort = new AbortController();

  const isSideChannelAudioActive = (): boolean =>
    Boolean(activeSideAbort) || (activeSideTurnGen > 0 && isLocalSpeakerActive());

  const estimateInterruptedExcerpt = (): string => {
    const activePartial =
      activeSideSpeech?.getDispatchedText().trim() ||
      activeSideSpeech?.getSpokenText().trim() ||
      activeSpeech?.getDispatchedText().trim() ||
      activeSpeech?.getSpokenText().trim() ||
      "";
    if (activePartial) return activePartial;
    if (lastSpokenTurnState && isLocalSpeakerActive()) {
      const elapsedSec = Math.max(0.2, (Date.now() - lastSpokenTurnState.startedAt) / 1000);
      // Approximate ~4.8 Chinese chars/sec spoken rate so history reflects what the user actually heard
      const estChars = Math.max(12, Math.min(lastSpokenTurnState.fullText.length, Math.round(elapsedSec * 4.8)));
      return lastSpokenTurnState.fullText.slice(0, estChars).trim();
    }
    return "";
  };

  const hasActiveRealtimeTask = (): boolean =>
    isTurnBusy && (isExecutingTools || activeStepIndex > 0 || liveTaskPlan().length > 0 || turnHasSpokenOrActed);

  const hasAnyActiveBackgroundTask = (): boolean =>
    hasActiveRealtimeTask() || agentStatus() === "running";

  const enqueueLiveSystemVoice = (text: string) => {
    const clean = text.trim();
    if (!clean || sessionAbort.signal.aborted) return;
    if (!isVoiceInteractionMode()) {
      flashCursorStatus(clean.slice(0, 14));
      return;
    }
    const voice = settings().localTtsVoice || "Vivian";
    void Native.voiceTtsEnqueue(activeSharedTurnGen, clean, voice, "").catch(() => undefined);
  };

  const speakShortAck = (text: string) => {
    const clean = text.trim();
    if (!clean || sessionAbort.signal.aborted) return;
    if (!isVoiceInteractionMode()) {
      flashCursorStatus(clean.slice(0, 14));
      return;
    }
    const ackGen = nextLocalTurnGen();
    activeSharedTurnGen = ackGen;
    const voice = settings().localTtsVoice || "Vivian";
    void Native.voiceStopSpeak()
      .catch(() => undefined)
      .then(() => {
        if (sessionAbort.signal.aborted) return;
        return Native.voiceTtsEnqueue(ackGen, clean, voice, "").catch(() => {
          void speakTextIfReady(clean, false);
        });
      });
  };

  const cancelSideChannelReply = (): boolean => {
    const wasRunning = Boolean(activeSideAbort || activeSideSpeech || activeSideTurnGen > 0);
    sideReplySeq += 1;
    activeSideTurnGen = 0;
    activeSideSpeech?.cancel();
    activeSideSpeech = null;
    activeSideAbort?.abort("interrupted");
    activeSideAbort = null;
    clearCursorActivity("rt_side_reply");
    return wasRunning;
  };

  /**
   * Concurrent side-channel reply for NORMAL interruptions (unrelated questions / chitchat /
   * screen commentary) while a background or multi-step task is running. Equipped with live
   * real-time screen frames and recent conversation context, while NEVER aborting or polluting
   * the active background task's plan or tool execution!
   */
  const runSideChannelReply = (spokenText: string) => {
    cancelSideChannelReply();
    const mySideId = ++sideReplySeq;
    const sideTurnGen = nextLocalTurnGen();
    activeSideTurnGen = sideTurnGen;
    const sideAbort = new AbortController();
    activeSideAbort = sideAbort;
    const onSessionAbort = () => sideAbort.abort("session_stopped");
    sessionAbort.signal.addEventListener("abort", onSessionAbort, { once: true });

    const bgTaskSummary = (
      liveVoiceOriginalGoal ||
      runtimeState.liveOriginalGoal ||
      agentStatusText() ||
      "正在执行的后台任务"
    ).slice(0, 120);

    setCursorActivity({
      id: "rt_side_reply",
      label: "快捷回复…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: true,
    });
    realtimeLiveStatus.set("快捷回复…");

    void (async () => {
      refreshLiveControlProvider();
      let streamingId: string | null = null;
      const sideSpeech = new LocalSpeechPipeline({
        turnGen: sideTurnGen,
        stepIndex: 0,
        contextHint: spokenText,
        deferPrematureCompletion: false,
        onDisplayText: (display) => {
          if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
          if (!streamingId) {
            streamingId = appendTimeline({ kind: "assistant", title: display });
          } else {
            updateTimelineTitle(streamingId, display);
          }
        },
        onSpeakingStart: () => {
          // Real CoreAudio playback (`poll.speaking`) drives the "正在说话…" waveform state;
          // side-channel enqueue acceptance simply clears the transient "快捷回复…" spinner.
          if (!sideAbort.signal.aborted && sideReplySeq === mySideId) {
            clearCursorActivity("rt_side_reply");
          }
        },
      });
      activeSideSpeech = sideSpeech;

      try {
        const recentTurns = runtimeState.liveRealtimeTranscriptBuffer
          .slice(-6)
          .map((t) => `${t.role === "user" ? "用户" : "Halo"}：${t.text.slice(0, 160)}`)
          .join("\n");
        const sideFrame = effectiveVision
          ? await grabLiveSharedScreenFrame({
              maxFrameAgeMs: 2000,
            })
          : null;
        if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;

        const sidePrompt = [
          "你是 Halo 的实时语音伴随对话通道。当前后台正在独立运行一项操作任务，用户在一边插话。",
          `当前后台任务：${bgTaskSummary}`,
          recentTurns ? `最近几句对话上下文：\n${recentTurns}` : "",
          "路由判断规则（完全基于自然语义理解，不要死板匹配关键词）：",
          "1. 如果用户表达了要**结束整个实时语音会话/道别/暂时没事了**（例如告别、先这样、不用了你歇着吧等），请**只在回复最开头输出 `[END_SESSION]`**，紧跟一句简短自然的道别（Halo 会在你说完后再自动挂断退出）。",
          "2. 如果用户其实是在**取消/停止**当前任务（但不一定是挂断会话），请**只在回复最开头输出 `[CANCEL_TASK]`**，系统会立刻帮你停掉任务，紧跟一句简短自然的回应（如「好，已经停下了」）。",
          "3. 如果用户其实是在**修改当前任务的步骤、要求、目标或操作方向**，请**只在回复最开头输出 `[STEER_TASK]`**，系统会立刻打断旧动作并把用户这句话交给主执行器热更新计划执行，紧跟一句简短自然的回应（如「好，马上改」）。严禁回复「正在进行中暂时没办法改」或反问用户重说！",
          "4. 如果只是纯闲聊、问时间/知识/屏幕信息且不影响后台任务，则不要加任何标签，像朋友一样自然陪聊即可。",
          !settings().autoSpeakOutcome
            ? "当前已关闭自动播报语音（静默模式）：回复将自动以屏幕文字标注形式呈现在屏幕上，请控制在 1 句精炼短语内。"
            : SPOKEN_OUTPUT_NOTE,
        ]
          .filter(Boolean)
          .join("\n\n");

        const sideUserMsg: ChatMessage = sideFrame && sideFrame.images.length > 0
          ? {
              role: "user",
              text: `${spokenText}\n${sideFrame.metaLine}`,
              images: sideFrame.images,
            }
          : { role: "user", text: spokenText };

        let sideControlBuffer = "";
        let sideControlResolved = false;
        let sideRequestedEndSession = false;
        const dispatchSideAction = (kind: "cancel" | "steer" | "end_session") => {
          if (kind === "end_session") {
            sideRequestedEndSession = true;
            return;
          }
          if (kind === "cancel") {
            liveTurnSteers.length = 0;
            liveTaskPlan.set([]);
            if (isTurnBusy || isExecutingTools || realtimeActionRunning()) {
              cancelLiveActionOnly();
            }
            if (agentStatus() === "running" || agentStatus() === "paused") {
              stopTask({ keepLiveCall: true });
            }
            flashCursorStatus("已停下");
          } else {
            if (isTurnBusy) {
              liveVoiceOriginalGoal = liveVoiceOriginalGoal
                ? appendSessionPrompt(liveVoiceOriginalGoal, spokenText)
                : spokenText;
              liveTurnSteers.push(spokenText);
              const steerSoftLifted = activeTurnHandBus?.supersedeOlderBeats(Number.MAX_SAFE_INTEGER, {
                softLiftActive: true,
                reason: "user_voice_steer",
              }).softLiftedActive;
              if (!steerSoftLifted) {
                void Native.cancelActiveExecution().catch(() => undefined);
              }
              activeSpeech?.cancel();
              activeSpeech = null;
              activeStepAbort?.abort("steered");
            } else if (agentStatus() === "running" || agentStatus() === "paused") {
              steerTask(spokenText);
            }
            flashCursorStatus("按引导调整…");
          }
        };

        const res = await callModel({
          preset,
          creds,
          systemPrompt: sidePrompt,
          messages: [sideUserMsg],
          tools: [],
          thinkingLevelOverride: creds.thinkingLevel,
          signal: sideAbort.signal,
          onTextDelta: (delta) => {
            if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
            if (!sideControlResolved) {
              sideControlBuffer += delta;
              const parsed = parseSemanticVoiceDirective(sideControlBuffer, false);
              if (parsed.pending) {
                return;
              }
              sideControlResolved = true;
              if (parsed.directive === "cancel_task") {
                dispatchSideAction("cancel");
              } else if (parsed.directive === "steer_task") {
                dispatchSideAction("steer");
              } else if (parsed.directive === "end_session") {
                dispatchSideAction("end_session");
              }
              if (parsed.spokenText) sideSpeech.pushDelta(parsed.spokenText);
              return;
            }
            sideSpeech.pushDelta(delta);
          },
        });
        if (!sideControlResolved && sideControlBuffer) {
          const parsed = parseSemanticVoiceDirective(sideControlBuffer, true);
          if (parsed.directive === "cancel_task") {
            dispatchSideAction("cancel");
          } else if (parsed.directive === "steer_task") {
            dispatchSideAction("steer");
          } else if (parsed.directive === "end_session") {
            dispatchSideAction("end_session");
          }
          if (parsed.spokenText) sideSpeech.pushDelta(parsed.spokenText);
          sideControlResolved = true;
        }
        const finalDisplay = await sideSpeech.finish(false);
        if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
        const cleanReply = (
          finalDisplay || parseVoiceToneTag(parsePointTag(res.text).spokenText).cleanText
        )
          .replace(/^\s*\[(?:CANCEL_TASK|STEER_TASK|END_SESSION)\]\s*/i, "")
          .trim();
        if (sideSpeech.hasEnqueuedSpeech() && cleanReply) {
          lastSpokenTurnState = {
            turnGen: sideTurnGen,
            clauses: sideSpeech.getEnqueuedClauses(),
            fullText: cleanReply,
            startedAt: Date.now(),
          };
        }
        if (cleanReply && !streamingId) {
          appendTimeline({ kind: "assistant", title: cleanReply });
        }
        if (cleanReply) {
          runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: cleanReply });
        }
        if (sideRequestedEndSession) {
          await waitForLocalSpeechIdle(10_000, sideAbort.signal, { minGraceMs: 260 });
          if (!sideAbort.signal.aborted && sideReplySeq === mySideId && (realtimeLiveActive() || realtimeLiveConnecting())) {
            await stopRealtimeLiveCall();
          }
        }
      } catch {
        // Silent on abort / transient side-channel failure so background task stays undisturbed
      } finally {
        sessionAbort.signal.removeEventListener("abort", onSessionAbort);
        if (activeSideSpeech === sideSpeech) activeSideSpeech = null;
        if (activeSideAbort === sideAbort) activeSideAbort = null;
        if (sideReplySeq === mySideId) {
          clearCursorActivity("rt_side_reply");
          if (realtimeLiveActive() && !isTurnBusy && agentStatus() !== "running") {
            syncLiveCursorState(
              realtimeLiveMuted()
                ? "muted"
                : realtimeSessionMode() === "ptt"
                  ? "ptt_standby"
                  : "listening",
            );
            if (realtimeSessionMode() === "ptt") {
              schedulePttAutoCloseIfIdle("side_reply_completed");
            }
          }
        }
      }
    })();
  };

  const mergeTurnPromptIntoCallSession = (sid: string, spoken: string) => {
    const clean = spoken.trim();
    if (!clean) return;
    updateAgent(sid, (prev) => {
      const isPlaceholder = prev.prompt === "实时语音任务" || prev.title === "实时语音任务";
      const nextPrompt = isPlaceholder ? clean : appendSessionPrompt(prev.prompt, clean);
      const firstLine = clean.split(/\r?\n/)[0] ?? clean;
      const nextTitle = isPlaceholder
        ? firstLine.length > 36
          ? `${firstLine.slice(0, 36)}…`
          : firstLine
        : prev.title;
      return {
        ...prev,
        title: nextTitle,
        prompt: nextPrompt,
        updatedAt: Date.now(),
      };
    });
  };

  const ensureVoiceTrajectory = (): string => {
    if (!callSessionId) {
      const created = createAgent(
        lastSpokenPrompt || "实时语音任务",
        "realtime",
        "realtime",
        traceSessionId,
      );
      callSessionId = created.id;
      updateAgent(created.id, (prev) => ({ ...prev, lastRunId: callRunId }));
      turnIntentMerged = Boolean(lastSpokenPrompt.trim());
      if (pendingUsage.length > 0) {
        for (const item of pendingUsage.splice(0, pendingUsage.length)) {
          recordSessionTokenUsage(created.id, item.usage, item.model, {
            baseUrl: resolveEffectiveBaseUrl(preset, creds),
            defaultBaseUrl: preset.defaultBaseUrl,
            providerId: preset.id,
          });
        }
      }
      return created.id;
    }
    if (!turnIntentMerged && lastSpokenPrompt.trim()) {
      mergeTurnPromptIntoCallSession(callSessionId, lastSpokenPrompt);
      turnIntentMerged = true;
    }
    return callSessionId;
  };

  const pruneOldScreenImages = () => {
    // Hysteresis batch-prune ONLY once >= IMAGE_PRUNE_HIGH_WATER image messages accumulate
    // (trimming back down to the latest 3): keeps the message prefix 100% immutable across
    // 10+ consecutive steps so cloud Prefix KV-Cache stays hot with full-res frames.
    let totalImageMsgs = 0;
    for (let i = 0; i < runtimeState.liveMessages.length; i++) {
      const m = runtimeState.liveMessages[i];
      if (m.role !== "assistant" && m.images && m.images.length > 0) {
        totalImageMsgs += 1;
      }
    }
    if (totalImageMsgs < IMAGE_PRUNE_HIGH_WATER) return;
    let keptCount = 0;
    for (let i = runtimeState.liveMessages.length - 1; i >= 0; i--) {
      const m = runtimeState.liveMessages[i];
      if (m.role !== "assistant" && m.images && m.images.length > 0) {
        if (keptCount < 3) {
          keptCount += 1;
        } else {
          runtimeState.liveMessages[i] = { ...m, images: undefined };
        }
      }
    }
  };

  const runVoiceTurn = async (
    spokenText: string,
    myTurnRunId: number,
    turnOpts?: { interruptedPivot?: boolean; coalesceReplace?: boolean },
  ) => {
    if (sessionAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;

    const turnStartedAt = Date.now();
    const voiceTurnId = createTurnId(callRunId, myTurnRunId);
    setActiveLogContext({
      sessionId: callSessionId ?? traceSessionId,
      runId: callRunId,
      turnId: voiceTurnId,
      step: 0,
      mode: liveTraceMode,
    });
    logEvent({
      level: "info",
      module: "session",
      event: "session.turn_start",
      sessionId: callSessionId ?? traceSessionId,
      runId: callRunId,
      turnId: voiceTurnId,
      mode: liveTraceMode,
      msg: `Voice turn ${myTurnRunId}: ${spokenText.slice(0, 100)}`,
      data: {
        interruptedPivot: Boolean(turnOpts?.interruptedPivot),
        coalesceReplace: Boolean(turnOpts?.coalesceReplace),
      },
    });
    // Never leak token usage from prior casual Q&A turns into a later trajectory session
    if (!callSessionId) {
      pendingUsage.length = 0;
    }
    const getLiveSessionDurationMs = () =>
      sessionActiveDurationMs + Math.max(1, Date.now() - turnStartedAt);

    const turnAbort = new AbortController();
    activeTurnAbort = turnAbort;
    const onSessionAbort = () => turnAbort.abort("session_stopped");
    sessionAbort.signal.addEventListener("abort", onSessionAbort, { once: true });

    // Single monotonic turnGen shared across steps in this turn so multi-step speech flows
    // smoothly without abrupt step-to-step audio cutoffs; bumped automatically after barge-in/steer.
    activeSharedTurnGen = nextLocalTurnGen();
    const prevGoalForTurn = liveVoiceOriginalGoal;
    const resumingPausedVoiceTask =
      pausedVoiceTask !== null && VOICE_RESUME_PAUSED_RE.test(spokenText.trim());
    const pausedSnapshot = pausedVoiceTask;
    pausedVoiceTask = null;
    realtimeLivePausedInfo.set(null);
    if (resumingPausedVoiceTask && pausedSnapshot) {
      liveVoiceOriginalGoal = pausedSnapshot.goal;
      liveTaskPlan.set(pausedSnapshot.plan);
    } else {
      liveVoiceOriginalGoal = spokenText;
      liveTaskPlan.set([]);
    }

    isTurnBusy = true;
    isExecutingTools = false;
    turnHasSpokenOrActed = false;
    activeStepIndex = 0;
    liveTurnSteers.length = 0;
    realtimeLiveStatus.set(resumingPausedVoiceTask ? "恢复执行中…" : "思考中…");
    syncLiveCursorState("thinking", {
      label: resumingPausedVoiceTask ? "恢复执行…" : undefined,
    });
    await Native.resetCursorTracking().catch(() => undefined);
    if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;

    let turnUsedSpatialMouse = false;
    let voiceHasRunGuiAction = false;
    let turnSpokeCompanionCue = false;
    let voiceTakeoverPaused = false;
    let voiceTakeoverTimer: ReturnType<typeof setInterval> | null = null;
    let voiceTakeoverProbing = false;
    let voiceTakeoverConfirmStreak = 0;
    let lastVoiceTakeoverMeta: Record<string, unknown> | null = null;

    const stopVoiceTakeoverWatcher = () => {
      voiceTakeoverConfirmStreak = 0;
      if (voiceTakeoverTimer) {
        clearInterval(voiceTakeoverTimer);
        voiceTakeoverTimer = null;
      }
    };

    const ensureVoiceTakeoverWatcher = () => {
      if (voiceTakeoverTimer || !settings().mouseTakeoverGuard) return;
      voiceTakeoverTimer = setInterval(() => {
        if (
          voiceTakeoverProbing ||
          voiceTakeoverPaused ||
          runtimeState.activeAnnotateScreenDepth > 0 ||
          !voiceHasRunGuiAction ||
          !settings().mouseTakeoverGuard ||
          turnAbort.signal.aborted ||
          activeTurnRunId !== myTurnRunId
        ) {
          voiceTakeoverConfirmStreak = 0;
          return;
        }
        voiceTakeoverProbing = true;
        void Native.checkHumanTakeover(HUMAN_TAKEOVER_THRESHOLD_PX)
          .then((res) => {
            const decision = shouldConfirmHumanTakeover(res, voiceTakeoverConfirmStreak);
            voiceTakeoverConfirmStreak = decision.nextStreak;
            if (
              decision.confirm &&
              !voiceTakeoverPaused &&
              !turnAbort.signal.aborted &&
              activeTurnRunId === myTurnRunId
            ) {
              lastVoiceTakeoverMeta = {
                trigger: decision.reason ?? "watcher",
                distance: Math.round(res?.distance ?? 0),
                cursorX: Math.round(res?.cursorX ?? 0),
                cursorY: Math.round(res?.cursorY ?? 0),
                physicalEventVerified: Boolean(res?.physicalEventVerified),
                physicalMoveEvents: res?.physicalMoveEvents ?? 0,
                physicalDragOrClick: Boolean(res?.physicalDragOrClick),
              };
              voiceTakeoverPaused = true;
              void Native.cancelActiveExecution().catch(() => undefined);
              activeSpeech?.cancel();
              activeStepAbort?.abort("human_takeover");
              turnAbort.abort("human_takeover");
            }
          })
          .catch(() => undefined)
          .finally(() => {
            voiceTakeoverProbing = false;
          });
      }, HUMAN_TAKEOVER_WATCH_INTERVAL_MS);
    };

    const pauseVoiceTurnForTakeover = (remainingCalls?: ToolCall[]) => {
      stopVoiceTakeoverWatcher();
      voiceTakeoverPaused = true;
      if (remainingCalls && remainingCalls.length > 0) {
        pushMissingToolPlaceholders(remainingCalls, {
          paused: true,
          reason: "Paused automatically because the user moved the physical mouse to take over.",
        });
      }
      runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);
      pausedVoiceTask = {
        goal: liveVoiceOriginalGoal || spokenText,
        plan: liveTaskPlan().map((s) => ({ ...s })),
        pausedAt: Date.now(),
      };
      const remainingSteps = pausedVoiceTask.plan
        .filter((s) => s.status !== "done")
        .map((s) => s.title)
        .filter(Boolean);
      const pausedStatusLabel =
        remainingSteps.length > 0
          ? `已暂停（剩余 ${remainingSteps.length} 步）· 说「继续」恢复`
          : "已暂停（手动接管）· 说「继续」恢复";
      const pausedCursorLabel =
        remainingSteps.length > 0
          ? `已暂停(${remainingSteps.length}步待续)·说继续`
          : "已暂停 · 说「继续」恢复";
      realtimeLivePausedInfo.set({
        statusLabel: pausedStatusLabel,
        cursorLabel: pausedCursorLabel,
        remainingSteps,
      });
      void Native.cancelActiveExecution().catch(() => undefined);
      activeTurnScheduler?.cancelAll();
      activeTurnScheduler = null;
      activeSpeech?.cancel();
      activeSpeech = null;
      releaseSpatialCursorDwell({ force: true });
      hideVirtualCursor();
      playSfx("stop");
      if (activeTurnRunId === myTurnRunId) {
        realtimeLiveStatus.set(pausedStatusLabel);
        syncLiveCursorState("paused", {
          label: pausedCursorLabel,
          keepDetached: false,
          force: true,
        });
        const remainingPreview =
          remainingSteps.length > 0
            ? `\n待继续步骤：${remainingSteps.slice(0, 3).join(" → ")}${remainingSteps.length > 3 ? " …" : ""}`
            : "";
        appendTimeline({
          kind: "system",
          title:
            remainingSteps.length > 0
              ? `已暂停（剩余 ${remainingSteps.length} 步待继续）`
              : "检测到手动操作，已自动暂停",
          detail: `已保留当前进度与计划，避免抢夺光标。忙完后直接说「继续」就会接着往下做。${remainingPreview}`,
        });
      }
      logEvent({
        level: "info",
        module: "session",
        event: "session.voice_paused_human_takeover",
        sessionId: callSessionId ?? traceSessionId,
        runId: callRunId,
        turnId: voiceTurnId,
        mode: liveTraceMode,
        ok: true,
        durationMs: Date.now() - turnStartedAt,
        msg: "Paused live voice task automatically due to physical mouse takeover",
        data: {
          thresholdPx: HUMAN_TAKEOVER_THRESHOLD_PX,
          ...(lastVoiceTakeoverMeta ?? {}),
        },
      });
    };

    const pushMissingToolPlaceholders = (remaining: ToolCall[], payload: Record<string, unknown>) => {
      for (const rem of remaining) {
        runtimeState.liveMessages.push({
          role: "tool",
          toolCallId: rem.id,
          toolName: rem.name || "unknown",
          content: JSON.stringify(payload),
        });
      }
    };

    let turnSpeechScheduler: LiveSpeechBeatScheduler | null = null;
    let turnHandBus: HandMotorBus | null = null;
    let turnVisualSync: LiveVisualSyncController | null = null;
    let turnErrored = false;
    try {
      refreshLiveControlProvider();
      if (turnOpts?.coalesceReplace && lastPushedUserMsgRef) {
        const dupIdx = runtimeState.liveMessages.lastIndexOf(lastPushedUserMsgRef);
        if (dupIdx >= 0) {
          runtimeState.liveMessages.splice(dupIdx, 1);
        }
        lastPushedUserMsgRef = null;
      }
      const interruptedSnippet = lastInterruptedAssistantSnippet;
      lastInterruptedAssistantSnippet = null;
      if (interruptedSnippet || turnOpts?.interruptedPivot) {
        runtimeState.liveMessages = annotateInterruptedAssistantHistory(runtimeState.liveMessages, interruptedSnippet);
      }
      const turnAnchor = formatTurnContextAnchor(runtimeState.lastFrontmostApp);
      const turnGoalHint = liveVoiceOriginalGoal || spokenText;
      const turnInitialExecMode = !isVoiceInteractionMode();
      const execTrajectoryHint = turnInitialExecMode
        ? buildTrajectoryHintForPrompt(turnGoalHint, {
            currentApp: runtimeState.lastFrontmostApp,
            excludeSessionId: callSessionId,
          })
        : "";
      const promptBody = resumingPausedVoiceTask && pausedSnapshot
        ? `[恢复执行] 用户刚刚手动接管操作并已忙完，现在说「${spokenText}」要求继续原任务「${pausedSnapshot.goal}」。请结合当前最新屏幕状态与未完成计划接着往下做，不要重复已完成的步骤。`
        : turnOpts?.interruptedPivot || interruptedSnippet
          ? `${turnAnchor} User interrupted you and switched direction (voice): ${spokenText}`
          : `${turnAnchor} User says (voice): ${spokenText}`;
      const promptPrefix = execTrajectoryHint ? `${promptBody}\n\n${execTrajectoryHint}` : promptBody;
      const turnDualSpeed = new DualSpeedExecutionController({
        initialLane: classifyExecutionPromptLane(turnGoalHint),
      });
      runtimeState.activeUnlockedToolGroups = liveUnlockedGroups;
      runtimeState.activeToolsetChangedFlag = false;
      // Run Turn-1 Decision Model lane routing IN PARALLEL with SCStream frame grab (0ms extra stall!)
      const [obsRes, turnLaneDecision] = await Promise.all([
        captureLiveSharedScreenMessage(promptPrefix, {
          maxFrameAgeMs: 300,
        }),
        turnInitialExecMode && getDecisionProvider().configured
          ? judgeTurnExecutionLane({
              sessionId: callSessionId ?? traceSessionId,
              goal: turnGoalHint,
              frontmostApp: runtimeState.lastFrontmostApp,
              signal: turnAbort.signal,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (turnLaneDecision?.confident) {
        turnDualSpeed.applyDecisionLaneVerdict(turnLaneDecision.lane);
      }
      if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
      if (obsRes.frameHash) lastFedFrameHash = obsRes.frameHash;
      if (obsRes.frontmostApp) lastFedFrontmostApp = obsRes.frontmostApp;
      runtimeState.liveMessages.push(obsRes.msg);
      lastPushedUserMsgRef = obsRes.msg;
      pruneOldScreenImages();

      tools = buildLiveTools(turnGoalHint, !turnInitialExecMode);
      lastLiveToolsContextVersion = workspaceContextVersion();

      let liveThinkingLevel = thinkingLevel;
      let compactionRefineSeq = 0;
      let repeatedToolSig = "";
      let repeatedToolStreak = 0;
      let cachedPromptParts = buildSystemPromptParts(
        effectiveVision,
        true,
        liveVoiceOriginalGoal || spokenText,
        callSessionId,
      );
      let cachedBaseSystemPrompt = buildSystemPrompt(
        effectiveVision,
        true,
        liveVoiceOriginalGoal || spokenText,
        callSessionId,
      );
      const voiceInputGuard = new InputGuard();
      voiceInputGuard.reset(turnStartedAt);
      let cachedPromptContextVersion = workspaceContextVersion();
      let cachedAutoSpeakOutcome = settings().autoSpeakOutcome;
      let turnUsedAnnotateScreen = false;
      let turnUsedThinkingHum = false;
      if (activeTurnScheduler) {
        activeTurnScheduler.cancelAll();
        activeTurnScheduler = null;
      }
      // Universal beat-aware shallow speech scheduler shared across ALL steps of this turn:
      // keeps active in-flight clause landing smoothly while naturally dropping stale queued
      // narration whenever Halo advances to a new action or spoken beat (typing, drawing, clicking).
      const turnSpeechSchedulerLocal = new LiveSpeechBeatScheduler({
        turnGen: activeSharedTurnGen,
        dispatchSink: async (turnGen, clause, voice, instruct) => {
          if (!settings().autoSpeakOutcome) {
            return false;
          }
          // Audio arbitration: never clobber an active concurrent side-channel reply
          // answering the user's live interruption while this background step runs.
          if (activeStepIndex >= 1 && isSideChannelAudioActive() && activeSideTurnGen !== turnGen) {
            return false;
          }
          if (activeSideTurnGen > 0 && !isSideChannelAudioActive()) {
            activeSideTurnGen = 0;
          }
          const res = await Native.voiceTtsEnqueue(turnGen, clause, voice, instruct);
          return res?.accepted !== false;
        },
      });
      turnSpeechScheduler = turnSpeechSchedulerLocal;
      activeTurnScheduler = turnSpeechSchedulerLocal;
      let turnBeatSeq = 0;
      let activeVoiceBeatId = 0;
      const turnHandBusLocal = new HandMotorBus({
        softLiftSink: () => Native.softFinishActiveStroke().catch(() => undefined),
        hardAbortSink: () => Native.cancelActiveExecution().catch(() => undefined),
      });
      turnHandBus = turnHandBusLocal;
      activeTurnHandBus = turnHandBusLocal;
      const turnVisualSyncLocal = effectiveVision
        ? new LiveVisualSyncController({
            onExternalSceneShift: () => {
              if (activeVoiceBeatId > 0) {
                turnSpeechSchedulerLocal.supersedeOlderBeats(activeVoiceBeatId, "visual_scene_shift");
              }
            },
            onMidActionAnomaly: (anomaly) => {
              turnHandBusLocal.supersedeOlderBeats(activeVoiceBeatId + 1, {
                softLiftActive: true,
                reason: anomaly.summary,
              });
              if (activeVoiceBeatId > 0) {
                turnSpeechSchedulerLocal.supersedeOlderBeats(
                  activeVoiceBeatId + 1,
                  "mid_action_anomaly",
                );
              }
            },
            onClearStaleAnnotation: () => {
              setCursorCircleHoldActive(false);
              void Native.annotateScreen({ x: 0, y: 0, style: "clear" }).catch(() => undefined);
            },
          })
        : null;
      turnVisualSync = turnVisualSyncLocal;
      turnVisualSyncLocal?.onFrameAnchored(obsRes.frontmostApp || runtimeState.lastFrontmostApp, obsRes.streamSeq);
      turnVisualSyncLocal?.start();
      const stepBeatRecords = new Map<
        number,
        {
          timelineId: string | null;
          convMsgRef: Extract<ChatMessage, { role: "assistant" }> | null;
          hasToolCalls: boolean;
        }
      >();
      if (cachedPromptContextVersion !== lastLiveToolsContextVersion) {
        lastLiveToolsContextVersion = cachedPromptContextVersion;
        tools = getToolsForMode(effectiveVision, {
          liveScreenShare: effectiveVision,
          liveVoiceMode: true,
        });
      }

      // Unlimited long-task loop: never cuts off active tasks at a fixed step count;
      // relies on rolling auto-compaction to keep context bounded indefinitely.
      for (let step = 0; ; step++) {
        if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) break;
        activeStepIndex = step;
        const stepBeatId = ++turnBeatSeq;
        activeVoiceBeatId = stepBeatId;
        let stepSupersededOlder = false;
        let voiceStepMutatedScreen = false;
        let voiceStepLaunchedApp = false;
        const advanceBeatForStep = (reason: string) => {
          if (step > 0 && !stepSupersededOlder) {
            stepSupersededOlder = true;
            turnSpeechSchedulerLocal.supersedeOlderBeats(stepBeatId, reason);
          }
        };

        const executeVoiceToolWithVisualSync = async (
          tc: ToolCall,
          onDriftHalt?: () => void,
        ): Promise<ToolExecOutcome> => {
          if (turnVisualSyncLocal && isVisibleDesktopActionTool(tc.name)) {
            const guard = await turnVisualSyncLocal.checkPreActionGuard({
              toolName: tc.name,
              stepAlreadyMutatedScreen: voiceStepMutatedScreen,
              batchLaunchedApp: voiceStepLaunchedApp,
            });
            if (!guard.allow) {
              onDriftHalt?.();
              turnSpeechSchedulerLocal.supersedeOlderBeats(stepBeatId, "visual_drift_guard");
              const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
              if (fresh) {
                if (fresh.frameHash) lastFedFrameHash = fresh.frameHash;
                if (fresh.frontmostApp) lastFedFrontmostApp = fresh.frontmostApp;
                turnVisualSyncLocal.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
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
          const trackSelfVisual = Boolean(turnVisualSyncLocal && isVisibleDesktopActionTool(tc.name));
          if (trackSelfVisual) turnVisualSyncLocal!.beginSelfAction(tc.name);
          try {
            const runVoiceMotor = () => executeTool(tc.name, tc.arguments, turnAbort.signal);
            let res: ToolExecOutcome;
            if (isVisibleDesktopActionTool(tc.name)) {
              const busOutcome = await turnHandBusLocal.enqueue<ToolExecOutcome>({
                id: tc.id,
                beatId: activeVoiceBeatId,
                toolName: tc.name,
                label: typeof tc.arguments.label === "string" ? tc.arguments.label : undefined,
                weight: normalizeBrushWeight(tc.arguments.weight),
                softLiftCapable: isSoftLiftCapableTool(tc.name),
                interruptible: true,
                execute: runVoiceMotor,
              });
              if (busOutcome.status === "error") throw busOutcome.error;
              if (busOutcome.status === "superseded" || busOutcome.status === "aborted") {
                const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
                return {
                  ok: false,
                  summary: "实时画面或语音指令已更新，已平滑收手并同步最新画面",
                  content: JSON.stringify({ ok: false, superseded: true }),
                  images: fresh?.images,
                };
              }
              res = busOutcome.value!;
              if (busOutcome.softLifted) {
                const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
                if (fresh) {
                  if (fresh.frameHash) lastFedFrameHash = fresh.frameHash;
                  if (fresh.frontmostApp) lastFedFrontmostApp = fresh.frontmostApp;
                  turnVisualSyncLocal?.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
                }
                res = {
                  ...res,
                  summary: `${res.summary}（中途平滑收锋）`,
                  images: fresh?.images ?? res.images,
                };
              }
            } else {
              res = await runVoiceMotor();
            }
            if (res.ok && isVisibleDesktopActionTool(tc.name)) {
              voiceStepMutatedScreen = true;
              if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) voiceStepLaunchedApp = true;
              if (tc.name === "annotate_screen") {
                turnVisualSyncLocal?.markAnnotationActive(!isVisualTeardownToolCall(tc.name, tc.arguments));
              }
            }
            return res;
          } finally {
            if (trackSelfVisual) {
              turnVisualSyncLocal!.endSelfAction({ updatedFrontmostApp: runtimeState.lastFrontmostApp });
            }
          }
        };
        patchActiveLogContext({
          sessionId: callSessionId ?? traceSessionId,
          runId: callRunId,
          turnId: voiceTurnId,
          step,
        });
        if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;

        // Hot-refresh live model / thinking level / provider credentials if user changed Agent Settings mid-session
        const prevVision = effectiveVision;
        refreshLiveControlProvider();
        liveThinkingLevel = thinkingLevel;

        // Hot-refresh live Skills / MCP tools / Agent prompt when workspace, vision, mode, or unlocked toolsets change
        const curLiveCtxVer = workspaceContextVersion();
        const curAutoSpeak = settings().autoSpeakOutcome;
        if (
          curLiveCtxVer !== cachedPromptContextVersion ||
          curAutoSpeak !== cachedAutoSpeakOutcome ||
          effectiveVision !== prevVision ||
          runtimeState.activeToolsetChangedFlag
        ) {
          cachedPromptContextVersion = curLiveCtxVer;
          cachedAutoSpeakOutcome = curAutoSpeak;
          lastLiveToolsContextVersion = curLiveCtxVer;
          runtimeState.activeToolsetChangedFlag = false;
          tools = buildLiveTools(liveVoiceOriginalGoal || spokenText, curAutoSpeak);
          cachedPromptParts = buildSystemPromptParts(
            effectiveVision,
            true,
            liveVoiceOriginalGoal || spokenText,
            callSessionId,
          );
          cachedBaseSystemPrompt = buildSystemPrompt(
            effectiveVision,
            true,
            liveVoiceOriginalGoal || spokenText,
            callSessionId,
          );
        }

        if (liveTurnSteers.length > 0) {
          voiceInputGuard.invalidate("voice_steer");
          // Advance turnGen after consuming a mid-task user steer so any earlier barge-in
          // never mutes Halo's reply to the user's new guidance!
          activeSharedTurnGen = nextLocalTurnGen();
          const mergedSteer = liveTurnSteers.splice(0, liveTurnSteers.length).join("\n");
          realtimeLiveStatus.set("按引导调整…");
          syncLiveCursorState("thinking", {
            label: "按引导调整…",
            keepDetached: turnUsedSpatialMouse,
          });
          const steerObs = await captureLiveSharedScreenMessage(
            `[用户中途实时修改/调整指令 — 必须立即采纳，直接修改剩余步骤并调用 update_plan 热更新计划，严禁拒绝或反问]: ${mergedSteer}`,
            {
              maxFrameAgeMs: 300,
            },
          );
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
          if (steerObs.frameHash) lastFedFrameHash = steerObs.frameHash;
          if (steerObs.frontmostApp) lastFedFrontmostApp = steerObs.frontmostApp;
          turnVisualSyncLocal?.onFrameAnchored(steerObs.frontmostApp || runtimeState.lastFrontmostApp, steerObs.streamSeq);
          runtimeState.liveMessages.push(steerObs.msg);
          pruneOldScreenImages();
          cachedPromptParts = buildSystemPromptParts(
            effectiveVision,
            true,
            liveVoiceOriginalGoal || spokenText,
            callSessionId,
          );
          cachedBaseSystemPrompt = buildSystemPrompt(
            effectiveVision,
            true,
            liveVoiceOriginalGoal || spokenText,
            callSessionId,
          );
        }

        // Full Agent long-task context hygiene: heal tool pairs + zero-latency local rolling compaction
        // in real-time voice mode (eliminates 5-7s synchronous LLM compaction stalls & cache thrashing!).
        runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);
        const baseSystemPrompt = cachedBaseSystemPrompt;
        const compacted = await compactConversationIfNeeded({
          preset,
          creds,
          baseSystemPrompt,
          messages: runtimeState.liveMessages,
          existingSummary: runtimeState.liveMemorySummary,
          compactedCount: runtimeState.liveCompactedCount,
          originalGoal: liveVoiceOriginalGoal,
          plan: liveTaskPlan(),
          signal: turnAbort.signal,
          preferLocalSummary: true,
        });
        if (compacted.usage) {
          if (callSessionId) {
            recordSessionTokenUsage(callSessionId, compacted.usage, activeModelName, {
              baseUrl: resolveEffectiveBaseUrl(preset, creds),
              defaultBaseUrl: preset.defaultBaseUrl,
              providerId: preset.id,
            });
          } else {
            pendingUsage.push({ usage: compacted.usage, model: activeModelName });
          }
        }
        if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
        runtimeState.liveMessages = compacted.messages;
        if (compacted.compacted) {
          runtimeState.liveMemorySummary = compacted.memorySummary;
          runtimeState.liveCompactedCount = compacted.compactedCount;
          schedulePersistContinuousConversation();
          logEvent({
            level: "info",
            module: "session",
            event: "context.compacted",
            sessionId: callSessionId ?? traceSessionId,
            runId: callRunId,
            turnId: voiceTurnId,
            step,
            mode: liveTraceMode,
            ok: true,
            msg: `Auto-compacted live long-task context (${compacted.compactedCount} msgs archived)`,
            data: {
              compactedCount: compacted.compactedCount,
              remainingMessages: runtimeState.liveMessages.length,
              summaryChars: runtimeState.liveMemorySummary.length,
            },
          });
          // Quietly refine the rolling summary with the background model slot (zero foreground stall!)
          if (compacted.archivedTranscript) {
            const bg = getBackgroundProvider();
            if (hasCredentialsAuth(bg.preset, bg.creds)) {
              const myRefineSeq = ++compactionRefineSeq;
              const prevSummarySnapshot = runtimeState.liveMemorySummary;
              void refineCompactedSummaryAsync({
                preset: bg.preset,
                creds: bg.creds,
                originalGoal: liveVoiceOriginalGoal,
                existingSummary: prevSummarySnapshot,
                archivedTranscript: compacted.archivedTranscript,
                signal: turnAbort.signal,
              }).then((refined) => {
                if (
                  refined?.summary &&
                  myRefineSeq === compactionRefineSeq &&
                  !turnAbort.signal.aborted &&
                  activeTurnRunId === myTurnRunId
                ) {
                  runtimeState.liveMemorySummary = refined.summary;
                  schedulePersistContinuousConversation();
                }
                if (refined?.usage) {
                  const bgModelName = (bg.creds.model || bg.preset.defaultBackgroundModel || bg.preset.defaultModel).trim();
                  if (callSessionId) {
                    recordSessionTokenUsage(callSessionId, refined.usage, bgModelName, {
                      baseUrl: resolveEffectiveBaseUrl(bg.preset, bg.creds),
                      defaultBaseUrl: bg.preset.defaultBaseUrl,
                      providerId: bg.preset.id,
                    });
                  } else {
                    pendingUsage.push({ usage: refined.usage, model: bgModelName });
                  }
                }
              });
            }
          }
        }

        const stepExecutionMode = !isVoiceInteractionMode();
        const stepSpeedChoice = turnDualSpeed.resolveThinkingLevel({
          executionMode: stepExecutionMode,
          fastThinkingLevel,
          deepThinkingLevel: thinkingLevel,
        });
        liveThinkingLevel = stepSpeedChoice.level;
        const stepEscalationNote = turnDualSpeed.consumeEscalationNote();
        const livePromptCacheKey = `halo:continuous:${stepExecutionMode ? "exec" : "voice"}`;

        const doomLoopNudge =
          repeatedToolStreak >= 5
            ? "[System hint: the last several identical actions did not change the screen or kept failing. Pause briefly, reassess the live screen, and try a different approach or ask the user if needed.]"
            : "";
        // In Execution Mode, avoid repeating `originalGoal` in the moving trailing `[Runtime Context]`
        // so normal fast steps keep `dynamicTail === ""` and hit 100% Append-Only Prefix KV-Cache!
        const liveSplitPrompt = buildSplitSystemPrompt(
          cachedPromptParts.staticPrefix,
          runtimeState.liveMemorySummary,
          {
            originalGoal: stepExecutionMode ? "" : liveVoiceOriginalGoal,
            plan: liveTaskPlan(),
            extraDynamicSections: [
              ...cachedPromptParts.dynamicSections,
              stepEscalationNote,
              doomLoopNudge,
            ].filter(Boolean),
          },
        );

        // Per-step AbortController linked to `turnAbort` so mid-thinking Steering can abort ONLY
        // this stale LLM call and seamlessly re-enter the loop without destroying the task or plan!
        const stepAbort = new AbortController();
        activeStepAbort = stepAbort;
        const onTurnAbortForStep = () => stepAbort.abort(turnAbort.signal.reason || "turn_aborted");
        turnAbort.signal.addEventListener("abort", onTurnAbortForStep, { once: true });

        // Avoid flashing "思考中…" on every fast continuous step; only show it if an LLM call
        // genuinely takes >420ms before the first text or tool delta arrives.
        let slowThinkHintTimer: ReturnType<typeof setTimeout> | null = null;
        if (step > 0 && !isLocalSpeakerActive()) {
          const planHint = buildPlanProgressLabel("继续推进…");
          slowThinkHintTimer = setTimeout(() => {
            slowThinkHintTimer = null;
            if (!stepAbort.signal.aborted && activeTurnRunId === myTurnRunId && !isExecutingTools) {
              realtimeLiveStatus.set(planHint);
              syncLiveCursorState("thinking", { label: planHint, keepDetached: turnUsedSpatialMouse });
            }
          }, 420);
        }

        const createStepSpeech = () => {
          let streamingAssistantId: string | null = null;
          const beatRecord = {
            timelineId: null as string | null,
            convMsgRef: null as Extract<ChatMessage, { role: "assistant" }> | null,
            hasToolCalls: false,
          };
          stepBeatRecords.set(stepBeatId, beatRecord);
          // Settled thought-speech-action cadence (`speak_first` default):
          // streams spoken clauses immediately as tokens arrive while holding visible desktop
          // actions until cloud streaming settles and active speech lands cleanly (unless the
          // model explicitly emits `[TIMING:visual_first]` or `[TIMING:act_first]`).
          const speech = new LocalSpeechPipeline({
            turnGen: activeSharedTurnGen,
            stepIndex: step,
            beatId: stepBeatId,
            scheduler: turnSpeechSchedulerLocal,
            defaultDroppable: false,
            contextHint: spokenText,
            initialTimingMode: "speak_first",
            deferPrematureCompletion: tools.length > 0,
            isSpeakerActive: isLocalSpeakerActive,
            onFirstClause: () => {
              advanceBeatForStep("next_beat_speech");
            },
            onClauseSuperseded: ({ beatId, dispatchedText }) => {
              const rec = stepBeatRecords.get(beatId);
              if (!rec || !rec.hasToolCalls) return;
              const actual = dispatchedText.trim();
              if (rec.timelineId && actual) {
                updateTimelineTitle(rec.timelineId, actual);
              }
              if (rec.convMsgRef) {
                rec.convMsgRef.text = actual
                  ? `${actual} [后续过场口播已随新动作自然收口]`
                  : "[本步过场口播已随新动作自然收口]";
              }
            },
            onDisplayText: (display) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              if (!streamingAssistantId) {
                streamingAssistantId = appendTimeline({ kind: "assistant", title: display });
              } else {
                updateTimelineTitle(streamingAssistantId, display);
              }
              beatRecord.timelineId = streamingAssistantId;
            },
            onPoint: (point) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              resetLiveCursorStateCache();
              const sid = ensureVoiceTrajectory();
              triggerCursorPointFromTag(point, undefined, sid, "normalized");
              setSessionDuration(sid, getLiveSessionDurationMs());
            },
            onSpeakingStart: () => {
              if (!stepAbort.signal.aborted && activeTurnRunId === myTurnRunId) {
                // Mark that speech was accepted; actual "说话中… / 正在说话…" UI & cursor state is
                // driven by real CoreAudio playback (`poll.speaking`), never faked before sound starts.
                turnHasSpokenOrActed = true;
              }
            },
          });
          return { speech, getStreamingId: () => streamingAssistantId, beatRecord };
        };

        let { speech, getStreamingId, beatRecord } = createStepSpeech();
        activeSpeech = speech;

        let response;
        const liveLlmStartedAt = Date.now();
        let liveLlmFirstDeltaAt = 0;
        let liveLlmCompacted = false;

        const SLOW_BRIDGE_TOOL_RE = /^(?:mcp_|run_shell$|web_search$|web_fetch$)/;
        const FIRST_STEP_GUI_BRIDGE_TOOLS = new Set([
          "mouse_click",
          "keyboard_type",
          "keyboard_hotkey",
          "mouse_scroll",
          "mouse_drag",
          "mouse_sketch",
          "open_app",
        ]);
        let stepSpokeFallbackBridge = false;
        const enqueueStepBridgeCue = (cue: string) => {
          const clean = cue.trim();
          if (!clean || !settings().autoSpeakOutcome || turnAbort.signal.aborted) return;
          if (isLocalSpeechBusy()) return;
          const voice = settings().localTtsVoice || "Vivian";
          const resolved = resolveBeatClauseInstruct({
            clause: clean,
            contextHint: spokenText,
            voiceId: voice,
          });
          turnSpeechSchedulerLocal.enqueue({
            turnGen: activeSharedTurnGen,
            beatId: stepBeatId,
            clause: clean,
            voice,
            instruct: resolved.instruct,
            droppable: true,
            allowContinuityBridge: true,
          });
        };
        const triggerSilentToolBridgeIfNeeded = (tc: ToolCall): (() => void) => {
          if (
            !settings().autoSpeakOutcome ||
            stepSpokeFallbackBridge ||
            turnAbort.signal.aborted ||
            activeTurnRunId !== myTurnRunId
          ) {
            return () => undefined;
          }
          const alreadySpokeThisStep = speech.getSpokenText().trim().length > 0;
          if (alreadySpokeThisStep) {
            turnSpokeCompanionCue = true;
            return () => undefined;
          }
          const cue = buildNaturalToolLeadIn(tc.name, tc.arguments);
          if (!cue) return () => undefined;
          // Immediate brief lead-in on step 0 first GUI action when the model emitted zero text
          if (step === 0 && !turnSpokeCompanionCue && FIRST_STEP_GUI_BRIDGE_TOOLS.has(tc.name)) {
            stepSpokeFallbackBridge = true;
            turnSpokeCompanionCue = true;
            enqueueStepBridgeCue(cue);
            return () => undefined;
          }
          // Delayed reassuring cue if a slow tool (MCP image gen, shell, web) runs >1.8s in silence
          if (SLOW_BRIDGE_TOOL_RE.test(tc.name)) {
            const timer = setTimeout(() => {
              if (
                stepSpokeFallbackBridge ||
                turnAbort.signal.aborted ||
                activeTurnRunId !== myTurnRunId ||
                !settings().autoSpeakOutcome ||
                speech.getSpokenText().trim().length > 0 ||
                isLocalSpeechBusy()
              ) {
                return;
              }
              stepSpokeFallbackBridge = true;
              turnSpokeCompanionCue = true;
              enqueueStepBridgeCue(cue);
            }, 1800);
            return () => clearTimeout(timer);
          }
          return () => undefined;
        };

        // Streaming ActionQueue in Realtime Voice Mode:
        // Only allows non-visible bookkeeping tools to overlap SSE streaming; all visible desktop
        // actions wait until cloud thinking settles and `decidePreToolSpeechGate` confirms speech
        // has landed cleanly so hands never jump ahead of the mouth.
        let voiceStreamSawReadOnly = false;
        const voiceActionQueue = new StreamingActionQueue<ToolExecOutcome>({
          signal: stepAbort.signal,
          canStreamExecute: (tc) => {
            if (isConcurrentSafeTool(tc.name)) {
              voiceStreamSawReadOnly = true;
              return false;
            }
            return canStreamExecuteVoiceTool({
              toolCall: tc,
              sawReadOnlyInStream: voiceStreamSawReadOnly,
              hasLiveTurnSteers: liveTurnSteers.length > 0,
              requiresConfirmation: assessToolRisk(tc.name, tc.arguments).requiresConfirmation,
              executionMode: stepExecutionMode,
            });
          },
          executor: async (tc) => {
            if (isVisibleDesktopActionTool(tc.name)) {
              advanceBeatForStep("next_beat_stream_action");
            }
            isExecutingTools = true;
            turnHasSpokenOrActed = true;
            realtimeActionRunning.set(true);
            if (isSubstantiveActionTool(tc.name)) {
              ensureVoiceTrajectory();
            }
            const clearBridge = triggerSilentToolBridgeIfNeeded(tc);
            try {
              return await executeVoiceToolWithVisualSync(tc, () => voiceActionQueue.haltPending());
            } finally {
              clearBridge();
            }
          },
        });

        // Human-like slow-thinking bridge: if a cloud LLM turn takes >3.8s before emitting its
        // first token while Halo is completely silent (and user is not speaking), murmur ONE brief
        // droppable natural filler so Halo never feels frozen like a statue on a rare tail-latency turn.
        const SLOW_THINK_HUM_CUES = ["嗯，我想一下…", "稍等，我看一眼…"];
        let slowThinkVoiceTimer: ReturnType<typeof setTimeout> | null =
          settings().autoSpeakOutcome && !turnUsedThinkingHum
            ? setTimeout(() => {
                slowThinkVoiceTimer = null;
                if (
                  liveLlmFirstDeltaAt > 0 ||
                  turnUsedThinkingHum ||
                  stepAbort.signal.aborted ||
                  turnAbort.signal.aborted ||
                  activeTurnRunId !== myTurnRunId ||
                  !settings().autoSpeakOutcome ||
                  isExecutingTools ||
                  isLocalSpeechBusy() ||
                  isLocalUserSpeaking() ||
                  isAsrTranscribingOrQueued()
                ) {
                  return;
                }
                turnUsedThinkingHum = true;
                const hum = SLOW_THINK_HUM_CUES[step % SLOW_THINK_HUM_CUES.length];
                enqueueStepBridgeCue(hum);
              }, 3800)
            : null;
        const clearSlowThinkTimers = () => {
          if (slowThinkHintTimer) {
            clearTimeout(slowThinkHintTimer);
            slowThinkHintTimer = null;
          }
          if (slowThinkVoiceTimer) {
            clearTimeout(slowThinkVoiceTimer);
            slowThinkVoiceTimer = null;
          }
        };

        const liveSpecCursor = new SpeculativeCursorController({
          canPreMove: () =>
            !stepAbort.signal.aborted &&
            !turnAbort.signal.aborted &&
            !voiceTakeoverPaused &&
            activeTurnRunId === myTurnRunId &&
            (stepExecutionMode || (!isLocalSpeechBusy() && !speech.hasEnqueuedSpeech())) &&
            !voiceActionQueue.hasStreamedActions,
          performPreMove: async (target) => {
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
          },
        });

        try {
          response = await callModel({
            preset,
            creds,
            systemPrompt: liveSplitPrompt.staticPrefix,
            systemPromptDynamic: liveSplitPrompt.dynamicTail || undefined,
            promptCacheKey: livePromptCacheKey,
            messages: runtimeState.liveMessages,
            tools,
            thinkingLevelOverride: liveThinkingLevel,
            liveVoiceMode: !stepExecutionMode,
            signal: stepAbort.signal,
            onFirstByteRetry: (attempt, timeoutMs) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              logEvent({
                level: "warn",
                module: "llm",
                event: "llm.first_byte_retry",
                sessionId: callSessionId ?? traceSessionId,
                runId: callRunId,
                turnId: voiceTurnId,
                step,
                mode: liveTraceMode,
                ok: false,
                durationMs: Date.now() - liveLlmStartedAt,
                msg: `Live LLM stalled ${Math.round(timeoutMs / 1000)}s before first byte; re-dialing (attempt ${attempt})`,
                data: { provider: preset.id, model: activeModelName, attempt, timeoutMs },
              });
              realtimeLiveStatus.set("重连思考中…");
              syncLiveCursorState("thinking", {
                label: "重连思考中…",
                keepDetached: turnUsedSpatialMouse,
              });
            },
            onTextDelta: (delta) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              clearSlowThinkTimers();
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              speech.pushDelta(delta);
            },
            onToolCallStart: (toolName) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              clearSlowThinkTimers();
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              speech.markToolCallStarted(toolName);
              // Keep the calm "说话中…" status while Halo is still narrating before a visible
              // desktop action, instead of flashing a premature "点击/快捷键" spinner mid-sentence.
              if (
                isVisibleDesktopActionTool(toolName) &&
                (speech.hasEnqueuedSpeech() || isLocalSpeechBusy())
              ) {
                return;
              }
              const label = friendlyToolStatus(toolName);
              realtimeLiveStatus.set(label);
              setCursorStatus(label, undefined, "spinner", undefined, {
                keepDetached: turnUsedSpatialMouse,
              });
            },
            onToolCallDelta: (toolName, partialArgsJson, index) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              liveSpecCursor.onToolCallDelta(toolName, partialArgsJson, index);
            },
            onToolCallReady: (tc) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              clearSlowThinkTimers();
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              liveSpecCursor.dispose();
              voiceActionQueue.enqueueFromStream(tc);
            },
          });
        } catch (callErr) {
          liveSpecCursor.dispose();
          voiceActionQueue.haltPending();
          if (
            voiceTakeoverPaused ||
            stepAbort.signal.reason === "human_takeover" ||
            turnAbort.signal.reason === "human_takeover"
          ) {
            speech.cancel();
            if (activeSpeech === speech) activeSpeech = null;
            pauseVoiceTurnForTakeover();
            return;
          }
          // Explicit steering interrupted the in-flight LLM stream: keep task & plan intact and
          // immediately loop to consume `liveTurnSteers` with a fresh screen observation!
          if (
            !turnAbort.signal.aborted &&
            stepAbort.signal.aborted &&
            stepAbort.signal.reason === "steered" &&
            activeTurnRunId === myTurnRunId
          ) {
            speech.cancel();
            if (activeSpeech === speech) activeSpeech = null;
            continue;
          }
          if (
            !stepAbort.signal.aborted &&
            activeTurnRunId === myTurnRunId &&
            isContextOverflowError(callErr)
          ) {
            liveLlmCompacted = true;
            logEvent({
              level: "warn",
              module: "llm",
              event: "llm.context_overflow_retry",
              sessionId: callSessionId ?? traceSessionId,
              runId: callRunId,
              turnId: voiceTurnId,
              step,
              mode: liveTraceMode,
              msg: `Live context overflow on ${activeModelName || preset.id}; compacting`,
            });
            realtimeLiveStatus.set("整理上下文…");
            syncLiveCursorState("thinking", {
              label: "整理上下文…",
              keepDetached: turnUsedSpatialMouse,
            });
            const forced = await compactConversationIfNeeded({
              preset,
              creds,
              baseSystemPrompt,
              messages: runtimeState.liveMessages,
              existingSummary: runtimeState.liveMemorySummary,
              compactedCount: runtimeState.liveCompactedCount,
              originalGoal: liveVoiceOriginalGoal,
              plan: liveTaskPlan(),
              signal: stepAbort.signal,
              force: true,
              compactionTimeoutMs: 7_000,
            });
            if (forced.usage) {
              if (callSessionId) {
                recordSessionTokenUsage(callSessionId, forced.usage, activeModelName, {
                  baseUrl: resolveEffectiveBaseUrl(preset, creds),
                  defaultBaseUrl: preset.defaultBaseUrl,
                  providerId: preset.id,
                });
              } else {
                pendingUsage.push({ usage: forced.usage, model: activeModelName });
              }
            }
            if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
            if (stepAbort.signal.aborted && stepAbort.signal.reason === "steered") {
              speech.cancel();
              if (activeSpeech === speech) activeSpeech = null;
              continue;
            }
            runtimeState.liveMessages = forced.messages;
            runtimeState.liveMemorySummary = forced.memorySummary;
            runtimeState.liveCompactedCount = forced.compactedCount;
            schedulePersistContinuousConversation();
            syncLiveCursorState("thinking", {
              label: buildPlanProgressLabel("思考中…"),
              keepDetached: turnUsedSpatialMouse,
            });
            const retryBundle = createStepSpeech();
            speech = retryBundle.speech;
            getStreamingId = retryBundle.getStreamingId;
            beatRecord = retryBundle.beatRecord;
            activeSpeech = speech;
            const retryVoiceSplit = buildSplitSystemPrompt(
              cachedPromptParts.staticPrefix,
              runtimeState.liveMemorySummary,
              {
                originalGoal: liveVoiceOriginalGoal,
                plan: liveTaskPlan(),
                extraDynamicSections: cachedPromptParts.dynamicSections,
              },
            );
            response = await callModel({
              preset,
              creds,
              systemPrompt: retryVoiceSplit.staticPrefix,
              systemPromptDynamic: retryVoiceSplit.dynamicTail,
              messages: runtimeState.liveMessages,
              tools,
              thinkingLevelOverride: liveThinkingLevel,
              signal: stepAbort.signal,
              onTextDelta: (delta) => {
                if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
                speech.pushDelta(delta);
              },
              onToolCallStart: (toolName) => {
                if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
                speech.markToolCallStarted(toolName);
                const label = friendlyToolStatus(toolName);
                realtimeLiveStatus.set(label);
                setCursorStatus(label, undefined, "spinner", undefined, {
                  keepDetached: turnUsedSpatialMouse,
                });
              },
            });
          } else {
            if (!stepAbort.signal.aborted) {
              logEvent({
                level: "error",
                module: "llm",
                event: "llm.call_error",
                sessionId: callSessionId ?? traceSessionId,
                runId: callRunId,
                turnId: voiceTurnId,
                step,
                mode: liveTraceMode,
                ok: false,
                durationMs: Date.now() - liveLlmStartedAt,
                msg: `Live model call failed (${preset.id}/${activeModelName})`,
                data: { provider: preset.id, model: activeModelName, thinkingLevel: liveThinkingLevel },
                error: callErr,
              });
            }
            throw callErr;
          }
        } finally {
          clearSlowThinkTimers();
          turnAbort.signal.removeEventListener("abort", onTurnAbortForStep);
          if (activeStepAbort === stepAbort) activeStepAbort = null;
        }

        const hasToolCalls = response.toolCalls.length > 0;
        const finalDisplay = await speech.finish(
          hasToolCalls,
          response.toolCalls.map((tc) => tc.name),
        );
        if (activeSpeech === speech) {
          activeSpeech = null;
        }
        if (response.usage) {
          if (callSessionId) {
            recordSessionTokenUsage(callSessionId, response.usage, activeModelName, {
              baseUrl: resolveEffectiveBaseUrl(preset, creds),
              defaultBaseUrl: preset.defaultBaseUrl,
              providerId: preset.id,
            });
          } else {
            pendingUsage.push({ usage: response.usage, model: activeModelName });
            if (pendingUsage.length > 64) pendingUsage.shift();
          }
        }
        voiceInputGuard.recordLlmRtt(Date.now() - liveLlmStartedAt);
        logEvent({
          level: "info",
          module: "llm",
          event: "llm.call",
          sessionId: callSessionId ?? traceSessionId,
          runId: callRunId,
          turnId: voiceTurnId,
          step,
          mode: liveTraceMode,
          ok: true,
          durationMs: Date.now() - liveLlmStartedAt,
          msg: `Live ${activeModelName || preset.id} replied (${response.toolCalls.length} tools, ${Date.now() - liveLlmStartedAt}ms)`,
          data: {
            provider: preset.id,
            model: activeModelName,
            thinkingLevel: liveThinkingLevel,
            speedLane: stepSpeedChoice.lane,
            ...(liveLlmFirstDeltaAt ? { ttftMs: liveLlmFirstDeltaAt - liveLlmStartedAt } : {}),
            ...(response.usage
              ? {
                  inputTokens: response.usage.inputTokens,
                  outputTokens: response.usage.outputTokens,
                  cachedTokens: response.usage.cachedTokens ?? 0,
                }
              : {}),
            toolCalls: response.toolCalls.map((t) => t.name).slice(0, 8),
            ...(liveLlmCompacted ? { compacted: true } : {}),
          },
        });
        if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;

        const cleanReply =
          finalDisplay ||
          parseVoiceToneTag(parseTimingTag(parsePointTag(response.text).spokenText).cleanText)
            .cleanText;
        const streamingAssistantId = getStreamingId();
        if (speech.hasEnqueuedSpeech() && cleanReply) {
          lastSpokenTurnState = {
            turnGen: speech.turnGen,
            clauses: speech.getEnqueuedClauses(),
            fullText: cleanReply,
            startedAt: Date.now(),
          };
        }
        if (cleanReply) {
          if (!hasToolCalls) {
            if (!streamingAssistantId) {
              appendTimeline({ kind: "assistant", title: cleanReply });
            } else {
              updateTimelineTitle(streamingAssistantId, cleanReply);
            }
            runtimeState.lastRealtimeCallOutcome = cleanReply;
            runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: cleanReply });
            if (runtimeState.liveRealtimeTranscriptBuffer.length >= 12) {
              const flushed = runtimeState.liveRealtimeTranscriptBuffer.splice(0, runtimeState.liveRealtimeTranscriptBuffer.length);
              scheduleRealtimeCallEvolution({ transcriptTurns: flushed });
            }
            if (callSessionId) {
              saveSessionOutcome(callSessionId, cleanReply);
              setSessionDuration(callSessionId, getLiveSessionDurationMs());
            }
          } else {
            if (streamingAssistantId) {
              updateTimelineTitle(streamingAssistantId, cleanReply);
            }
            if (speech.hasEnqueuedSpeech()) {
              runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: cleanReply });
            }
          }
        }

        const assistantConvMsg: Extract<ChatMessage, { role: "assistant" }> = {
          role: "assistant",
          text: cleanReply || response.text,
          toolCalls: hasToolCalls ? response.toolCalls : undefined,
        };
        beatRecord.hasToolCalls = hasToolCalls;
        beatRecord.convMsgRef = assistantConvMsg;
        if (streamingAssistantId) {
          beatRecord.timelineId = streamingAssistantId;
        }
        runtimeState.liveMessages.push(assistantConvMsg);
        if (!hasToolCalls) {
          schedulePersistContinuousConversation();
        }

        if (!hasToolCalls) {
          // If the user steered while the final reply was streaming, keep the turn alive to handle it!
          if (liveTurnSteers.length > 0) {
            continue;
          }
          if (liveTaskPlan().some((st) => st.status === "in_progress")) {
            liveTaskPlan.update((prev) =>
              prev.map((st) => (st.status === "in_progress" ? { ...st, status: "done" } : st)),
            );
          }
          // In Execution Mode, when Halo finishes with a text answer and didn't already draw/annotate
          // on screen, display a crisp non-blocking visual note on screen whenever the main panel is hidden.
          if (
            !isVoiceInteractionMode() &&
            cleanReply &&
            !turnUsedAnnotateScreen &&
            !turnAbort.signal.aborted &&
            activeTurnRunId === myTurnRunId
          ) {
            const mainState = Window.get("main")?.state();
            const mainVisibleAndFocused = Boolean(mainState?.visible && mainState?.focused);
            if (!mainVisibleAndFocused) {
              void showSilentVisualFallbackNote(cleanReply);
            }
          }
          break;
        }

        // Track consecutive identical single-tool repeats without stopping legitimate long tasks
        const stepToolSig = response.toolCalls
          .map((tc) => `${tc.name}:${JSON.stringify(tc.arguments ?? {})}`)
          .join("|");
        if (stepToolSig && stepToolSig === repeatedToolSig) {
          repeatedToolStreak += 1;
        } else {
          repeatedToolSig = stepToolSig;
          repeatedToolStreak = 1;
        }

        // Universal human beat-advance: before running any visible desktop action on a new step
        // (typing, screen writing/drawing, clicking, scrolling), naturally drop stale un-spoken
        // clauses from older beats while letting the currently playing short clause finish smoothly.
        if (response.toolCalls.some((tc) => isVisibleDesktopActionTool(tc.name))) {
          advanceBeatForStep("next_beat_batch_action");
        }

        // Settled speech-action gate ("先想完、说稳、再动手"):
        // Under default `speak_first` (or explicit `wait_for_speech` / teardown), waits calmly
        // with progress-aware tracking and a brief natural breath settle until active narration
        // completes before committing visible desktop mutations (page flips, clicks, typing).
        const effectiveTimingMode = speech.getEffectiveTimingMode();
        const priorBeatSpeechBusy = turnSpeechSchedulerLocal.hasQueuedWorkBeforeBeat(stepBeatId);
        const priorOrCurrentSpeechActive = speech.hasEnqueuedSpeech() || isLocalSpeechBusy();
        const preToolGate = decidePreToolSpeechGate({
          timingMode: effectiveTimingMode,
          toolCalls: response.toolCalls,
          hasEnqueuedSpeechInThisStep: speech.hasEnqueuedSpeech(),
          hasHeldVisualSpeechInThisStep: speech.hasHeldVisualSpeech(),
          priorOrCurrentSpeechBusy: priorOrCurrentSpeechActive,
          priorBeatSpeechBusy,
          executionMode: stepExecutionMode,
        });
        if (
          preToolGate === "wait_idle" &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId
        ) {
          if (isLocalSpeakerActive() && !realtimeLiveMuted()) {
            realtimeLiveStatus.set("说话中…");
            syncLiveCursorState("speaking", { keepDetached: turnUsedSpatialMouse });
          }
          await waitForLocalSpeechIdle(180_000, turnAbort.signal, {
            minGraceMs: 260,
            settleQuietMs: 260,
          });
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
        } else if (
          preToolGate === "wait_audio_start_or_backlog" &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId
        ) {
          if (speech.hasEnqueuedSpeech() && !isLocalSpeakerActive()) {
            await speech.waitForAudioStart(900, turnAbort.signal);
          }
          await waitForLocalSpeechBacklogBelow(1400, 2600, 6000, turnAbort.signal);
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
        }

        isExecutingTools = true;
        turnHasSpokenOrActed = true;
        resetLiveCursorStateCache();
        realtimeActionRunning.set(true);
        let ranGuiMutation = false;
        let ranHoverTool = false;
        let ranAppLaunchTool = false;
        let spokeToolTextInBatch = false;
        let voiceRanSweepWithImage = false;
        let batchGuiTrace: GuiActionTraceMeta | null = null;
        let batchGuiOk = true;
        const frontmostBeforeBatch = runtimeState.lastFrontmostApp;

        const voiceToolGroups = partitionToolCallBatch(response.toolCalls);
        let voiceProcessed = 0;

        for (const group of voiceToolGroups) {
          if (voiceTakeoverPaused || turnAbort.signal.reason === "human_takeover") {
            voiceActionQueue.haltPending();
            pauseVoiceTurnForTakeover(response.toolCalls.slice(voiceProcessed));
            return;
          }
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
            pushMissingToolPlaceholders(response.toolCalls.slice(voiceProcessed), { cancelled: true });
            return;
          }
          // If the user spoke a live steering instruction while an earlier tool in this batch ran,
          // stop running obsolete remaining tools in the batch so Halo reacts immediately!
          if (voiceProcessed > 0 && liveTurnSteers.length > 0) {
            pushMissingToolPlaceholders(response.toolCalls.slice(voiceProcessed), {
              skipped: true,
              note: "User gave a live steering update; skipped remaining batched tools to respond immediately.",
            });
            break;
          }

          if (group.parallel && group.calls.length >= 2) {
            realtimeLiveStatus.set(`并行查询 (${group.calls.length})…`);
            clearCursorActivity("fg_task");
            for (const tc of group.calls) {
              const hint = cursorHintForTool(tc.name, tc.arguments) ?? friendlyToolStatus(tc.name);
              setCursorActivity({
                id: `tool:${tc.id}`,
                label: hint,
                mode: "spinner",
                priority: CURSOR_PRIORITY.FOREGROUND_TASK,
                keepDetached: turnUsedSpatialMouse,
                isWork: true,
              });
            }
            const settled = await runWithConcurrencyLimit(
              group.calls,
              MAX_CONCURRENT_TOOLS,
              async (tc) => {
                const clearBridge = triggerSilentToolBridgeIfNeeded(tc);
                try {
                  if (isSubstantiveActionTool(tc.name)) {
                    ensureVoiceTrajectory();
                  }
                  const outcome = await executeTool(tc.name, tc.arguments, turnAbort.signal, {
                    skipCursorHint: true,
                  });
                  return { tc, outcome, error: null as unknown };
                } catch (err) {
                  return { tc, outcome: null as ToolExecOutcome | null, error: err };
                } finally {
                  clearBridge();
                  clearCursorActivity(`tool:${tc.id}`);
                }
              },
            );
            clearCursorActivitiesByPrefix("tool:");
            if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
              pushMissingToolPlaceholders(response.toolCalls.slice(voiceProcessed), {
                cancelled: true,
              });
              return;
            }
            batch(() => {
              for (const entry of settled) {
                const { tc, outcome, error } = entry;
                if (error || !outcome) {
                  const errMsg = error instanceof Error ? error.message : String(error ?? "Tool failed");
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
                  continue;
                }
                appendTimeline({
                  kind: "tool",
                  title: outcome.summary,
                  ok: outcome.ok,
                });
                runtimeState.liveMessages.push({
                  role: "tool",
                  toolCallId: tc.id,
                  toolName: tc.name,
                  content: outcome.content,
                  images: outcome.images,
                });
              }
              if (callSessionId) {
                setSessionDuration(callSessionId, getLiveSessionDurationMs());
              }
            });
            pruneOldScreenImages();
            voiceProcessed += group.calls.length;
            continue;
          }

          const tc = group.calls[0];
          const i = voiceProcessed;
          voiceProcessed += 1;

          const voiceStreamedPromise = voiceActionQueue.getPromise(tc.id);

          if (!tc.name || tc.parseError) {
            runtimeState.liveMessages.push({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name || "unknown",
              content: JSON.stringify({ error: tc.parseError || "Invalid tool call" }),
            });
            continue;
          }
          try {
            let outcome: ToolExecOutcome;
            let voiceReadyToStartMs = 0;
            let voiceExecutionMs = 0;
            if (voiceStreamedPromise) {
              const settled = await voiceStreamedPromise;
              if (voiceTakeoverPaused || turnAbort.signal.reason === "human_takeover") {
                voiceActionQueue.haltPending();
                pauseVoiceTurnForTakeover(response.toolCalls.slice(i));
                return;
              }
              if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return;
              }
              voiceReadyToStartMs = settled.timing.readyToStartMs;
              voiceExecutionMs = settled.timing.executionMs;
              if (settled.status === "cancelled") {
                pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return;
              }
              if (settled.status === "error") {
                throw settled.error ?? new Error("Streamed voice tool failed");
              }
              outcome = settled.value!;
            } else {
              // Inter-tool speech beat gate (Voice Mode only; Execution Mode fires with 0ms wait)
              if (
                !stepExecutionMode &&
                spokeToolTextInBatch &&
                (LIVE_VISUAL_COMPANION_TOOLS.has(tc.name) ||
                  isVisualTeardownToolCall(tc.name, tc.arguments) ||
                  ((effectiveTimingMode === "speak_first" || effectiveTimingMode === "visual_first") &&
                    LIVE_SPEAK_FIRST_GATED_TOOLS.has(tc.name)))
              ) {
                await waitForLocalSpeechIdle(180_000, turnAbort.signal, {
                  minGraceMs: 260,
                  settleQuietMs: 260,
                });
                if (voiceTakeoverPaused || turnAbort.signal.reason === "human_takeover") {
                  voiceActionQueue.haltPending();
                  pauseVoiceTurnForTakeover(response.toolCalls.slice(i));
                  return;
                }
                if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                  pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                  return;
                }
              }
              if (isVisibleDesktopActionTool(tc.name)) {
                advanceBeatForStep("next_beat_tool_action");
              }
              if (isSubstantiveActionTool(tc.name)) {
                ensureVoiceTrajectory();
              }
              const tVoiceExec0 = Date.now();
              const clearBridge = triggerSilentToolBridgeIfNeeded(tc);
              try {
                outcome = await executeVoiceToolWithVisualSync(tc);
              } finally {
                clearBridge();
              }
              voiceExecutionMs = Math.max(0, Date.now() - tVoiceExec0);
              if (voiceTakeoverPaused || turnAbort.signal.reason === "human_takeover") {
                voiceActionQueue.haltPending();
                pauseVoiceTurnForTakeover(response.toolCalls.slice(i + 1));
                return;
              }
              if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return;
              }
            }
            voiceInputGuard.recordConfirmedCommand({
              id: tc.id,
              tool: tc.name,
              summary: outcome.summary,
              ok: outcome.ok,
              readyToStartMs: voiceReadyToStartMs,
              executionMs: voiceExecutionMs,
            });
            if (outcome.ok && LIVE_GUI_MUTATION_TOOLS.has(tc.name)) {
              ranGuiMutation = true;
              voiceHasRunGuiAction = true;
              ensureVoiceTakeoverWatcher();
              if (tc.name === "screen_sweep_sample" && Boolean(outcome.images?.length)) {
                voiceRanSweepWithImage = true;
              }
              batchGuiOk = outcome.ok;
              batchGuiTrace = outcome.guiTrace ?? { tool: tc.name };
              if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) {
                ranAppLaunchTool = true;
              }
            }
            if (
              tc.name.startsWith("mouse_") ||
              tc.name === "annotate_screen" ||
              tc.name === "screen_sweep_sample"
            ) {
              turnUsedSpatialMouse = true;
              retainSpatialCursorDwell();
            }
            if (outcome.ok && tc.name === "mouse_move") {
              ranHoverTool = true;
            }
            // Post-visual natural speech handoff ("画完/写完再自然衔接说话")
            if (outcome.ok && LIVE_VISUAL_COMPANION_TOOLS.has(tc.name)) {
              if (tc.name === "annotate_screen") {
                turnUsedAnnotateScreen = true;
              }
              if (speech.hasHeldVisualSpeech()) {
                const released = await speech.releaseHeldVisualSpeech();
                if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                  pushMissingToolPlaceholders(response.toolCalls.slice(i + 1), { cancelled: true });
                  return;
                }
                if (released) {
                  spokeToolTextInBatch = true;
                  turnHasSpokenOrActed = true;
                  const spokenFull = speech.getSpokenText() || cleanReply;
                  lastSpokenTurnState = {
                    turnGen: speech.turnGen,
                    clauses: speech.getEnqueuedClauses(),
                    fullText: spokenFull,
                    startedAt: Date.now(),
                  };
                  if (spokenFull) {
                    runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: spokenFull });
                    if (callSessionId) {
                      saveSessionOutcome(callSessionId, spokenFull);
                    }
                  }
                }
              }
              if (outcome.spokenText) {
                const spokeToolText = await speech.speakImmediate(outcome.spokenText);
                if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                  pushMissingToolPlaceholders(response.toolCalls.slice(i + 1), { cancelled: true });
                  return;
                }
                if (spokeToolText) {
                  spokeToolTextInBatch = true;
                  turnHasSpokenOrActed = true;
                  lastSpokenTurnState = {
                    turnGen: speech.turnGen,
                    clauses: speech.getEnqueuedClauses(),
                    fullText: outcome.spokenText,
                    startedAt: Date.now(),
                  };
                  appendTimeline({ kind: "assistant", title: outcome.spokenText });
                  runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: outcome.spokenText });
                  if (callSessionId) {
                    saveSessionOutcome(callSessionId, outcome.spokenText);
                  }
                } else if (!settings().autoSpeakOutcome) {
                  appendTimeline({ kind: "assistant", title: outcome.spokenText });
                  runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: outcome.spokenText });
                  if (callSessionId) {
                    saveSessionOutcome(callSessionId, outcome.spokenText);
                  }
                }
              }
            }
            appendTimeline({
              kind: "tool",
              title: outcome.summary,
              ok: outcome.ok,
            });
            if (outcome.ok && outcome.recordedStep && TRAJECTORY_TOOLS.has(outcome.recordedStep.tool)) {
              const sid = ensureVoiceTrajectory();
              appendRecordedStep(sid, outcome.recordedStep);
            }
            if (callSessionId) {
              setSessionDuration(callSessionId, getLiveSessionDurationMs());
            }

            runtimeState.liveMessages.push({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name,
              content: outcome.content,
              images: outcome.images,
            });
            pruneOldScreenImages();
          } catch (err) {
            if (
              (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") ||
              voiceTakeoverPaused ||
              turnAbort.signal.reason === "human_takeover"
            ) {
              voiceActionQueue.haltPending();
              pauseVoiceTurnForTakeover(response.toolCalls.slice(i));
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

        // Safety net: if any held visual narration remained unreleased after the batch (e.g. a
        // paired board_annotate errored), release it cleanly unless the turn was aborted.
        if (
          speech.hasHeldVisualSpeech() &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId
        ) {
          const released = await speech.releaseHeldVisualSpeech();
          if (released) {
            turnHasSpokenOrActed = true;
            const spokenFull = speech.getSpokenText() || cleanReply;
            if (spokenFull) {
              lastSpokenTurnState = {
                turnGen: speech.turnGen,
                clauses: speech.getEnqueuedClauses(),
                fullText: spokenFull,
                startedAt: Date.now(),
              };
            }
          }
        }

        // Event-driven post-action freshness barrier (zero hardcoded fixed sleep):
        //  - After GUI mutations: returns settled high-clarity SCStream frame + change telemetry.
        //  - After non-GUI-mutation tools (mouse_move, wait, run_shell, get_ui_tree, etc.): runs
        //    a fast change-driven live check and pushes the latest real-time frame whenever the
        //    screen actually changed, so the model never operates on stale visuals.
        if (
          ranGuiMutation &&
          !voiceRanSweepWithImage &&
          effectiveVision &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId
        ) {
          setCursorStatus("同步画面…", undefined, "spinner", undefined, {
            keepDetached: turnUsedSpatialMouse,
          });
          const freshFrame = await grabLiveSharedScreenFrame({
            requireFreshAfterAction: true,
            freshWaitBudgetMs: ranAppLaunchTool
              ? stepExecutionMode
                ? 520
                : 780
              : stepExecutionMode
                ? 220
                : 380,
            liveVoiceFast: true,
          });
          if (freshFrame?.frameHash) lastFedFrameHash = freshFrame.frameHash;
          if (freshFrame?.frontmostApp) lastFedFrontmostApp = freshFrame.frontmostApp;
          if (freshFrame) {
            turnVisualSyncLocal?.onFrameAnchored(freshFrame.frontmostApp, freshFrame.streamSeq);
          }
          if (batchGuiTrace) {
            recordGuiTraceAsync(
              buildGuiTraceEntry({
                mode: "live",
                turnId: myTurnRunId,
                step,
                ok: batchGuiOk,
                ...batchGuiTrace,
                frontmostBefore: frontmostBeforeBatch || undefined,
                frontmostAfter: freshFrame?.frontmostApp || runtimeState.lastFrontmostApp || undefined,
                frameSource: freshFrame?.frameSource,
                frameAgeMs: freshFrame?.frameAgeMs,
                captureMs: freshFrame?.captureMs,
                frameHash: freshFrame?.frameHash,
                screenChanged: freshFrame?.screenChanged,
                roiChanged: freshFrame?.roiChanged,
              }),
              {
                sessionId: callSessionId ?? traceSessionId,
                runId: callRunId,
                turnId: voiceTurnId,
              },
            );
          }
          if (
            freshFrame &&
            !turnAbort.signal.aborted &&
            activeTurnRunId === myTurnRunId &&
            runtimeState.liveMessages.length > 0
          ) {
            const frontmostChanged =
              Boolean(freshFrame.frontmostApp) &&
              Boolean(frontmostBeforeBatch) &&
              freshFrame.frontmostApp !== frontmostBeforeBatch;
            const effectivelyChanged =
              freshFrame.screenChanged || freshFrame.roiChanged || frontmostChanged;
            if (effectivelyChanged) {
              repeatedToolStreak = 0;
            }
            voiceInputGuard.annotateLatestScreenChange(effectivelyChanged);
            turnDualSpeed.recordStepOutcome({
              ranGuiMutation: true,
              screenChanged: effectivelyChanged,
              hadToolError: !batchGuiOk,
              toolSignature: stepToolSig,
            });
            if (stepExecutionMode && getDecisionProvider().configured && !turnAbort.signal.aborted) {
              void (async () => {
                const pulse = await Native.screenStreamPulse().catch(() => null);
                const verdict = await judgePostActionVisualOutcome({
                  sessionId: callSessionId ?? traceSessionId,
                  goal: liveVoiceOriginalGoal || spokenText,
                  toolName: batchGuiTrace?.tool || "gui_action",
                  toolSummary: batchGuiTrace?.label || batchGuiTrace?.tool || "desktop action",
                  pulse,
                  signal: turnAbort.signal,
                }).catch(() => null);
                if (verdict?.confident) {
                  turnDualSpeed.applyDecisionVisualVerdict(verdict.verdict);
                }
              })();
            }

            const lastIdx = runtimeState.liveMessages.length - 1;
            const lastMsg = runtimeState.liveMessages[lastIdx];
            if (lastMsg && lastMsg.role === "tool") {
              const voiceRuntimeNote = voiceInputGuard.formatTemporalContext({
                frontmostApp: freshFrame.frontmostApp || runtimeState.lastFrontmostApp,
                frontmostWindow: freshFrame.frontmostWindow,
                cursorX: runtimeState.lastCursorPos?.x,
                cursorY: runtimeState.lastCursorPos?.y,
                frameAgeMs: freshFrame.frameAgeMs,
                frameSource: freshFrame.frameSource,
                runStartedAtMs: turnStartedAt,
              });
              const shiftNote = turnVisualSyncLocal?.consumePendingShiftNote();
              const streamNote = formatLiveVideoStreamTelemetry({
                motionActive: freshFrame.motionActive,
                quietMs: freshFrame.quietMs,
                lastChangeRatio: freshFrame.lastChangeRatio,
                externalShiftNote: shiftNote,
              });
              runtimeState.liveMessages[lastIdx] = {
                ...lastMsg,
                content: `${lastMsg.content}\n[Live screen frame: ${freshFrame.metaLine}]${streamNote ? `\n${streamNote}` : ""}\n${voiceRuntimeNote}`,
                images: freshFrame.images,
              };
              pruneOldScreenImages();
            }
          }
        } else if (
          !ranGuiMutation &&
          effectiveVision &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId &&
          runtimeState.liveMessages.length > 0
        ) {
          const lastIdx = runtimeState.liveMessages.length - 1;
          const lastMsg = runtimeState.liveMessages[lastIdx];
          const batchAlreadyHasImage =
            lastMsg?.role === "tool" && Array.isArray(lastMsg.images) && lastMsg.images.length > 0;
          if (lastMsg && lastMsg.role === "tool" && !batchAlreadyHasImage) {
            const deltaFrame = await grabLiveSharedScreenFrame({
              maxFrameAgeMs: ranHoverTool ? undefined : 350,
              requireFreshAfterAction: ranHoverTool,
              freshWaitBudgetMs: ranHoverTool ? 280 : undefined,
              liveVoiceFast: true,
            });
            if (
              deltaFrame &&
              deltaFrame.images.length > 0 &&
              !turnAbort.signal.aborted &&
              activeTurnRunId === myTurnRunId
            ) {
              turnDualSpeed.recordStepOutcome({
                ranGuiMutation: false,
                hadToolError: !batchGuiOk,
                toolSignature: stepToolSig,
              });
              if (deltaFrame.frameHash) lastFedFrameHash = deltaFrame.frameHash;
              if (deltaFrame.frontmostApp) lastFedFrontmostApp = deltaFrame.frontmostApp;
              turnVisualSyncLocal?.onFrameAnchored(deltaFrame.frontmostApp, deltaFrame.streamSeq);
              const shiftNote = turnVisualSyncLocal?.consumePendingShiftNote();
              const streamNote = formatLiveVideoStreamTelemetry({
                motionActive: deltaFrame.motionActive,
                quietMs: deltaFrame.quietMs,
                lastChangeRatio: deltaFrame.lastChangeRatio,
                externalShiftNote: shiftNote,
              });
              runtimeState.liveMessages[lastIdx] = {
                ...lastMsg,
                content: `${lastMsg.content}\n[Live screen frame: ${deltaFrame.metaLine}]${streamNote ? `\n${streamNote}` : ""}`,
                images: deltaFrame.images,
              };
              pruneOldScreenImages();
            }
          }
        }

        if (activeTurnRunId === myTurnRunId) {
          isExecutingTools = false;
          realtimeActionRunning.set(false);
          clearCursorActivity("fg_task");
          clearCursorActivitiesByPrefix("tool:");
          if (isLocalSpeakerActive() && !realtimeLiveMuted()) {
            syncLiveCursorState("speaking", { keepDetached: turnUsedSpatialMouse });
          } else {
            syncLiveCursorState("thinking", {
              label: buildPlanProgressLabel("思考中…"),
              keepDetached: turnUsedSpatialMouse,
            });
          }
        }
      }

    } catch (err) {
      if (!turnAbort.signal.aborted && !sessionAbort.signal.aborted && activeTurnRunId === myTurnRunId) {
        turnErrored = true;
        const msg = formatFriendlyError(err);
        const disconnectAlert = buildAbnormalDisconnectNotice(err);
        logEvent({
          level: "error",
          module: "session",
          event: "session.voice_turn_error",
          sessionId: callSessionId ?? traceSessionId,
          runId: callRunId,
          turnId: voiceTurnId,
          mode: liveTraceMode,
          ok: false,
          durationMs: Date.now() - turnStartedAt,
          msg: `Voice turn failed: ${msg}`,
          error: err,
        });
        if (callSessionId) {
          updateAgent(callSessionId, (prev) => ({
            ...prev,
            lastRunId: callRunId,
            lastErrorSummary: msg.slice(0, 220),
          }));
        }
        playSfx("error");
        appendTimeline({ kind: "system", title: "语音回复出错", detail: msg, ok: false });
        voiceNotice.set({ ok: false, text: msg });
        flashCursorStatus("语音回复出错");
        if (isVoiceInteractionMode()) {
          enqueueLiveSystemVoice(disconnectAlert.spoken);
        }
      }
    } finally {
      if (runtimeState.activeUnlockedToolGroups === liveUnlockedGroups) {
        runtimeState.activeUnlockedToolGroups = null;
        runtimeState.activeToolsetChangedFlag = false;
      }
      stopVoiceTakeoverWatcher();
      turnVisualSync?.stop();
      sessionAbort.signal.removeEventListener("abort", onSessionAbort);
      const turnElapsedMs = Math.max(0, Date.now() - turnStartedAt);
      if (callSessionId) {
        sessionActiveDurationMs += turnElapsedMs;
        setSessionDuration(callSessionId, sessionActiveDurationMs);
      } else {
        // Turn completed without producing a trajectory -> discard its pending usage
        pendingUsage.length = 0;
      }
      lastTurnCompletedAt = Date.now();
      lastTurnCompletedApp = runtimeState.lastFrontmostApp;
      if (activeTurnRunId === myTurnRunId) {
        if (activeTurnAbort === turnAbort) activeTurnAbort = null;
        if (turnHandBus && activeTurnHandBus === turnHandBus) {
          if (turnAbort.signal.aborted || voiceTakeoverPaused) {
            turnHandBus.hardAbort("turn_ended");
          }
          activeTurnHandBus = null;
        }
        if (turnSpeechScheduler && activeTurnScheduler === turnSpeechScheduler) {
          if (turnAbort.signal.aborted || voiceTakeoverPaused) {
            turnSpeechScheduler.cancelAll();
            activeTurnScheduler = null;
          } else {
            turnSpeechScheduler.disposeWhenIdle();
          }
        }
        activeSpeech = null;
        isTurnBusy = false;
        isExecutingTools = false;
        activeStepIndex = 0;
        realtimeActionRunning.set(false);
        clearCursorActivity("fg_task");
        clearCursorActivitiesByPrefix("tool:");
        if (realtimeLiveActive()) {
          if (voiceTakeoverPaused) {
            const pausedInfo = realtimeLivePausedInfo();
            realtimeLiveStatus.set(
              pausedInfo?.statusLabel || "已暂停（手动接管）· 说「继续」恢复",
            );
            syncLiveCursorState("paused", {
              label: pausedInfo?.cursorLabel || "已暂停 · 说「继续」恢复",
              keepDetached: false,
              force: true,
            });
          } else if (realtimeLiveMuted()) {
            realtimeLiveStatus.set("已静音");
            syncLiveCursorState("muted", { keepDetached: turnUsedSpatialMouse });
          } else if (isLocalSpeakerActive()) {
            realtimeLiveStatus.set("说话中…");
            syncLiveCursorState("speaking", { keepDetached: turnUsedSpatialMouse });
          } else if (realtimeSessionMode() === "ptt") {
            realtimeLiveStatus.set("松手待命");
            syncLiveCursorState("ptt_standby");
          } else {
            realtimeLiveStatus.set("聆听中…");
            syncLiveCursorState("listening", { keepDetached: turnUsedSpatialMouse });
          }
          if (realtimeSessionMode() === "ptt" && !voiceTakeoverPaused) {
            schedulePttAutoCloseIfIdle(turnErrored ? "turn_error" : "turn_completed");
          }
        }
        // Keep the simulated pointer stably parked for 4s after spatial actions (or until user
        // moves physical mouse) so hover controls/progress bars stay open & follow-ups stay seamless.
        if (turnUsedSpatialMouse && !turnAbort.signal.aborted) {
          scheduleSpatialCursorDwellRelease(4000);
        } else if (turnAbort.signal.aborted) {
          releaseSpatialCursorDwell({ force: true });
        }
      }
    }
  };

  const scheduleVoiceTurn = (
    effectiveSpoken: string,
    opts?: { interruptedPivot?: boolean; coalesceReplace?: boolean },
  ) => {
    cancelPendingPttAutoClose();
    const myTurnRunId = ++turnRunSeq;
    activeTurnRunId = myTurnRunId;
    lastUserInputAtMs = Date.now();
    lastPendingUserText = effectiveSpoken;
    const wasPreemptingBusy = isTurnBusy;
    if (wasPreemptingBusy) {
      const partial = estimateInterruptedExcerpt();
      if (partial && !lastInterruptedAssistantSnippet) {
        lastInterruptedAssistantSnippet = partial;
      }
      lastSpokenTurnState = null;
      activeTurnScheduler?.cancelAll();
      activeTurnScheduler = null;
      activeSpeech?.cancel();
      activeSpeech = null;
      activeStepAbort?.abort("preempted");
      activeStepAbort = null;
      activeTurnAbort?.abort("preempted");
      void Native.cancelActiveExecution().catch(() => undefined);
    }
    // Wait briefly (<= 180ms when preempting a slow tool) so normal cleanup completes first
    // without ever letting a sluggish shell/app tool block a fresh user voice intent!
    const prevChain = turnExecutionChain.catch(() => undefined);
    const gate = wasPreemptingBusy
      ? Promise.race([prevChain, new Promise<void>((r) => setTimeout(r, 180))])
      : prevChain;
    turnExecutionChain = gate.then(() => {
      if (activeTurnRunId !== myTurnRunId) return;
      runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);
      return runVoiceTurn(effectiveSpoken, myTurnRunId, opts);
    });
  };

  const cancelLiveActionOnly = (): boolean => {
    const hadSide = cancelSideChannelReply();
    const hadTask = isTurnBusy || isExecutingTools || realtimeActionRunning();
    if (!hadTask && !hadSide) return false;
    if (hadTask) {
      activeTurnRunId = ++turnRunSeq;
      activeSpeech?.cancel();
      activeSpeech = null;
      activeStepAbort?.abort("user_stop");
      activeStepAbort = null;
      activeTurnAbort?.abort("user_stop");
      activeTurnAbort = null;
      isTurnBusy = false;
      isExecutingTools = false;
      activeStepIndex = 0;
      liveTurnSteers.length = 0;
      liveTaskPlan.set([]);
      pausedVoiceTask = null;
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
        schedulePttAutoCloseIfIdle("task_cancelled");
      }
    }
    return true;
  };

  const interruptLiveSpeechOnly = (): boolean => {
    const hadSide = cancelSideChannelReply();
    const hadSpeech = Boolean(activeSpeech) || isLocalSpeakerActive();
    if (!hadSide && !hadSpeech) return false;
    const partial = estimateInterruptedExcerpt();
    if (partial) {
      lastInterruptedAssistantSnippet = partial;
      runtimeState.liveMessages = annotateInterruptedAssistantHistory(runtimeState.liveMessages, partial);
    }
    lastSpokenTurnState = null;
    activeSpeech?.cancel();
    activeSpeech = null;
    activeSharedTurnGen = nextLocalTurnGen();
    interruptLocalSpeech();
    return true;
  };

  const handleIncomingUserInput = (text: string) => {
    const cleanPrompt = text.trim();
    if (!cleanPrompt) return;

    const nowMs = Date.now();
    const resetIntent = parseSoftResetIntent(cleanPrompt);
    const interruptCtx = {
      hasActiveTask: hasAnyActiveBackgroundTask(),
      hasPendingActionGuard: pendingActionGuard() !== null,
      isSoftReset: resetIntent.isReset,
    };
    const initialIntent = classifyRealtimeInterruption(cleanPrompt, interruptCtx);

    if (initialIntent === "noise") {
      return;
    }

    const dispatchResolvedIntent = (intent: ReturnType<typeof classifyRealtimeInterruption>) => {
      if (sessionAbort.signal.aborted || intent === "noise") {
        return;
      }

      logEvent({
        level: "debug",
        module: "asr",
        event: "asr.intent_routed",
        sessionId: callSessionId ?? traceSessionId,
        runId: callRunId,
        mode: liveTraceMode,
        msg: `Voice input routed as ${intent}`,
        data: { intent, textPreview: cleanPrompt.slice(0, 100) },
      });

    /**
     * Pure LLM semantic voice confirmation while a high-risk Action Guard dialog is awaiting user
     * authorization (ZERO hardcoded approve/reject keyword lists). Understands consent, refusal,
     * or clarifying questions naturally in any phrasing or dialect.
     */
    const runSemanticActionGuardInterpreter = (
      spokenText: string,
      guard: PendingActionGuard,
    ) => {
      cancelSideChannelReply();
      const mySideId = ++sideReplySeq;
      const sideTurnGen = nextLocalTurnGen();
      activeSideTurnGen = sideTurnGen;
      const sideAbort = new AbortController();
      activeSideAbort = sideAbort;
      const onSessionAbort = () => sideAbort.abort("session_stopped");
      sessionAbort.signal.addEventListener("abort", onSessionAbort, { once: true });

      appendTimeline({ kind: "user", title: spokenText });
      realtimeLiveStatus.set("理解确认意图…");

      void (async () => {
        let streamingId: string | null = null;
        const guardSpeech = new LocalSpeechPipeline({
          turnGen: sideTurnGen,
          stepIndex: 0,
          contextHint: spokenText,
          deferPrematureCompletion: false,
          onDisplayText: (display) => {
            if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
            if (!streamingId) {
              streamingId = appendTimeline({ kind: "assistant", title: display });
            } else {
              updateTimelineTitle(streamingId, display);
            }
          },
        });
        activeSideSpeech = guardSpeech;

        try {
          const guardPrompt = [
            "你是 Halo 的高风险操作语义确认引擎。当前系统正弹出独立置顶确认窗，等待用户决定是否放行以下操作：",
            `- 操作类型：${guard.toolName}`,
            `- 风险说明：${guard.title}`,
            `- 具体内容：${guard.detail}`,
            "",
            "请完全基于自然语义理解用户刚才说的话（严禁死板匹配关键词），按以下规则回复：",
            "1. 如果用户明确表达了同意、允许、授权、放心继续执行的意思（无论怎么表达或用什么方言），请**只在回复最开头输出 `[GUARD_APPROVE]`**，紧跟一句极短自然的回应（如「好，这就执行」）。",
            "2. 如果用户明确表达了拒绝、取消、先别做、跳过、太危险等不同意执行的意思，请**只在回复最开头输出 `[GUARD_REJECT]`**，紧跟一句简短自然的回应（如「好的，已经取消这步操作」）。",
            "3. 如果用户是在追问细节、确认影响范围、犹豫提问，或者说了一句与授权无关的话，则**不要输出任何标签**（弹窗保持打开继续等待），直接简短清晰地回答用户的问题并询问是否放行。",
            SPOKEN_OUTPUT_NOTE,
          ].join("\n");

          let ctrlBuf = "";
          let ctrlResolved = false;
          const applyGuardDecision = (decision: "guard_approve" | "guard_reject") => {
            if (pendingActionGuard()?.id !== guard.id) return;
            if (decision === "guard_approve") {
              playSfx("confirm");
              resolveActionGuard(true);
            } else {
              playSfx("stop");
              resolveActionGuard(false);
            }
          };

          await callModel({
            preset,
            creds,
            systemPrompt: guardPrompt,
            messages: [{ role: "user", text: spokenText }],
            tools: [],
            thinkingLevelOverride: creds.thinkingLevel,
            signal: sideAbort.signal,
            onTextDelta: (delta) => {
              if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
              if (!ctrlResolved) {
                ctrlBuf += delta;
                const parsed = parseSemanticVoiceDirective(ctrlBuf, false);
                if (parsed.pending) return;
                ctrlResolved = true;
                if (parsed.directive === "guard_approve" || parsed.directive === "guard_reject") {
                  applyGuardDecision(parsed.directive);
                }
                if (parsed.spokenText) guardSpeech.pushDelta(parsed.spokenText);
                return;
              }
              guardSpeech.pushDelta(delta);
            },
          });

          if (!ctrlResolved && ctrlBuf) {
            const parsed = parseSemanticVoiceDirective(ctrlBuf, true);
            if (parsed.directive === "guard_approve" || parsed.directive === "guard_reject") {
              applyGuardDecision(parsed.directive);
            }
            if (parsed.spokenText) guardSpeech.pushDelta(parsed.spokenText);
            ctrlResolved = true;
          }
          await guardSpeech.finish(false);
        } catch {
          // Non-fatal: floating confirmation window stays visible so user can still click or speak again
        } finally {
          sessionAbort.signal.removeEventListener("abort", onSessionAbort);
          if (activeSideSpeech === guardSpeech) activeSideSpeech = null;
          if (activeSideAbort === sideAbort) activeSideAbort = null;
        }
      })();
    };

    if (intent === "action_guard_semantic") {
      const activeGuard = pendingActionGuard();
      if (activeGuard) {
        runSemanticActionGuardInterpreter(cleanPrompt, activeGuard);
        return;
      }
    }

    if (intent === "cancel") {
      liveTurnSteers.length = 0;
      liveTaskPlan.set([]);
      lastInterruptedAssistantSnippet = null;
      cancelSideChannelReply();
      let stoppedAny = false;
      if (isTurnBusy || isExecutingTools || realtimeActionRunning()) {
        stoppedAny = cancelLiveActionOnly() || stoppedAny;
      }
      if (agentStatus() === "running" || agentStatus() === "paused") {
        stopTask({ keepLiveCall: true });
        stoppedAny = true;
      }
      if (!stoppedAny) {
        interruptLocalSpeech();
      }
      flashCursorStatus("已停下");
      speakShortAck("好，先停下，你说。");
      return;
    }

    if (intent === "soft_reset") {
      cancelSideChannelReply();
      if (agentStatus() === "running" || agentStatus() === "paused") {
        stopTask({ keepLiveCall: true });
      }
      activeTurnRunId = ++turnRunSeq;
      activeSpeech?.cancel();
      activeSpeech = null;
      activeStepAbort?.abort("reset");
      activeStepAbort = null;
      activeTurnAbort?.abort("reset");
      activeTurnAbort = null;
      isTurnBusy = false;
      isExecutingTools = false;
      activeStepIndex = 0;
      realtimeActionRunning.set(false);
      clearCursorActivity("fg_task");
      clearCursorActivitiesByPrefix("tool:");
      releaseSpatialCursorDwell({ force: true });
      void Native.cancelActiveExecution().catch(() => undefined);
      turnExecutionChain = turnExecutionChain
        .catch(() => undefined)
        .then(() => {
          // Single continuous conversation: cancel only the active task & plan, never wipe conversation history
          liveVoiceOriginalGoal = "";
          lastPushedUserMsgRef = null;
          lastFedFrameHash = null;
          lastFedFrontmostApp = "";
          lastSpokenTurnState = null;
          liveTaskPlan.set([]);
        });
      if (runtimeState.liveRealtimeTranscriptBuffer.length > 0) {
        const flushed = runtimeState.liveRealtimeTranscriptBuffer.splice(
          0,
          runtimeState.liveRealtimeTranscriptBuffer.length,
        );
        scheduleRealtimeCallEvolution({ transcriptTurns: flushed });
      }
      if (callSessionId) {
        const prevCallSession = agents().find((a) => a.id === callSessionId);
        if (prevCallSession) {
          recordTaskEcho({
            sessionId: prevCallSession.id,
            prompt: prevCallSession.prompt,
            outcome: prevCallSession.lastOutcome,
            app: runtimeState.lastFrontmostApp,
            completedAt: Date.now(),
          });
        }
        callSessionId = null;
        traceSessionId = generateSessionId();
        callRunId = createRunId(interactionMode === "ptt" ? "ptt" : "live");
        setActiveLogContext({ sessionId: traceSessionId, runId: callRunId, mode: liveTraceMode });
        sessionActiveDurationMs = 0;
        turnIntentMerged = false;
      }
      pendingUsage.length = 0;
      if (!resetIntent.remainingPrompt) {
        runtimeState.recentTaskEchoes = [];
        appendTimeline({ kind: "user", title: cleanPrompt });
        flashCursorStatus("已重新开始");
        speakShortAck("好，我们重新开始。");
        return;
      }
      const nextSpoken = resetIntent.remainingPrompt;
      turnIntentMerged = false;
      lastSpokenPrompt = nextSpoken;
      runtimeState.lastRealtimeCallPrompt = nextSpoken;
      runtimeState.liveRealtimeTranscriptBuffer.push({ role: "user", text: nextSpoken });
      appendTimeline({ kind: "user", title: nextSpoken });
      scheduleVoiceTurn(nextSpoken, { interruptedPivot: true });
      return;
    }

    // Coalesce rapid split speech fragments (e.g. user paused 500ms mid-sentence before AI spoke
    // or ran any tool) into one unified intent so Halo never replies mechanically twice ("对念").
    if (
      isTurnBusy &&
      !turnHasSpokenOrActed &&
      !isExecutingTools &&
      activeStepIndex === 0 &&
      lastPendingUserText &&
      nowMs - lastUserInputAtMs <= 1600
    ) {
      const merged = `${lastPendingUserText}，${cleanPrompt}`;
      lastSpokenPrompt = merged;
      runtimeState.lastRealtimeCallPrompt = merged;
      appendTimeline({ kind: "user", title: `补充：${cleanPrompt}` });
      scheduleVoiceTurn(merged, {
        interruptedPivot: Boolean(lastInterruptedAssistantSnippet),
        coalesceReplace: true,
      });
      return;
    }

    // Explicit Task Steering: IMMEDIATELY interrupts in-flight input/LLM and adapts the active task!
    if (intent === "steer") {
      cancelSideChannelReply();
      if (isTurnBusy) {
        liveVoiceOriginalGoal = liveVoiceOriginalGoal
          ? appendSessionPrompt(liveVoiceOriginalGoal, cleanPrompt)
          : cleanPrompt;
        liveTurnSteers.push(cleanPrompt);
        runtimeState.liveRealtimeTranscriptBuffer.push({ role: "user", text: cleanPrompt });
        appendTimeline({ kind: "user", title: `引导：${cleanPrompt}` });
        playSfx("confirm");
        activeSpeech?.cancel();
        activeSpeech = null;
        // Gracefully feather-lift active brush strokes or cancel non-stroke actions so the new
        // steering instruction takes effect on the very next frame without waiting for stale actions.
        const steerSoftLifted = activeTurnHandBus?.supersedeOlderBeats(Number.MAX_SAFE_INTEGER, {
          softLiftActive: true,
          reason: "user_steer",
        }).softLiftedActive;
        if (!steerSoftLifted) {
          void Native.cancelActiveExecution().catch(() => undefined);
        }
        if (activeStepAbort) {
          activeStepAbort.abort("steered");
        }
        return;
      }
      if (agentStatus() === "running" || agentStatus() === "paused") {
        steerTask(cleanPrompt);
        flashCursorStatus("按引导调整…");
        speakShortAck("好，马上改。");
        return;
      }
    }

    // Explicit Abandon / Pivot: user explicitly cancelled the old task and switched to a new task
    if (intent === "pivot") {
      cancelSideChannelReply();
      if (agentStatus() === "running" || agentStatus() === "paused") {
        stopTask({ keepLiveCall: true });
      }
      liveTurnSteers.length = 0;
      liveTaskPlan.set([]);
      clearVirtualCursorCircleOnly();
      turnIntentMerged = false;
      lastSpokenPrompt = cleanPrompt;
      runtimeState.lastRealtimeCallPrompt = cleanPrompt;
      runtimeState.liveRealtimeTranscriptBuffer.push({ role: "user", text: cleanPrompt });
      appendTimeline({ kind: "user", title: cleanPrompt });
      scheduleVoiceTurn(cleanPrompt, { interruptedPivot: true });
      return;
    }

    // Normal Interruption while a background / multi-step task is running:
    // Answer concurrently on the lightweight side channel WITHOUT disturbing the running task!
    if (intent === "normal_interrupt" && hasAnyActiveBackgroundTask()) {
      runtimeState.liveRealtimeTranscriptBuffer.push({ role: "user", text: cleanPrompt });
      appendTimeline({ kind: "user", title: cleanPrompt });
      runSideChannelReply(cleanPrompt);
      return;
    }

    const effectiveSpoken = cleanPrompt;

    // In long-lived PTT standby sessions, slice unrelated tasks after idle window or standalone openers
    // so separate voice tasks never merge all their tokens & steps into the very first trajectory.
    if (callSessionId && interactionMode === "ptt" && !isTurnBusy) {
      const routing = decideTaskRouting({
        prompt: effectiveSpoken,
        hasActiveLiveContext: true,
        liveContextStatus: "idle",
        lastCompletedAt: lastTurnCompletedAt,
        lastCompletedApp: lastTurnCompletedApp,
        currentFrontmostApp: runtimeState.lastFrontmostApp,
        nowMs: Date.now(),
      });
      if (routing.action === "new_task") {
        const prevCallSession = agents().find((a) => a.id === callSessionId);
        if (prevCallSession) {
          recordTaskEcho({
            sessionId: prevCallSession.id,
            prompt: prevCallSession.prompt,
            outcome: prevCallSession.lastOutcome,
            app: lastTurnCompletedApp || runtimeState.lastFrontmostApp,
            completedAt: Date.now(),
          });
        }
        callSessionId = null;
        traceSessionId = generateSessionId();
        callRunId = createRunId("ptt");
        setActiveLogContext({ sessionId: traceSessionId, runId: callRunId, mode: liveTraceMode });
        sessionActiveDurationMs = 0;
        pendingUsage.length = 0;
      }
    }

    turnIntentMerged = false;
    lastSpokenPrompt = effectiveSpoken;
    runtimeState.lastRealtimeCallPrompt = effectiveSpoken;
    runtimeState.liveRealtimeTranscriptBuffer.push({ role: "user", text: effectiveSpoken });
    appendTimeline({ kind: "user", title: effectiveSpoken });
      scheduleVoiceTurn(effectiveSpoken, {
        interruptedPivot: Boolean(lastInterruptedAssistantSnippet),
      });
    };

    if (
      initialIntent === "normal_interrupt" &&
      interruptCtx.hasActiveTask &&
      getDecisionProvider().configured
    ) {
      void judgeLiveInterruptIntent({
        sessionId: callSessionId,
        utterance: cleanPrompt,
        activeGoal: liveVoiceOriginalGoal || runtimeState.liveOriginalGoal || agentStatusText() || "",
        hasPendingActionGuard: interruptCtx.hasPendingActionGuard,
        signal: sessionAbort.signal,
      })
        .then((decision) => {
          if (sessionAbort.signal.aborted) return;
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
          if (!sessionAbort.signal.aborted) {
            dispatchResolvedIntent(initialIntent);
          }
        });
      return;
    }

    dispatchResolvedIntent(initialIntent);
  };

  runtimeState.activeLiveActionCancelHook = cancelLiveActionOnly;
  runtimeState.activeLiveSpeechInterruptHook = interruptLiveSpeechOnly;
  runtimeState.activeLiveTextInjectHook = handleIncomingUserInput;
  runtimeState.activeLiveTurnSpeakHook = enqueueLiveSystemVoice;

  if (interactionMode === "live") {
    playSfx("ptt_start");
  }

  try {
    const started = await startLocalLiveSession({
      interactionMode,
      isAssistantBusy: () => isTurnBusy || Boolean(activeSideAbort),
      isExecutingTools: () => isExecutingTools,
      callbacks: {
        onUserSpeechStart: () => {
          // Pre-warm SCStream & content filter as soon as the user begins speaking so the live
          // frame is hot and zero-latency when ASR completes a second later.
          const now = Date.now();
          if (effectiveVision && !sessionAbort.signal.aborted && now - lastSpeechPrewarmAt >= 1200) {
            lastSpeechPrewarmAt = now;
            void grabLiveSharedScreenFrame({ maxFrameAgeMs: 350, liveVoiceFast: true }).catch(
              () => undefined,
            );
          }
        },
        onBargeIn: () => {
          cancelPendingPttAutoClose();
          // Immediately silence outgoing TTS (both foreground & side-channel) in ANY state,
          // accurately capturing the interrupted spoken excerpt even after LLM streaming finished,
          // WITHOUT destructively aborting an ongoing multi-step task before ASR classifies intent!
          const partial = estimateInterruptedExcerpt();
          if (partial) {
            lastInterruptedAssistantSnippet = partial;
            runtimeState.liveMessages = annotateInterruptedAssistantHistory(runtimeState.liveMessages, partial);
          }
          lastSpokenTurnState = null;
          cancelPendingPttAutoClose();
          cancelSideChannelReply();
          activeTurnScheduler?.cancelAll();
          activeTurnScheduler = null;
          activeSpeech?.cancel();
          activeSpeech = null;
          activeSharedTurnGen = nextLocalTurnGen();
        },
        onUserUtterance: handleIncomingUserInput,
        onPttIdleWithoutTurn: (reason) => {
          schedulePttAutoCloseIfIdle(reason);
        },
        onSystemNote: (title, detail, ok) => {
          appendTimeline({ kind: "system", title, detail, ok });
          if (ok === false) {
            voiceNotice.set({ ok: false, text: detail || title });
          }
        },
        onAbnormalDisconnect: (reason, detail) => {
          const alert = buildAbnormalDisconnectNotice(detail ? `${reason}: ${detail}` : reason);
          playSfx("error");
          flashCursorStatus(reason);
          if (isVoiceInteractionMode()) {
            void speakTextIfReady(alert.spoken, true);
          } else {
            voiceNotice.set({ ok: false, text: alert.visual });
          }
        },
        onSessionStopped: () => {
          if (runtimeState.activeLiveActionCancelHook === cancelLiveActionOnly) {
            runtimeState.activeLiveActionCancelHook = null;
          }
          if (runtimeState.activeLiveSpeechInterruptHook === interruptLiveSpeechOnly) {
            runtimeState.activeLiveSpeechInterruptHook = null;
          }
          if (runtimeState.activeLiveTextInjectHook === handleIncomingUserInput) {
            runtimeState.activeLiveTextInjectHook = null;
          }
          if (runtimeState.activeLiveTurnSpeakHook === enqueueLiveSystemVoice) {
            runtimeState.activeLiveTurnSpeakHook = null;
          }
          cancelPendingPttAutoClose();
          cancelSideChannelReply();
          if (!sessionAbort.signal.aborted) {
            sessionAbort.abort("session_stopped");
          }
          activeTurnRunId = ++turnRunSeq;
          activeTurnScheduler?.cancelAll();
          activeTurnScheduler = null;
          activeSpeech?.cancel();
          activeSpeech = null;
          activeStepAbort?.abort("session_stopped");
          activeStepAbort = null;
          activeTurnAbort?.abort("session_stopped");
          activeTurnAbort = null;
          const wasExecuting = isExecutingTools || realtimeActionRunning();
          isTurnBusy = false;
          isExecutingTools = false;
          realtimeActionRunning.set(false);
          liveTaskPlan.set([]);
          if (wasExecuting) {
            void Native.cancelActiveExecution().catch(() => undefined);
          }
          clearCursorActivity("fg_task");
          clearCursorActivitiesByPrefix("tool:");
          clearCursorActivity("spatial_action");
          clearCursorActivity("transient_feedback");
          releaseSpatialCursorDwell({ force: true });
        },
      },
    });
    if (!started) {
      if (runtimeState.activeLiveActionCancelHook === cancelLiveActionOnly) {
        runtimeState.activeLiveActionCancelHook = null;
      }
      if (runtimeState.activeLiveSpeechInterruptHook === interruptLiveSpeechOnly) {
        runtimeState.activeLiveSpeechInterruptHook = null;
      }
      if (runtimeState.activeLiveTextInjectHook === handleIncomingUserInput) {
        runtimeState.activeLiveTextInjectHook = null;
      }
      if (runtimeState.activeLiveTurnSpeakHook === enqueueLiveSystemVoice) {
        runtimeState.activeLiveTurnSpeakHook = null;
      }
      return;
    }
    // Pre-warm persistent SCStream live screen-share cache immediately in the background,
    // guarding against fast start/stop so a stopped session never leaks an active SCStream.
    if (effectiveVision && !sessionAbort.signal.aborted) {
      void grabLiveSharedScreenFrame()
        .then(() => {
          if (sessionAbort.signal.aborted) {
            void Native.stopCaptureStream().catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }
    if (interactionMode === "live") {
      playSfx("call_start");
    }
  } catch (err) {
    if (runtimeState.activeLiveActionCancelHook === cancelLiveActionOnly) {
      runtimeState.activeLiveActionCancelHook = null;
    }
    if (runtimeState.activeLiveSpeechInterruptHook === interruptLiveSpeechOnly) {
      runtimeState.activeLiveSpeechInterruptHook = null;
    }
    if (runtimeState.activeLiveTextInjectHook === handleIncomingUserInput) {
      runtimeState.activeLiveTextInjectHook = null;
    }
    if (runtimeState.activeLiveTurnSpeakHook === enqueueLiveSystemVoice) {
      runtimeState.activeLiveTurnSpeakHook = null;
    }
    const msg = formatFriendlyError(err);
    playSfx("error");
    voiceNotice.set({ ok: false, text: msg || "无法启动实时对话" });
    appendTimeline({
      kind: "system",
      title: "无法启动实时对话",
      detail: msg,
      ok: false,
    });
  }
}

let liveToggleInFlight = false;
let activeStopLiveCallPromise: Promise<void> | null = null;

export async function stopRealtimeLiveCall(opts?: { silentSfx?: boolean }): Promise<void> {
  if (activeStopLiveCallPromise) {
    await activeStopLiveCallPromise;
    return;
  }
  const stopPromise = (async () => {
    const wasActive = realtimeLiveActive() || realtimeLiveConnecting();
    const prevMode = realtimeSessionMode();
    realtimeActionRunning.set(false);
    await stopLocalLiveSession();
    if (wasActive) {
      logEvent({
        level: "info",
        module: "session",
        event: "session.stop",
        mode: prevMode === "ptt" ? "ptt" : "realtime",
        ok: true,
        msg: `Stopped ${prevMode} voice session`,
      });
    }
    if (runtimeState.lastRealtimeCallPrompt || runtimeState.lastRealtimeCallOutcome) {
      recordTaskEcho({
        sessionId: `live_${Date.now()}`,
        prompt: runtimeState.lastRealtimeCallPrompt,
        outcome: runtimeState.lastRealtimeCallOutcome,
        app: runtimeState.lastFrontmostApp,
        completedAt: Date.now(),
      });
      runtimeState.lastRealtimeCallPrompt = "";
      runtimeState.lastRealtimeCallOutcome = "";
    }
    if (runtimeState.liveRealtimeTranscriptBuffer.length > 0) {
      const flushed = runtimeState.liveRealtimeTranscriptBuffer.splice(0, runtimeState.liveRealtimeTranscriptBuffer.length);
      scheduleRealtimeCallEvolution({ transcriptTurns: flushed });
    }
    schedulePersistContinuousConversation();
    if (wasActive && !opts?.silentSfx) {
      playSfx("call_end");
    }
  })();
  activeStopLiveCallPromise = stopPromise;
  try {
    await stopPromise;
  } finally {
    if (activeStopLiveCallPromise === stopPromise) {
      activeStopLiveCallPromise = null;
    }
  }
}

export async function toggleRealtimeLiveCall(): Promise<void> {
  if (liveToggleInFlight) return;
  liveToggleInFlight = true;
  try {
    if (activeStopLiveCallPromise) {
      await activeStopLiveCallPromise;
    }
    if (realtimeLiveActive() || realtimeLiveConnecting()) {
      const curMode = realtimeSessionMode();
      await stopRealtimeLiveCall();
      if (curMode === "ptt") {
        await startRealtimeSession("live");
      }
    } else {
      await startRealtimeSession("live");
    }
  } finally {
    liveToggleInFlight = false;
  }
}

export function handleRealtimePttPress(): void {
  // Never kill an active background Control task on PTT press — user may be doing a
  // normal interruption (side question) or explicit voice steering!
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    beginLocalPttPress();
    return;
  }
  void startRealtimeSession("ptt");
}

export function handleRealtimePttRelease(_heldMs: number, cancelledShortTap: boolean): void {
  if (cancelledShortTap) {
    cancelLocalPttTurn();
    return;
  }
  void commitLocalPttRelease();
}

/**
 * Mid-flight steering for running or paused long tasks:
 * - While `running`: queues the user's instruction so the very next LLM turn naturally adapts
 *   without discarding in-progress work.
 * - While `paused`: resumes immediately with the user's new instruction attached.
 */
