import { withVoiceMode } from "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { buildContinuityVoiceInstruct, hasStrongMoodShift, isHangingClauseFragment, resolveBeatClauseInstruct, StreamingSpeechChunker } from "../../src/agent/voice";

test("shouldAutoClosePttSession closes standalone PTT only when completely idle and never closes live calls", async () => {
  const { shouldAutoClosePttSession } = await import("../../src/agent/runtime");

  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "ptt",
      pttHolding: false,
      isTurnBusy: false,
      hasSideReply: false,
      isAsrBusy: false,
      voiceTakeoverPaused: false,
    }),
  ).toBe(true);

  // Never auto-close full-duplex live calls
  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "live",
      pttHolding: false,
      isTurnBusy: false,
      hasSideReply: false,
      isAsrBusy: false,
      voiceTakeoverPaused: false,
    }),
  ).toBe(false);

  // Never auto-close while user is holding PTT again, turn is running, ASR is transcribing, or paused for takeover
  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "ptt",
      pttHolding: true,
      isTurnBusy: false,
      hasSideReply: false,
      isAsrBusy: false,
      voiceTakeoverPaused: false,
    }),
  ).toBe(false);
  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "ptt",
      pttHolding: false,
      isTurnBusy: true,
      hasSideReply: false,
      isAsrBusy: false,
      voiceTakeoverPaused: false,
    }),
  ).toBe(false);
  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "ptt",
      pttHolding: false,
      isTurnBusy: false,
      hasSideReply: false,
      isAsrBusy: true,
      voiceTakeoverPaused: false,
    }),
  ).toBe(false);
  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "ptt",
      pttHolding: false,
      isTurnBusy: false,
      hasSideReply: false,
      isAsrBusy: false,
      voiceTakeoverPaused: true,
    }),
  ).toBe(false);
});




test("StreamingSpeechChunker avoids hanging connector fragments and resolveBeatClauseInstruct preserves beat tone + mood shifts", () => {
  expect(isHangingClauseFragment("如果，")).toBe(true);
  expect(isHangingClauseFragment("我先把，")).toBe(true);
  expect(isHangingClauseFragment("然后把，")).toBe(true);
  expect(isHangingClauseFragment("我先把标题写进去，")).toBe(false);
  expect(isHangingClauseFragment("要得没问题，")).toBe(false);

  const clauses: string[] = [];
  const chunker = new StreamingSpeechChunker({
    onClause: (c) => clauses.push(c),
  });
  chunker.push("我先把，第一段会议纪要写进备忘录，然后把日期和负责人也顺手补齐。");
  chunker.flush();
  // Must NOT slice at the awkward hanging comma right after "我先把，"
  expect(clauses[0]).toBe("我先把，第一段会议纪要写进备忘录，");
  expect(clauses[1]).toBe("然后把日期和负责人也顺手补齐。");

  // Beat tone locking keeps cohesive prosody within a beat while honoring emotional mood shifts
  const first = resolveBeatClauseInstruct({
    clause: "我先点这里把标题写进去。",
    voiceId: "Vivian",
  });
  expect(first.instruct).toContain("清晰干脆");
  const second = resolveBeatClauseInstruct({
    clause: "这一行顺便加上时间。",
    lockedBeatInstruct: first.nextLockedBeatInstruct,
    voiceId: "Vivian",
  });
  // Locked to opening beat tone — no mid-sentence prosody whiplash!
  expect(second.instruct).toBe(first.instruct);
  expect(hasStrongMoodShift("要不要我顺便发出去？")).toBe(true);
  const third = resolveBeatClauseInstruct({
    clause: "要不要我顺便发出去？",
    lockedBeatInstruct: second.nextLockedBeatInstruct,
    voiceId: "Vivian",
  });
  expect(third.instruct).toContain("语尾轻轻上扬");

  const bridge = buildContinuityVoiceInstruct("轻松明快");
  expect(bridge).toContain("接着往下说");
});

