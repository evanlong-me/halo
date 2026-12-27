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


test("displays per-session token badges and timeline telemetry in redesigned trajectory UI", async () => {
  const now = Date.now();
  // Pure zero-redundancy step presentation checks
  expect(
    presentTrajectoryStep({
      id: "p1",
      kind: "hotkey",
      label: "快捷键 cmd+t",
      tool: "keyboard_hotkey",
      args: { keys: ["cmd", "t"] },
      app: "Google Chrome",
      timestamp: now,
    }),
  ).toEqual({
    kind: "hotkey",
    primaryText: "",
    keycaps: "⌘ T",
    isValueText: false,
    qualifier: "",
    appBadge: "Google Chrome",
  });
  expect(
    presentTrajectoryStep({
      id: "p2",
      kind: "type",
      label: '输入 "https://www.douyin.com"',
      tool: "keyboard_type",
      args: { text: "https://www.douyin.com", press_enter: true },
      app: "Google Chrome",
      timestamp: now,
    }),
  ).toEqual({
    kind: "type",
    primaryText: "https://www.douyin.com",
    keycaps: "↵",
    isValueText: true,
    qualifier: "",
    appBadge: "Google Chrome",
  });
  expect(
    presentTrajectoryStep({
      id: "p3",
      kind: "open",
      label: "打开链接 https://www.douyin.com",
      tool: "open_url",
      args: { url: "https://www.douyin.com" },
      timestamp: now,
    }),
  ).toEqual({
    kind: "open",
    primaryText: "https://www.douyin.com",
    keycaps: "",
    isValueText: true,
    qualifier: "",
    appBadge: "",
  });
  expect(
    presentTrajectoryStep({
      id: "p4",
      kind: "open",
      label: "打开应用 Safari",
      tool: "open_app",
      args: { name: "Safari" },
      app: "Safari",
      timestamp: now,
    }),
  ).toEqual({
    kind: "open",
    primaryText: "打开 Safari",
    keycaps: "",
    isValueText: false,
    qualifier: "",
    appBadge: "",
  });

  const seeded: AgentSession[] = [
    {
      id: "agent_seeded_tok",
      title: "打开 Safari 搜索 Halo",
      prompt: "打开 Safari 搜索 Halo",
      mode: "control",
      createdAt: now - 3000,
      updatedAt: now,
      stepCount: 3,
      lastOutcome: "已在 Safari 中完成搜索。",
      lastDurationMs: 2400,
      tokenUsage: {
        inputTokens: 1200,
        outputTokens: 350,
        totalTokens: 1550,
        cachedTokens: 200,
        calls: 1,
        estimated: false,
        model: "gpt-6.2-sol",
      },
      recordedSteps: [
        {
          id: "st_hotkey",
          kind: "hotkey",
          label: "快捷键 cmd+t",
          tool: "keyboard_hotkey",
          args: { keys: ["cmd", "t"] },
          app: "Safari",
          timestamp: now - 2500,
        },
        {
          id: "st_click",
          kind: "click",
          label: "点击地址栏",
          tool: "mouse_click",
          args: { button: "left" },
          logicalX: 480,
          logicalY: 64,
          app: "Safari",
          timestamp: now - 2000,
        },
        {
          id: "st_type",
          kind: "type",
          label: '输入 "Halo"',
          tool: "keyboard_type",
          args: { text: "Halo", press_enter: true },
          app: "Safari",
          timestamp: now - 1000,
        },
      ],
    },
    {
      id: "agent_seeded_local_tok",
      title: "本地 Ollama 整理备忘",
      prompt: "用本地模型整理备忘",
      mode: "control",
      createdAt: now - 5000,
      updatedAt: now - 4000,
      stepCount: 0,
      lastOutcome: "已整理完成。",
      lastDurationMs: 1200,
      tokenUsage: {
        inputTokens: 8000,
        outputTokens: 1999,
        totalTokens: 9999,
        cachedTokens: 0,
        calls: 2,
        estimated: false,
        model: "qwen3:8b",
      },
      recordedSteps: [],
    },
  ];

  const app = await open("./App.tsx", {
    storage: { "halo.agents.v1": JSON.stringify(seeded) },
  });
  await app.waitFor("打开 Safari 搜索 Halo", { timeout: 3000 });
  expect(app.texts()).toContain("最近轨迹");
  expect(app.texts()).toContain("1 条轨迹");
  expect(app.texts()).toContain("1.6k tok");
  expect(app.texts()).toContain("3 步");
  expect(app.texts()).toContain("2.4s");

  await app.press("打开 Safari 搜索 Halo");
  await app.waitFor("Token 消耗", { timeout: 3000 });
  expect(app.texts()).toContain("Token 消耗");
  expect(app.texts()).toContain("1.6k tok");
  expect(app.texts()).toContain("新增输入");
  expect(app.texts()).toContain("缓存读取");
  expect(app.texts()).toContain("缓存命中 17%");
  expect(app.texts()).toContain("输出");
  expect(app.texts()).toContain("操作步数");
  expect(app.texts()).toContain("耗时");
  expect(app.texts()).toContain("1 次调用");
  expect(app.texts()).toContain("操作轨迹");
  // Hotkey renders keycaps directly without redundant "快捷键 cmd+t" copy
  expect(app.texts()).toContain("⌘");
  expect(app.texts()).toContain("T");
  expect(app.texts()).not.toContain("快捷键 cmd+t");
  expect(app.texts()).not.toContain("快捷键 · Safari");
  // Click and type render cleanly without redundant action-kind prefix on right
  expect(app.texts()).toContain("点击地址栏");
  expect(app.texts()).toContain("Halo");
  expect(app.texts()).toContain("↵");
  expect(app.texts()).toContain("Safari");
  expect(app.texts()).not.toContain("点击 · Safari");
  expect(app.texts()).not.toContain("输入 · Safari");
  expect(app.texts()).not.toContain('输入 "Halo"');
  expect(app.texts().some((t) => t.includes("480") && t.includes("64"))).toBe(false);

  // Verify trajectory list cumulative total & local-model detail exclude local model tokens
  await app.press("返回");
  await app.waitFor("轨迹", { timeout: 3000 });
  await app.press("轨迹");
  await app.waitFor("本地 Ollama 整理备忘", { timeout: 3000 });
  expect(app.texts()).toContain("2 条 · 累计 1.6k tok");
  expect(app.texts()).not.toContain("10k tok");
  expect(app.texts()).not.toContain("11.5k tok");
  await app.press("本地 Ollama 整理备忘");
  await app.waitFor("用本地模型整理备忘", { timeout: 3000 });
  expect(app.texts()).not.toContain("Token 消耗");
  expect(app.texts()).not.toContain("qwen3:8b");
});


