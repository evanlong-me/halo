import { withVoiceMode } from "../helpers/test-utils";
import { setColorScheme } from "nsh";
import { expect, open, test } from "nsh/test";
import { Native } from "../../src/native";
import {
  buildEffectiveSystemPrompt,
  buildLocalFallbackSummary,
  buildSplitSystemPrompt,
  findSafeSplitIndex,
  formatTaskPlanMarkdown,
  isContextOverflowError,
  pruneEphemeralPayloads,
  sanitizeMessageHistory,
} from "../../src/agent/memory/context";
import { HandMotorBus, isSoftLiftCapableTool } from "../../src/agent/cursor/hand-bus";
import { InputGuard } from "../../src/agent/cursor/input-guard";
import { StreamingActionQueue } from "../../src/agent/tools/action-queue";
import { buildAppAwareMemoryHint } from "../../src/agent/memory/knowledge";
import {
  buildOpenRouterSyncState,
  mapOpenRouterModelToDirectProvider,
  openRouterCatalogState,
  parseRawOpenRouterModels,
  resetOpenRouterCatalogForTest,
} from "../../src/llm/providers";
import {
  buildAnthropicCachedPayloadParts,
  callModel,
  formatFriendlyHttpError,
  isNonRetryableQuotaError,
  resetThinkingCompatibilityCachesForTest,
  resolveAdaptiveFirstByteTimeoutMs,
  tryParseCompleteToolArgsObject,
} from "../../src/llm/protocol";
import {
  annotateInterruptedAssistantHistory,
  assessToolRisk,
  buildGuiTraceEntry,
  buildSystemPromptParts,
  buildWorkingMemoryEchoSection,
  canStreamExecuteVoiceTool,
  decidePreToolSpeechGate,
  decideTaskRouting,
  extractSpokenSummary,
  formatCompositeLayoutSummary,
  getReplayableCachedSteps,
  isConcurrentSafeTool,
  isExplicitScreenQuery,
  isForbiddenGuiShellCommand,
  isGuiStateMutationTool,
  isSubstantiveActionTool,
  isVisibleDesktopActionTool,
  isVisualTeardownToolCall,
  openAgent,
  parseSketchStrokesArg,
  parseSketchStrokesDetailedArg,
  parseSoftResetIntent,
  partitionToolCallBatch,
  resetFlowStateForTests,
  resolveReplaySpokenOutcome,
  resolveTargetCoords,
  runWithConcurrencyLimit,
  selectHomeReusableWorkflows,
  shouldAutoContinueUnfinishedPlan,
  shouldConfirmHumanTakeover,
  shouldDedupeLiveScreenFrame,
  shouldPersistTaskAsAction,
  shouldReturnHomeOnWake,
  resolveScreenAnnotationStyle,
  showSilentVisualFallbackNote,
  splitScreenNoteCards,
  computeAdaptiveNoteHoldSeconds,
  startTask,
  upsertWorkingMemoryEcho,
  type WorkingMemoryEcho,
} from "../../src/agent/runtime";
import {
  handleWorkspaceWatchEvent,
  liveSyncStatus,
  onWorkspaceSyncEvent,
  workspaceContextVersion,
} from "../../src/agent/memory/live-sync";
import { soulContent } from "../../src/agent/memory";
import {
  activeAgent,
  agents,
  appendSessionPrompt,
  buildReplayPrompt,
  closeActiveAgent,
  createAgent,
  createEphemeralAgent,
  deleteAgent,
  ephemeralSession,
  formatDurationMs,
  formatTokenCount,
  getTotalHistoryTokens,
  isSessionPersisted,
  promoteEphemeralAgent,
  recordSessionTokenUsage,
  resetSessionTokenUsage,
  setSessionDuration,
  TRAJECTORY_TOOLS,
  type AgentSession,
} from "../../src/agent/memory/sessions";
import {
  evaluateExternalVisualDrift,
  evaluateMidActionVisualAnomaly,
  evaluatePreActionVisualGuard,
  formatLiveVideoStreamTelemetry,
  isTransientOverlayAppName,
  LiveVisualSyncController,
} from "../../src/agent/live";
import {
  buildLiveCursorPayload,
  classifyRealtimeInterruption,
  isCriticalMidActionSpeech,
  isIncompleteTrailingUtterance,
  isLikelyNoiseTranscript,
  isLiveActionCancelIntent,
  isLivePivotOrInterruptIntent,
  LiveSpeechBeatScheduler,
  LocalSpeechPipeline,
  parseSemanticVoiceDirective,
  waitForLocalSpeechIdle,
  type LocalAudioTelemetrySnapshot,
} from "../../src/agent/live";
import {
  batchCursorUpdates,
  beginSpatialCursorAction,
  clearCursorActivitiesByPrefix,
  clearCursorActivity,
  CURSOR_PRIORITY,
  endSpatialCursorAction,
  formatCompactCursorSnapshot,
  isSpatialCursorDwellActive,
  releaseSpatialCursorDwell,
  resetCursorCoordinatorForTests,
  retainSpatialCursorDwell,
  sanitizeSingleLineCursorLabel,
  setCursorActivity,
  setCursorDispatchSinkForTests,
  setNativeCursorTransportForTests,
} from "../../src/agent/cursor/status";
import {
  createRunId,
  createTurnId,
  flushLoggerWrites,
  formatLocalDateKey,
  logEvent,
  logFilePathForDate,
  queryLogs,
  redactString,
  redactValue,
  resetLoggerStateForTest,
  setActiveLogContext,
  setLoggerAdaptersForTest,
  setLoggerDiskPersistenceEnabled,
  summarizeToolArgsForLog,
} from "../../src/agent/system/logger";
import { getToolsForMode } from "../../src/agent/tools/catalog";

