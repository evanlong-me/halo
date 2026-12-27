import "../helpers/test-utils";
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


test("buildLiveCursorPayload always tracks the real macOS system cursor across all live phases", () => {
  // Real macOS cursor mode: companion HUD ALWAYS follows the real system pointer (no simulated cursor!)
  const speaking = buildLiveCursorPayload("speaking");
  expect(speaking.cmd).toBe("mode");
  expect(speaking.mode).toBe("live");
  expect(speaking.level).toBeUndefined();
  expect(speaking.follow).toBe(true);
  expect(speaking.forceFollow).toBe(true);
  expect(speaking.label).toBe("正在说话…");

  // All in-progress live phases use minimalist text-only `live` mode with trailing `…` for animated three dots
  for (const phase of ["connecting", "listening", "hearing", "transcribing", "ptt_hold", "thinking", "speaking"] as const) {
    const p = buildLiveCursorPayload(phase);
    expect(p.cmd).toBe("mode");
    expect(p.mode).toBe("live");
    expect(p.level).toBeUndefined();
    expect(p.follow).toBe(true);
    expect(p.forceFollow).toBe(true);
    expect(p.label?.endsWith("…")).toBe(true);
  }

  // Muted state is static (no trailing `…`, no redundant glyph or audio level)
  const muted = buildLiveCursorPayload("muted");
  expect(muted.cmd).toBe("mode");
  expect(muted.mode).toBe("live");
  expect(muted.level).toBeUndefined();
  expect(muted.follow).toBe(true);
  expect(muted.forceFollow).toBe(true);
  expect(muted.label).toBe("通话已静音");

  // Even when keepDetached is passed, real-mouse HUD never spawns a detached fake cursor
  const midMouseThinking = buildLiveCursorPayload("thinking", { keepDetached: true });
  expect(midMouseThinking.follow).toBe(true);
  expect(midMouseThinking.forceFollow).toBe(true);

  // PTT standby hides cleanly
  expect(buildLiveCursorPayload("ptt_standby")).toEqual({ cmd: "hide" });
});


test("Unified cursor status coordinator keeps display strictly single-line compact, syncs background silent tasks, and shows +N badge on concurrency", () => {
  expect(sanitizeSingleLineCursorLabel("第一行\n第二行\t  第三行")).toBe("第一行 第二行 第三行");
  expect(sanitizeSingleLineCursorLabel("这是一个非常非常非常非常非常长的鼠标状态文案测试超过二十四个字符").length).toBeLessThanOrEqual(24);

  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });

  try {
    // 1. Passive realtime listening alone -> clean single-line, no badge, forceFollow
    setCursorActivity({
      id: "live_voice",
      label: "实时聆听中…",
      mode: "live",
      priority: CURSOR_PRIORITY.PASSIVE_LIVE,
      isWork: false,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      label: "实时聆听中…",
      badge: "",
      forceFollow: true,
    });

    // 2. Background silent task starts while listening -> surfaces silent task cleanly without bogus +1 for passive listening
    setCursorActivity({
      id: "bg_evolution",
      label: "后台整理记忆…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      label: "后台整理记忆…",
      badge: "",
      forceFollow: true,
    });

    // 3. Second concurrent background silent task starts -> single-line + `+1` badge!
    setCursorActivity({
      id: "bg_updater",
      label: "后台下载更新 45%",
      mode: "spinner",
      priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      badge: "+1",
      forceFollow: true,
    });

    // 4. Foreground task + concurrent silent tasks -> follows real macOS pointer with `+2` badge
    setCursorActivity({
      id: "fg_task",
      label: "执行命令…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
      keepDetached: true,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      follow: true,
      forceFollow: true,
      label: "执行命令…",
      badge: "+2",
    });

    // 5. Normal voice interruption (side-channel reply) while detached task + silent tasks run -> primary voice + `+3`
    setCursorActivity({
      id: "rt_side_reply",
      label: "正在说话…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      label: "正在说话…",
      badge: "+3",
    });

    // 6. Clearing all slots cleanly emits `hide`
    clearCursorActivity("rt_side_reply");
    clearCursorActivity("fg_task");
    clearCursorActivity("bg_updater");
    clearCursorActivity("bg_evolution");
    clearCursorActivity("live_voice");
    expect(dispatched.at(-1)).toEqual({ cmd: "hide" });

    // 7. Pure reducer sanity check for 3 parallel read-only tools -> single line + `+2`
    const snap = formatCompactCursorSnapshot([
      {
        id: "tool:1",
        label: "搜索网页中…",
        mode: "spinner",
        priority: CURSOR_PRIORITY.FOREGROUND_TASK,
        keepDetached: true,
        isWork: true,
        resumeFromLast: false,
        updatedAt: 3,
      },
      {
        id: "tool:2",
        label: "读取网页中…",
        mode: "spinner",
        priority: CURSOR_PRIORITY.FOREGROUND_TASK,
        keepDetached: true,
        isWork: true,
        resumeFromLast: false,
        updatedAt: 2,
      },
      {
        id: "tool:3",
        label: "查阅知识库…",
        mode: "spinner",
        priority: CURSOR_PRIORITY.FOREGROUND_TASK,
        keepDetached: true,
        isWork: true,
        resumeFromLast: false,
        updatedAt: 1,
      },
    ]);
    expect(snap.label).toBe("搜索网页中…");
    expect(snap.badge).toBe("+2");
    expect(snap.activeWorkCount).toBe(3);
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});


