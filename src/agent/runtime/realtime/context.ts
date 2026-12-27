import { signal } from "nsh";
import { shouldAutoClosePttSession, stopRealtimeLiveCall } from "./session";
import { type ChatMessage, type TokenUsage } from "../../../llm/protocol";
import { getControlProvider, isVoiceInteractionMode, resolveEffectiveBaseUrl, settings } from "../../../llm/providers";
import { isAsrTranscribingOrQueued, isLocalSpeechBusy, LiveSpeechBeatScheduler, LocalSpeechPipeline, nextLocalTurnGen, realtimeLiveActive, realtimePttHolding, realtimeSessionMode, waitForLocalSpeechIdle, type LocalRealtimeMode } from "../../live";
import { HandMotorBus } from "../../cursor/hand-bus";
import { getToolsForMode, type ExecutionToolsetGroup } from "../../tools/catalog";
import { IMAGE_PRUNE_HIGH_WATER, type TaskPlanStep } from "../../memory/context";
import { appendSessionPrompt, createAgent, generateSessionId, recordSessionTokenUsage, updateAgent } from "../../memory/sessions";
import { workspaceContextVersion } from "../../memory/live-sync";
import { markUserInteraction } from "../../memory/proactive";
import { createRunId, logEvent, setActiveLogContext } from "../../system/logger";
import { runtimeState } from "../state";

export interface RealtimeSessionLateHooks {
  isSideChannelAudioActive: () => boolean;
  estimateInterruptedExcerpt: () => string;
  hasActiveRealtimeTask: () => boolean;
  hasAnyActiveBackgroundTask: () => boolean;
  enqueueLiveSystemVoice: (text: string) => void;
  speakShortAck: (text: string) => void;
  cancelSideChannelReply: () => boolean;
  runSideChannelReply: (spokenText: string) => void;
  runVoiceTurn: (spokenText: string, myTurnRunId: number, turnOpts?: { interruptedPivot?: boolean; coalesceReplace?: boolean }) => Promise<void>;
  scheduleVoiceTurn: (spokenText: string, opts?: { interruptedPivot?: boolean; coalesceReplace?: boolean }) => void;
  cancelLiveActionOnly: () => boolean;
  interruptLiveSpeechOnly: () => boolean;
  handleIncomingUserInput: (text: string) => void;
}

