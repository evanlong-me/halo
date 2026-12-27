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


test("generates zero-LLM L1 contextual suggestions and enforces L2 silence budget backoff", () => {
  resetProactiveStateForTests();

  const errSuggestions = buildContextualSuggestions({
    frontmostApp: "Cursor",
    clipboardText: "TypeError: Cannot read properties of undefined (reading 'slug')\n  at runner.ts:42:10",
    currentFocus: "优化 Halo Agent",
    hour: 14,
  });
  expect(errSuggestions.length).toBe(3);
  expect(errSuggestions[0].hint).toBe("排错");
  expect(errSuggestions[1].hint).toBe("开发");
  expect(errSuggestions[2].hint).toBe("近况");

  // When L2 already surfaced an AI ambient error card above, L1 avoids duplicating the same clipboard CTA
  const dedupedSuggestions = buildContextualSuggestions({
    frontmostApp: "Cursor",
    clipboardText: "error TS2322: Type 'number' is not assignable to type 'string'",
    currentFocus: "优化 Halo Agent",
    hour: 14,
    activeAmbientKind: "clipboard_error",
  });
  expect(dedupedSuggestions.length).toBe(3);
  expect(dedupedSuggestions.some((s) => s.hint === "排错")).toBe(false);
  expect(dedupedSuggestions[0].hint).toBe("开发");

  const urlSuggestions = buildContextualSuggestions({
    frontmostApp: "Safari",
    clipboardText: "https://example.com/articles/llm-wiki-architecture",
    hour: 10,
  });
  expect(urlSuggestions[0].hint).toBe("阅读");
  expect(urlSuggestions[1].hint).toBe("网页");

  // Silence budget: 2h cooldown initially, backs off to 12h after 2 consecutive ignores
  const t0 = 1_700_000_000_000;
  expect(canEmitAmbientKind("clipboard_error", t0)).toBe(true);

  ambientCard.set({
    id: "c1",
    kind: "clipboard_error",
    title: "报错",
    draft: "空指针",
    actionPrompt: "排查",
    createdAt: t0,
    expiresAt: t0 + 60_000,
  });
  dismissAmbientCard(true, t0);
  expect(canEmitAmbientKind("clipboard_error", t0 + 60 * 60 * 1000)).toBe(false);
  expect(canEmitAmbientKind("clipboard_error", t0 + 3 * 60 * 60 * 1000)).toBe(true);

  // Second ignore triggers 12h backoff
  ambientCard.set({
    id: "c2",
    kind: "clipboard_error",
    title: "报错",
    draft: "空指针",
    actionPrompt: "排查",
    createdAt: t0 + 3 * 60 * 60 * 1000,
    expiresAt: t0 + 3 * 60 * 60 * 1000 + 60_000,
  });
  dismissAmbientCard(true, t0 + 3 * 60 * 60 * 1000);
  expect(canEmitAmbientKind("clipboard_error", t0 + 8 * 60 * 60 * 1000)).toBe(false);
  expect(canEmitAmbientKind("clipboard_error", t0 + 16 * 60 * 60 * 1000)).toBe(true);

  resetProactiveStateForTests();
});


test("enforces atomic Merge-before-Delete distillation, protection locks, failure safety, and rollback", async () => {
  setMemoryDiskIoEnabledForTests(false);
  setEvolutionDiskIoEnabledForTests(false);
  await clearAllMemories();
  resetEvolutionStateForTests();

  const m1 = await saveMemory({
    content: "写技术文档时喜欢简洁直接的列表结构",
    category: "preference",
    tags: ["写作", "文档"],
    importance: 3,
    source: "auto",
  });
  const m2 = await saveMemory({
    content: "写技术文档偏好用中文加少量准确英文术语",
    category: "preference",
    tags: ["写作", "文档"],
    importance: 3,
    source: "auto",
  });
  const m3 = await saveMemory({
    content: "写技术文档不需要多余的客套开头语",
    category: "preference",
    tags: ["写作", "文档"],
    importance: 3,
    source: "auto",
  });
  const protectedLesson = await saveMemory({
    content: "绝不要自动覆盖用户的手写文档配置",
    category: "lesson",
    tags: ["写作", "文档"],
    importance: 4,
    source: "auto",
  });

  // Protected lesson MUST be excluded from candidate cluster
  const cluster = selectDistillationCandidateCluster(memories());
  expect(cluster.length).toBe(3);
  expect(cluster.some((m) => m.id === protectedLesson.item.id)).toBe(false);

  // 1. Simulate LLM failure -> ZERO deletions
  const failed = await distillMemoryClusterAtomically(cluster, async () => {
    throw new Error("network timeout");
  });
  expect(failed.ok).toBe(false);
  expect(memories().length).toBe(4);

  // 2. Valid distillation -> merges 3 fragments into 1 high-density rule while keeping protected lesson intact
  const okRes = await distillMemoryClusterAtomically(cluster, async (items) => ({
    mergedContent: "写技术文档偏好中文配准确英文术语，采用简洁直接的列表结构且省略客套开头。",
    tags: ["写作", "文档"],
    importance: 4,
    absorbedIds: items.map((i) => i.id),
  }));
  expect(okRes.ok).toBe(true);
  expect(okRes.absorbedCount).toBe(3);
  expect(okRes.target?.mergedFromCount).toBe(3);
  expect(memories().length).toBe(2); // 1 distilled + 1 protected lesson
  expect(memories().some((m) => m.id === protectedLesson.item.id)).toBe(true);

  // 3. One-click rollback restores all 3 original fragments and removes the merged target
  const rb = await rollbackEvolutionEntry(okRes.logEntry!.id);
  expect(rb.ok).toBe(true);
  expect(memories().length).toBe(4);
  expect(memories().some((m) => m.id === m1.item.id)).toBe(true);
  expect(memories().some((m) => m.id === m2.item.id)).toBe(true);
  expect(memories().some((m) => m.id === m3.item.id)).toBe(true);

  await clearAllMemories();
  resetEvolutionStateForTests();
});