test("beginSpatialCursorAction blocks mid-gesture forceFollow hijacks, avoids phantom +1 badge, and cleanly syncs post-action label", () => {
  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });

  try {
    // Active foreground task running before a spatial drag/scroll
    setCursorActivity({
      id: "fg_task",
      label: "整理窗口中…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
      keepDetached: true,
      isWork: true,
    });
    const beforeCount = dispatched.length;

    // Starting a native spatial action reserves SPATIAL_ACTION without firing a redundant pre-action IPC
    const token = beginSpatialCursorAction("拖拽");
    expect(dispatched.length).toBe(beforeCount);

    // Concurrent live voice update (priority 92) arrives mid-drag:
    // MUST preserve primary spatial label, keep tracking real cursor (`follow: true`), and avoid phantom +1 badge!
    setCursorActivity({
      id: "live_voice",
      label: "听你说…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: false,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      mode: "pointer",
      follow: true,
      forceFollow: true,
      label: "拖拽",
      badge: "",
    });

    // A genuine concurrent background task starts mid-drag -> badge accurately updates to "+1"
    setCursorActivity({
      id: "bg_evolution",
      label: "后台整理记忆…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      follow: true,
      forceFollow: true,
      label: "拖拽",
      badge: "+1",
    });

    // Ending the spatial action immediately invalidates cache and flushes the next active state cleanly (zero stale "拖拽")
    endSpatialCursorAction(token);
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      mode: "waveform",
      label: "听你说…",
      badge: "+2",
    });
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});


test("spatial mouse & annotate tools require explicit coordinate_space and buildGuiTraceEntry captures full observability fields", () => {
  const liveTools = getToolsForMode(true, { liveScreenShare: true });
  for (const name of ["mouse_click", "mouse_move", "mouse_drag", "mouse_scroll", "annotate_screen"]) {
    const spec = liveTools.find((t) => t.name === name);
    expect(spec).toBeDefined();
    expect(spec?.parameters.required).toContain("coordinate_space");
  }

  const trace = buildGuiTraceEntry({
    mode: "live",
    turnId: 7,
    step: 1,
    ok: true,
    tool: "mouse_click",
    label: "播放",
    requestedSpace: "normalized",
    rawCoords: [500, 920],
    resolvedCoords: [756, 903],
    axSnapped: false,
    windowApp: "Music",
    windowWasInactive: true,
    activatedBeforeClick: true,
    hitRole: "AXButton",
    hitTitle: "播放",
    hitValue: "0",
    frameSource: "scstream_fresh",
    frameAgeMs: 18,
    captureMs: 22,
    screenChanged: true,
    roiChanged: true,
  });
  expect(trace.ts).toBeTruthy();
  expect(trace.frameSource).toBe("scstream_fresh");
  expect(trace.screenChanged).toBe(true);
  expect(trace.activatedBeforeClick).toBe(true);
});


