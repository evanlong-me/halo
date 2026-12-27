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


test("extracts, formats, and tracks per-session token usage, Gemini call IDs, and new mouse/IME defaults", () => {
  // OpenAI usage (Chat Completions + Responses API shapes)
  expect(
    extractOpenAITokenUsage({
      usage: {
        prompt_tokens: 1200,
        completion_tokens: 340,
        total_tokens: 1540,
        prompt_tokens_details: { cached_tokens: 400 },
      },
    }),
  ).toEqual({ inputTokens: 1200, outputTokens: 340, totalTokens: 1540, cachedTokens: 400 });

  expect(
    extractOpenAITokenUsage({
      usage: { input_tokens: 500, output_tokens: 100 },
    }),
  ).toEqual({ inputTokens: 500, outputTokens: 100, totalTokens: 600, cachedTokens: 0 });

  // Anthropic usage
  expect(
    extractAnthropicTokenUsage({
      usage: {
        input_tokens: 200,
        cache_creation_input_tokens: 100,
        cache_read_input_tokens: 800,
        output_tokens: 150,
      },
    }),
  ).toEqual({ inputTokens: 1100, outputTokens: 150, totalTokens: 1250, cachedTokens: 800 });

  // Gemini usage (including toolUsePromptTokenCount & thoughtsTokenCount)
  expect(
    extractGeminiTokenUsage({
      usageMetadata: {
        promptTokenCount: 900,
        candidatesTokenCount: 120,
        thoughtsTokenCount: 80,
        totalTokenCount: 1100,
        cachedContentTokenCount: 300,
      },
    }),
  ).toEqual({ inputTokens: 900, outputTokens: 200, totalTokens: 1100, cachedTokens: 300 });

  expect(
    extractGeminiTokenUsage({
      usageMetadata: {
        promptTokenCount: 1000,
        toolUsePromptTokenCount: 150,
        candidatesTokenCount: 100,
        thoughtsTokenCount: 50,
        totalTokenCount: 1100, // proxy underreported total excluding tool/thoughts
        cachedContentTokenCount: 400,
      },
    }),
  ).toEqual({ inputTokens: 1150, outputTokens: 150, totalTokens: 1300, cachedTokens: 400 });

  // OpenAI-compatible proxy that excludes cached_tokens from prompt_tokens
  expect(
    extractOpenAITokenUsage({
      usage: {
        prompt_tokens: 600,
        completion_tokens: 100,
        total_tokens: 1100,
        prompt_tokens_details: { cached_tokens: 400 },
      },
    }),
  ).toEqual({ inputTokens: 1000, outputTokens: 100, totalTokens: 1100, cachedTokens: 400 });

  // Streaming usage merge preserves max fields across chunks
  expect(
    mergeStreamTokenUsage(
      { inputTokens: 900, outputTokens: 40, totalTokens: 940, cachedTokens: 300 },
      { inputTokens: 900, outputTokens: 120, totalTokens: 1020, cachedTokens: 0 },
    ),
  ).toEqual({ inputTokens: 900, outputTokens: 120, totalTokens: 1020, cachedTokens: 300 });

  // Additive token breakdown ensures uncached + cached + output === total
  const bd = computeTokenBreakdown({
    inputTokens: 882_000,
    outputTokens: 26_100,
    totalTokens: 908_100,
    cachedTokens: 405_000,
    calls: 12,
    estimated: false,
  });
  expect(bd.uncachedInputTokens).toBe(477_000);
  expect(bd.cachedTokens).toBe(405_000);
  expect(bd.outputTokens).toBe(26_100);
  expect(bd.uncachedInputTokens + bd.cachedTokens + bd.outputTokens).toBe(908_100);
  expect(bd.cacheHitPercent).toBe(46);

  expect(extractOpenAITokenUsage({})).toBeUndefined();

  // Formatters
  expect(formatTokenCount(0)).toBe("0");
  expect(formatTokenCount(420)).toBe("420");
  expect(formatTokenCount(1250)).toBe("1.3k");
  expect(formatTokenCount(12000)).toBe("12k");
  expect(formatTokenCount(150000)).toBe("150k");
  expect(formatTokenCount(999600)).toBe("1M");
  expect(formatTokenCount(1250000)).toBe("1.25M");

  expect(formatDurationMs(450)).toBe("450ms");
  expect(formatDurationMs(2400)).toBe("2.4s");
  expect(formatDurationMs(15000)).toBe("15s");
  expect(formatDurationMs(75000)).toBe("1m15s");

  // Gemini functionResponse preserves matching geminiCallId
  const gemWithId = formatGeminiContents([
    { role: "user", text: "截图" },
    {
      role: "assistant",
      text: "",
      toolCalls: [{ id: "local_1", geminiCallId: "gem_call_42", name: "capture_screen", arguments: {} }],
    },
    { role: "tool", toolCallId: "local_1", toolName: "capture_screen", content: '{"ok":true}' },
  ]);
  const modelPart = (gemWithId[1].parts as Array<Record<string, unknown>>)[0];
  const respPart = (gemWithId[2].parts as Array<Record<string, unknown>>)[0];
  expect((modelPart.functionCall as Record<string, unknown>).id).toBe("gem_call_42");
  expect((respPart.functionResponse as Record<string, unknown>).id).toBe("gem_call_42");

  // New defaults & expanded mouse tool schema
  expect(settings().mouseSpeed).toBe("fast");
  expect(settings().keyboardUseActiveIme).toBe(true);
  const tools = getToolsForMode(true);
  const clickProps = (tools.find((t) => t.name === "mouse_click")?.parameters.properties ??
    {}) as Record<string, Record<string, unknown>>;
  expect(clickProps.button?.enum).toContain("middle");
  expect(Boolean(clickProps.modifiers)).toBe(true);
  const dragProps = (tools.find((t) => t.name === "mouse_drag")?.parameters.properties ??
    {}) as Record<string, Record<string, unknown>>;
  expect(dragProps.button?.enum).toContain("right");
  expect(Boolean(dragProps.modifiers)).toBe(true);

  // Per-session aggregation, local-model exclusion & reset
  expect(isLocalBaseUrl("http://127.0.0.1:11434/v1")).toBe(true);
  expect(isLocalBaseUrl("http://localhost:1234/v1")).toBe(true);
  expect(isLocalBaseUrl("http://[::1]:8080/v1")).toBe(true);
  expect(isLocalBaseUrl("http://mac-studio.local:11434/v1")).toBe(true);
  expect(isLocalBaseUrl("http://192.168.1.42:8000/v1")).toBe(true);
  expect(isLocalBaseUrl("https://api.openai.com/v1")).toBe(false);
  expect(isLocalBaseUrl("https://dashscope.aliyuncs.com/compatible-mode/v1")).toBe(false);
  expect(isLocalBaseUrl("https://openrouter.ai/api/v1")).toBe(false);

  expect(isLocalModelName("qwen3:8b")).toBe(true);
  expect(isLocalModelName("llama3.2:latest")).toBe(true);
  expect(isLocalModelName("ollama/qwen2.5-vl")).toBe(true);
  expect(isLocalModelName("mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit")).toBe(true);
  expect(isLocalModelName("Qwen3-0.6B-Q4_K_M.gguf")).toBe(true);
  expect(isLocalModelName("system_one")).toBe(true);
  expect(isLocalModelName("qwen3.6-plus")).toBe(false);
  expect(isLocalModelName("deepseek-v4")).toBe(false);
  expect(isLocalModelName("gpt-6.2-sol")).toBe(false);
  expect(isLocalModelName("openai/gpt-4o:free")).toBe(false);

  expect(
    isLocalModelEndpoint({
      providerId: "custom",
      baseUrl: "",
      defaultBaseUrl: "http://127.0.0.1:11434/v1",
      model: "my-local-model",
    }),
  ).toBe(true);
  expect(
    isLocalModelEndpoint({
      providerId: "custom",
      baseUrl: "https://openrouter.ai/api/v1",
      defaultBaseUrl: "http://127.0.0.1:11434/v1",
      model: "openai/gpt-4o:free",
    }),
  ).toBe(false);

  const baseline = getTotalHistoryTokens();
  const s = createAgent("测试 Token 统计会话", "control");
  try {
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 1000, outputTokens: 250, totalTokens: 1250, cachedTokens: 200 },
      "gpt-6.2-sol",
    );
    // Local model calls (tagged local, local endpoint, or Ollama/local weight name) MUST be excluded
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 9000, outputTokens: 1000, totalTokens: 10000, cachedTokens: 0, local: true },
      "gpt-6.2-sol",
    );
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 4000, outputTokens: 500, totalTokens: 4500, cachedTokens: 0 },
      "my-local-bg",
      { baseUrl: "http://127.0.0.1:11434/v1", providerId: "custom", isBackground: true },
    );
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 2000, outputTokens: 300, totalTokens: 2300, cachedTokens: 0 },
      "qwen3:8b",
      { isBackground: true },
    );
    // Cloud background call adds tokens while preserving the primary cloud model name
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 500, outputTokens: 150, totalTokens: 650, cachedTokens: 0, estimated: true },
      "gpt-6-luna",
      { isBackground: true },
    );
    setSessionDuration(s.id, 3200);
    const updated = agents().find((a) => a.id === s.id);
    expect(updated?.tokenUsage).toEqual({
      inputTokens: 1500,
      outputTokens: 400,
      totalTokens: 1900,
      cachedTokens: 200,
      calls: 2,
      estimated: true,
      model: "gpt-6.2-sol",
    });
    expect(updated?.lastDurationMs).toBe(3200);
    expect(getTotalHistoryTokens()).toBe(baseline + 1900);

    resetSessionTokenUsage(s.id);
    const reset = agents().find((a) => a.id === s.id);
    expect(reset?.tokenUsage).toBeUndefined();
    expect(reset?.lastDurationMs).toBeUndefined();
  } finally {
    deleteAgent(s.id);
    closeActiveAgent();
  }
});