test("createVoiceTurnCtx + setupVoiceTurnObservation initialize all vt fields without undefined trim crash", async () => {
  await withVoiceMode(async () => {
    const { createVoiceTurnCtx } = await import("../../src/agent/runtime/realtime/voice-turn/context");
    const { setupVoiceTurnObservation } = await import("../../src/agent/runtime/realtime/voice-turn/setup");
    const { runtimeState } = await import("../../src/agent/runtime/state");
    const { Native } = await import("../../src/native");
    type RealtimeSessionCtx = import("../../src/agent/runtime/realtime/context").RealtimeSessionCtx;

    const origLiveMessages = runtimeState.liveMessages;
    const origResetCursorTracking = Native.resetCursorTracking;
    const origCaptureScreen = Native.captureScreen;

    const mockCtx = {
      sessionAbort: new AbortController(),
      activeTurnRunId: 1,
      callRunId: "ptt_test",
      traceSessionId: "sess_test",
      callSessionId: null,
      liveTraceMode: "ptt",
      effectiveVision: false,
      thinkingLevel: "minimal",
      fastThinkingLevel: "minimal",
      pendingUsage: [],
      liveTurnSteers: [],
      liveUnlockedGroups: new Set<string>(),
      pausedVoiceTask: null,
      lastInterruptedAssistantSnippet: null,
      liveVoiceOriginalGoal: "",
      refreshLiveControlProvider: () => {},
      buildLiveTools: () => [],
      pruneOldScreenImages: () => {},
      isSideChannelAudioActive: () => false,
      activeSideTurnGen: 0,
      activeStepIndex: 0,
      activeSharedTurnGen: 1,
      activeTurnScheduler: null,
      activeTurnHandBus: null,
      lastLiveToolsContextVersion: -1,
      lastPushedUserMsgRef: null,
      lastFedFrameHash: "",
      lastFedFrontmostApp: "",
      sessionActiveDurationMs: 0,
      isTurnBusy: false,
      isExecutingTools: false,
      turnHasSpokenOrActed: false,
      tools: [],
    } as unknown as RealtimeSessionCtx;

    let vt: Awaited<ReturnType<typeof createVoiceTurnCtx>> = null;
    try {
      runtimeState.liveMessages = [];
      Native.resetCursorTracking = async () => ({ ok: true });
      Native.captureScreen = async () => ({
        base64: "",
        mimeType: "image/jpeg",
        imageWidth: 1280,
        imageHeight: 720,
        logicalOriginX: 0,
        logicalOriginY: 0,
        logicalWidth: 1280,
        logicalHeight: 720,
        cursorX: 0,
        cursorY: 0,
        frontmostApp: "Antigravity",
        frontmostWindow: "",
        screens: [],
      });

      vt = await createVoiceTurnCtx(mockCtx, "你好啊。", 1);
      expect(vt).not.toBeNull();
      const ok = await setupVoiceTurnObservation(mockCtx, vt!);
      expect(ok).toBe(true);

      expect(vt!.turnGoalHint).toBe("你好啊。");
      expect(vt!.promptBody).toContain("你好啊。");
      expect(vt!.promptPrefix).toContain("你好啊。");
      expect(vt!.turnDualSpeed).toBeDefined();
      expect(vt!.voiceInputGuard).toBeDefined();
      expect(vt!.cachedPromptParts).toBeDefined();
      expect(vt!.cachedBaseSystemPrompt.length).toBeGreaterThan(0);
      expect(vt!.turnSpeechSchedulerLocal).toBeDefined();
      expect(vt!.turnSpeechSchedulerLocal).toBe(vt!.turnSpeechScheduler);
      expect(vt!.turnHandBusLocal).toBeDefined();
      expect(vt!.turnHandBusLocal).toBe(vt!.turnHandBus);
      expect(vt!.stepBeatRecords instanceof Map).toBe(true);
      expect(vt!.turnBeatSeq).toBe(0);
      expect(vt!.activeVoiceBeatId).toBe(0);
    } finally {
      vt?.stopVoiceTakeoverWatcher();
      vt?.turnSpeechScheduler?.cancelAll();
      vt?.turnVisualSync?.stop();
      mockCtx.sessionAbort.abort();
      runtimeState.liveMessages = origLiveMessages;
      Native.resetCursorTracking = origResetCursorTracking;
      Native.captureScreen = origCaptureScreen;
    }
  });
});