export function createRealtimeSessionCtx(
  interactionMode: LocalRealtimeMode,
  initialProvider: ReturnType<typeof getControlProvider>,
) {
  let { preset, creds, model: activeModelName, thinkingLevel, fastThinkingLevel } = initialProvider;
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

  const hooks: Partial<RealtimeSessionLateHooks> = {};
  const ctx = {
    get interactionMode() { return interactionMode; },
    get preset() { return preset; }, set preset(v) { preset = v; },
    get creds() { return creds; }, set creds(v) { creds = v; },
    get activeModelName() { return activeModelName; }, set activeModelName(v) { activeModelName = v; },
    get thinkingLevel() { return thinkingLevel; }, set thinkingLevel(v) { thinkingLevel = v; },
    get fastThinkingLevel() { return fastThinkingLevel; }, set fastThinkingLevel(v) { fastThinkingLevel = v; },
    get effectiveVision() { return effectiveVision; }, set effectiveVision(v) { effectiveVision = v; },
    get refreshLiveControlProvider() { return refreshLiveControlProvider; },
    get liveUnlockedGroups() { return liveUnlockedGroups; },
    get buildLiveTools() { return buildLiveTools; },
    get tools() { return tools; }, set tools(v) { tools = v; },
    get lastLiveToolsContextVersion() { return lastLiveToolsContextVersion; }, set lastLiveToolsContextVersion(v) { lastLiveToolsContextVersion = v; },
    get callStartedAt() { return callStartedAt; },
    get pendingUsage() { return pendingUsage; },
    get lastSpokenPrompt() { return lastSpokenPrompt; }, set lastSpokenPrompt(v) { lastSpokenPrompt = v; },
    get callSessionId() { return callSessionId; }, set callSessionId(v) { callSessionId = v; },
    get traceSessionId() { return traceSessionId; }, set traceSessionId(v) { traceSessionId = v; },
    get callRunId() { return callRunId; }, set callRunId(v) { callRunId = v; },
    get liveTraceMode() { return liveTraceMode; },
    get sessionActiveDurationMs() { return sessionActiveDurationMs; }, set sessionActiveDurationMs(v) { sessionActiveDurationMs = v; },
    get lastTurnCompletedAt() { return lastTurnCompletedAt; }, set lastTurnCompletedAt(v) { lastTurnCompletedAt = v; },
    get lastTurnCompletedApp() { return lastTurnCompletedApp; }, set lastTurnCompletedApp(v) { lastTurnCompletedApp = v; },
    get turnIntentMerged() { return turnIntentMerged; }, set turnIntentMerged(v) { turnIntentMerged = v; },
    get liveVoiceOriginalGoal() { return liveVoiceOriginalGoal; }, set liveVoiceOriginalGoal(v) { liveVoiceOriginalGoal = v; },
    get pausedVoiceTask() { return pausedVoiceTask; }, set pausedVoiceTask(v) { pausedVoiceTask = v; },
    get activeTurnAbort() { return activeTurnAbort; }, set activeTurnAbort(v) { activeTurnAbort = v; },
    get activeStepAbort() { return activeStepAbort; }, set activeStepAbort(v) { activeStepAbort = v; },
    get activeSpeech() { return activeSpeech; }, set activeSpeech(v) { activeSpeech = v; },
    get activeTurnScheduler() { return activeTurnScheduler; }, set activeTurnScheduler(v) { activeTurnScheduler = v; },
    get activeTurnHandBus() { return activeTurnHandBus; }, set activeTurnHandBus(v) { activeTurnHandBus = v; },
    get activeSideAbort() { return activeSideAbort; }, set activeSideAbort(v) { activeSideAbort = v; },
    get activeSideSpeech() { return activeSideSpeech; }, set activeSideSpeech(v) { activeSideSpeech = v; },
    get activeSideTurnGen() { return activeSideTurnGen; }, set activeSideTurnGen(v) { activeSideTurnGen = v; },
    get sideReplySeq() { return sideReplySeq; }, set sideReplySeq(v) { sideReplySeq = v; },
    get pttAutoCloseAbort() { return pttAutoCloseAbort; }, set pttAutoCloseAbort(v) { pttAutoCloseAbort = v; },
    get cancelPendingPttAutoClose() { return cancelPendingPttAutoClose; },
    get canAutoClosePttNow() { return canAutoClosePttNow; },
    get schedulePttAutoCloseIfIdle() { return schedulePttAutoCloseIfIdle; },
    get activeSharedTurnGen() { return activeSharedTurnGen; }, set activeSharedTurnGen(v) { activeSharedTurnGen = v; },
    get isTurnBusy() { return isTurnBusy; }, set isTurnBusy(v) { isTurnBusy = v; },
    get isExecutingTools() { return isExecutingTools; }, set isExecutingTools(v) { isExecutingTools = v; },
    get turnHasSpokenOrActed() { return turnHasSpokenOrActed; }, set turnHasSpokenOrActed(v) { turnHasSpokenOrActed = v; },
    get activeStepIndex() { return activeStepIndex; }, set activeStepIndex(v) { activeStepIndex = v; },
    get turnRunSeq() { return turnRunSeq; }, set turnRunSeq(v) { turnRunSeq = v; },
    get activeTurnRunId() { return activeTurnRunId; }, set activeTurnRunId(v) { activeTurnRunId = v; },
    get lastInterruptedAssistantSnippet() { return lastInterruptedAssistantSnippet; }, set lastInterruptedAssistantSnippet(v) { lastInterruptedAssistantSnippet = v; },
    get lastSpokenTurnState() { return lastSpokenTurnState; }, set lastSpokenTurnState(v) { lastSpokenTurnState = v; },
    get lastFedFrameHash() { return lastFedFrameHash; }, set lastFedFrameHash(v) { lastFedFrameHash = v; },
    get lastFedFrontmostApp() { return lastFedFrontmostApp; }, set lastFedFrontmostApp(v) { lastFedFrontmostApp = v; },
    get lastSpeechPrewarmAt() { return lastSpeechPrewarmAt; }, set lastSpeechPrewarmAt(v) { lastSpeechPrewarmAt = v; },
    get lastUserInputAtMs() { return lastUserInputAtMs; }, set lastUserInputAtMs(v) { lastUserInputAtMs = v; },
    get lastPendingUserText() { return lastPendingUserText; }, set lastPendingUserText(v) { lastPendingUserText = v; },
    get lastPushedUserMsgRef() { return lastPushedUserMsgRef; }, set lastPushedUserMsgRef(v) { lastPushedUserMsgRef = v; },
    get turnExecutionChain() { return turnExecutionChain; }, set turnExecutionChain(v) { turnExecutionChain = v; },
    get liveTurnSteers() { return liveTurnSteers; },
    get sessionAbort() { return sessionAbort; },
    get mergeTurnPromptIntoCallSession() { return mergeTurnPromptIntoCallSession; },
    get ensureVoiceTrajectory() { return ensureVoiceTrajectory; },
    get pruneOldScreenImages() { return pruneOldScreenImages; },
    get isSideChannelAudioActive() { return hooks.isSideChannelAudioActive!; },
    get estimateInterruptedExcerpt() { return hooks.estimateInterruptedExcerpt!; },
    get hasActiveRealtimeTask() { return hooks.hasActiveRealtimeTask!; },
    get hasAnyActiveBackgroundTask() { return hooks.hasAnyActiveBackgroundTask!; },
    get enqueueLiveSystemVoice() { return hooks.enqueueLiveSystemVoice!; },
    get speakShortAck() { return hooks.speakShortAck!; },
    get cancelSideChannelReply() { return hooks.cancelSideChannelReply!; },
    get runSideChannelReply() { return hooks.runSideChannelReply!; },
    get runVoiceTurn() { return hooks.runVoiceTurn!; },
    get scheduleVoiceTurn() { return hooks.scheduleVoiceTurn!; },
    get cancelLiveActionOnly() { return hooks.cancelLiveActionOnly!; },
    get interruptLiveSpeechOnly() { return hooks.interruptLiveSpeechOnly!; },
    get handleIncomingUserInput() { return hooks.handleIncomingUserInput!; },
    hooks,
  };
  return ctx;
}

export type RealtimeSessionCtx = ReturnType<typeof createRealtimeSessionCtx>;