test("single continuous conversation never resets on trajectory operations & local matcher reuses similar trajectories", async () => {
  const { Storage } = await import("nsh");
  const {
    backToAgentsHome,
    getContinuousConversationSnapshot,
    loadContinuousConversation,
    removeAllAgents,
    resetFlowStateForTests,
    resetWorkingContext,
  } = await import("../../src/agent/runtime");
  const {
    buildTrajectoryHintSection,
    matchReusableTrajectories,
  } = await import("../../src/agent/memory/sessions");

  // 1. Hydrating single continuous conversation from Storage restores messages + rolling summary
  //    and trajectory lifecycle actions (Home / Delete All / soft reset) NEVER wipe conversation memory.
  resetFlowStateForTests();
  const prevStored = await Storage.getItem("halo.conversation.v1").catch(() => null);
  try {
    await Storage.setItem(
      "halo.conversation.v1",
      JSON.stringify({
        version: 1,
        updatedAt: Date.now(),
        memorySummary: "刚才一起排查了 Cloudflare Workers 的配置。",
        compactedCount: 4,
        messages: [
          { role: "user", text: "[14:20 · Cursor] User says (voice): 帮我看下这个报错" },
          { role: "assistant", text: "这是一个类型不匹配报错，需要把返回值改成 string。" },
        ],
      }),
    );
    await loadContinuousConversation();
    const loaded = getContinuousConversationSnapshot();
    expect(loaded.messageCount).toBe(2);
    expect(loaded.memorySummary).toContain("Cloudflare Workers");
    expect(loaded.compactedCount).toBe(4);

    // Navigating Home, deleting trajectory cards, or resetting active run must NEVER wipe the single conversation
    backToAgentsHome();
    removeAllAgents();
    resetWorkingContext({ silent: true });
    const afterOps = getContinuousConversationSnapshot();
    expect(afterOps.messageCount).toBe(2);
    expect(afterOps.memorySummary).toContain("Cloudflare Workers");
  } finally {
    if (prevStored != null) {
      await Storage.setItem("halo.conversation.v1", prevStored).catch(() => undefined);
    } else {
      await Storage.removeItem("halo.conversation.v1").catch(() => undefined);
    }
    resetFlowStateForTests();
  }

  // 2. Zero-latency local trajectory matcher retrieves similar proven multi-step workflows
  //    without hardcoded coordinates and ignores unrelated queries or trivial 1-step items.
  const now = Date.now();
  const sampleTrajectories: import("../../src/agent/memory/sessions").AgentSession[] = [
    {
      id: "traj_wechat_msg",
      title: "打开微信给张三发早安",
      prompt: "打开微信给张三发早安",
      mode: "control",
      actionKind: "desktop",
      createdAt: now - 3600_000,
      updatedAt: now - 3600_000,
      stepCount: 4,
      replayCount: 2,
      lastOutcome: "已发送消息",
      recordedSteps: [
        { id: "1", kind: "open", label: "打开微信", tool: "open_app", args: { app: "WeChat" }, app: "WeChat", timestamp: now },
        { id: "2", kind: "click", label: "点击搜索框", tool: "mouse_click", args: {}, logicalX: 120, logicalY: 80, app: "WeChat", timestamp: now },
        { id: "3", kind: "type", label: "输入联系人名字", tool: "keyboard_type", args: { text: "张三", press_enter: true }, app: "WeChat", timestamp: now },
        { id: "4", kind: "type", label: "输入消息并发送", tool: "keyboard_type", args: { text: "早安", press_enter: true }, app: "WeChat", timestamp: now },
      ],
    },
    {
      id: "traj_screenshots",
      title: "整理桌面上的截屏文件",
      prompt: "帮我整理桌面上的截屏文件放到文件夹里",
      mode: "control",
      actionKind: "desktop",
      createdAt: now - 7200_000,
      updatedAt: now - 7200_000,
      stepCount: 3,
      lastOutcome: "已整理 12 张截屏",
      recordedSteps: [
        { id: "1", kind: "open", label: "打开访达桌面", tool: "open_app", args: { app: "Finder" }, app: "Finder", timestamp: now },
        { id: "2", kind: "hotkey", label: "新建截屏文件夹", tool: "keyboard_hotkey", args: { keys: ["command", "shift", "n"] }, app: "Finder", timestamp: now },
        { id: "3", kind: "drag", label: "拖入截屏文件", tool: "mouse_drag", args: {}, app: "Finder", timestamp: now },
      ],
    },
    {
      id: "traj_single_step",
      title: "打开计算器",
      prompt: "打开计算器",
      mode: "control",
      actionKind: "desktop",
      createdAt: now - 1000,
      updatedAt: now - 1000,
      stepCount: 1,
      lastOutcome: "已打开",
      recordedSteps: [
        { id: "1", kind: "open", label: "打开计算器", tool: "open_app", args: { app: "Calculator" }, app: "Calculator", timestamp: now },
      ],
    },
  ];

  const wechatMatches = matchReusableTrajectories("帮我打开微信给李四发消息", sampleTrajectories, {
    currentApp: "WeChat",
  });
  expect(wechatMatches.length).toBeGreaterThanOrEqual(1);
  expect(wechatMatches[0].session.id).toBe("traj_wechat_msg");

  const hint = buildTrajectoryHintSection(wechatMatches);
  expect(hint).toContain("Reusable Past Action Trajectories");
  expect(hint).toContain("打开微信给张三发早安");
  expect(hint).toContain("点击搜索框");
  expect(hint).not.toContain("120");

  // Unrelated question returns ZERO matches (no prompt bloat)
  expect(matchReusableTrajectories("今天北京天气怎么样", sampleTrajectories)).toEqual([]);
  // Trivial 1-step item is skipped
  expect(matchReusableTrajectories("打开计算器", sampleTrajectories)).toEqual([]);
});
