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


test("parses inline [POINT:x,y:label:screenN] tags, detects image MIME, and defaults PTT to Right Option", () => {
  const p1 = parsePointTag("点击右上角的发送按钮即可。 [POINT:1120,48:发送按钮]");
  expect(p1.spokenText).toBe("点击右上角的发送按钮即可。");
  expect(p1.x).toBe(1120);
  expect(p1.y).toBe(48);
  expect(p1.label).toBe("发送按钮");
  expect(p1.screenNumber).toBeNull();

  const p2 = parsePointTag("在副屏终端里执行命令 [POINT:420,310:终端窗口:screen2]");
  expect(p2.spokenText).toBe("在副屏终端里执行命令");
  expect(p2.x).toBe(420);
  expect(p2.y).toBe(310);
  expect(p2.label).toBe("终端窗口");
  expect(p2.screenNumber).toBe(2);

  const pNone = parsePointTag("这是一个概念性问题。 [POINT:none]");
  expect(pNone.spokenText).toBe("这是一个概念性问题。");
  expect(pNone.x).toBeNull();
  expect(pNone.y).toBeNull();

  // Handles trailing punctuation after [POINT:...] and strips incomplete streaming tag cleanly
  const pPunct = parsePointTag("微信就在底部程序坞 [POINT:748,982:微信]。");
  expect(pPunct.x).toBe(748);
  expect(pPunct.y).toBe(982);
  expect(pPunct.label).toBe("微信");
  expect(pPunct.spokenText).toBe("微信就在底部程序坞 。");

  const pPartial = parsePointTag("微信就在底部程序坞 [POINT:748,");
  expect(pPartial.x).toBeNull();
  expect(pPartial.spokenText).toBe("微信就在底部程序坞");

  expect(detectImageMimeType("iVBORw0KGgoAAAANSUhEUg==")).toBe("image/png");
  expect(detectImageMimeType("/9j/4AAQSkZJRgABAQ==")).toBe("image/jpeg");

  expect(DEFAULT_PTT_HOTKEY.mode).toBe("single_modifier");
  expect(DEFAULT_PTT_HOTKEY.keyCode).toBe(61);
  expect(DEFAULT_PTT_HOTKEY.label).toBe("右 ⌥");
  expect(settings().pttHotkey.keyCode).toBe(61);
  expect(formatHotkeySymbol("右侧 Option")).toBe("右 ⌥");
  expect(formatHotkeySymbol("Option + Space")).toBe("⌥ Space");
  expect(formatHotkeySymbol("Ctrl + Shift + Space")).toBe("⌃ ⇧ Space");
  expect(formatHotkeySymbol("右侧 Command")).toBe("右 ⌘");
  expect(formatHotkeySymbol("Ctrl+Space")).toBe("⌃ Space");
  expect(formatHotkeySymbol("Esc")).toBe("⎋");
  expect(formatHotkeySymbol("CMD + SHIFT + 3")).toBe("⌘ ⇧ 3");
  expect(splitHotkeyTokens("右侧 Option")).toEqual(["右 ⌥"]);
  expect(splitHotkeyTokens("Option + Space")).toEqual(["⌥", "Space"]);
  expect(splitHotkeyTokens("Ctrl + Shift + Space")).toEqual(["⌃", "⇧", "Space"]);
  expect(splitHotkeyTokens("Esc")).toEqual(["⎋"]);
  expect(splitHotkeyTokens("CMD + SHIFT + 3")).toEqual(["⌘", "⇧", "3"]);
  expect(splitHotkeyTokens("fn")).toEqual(["fn"]);
  expect(splitHotkeyTokens("")).toEqual([]);
  expect(DARK_THEME.keycapHeight).toBe(20);
  expect(LIGHT_THEME.keycapHeight).toBe(20);
  expect(DARK_THEME.bgKeycap).toBeTruthy();
  expect(LIGHT_THEME.bgKeycap).toBeTruthy();
});


