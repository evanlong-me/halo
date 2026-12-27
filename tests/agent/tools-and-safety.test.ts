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


test("control mode includes pure mouse/keyboard + circle tools, excludes GUI scripting", () => {
  const controlTools = getToolsForMode(true);
  expect(controlTools.some((t) => t.name === "web_search")).toBe(true);
  expect(controlTools.some((t) => t.name === "web_fetch")).toBe(true);
  const annotateTool = controlTools.find((t) => t.name === "annotate_screen");
  expect(Boolean(annotateTool)).toBe(true);
  expect(Object.keys((annotateTool?.parameters.properties ?? {}) as Record<string, unknown>)).toContain(
    "spoken_text",
  );
  expect(controlTools.some((t) => t.name === "mouse_move")).toBe(true);
  expect(controlTools.some((t) => t.name === "mouse_click")).toBe(true);
  expect(controlTools.some((t) => t.name === "mouse_drag")).toBe(true);
  expect(controlTools.some((t) => t.name === "run_applescript")).toBe(false);

  const rtTools = getToolsForMode(true);
  expect(rtTools.some((t) => t.name === "web_search")).toBe(true);
  expect(rtTools.some((t) => t.name === "web_fetch")).toBe(true);
  expect(rtTools.some((t) => t.name === "capture_screen")).toBe(true);
  expect(rtTools.some((t) => t.name === "annotate_screen")).toBe(true);
  expect(rtTools.some((t) => t.name === "mouse_move")).toBe(true);
  expect(rtTools.some((t) => t.name === "mouse_click")).toBe(true);
  expect(rtTools.some((t) => t.name === "get_ui_tree")).toBe(false);
  expect(rtTools.some((t) => t.name === "run_applescript")).toBe(false);

  // Research & observation tools are never recorded as replayable desktop trajectory steps
  expect(TRAJECTORY_TOOLS.has("web_search")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("web_fetch")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("capture_screen")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("get_ui_tree")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("run_shell")).toBe(false);

  const parsedRss = parseBingRssXml(
    `<rss><channel><item><title>Halo &amp; Docs</title><link>https://example.com</link><description>Fast &lt;b&gt;macOS&lt;/b&gt; assistant</description></item></channel></rss>`,
    5,
  );
  expect(parsedRss.length).toBe(1);
  expect(parsedRss[0].title).toBe("Halo & Docs");
  expect(parsedRss[0].snippet).toBe("Fast macOS assistant");

  const parsedHtml = stripHtmlToText(
    `<html><head><title>Test Page</title><style>body{}</style></head><body><h1>Hello</h1><script>alert(1)</script><p>World &amp; Halo</p></body></html>`,
  );
  expect(parsedHtml.title).toBe("Test Page");
  expect(parsedHtml.text).toContain("Hello");
  expect(parsedHtml.text).toContain("World & Halo");
  expect(parsedHtml.text).not.toContain("alert");

  expect(isForbiddenGuiShellCommand('osascript -e \'tell application "System Events" to click\'')).toBe(true);
  expect(isForbiddenGuiShellCommand("cliclick m:100,200 c:100,200")).toBe(true);
  expect(isForbiddenGuiShellCommand("ps aux | head -n 5")).toBe(false);

  const mockSession: AgentSession = {
    id: "agent_tax_1",
    title: "电子税务局季度申报",
    prompt: "帮我完成电子税务局季度申报",
    mode: "control",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    stepCount: 2,
    recordedSteps: [
      {
        id: "s1",
        kind: "open",
        label: "打开链接 https://etax.example.gov.cn",
        tool: "open_url",
        args: { url: "https://etax.example.gov.cn" },
        timestamp: Date.now(),
      },
      {
        id: "s2",
        kind: "click",
        label: "点击 提交申报",
        tool: "mouse_click",
        args: { label: "点击 提交申报" },
        logicalX: 920,
        logicalY: 640,
        timestamp: Date.now(),
      },
    ],
    lastOutcome: "已提交申报",
  };

  const playbook = buildReplayPrompt(mockSession);
  expect(playbook).toContain("电子税务局季度申报");
  expect(playbook).toContain("点击 提交申报");
  // Pure semantic SOP replay never hardcodes brittle pixel coordinates
  expect(playbook).not.toContain("920, 640");
  expect(playbook).toContain("不要依赖历史鼠标坐标");
});


