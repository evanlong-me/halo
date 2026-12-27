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


test("rolling context compaction keeps tool pairs intact and detects overflow", () => {
  const msgs: ChatMessage[] = [
    { role: "user", text: "整理桌面文件", images: [{ base64: "AAA", mimeType: "image/jpeg" }] },
    {
      role: "assistant",
      text: "先看一下桌面",
      toolCalls: [{ id: "tc1", name: "run_shell", arguments: { command: "ls ~/Desktop" } }],
    },
    { role: "tool", toolCallId: "tc1", toolName: "run_shell", content: "a".repeat(3000) },
    { role: "user", text: "继续", images: [{ base64: "BBB", mimeType: "image/jpeg" }] },
    {
      role: "assistant",
      text: "截屏确认",
      toolCalls: [{ id: "tc2", name: "capture_screen", arguments: {} }],
    },
    {
      role: "tool",
      toolCallId: "tc2",
      toolName: "capture_screen",
      content: "{}",
      images: [{ base64: "CCC", mimeType: "image/jpeg" }],
    },
    { role: "user", text: "最新一步", images: [{ base64: "DDD", mimeType: "image/jpeg" }] },
    { role: "user", text: "再来一步", images: [{ base64: "EEE", mimeType: "image/jpeg" }] },
  ];

  // Prune keeps prefix immutable below IMAGE_PRUNE_HIGH_WATER (12), and trims aggressively when forced
  const pruned = pruneEphemeralPayloads(msgs);
  const imgCount = pruned.filter(
    (m) => (m.role === "user" || m.role === "tool") && m.images && m.images.length > 0,
  ).length;
  expect(imgCount).toBe(5);
  const aggressivePruned = pruneEphemeralPayloads(msgs, { aggressive: true });
  const aggressiveImgCount = aggressivePruned.filter(
    (m) => (m.role === "user" || m.role === "tool") && m.images && m.images.length > 0,
  ).length;
  expect(aggressiveImgCount).toBe(1);

  // Split never starts on a tool message
  const split = findSafeSplitIndex(msgs, 3);
  expect(split).toBeGreaterThan(0);
  expect(msgs[split].role).not.toBe("tool");

  // Fallback summary + system prompt preserves earlier user intent
  const summary = buildLocalFallbackSummary("", msgs.slice(0, split));
  expect(summary).toContain("整理桌面文件");
  const sys = buildEffectiveSystemPrompt("Base", summary);
  expect(sys).toContain("Rolling Conversation Memory");

  // Overflow error matcher covers major providers
  expect(isContextOverflowError(new Error("This model's maximum context length is 128000 tokens"))).toBe(true);
  expect(isContextOverflowError(new Error("prompt is too long: 205000 tokens > 200000"))).toBe(true);
  expect(isContextOverflowError(new Error("Network timeout"))).toBe(false);
});