test("parses voice tone tags and supports cache-first trajectory replay", () => {
  const parsed = parseVoiceToneTag("搞定，已经帮你打开了。[TONE:轻松带点笑意]");
  expect(parsed.cleanText).toBe("搞定，已经帮你打开了。");
  expect(parsed.toneInstruct).toBe("轻松带点笑意");

  const cached = getReplayableCachedSteps([
    {
      id: "o1",
      kind: "open",
      label: "打开应用 Safari",
      tool: "open_app",
      args: { name: "Safari" },
      timestamp: 2,
    },
    {
      id: "c1",
      kind: "click",
      label: "点击提交",
      tool: "mouse_click",
      args: { button: "left", clicks: 1 },
      logicalX: 600,
      logicalY: 400,
      timestamp: 3,
    },
    {
      id: "a1",
      kind: "annotate",
      label: '画圈引导 "微信"',
      tool: "annotate_screen",
      args: { label: "微信" },
      logicalX: 716,
      logicalY: 390,
      timestamp: 4,
    },
  ]);
  expect(cached.length).toBe(3);
  expect(cached.map((s) => s.tool)).toEqual(["open_app", "mouse_click", "annotate_screen"]);

  expect(
    resolveReplaySpokenOutcome(
      {
        title: "帮我看一下我微信在哪。",
        prompt: "帮我看一下我微信在哪。",
        lastOutcome: "微信就在屏幕底部的程序坞里，已经给你圈出来了。",
      },
      2,
    ),
  ).toBe("微信就在屏幕底部的程序坞里，已经给你圈出来了。");

  expect(
    resolveReplaySpokenOutcome(
      {
        title: "你打开我的微信吧。",
        prompt: "你打开我的微信吧。",
        lastOutcome: "",
      },
      1,
    ),
  ).toContain("你打开我的微信吧");

  // Single-session long trajectory prompt chaining (deduplicates & replaces placeholder)
  expect(appendSessionPrompt("实时语音任务", "打开微信")).toBe("打开微信");
  expect(appendSessionPrompt("打开微信", "搜索 OpenAI")).toBe("打开微信 → 搜索 OpenAI");
  expect(appendSessionPrompt("打开微信 → 搜索 OpenAI", "搜索 OpenAI")).toBe("打开微信 → 搜索 OpenAI");
});


test("StreamingSpeechChunker splits first clause aggressively, extracts POINT/TONE, and strips code blocks", () => {
  const clauses: Array<{ clause: string; tone: string | null }> = [];
  const points: Array<{ x: number | null; y: number | null; label: string | null }> = [];
  const chunker = new StreamingSpeechChunker({
    onClause: (clause, tone) => clauses.push({ clause, tone }),
    onPoint: (pt) => points.push({ x: pt.x, y: pt.y, label: pt.label }),
  });

  chunker.push("[TONE:轻松巴适]");
  chunker.push("要得没问题，我马上帮你点开");
  chunker.push("这个设置按钮！");
  chunker.push(" [POINT:420,180:设置] ");
  chunker.push("```ts\nconst x = 1;\n```");
  chunker.push("搞定了，你看下。");
  const finalDisplay = chunker.flush();

  expect(points.length).toBe(1);
  expect(points[0]).toEqual({ x: 420, y: 180, label: "设置" });
  expect(clauses.length).toBeGreaterThanOrEqual(2);
  expect(clauses[0].clause).toBe("要得没问题，");
  expect(clauses[0].tone).toBe("轻松巴适");
  expect(clauses.some((c) => c.clause.includes("const x"))).toBe(false);
  expect(finalDisplay.includes("[POINT")).toBe(false);
  expect(finalDisplay.includes("[TONE")).toBe(false);
});


test("LOCAL_VOICE_PROFILES keeps voice metadata without hardcoded dialect prompt rules or slang examples", () => {
  const eric = getVoiceDialectProfile("Eric");
  expect(eric.id).toBe("Eric");
  expect(eric.isDialect).toBe(true);
  expect(eric.dialectLabel.includes("四川话")).toBe(true);
  expect(eric.systemStylePrompt).toBe("");
  expect(eric.previewStory.includes("vintage pocket watch")).toBe(true);
  expect(eric.previewStory.includes("修巴适")).toBe(false);
  expect(eric.liveSpeechInstruct.includes("摆龙门阵")).toBe(false);
  expect(inferContextVoiceInstruct("你好", "", "Eric")).toBe(eric.liveSpeechInstruct);
  expect(inferContextVoiceInstruct("报错了没找到", "", "Eric")).toContain("沉稳平和");

  const dylan = getVoiceDialectProfile("Dylan");
  expect(dylan.isDialect).toBe(true);
  expect(dylan.dialectLabel.includes("北京话")).toBe(true);
  expect(dylan.systemStylePrompt).toBe("");
  expect(dylan.previewStory.includes("拾掇利索")).toBe(false);
  expect(dylan.liveSpeechInstruct.includes("北京话")).toBe(false);

  const vivian = LOCAL_VOICE_PROFILES.vivian;
  expect(vivian.isDialect).toBe(false);
  expect(vivian.previewStory.includes("neon lights")).toBe(true);
});


