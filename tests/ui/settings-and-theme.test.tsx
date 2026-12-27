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


test("adapts frosted window theme reactively between Light and Dark appearance", () => {
  setColorScheme("light");
  expect(theme().bgWindow).toBe(LIGHT_THEME.bgWindow);
  expect(theme().textPrimary).toBe(LIGHT_THEME.textPrimary);
  expect(theme().borderWindow).toBe(LIGHT_THEME.borderWindow);

  setColorScheme("dark");
  expect(theme().bgWindow).toBe(DARK_THEME.bgWindow);
  expect(theme().textPrimary).toBe(DARK_THEME.textPrimary);
  expect(theme().borderWindow).toBe(DARK_THEME.borderWindow);

  setColorScheme("system");
});


test("defaults modelSlots to 2 unified slots (control + background) with local dialect voice settings", async () => {
  const prev = settings();
  try {
    expect(DEFAULT_CONTROL_MODEL_ID).toBe("gpt-6.1-terra");
    expect(DEFAULT_BACKGROUND_MODEL_ID).toBe("gpt-6-luna");

    expect(prev.modelSlots.control).toEqual({
      providerId: "openai",
      model: "gpt-6.1-terra",
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.control,
      fastThinkingLevel: "minimal",
    });
    expect(prev.modelSlots.background).toEqual({
      providerId: "openai",
      model: "gpt-6-luna",
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.background,
    });
    expect(DEFAULT_SLOT_THINKING_LEVELS).toEqual({
      control: "low",
      decision: "minimal",
      background: "medium",
    });
    expect(prev.localTtsVoice).toBe("Vivian");
    expect(prev.localDialectStyleEnabled).toBe(true);

    const openai = PROVIDERS.find((p) => p.id === "openai")!;
    const anthropic = PROVIDERS.find((p) => p.id === "anthropic")!;
    const qwen = PROVIDERS.find((p) => p.id === "qwen")!;

    expect(evaluateProviderForRole(openai, "control")).toEqual({ supported: true });
    expect(evaluateProviderForRole(anthropic, "control")).toEqual({ supported: true });

    const ctrlModel = openai.catalogModels.find((m) => m.id === "gpt-6.1-terra")!;
    const qwenTurbo = qwen.catalogModels.find((m) => m.id === "qwen-turbo")!;

    expect(evaluateModelForRole(openai, ctrlModel, "control").supported).toBe(true);
    expect(evaluateModelForRole(qwen, qwenTurbo, "control")).toEqual({
      supported: false,
      reason: "无视觉能力",
    });
    expect(evaluateModelForRole(qwen, qwenTurbo, "background").supported).toBe(true);

    // Cross-provider slot assignment works independently
    setModelSlot("control", { providerId: "anthropic", model: "claude-sonnet-5-5" });
    setModelSlot("background", { providerId: "openai", model: "gpt-6-luna" });

    expect(getControlProvider().preset.id).toBe("anthropic");
    expect(getControlProvider().model).toBe("claude-sonnet-5-5");
    expect(getControlProvider().thinkingLevel).toBe("low");
    expect(getBackgroundProvider().preset.id).toBe("openai");
    expect(getBackgroundProvider().creds.model).toBe("gpt-6-luna");
    expect(getBackgroundProvider().creds.visionEnabled).toBe(false);
    expect(getBackgroundProvider().creds.thinkingLevel).toBe("medium");

    // Independent per-slot thinking levels
    setModelSlotThinkingLevel("control", "high");
    setModelSlotThinkingLevel("background", "minimal");
    expect(getControlProvider().thinkingLevel).toBe("high");
    expect(getBackgroundProvider().creds.thinkingLevel).toBe("minimal");
  } finally {
    await saveSettings(prev);
  }
});


