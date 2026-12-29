import { signal } from "nsh";
import { type ChatMessage, type ToolCall } from "../../../../llm/protocol";
import { settings } from "../../../../llm/providers";
import { Native } from "../../../../native";
import type { DualSpeedExecutionController } from "../../../decision/dual-speed";
import type { InputGuard } from "../../../cursor/input-guard";
import { LiveSpeechBeatScheduler, LiveVisualSyncController, nextLocalTurnGen, realtimeLivePausedInfo, realtimeLiveStatus, syncLiveCursorState } from "../../../live";
import { releaseSpatialCursorDwell } from "../../../cursor/status";
import { hideVirtualCursor } from "../../../cursor/coords";
import { HandMotorBus } from "../../../cursor/hand-bus";
import { sanitizeMessageHistory } from "../../../memory/context";
import { playSfx } from "../../../voice/sfx";
import { createTurnId, logEvent, setActiveLogContext } from "../../../system/logger";
import { shouldConfirmHumanTakeover } from "../../action-guard";
import type { buildSystemPromptParts } from "../../prompt-builder";
import { appendTimeline, HUMAN_TAKEOVER_THRESHOLD_PX, HUMAN_TAKEOVER_WATCH_INTERVAL_MS, liveTaskPlan, runtimeState, VOICE_RESUME_PAUSED_RE } from "../../state";
import type { RealtimeSessionCtx } from "../context";