test("StreamingSpeechChunker handles split code fences across deltas and hides incomplete inline tags", () => {
  const clauses: string[] = [];
  const chunker = new StreamingSpeechChunker({
    onClause: (c) => clauses.push(c),
  });

  // Incomplete tag during streaming must not flicker raw `[POINT:...` into displayText
  const partialDisplay = chunker.push("你看右上角[POINT:420,18");
  expect(partialDisplay).toBe("你看右上角");
  const fullDisplay = chunker.push("0:按钮]这里，``");
  expect(fullDisplay).toBe("你看右上角这里，``");

  // Split triple backtick code fence across deltas (` `` ` + `` `ts\n... ``) must be suppressed from speech
  chunker.push("`ts\nconst secret = 123;\n``");
  chunker.push("`这就看清楚了。");
  chunker.flush();

  const joined = clauses.join("");
  expect(joined.includes("secret")).toBe(false);
  expect(joined.includes("你看右上角这里")).toBe(true);
  expect(joined.includes("这就看清楚了")).toBe(true);
});


test("live screen-share mode omits capture_screen for pure real-time screen watching and defaults to execution mode", () => {
  const normalVisionTools = getToolsForMode(true).map((t) => t.name);
  const liveSharedTools = getToolsForMode(true, { liveScreenShare: true });
  const liveNames = liveSharedTools.map((t) => t.name);

  expect(normalVisionTools.includes("capture_screen")).toBe(true);
  expect(liveNames.includes("capture_screen")).toBe(false);
  expect(liveNames.includes("wait")).toBe(true);
  expect(liveSharedTools.find((t) => t.name === "wait")?.description).toContain("live screen stream");
  expect(liveNames.includes("mouse_click")).toBe(true);
  expect(liveNames.includes("keyboard_type")).toBe(true);
  expect(liveNames.includes("get_ui_tree")).toBe(false);
  expect(getToolsForMode(false, { liveScreenShare: true }).some((t) => t.name === "capture_screen")).toBe(false);
  expect(settings().interactionMode).toBe("execution");
  expect(settings().autoSpeakOutcome).toBe(false);
  // Execution Mode omits wait_for_speech tool and strips wait_for_speech arg from desktop tools
  expect(liveNames.includes("wait_for_speech")).toBe(false);
  const clickProps = (liveSharedTools.find((t) => t.name === "mouse_click")?.parameters as { properties?: Record<string, unknown> })?.properties;
  expect(clickProps && "wait_for_speech" in clickProps).toBe(false);
  // Voice Mode retains wait_for_speech tool and parameter
  const voiceTools = getToolsForMode(true, { liveScreenShare: true, executionMode: false });
  expect(voiceTools.some((t) => t.name === "wait_for_speech")).toBe(true);
  const voiceClickProps = (voiceTools.find((t) => t.name === "mouse_click")?.parameters as { properties?: Record<string, unknown> })?.properties;
  expect(voiceClickProps && "wait_for_speech" in voiceClickProps).toBe(true);
});


test("parseVoiceToneTag/parsePointTag preserve Markdown newlines and extractSpokenSummary stays concise without stopping on '如下：'", () => {
  const md = [
    "[TONE:轻松自然]兄弟，你当前屏幕上主要开着 Antigravity，正在看 Halo 项目的开发收尾总结，整体布局如下：",
    "",
    "### 1. 主窗口：Antigravity",
    "",
    "- 自动续推优化：在 `runLoop` 统一加了保护。",
    "  - `local-live.ts`：松绑全双工实时说话。",
    "  - `runner.ts`：修好了打断静音 Bug。",
    "",
    "### 2. 屏幕周边顺带能看到的",
    "- 左侧边栏缩着一个 Chrome 窗口。",
  ].join("\n");

  const parsedTone = parseVoiceToneTag(md);
  expect(parsedTone.toneInstruct).toBe("轻松自然");
  expect(parsedTone.cleanText.includes("\n\n### 1. 主窗口")).toBe(true);
  expect(parsedTone.cleanText.includes("\n  - `local-live.ts`")).toBe(true);

  const parsedPoint = parsePointTag(`${parsedTone.cleanText}\n[POINT:100,200:设置]`);
  expect(parsedPoint.spokenText.includes("\n\n### 2. 屏幕周边")).toBe(true);

  // Legacy flattened text repair for old trajectory cards
  const legacyFlattened =
    "整体布局如下： ### 1. 主窗口：Antigravity 说话： - local-live.ts: 改动完成。 ### 2. 屏幕周边";
  const repaired = normalizeMarkdownForDisplay(legacyFlattened);
  expect(repaired.includes("整体布局如下：\n\n### 1. 主窗口")).toBe(true);
  expect(repaired.includes("说话：\n- local-live.ts:")).toBe(true);
  expect(repaired.includes("。\n\n### 2. 屏幕周边")).toBe(true);

  // Spoken summary must be short, never cut off at "如下：" or "1.", and finish cleanly
  const spoken = extractSpokenSummary(parsedTone.cleanText);
  expect(spoken.length).toBeGreaterThan(15);
  expect(spoken.length).toBeLessThanOrEqual(100);
  expect(spoken.endsWith("如下：")).toBe(false);
  expect(spoken.endsWith("如下。")).toBe(false);
  expect(spoken.includes("如下")).toBe(false);
  expect(spoken.includes("Antigravity")).toBe(true);
});