test("heals interrupted tool_calls, supports dual/multi-screen coords, long-task planning, and safe HTML parsing", () => {
  // 1. Protocol healing after mid-batch pause / abort
  const broken: ChatMessage[] = [
    { role: "tool", toolCallId: "orphan", toolName: "wait", content: "{}" },
    { role: "user", text: "执行复杂长任务" },
    {
      role: "assistant",
      text: "准备点击两处",
      toolCalls: [
        { id: "c1", name: "mouse_click", arguments: { x: 100, y: 100 } },
        { id: "c2", name: "keyboard_type", arguments: { text: "hi" } },
      ],
    },
    { role: "tool", toolCallId: "c1", toolName: "mouse_click", content: '{"ok":true}' },
    // c2 missing (simulating human-takeover pause right after c1)
  ];
  const healed = sanitizeMessageHistory(broken);
  expect(healed.map((m) => m.role)).toEqual(["user", "assistant", "tool", "tool"]);
  expect((healed[3] as Extract<ChatMessage, { role: "tool" }>).toolCallId).toBe("c2");
  expect((healed[3] as Extract<ChatMessage, { role: "tool" }>).content).toContain("interrupted");

  // 2. Single-user long-task split never breaks tool pairs
  const longChain: ChatMessage[] = [{ role: "user", text: "一句话长任务：先查资料再写文档最后整理桌面" }];
  for (let i = 0; i < 14; i++) {
    longChain.push({
      role: "assistant",
      text: `步骤 ${i + 1}`,
      toolCalls: [{ id: `t_${i}`, name: "run_shell", arguments: { command: `echo ${i}` } }],
    });
    longChain.push({ role: "tool", toolCallId: `t_${i}`, toolName: "run_shell", content: `out_${i}` });
  }
  const splitIdx = findSafeSplitIndex(longChain, 8);
  expect(splitIdx).toBeGreaterThan(0);
  expect(longChain[splitIdx].role).toBe("assistant");
  expect(longChain[splitIdx - 1].role).toBe("tool");

  // 3. Plan & original goal are anchored into effective system prompt; update_plan is non-trajectory
  const planPrompt = buildEffectiveSystemPrompt("Base", "已有记忆", {
    originalGoal: "整理桌面并总结发票写进备忘录",
    plan: [
      { title: "整理桌面截图", status: "done" },
      { title: "识别发票金额", status: "in_progress" },
      { title: "写入备忘录", status: "pending" },
    ],
  });
  expect(planPrompt).toContain("Original User Request");
  expect(planPrompt).toContain("整理桌面并总结发票写进备忘录");
  expect(planPrompt).toContain("1. [x] 整理桌面截图");
  expect(planPrompt).toContain("2. [>] 识别发票金额");
  expect(formatTaskPlanMarkdown([{ title: "跳过项", status: "skipped" }])).toBe("1. [-] 跳过项");
  expect(getToolsForMode(true).some((t) => t.name === "update_plan")).toBe(true);
  expect(TRAJECTORY_TOOLS.has("update_plan")).toBe(false);

  // 4. Dual-coordinate + multi-monitor resolution
  const screens = [
    {
      screenIndex: 1,
      label: "screen 1",
      isCursorScreen: true,
      base64: "",
      mimeType: "image/jpeg",
      imageWidth: 1280,
      imageHeight: 800,
      logicalOriginX: 0,
      logicalOriginY: 0,
      logicalWidth: 1512,
      logicalHeight: 982,
    },
    {
      screenIndex: 2,
      label: "screen 2",
      isCursorScreen: false,
      base64: "",
      mimeType: "image/jpeg",
      imageWidth: 1280,
      imageHeight: 720,
      logicalOriginX: -1920,
      logicalOriginY: 0,
      logicalWidth: 1920,
      logicalHeight: 1080,
    },
  ];
  // Image pixels on screen 1 -> scaled to 1512x982
  const imgMain = resolveTargetCoords({ x: 640, y: 400, coordinateSpace: "image", screen: 1 }, screens, screens[0]);
  expect(imgMain.logicalX).toBe(756);
  expect(imgMain.logicalY).toBe(491);
  // Image pixels on secondary monitor (negative origin X) -> mapped to screen 2
  const imgSec = resolveTargetCoords({ x: 640, y: 360, coordinateSpace: "image", screen: 2 }, screens, screens[0]);
  expect(imgSec.logicalX).toBe(-960);
  expect(imgSec.logicalY).toBe(540);
  // Logical coordinates from get_ui_tree -> NEVER double-scaled and NEVER clamped on secondary monitor
  const logicalPt = resolveTargetCoords({ x: 1400, y: 900, coordinateSpace: "logical" }, screens, screens[0]);
  expect(logicalPt.logicalX).toBe(1400);
  expect(logicalPt.logicalY).toBe(900);
  const logicalNeg = resolveTargetCoords({ x: -500, y: 300, coordinateSpace: "logical" }, screens, screens[0]);
  expect(logicalNeg.logicalX).toBe(-500);
  expect(logicalNeg.logicalY).toBe(300);

  // Normalized 0..1000 coordinates (immune to Retina & Gemini Live video compression)
  const normMain = resolveTargetCoords(
    { x: 500, y: 500, w: 100, h: 100, coordinateSpace: "normalized", screen: 1 },
    screens,
    screens[0],
  );
  expect(normMain.logicalX).toBe(756);
  expect(normMain.logicalY).toBe(491);
  expect(normMain.logicalW).toBe(151);
  expect(normMain.logicalH).toBe(98);
  const normSec = resolveTargetCoords(
    { x: 500, y: 500, coordinateSpace: "normalized", screen: 2 },
    screens,
    screens[0],
  );
  expect(normSec.logicalX).toBe(-960);
  expect(normSec.logicalY).toBe(540);

  // Gemini functionDeclarations MUST omit `parameters` for empty-property tools (like clipboard_read)
  const geminiDecls = formatGeminiFunctionDeclarations(getToolsForMode(true));
  const clipDecl = geminiDecls.find((d) => d.name === "clipboard_read");
  expect(clipDecl).toBeDefined();
  expect("parameters" in clipDecl!).toBe(false);
  const clickDecl = geminiDecls.find((d) => d.name === "mouse_click");
  expect(Boolean(clickDecl?.parameters)).toBe(true);

  // 5. Spoken summary extraction keeps long markdown deliverables crisp for TTS
  const longReport =
    "## 整理完成\n桌面上 12 张截图已经归档到「最近截图」文件夹，共识别出 3 张发票合计 1280 元并写入备忘录。\n- 发票 1：480 元\n- 发票 2：500 元\n- 发票 3：300 元\n" +
    "补充细节说明。".repeat(25);
  const spoken = extractSpokenSummary(longReport);
  expect(spoken.length).toBeLessThanOrEqual(140);
  expect(spoken).not.toContain("##");
  expect(spoken).toContain("12 张截图");

  // 6. Malformed HTML entity never crashes & DuckDuckGo Lite parser unwraps uddg redirects
  expect(decodeEntities("safe &#99999999; &#xFFFFFFFF; &amp; ok")).toContain("& ok");
  const ddg = parseDuckDuckGoLiteHtml(
    `<a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fhalo.app%2Fdocs">Halo Docs</a><td class="result-snippet">Fast macOS assistant</td>`,
    5,
  );
  expect(ddg.length).toBe(1);
  expect(ddg[0].url).toBe("https://halo.app/docs");
  expect(ddg[0].snippet).toBe("Fast macOS assistant");

  // 7. Smart mouse takeover pause defaults to enabled; unified tools expose desktop + research; dual voice hotkeys configured
  expect(settings().mouseTakeoverGuard).toBe(true);
  expect(settings().pttEnabled).toBe(true);
  expect(settings().pttHotkey.label).toBe(DEFAULT_PTT_HOTKEY.label);
  expect(settings().liveToggleEnabled).toBe(true);
  expect(settings().liveToggleHotkey.label).toBe(DEFAULT_LIVE_TOGGLE_HOTKEY.label);
  const unifiedTools = getToolsForMode(true);
  expect(unifiedTools.some((t) => t.name === "mouse_click")).toBe(true);
  expect(unifiedTools.some((t) => t.name === "update_plan")).toBe(true);
  expect(unifiedTools.some((t) => t.name === "web_search")).toBe(true);
  expect(unifiedTools.some((t) => t.name === "annotate_screen")).toBe(true);
  const noVisionTools = getToolsForMode(false);
  expect(noVisionTools.some((t) => t.name === "capture_screen")).toBe(false);
});