test("panel toggles for memoryEnabled, knowledgeEnabled, skillsEnabled, and slot thinkingLevel take full effect", async () => {
  const { getToolsForMode } = await import("../../src/agent/tools/catalog");
  const { setMemoryEnabled } = await import("../../src/agent/memory");
  const { setSkillsMasterEnabled } = await import("../../src/agent/tools/skills");
  const {
    getControlProvider,
    getBackgroundProvider,
    setKnowledgeEnabled,
    setModelSlotThinkingLevel,
    settings,
  } = await import("../../src/llm/providers");

  const prev = settings();
  try {
    // 1. Disabling memoryEnabled removes all memory_* tools
    setMemoryEnabled(false);
    const noMemTools = getToolsForMode(true).map((t) => t.name);
    expect(noMemTools).not.toContain("memory_save");
    expect(noMemTools).not.toContain("memory_search");
    expect(noMemTools).not.toContain("memory_forget");
    expect(noMemTools).not.toContain("memory_update_profile");

    // 2. Disabling knowledgeEnabled removes all kb_* tools
    setKnowledgeEnabled(false);
    const noKbTools = getToolsForMode(true).map((t) => t.name);
    expect(noKbTools).not.toContain("kb_search");
    expect(noKbTools).not.toContain("kb_read");
    expect(noKbTools).not.toContain("kb_save");

    // 3. Disabling skillsEnabled removes load_skill tool
    setSkillsMasterEnabled(false);
    const noSkillTools = getToolsForMode(true).map((t) => t.name);
    expect(noSkillTools).not.toContain("load_skill");

    // 4. Re-enabling restores all tools
    setMemoryEnabled(true);
    setKnowledgeEnabled(true);
    setSkillsMasterEnabled(true);
    const restored = getToolsForMode(true).map((t) => t.name);
    expect(restored).toContain("memory_save");
    expect(restored).toContain("kb_search");
    expect(restored).toContain("load_skill");

    // 5. Independent thinkingLevel persists and propagates to both control and background providers
    setModelSlotThinkingLevel("control", "high");
    setModelSlotThinkingLevel("background", "medium");
    expect(getControlProvider().thinkingLevel).toBe("high");
    expect(getControlProvider().creds.thinkingLevel).toBe("high");
    expect(getBackgroundProvider().thinkingLevel).toBe("medium");
    expect(getBackgroundProvider().creds.thinkingLevel).toBe("medium");
  } finally {
    setMemoryEnabled(prev.memoryEnabled);
    setKnowledgeEnabled(prev.knowledgeEnabled);
    setSkillsMasterEnabled(prev.skillsEnabled);
    setModelSlotThinkingLevel("control", prev.modelSlots.control.thinkingLevel ?? "minimal");
    setModelSlotThinkingLevel("background", prev.modelSlots.background.thinkingLevel ?? "minimal");
  }
});


test("rollback cleanly removes local_mlx and migrates saved local_mlx slots back to configured cloud provider", async () => {
  expect(PROVIDERS.some((p) => p.id === "local_mlx")).toBe(false);

  const app = await open("./App.tsx", {
    storage: {
      "halo.settings.v1": JSON.stringify({
        activeProviderId: "local_mlx",
        providers: {
          local_mlx: {
            apiKey: "",
            model: "Qwen3.5-4B-MLX-4bit",
            backgroundModel: "Qwen3.5-4B-MLX-4bit",
            baseUrl: "http://127.0.0.1:18357/v1",
            visionEnabled: true,
            thinkingLevel: "minimal",
          },
          qwen: {
            apiKey: "sk-qwen-test",
            model: "qwen3.6-plus",
            backgroundModel: "qwen-turbo",
            baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
            visionEnabled: true,
            thinkingLevel: "minimal",
          },
        },
        modelSlots: {
          control: {
            providerId: "local_mlx",
            model: "Qwen3.5-4B-MLX-4bit",
            thinkingLevel: "minimal",
          },
          background: {
            providerId: "local_mlx",
            model: "Qwen3.5-4B-MLX-4bit",
            thinkingLevel: "minimal",
          },
        },
      }),
    },
  });
  await app.waitFor("qwen3.6-plus · 执行模式", { timeout: 3000 });
  expect(app.texts()).not.toContain("Qwen3.5-4B-MLX-4bit");
  expect(app.texts()).toContain("qwen3.6-plus · 执行模式");
});