import { buildMcpExposedToolName, MCP_SERVER_PRESETS } from "../../src/agent/tools/mcp";
import {
  buildCompanionGreeting,
  buildMemoryPromptSection,
  clearAllMemories,
  forgetMemory,
  isProtectedMemory,
  memories,
  saveMemory,
  saveSoulContent,
  searchMemories,
  setMemoryDiskIoEnabledForTests,
  toggleMemoryPin,
  tokenizeForMemory,
  updateMemoryProfile,
} from "../../src/agent/memory";
import {
  archiveExpiredRawClips,
  buildKnowledgePromptSection,
  clearKnowledgeCacheForTests,
  isProtectedKnowledgeNote,
  readKnowledgeNote,
  saveKnowledgeNote,
  saveRawKnowledgeClip,
  searchKnowledge,
  setKnowledgeDiskIoEnabledForTests,
} from "../../src/agent/memory/knowledge";
import {
  ambientCard,
  buildContextualSuggestions,
  canEmitAmbientKind,
  dismissAmbientCard,
  resetProactiveStateForTests,
} from "../../src/agent/memory/proactive";
import {
  distillMemoryClusterAtomically,
  resetEvolutionStateForTests,
  rollbackEvolutionEntry,
  selectDistillationCandidateCluster,
  setEvolutionDiskIoEnabledForTests,
} from "../../src/agent/memory/evolution";
import {
  buildSkillsPromptSection,
  discoveredSkills,
  isProtectedSkill,
  recordSkillUsage,
} from "../../src/agent/tools/skills";