test("Real macOS cursor companion HUD tracks speaking/listening seamlessly and exposes wait_for_speech pacing", () => {
  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });

  try {
    expect(isSpatialCursorDwellActive()).toBe(false);
    const token = beginSpatialCursorAction("悬停进度条");
    expect(isSpatialCursorDwellActive()).toBe(true);
    endSpatialCursorAction(token);
    expect(isSpatialCursorDwellActive()).toBe(true);

    // Transitioning to speaking or listening always follows the real macOS pointer cleanly (no simulated cursor)
    setCursorActivity({
      id: "live_voice",
      label: "正在说话…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      mode: "waveform",
      follow: true,
      forceFollow: true,
      label: "正在说话…",
    });

    // Explicitly releasing spatial dwell keeps HUD synchronized cleanly
    releaseSpatialCursorDwell({ force: true });
    expect(isSpatialCursorDwellActive()).toBe(false);
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      follow: true,
      forceFollow: true,
      label: "正在说话…",
    });
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});


test("atomic cursor batch teardown emits a single hide with zero stale mode flashes", () => {
  resetCursorCoordinatorForTests();
  const dispatched: Array<{ cmd: string; label?: string }> = [];
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push({ cmd: payload.cmd, label: payload.label });
  });

  try {
    // Simulate Halo self-closing via `end_voice_session` while live_voice + fg_task + dwell are active
    setCursorActivity({
      id: "live_voice",
      label: "思考中…",
      mode: "live",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
    });
    setCursorActivity({
      id: "fg_task",
      label: "结束实时对话…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
    });
    retainSpatialCursorDwell();
    dispatched.length = 0;

    batchCursorUpdates(
      () => {
        clearCursorActivity("live_voice", { force: true });
        clearCursorActivity("fg_task");
        clearCursorActivitiesByPrefix("tool:");
        releaseSpatialCursorDwell({ force: true });
      },
      { force: true },
    );

    expect(dispatched).toEqual([{ cmd: "hide", label: undefined }]);
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});


test("serialized native cursor transport strictly orders hide after in-flight mode and coalesces stale modes", async () => {
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests(null);

  const started: Array<{ cmd: string; label?: string }> = [];
  const completed: Array<{ cmd: string; label?: string }> = [];
  let releaseFirst!: () => void;
  let firstCall = true;

  setNativeCursorTransportForTests(async (payload) => {
    const entry = { cmd: payload.cmd, label: payload.label };
    started.push(entry);
    if (firstCall) {
      firstCall = false;
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
    }
    completed.push(entry);
  });

  try {
    // 1. First mode IPC enters transport and stays in flight
    setCursorActivity({
      id: "live_voice",
      label: "思考中…",
      mode: "live",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
    });
    // 2. While first IPC is still in flight, an intermediate mode update and then hide arrive
    setCursorActivity({
      id: "fg_task",
      label: "结束实时对话…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
    });
    clearCursorActivity("fg_task");
    clearCursorActivity("live_voice", { force: true });

    // Hide must NOT start concurrently before the first in-flight IPC settles
    expect(started).toEqual([{ cmd: "mode", label: "思考中…" }]);

    releaseFirst();
    await new Promise((r) => setTimeout(r, 20));

    // Stale intermediate mode updates coalesced directly into hide, arriving strictly AFTER mode
    expect(completed).toEqual([
      { cmd: "mode", label: "思考中…" },
      { cmd: "hide", label: undefined },
    ]);
  } finally {
    setNativeCursorTransportForTests(null);
    resetCursorCoordinatorForTests();
  }
});


