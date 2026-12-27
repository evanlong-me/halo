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


test("Bionic long-term memory supports bilingual recall, deduplication, profile, and warm greeting", async () => {
  await clearAllMemories();
  expect(tokenizeForMemory("我喜欢深色极简风 TypeScript")).toContain("typescript");
  expect(tokenizeForMemory("我喜欢深色极简风 TypeScript")).toContain("深色");

  await updateMemoryProfile({
    preferredName: "Evan",
    currentFocus: "上线 Halo 自动更新",
    preferences: "简洁直接，喜欢极简美学",
  });

  const first = await saveMemory({
    content: "用户最常使用 TypeScript 和 Rust 开发 macOS 桌面应用",
    category: "profile",
    tags: ["tech", "macos"],
    importance: 5,
    source: "explicit",
  });
  expect(first.action).toBe("added");

  // Near-duplicate memory merges cleanly instead of duplicating
  const dup = await saveMemory({
    content: "用户最常使用 TypeScript 和 Rust 开发 macOS 桌面应用",
    category: "profile",
    tags: ["halo"],
    importance: 5,
    source: "auto",
  });
  expect(dup.action).toBe("updated");

  const hits = searchMemories("TypeScript macOS 开发");
  expect(hits.length).toBe(1);
  expect(hits[0].content).toContain("Rust");

  const promptSection = buildMemoryPromptSection("帮我写个 TypeScript 脚本");
  expect(promptSection).toContain("Evan");
  expect(promptSection).toContain("上线 Halo 自动更新");
  expect(promptSection).toContain("TypeScript");

  const greeting = buildCompanionGreeting(new Date("2026-12-17T09:00:00"));
  expect(greeting.headline).toContain("Evan");
  expect(greeting.headline).toContain("早安");

  const removed = await forgetMemory("TypeScript");
  expect(removed.removedCount).toBe(1);
  await clearAllMemories();
  await updateMemoryProfile({
    preferredName: "",
    currentFocus: "",
    preferences: "",
  });
});


test("injects custom SOUL.md into prompt and enforces memory protection locks", async () => {
  setMemoryDiskIoEnabledForTests(false);
  await clearAllMemories();
  await saveSoulContent("# Custom Halo Soul\n- 排查报错时直接给结论，不要多余寒暄。", {
    archivePrevious: false,
  });

  const prompt = buildMemoryPromptSection("帮我看下报错");
  expect(prompt).toContain("Halo Companion Soul (SOUL.md)");
  expect(prompt).toContain("排查报错时直接给结论");
  expect(prompt).not.toContain("Communication & Emotional Companion Style");

  const regular = await saveMemory({
    content: "今天试了一下新款机械键盘",
    category: "fact",
    importance: 2,
    source: "auto",
  });
  expect(isProtectedMemory(regular.item)).toBe(false);

  const pinned = await toggleMemoryPin(regular.item.id);
  expect(pinned?.pinned).toBe(true);
  expect(isProtectedMemory(pinned!)).toBe(true);

  const lesson = await saveMemory({
    content: "整理下载目录时不要删除 .dmg 安装包",
    category: "lesson",
    importance: 3,
    source: "auto",
  });
  expect(isProtectedMemory(lesson.item)).toBe(true);

  const manual = await saveMemory({
    content: "周末早上九点前不要打扰",
    category: "preference",
    importance: 3,
    source: "manual",
  });
  expect(isProtectedMemory(manual.item)).toBe(true);

  await clearAllMemories();
});