test("voice readiness summary exposes optional SenseVoice/Qwen3/TTS packs and adapts cleanly to Execution vs Voice mode", () => {
  expect(LOCAL_VOICE_MODEL_META.asr_fast.modelTag).toBe("SenseVoice-Small-int8");
  expect(LOCAL_VOICE_MODEL_META.asr_fast.required).toBe(false);
  expect(LOCAL_VOICE_MODEL_META.asr.modelTag).toBe("Qwen3-ASR-0.6B");
  expect(LOCAL_VOICE_MODEL_META.asr.required).toBe(false);
  expect(LOCAL_VOICE_MODEL_META.tts.modelTag).toBe("Qwen3-TTS-1.7B-8bit");
  expect(LOCAL_VOICE_MODEL_META.tts.required).toBe(false);
  expect(Object.keys(LOCAL_VOICE_MODEL_META)).toEqual(["asr_fast", "asr", "tts"]);

  const baseModel = (
    id: "asr_fast" | "asr" | "tts",
    status: "not_downloaded" | "downloading" | "ready" | "error",
    progress = 0,
  ) => ({
    id,
    name: LOCAL_VOICE_MODEL_META[id].title,
    status,
    downloadedBytes: status === "ready" ? 1_000_000 : 0,
    totalBytes: 1_000_000,
    progress,
    speedBytesPerSec: 0,
    sourceLabel: "",
    currentFile: "",
    error: status === "error" ? "网络中断" : null,
  });

  // Execution mode: ready as soon as ANY ASR pack (SenseVoice or Qwen3) is ready; TTS is optional!
  const execReadyWithSenseVoice = getVoiceReadinessSummary(
    {
      asrFast: baseModel("asr_fast", "ready", 1),
      asr: baseModel("asr", "not_downloaded"),
      tts: baseModel("tts", "not_downloaded"),
      recording: false,
      speaking: false,
      voices: [],
    },
    { voiceMode: false },
  );
  expect(execReadyWithSenseVoice.ready).toBe(true);
  expect(execReadyWithSenseVoice.readyRequiredCount).toBe(1);

  // Voice mode: requires 1 ASR + TTS
  const bothMissing = getVoiceReadinessSummary(
    {
      asrFast: baseModel("asr_fast", "not_downloaded"),
      asr: baseModel("asr", "not_downloaded"),
      tts: baseModel("tts", "not_downloaded"),
      recording: false,
      speaking: false,
      voices: [],
    },
    { voiceMode: true },
  );
  expect(bothMissing.ready).toBe(false);
  expect(bothMissing.readyRequiredCount).toBe(0);
  expect(bothMissing.actionLabel).toBe("去下载");

  const oneMissing = getVoiceReadinessSummary(
    {
      asrFast: baseModel("asr_fast", "not_downloaded"),
      asr: baseModel("asr", "ready", 1),
      tts: baseModel("tts", "not_downloaded"),
      recording: false,
      speaking: false,
      voices: [],
    },
    { voiceMode: true },
  );
  expect(oneMissing.ready).toBe(false);
  expect(oneMissing.readyRequiredCount).toBe(1);
  expect(oneMissing.headline).toContain("语音播报");

  const downloading = getVoiceReadinessSummary(
    {
      asrFast: baseModel("asr_fast", "not_downloaded"),
      asr: baseModel("asr", "downloading", 0.4),
      tts: baseModel("tts", "downloading", 0.2),
      recording: false,
      speaking: false,
      voices: [],
    },
    { voiceMode: true },
  );
  expect(downloading.downloading).toBe(true);
  expect(Math.round(downloading.progress * 100)).toBe(30);

  const errored = getVoiceReadinessSummary(
    {
      asrFast: baseModel("asr_fast", "not_downloaded"),
      asr: baseModel("asr", "error"),
      tts: baseModel("tts", "ready", 1),
      recording: false,
      speaking: false,
      voices: [],
    },
    { voiceMode: true },
  );
  expect(errored.hasError).toBe(true);
  expect(errored.actionLabel).toBe("去重试");

  const ready = getVoiceReadinessSummary(
    {
      asrFast: baseModel("asr_fast", "ready", 1),
      asr: baseModel("asr", "not_downloaded"),
      tts: baseModel("tts", "ready", 1),
      recording: false,
      speaking: false,
      voices: [],
    },
    { voiceMode: true },
  );
  expect(ready.ready).toBe(true);
  expect(ready.readyRequiredCount).toBe(2);
});