test("sessionless flow parses soft reset intents without false positives", () => {
  // Standalone soft reset utterances (Chinese & English)
  expect(parseSoftResetIntent("算了，重来")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("忘了刚才的。")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("换个话题")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("新对话")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("重新开始！")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("start over.")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("forget that")).toEqual({ isReset: true, remainingPrompt: "" });

  // Prefix reset + immediate new instruction
  expect(parseSoftResetIntent("忘了刚才的，帮我查一下明天北京天气")).toEqual({
    isReset: true,
    remainingPrompt: "帮我查一下明天北京天气",
  });
  expect(parseSoftResetIntent("换个话题，打开微信")).toEqual({
    isReset: true,
    remainingPrompt: "打开微信",
  });
  expect(parseSoftResetIntent("新对话帮我整理桌面截图")).toEqual({
    isReset: true,
    remainingPrompt: "帮我整理桌面截图",
  });
  expect(parseSoftResetIntent("start over, open Safari")).toEqual({
    isReset: true,
    remainingPrompt: "open Safari",
  });

  // Must NOT false-trigger on normal prose mentioning similar words
  expect(parseSoftResetIntent("帮我写一段关于重新开始的文案")).toEqual({
    isReset: false,
    remainingPrompt: "帮我写一段关于重新开始的文案",
  });
  expect(parseSoftResetIntent("搜索新对话交互怎么设计")).toEqual({
    isReset: false,
    remainingPrompt: "搜索新对话交互怎么设计",
  });
  expect(parseSoftResetIntent("算了，帮我发给李四吧")).toEqual({
    isReset: false,
    remainingPrompt: "算了，帮我发给李四吧",
  });
});