test("Agent web search presets default to zero-key auto and parse Exa MCP results", () => {
  expect(settings().webSearchPreset).toBe("auto");
  expect(WEB_SEARCH_PRESETS.some((p) => p.id === "auto" && !p.needsKey)).toBe(true);
  expect(WEB_SEARCH_PRESETS.some((p) => p.id === "tavily")).toBe(true);

  const sampleExa = [
    "Title: Halo Personal Assistant",
    "URL: https://halo.evanlong.me/",
    "Published Date: 2026-12-01",
    "Text: Halo is a voice-first macOS personal assistant with long-term memory and Skills.",
    "",
    "Title: Agent Skills Spec",
    "URL: https://agentskills.io/",
    "Text: Open SKILL.md standard for progressive disclosure agent capabilities.",
  ].join("\n");

  const parsed = parseExaMcpSearchText(sampleExa, 5);
  expect(parsed.length).toBe(2);
  expect(parsed[0].title).toBe("Halo Personal Assistant");
  expect(parsed[0].url).toBe("https://halo.evanlong.me/");
  expect(parsed[0].snippet).toContain("long-term memory");
  expect(parsed[1].url).toBe("https://agentskills.io/");
});


test("Skills progressive-disclosure catalog and MCP/Memory tools expose cleanly", () => {
  discoveredSkills.set([
    {
      id: "officecli",
      name: "officecli",
      description: "Create and edit Word, Excel, and PowerPoint documents",
      source: ".agents",
      rootDir: "/Users/test/.agents/skills",
      skillDir: "/Users/test/.agents/skills/officecli",
      skillMdPath: "/Users/test/.agents/skills/officecli/SKILL.md",
      hasScripts: false,
      hasReferences: true,
    },
  ]);

  const catalog = buildSkillsPromptSection();
  expect(catalog).toContain("officecli");
  expect(catalog).toContain("load_skill");

  expect(buildMcpExposedToolName("exa-search", "web_search_exa")).toBe("mcp__exa_search__web_search_exa");
  expect(MCP_SERVER_PRESETS.some((p) => p.id === "exa")).toBe(true);
  expect(MCP_SERVER_PRESETS.some((p) => p.id === "context7")).toBe(true);

  const tools = getToolsForMode(true);
  expect(tools.some((t) => t.name === "load_skill")).toBe(true);
  expect(tools.some((t) => t.name === "memory_save")).toBe(true);
  expect(tools.some((t) => t.name === "memory_search")).toBe(true);
  expect(tools.some((t) => t.name === "memory_forget")).toBe(true);
  expect(tools.some((t) => t.name === "memory_update_profile")).toBe(true);
  discoveredSkills.set([]);
});


test("classifies high-risk Action Guard tools, protects skills, and routes background fast model", () => {
  expect(assessToolRisk("run_shell", { command: "ls -la ~/Desktop" }).requiresConfirmation).toBe(false);
  expect(assessToolRisk("run_shell", { command: "rm -rf ~/Downloads/old" }).requiresConfirmation).toBe(true);
  expect(assessToolRisk("run_shell", { command: "git push origin main --force" }).requiresConfirmation).toBe(true);
  expect(assessToolRisk("mcp__gmail__search_messages", { q: "invoice" }).requiresConfirmation).toBe(false);
  expect(assessToolRisk("mcp__gmail__send_email", { to: "a@b.com" }).requiresConfirmation).toBe(true);

  // Skill protection locks: external/manual skills always protected; auto skills protected after 3 uses
  expect(isProtectedSkill({ id: "my-manual-skill", source: "halo" })).toBe(true);
  expect(isProtectedSkill({ id: "auto-weekly-report", source: "halo" })).toBe(false);
  recordSkillUsage("auto-weekly-report");
  recordSkillUsage("auto-weekly-report");
  recordSkillUsage("auto-weekly-report");
  expect(isProtectedSkill({ id: "auto-weekly-report", source: "halo" })).toBe(true);

  // Background model slot routes independently via modelSlots.background
  expect(getBackgroundProvider().creds.model).toBe("gpt-6-luna");
  setModelSlot("background", { providerId: "openai", model: "gpt-4.1-mini" });
  expect(getBackgroundProvider().creds.model).toBe("gpt-4.1-mini");
  setModelSlot("background", { providerId: "openai", model: "gpt-6-luna" });

  // Built-in knowledge tools are exposed in both control and realtime modes
  const controlNames = getToolsForMode(true).map((t) => t.name);
  expect(controlNames).toContain("kb_search");
  expect(controlNames).toContain("kb_read");
  expect(controlNames).toContain("kb_save");
});