import {
  applyPreparedUpdateNow,
  buildReleaseKey,
  cancelActiveDownload,
  checkForHaloUpdates,
  compareSemver,
  dismissUpdatePromptLater,
  downloadAndPrepareUpdate,
  flushDeferredUpdatePrompt,
  handlePushReleaseEvent,
  isRemoteReleaseNewer,
  resetUpdaterStateForTests,
  setAutoUpdateEnabled,
  setUpdaterAdaptersForTests,
  skipCurrentUpdateVersion,
  startBackgroundUpdateChecks,
  updatePromptOpen,
  updateState,
  type UpdaterSocketLike,
} from "../../src/agent/system/updater";
import {
  decodeEntities,
  parseBingRssXml,
  parseDuckDuckGoLiteHtml,
  parseExaMcpSearchText,
  stripHtmlToText,
  WEB_SEARCH_PRESETS,
} from "../../src/agent/tools/web";
import {
  buildContinuityVoiceInstruct,
  getVoiceDialectProfile,
  getVoiceReadinessSummary,
  hasStrongMoodShift,
  inferContextVoiceInstruct,
  isHangingClauseFragment,
  isPrematureCompletionClaim,
  LOCAL_VOICE_MODEL_META,
  LOCAL_VOICE_PROFILES,
  normalizeMarkdownForDisplay,
  parsePointTag,
  parseTimingTag,
  parseVoiceToneTag,
  resolveBeatClauseInstruct,
  resolvePaceVoiceInstruct,
  StreamingSpeechChunker,
} from "../../src/agent/voice";
import {
  SseLineParser,
  buildThinkingPatch,
  detectImageMimeType,
  extractAnthropicTokenUsage,
  extractGeminiTokenUsage,
  extractOpenAITokenUsage,
  formatAnthropicMessages,
  formatFriendlyError,
  formatGeminiContents,
  formatGeminiFunctionDeclarations,
  formatOpenAIMessages,
  formatOpenAIResponsesInput,
  mergeStreamTokenUsage,
  sanitizeGeminiSchema,
  type ChatMessage,
} from "../../src/llm/protocol";
import {
  importCodexLocalAuth,
  isOAuthProviderConnected,
  oauthSessions,
  parseOpenAiJwtClaims,
  resetOAuthAdaptersForTest,
  resolveOAuthRequestAuth,
  setOAuthAdaptersForTest,
  setOAuthVaultIoEnabledForTests,
  signOutOAuthProvider,
  startGitHubCopilotDeviceLogin,
  startOpenAiOAuthLogin,
} from "../../src/llm/auth/oauth";
import {
  DEFAULT_BACKGROUND_MODEL_ID,
  DEFAULT_CONTROL_MODEL_ID,
  DEFAULT_LIVE_TOGGLE_HOTKEY,
  DEFAULT_PTT_HOTKEY,
  DEFAULT_SLOT_THINKING_LEVELS,
  DEFAULT_STOP_BACK_HOTKEY,
  DEFAULT_WINDOW_TOGGLE_HOTKEY,
  PROVIDERS,
  evaluateModelForRole,
  evaluateProviderForRole,
  formatHotkeySymbol,
  getBackgroundProvider,
  getControlProvider,
  getMergedCatalogForProvider,
  getProviderCreds,
  getProviderPlan,
  hasProviderAuth,
  hotkeyConfigToGlobalShortcutString,
  inferModelReleaseTimestamp,
  isLocalBaseUrl,
  isLocalModelEndpoint,
  isLocalModelName,
  isProviderUsingOAuth,
  isVisionModel,
  resolveEffectiveBaseUrl,
  resolveEffectivePlanHeaders,
  resolveEffectiveProtocol,
  saveSettings,
  setAutoSpeakOutcome,
  setFetchedProviderModels,
  setInteractionMode,
  setModelSlot,
  setModelSlotThinkingLevel,
  setMouseTakeoverGuard,
  setProviderPlan,
  settings,
  sortCatalogByReleaseDate,
  splitHotkeyTokens,
} from "../../src/llm/providers";
import { resolveMainHeaderStatus, type HeaderStatusInput } from "../../src/ui/home";
import {
  extractTopTrajectoryKeywords,
  filterTrajectorySessions,
} from "../../src/ui/trajectories";
import {
  computeTokenBreakdown,
  presentTrajectoryStep,
} from "../../src/ui/trajectories";
import { DARK_THEME, LIGHT_THEME, theme } from "../../src/ui/theme";