test("manages local LLM Wiki knowledge base with incremental merge, BM25 search, and raw TTL archival", async () => {
  setKnowledgeDiskIoEnabledForTests(false);
  clearKnowledgeCacheForTests();

  const first = await saveKnowledgeNote({
    title: "Cloudflare Workers 部署手册",
    content: "使用 pnpm run deploy 发布到 Workers，注意不要误用 pnpm deploy。",
    tags: ["cloudflare", "deploy"],
    source: "https://developers.cloudflare.com",
  });
  expect(first.action).toBe("created");
  expect(isProtectedKnowledgeNote(first.meta)).toBe(false);

  const merged = await saveKnowledgeNote({
    title: "Cloudflare Workers 部署手册",
    content: "生产环境绑定 R2 存储桶用于静态更新分发。",
    tags: ["r2"],
    mode: "merge",
  });
  expect(merged.action).toBe("merged");
  expect(merged.meta.tags).toContain("cloudflare");
  expect(merged.meta.tags).toContain("r2");

  const hits = searchKnowledge("Workers R2 部署");
  expect(hits.length).toBe(1);
  expect(hits[0].slug).toBe(first.meta.slug);

  const readRes = await readKnowledgeNote(first.meta.slug);
  expect(readRes.ok).toBe(true);
  expect(readRes.content).toContain("pnpm run deploy");
  expect(readRes.content).toContain("R2 存储桶");

  const hint = buildKnowledgePromptSection("Workers 部署");
  expect(hint).toContain("kb_search");
  expect(hint).toContain("Cloudflare Workers 部署手册");

  // Raw clip TTL archival: only archives clips >30d whose compiled note still exists
  const clip = await saveRawKnowledgeClip({
    title: "Cloudflare Raw Doc",
    content: "Raw captured webpage content for Cloudflare Workers deployment.",
    compiledIntoSlug: first.meta.slug,
  });
  expect(clip).not.toBeNull();
  const futureMs = Date.now() + 35 * 24 * 60 * 60 * 1000;
  const archived = await archiveExpiredRawClips(30, futureMs);
  expect(archived.archivedCount).toBe(1);

  clearKnowledgeCacheForTests();
});


test("mergeMemoryStores preserves disk memories and user preferences across app updates/empty Storage", async () => {
  const { mergeMemoryStores } = await import("../../src/agent/memory");
  const diskItem = {
    id: "mem_disk_1",
    category: "preference" as const,
    content: "回复简洁直接，喜欢极简风",
    tags: ["style"],
    importance: 5,
    createdAt: 1000,
    updatedAt: 2000,
    lastAccessedAt: 2000,
    accessCount: 3,
    source: "manual" as const,
  };
  const storageItem = {
    id: "mem_storage_1",
    category: "project" as const,
    content: "正在迭代 Halo macOS 内测版",
    tags: ["halo"],
    importance: 4,
    createdAt: 1500,
    updatedAt: 2500,
    lastAccessedAt: 2500,
    accessCount: 1,
    source: "auto" as const,
  };
  const emptyProfile = {
    preferredName: "",
    role: "",
    preferences: "",
    currentFocus: "",
    boundaries: "",
    notes: "",
    updatedAt: 0,
  };
  const diskProfile = {
    preferredName: "Evan",
    role: "独立开发者",
    preferences: "极简主义，中文直接给重点",
    currentFocus: "Halo 内测",
    boundaries: "",
    notes: "",
    updatedAt: 3000,
  };

  // Case 1: Storage reset after app upgrade while ~/.halo/memory/memories.json still has user data
  const afterUpgrade = mergeMemoryStores(
    { items: [], profile: emptyProfile },
    { items: [diskItem], profile: diskProfile },
  );
  expect(afterUpgrade.items.map((m) => m.id)).toEqual(["mem_disk_1"]);
  expect(afterUpgrade.profile.preferredName).toBe("Evan");
  expect(afterUpgrade.profile.preferences).toBe("极简主义，中文直接给重点");
  expect(afterUpgrade.storageNeedsSync).toBe(true);
  expect(afterUpgrade.diskNeedsSync).toBe(false);

  // Case 2: Storage has a partial newer profile (e.g. currentFocus only) -> keeps disk preferredName & preferences
  const mergedBoth = mergeMemoryStores(
    {
      items: [storageItem],
      profile: { ...emptyProfile, currentFocus: "发布 v0.1.43", updatedAt: 4000 },
    },
    { items: [diskItem], profile: diskProfile },
  );
  expect(mergedBoth.items.map((m) => m.id)).toEqual(["mem_storage_1", "mem_disk_1"]);
  expect(mergedBoth.profile.preferredName).toBe("Evan");
  expect(mergedBoth.profile.preferences).toBe("极简主义，中文直接给重点");
  expect(mergedBoth.profile.currentFocus).toBe("发布 v0.1.43");
  expect(mergedBoth.storageNeedsSync).toBe(true);
  expect(mergedBoth.diskNeedsSync).toBe(true);
});