test("cursor status syncs cleanly after silent visual note and tabs switch smoothly across App & Settings", async () => {
  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });
  const origAnnotate = Native.annotateScreen;
  const prevAutoSpeak = settings().autoSpeakOutcome;
  try {
    setAutoSpeakOutcome(false);
    const annotateCalls: Array<{ text?: string; keepExisting?: boolean; holdSeconds?: number }> = [];
    (Native as { annotateScreen: typeof Native.annotateScreen }).annotateScreen = async (args) => {
      annotateCalls.push({
        text: args.text,
        keepExisting: args.keepExisting,
        holdSeconds: args.holdSeconds,
      });
      return {
        ok: true,
        logicalX: args.x,
        logicalY: args.y,
        endX: args.x + 60,
        endY: args.y,
        style: "text",
        drawnMs: 120,
        cancelled: false,
      };
    };
    const ok = await showSilentVisualFallbackNote("已完成操作");
    expect(ok).toBe(true);
    expect(annotateCalls.length).toBe(1);
    expect(annotateCalls[0].keepExisting).toBe(false);
    expect((annotateCalls[0].holdSeconds ?? 0) >= 8).toBe(true);

    // Long reply MUST split across multiple non-truncated cards (`keepExisting: true` for cards 2..N)
    annotateCalls.length = 0;
    const multiOk = await showSilentVisualFallbackNote(
      [
        "第一点：我们已经排查了整个项目的前端组件、路由结构以及原生扩展接口，定位到了全部问题所在。",
        "第二点：新的屏幕文字框采用了与 Halo 主面板完全一致的原生毛玻璃效果，彻底移除了左侧竖条并且不再截断末尾文字。",
        "第三点：当要展示的说明比较长时，系统会自动把文字拆分成多个干净的毛玻璃框排布在屏幕上，确保所有信息都能完整看到。",
        "第四点：停留时间会根据总字数自动拉长，阅读时把鼠标移到文字框上就会自动暂停倒计时，看完也可以直接点右上角关闭。",
      ].join("\n"),
    );
    expect(multiOk).toBe(true);
    expect(annotateCalls.length).toBeGreaterThanOrEqual(2);
    expect(annotateCalls[0].keepExisting).toBe(false);
    expect(annotateCalls.slice(1).every((c) => c.keepExisting === true)).toBe(true);
    expect(annotateCalls.map((c) => c.text ?? "").join("\n")).toContain("第四点");
    expect((annotateCalls[0].holdSeconds ?? 0) >= 20).toBe(true);
    // After silent visual note finishes writing, cursor coordinator MUST flush a clean `hide`
    // so the cursor HUD never stays stuck on "写字中".
    expect(dispatched.some((p) => p.cmd === "hide")).toBe(true);
  } finally {
    setAutoSpeakOutcome(prevAutoSpeak);
    (Native as { annotateScreen: typeof Native.annotateScreen }).annotateScreen = origAnnotate;
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }

  // Smooth SegmentedControl & SmoothTabTransition switches across Main / App Settings / Agent Settings
  const app = await open("./App.tsx");
  await app.waitFor("执行", { timeout: 3000 });
  await app.press("语音");
  await app.waitFor("语音", { timeout: 1500 });
  await app.press("执行");
  await app.press("软件设置");
  await app.waitFor("操控", { timeout: 3000 });
  await app.press("语音");
  await app.waitFor("语音识别引擎", { timeout: 3000 });
  await app.press("系统");
  await app.waitFor("版本更新", { timeout: 3000 });
  await app.press("Agent 设置");
  await app.waitFor("模型分工", { timeout: 3000 });
  await app.press("记忆");
  await app.waitFor("能力", { timeout: 3000 });
  await app.press("能力");
  await app.waitFor("联网搜索", { timeout: 3000 });
});