test("LiveSpeechBeatScheduler keeps shallow lookahead buffer, naturally drops stale beats while finishing active clause, and preserves must-deliver + continuity", async () => {
  await withVoiceMode(async () => {
  let audioState: LocalAudioTelemetrySnapshot = {
    speaking: false,
    ttsInFlight: false,
    bufferedMs: 0,
  };
  const dispatched: Array<{ turnGen: number; clause: string; instruct: string }> = [];
  const scheduler = new LiveSpeechBeatScheduler({
    turnGen: 777,
    ephemeralLookaheadMs: 1000,
    mustDeliverLookaheadMs: 1400,
    inFlightHoldMs: 0,
    telemetryProbe: () => audioState,
    dispatchSink: async (turnGen, clause, _voice, instruct) => {
      dispatched.push({ turnGen, clause, instruct });
      // Simulate Rust setting ttsInFlight immediately when a clause is sent to Qwen3-TTS
      audioState = { speaking: true, ttsInFlight: true, bufferedMs: 2200 };
      return true;
    },
  });

  const supersededEvents: Array<{ beatId: number; droppedClause: string; dispatchedText: string }> = [];
  const beat1 = new LocalSpeechPipeline({
    turnGen: 777,
    stepIndex: 0,
    beatId: 1,
    scheduler,
    defaultDroppable: true,
    onClauseSuperseded: (info) => supersededEvents.push(info),
  });

  // Step 1 streams 3 clauses: only Clause 1A enters TTS immediately; 1B & 1C stay shallow in Slot B!
  beat1.pushDelta("好，我先写第一段标题。");
  beat1.pushDelta("然后顺便把时间格式调成按月统计。");
  beat1.pushDelta("这样待会儿对比起来更清楚。");
  beat1.markToolCallStarted("keyboard_type");
  await beat1.finish(true);

  expect(dispatched.length).toBe(1);
  expect(dispatched[0].clause).toBe("好，我先写第一段标题。");
  expect(scheduler.getPendingCount()).toBe(2);

  // While Slot A (Clause 1A) is still playing with 2200ms buffered, Step 2 advances!
  const beat2 = new LocalSpeechPipeline({
    turnGen: 777,
    stepIndex: 1,
    beatId: 2,
    scheduler,
    defaultDroppable: true,
    onFirstClause: (bId) => {
      scheduler.supersedeOlderBeats(bId, "next_beat_speech");
    },
  });
  beat2.pushDelta("好，接着把第二段正文写进去。");
  beat2.markToolCallStarted("keyboard_type");
  await beat2.finish(true);

  // Stale un-dispatched clauses 1B & 1C from Beat 1 were naturally dropped without hard-cutting 1A!
  expect(supersededEvents.length).toBe(2);
  expect(beat1.getDispatchedText()).toBe("好，我先写第一段标题。");
  expect(beat1.getSupersededClauses()).toEqual([
    "然后顺便把时间格式调成按月统计。",
    "这样待会儿对比起来更清楚。",
  ]);
  // Still holding Beat 2's clause while Slot A has 2200ms left (> 1000ms lookahead)
  expect(dispatched.length).toBe(1);

  // Now Slot A finishes synthesis and drains to 850ms remaining (inside 1000ms predictive lookahead!)
  audioState = { speaking: true, ttsInFlight: false, bufferedMs: 850 };
  scheduler.onAudioTelemetry(audioState);
  await Promise.resolve();
  await Promise.resolve();

  // Beat 2's clause seamlessly dispatches on the SAME turnGen with conversational continuity!
  expect(dispatched.length).toBe(2);
  expect(dispatched[1].turnGen).toBe(777);
  expect(dispatched[1].clause).toBe("好，接着把第二段正文写进去。");
  expect(dispatched[1].instruct).toContain("衔接");

  // Final wrap-up (no tools) promotes remaining clauses to must-deliver & prosodically coalesces them!
  audioState = { speaking: true, ttsInFlight: true, bufferedMs: 1800 };
  const beat3Final = new LocalSpeechPipeline({
    turnGen: 777,
    stepIndex: 2,
    beatId: 3,
    scheduler,
    defaultDroppable: true,
  });
  beat3Final.pushDelta("三点纪要都写好了。");
  beat3Final.pushDelta("你看这样排版舒服吗？");
  await beat3Final.finish(false);

  // Even if another beat supersedes, beat 3's must-deliver final reply is NEVER dropped!
  const dropCheck = scheduler.supersedeOlderBeats(4, "noop");
  expect(dropCheck.droppedCount).toBe(0);

  audioState = { speaking: true, ttsInFlight: false, bufferedMs: 1100 };
  scheduler.onAudioTelemetry(audioState);
  await Promise.resolve();
  await Promise.resolve();
  expect(dispatched.length).toBeGreaterThanOrEqual(3);
  expect(dispatched.some((d) => d.clause.includes("三点纪要都写好了"))).toBe(true);

  scheduler.cancelAll();
  });
});


test("LiveSpeechBeatScheduler protects critical mid-action questions while dropping stale filler on silent action advance", async () => {
  await withVoiceMode(async () => {
  let audioState: LocalAudioTelemetrySnapshot = {
    speaking: false,
    ttsInFlight: false,
    bufferedMs: 0,
  };
  const dispatched: string[] = [];
  const scheduler = new LiveSpeechBeatScheduler({
    turnGen: 888,
    ephemeralLookaheadMs: 1000,
    inFlightHoldMs: 0,
    telemetryProbe: () => audioState,
    dispatchSink: async (_turnGen, clause) => {
      dispatched.push(clause);
      audioState = { speaking: true, ttsInFlight: true, bufferedMs: 2000 };
      return true;
    },
  });

  const beat1 = new LocalSpeechPipeline({
    turnGen: 888,
    stepIndex: 0,
    beatId: 1,
    scheduler,
    defaultDroppable: true,
  });
  beat1.pushDelta("我先打开这个文档看一下。");
  beat1.pushDelta("顺便把字体再调大一点。");
  beat1.pushDelta("这里需要你先扫码登录一下？");
  beat1.markToolCallStarted("annotate_screen");
  await beat1.finish(true);

  // Silent Beat 2 advances to a new action without speaking: drops stale filler, KEEPS critical login question!
  const res = scheduler.supersedeOlderBeats(2, "next_beat_action");
  expect(res.droppedClauses).toEqual(["顺便把字体再调大一点。"]);
  expect(scheduler.getPendingCount()).toBe(1);

  audioState = { speaking: true, ttsInFlight: false, bufferedMs: 900 };
  scheduler.onAudioTelemetry(audioState);
  await Promise.resolve();
  await Promise.resolve();
  expect(dispatched).toEqual(["我先打开这个文档看一下。", "这里需要你先扫码登录一下？"]);

  scheduler.cancelAll();
  });
});