test("sessionless task routing slices unrelated tasks while keeping natural follow-ups seamless", () => {
  const t0 = 1_700_000_000_000;

  // 1. No active live context -> always new task
  expect(
    decideTaskRouting({
      prompt: "打开微信",
      hasActiveLiveContext: false,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "Safari",
      nowMs: t0 + 5_000,
    }).action,
  ).toBe("new_task");

  // 2. Paused task -> continues seamlessly
  expect(
    decideTaskRouting({
      prompt: "点左边那个蓝色按钮",
      hasActiveLiveContext: true,
      liveContextStatus: "paused",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "Cursor",
      nowMs: t0 + 300_000,
    }),
  ).toEqual({ action: "continue", reason: "paused_or_running" });

  // 3. Rapid follow-up in same app (10s) -> continues
  expect(
    decideTaskRouting({
      prompt: "找张三发个明天见",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "WeChat",
      currentFrontmostApp: "WeChat",
      nowMs: t0 + 10_000,
    }),
  ).toEqual({ action: "continue", reason: "same_app_recent" });

  // 4. App switched without follow-up cue (30s) -> cleanly slices into new task
  expect(
    decideTaskRouting({
      prompt: "帮我看下这段代码为什么报错",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "Cursor",
      nowMs: t0 + 30_000,
    }),
  ).toEqual({ action: "new_task", reason: "app_switched" });

  // 5. Cross-app explicit follow-up cue within 3 min ("把刚才总结的发给张三") -> continues
  expect(
    decideTaskRouting({
      prompt: "把刚才那个总结发给张三",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "WeChat",
      nowMs: t0 + 120_000,
    }),
  ).toEqual({ action: "continue", reason: "explicit_followup_signal" });

  // 6. Idle timeout (>90s) without explicit follow-up cue -> cleanly slices into new task
  expect(
    decideTaskRouting({
      prompt: "今天有什么科技新闻",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "Safari",
      nowMs: t0 + 110_000,
    }),
  ).toEqual({ action: "new_task", reason: "idle_timeout" });

  // 7. Standalone new task opener in same app after 15s cooldown -> slices into new task
  expect(
    decideTaskRouting({
      prompt: "帮我整理桌面上的截屏文件",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Finder",
      currentFrontmostApp: "Finder",
      nowMs: t0 + 25_000,
    }),
  ).toEqual({ action: "new_task", reason: "standalone_opener" });

  // 8. Explicit forceNewTask -> always new task
  expect(
    decideTaskRouting({
      prompt: "继续",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "Safari",
      nowMs: t0 + 2_000,
      forceNewTask: true,
    }),
  ).toEqual({ action: "new_task", reason: "force_new" });
});