test("pure-vision tool catalog omits get_ui_tree and uses direct visual coordinates", () => {
  const tools = getToolsForMode(true);
  expect(tools.some((t) => t.name === "get_ui_tree")).toBe(false);
  const clickTool = tools.find((t) => t.name === "mouse_click");
  expect(clickTool).toBeDefined();
  const props = (clickTool?.parameters as { properties?: Record<string, unknown> })?.properties ?? {};
  expect(Boolean(props.coordinate_space)).toBe(true);
  expect(Boolean(props.screen)).toBe(true);
});


test("Halo Board tools are removed in favor of direct on-screen drawing/writing, and clipboard/shell schemas are exposed", () => {
  const controlTools = getToolsForMode(true);
  const controlNames = new Set(controlTools.map((t) => t.name));
  expect(controlNames.has("board_present")).toBe(false);
  expect(controlNames.has("board_annotate")).toBe(false);
  expect(controlNames.has("board_control")).toBe(false);
  expect(controlNames.has("annotate_screen")).toBe(true);

  const clipTool = controlTools.find((t) => t.name === "clipboard_write");
  expect(clipTool).toBeTruthy();
  const clipProps = (clipTool?.parameters as Record<string, unknown>).properties as Record<string, unknown>;
  expect(Boolean(clipProps.image_path)).toBe(true);
  expect(Boolean(clipProps.file_paths)).toBe(true);

  const shellTool = controlTools.find((t) => t.name === "run_shell");
  const shellProps = (shellTool?.parameters as Record<string, unknown>).properties as Record<string, unknown>;
  expect(Boolean(shellProps.timeout_ms)).toBe(true);
});


test("single-step GUI guard blocks blind multi-step UI mutations while allowing non-UI prep and observations", () => {
  // UI-mutating desktop tools are classified accurately
  for (const t of [
    "mouse_click",
    "mouse_drag",
    "mouse_scroll",
    "keyboard_type",
    "keyboard_hotkey",
    "open_app",
    "open_url",
    "open_path",
  ]) {
    expect(isGuiStateMutationTool(t)).toBe(true);
  }
  for (const t of ["clipboard_write", "clipboard_read", "update_plan", "capture_screen", "wait"]) {
    expect(isGuiStateMutationTool(t)).toBe(false);
  }
});


test("pure-vision tool exposure and mid-run steer/cancel routing stay unobstructed", () => {
  // screen_sweep_sample exposed only when vision is enabled
  expect(getToolsForMode(true).some((t) => t.name === "screen_sweep_sample")).toBe(true);
  expect(getToolsForMode(false).some((t) => t.name === "screen_sweep_sample")).toBe(false);

  // Mid-run natural step modification and cancellation phrases route immediately to steer / cancel
  for (const phrase of ["改一下步骤，存到桌面", "不用做第二步了，跳过", "修改一下要求，只看标题"]) {
    expect(classifyRealtimeInterruption(phrase, { hasActiveTask: true })).toBe("steer");
  }
  for (const phrase of ["算了不做了", "取消任务", "停下来", "不用继续了"]) {
    expect(classifyRealtimeInterruption(phrase, { hasActiveTask: true })).toBe("cancel");
  }
});