test("shows only latest 3 trajectories on Home and opens dedicated Trajectories page with filters & detail", async () => {
  const now = Date.now();
  const seeded: AgentSession[] = [
    {
      id: "traj_1",
      title: "最新任务一：打开 Safari",
      prompt: "打开 Safari 查天气",
      mode: "control",
      createdAt: now - 5000,
      updatedAt: now - 1000,
      stepCount: 1,
      lastOutcome: "已打开 Safari",
      recordedSteps: [
        {
          id: "s1",
          kind: "open",
          label: "打开 Safari",
          tool: "open_app",
          args: { app: "Safari" },
          app: "Safari",
          timestamp: now - 1000,
        },
      ],
    },
    {
      id: "traj_2",
      title: "最新任务二：实时语音聊天",
      prompt: "聊聊今天的安排",
      mode: "realtime",
      createdAt: now - 10000,
      updatedAt: now - 2000,
      stepCount: 0,
      lastOutcome: "已整理今日安排",
      recordedSteps: [],
    },
    {
      id: "traj_3",
      title: "最新任务三：查询汇率",
      prompt: "查一下美元汇率",
      mode: "control",
      createdAt: now - 15000,
      updatedAt: now - 3000,
      stepCount: 0,
      lastOutcome: "当前汇率约 7.2",
      recordedSteps: [],
    },
    {
      id: "traj_4",
      title: "较早任务四：整理微信文件",
      prompt: "打开微信下载目录并整理",
      mode: "control",
      createdAt: now - 20000,
      updatedAt: now - 4000,
      stepCount: 1,
      lastOutcome: "已整理 5 个文件",
      recordedSteps: [
        {
          id: "s4",
          kind: "click",
          label: "点击文件列表",
          tool: "mouse_click",
          args: { button: "left" },
          app: "WeChat",
          timestamp: now - 4000,
        },
      ],
    },
    {
      id: "traj_5",
      title: "较早任务五：备份笔记",
      prompt: "备份 Obsidian 笔记",
      mode: "control",
      createdAt: now - 25000,
      updatedAt: now - 5000,
      stepCount: 0,
      lastOutcome: "备份完成",
      recordedSteps: [],
    },
  ];

  // Unit-check multi-keyword search and keyword chips (4 fixed category tabs removed)
  expect(filterTrajectorySessions(seeded, "").length).toBe(5);
  expect(filterTrajectorySessions(seeded, "WeChat").map((s) => s.id)).toEqual(["traj_4"]);
  expect(filterTrajectorySessions(seeded, "Safari 天气").map((s) => s.id)).toEqual(["traj_1"]);
  expect(filterTrajectorySessions(seeded, "", "wechat").map((s) => s.id)).toEqual(["traj_4"]);
  expect(extractTopTrajectoryKeywords(seeded).map((k) => k.label)).toEqual(["Safari", "WeChat"]);

  const app = await open("./App.tsx", {
    storage: { "halo.agents.v1": JSON.stringify(seeded) },
  });
  await app.waitFor("最新任务一：打开 Safari", { timeout: 3000 });

  // Home prioritizes 快捷指令 first, then shows ONLY reusable desktop workflows (stepCount > 0) under "常用流程"
  expect(app.texts()).toContain("快捷指令");
  expect(app.texts()).toContain("最近轨迹");
  expect(app.texts()).toContain("最新任务一：打开 Safari");
  expect(app.texts()).toContain("较早任务四：整理微信文件");
  expect(app.texts()).not.toContain("最新任务二：实时语音聊天");
  expect(app.texts()).not.toContain("最新任务三：查询汇率");
  expect(app.texts()).not.toContain("较早任务五：备份笔记");
  expect(app.texts()).toContain("查看更多");
  expect(app.texts()).not.toContain("查看全部 5 条任务轨迹");
  expect(app.texts()).toContain("轨迹");

  // Open dedicated Trajectories page via top-right "查看更多"
  await app.press("查看更多");
  await app.waitFor("清空全部", { timeout: 3000 });
  expect(app.texts()).toContain("任务轨迹");
  // The 4 fixed category filter tabs ("全部" / "桌面流程" / "深度执行" / "实时协作") are removed
  expect(app.texts()).not.toContain("全部");
  expect(app.texts()).not.toContain("桌面流程");
  expect(app.texts()).not.toContain("对话");
  expect(app.texts()).toContain("Safari");
  expect(app.texts()).toContain("WeChat");
  expect(app.texts()).not.toContain("快捷指令");

  // Filter via top keyword chip ("WeChat")
  await app.press("WeChat");
  await app.waitFor("较早任务四：整理微信文件", { timeout: 3000 });
  expect(app.texts()).toContain("较早任务四：整理微信文件");
  expect(app.texts()).not.toContain("最新任务一：打开 Safari");
  expect(app.texts()).not.toContain("最新任务二：实时语音聊天");

  // Toggle chip off to restore all items
  await app.press("WeChat");
  await app.waitFor("最新任务一：打开 Safari", { timeout: 3000 });

  // Open detail directly inside dedicated page and return back to trajectory list
  await app.press("较早任务四：整理微信文件");
  await app.waitFor("返回轨迹列表", { timeout: 3000 });
  expect(app.texts()).toContain("任务详情");
  expect(app.texts()).toContain("打开微信下载目录并整理");
  expect(app.texts()).toContain("点击文件列表");
  expect(app.texts()).toContain("一键复用");

  await app.press("返回轨迹列表");
  await app.waitFor("清空全部", { timeout: 3000 });
  expect(app.texts()).toContain("较早任务四：整理微信文件");

  // Return to Home via page header back button
  await app.press("返回");
  await app.waitFor("快捷指令", { timeout: 3000 });
  expect(app.texts()).toContain("最新任务一：打开 Safari");
  expect(app.texts()).toContain("较早任务四：整理微信文件");

  // Also open dedicated page from footer "轨迹" button and test two-step clear all
  await app.press("轨迹");
  await app.waitFor("清空全部", { timeout: 3000 });
  await app.press("清空全部");
  await app.waitFor("确认清空", { timeout: 3000 });
  await app.press("确认清空");
  await app.waitFor("暂无任务轨迹", { timeout: 3000 });
  expect(app.texts()).toContain("暂无任务轨迹");
});