test("non-droppable live voice narration preserves all queued clauses across beats while still dropping stale synthetic fillers", async () => {
  await withVoiceMode(async () => {
  let audioState: LocalAudioTelemetrySnapshot = {
    speaking: false,
    ttsInFlight: false,
    bufferedMs: 0,
  };
  const dispatched: string[] = [];
  const scheduler = new LiveSpeechBeatScheduler({
    turnGen: 901,
    ephemeralLookaheadMs: 1000,
    mustDeliverLookaheadMs: 1400,
    inFlightHoldMs: 0,
    telemetryProbe: () => audioState,
    dispatchSink: async (_turnGen, clause) => {
      dispatched.push(clause);
      audioState = { speaking: true, ttsInFlight: true, bufferedMs: 2200 };
      return true;
    },
  });

  // Beat 1: real LLM narration (`defaultDroppable: false`) with 3 clauses + a tool call
  const beat1 = new LocalSpeechPipeline({
    turnGen: 901,
    stepIndex: 0,
    beatId: 1,
    scheduler,
    defaultDroppable: false,
  });
  beat1.pushDelta("这一页先看核心痛点。");
  beat1.pushDelta("传统方式需要频繁手动切换窗口。");
  beat1.pushDelta("而我们用一条龙流程直接打通。");
  beat1.markToolCallStarted("mouse_click");
  await beat1.finish(true);

  // Also queue a synthetic droppable filler on Beat 1
  scheduler.enqueue({
    turnGen: 901,
    beatId: 1,
    clause: "嗯，我想一下…",
    voice: "Vivian",
    instruct: "",
    droppable: true,
  });

  expect(dispatched).toEqual(["这一页先看核心痛点。"]);

  // Beat 2 starts speaking while Beat 1's remaining clauses are still queued in Slot B
  const beat2 = new LocalSpeechPipeline({
    turnGen: 901,
    stepIndex: 1,
    beatId: 2,
    scheduler,
    defaultDroppable: false,
    onFirstClause: (bId) => {
      scheduler.supersedeOlderBeats(bId, "next_beat_speech");
    },
  });
  beat2.pushDelta("接着我们翻到下一页看产品架构。");
  beat2.markToolCallStarted("mouse_click");
  await beat2.finish(true);

  // Beat 1's real clauses MUST NOT be superseded; only the synthetic filler is dropped
  expect(beat1.getSupersededClauses()).toEqual([]);

  // Drain remaining beats naturally
  for (let i = 0; i < 4; i++) {
    audioState = { speaking: true, ttsInFlight: false, bufferedMs: 900 };
    scheduler.onAudioTelemetry(audioState);
    await Promise.resolve();
    await Promise.resolve();
  }

  const allSpoken = dispatched.join("");
  expect(allSpoken).toContain("这一页先看核心痛点。");
  expect(allSpoken).toContain("传统方式需要频繁手动切换窗口。");
  expect(allSpoken).toContain("而我们用一条龙流程直接打通。");
  expect(allSpoken).toContain("接着我们翻到下一页看产品架构。");
  expect(allSpoken).not.toContain("嗯，我想一下…");

  // Long multi-clause step (>8 clauses) with a tool call must NOT drop the trailing flushed clause
  const longDispatched: string[] = [];
  const longBeat = new LocalSpeechPipeline({
    turnGen: 902,
    stepIndex: 0,
    beatId: 1,
    defaultDroppable: false,
    enqueueSink: async (_tg, clause) => {
      longDispatched.push(clause);
      return true;
    },
  });
  for (let i = 1; i <= 9; i++) {
    longBeat.pushDelta(`这是第${i}条完整说明内容。`);
  }
  longBeat.pushDelta("最后这条收尾句也不能被截断");
  await longBeat.finish(true);
  expect(longDispatched.join("")).toContain("最后这条收尾句也不能被截断");

  // Transient overlay (CleanShot X) over an active animating page must NOT trigger false app_switched
  expect(
    evaluateExternalVisualDrift({
      pulse: {
        running: true,
        seq: 30,
        baselineSeq: 25,
        frameAgeMs: 30,
        quietMs: 200,
        motionActive: false,
        lastChangeRatio: 0.28,
        driftRatio: 0.22,
        frontmostApp: "CleanShot X",
        frontmostPid: 888,
        frontmostChangedSinceBaseline: true,
        sceneShifted: false,
      },
      expectedApp: "Google Chrome",
      selfActionInFlight: false,
      msSinceSelfActionEnded: 2000,
    }),
  ).toBeNull();

  scheduler.disposeWhenIdle();
  });
});