test("shouldAutoClosePttSession closes standalone PTT only when completely idle and never closes live calls", async () => {
  const { shouldAutoClosePttSession } = await import("../../src/agent/runtime");

  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "ptt",
      pttHolding: false,
      isTurnBusy: false,
      hasSideReply: false,
      isAsrBusy: false,
      voiceTakeoverPaused: false,
    }),
  ).toBe(true);

  // Never auto-close full-duplex live calls
  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "live",
      pttHolding: false,
      isTurnBusy: false,
      hasSideReply: false,
      isAsrBusy: false,
      voiceTakeoverPaused: false,
    }),
  ).toBe(false);

  // Never auto-close while user is holding PTT again, turn is running, ASR is transcribing, or paused for takeover
  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "ptt",
      pttHolding: true,
      isTurnBusy: false,
      hasSideReply: false,
      isAsrBusy: false,
      voiceTakeoverPaused: false,
    }),
  ).toBe(false);
  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "ptt",
      pttHolding: false,
      isTurnBusy: true,
      hasSideReply: false,
      isAsrBusy: false,
      voiceTakeoverPaused: false,
    }),
  ).toBe(false);
  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "ptt",
      pttHolding: false,
      isTurnBusy: false,
      hasSideReply: false,
      isAsrBusy: true,
      voiceTakeoverPaused: false,
    }),
  ).toBe(false);
  expect(
    shouldAutoClosePttSession({
      liveActive: true,
      sessionMode: "ptt",
      pttHolding: false,
      isTurnBusy: false,
      hasSideReply: false,
      isAsrBusy: false,
      voiceTakeoverPaused: true,
    }),
  ).toBe(false);
});


test("StreamingSpeechChunker avoids hanging connector fragments and resolveBeatClauseInstruct preserves beat tone + mood shifts", () => {
  expect(isHangingClauseFragment("如果，")).toBe(true);
  expect(isHangingClauseFragment("我先把，")).toBe(true);
  expect(isHangingClauseFragment("然后把，")).toBe(true);
  expect(isHangingClauseFragment("我先把标题写进去，")).toBe(false);
  expect(isHangingClauseFragment("要得没问题，")).toBe(false);

  const clauses: string[] = [];
  const chunker = new StreamingSpeechChunker({
    onClause: (c) => clauses.push(c),
  });
  chunker.push("我先把，第一段会议纪要写进备忘录，然后把日期和负责人也顺手补齐。");
  chunker.flush();
  // Must NOT slice at the awkward hanging comma right after "我先把，"
  expect(clauses[0]).toBe("我先把，第一段会议纪要写进备忘录，");
  expect(clauses[1]).toBe("然后把日期和负责人也顺手补齐。");

  // Beat tone locking keeps cohesive prosody within a beat while honoring emotional mood shifts
  const first = resolveBeatClauseInstruct({
    clause: "我先点这里把标题写进去。",
    voiceId: "Vivian",
  });
  expect(first.instruct).toContain("清晰干脆");
  const second = resolveBeatClauseInstruct({
    clause: "这一行顺便加上时间。",
    lockedBeatInstruct: first.nextLockedBeatInstruct,
    voiceId: "Vivian",
  });
  // Locked to opening beat tone — no mid-sentence prosody whiplash!
  expect(second.instruct).toBe(first.instruct);
  expect(hasStrongMoodShift("要不要我顺便发出去？")).toBe(true);
  const third = resolveBeatClauseInstruct({
    clause: "要不要我顺便发出去？",
    lockedBeatInstruct: second.nextLockedBeatInstruct,
    voiceId: "Vivian",
  });
  expect(third.instruct).toContain("语尾轻轻上扬");

  const bridge = buildContinuityVoiceInstruct("轻松明快");
  expect(bridge).toContain("接着往下说");
});