test("handles 10,000+ trajectories with fast indexed keyword filtering and virtualized rendering", async () => {
  const now = Date.now();
  const apps = ["Safari", "WeChat", "Terminal", "Finder", "Notes"];
  const bigList: AgentSession[] = Array.from({ length: 10_000 }, (_, i) => {
    const appName = apps[i % apps.length]!;
    const isDesktop = i % 3 !== 0;
    return {
      id: `bulk_${i}`,
      title: `批量轨迹 #${i} - ${appName}`,
      prompt: `在 ${appName} 中执行任务 ${i}`,
      mode: i % 5 === 0 ? "realtime" : "control",
      createdAt: now - i * 1000,
      updatedAt: now - i * 1000,
      stepCount: isDesktop ? 1 : 0,
      lastOutcome: i === 9876 ? "特殊命中目标：季度财报汇总" : `已完成任务 ${i}`,
      recordedSteps: isDesktop
        ? [
            {
              id: `st_${i}`,
              kind: "click",
              label: `点击 ${appName} 按钮`,
              tool: "mouse_click",
              args: { button: "left" },
              app: appName,
              timestamp: now - i * 1000,
            },
          ]
        : [],
    };
  });

  // Cold index + top keywords + multi-keyword filter on 10,000 sessions
  const topKws = extractTopTrajectoryKeywords(bigList);
  expect(topKws.length).toBeGreaterThan(0);
  expect(topKws.some((k) => k.label === "Safari")).toBe(true);

  const t0 = Date.now();
  const exactMatch = filterTrajectorySessions(bigList, "季度财报汇总 9876");
  const wechatHits = filterTrajectorySessions(bigList, "", "wechat");
  const elapsedMs = Date.now() - t0;

  expect(exactMatch.map((s) => s.id)).toEqual(["bulk_9876"]);
  expect(wechatHits.length).toBeGreaterThan(1000);
  expect(elapsedMs).toBeLessThan(250);

  // Verify end-to-end 10,000-item load + Home 3-item reusable workflow cap + virtualized <List> rendering
  const app = await open("./App.tsx", {
    storage: { "halo.agents.v1": JSON.stringify(bigList) },
  });
  await app.waitFor("批量轨迹 #1 - WeChat", { timeout: 5000 });
  // Home displays ONLY top 3 reusable desktop workflows (skipping 0-step #0 and #3)
  expect(app.texts()).toContain("最近轨迹");
  expect(app.texts()).not.toContain("批量轨迹 #0 - Safari");
  expect(app.texts()).toContain("批量轨迹 #1 - WeChat");
  expect(app.texts()).toContain("批量轨迹 #2 - Terminal");
  expect(app.texts()).toContain("批量轨迹 #4 - Notes");
  expect(app.texts()).not.toContain("批量轨迹 #3 - Finder");
  expect(app.texts()).toContain("查看更多");

  await app.press("查看更多");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("共 10000 条")), {
    timeout: 5000,
  });
  expect(app.texts()).toContain("批量轨迹 #0 - Safari");
  // Item #9876 is far below the viewport, so native <List> virtualization should NOT materialize it
  expect(app.texts()).not.toContain("批量轨迹 #9876 - WeChat");

  // Type multi-keyword query into top search bar and confirm instant match out of 10,000 rows
  await app.type("输入关键词筛选（支持空格分隔多个词）…", "季度财报汇总 9876");
  await app.waitFor("批量轨迹 #9876 - WeChat", { timeout: 3000 });
  expect(app.texts()).toContain("批量轨迹 #9876 - WeChat");
  expect(app.texts()).toContain("显示 1 / 10000 条");
});
