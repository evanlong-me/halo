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


test("renders unified voice-first Halo HUD with minimalist dual shortcut hints", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Halo");
  expect(
    app.texts().some(
      (t) =>
        t.startsWith("早安") ||
        t.startsWith("午安") ||
        t.startsWith("下午好") ||
        t.startsWith("晚上好") ||
        t.startsWith("夜深了"),
    ),
  ).toBe(false);
  expect(app.texts()).toContain("按住说话");
  expect(app.texts()).toContain("右 ⌥");
  expect(app.texts()).toContain("实时对话");
  expect(app.texts()).toContain("⌥");
  expect(app.texts()).toContain("Space");
  expect(app.texts()).toContain("快捷指令");
  expect(app.texts()).not.toContain("右侧 Option");
  expect(app.texts()).not.toContain("Option + Space");
  expect(app.texts()).not.toContain("说话");
  expect(app.texts()).not.toContain("发送");
  expect(app.texts()).not.toContain("操控");
  expect(app.texts()).not.toContain("实时");
  expect(app.texts()).not.toContain("智能防误打断");
  expect(app.texts()).not.toContain("播报免打断");
  expect(app.texts()).not.toContain("引导");
  expect(app.texts()).not.toContain("系统权限");
  expect(app.texts()).not.toContain("macOS 权限中心");
});


test("opens Agent settings and App settings as separate views and switches providers", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Agent");
  expect(app.texts()).toContain("软件设置");

  // 1. Agent Settings (model / memory / capabilities)
  await app.press("Agent");
  expect(app.texts()).toContain("Agent 设置");
  expect(app.texts()).toContain("模型分工");
  expect(app.texts()).toContain("主脑");
  expect(app.texts()).toContain("快速决策");
  expect(app.texts()).toContain("记忆整理");
  expect(app.texts()).toContain("思考深度");
  expect(app.texts()).not.toContain("操控思考");
  expect(app.texts()).toContain("极速");
  expect(app.texts()).toContain("账号与接口配置");
  expect(app.texts()).toContain("OpenAI · gpt-6.1-terra");
  expect(app.texts()).toContain("OpenAI · gpt-6-luna");
  expect(app.texts()).not.toContain("支持实时对话");
  expect(app.texts()).not.toContain("屏幕识图");
  expect(app.texts()).not.toContain("通话时协同操作");
  expect(app.texts()).not.toContain("语音快捷键");
  expect(app.texts()).not.toContain("操作速度");
  expect(app.texts()).not.toContain("操作音效");
  expect(app.texts()).not.toContain("最大步数");
  expect(app.texts()).not.toContain("快捷指令");
  expect(app.texts()).toContain("账号订阅与海外官方");
  expect(app.texts()).toContain("订阅与聚合网关");
  expect(app.texts()).toContain("国内官方");
  expect(app.texts()).toContain("自定义接口");
  expect(app.texts()).toContain("OpenAI");
  expect(app.texts()).toContain("Claude");
  expect(app.texts()).toContain("Gemini");
  expect(app.texts()).toContain("千问");
  expect(app.texts()).toContain("DeepSeek");
  expect(app.texts()).toContain("智谱 GLM");
  expect(app.texts()).toContain("Kimi");
  expect(app.texts()).toContain("豆包");
  expect(app.texts()).toContain("MiniMax");

  // Expand 主脑 two-pane picker: all providers support unified live voice + desktop control
  await app.press("OpenAI · gpt-6.1-terra");
  expect(app.texts()).toContain("刷新模型");
  await app.press("Claude >> nth=0");
  await app.press("claude-sonnet-5-5");
  expect(app.texts()).toContain("Claude · claude-sonnet-5-5");

  await app.press("Claude");
  expect(app.texts()).toContain("Anthropic (Claude)");

  await app.press("Gemini");
  expect(app.texts()).toContain("Google Gemini");

  await app.press("千问");
  expect(app.texts()).toContain("通义千问 (Qwen)");

  await app.press("DeepSeek");
  expect(app.texts()).not.toContain("deepseek-flash");

  // Verify Custom API form exposes complete URL + Key + Model Name + quick presets and accurate readiness
  await app.press("自定义接口");
  expect(app.texts()).toContain("待填写接口");
  expect(app.texts()).toContain("本地 Ollama");
  expect(app.texts()).toContain("接口地址");
  expect(app.texts()).toContain("API 密钥");
  expect(app.texts()).toContain("模型名称");
  expect(app.texts()).toContain("拉取列表");

  await app.press("OpenAI");

  await app.press("记忆");
  expect(app.texts()).toContain("记忆与偏好");
  expect(app.texts()).toContain("记住我的偏好");
  expect(app.texts()).not.toContain("交流风格");
  expect(app.texts()).not.toContain("对话后自动整理记忆");
  expect(app.texts()).not.toContain("海外");

  await app.press("能力");
  expect(app.texts()).toContain("联网搜索");
  expect(app.texts()).toContain("技能");
  expect(app.texts()).toContain("扩展工具");
  expect(app.texts()).not.toContain("SKILL.md");

  // 2. Quick-switch to separate App Settings (controls / audio / system)
  await app.press("软件设置");
  expect(app.texts()).toContain("软件设置");
  expect(app.texts()).not.toContain("移动鼠标自动暂停");
  expect(app.texts()).not.toContain("操作速度");
  expect(app.texts()).not.toContain("极速");
  expect(app.texts()).not.toContain("流畅");
  expect(app.texts()).not.toContain("演示");
  expect(app.texts()).not.toContain("跟随当前输入法打字");
  expect(app.texts()).not.toContain("独立模拟光标");
  expect(app.texts()).not.toContain("更新后会自动保留全部系统权限");
  expect(app.texts()).toContain("快捷键");
  expect(app.texts()).toContain("按 Esc 取消录制");
  expect(app.texts()).toContain("实时对话");
  expect(app.texts()).toContain("⌥");
  expect(app.texts()).toContain("Space");
  expect(app.texts()).toContain("按住说话");
  expect(app.texts()).toContain("右 ⌥");
  expect(app.texts()).toContain("显示或隐藏窗口");
  expect(app.texts()).toContain("停止或返回");
  expect(app.texts().filter((t) => t === "自定义按键").length).toBe(4);
  expect(app.texts()).not.toContain("已就绪");
  expect(app.texts()).not.toContain("模型与服务");
  expect(app.texts()).not.toContain("海外");
  expect(app.texts()).not.toContain("无感画面流 (1 FPS)");
  expect(app.texts()).not.toContain("严格零像素 UI 树");
  expect(app.texts()).not.toContain("最大步数");
  expect(app.texts()).not.toContain("快捷指令");

  await app.press("语音");
  expect(app.texts()).toContain("声音与音色");
  expect(app.texts()).toContain("语音音色");
  expect(app.texts()).toContain("Vivian");
  expect(app.texts()).toContain("试听");
  expect(app.texts()).not.toContain("方言口语协同");
  expect(app.texts()).toContain("交互模式");
  expect(app.texts()).toContain("执行模式");
  expect(app.texts()).toContain("语音模式");
  expect(app.texts()).toContain("操作音效");
  expect(app.texts()).toContain("离线语音包（按需可选）");
  expect(app.texts()).toContain("极速流式识别");
  expect(app.texts()).toContain("SenseVoice-Small-int8");
  expect(app.texts()).toContain("多语言高精度识别");
  expect(app.texts()).toContain("语音播报");
  expect(app.texts()).toContain("Qwen3-ASR-0.6B");
  expect(app.texts()).toContain("Qwen3-TTS-1.7B-8bit");
  expect(app.texts()).not.toContain("Qwen3-0.6B-GGUF");
  expect(app.texts()).not.toContain("智能节奏");
  // Ensure developer jargon stays hidden while concise offline model tags remain transparent
  const audioJoined = app.texts().join("\n");
  expect(audioJoined).not.toContain("Rust");
  expect(audioJoined).not.toContain("Token");
  expect(app.texts()).not.toContain("声纹锁定");
  expect(app.texts()).not.toContain("录入声纹");
  expect(app.texts()).not.toContain("Coral");

  await app.press("系统");
  expect(app.texts()).toContain("网络与代理");
  expect(app.texts()).toContain("跟随系统");
  expect(app.texts()).toContain("直连");
  expect(app.texts()).toContain("自定义代理");
  expect(app.texts()).toContain("检测连接");
  await app.press("自定义代理");
  expect(app.texts()).toContain("代理地址（HTTP / HTTPS / SOCKS5）");
  expect(app.texts()).toContain("不走代理的地址（绕过列表）");
  await app.press("跟随系统");
  expect(app.texts()).toContain("版本更新");
  expect(app.texts()).toContain("系统权限");
  expect(app.texts()).toContain("管理权限");
  expect(app.texts()).not.toContain("快捷键");
  expect(app.texts()).not.toContain("显示或隐藏窗口");
  expect(app.texts()).not.toContain("停止或返回");
  expect(app.texts().filter((t) => t === "自定义按键").length).toBe(0);
});


