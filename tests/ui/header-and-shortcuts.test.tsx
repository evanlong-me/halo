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


test("resolves all horizontal header statuses inline beside logo with accurate live state", () => {
  const base: HeaderStatusInput = {
    realtimeLiveConnecting: false,
    realtimeLiveActive: false,
    realtimeLiveStatus: "未连接",
    realtimeLiveMuted: false,
    realtimeSessionMode: "idle",
    realtimePttHolding: false,
    realtimePttStandby: false,
    pttPressed: false,
    pttHotkeyLabel: "右 ⌥",
    agentStatus: "idle",
    agentStatusText: "就绪",
    voiceNotice: null,
    recentMemoryHint: null,
    lastSkillLoadedHint: null,
    hasCurrentSession: false,
  };

  expect(resolveMainHeaderStatus(base)).toEqual({
    primary: "Halo",
    detail: "",
    dotTone: "none",
    pulse: false,
    detailTone: "default",
    showShortcuts: true,
  });

  expect(resolveMainHeaderStatus({ ...base, realtimeLiveConnecting: true, realtimeSessionMode: "live" })).toEqual({
    primary: "实时对话",
    detail: "连接中…",
    dotTone: "amber",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveStatus: "对话中",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "对话中",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveStatus: "说话中…",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "说话中…",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveStatus: "思考中…",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "思考中…",
    dotTone: "amber",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveMuted: true,
      realtimeLiveStatus: "已静音",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "已静音",
    dotTone: "amber",
    pulse: false,
    detailTone: "amber",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttHolding: true,
      pttPressed: true,
    }),
  ).toEqual({
    primary: "聆听中…",
    detail: "松开 右 ⌥ 发送",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttStandby: false,
      realtimeLiveStatus: "说话中…",
    }),
  ).toEqual({
    primary: "按住对话",
    detail: "说话中…",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttStandby: true,
      realtimeLiveStatus: "待命中",
    }),
  ).toEqual({
    primary: "Halo",
    detail: "",
    dotTone: "none",
    pulse: false,
    detailTone: "default",
    showShortcuts: true,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      agentStatus: "running",
      agentStatusText: "观察屏幕…",
    }),
  ).toEqual({
    primary: "执行中",
    detail: "观察屏幕…",
    dotTone: "primary",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      voiceNotice: { ok: true, text: "已重新开始" },
    }),
  ).toEqual({
    primary: "Halo",
    detail: "已重新开始",
    dotTone: "none",
    pulse: false,
    detailTone: "default",
    showShortcuts: false,
  });
});


test("keeps header shortcut hints consistent and predictable across all status states", () => {
  const base: HeaderStatusInput = {
    realtimeLiveConnecting: false,
    realtimeLiveActive: false,
    realtimeLiveStatus: "",
    realtimeLiveMuted: false,
    realtimeSessionMode: "idle",
    realtimePttHolding: false,
    realtimePttStandby: false,
    pttPressed: false,
    pttHotkeyLabel: "右 ⌥",
    agentStatus: "idle" as const,
    agentStatusText: "",
    voiceNotice: null as { ok: boolean; text: string } | null,
    recentMemoryHint: null as string | null,
    lastSkillLoadedHint: null as string | null,
    hasCurrentSession: false,
  };

  // Clean idle (Home & Task Detail) -> ALWAYS shows right-side shortcuts
  expect(resolveMainHeaderStatus(base).showShortcuts).toBe(true);
  expect(resolveMainHeaderStatus({ ...base, hasCurrentSession: true }).showShortcuts).toBe(true);
  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttStandby: true,
    }).showShortcuts,
  ).toBe(true);

  // Any active voice / realtime / agent / error / paused / notice state -> hides right-side shortcuts consistently
  expect(resolveMainHeaderStatus({ ...base, realtimePttHolding: true, pttPressed: true }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, realtimeLiveConnecting: true }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, realtimeLiveActive: true, realtimeSessionMode: "live", realtimeLiveStatus: "说话中…" }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, agentStatus: "running", agentStatusText: "点击按钮" }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, agentStatus: "paused", agentStatusText: "等待确认" }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, agentStatus: "error", voiceNotice: { ok: false, text: "网络超时" } }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, voiceNotice: { ok: true, text: "已重新开始" } }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, recentMemoryHint: "已记住偏好" }).showShortcuts).toBe(false);
});


test("window_toggle and stop_back defaults and GlobalShortcut string conversion work cleanly", () => {
  expect(DEFAULT_WINDOW_TOGGLE_HOTKEY.label).toBe("⌃ Space");
  expect(DEFAULT_STOP_BACK_HOTKEY.label).toBe("Esc");
  expect(hotkeyConfigToGlobalShortcutString(DEFAULT_WINDOW_TOGGLE_HOTKEY)).toBe("ctrl+space");
  expect(hotkeyConfigToGlobalShortcutString(DEFAULT_STOP_BACK_HOTKEY)).toBeNull();
  expect(hotkeyConfigToGlobalShortcutString(DEFAULT_PTT_HOTKEY)).toBeNull();
  expect(
    hotkeyConfigToGlobalShortcutString({
      mode: "key_combo",
      keyCode: 4, // H
      modifiers: 0x0010_0000 | 0x0002_0000, // Cmd + Shift
      label: "⌘ ⇧ H",
    }),
  ).toBe("shift+cmd+h");
  expect(
    hotkeyConfigToGlobalShortcutString({
      mode: "key_combo",
      keyCode: 97, // F6
      modifiers: 0,
      label: "F6",
    }),
  ).toBe("f6");
});
