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


test("structured logger redacts secrets, rotates daily JSONL paths, and queries by sessionId/module/level", async () => {
  resetLoggerStateForTest();
  const fakeFiles = new Map<string, string>();
  const fixedNow = Date.UTC(2026, 11, 19, 8, 30, 0);

  setLoggerAdaptersForTest({
    now: () => fixedNow,
    appendJsonl: async (path, line) => {
      fakeFiles.set(path, `${fakeFiles.get(path) ?? ""}${line}\n`);
    },
    readText: async (path) => {
      const content = fakeFiles.get(path);
      return content !== undefined
        ? { ok: true, exists: true, content }
        : { ok: true, exists: false, content: "" };
    },
    pruneExpired: async () => undefined,
  });

  try {
    // Redaction unit checks
    const redactedText = redactString(
      "curl -H 'Authorization: Bearer secret_token_123456' https://user:mypass@api.example.com/v1?api_key=sk-proj-abcdef1234567890abcd",
      { anonymizePaths: true },
    );
    expect(redactedText).not.toContain("secret_token_123456");
    expect(redactedText).not.toContain("mypass");
    expect(redactedText).not.toContain("sk-proj-abcdef1234567890abcd");
    expect(redactedText).toContain("[REDACTED]");

    const redactedObj = redactValue({
      apiKey: "sk-ant-1234567890abcdef123456",
      nested: { cookie: "sid=secret", ok: true },
      base64: "A".repeat(120),
    }) as Record<string, unknown>;
    expect(redactedObj.apiKey).toBe("[REDACTED]");
    expect((redactedObj.nested as Record<string, unknown>).cookie).toBe("[REDACTED]");
    expect(String(redactedObj.base64)).toContain("[BASE64:");

    const shellArgs = summarizeToolArgsForLog("run_shell", {
      command: "export OPENAI_API_KEY=sk-1234567890abcdefghij && echo hi",
    });
    expect(String(shellArgs.command)).not.toContain("sk-1234567890abcdefghij");

    const clipArgs = summarizeToolArgsForLog("clipboard_write", { text: "super secret text" });
    expect(clipArgs.textChars).toBe(17);
    expect(JSON.stringify(clipArgs)).not.toContain("super secret text");

    // Full-chain logging bound to sessionId / runId / turnId
    const runId = createRunId("run");
    const turnId = createTurnId(runId, 1);
    setActiveLogContext({ sessionId: "agent_test_100", runId, turnId, mode: "control" });

    logEvent({
      module: "llm",
      event: "llm.call",
      ok: true,
      durationMs: 420,
      msg: "gpt-5.4 replied",
      data: { apiKey: "sk-live-should-never-appear-123456", model: "gpt-5.4" },
    });
    logEvent({
      level: "error",
      module: "gui",
      event: "gui.action",
      ok: false,
      durationMs: 35,
      msg: "mouse_click missed button",
      data: { screenChanged: false, hitRole: "AXGroup" },
      error: new Error("Failed with Bearer super_secret_999999"),
    });
    logEvent({
      sessionId: "agent_other_200",
      runId: "run_other",
      module: "asr",
      event: "asr.transcribe",
      ok: true,
      durationMs: 90,
      msg: "other session voice",
    });

    await flushLoggerWrites();
    const expectedPath = logFilePathForDate(formatLocalDateKey(fixedNow));
    const diskContent = fakeFiles.get(expectedPath) ?? "";
    expect(diskContent.length).toBeGreaterThan(0);
    expect(diskContent).not.toContain("sk-live-should-never-appear-123456");
    expect(diskContent).not.toContain("super_secret_999999");

    const queried = await queryLogs({
      sessionId: "agent_test_100",
      minLevel: "info",
      view: "summary",
    });
    expect(queried.matchedCount).toBe(2);
    expect(queried.errorCount).toBe(1);
    expect(queried.runs).toContain(runId);
    expect(queried.summaryByModule.llm?.maxDurationMs).toBe(420);
    expect(queried.recentErrors.length).toBe(1);

    const errOnly = await queryLogs({
      sessionId: "agent_test_100",
      modules: ["gui"],
      minLevel: "error",
    });
    expect(errOnly.matchedCount).toBe(1);
    expect(errOnly.entries[0]?.event).toBe("gui.action");
  } finally {
    resetLoggerStateForTest();
  }
});