test("working-memory echo decays cleanly, caps at 2 items, and wakes hidden HUD to Home after idle", () => {
  const t0 = 1_700_000_000_000;
  let echoes: WorkingMemoryEcho[] = [];
  echoes = upsertWorkingMemoryEcho(
    echoes,
    {
      sessionId: "s1",
      prompt: "查一下 Cloudflare Workers 免费额度",
      outcome: "每天 10 万次请求",
      app: "Safari",
      completedAt: t0,
    },
    t0,
  );
  echoes = upsertWorkingMemoryEcho(
    echoes,
    {
      sessionId: "s2",
      prompt: "打开 Figma 调整按钮圆角",
      outcome: "已调整为 8px",
      app: "Figma",
      completedAt: t0 + 60_000,
    },
    t0 + 60_000,
  );
  echoes = upsertWorkingMemoryEcho(
    echoes,
    {
      sessionId: "s3",
      prompt: "整理桌面截图",
      outcome: "已移动 12 张截图",
      app: "Finder",
      completedAt: t0 + 120_000,
    },
    t0 + 120_000,
  );

  // Bounded to latest 2 entries
  expect(echoes.map((e) => e.sessionId)).toEqual(["s3", "s2"]);

  // Section includes valid recent echoes and skips excluded current sessionId
  const section = buildWorkingMemoryEchoSection(echoes, t0 + 180_000, "s3");
  expect(section).toContain("Recent Short-Term Working Context");
  expect(section).toContain("Figma");
  expect(section).not.toContain("整理桌面截图");

  // Expired after 10 minutes TTL
  expect(buildWorkingMemoryEchoSection(echoes, t0 + 15 * 60_000)).toBe("");

  // HUD wake-to-Home rules
  expect(
    shouldReturnHomeOnWake({
      activeTab: "main",
      displayedAgentId: "s_old",
      liveContextSessionId: "s_live",
      agentStatus: "idle",
      realtimeLiveActive: false,
      realtimeLiveConnecting: false,
      lastCompletedAt: t0,
      nowMs: t0 + 5_000,
    }),
  ).toBe(true); // read-only inspected older trajectory returns to Home
  expect(
    shouldReturnHomeOnWake({
      activeTab: "main",
      displayedAgentId: "s_live",
      liveContextSessionId: "s_live",
      agentStatus: "idle",
      realtimeLiveActive: false,
      realtimeLiveConnecting: false,
      lastCompletedAt: t0,
      nowMs: t0 + 20_000,
    }),
  ).toBe(false); // just finished 20s ago -> let user inspect result
  expect(
    shouldReturnHomeOnWake({
      activeTab: "main",
      displayedAgentId: "s_live",
      liveContextSessionId: "s_live",
      agentStatus: "idle",
      realtimeLiveActive: false,
      realtimeLiveConnecting: false,
      lastCompletedAt: t0,
      nowMs: t0 + 120_000,
    }),
  ).toBe(true); // stale >90s -> return cleanly to Home
});


test("read-only trajectory inspection does not hijack subsequent startTask execution", async () => {
  resetFlowStateForTests();
  const prevAgents = agents();
  try {
    const oldSession = createAgent("昨天整理的发票任务", "control");
    closeActiveAgent();
    // Simulate read-only inspection of yesterday's trajectory
    openAgent(oldSession.id);

    // Next voice/task command starts a fresh ephemeral execution card, NOT appending onto `oldSession`
    await startTask("查看今天杭州天气");
    const refreshedOld = agents().find((a) => a.id === oldSession.id);
    expect(refreshedOld?.prompt).toBe("昨天整理的发票任务");
    expect(activeAgent()?.id).not.toBe(oldSession.id);
    expect(activeAgent()?.prompt).toBe("查看今天杭州天气");
    // Casual unpromoted run stays ephemeral until substantive desktop steps or deep deliverables occur
    expect(isSessionPersisted(activeAgent()?.id)).toBe(false);
  } finally {
    resetFlowStateForTests();
    closeActiveAgent();
    agents.set(prevAgents);
  }
});