test("Agent concurrent tool scheduler parallelizes contiguous read-only calls while keeping GUI mutations strictly serial", async () => {
  expect(isConcurrentSafeTool("web_search")).toBe(true);
  expect(isConcurrentSafeTool("web_fetch")).toBe(true);
  expect(isConcurrentSafeTool("kb_search")).toBe(true);
  expect(isConcurrentSafeTool("kb_read")).toBe(true);
  expect(isConcurrentSafeTool("memory_search")).toBe(true);
  expect(isConcurrentSafeTool("load_skill")).toBe(true);
  expect(isConcurrentSafeTool("knowledge_search")).toBe(true);
  expect(isConcurrentSafeTool("get_ui_tree")).toBe(false);
  expect(isConcurrentSafeTool("mouse_click")).toBe(false);
  expect(isConcurrentSafeTool("keyboard_type")).toBe(false);
  expect(isConcurrentSafeTool("run_shell")).toBe(false);

  const groups = partitionToolCallBatch([
    { id: "c1", name: "web_search", arguments: { query: "a" } },
    { id: "c2", name: "web_search", arguments: { query: "b" } },
    { id: "c3", name: "knowledge_search", arguments: { query: "c" } },
    { id: "c4", name: "mouse_click", arguments: { x: 10, y: 20 } },
    { id: "c5", name: "web_fetch", arguments: { url: "https://a.test" } },
    { id: "c6", name: "web_fetch", arguments: { url: "https://b.test" } },
  ]);
  expect(groups.length).toBe(3);
  expect(groups[0].parallel).toBe(true);
  expect(groups[0].calls.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
  expect(groups[1].parallel).toBe(false);
  expect(groups[1].calls.map((c) => c.id)).toEqual(["c4"]);
  expect(groups[2].parallel).toBe(true);
  expect(groups[2].calls.map((c) => c.id)).toEqual(["c5", "c6"]);

  // Bounded concurrency preserves exact output order while respecting concurrency ceiling
  let active = 0;
  let peak = 0;
  const out = await runWithConcurrencyLimit([30, 10, 25, 5, 15, 5], 3, async (delayMs, idx) => {
    active += 1;
    if (active > peak) peak = active;
    await new Promise((r) => setTimeout(r, delayMs));
    active -= 1;
    return `r${idx}`;
  });
  expect(peak).toBe(3);
  expect(out).toEqual(["r0", "r1", "r2", "r3", "r4", "r5"]);
});


test("formatProtectedWindowsNotice surfaces NSWindowSharingNone windows (e.g. WeChat) clearly", async () => {
  const { formatProtectedWindowsNotice } = await import("../../src/agent/runtime");
  expect(formatProtectedWindowsNotice([])).toBe("");
  expect(formatProtectedWindowsNotice(undefined)).toBe("");

  const notice = formatProtectedWindowsNotice([
    {
      appName: "微信",
      bundleId: "com.tencent.xinWeChat",
      windowTitle: "微信",
      pid: 13795,
      screenIndex: 1,
      logicalX: 189,
      logicalY: 136,
      logicalWidth: 1039,
      logicalHeight: 692,
      normX1: 125,
      normY1: 138,
      normX2: 812,
      normY2: 843,
    },
  ]);
  expect(notice).toContain("SCREEN-CAPTURE PROTECTED WINDOW");
  expect(notice).toContain("微信");
  expect(notice).toContain("(125,138)-(812,843)");
  expect(notice).toContain("NSWindowSharingNone");
  expect(notice).toContain("standalone window");
});


test("shouldConfirmHumanTakeover requires sustained movement or deliberate drag/large sweep to prevent false pauses", () => {
  // No movement -> resets streak
  expect(shouldConfirmHumanTakeover({ moved: false, distance: 45 }, 1)).toEqual({
    confirm: false,
    nextStreak: 0,
  });

  // Single moderate displacement (190px) -> wait for second confirmation tick instead of instant pause
  const first = shouldConfirmHumanTakeover(
    { moved: true, distance: 195, physicalEventVerified: true, physicalMoveEvents: 4 },
    0,
  );
  expect(first).toEqual({ confirm: false, nextStreak: 1 });

  // Second consecutive displaced tick -> confirms genuine takeover
  const second = shouldConfirmHumanTakeover(
    { moved: true, distance: 210, physicalEventVerified: true, physicalMoveEvents: 7 },
    first.nextStreak,
  );
  expect(second.confirm).toBe(true);
  expect(second.reason).toBe("sustained_move");

  // Large deliberate sweep (>=320px with >=6 physical HID move events) -> confirms immediately
  const bigSweep = shouldConfirmHumanTakeover(
    { moved: true, distance: 380, physicalEventVerified: true, physicalMoveEvents: 9 },
    0,
  );
  expect(bigSweep.confirm).toBe(true);
  expect(bigSweep.reason).toBe("large_sweep");

  // Single-tick big jump with too few physical events (e.g. glitch) -> still waits for 2nd tick
  const glitchJump = shouldConfirmHumanTakeover(
    { moved: true, distance: 380, physicalEventVerified: true, physicalMoveEvents: 4 },
    0,
  );
  expect(glitchJump.confirm).toBe(false);
  expect(glitchJump.nextStreak).toBe(1);

  // Explicit physical drag/displaced click -> confirms immediately
  const dragOrClick = shouldConfirmHumanTakeover(
    {
      moved: true,
      distance: 90,
      physicalEventVerified: true,
      physicalMoveEvents: 2,
      physicalDragOrClick: true,
    },
    0,
  );
  expect(dragOrClick.confirm).toBe(true);
  expect(dragOrClick.reason).toBe("drag_or_click");
});