test("Halo keeps local logs_query tool and no longer exposes cloud feedback tools", async () => {
  resetLoggerStateForTest();

  const tools = getToolsForMode(true);
  expect(tools.some((t) => t.name === "logs_query")).toBe(true);
  expect(tools.some((t) => t.name === "feedback_prepare")).toBe(false);
  expect(tools.some((t) => t.name === "feedback_submit")).toBe(false);

  const fixedNow = Date.UTC(2026, 11, 19, 9, 0, 0);
  setLoggerAdaptersForTest({
    now: () => fixedNow,
    appendJsonl: async () => undefined,
    readText: async () => ({ ok: true, exists: false, content: "" }),
    pruneExpired: async () => undefined,
  });

  try {
    logEvent({
      level: "error",
      module: "tool",
      event: "tool.error",
      sessionId: "agent_fb_001",
      runId: "run_fb_001",
      ok: false,
      msg: "Failed reading /Users/alice/Desktop/secret.txt with sk-1234567890abcdefghij",
    });

    const found = await queryLogs({ sessionId: "agent_fb_001", minLevel: "error", view: "entries" });
    expect(found.entries.length).toBe(1);
    expect(JSON.stringify(found.entries[0])).not.toContain("sk-1234567890abcdefghij");
    expect(JSON.stringify(found.entries[0])).toContain("[REDACTED]");
  } finally {
    resetLoggerStateForTest();
  }
});


test("event-driven live sync dispatches targeted domain reloads and bumps reactive context version without polling", async () => {
  const calls: string[] = [];
  const fakeDeps = {
    refreshSkills: async () => {
      calls.push("skills");
    },
    reloadMcpFromDisk: async () => {
      calls.push("mcp_halo");
    },
    scanExternalMcp: async () => {
      calls.push("mcp_external");
    },
    reloadMemoryFromDisk: async () => {
      calls.push("agent_memory");
    },
    reloadKnowledgeFromDisk: async (opts?: { includeExternal?: boolean }) => {
      calls.push(opts?.includeExternal ? "agent_kb_ext" : "agent_kb");
    },
  };

  const notifications: string[][] = [];
  const unsub = onWorkspaceSyncEvent((n) => notifications.push(n.domains));

  try {
    const startCount = liveSyncStatus().eventCount;

    // 1. Skills-only event only triggers skills refresh
    const d1 = await handleWorkspaceWatchEvent(
      {
        stopped: false,
        seq: 1,
        domains: ["skills"],
        sources: ["skills"],
        paths: ["/Users/demo/.halo/skills/foo/SKILL.md"],
      },
      fakeDeps,
    );
    expect(d1).toEqual(["skills"]);
    expect(calls).toEqual(["skills"]);

    // 2. MCP external + halo event dispatches both MCP handlers without touching skills/agent
    calls.length = 0;
    const d2 = await handleWorkspaceWatchEvent(
      {
        stopped: false,
        seq: 2,
        domains: ["mcp"],
        sources: ["mcp_halo", "mcp_external"],
        paths: ["/Users/demo/.halo/mcp.json", "/Users/demo/.cursor/mcp.json"],
      },
      fakeDeps,
    );
    expect(d2).toEqual(["mcp"]);
    expect(calls).toEqual(["mcp_halo", "mcp_external"]);

    // 3. Agent memory + external knowledge vault event dispatches memory & external knowledge
    calls.length = 0;
    const d3 = await handleWorkspaceWatchEvent(
      {
        stopped: false,
        seq: 3,
        domains: ["agent"],
        sources: ["agent_memory", "agent_knowledge_external"],
        paths: ["/Users/demo/.halo/memory/SOUL.md", "/Users/demo/Vault/note.md"],
      },
      fakeDeps,
    );
    expect(d3).toEqual(["agent"]);
    expect(calls).toEqual(["agent_memory", "agent_kb_ext"]);

    // 4. Stopped event is safely ignored
    calls.length = 0;
    const d4 = await handleWorkspaceWatchEvent(
      { stopped: true, seq: 4, domains: ["skills"], sources: ["skills"], paths: [] },
      fakeDeps,
    );
    expect(d4).toEqual([]);
    expect(calls).toEqual([]);

    expect(liveSyncStatus().eventCount).toBe(startCount + 3);
    expect(notifications.length).toBe(3);

    // 5. Reactive signal mutation immediately bumps workspaceContextVersion for active Agent hot-refresh
    const v0 = workspaceContextVersion();
    const prevSoul = soulContent();
    soulContent.set(`${prevSoul}\n- live sync test`);
    const v1 = workspaceContextVersion();
    expect(v1).toBeGreaterThan(v0);
    soulContent.set(prevSoul);

    const prevSkills = discoveredSkills();
    discoveredSkills.set([...prevSkills]);
    expect(workspaceContextVersion()).toBeGreaterThan(v1);
  } finally {
    unsub();
  }
});