test("opens permissions view exclusively and shows core permissions", async () => {
  const app = await open("./App.tsx");
  const permLabel = app.texts().find((t) => /^权限 \d+\/\d+$/.test(t));
  expect(permLabel).toBeDefined();
  await app.press(permLabel!);
  await app.waitFor("辅助功能", { timeout: 5000 });
  expect(app.texts()).toContain("系统权限");
  expect(app.texts()).not.toContain("快捷指令");
  expect(app.texts()).toContain("一键授权");
  expect(app.texts()).toContain("在访达中显示");
  expect(app.texts()).toContain("复制路径");
  expect(app.texts()).toContain("辅助功能");
  expect(app.texts()).toContain("屏幕录制");
  expect(app.texts()).toContain("麦克风");
  expect(app.texts()).toContain("自动化");
  expect(app.texts()).not.toContain("完全磁盘访问");
  expect(app.texts()).not.toContain("输入监控");
  expect(app.texts()).not.toContain("扩展权限");
});


test("opens an ephemeral execution card on quick prompt and returns cleanly to Home without polluting history", async () => {
  const app = await open("./App.tsx");
  await app.press("查看当前系统资源占用与最耗电应用");
  await app.waitFor("返回", { timeout: 3000 });
  expect(app.texts()).toContain("返回");
  expect(app.texts()).toContain("查看当前系统资源占用与最耗电应用");
  expect(app.texts()).toContain("执行结果");
  expect(app.texts()).toContain("重新执行");

  await app.press("返回");
  await app.waitFor("快捷指令", { timeout: 3000 });
  expect(app.texts()).toContain("快捷指令");
  // Unpromoted 0-step quick run must NOT pollute the Home "最近轨迹" section
  expect(app.texts()).not.toContain("最近轨迹");
});