test("StreamingActionQueue executes multi-step streamed commands sequentially without deferral barriers and cancels cleanly on explicit abort", async () => {
  const guard = new InputGuard();
  guard.reset(1000);
  guard.recordLlmRtt(480);

  const executedOrder: string[] = [];
  const queue = new StreamingActionQueue<string>({
    executor: async (tc) => {
      await new Promise((r) => setTimeout(r, 8));
      executedOrder.push(tc.id);
      return `ok:${tc.name}`;
    },
  });

  // Enqueue 3 streamed actions sequentially while draining concurrently (zero deferral barriers)
  expect(
    queue.enqueueFromStream({ id: "a1", name: "mouse_click", arguments: { x: 100, y: 200 } }),
  ).toBe(true);
  expect(
    queue.enqueueFromStream({ id: "a2", name: "keyboard_type", arguments: { text: "halo" } }),
  ).toBe(true);
  expect(
    queue.enqueueFromStream({ id: "a3", name: "keyboard_hotkey", arguments: { keys: ["return"] } }),
  ).toBe(true);

  const [r1, r2, r3] = await Promise.all([
    queue.getPromise("a1")!,
    queue.getPromise("a2")!,
    queue.getPromise("a3")!,
  ]);
  expect(executedOrder).toEqual(["a1", "a2", "a3"]);
  expect(r1.status).toBe("executed");
  expect(r2.status).toBe("executed");
  expect(r3.status).toBe("executed");
  expect(r1.timing.executionMs).toBeGreaterThanOrEqual(5);

  guard.recordConfirmedCommand({
    id: "a1",
    tool: "mouse_click",
    summary: "点击搜索框",
    ok: true,
    readyToStartMs: r1.timing.readyToStartMs,
    executionMs: r1.timing.executionMs,
  });
  guard.annotateLatestScreenChange(true);
  const temporal = guard.formatTemporalContext({
    frontmostApp: "Safari",
    frontmostWindow: "GitHub",
    cursorX: 412,
    cursorY: 228,
    frameAgeMs: 14,
    frameSource: "scstream_live",
  });
  expect(temporal).toContain("RTT: 480ms");
  expect(temporal).toContain("FrameAge: 14ms");
  expect(temporal).toContain("Confirmed commands:");
  expect(temporal).toContain("changed=true");

  // Explicit abort cancels remaining queued actions immediately
  const ac = new AbortController();
  const q2 = new StreamingActionQueue<string>({
    signal: ac.signal,
    executor: async (tc) => {
      if (tc.id === "t1") {
        ac.abort("user_stop");
      }
      return `done:${tc.id}`;
    },
  });
  q2.enqueueFromStream({ id: "t1", name: "mouse_click", arguments: { x: 10, y: 10 } });
  q2.enqueueFromStream({ id: "t2", name: "keyboard_type", arguments: { text: "abc" } });
  const [tr1, tr2] = await Promise.all([q2.getPromise("t1")!, q2.getPromise("t2")!]);
  expect(tr1.status).toBe("executed");
  expect(tr2.status).toBe("cancelled");
});


test("mouse_sketch parses structured & shorthand curved strokes and flows alongside narration", () => {
  const parsed = parseSketchStrokesArg([
    {
      points: [
        { x: 320, y: 410 },
        { x: 380, y: 310, pause_ms: 120 },
        { x: 490, y: 340 },
      ],
    },
    [
      [490, 340],
      [560, 420, 90],
    ],
  ]);
  expect(parsed.length).toBe(2);
  expect(parsed[0].length).toBe(3);
  expect(parsed[0][1].pauseMs).toBe(120);
  expect(parsed[1].length).toBe(2);
  expect(parsed[1][1].pauseMs).toBe(90);

  expect(isGuiStateMutationTool("mouse_sketch")).toBe(true);
  expect(isVisibleDesktopActionTool("mouse_sketch")).toBe(true);
  expect(TRAJECTORY_TOOLS.has("mouse_sketch")).toBe(true);

  // Pure mouse_sketch beat flows concurrently with its own narration ("边画边说、边画边想")
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "mouse_sketch", arguments: { strokes: [] } }],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: false,
    }),
  ).toBe("wait_audio_start_or_backlog");

  // Still waits for prior beat's unfinished speech or mixed click+sketch turns
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "mouse_sketch", arguments: { strokes: [] } }],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: true,
    }),
  ).toBe("wait_idle");
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [
        { name: "mouse_click", arguments: { x: 200, y: 200 } },
        { name: "mouse_sketch", arguments: { strokes: [] } },
      ],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: false,
    }),
  ).toBe("wait_idle");
});