test("settled thought-speech-action rhythm blocks mid-stream desktop jump-ahead, bridges post-dispatch IPC gaps, and confirms quiet settle before acting", async () => {
  // 1. Live Voice Mode never stream-executes visible desktop actions mid-SSE before speech settles
  for (const name of [
    "mouse_click",
    "mouse_move",
    "mouse_drag",
    "mouse_scroll",
    "keyboard_hotkey",
    "keyboard_type",
    "open_app",
    "open_url",
    "annotate_screen",
    "screen_sweep_sample",
  ]) {
    expect(
      canStreamExecuteVoiceTool({
        toolCall: { name, arguments: {} },
        sawReadOnlyInStream: false,
        hasLiveTurnSteers: false,
        requiresConfirmation: false,
      }),
    ).toBe(false);
  }
  expect(
    canStreamExecuteVoiceTool({
      toolCall: { name: "memory_save", arguments: { content: "note" } },
      sawReadOnlyInStream: false,
      hasLiveTurnSteers: false,
      requiresConfirmation: false,
    }),
  ).toBe(true);

  // 2. Default `speak_first` gates page flips, clicks, typing, and prior-beat overlap behind `wait_idle`
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "keyboard_hotkey", arguments: { keys: ["right"] } }],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
    }),
  ).toBe("wait_idle");
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "mouse_click", arguments: { x: 500, y: 500 } }],
      hasEnqueuedSpeechInThisStep: false,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
    }),
  ).toBe("wait_idle");
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "annotate_screen", arguments: { x: 400, y: 300 } }],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: true,
    }),
  ).toBe("wait_idle");

  // 3. `LiveSpeechBeatScheduler.hasPendingWork()` stays true during post-dispatch IPC hold window
  // until audio telemetry confirms synthesis/playback started
  const holdScheduler = new LiveSpeechBeatScheduler({
    turnGen: 950,
    inFlightHoldMs: 220,
    telemetryProbe: () => ({ speaking: false, ttsInFlight: false, bufferedMs: 0 }),
    dispatchSink: async () => true,
  });
  holdScheduler.enqueue({
    turnGen: 950,
    beatId: 1,
    clause: "先说完这一句再翻页。",
    voice: "Vivian",
    instruct: "",
    droppable: false,
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(holdScheduler.getPendingCount()).toBe(0);
  expect(holdScheduler.hasPendingWork()).toBe(true);
  holdScheduler.onAudioTelemetry({ speaking: true, ttsInFlight: true, bufferedMs: 1200 });
  expect(holdScheduler.hasPendingWork()).toBe(false);
  holdScheduler.disposeWhenIdle();

  // 4. `waitForLocalSpeechIdle` resists brief inter-clause silence flickers via `settleQuietMs`
  // and exits safely on stalled non-advancing telemetry via `stallTimeoutMs`
  let tick = 0;
  // Ticks: busy, busy, 1-tick gap (false), busy again (next clause!), then quiet continuously
  const busyPattern = [true, true, false, true, true, false, false, false, false, false, false];
  const drained = await waitForLocalSpeechIdle(2_000, undefined, {
    minGraceMs: 0,
    settleQuietMs: 100,
    probeBusy: () => {
      const val = busyPattern[Math.min(tick, busyPattern.length - 1)];
      tick += 1;
      return val;
    },
  });
  expect(drained).toBe(true);
  expect(tick).toBeGreaterThanOrEqual(7);

  const stalled = await waitForLocalSpeechIdle(5_000, undefined, {
    minGraceMs: 0,
    settleQuietMs: 0,
    stallTimeoutMs: 1_000,
    probeBusy: () => true,
    probeProgress: () => "stuck:1:1:10:0:1",
  });
  expect(stalled).toBe(false);
});