export async function createVoiceTurnCtx(
  ctx: RealtimeSessionCtx,
  spokenText: string,
  myTurnRunId: number,
  turnOpts?: { interruptedPivot?: boolean; coalesceReplace?: boolean },
) {
    const turnStartedAt = Date.now();
    const voiceTurnId = createTurnId(ctx.callRunId, myTurnRunId);
    setActiveLogContext({
      sessionId: ctx.callSessionId ?? ctx.traceSessionId,
      runId: ctx.callRunId,
      turnId: voiceTurnId,
      step: 0,
      mode: ctx.liveTraceMode,
    });
    logEvent({
      level: "info",
      module: "session",
      event: "session.turn_start",
      sessionId: ctx.callSessionId ?? ctx.traceSessionId,
      runId: ctx.callRunId,
      turnId: voiceTurnId,
      mode: ctx.liveTraceMode,
      msg: `Voice turn ${myTurnRunId}: ${spokenText.slice(0, 100)}`,
      data: {
        interruptedPivot: Boolean(turnOpts?.interruptedPivot),
        coalesceReplace: Boolean(turnOpts?.coalesceReplace),
      },
    });
    // Never leak token usage from prior casual Q&A turns into a later trajectory session
    if (!ctx.callSessionId) {
      ctx.pendingUsage.length = 0;
    }
    const getLiveSessionDurationMs = () =>
      ctx.sessionActiveDurationMs + Math.max(1, Date.now() - turnStartedAt);

    const turnAbort = new AbortController();
    ctx.activeTurnAbort = turnAbort;
    const onSessionAbort = () => turnAbort.abort("session_stopped");
    ctx.sessionAbort.signal.addEventListener("abort", onSessionAbort, { once: true });

    // Single monotonic turnGen shared across steps in this turn so multi-step speech flows
    // smoothly without abrupt step-to-step audio cutoffs; bumped automatically after barge-in/steer.
    ctx.activeSharedTurnGen = nextLocalTurnGen();
    const prevGoalForTurn = ctx.liveVoiceOriginalGoal;
    const resumingPausedVoiceTask =
      ctx.pausedVoiceTask !== null && VOICE_RESUME_PAUSED_RE.test(spokenText.trim());
    const pausedSnapshot = ctx.pausedVoiceTask;
    ctx.pausedVoiceTask = null;
    realtimeLivePausedInfo.set(null);
    if (resumingPausedVoiceTask && pausedSnapshot) {
      ctx.liveVoiceOriginalGoal = pausedSnapshot.goal;
      liveTaskPlan.set(pausedSnapshot.plan);
    } else {
      ctx.liveVoiceOriginalGoal = spokenText;
      liveTaskPlan.set([]);
    }

    ctx.isTurnBusy = true;
    ctx.isExecutingTools = false;
    ctx.turnHasSpokenOrActed = false;
    ctx.activeStepIndex = 0;
    ctx.liveTurnSteers.length = 0;
    realtimeLiveStatus.set(resumingPausedVoiceTask ? "恢复执行中…" : "思考中…");
    syncLiveCursorState("thinking", {
      label: resumingPausedVoiceTask ? "恢复执行…" : undefined,
    });
    await Native.resetCursorTracking().catch(() => undefined);
    if (turnAbort.signal.aborted || ctx.activeTurnRunId !== myTurnRunId) return null;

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
          ctx.activeTurnRunId !== myTurnRunId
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
              ctx.activeTurnRunId === myTurnRunId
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
              ctx.activeSpeech?.cancel();
              ctx.activeStepAbort?.abort("human_takeover");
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
      ctx.pausedVoiceTask = {
        goal: ctx.liveVoiceOriginalGoal || spokenText,
        plan: liveTaskPlan().map((s) => ({ ...s })),
        pausedAt: Date.now(),
      };
      const remainingSteps = ctx.pausedVoiceTask.plan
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
      ctx.activeTurnScheduler?.cancelAll();
      ctx.activeTurnScheduler = null;
      ctx.activeSpeech?.cancel();
      ctx.activeSpeech = null;
      releaseSpatialCursorDwell({ force: true });
      hideVirtualCursor();
      playSfx("stop");
      if (ctx.activeTurnRunId === myTurnRunId) {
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
        sessionId: ctx.callSessionId ?? ctx.traceSessionId,
        runId: ctx.callRunId,
        turnId: voiceTurnId,
        mode: ctx.liveTraceMode,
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

  let interruptedSnippet: string | null = null;
  let turnAnchor = "";
  let turnGoalHint = "";
  let turnInitialExecMode = false;
  let execTrajectoryHint = "";
  let promptBody = "";
  let promptPrefix = "";
  let turnDualSpeed!: DualSpeedExecutionController;
  let liveThinkingLevel = ctx.thinkingLevel;
  let compactionRefineSeq = 0;
  let repeatedToolSig = "";
  let repeatedToolStreak = 0;
  let cachedPromptParts!: ReturnType<typeof buildSystemPromptParts>;
  let cachedBaseSystemPrompt = "";
  let voiceInputGuard!: InputGuard;
  let cachedPromptContextVersion = 0;
  let cachedAutoSpeakOutcome = false;
  let turnUsedAnnotateScreen = false;
  let lastWrittenNoteText = "";
  let turnUsedThinkingHum = false;
  let turnSpeechSchedulerLocal!: LiveSpeechBeatScheduler;
  let turnBeatSeq = 0;
  let activeVoiceBeatId = 0;
  let turnHandBusLocal!: HandMotorBus;
  let turnVisualSyncLocal: LiveVisualSyncController | null = null;
  let stepBeatRecords = new Map<
    number,
    {
      timelineId: string | null;
      convMsgRef: Extract<ChatMessage, { role: "assistant" }> | null;
      hasToolCalls: boolean;
    }
  >();
  return {
    get spokenText() { return spokenText; },
    get myTurnRunId() { return myTurnRunId; },
    get turnOpts() { return turnOpts; },
    get turnStartedAt() { return turnStartedAt; },
    get voiceTurnId() { return voiceTurnId; },
    get getLiveSessionDurationMs() { return getLiveSessionDurationMs; },
    get turnAbort() { return turnAbort; },
    get onSessionAbort() { return onSessionAbort; },
    get prevGoalForTurn() { return prevGoalForTurn; },
    get resumingPausedVoiceTask() { return resumingPausedVoiceTask; },
    get pausedSnapshot() { return pausedSnapshot; },
    get turnUsedSpatialMouse() { return turnUsedSpatialMouse; }, set turnUsedSpatialMouse(v) { turnUsedSpatialMouse = v; },
    get voiceHasRunGuiAction() { return voiceHasRunGuiAction; }, set voiceHasRunGuiAction(v) { voiceHasRunGuiAction = v; },
    get turnSpokeCompanionCue() { return turnSpokeCompanionCue; }, set turnSpokeCompanionCue(v) { turnSpokeCompanionCue = v; },
    get voiceTakeoverPaused() { return voiceTakeoverPaused; }, set voiceTakeoverPaused(v) { voiceTakeoverPaused = v; },
    get voiceTakeoverTimer() { return voiceTakeoverTimer; }, set voiceTakeoverTimer(v) { voiceTakeoverTimer = v; },
    get voiceTakeoverProbing() { return voiceTakeoverProbing; }, set voiceTakeoverProbing(v) { voiceTakeoverProbing = v; },
    get voiceTakeoverConfirmStreak() { return voiceTakeoverConfirmStreak; }, set voiceTakeoverConfirmStreak(v) { voiceTakeoverConfirmStreak = v; },
    get lastVoiceTakeoverMeta() { return lastVoiceTakeoverMeta; }, set lastVoiceTakeoverMeta(v) { lastVoiceTakeoverMeta = v; },
    get stopVoiceTakeoverWatcher() { return stopVoiceTakeoverWatcher; },
    get ensureVoiceTakeoverWatcher() { return ensureVoiceTakeoverWatcher; },
    get pauseVoiceTurnForTakeover() { return pauseVoiceTurnForTakeover; },
    get pushMissingToolPlaceholders() { return pushMissingToolPlaceholders; },
    get turnSpeechScheduler() { return turnSpeechScheduler; }, set turnSpeechScheduler(v) { turnSpeechScheduler = v; },
    get turnHandBus() { return turnHandBus; }, set turnHandBus(v) { turnHandBus = v; },
    get turnVisualSync() { return turnVisualSync; }, set turnVisualSync(v) { turnVisualSync = v; },
    get turnErrored() { return turnErrored; }, set turnErrored(v) { turnErrored = v; },
    get interruptedSnippet() { return interruptedSnippet; }, set interruptedSnippet(v) { interruptedSnippet = v; },
    get turnAnchor() { return turnAnchor; }, set turnAnchor(v) { turnAnchor = v; },
    get turnGoalHint() { return turnGoalHint; }, set turnGoalHint(v) { turnGoalHint = v; },
    get turnInitialExecMode() { return turnInitialExecMode; }, set turnInitialExecMode(v) { turnInitialExecMode = v; },
    get execTrajectoryHint() { return execTrajectoryHint; }, set execTrajectoryHint(v) { execTrajectoryHint = v; },
    get promptBody() { return promptBody; }, set promptBody(v) { promptBody = v; },
    get promptPrefix() { return promptPrefix; }, set promptPrefix(v) { promptPrefix = v; },
    get turnDualSpeed() { return turnDualSpeed; }, set turnDualSpeed(v) { turnDualSpeed = v; },
    get liveThinkingLevel() { return liveThinkingLevel; }, set liveThinkingLevel(v) { liveThinkingLevel = v; },
    get compactionRefineSeq() { return compactionRefineSeq; }, set compactionRefineSeq(v) { compactionRefineSeq = v; },
    get repeatedToolSig() { return repeatedToolSig; }, set repeatedToolSig(v) { repeatedToolSig = v; },
    get repeatedToolStreak() { return repeatedToolStreak; }, set repeatedToolStreak(v) { repeatedToolStreak = v; },
    get cachedPromptParts() { return cachedPromptParts; }, set cachedPromptParts(v) { cachedPromptParts = v; },
    get cachedBaseSystemPrompt() { return cachedBaseSystemPrompt; }, set cachedBaseSystemPrompt(v) { cachedBaseSystemPrompt = v; },
    get voiceInputGuard() { return voiceInputGuard; }, set voiceInputGuard(v) { voiceInputGuard = v; },
    get cachedPromptContextVersion() { return cachedPromptContextVersion; }, set cachedPromptContextVersion(v) { cachedPromptContextVersion = v; },
    get cachedAutoSpeakOutcome() { return cachedAutoSpeakOutcome; }, set cachedAutoSpeakOutcome(v) { cachedAutoSpeakOutcome = v; },
    get turnUsedAnnotateScreen() { return turnUsedAnnotateScreen; }, set turnUsedAnnotateScreen(v) { turnUsedAnnotateScreen = v; },
    get lastWrittenNoteText() { return lastWrittenNoteText; }, set lastWrittenNoteText(v) { lastWrittenNoteText = v; },
    get turnUsedThinkingHum() { return turnUsedThinkingHum; }, set turnUsedThinkingHum(v) { turnUsedThinkingHum = v; },
    get turnSpeechSchedulerLocal() { return turnSpeechSchedulerLocal; }, set turnSpeechSchedulerLocal(v) { turnSpeechSchedulerLocal = v; },
    get turnBeatSeq() { return turnBeatSeq; }, set turnBeatSeq(v) { turnBeatSeq = v; },
    get activeVoiceBeatId() { return activeVoiceBeatId; }, set activeVoiceBeatId(v) { activeVoiceBeatId = v; },
    get turnHandBusLocal() { return turnHandBusLocal; }, set turnHandBusLocal(v) { turnHandBusLocal = v; },
    get turnVisualSyncLocal() { return turnVisualSyncLocal; }, set turnVisualSyncLocal(v) { turnVisualSyncLocal = v; },
    get stepBeatRecords() { return stepBeatRecords; }, set stepBeatRecords(v) { stepBeatRecords = v; },
  };
}

export type VoiceTurnCtx = NonNullable<Awaited<ReturnType<typeof createVoiceTurnCtx>>>;