test("HandMotorBus dual-slot soft-lift, 4D brush pressure parsing, and Always-On Look-While-Acting visual anomaly detection", async () => {
  // 1. 4D per-stroke weight and per-waypoint pressure parsing
  const detailed = parseSketchStrokesDetailedArg([
    {
      weight: "light",
      points: [
        { x: 200, y: 300, pressure: 0.22 },
        { x: 350, y: 260, pause_ms: 90, pressure: 0.35 },
      ],
    },
    {
      weight: "heavy",
      points: [
        { x: 350, y: 260, pressure: 0.92 },
        { x: 520, y: 340, pressure: 0.85 },
      ],
    },
  ]);
  expect(detailed.length).toBe(2);
  expect(detailed[0].weight).toBe("light");
  expect(detailed[0].points[0].pressure).toBe(0.22);
  expect(detailed[1].weight).toBe("heavy");
  expect(detailed[1].points[0].pressure).toBe(0.92);
  expect(isSoftLiftCapableTool("mouse_sketch")).toBe(true);
  expect(isSoftLiftCapableTool("mouse_click")).toBe(false);

  // 2. Always-On Sight (`evaluateMidActionVisualAnomaly`): normal local strokes do NOT false-alarm,
  //    while unexpected focus steal or massive scene jump fires immediately MID-ACTION!
  const normalDrawPulse = {
    running: true,
    seq: 40,
    baselineSeq: 38,
    frameAgeMs: 40,
    quietMs: 80,
    motionActive: true,
    lastChangeRatio: 0.12,
    driftRatio: 0.14,
    frontmostApp: "Google Chrome",
    frontmostPid: 100,
    frontmostChangedSinceBaseline: false,
    sceneShifted: false,
  };
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: normalDrawPulse,
      expectedApp: "Google Chrome",
      activeToolName: "mouse_sketch",
    }),
  ).toBeNull();

  const focusStealPulse = {
    ...normalDrawPulse,
    seq: 41,
    frontmostApp: "System Settings",
    frontmostChangedSinceBaseline: true,
  };
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: focusStealPulse,
      expectedApp: "Google Chrome",
      activeToolName: "mouse_sketch",
    })?.kind,
  ).toBe("mid_action_focus_steal");

  // Intentional app launcher (`open_app`) does NOT trigger focus-steal anomaly
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: focusStealPulse,
      expectedApp: "Google Chrome",
      activeToolName: "open_app",
    }),
  ).toBeNull();

  const sceneJumpPulse = {
    ...normalDrawPulse,
    seq: 42,
    driftRatio: 0.62,
    sceneShifted: true,
  };
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: sceneJumpPulse,
      expectedApp: "Google Chrome",
      activeToolName: "mouse_sketch",
    })?.kind,
  ).toBe("mid_action_scene_jump");

  // 3. LiveVisualSyncController + HandMotorBus integration:
  //    While Slot A is actively sketching, a mid-action anomaly triggers graceful soft-lift on Slot A
  //    and silently supersedes stale queued Slot B strokes!
  let softLiftCalls = 0;
  let releaseSlotA!: () => void;
  const handBus = new HandMotorBus({
    softLiftSink: () => {
      softLiftCalls += 1;
    },
  });

  let anomalyCount = 0;
  let currentPulse = normalDrawPulse;
  const visualSync = new LiveVisualSyncController({
    pulseProbe: async () => currentPulse,
    onMidActionAnomaly: (ev) => {
      anomalyCount += 1;
      handBus.supersedeOlderBeats(2, { softLiftActive: true, reason: ev.summary });
    },
  });
  visualSync.onFrameAnchored("Google Chrome", 38);
  visualSync.beginSelfAction("mouse_sketch");

  const slotAPromise = handBus.enqueue({
    id: "stroke_1",
    beatId: 1,
    toolName: "mouse_sketch",
    weight: "heavy",
    softLiftCapable: true,
    interruptible: true,
    execute: () =>
      new Promise<string>((resolve) => {
        releaseSlotA = () => resolve("lifted_cleanly");
      }),
  });
  const slotBPromise = handBus.enqueue({
    id: "stroke_2",
    beatId: 1,
    toolName: "mouse_sketch",
    weight: "light",
    softLiftCapable: true,
    interruptible: true,
    execute: async () => "should_never_run",
  });

  // Normal drawing tick: eyes open, zero false alarms
  await visualSync.tick();
  expect(anomalyCount).toBe(0);
  expect(softLiftCalls).toBe(0);
  expect(handBus.formatTelemetry()).toContain("hand=active(mouse_sketch, weight=heavy");

  // Sudden popup steals focus mid-stroke -> immediate soft-lift + Slot B superseded
  currentPulse = focusStealPulse;
  await visualSync.tick();
  expect(anomalyCount).toBe(1);
  expect(softLiftCalls).toBe(1);

  const slotBRes = await slotBPromise;
  expect(slotBRes.status).toBe("superseded");

  releaseSlotA();
  const slotARes = await slotAPromise;
  expect(slotARes.status).toBe("executed");
  expect(slotARes.softLifted).toBe(true);
  visualSync.endSelfAction({ updatedFrontmostApp: "System Settings" });
  visualSync.stop();
});