test("lazy action persistence filters casual Q&A while promoting desktop workflows and deep deliverables", () => {
  // 1. Casual quick Q&A -> stays ephemeral (never pollutes Action Trajectories)
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 0,
      usedSubstantiveTool: false,
      usedWebSearch: false,
      planStepCount: 0,
      turnCount: 1,
      outcomeText: "杭州今天多云，18到24度。",
    }),
  ).toBe(false);

  // 2. Desktop GUI workflow -> persisted
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 1,
      usedSubstantiveTool: false,
      usedWebSearch: false,
      planStepCount: 0,
      turnCount: 1,
      outcomeText: "已点击发送。",
    }),
  ).toBe(true);

  // 3. Substantive non-GUI tool (run_shell / web_fetch / mcp / kb_save) -> persisted
  expect(isSubstantiveActionTool("run_shell")).toBe(true);
  expect(isSubstantiveActionTool("web_fetch")).toBe(true);
  expect(isSubstantiveActionTool("mcp__linear__create_issue")).toBe(true);
  expect(isSubstantiveActionTool("capture_screen")).toBe(false);
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 0,
      usedSubstantiveTool: true,
      usedWebSearch: false,
      planStepCount: 0,
      turnCount: 2,
      outcomeText: "已整理 200 个文件。",
    }),
  ).toBe(true);

  // 4. Structured long research report -> persisted
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 0,
      usedSubstantiveTool: false,
      usedWebSearch: true,
      planStepCount: 0,
      turnCount: 2,
      outcomeText:
        "1. 方案 A：零延迟本地分流，覆盖 85% 场景。\n2. 方案 B：短期工作记忆余温兜底，覆盖跨任务指代。\n3. 方案 C：高频流程自动结晶为 SKILL.md，形成完整复用闭环。",
    }),
  ).toBe(true);

  // 5. Ephemeral lifecycle -> stays out of `agents()` until explicitly promoted
  const prevAgents = agents();
  try {
    const draft = createEphemeralAgent("今天杭州天气怎么样", "control");
    expect(ephemeralSession()?.id).toBe(draft.id);
    expect(activeAgent()?.id).toBe(draft.id);
    expect(isSessionPersisted(draft.id)).toBe(false);

    const promoted = promoteEphemeralAgent(draft.id, "deep");
    expect(promoted?.actionKind).toBe("deep");
    expect(ephemeralSession()).toBe(null);
    expect(isSessionPersisted(draft.id)).toBe(true);
  } finally {
    resetFlowStateForTests();
    closeActiveAgent();
    agents.set(prevAgents);
  }

  // 6. Home reusable workflow selector prioritizes replayed workflows and excludes 0-step items
  const picked = selectHomeReusableWorkflows(
    [
      { id: "a", stepCount: 0, replayCount: 5, updatedAt: 500 },
      { id: "b", stepCount: 3, replayCount: 0, updatedAt: 400 },
      { id: "c", stepCount: 2, replayCount: 2, updatedAt: 200 },
      { id: "d", stepCount: 4, replayCount: 1, updatedAt: 300 },
    ],
    2,
  );
  expect(picked.map((x) => x.id)).toEqual(["c", "d"]);
});


test("shouldAutoContinueUnfinishedPlan keeps long tasks running on narrative pauses while respecting user questions", () => {
  const plan = [
    { title: "打开浏览器", status: "done" as const },
    { title: "检索资料并整理摘要", status: "in_progress" as const },
    { title: "写入笔记并汇报", status: "pending" as const },
  ];

  const cont = shouldAutoContinueUnfinishedPlan(plan, "好，浏览器已经打开了，接下来我开始整理资料。", 0);
  expect(cont.shouldContinue).toBe(true);
  expect(cont.remainingTitles).toEqual(["检索资料并整理摘要", "写入笔记并汇报"]);

  // Must pause cleanly when genuinely asking the user a question or for login
  expect(shouldAutoContinueUnfinishedPlan(plan, "请问你要用哪个账号登录？", 0).shouldContinue).toBe(false);
  expect(shouldAutoContinueUnfinishedPlan(plan, "这里需要你先扫码登录一下。", 0).shouldContinue).toBe(false);

  // Respects max auto-continue budget (3) and completed plans
  expect(shouldAutoContinueUnfinishedPlan(plan, "继续处理中", 3).shouldContinue).toBe(false);
  expect(
    shouldAutoContinueUnfinishedPlan(
      [{ title: "完成", status: "done" }],
      "全部完成了",
      0,
    ).shouldContinue,
  ).toBe(false);
});
