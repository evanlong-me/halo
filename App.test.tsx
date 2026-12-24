import { setColorScheme } from "nsh";
import { expect, open, test } from "nsh/test";
import { Native } from "./src/native";
import {
  accountState,
  initAccountSession,
  isAccountAuthorized,
  mapAuthErrorMessage,
  refreshAccountHeartbeat,
  requestDesktopOtp,
  resetAccountStateForTest,
  setAccountAdaptersForTest,
  signOutDesktopAccount,
  verifyDesktopOtpAndBind,
} from "./src/agent/account";
import {
  buildEffectiveSystemPrompt,
  buildLocalFallbackSummary,
  buildSplitSystemPrompt,
  findSafeSplitIndex,
  formatTaskPlanMarkdown,
  isContextOverflowError,
  pruneEphemeralPayloads,
  sanitizeMessageHistory,
} from "./src/agent/context";
import { HandMotorBus, isSoftLiftCapableTool } from "./src/agent/hand-bus";
import { InputGuard } from "./src/agent/input-guard";
import { StreamingActionQueue } from "./src/agent/action-queue";
import { buildAppAwareMemoryHint } from "./src/agent/knowledge";
import {
  buildOpenRouterSyncState,
  mapOpenRouterModelToDirectProvider,
  openRouterCatalogState,
  parseRawOpenRouterModels,
  resetOpenRouterCatalogForTest,
} from "./src/llm/openrouter-catalog";
import {
  buildAnthropicCachedPayloadParts,
  callModel,
  formatFriendlyHttpError,
  isNonRetryableQuotaError,
  resetThinkingCompatibilityCachesForTest,
  resolveAdaptiveFirstByteTimeoutMs,
  tryParseCompleteToolArgsObject,
} from "./src/llm/client";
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
} from "./src/agent/runner";
import {
  handleWorkspaceWatchEvent,
  liveSyncStatus,
  onWorkspaceSyncEvent,
  workspaceContextVersion,
} from "./src/agent/live-sync";
import { soulContent } from "./src/agent/memory";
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
} from "./src/agent/sessions";
import {
  evaluateExternalVisualDrift,
  evaluateMidActionVisualAnomaly,
  evaluatePreActionVisualGuard,
  formatLiveVideoStreamTelemetry,
  isTransientOverlayAppName,
  LiveVisualSyncController,
} from "./src/agent/visual-sync";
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
} from "./src/agent/local-live";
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
} from "./src/agent/cursor-status";
import {
  buildFeedbackPayload,
  cancelPendingFeedbackDraft,
  collectModelConfigSummary,
  feedbackNotice,
  parseMacOsSystemVersionPlist,
  pendingFeedbackDraft,
  prepareFeedbackDraft,
  resetFeedbackStateForTest,
  setFeedbackAdaptersForTest,
  submitPendingFeedbackDraft,
  updatePendingFeedbackDraft,
} from "./src/agent/feedback";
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
} from "./src/agent/logger";
import { getToolsForMode } from "./src/agent/tools";

// Prevent unit tests from ever polluting the user's real `~/.halo/logs/halo-YYYY-MM-DD.jsonl`!
setLoggerDiskPersistenceEnabled(false);
import { buildMcpExposedToolName, MCP_SERVER_PRESETS } from "./src/agent/mcp";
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
} from "./src/agent/memory";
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
} from "./src/agent/knowledge";
import {
  ambientCard,
  buildContextualSuggestions,
  canEmitAmbientKind,
  dismissAmbientCard,
  resetProactiveStateForTests,
} from "./src/agent/proactive";
import {
  distillMemoryClusterAtomically,
  resetEvolutionStateForTests,
  rollbackEvolutionEntry,
  selectDistillationCandidateCluster,
  setEvolutionDiskIoEnabledForTests,
} from "./src/agent/evolution";
import {
  buildSkillsPromptSection,
  discoveredSkills,
  isProtectedSkill,
  recordSkillUsage,
} from "./src/agent/skills";

// Strictly isolate all unit tests from real ~/.halo/ user data on disk.
setMemoryDiskIoEnabledForTests(false);
setKnowledgeDiskIoEnabledForTests(false);
setEvolutionDiskIoEnabledForTests(false);
setOAuthVaultIoEnabledForTests(false);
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
} from "./src/agent/updater";
import {
  decodeEntities,
  parseBingRssXml,
  parseDuckDuckGoLiteHtml,
  parseExaMcpSearchText,
  stripHtmlToText,
  WEB_SEARCH_PRESETS,
} from "./src/agent/web";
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
} from "./src/agent/voice";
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
} from "./src/llm/client";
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
} from "./src/llm/oauth";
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
} from "./src/llm/providers";
import { resolveMainHeaderStatus, type HeaderStatusInput } from "./src/ui/MainView";
import {
  extractTopTrajectoryKeywords,
  filterTrajectorySessions,
} from "./src/ui/TrajectoriesView";
import {
  computeTokenBreakdown,
  presentTrajectoryStep,
} from "./src/ui/TrajectoryViews";
import { DARK_THEME, LIGHT_THEME, theme } from "./src/ui/theme";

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

test("serializes multi-tool batches safely across OpenAI, Anthropic, and Gemini protocols", () => {
  const multiToolMsgs: ChatMessage[] = [
    { role: "user", text: "帮我检查屏幕并读取 UI 树" },
    {
      role: "assistant",
      text: "先同步截屏和读界面",
      toolCalls: [
        { id: "tc_1", name: "capture_screen", arguments: {} },
        { id: "tc_2", name: "get_ui_tree", arguments: { max_nodes: 80 } },
      ],
    },
    {
      role: "tool",
      toolCallId: "tc_1",
      toolName: "capture_screen",
      content: '{"ok":true}',
      images: [
        {
          base64: "iVBORw0KGgoAAAANSUhEUg==",
          mimeType: "image/jpeg",
          label: "screen 2 of 2 — secondary screen",
        },
      ],
    },
    {
      role: "tool",
      toolCallId: "tc_2",
      toolName: "get_ui_tree",
      content: '{"nodes":[]}',
    },
  ];

  // OpenAI: both `tool` messages MUST stay contiguous before any screenshot `user` message
  const oai = formatOpenAIMessages("SYS", multiToolMsgs);
  expect(oai.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool", "user"]);
  const trailingUserParts = oai[5].content as Array<Record<string, unknown>>;
  expect(String(trailingUserParts[0].text)).toContain("screen 2 of 2");
  expect(String((trailingUserParts[1].image_url as Record<string, unknown>).url)).toContain(
    "data:image/png;base64,",
  );

  // Anthropic: both `tool_result` blocks MUST be merged into ONE `user` turn
  const anth = formatAnthropicMessages(multiToolMsgs);
  expect(anth.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  const anthBlocks = anth[2].content as Array<Record<string, unknown>>;
  expect(anthBlocks.length).toBe(2);
  expect(anthBlocks[0].type).toBe("tool_result");
  expect(anthBlocks[1].type).toBe("tool_result");

  // Gemini: both `functionResponse` parts MUST live in ONE `user` turn followed by `inlineData`
  const gem = formatGeminiContents(multiToolMsgs);
  expect(gem.map((m) => m.role)).toEqual(["user", "model", "user"]);
  const gemParts = gem[2].parts as Array<Record<string, unknown>>;
  expect(Boolean(gemParts[0].functionResponse)).toBe(true);
  expect(Boolean(gemParts[1].functionResponse)).toBe(true);
  expect(Boolean(gemParts[2].inlineData)).toBe(true);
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

test("extracts, formats, and tracks per-session token usage, Gemini call IDs, and new mouse/IME defaults", () => {
  // OpenAI usage (Chat Completions + Responses API shapes)
  expect(
    extractOpenAITokenUsage({
      usage: {
        prompt_tokens: 1200,
        completion_tokens: 340,
        total_tokens: 1540,
        prompt_tokens_details: { cached_tokens: 400 },
      },
    }),
  ).toEqual({ inputTokens: 1200, outputTokens: 340, totalTokens: 1540, cachedTokens: 400 });

  expect(
    extractOpenAITokenUsage({
      usage: { input_tokens: 500, output_tokens: 100 },
    }),
  ).toEqual({ inputTokens: 500, outputTokens: 100, totalTokens: 600, cachedTokens: 0 });

  // Anthropic usage
  expect(
    extractAnthropicTokenUsage({
      usage: {
        input_tokens: 200,
        cache_creation_input_tokens: 100,
        cache_read_input_tokens: 800,
        output_tokens: 150,
      },
    }),
  ).toEqual({ inputTokens: 1100, outputTokens: 150, totalTokens: 1250, cachedTokens: 800 });

  // Gemini usage (including toolUsePromptTokenCount & thoughtsTokenCount)
  expect(
    extractGeminiTokenUsage({
      usageMetadata: {
        promptTokenCount: 900,
        candidatesTokenCount: 120,
        thoughtsTokenCount: 80,
        totalTokenCount: 1100,
        cachedContentTokenCount: 300,
      },
    }),
  ).toEqual({ inputTokens: 900, outputTokens: 200, totalTokens: 1100, cachedTokens: 300 });

  expect(
    extractGeminiTokenUsage({
      usageMetadata: {
        promptTokenCount: 1000,
        toolUsePromptTokenCount: 150,
        candidatesTokenCount: 100,
        thoughtsTokenCount: 50,
        totalTokenCount: 1100, // proxy underreported total excluding tool/thoughts
        cachedContentTokenCount: 400,
      },
    }),
  ).toEqual({ inputTokens: 1150, outputTokens: 150, totalTokens: 1300, cachedTokens: 400 });

  // OpenAI-compatible proxy that excludes cached_tokens from prompt_tokens
  expect(
    extractOpenAITokenUsage({
      usage: {
        prompt_tokens: 600,
        completion_tokens: 100,
        total_tokens: 1100,
        prompt_tokens_details: { cached_tokens: 400 },
      },
    }),
  ).toEqual({ inputTokens: 1000, outputTokens: 100, totalTokens: 1100, cachedTokens: 400 });

  // Streaming usage merge preserves max fields across chunks
  expect(
    mergeStreamTokenUsage(
      { inputTokens: 900, outputTokens: 40, totalTokens: 940, cachedTokens: 300 },
      { inputTokens: 900, outputTokens: 120, totalTokens: 1020, cachedTokens: 0 },
    ),
  ).toEqual({ inputTokens: 900, outputTokens: 120, totalTokens: 1020, cachedTokens: 300 });

  // Additive token breakdown ensures uncached + cached + output === total
  const bd = computeTokenBreakdown({
    inputTokens: 882_000,
    outputTokens: 26_100,
    totalTokens: 908_100,
    cachedTokens: 405_000,
    calls: 12,
    estimated: false,
  });
  expect(bd.uncachedInputTokens).toBe(477_000);
  expect(bd.cachedTokens).toBe(405_000);
  expect(bd.outputTokens).toBe(26_100);
  expect(bd.uncachedInputTokens + bd.cachedTokens + bd.outputTokens).toBe(908_100);
  expect(bd.cacheHitPercent).toBe(46);

  expect(extractOpenAITokenUsage({})).toBeUndefined();

  // Formatters
  expect(formatTokenCount(0)).toBe("0");
  expect(formatTokenCount(420)).toBe("420");
  expect(formatTokenCount(1250)).toBe("1.3k");
  expect(formatTokenCount(12000)).toBe("12k");
  expect(formatTokenCount(150000)).toBe("150k");
  expect(formatTokenCount(999600)).toBe("1M");
  expect(formatTokenCount(1250000)).toBe("1.25M");

  expect(formatDurationMs(450)).toBe("450ms");
  expect(formatDurationMs(2400)).toBe("2.4s");
  expect(formatDurationMs(15000)).toBe("15s");
  expect(formatDurationMs(75000)).toBe("1m15s");

  // Gemini functionResponse preserves matching geminiCallId
  const gemWithId = formatGeminiContents([
    { role: "user", text: "截图" },
    {
      role: "assistant",
      text: "",
      toolCalls: [{ id: "local_1", geminiCallId: "gem_call_42", name: "capture_screen", arguments: {} }],
    },
    { role: "tool", toolCallId: "local_1", toolName: "capture_screen", content: '{"ok":true}' },
  ]);
  const modelPart = (gemWithId[1].parts as Array<Record<string, unknown>>)[0];
  const respPart = (gemWithId[2].parts as Array<Record<string, unknown>>)[0];
  expect((modelPart.functionCall as Record<string, unknown>).id).toBe("gem_call_42");
  expect((respPart.functionResponse as Record<string, unknown>).id).toBe("gem_call_42");

  // New defaults & expanded mouse tool schema
  expect(settings().mouseSpeed).toBe("fast");
  expect(settings().keyboardUseActiveIme).toBe(true);
  const tools = getToolsForMode(true);
  const clickProps = (tools.find((t) => t.name === "mouse_click")?.parameters.properties ??
    {}) as Record<string, Record<string, unknown>>;
  expect(clickProps.button?.enum).toContain("middle");
  expect(Boolean(clickProps.modifiers)).toBe(true);
  const dragProps = (tools.find((t) => t.name === "mouse_drag")?.parameters.properties ??
    {}) as Record<string, Record<string, unknown>>;
  expect(dragProps.button?.enum).toContain("right");
  expect(Boolean(dragProps.modifiers)).toBe(true);

  // Per-session aggregation, local-model exclusion & reset
  expect(isLocalBaseUrl("http://127.0.0.1:11434/v1")).toBe(true);
  expect(isLocalBaseUrl("http://localhost:1234/v1")).toBe(true);
  expect(isLocalBaseUrl("http://[::1]:8080/v1")).toBe(true);
  expect(isLocalBaseUrl("http://mac-studio.local:11434/v1")).toBe(true);
  expect(isLocalBaseUrl("http://192.168.1.42:8000/v1")).toBe(true);
  expect(isLocalBaseUrl("https://api.openai.com/v1")).toBe(false);
  expect(isLocalBaseUrl("https://dashscope.aliyuncs.com/compatible-mode/v1")).toBe(false);
  expect(isLocalBaseUrl("https://openrouter.ai/api/v1")).toBe(false);

  expect(isLocalModelName("qwen3:8b")).toBe(true);
  expect(isLocalModelName("llama3.2:latest")).toBe(true);
  expect(isLocalModelName("ollama/qwen2.5-vl")).toBe(true);
  expect(isLocalModelName("mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit")).toBe(true);
  expect(isLocalModelName("Qwen3-0.6B-Q4_K_M.gguf")).toBe(true);
  expect(isLocalModelName("system_one")).toBe(true);
  expect(isLocalModelName("qwen3.6-plus")).toBe(false);
  expect(isLocalModelName("deepseek-v4")).toBe(false);
  expect(isLocalModelName("gpt-6.2-sol")).toBe(false);
  expect(isLocalModelName("openai/gpt-4o:free")).toBe(false);

  expect(
    isLocalModelEndpoint({
      providerId: "custom",
      baseUrl: "",
      defaultBaseUrl: "http://127.0.0.1:11434/v1",
      model: "my-local-model",
    }),
  ).toBe(true);
  expect(
    isLocalModelEndpoint({
      providerId: "custom",
      baseUrl: "https://openrouter.ai/api/v1",
      defaultBaseUrl: "http://127.0.0.1:11434/v1",
      model: "openai/gpt-4o:free",
    }),
  ).toBe(false);

  const baseline = getTotalHistoryTokens();
  const s = createAgent("测试 Token 统计会话", "control");
  try {
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 1000, outputTokens: 250, totalTokens: 1250, cachedTokens: 200 },
      "gpt-6.2-sol",
    );
    // Local model calls (tagged local, local endpoint, or Ollama/local weight name) MUST be excluded
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 9000, outputTokens: 1000, totalTokens: 10000, cachedTokens: 0, local: true },
      "gpt-6.2-sol",
    );
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 4000, outputTokens: 500, totalTokens: 4500, cachedTokens: 0 },
      "my-local-bg",
      { baseUrl: "http://127.0.0.1:11434/v1", providerId: "custom", isBackground: true },
    );
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 2000, outputTokens: 300, totalTokens: 2300, cachedTokens: 0 },
      "qwen3:8b",
      { isBackground: true },
    );
    // Cloud background call adds tokens while preserving the primary cloud model name
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 500, outputTokens: 150, totalTokens: 650, cachedTokens: 0, estimated: true },
      "gpt-6-luna",
      { isBackground: true },
    );
    setSessionDuration(s.id, 3200);
    const updated = agents().find((a) => a.id === s.id);
    expect(updated?.tokenUsage).toEqual({
      inputTokens: 1500,
      outputTokens: 400,
      totalTokens: 1900,
      cachedTokens: 200,
      calls: 2,
      estimated: true,
      model: "gpt-6.2-sol",
    });
    expect(updated?.lastDurationMs).toBe(3200);
    expect(getTotalHistoryTokens()).toBe(baseline + 1900);

    resetSessionTokenUsage(s.id);
    const reset = agents().find((a) => a.id === s.id);
    expect(reset?.tokenUsage).toBeUndefined();
    expect(reset?.lastDurationMs).toBeUndefined();
  } finally {
    deleteAgent(s.id);
    closeActiveAgent();
  }
});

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

test("sanitizes MCP JSON Schemas for Gemini and formats raw API errors into friendly Chinese", () => {
  const sanitized = sanitizeGeminiSchema({
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "ReadFileArgs",
    type: "object",
    additionalProperties: false,
    $defs: {
      Range: {
        type: "integer",
        exclusiveMinimum: 0,
        exclusiveMaximum: 1000,
        default: 10,
      },
    },
    properties: {
      limit: { $ref: "#/$defs/Range", description: "Max lines" },
      url: { type: "string", format: "uri" },
      since: { type: "string", format: "date-time" },
      tag: { type: ["string", "null"] },
      mode: { const: "fast" },
      items: { type: "array", uniqueItems: true },
    },
    required: ["limit", "nonexistent"],
  });

  expect("$schema" in sanitized).toBe(false);
  expect("additionalProperties" in sanitized).toBe(false);
  expect("title" in sanitized).toBe(false);
  expect("$defs" in sanitized).toBe(false);
  expect(sanitized.required).toEqual(["limit"]);

  const props = sanitized.properties as Record<string, Record<string, unknown>>;
  expect(props.limit.minimum).toBe(0);
  expect(props.limit.maximum).toBe(1000);
  expect("exclusiveMinimum" in props.limit).toBe(false);
  expect("default" in props.limit).toBe(false);
  expect("format" in props.url).toBe(false);
  expect(props.since.format).toBe("date-time");
  expect(props.tag).toEqual({ type: "string", nullable: true });
  expect(props.mode).toEqual({ type: "string", enum: ["fast"] });
  expect(props.items.items).toEqual({ type: "string" });
  expect("uniqueItems" in props.items).toBe(false);

  const decls = formatGeminiFunctionDeclarations([
    { name: "empty_tool", description: "No args", parameters: { type: "object", properties: {} } },
  ]);
  expect("parameters" in decls[0]).toBe(false);

  expect(formatFriendlyError(new Error("HTTP 401: invalid api key"))).toContain("API 密钥");
  expect(formatFriendlyError(new Error("HTTP 403 Forbidden"))).toContain("无权访问");
  expect(formatFriendlyError(new Error("HTTP 404 model_not_found"))).toContain("未找到所选模型");
  expect(formatFriendlyError(new Error("HTTP 429 RESOURCE_EXHAUSTED"))).toContain("频繁或额度不足");
  expect(formatFriendlyError(new Error("HTTP 503 overloaded"))).toContain("繁忙");
  expect(formatFriendlyError(new Error("Request timed out"))).toContain("超时");
  expect(formatFriendlyError(new Error("TypeError: Failed to fetch"))).toContain("网络连接失败");
  expect(formatFriendlyError(new Error("Missing Accessibility permission"))).toContain("辅助功能");
});

test("defaults all providers to minimal thinking level and maps thinking patches per provider", () => {
  const s = settings();
  for (const creds of Object.values(s.providers)) {
    expect(creds.thinkingLevel).toBe("minimal");
  }

  expect(
    buildThinkingPatch({
      protocol: "openai",
      providerId: "openai",
      model: "gpt-6.2-sol",
      level: "minimal",
    }),
  ).toEqual({ reasoning_effort: "minimal" });

  expect(
    buildThinkingPatch({
      protocol: "anthropic",
      providerId: "anthropic",
      model: "claude-sonnet-5-5",
      level: "minimal",
    }),
  ).toEqual({ max_tokens: 4096 });

  expect(
    buildThinkingPatch({
      protocol: "anthropic",
      providerId: "anthropic",
      model: "claude-sonnet-5-5",
      level: "medium",
    }),
  ).toEqual({
    max_tokens: 8192,
    thinking: { type: "enabled", budget_tokens: 4096 },
  });

  expect(
    buildThinkingPatch({
      protocol: "gemini",
      providerId: "gemini",
      model: "gemini-4-hydrogen",
      level: "minimal",
    }),
  ).toEqual({
    generationConfig: {
      thinkingConfig: { thinkingLevel: "MINIMAL" },
    },
  });

  expect(
    buildThinkingPatch({
      protocol: "openai",
      providerId: "qwen",
      model: "qwen3.6-plus",
      level: "minimal",
    }),
  ).toEqual({ enable_thinking: false });

  expect(
    buildThinkingPatch({
      protocol: "openai",
      providerId: "deepseek",
      model: "deepseek-flash",
      level: "minimal",
    }),
  ).toEqual({ thinking: { type: "disabled" } });

  expect(
    buildThinkingPatch({
      protocol: "openai",
      providerId: "deepseek",
      model: "deepseek-flash",
      level: "high",
    }),
  ).toEqual({ thinking: { type: "enabled" }, reasoning_effort: "high" });

  expect(
    buildThinkingPatch({
      protocol: "openai",
      providerId: "custom",
      model: "qwen3-vl-local",
      level: "minimal",
    }),
  ).toEqual({ reasoning_effort: "minimal", enable_thinking: false });
});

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

test("pure-vision tool catalog omits get_ui_tree and uses direct visual coordinates", () => {
  const tools = getToolsForMode(true);
  expect(tools.some((t) => t.name === "get_ui_tree")).toBe(false);
  const clickTool = tools.find((t) => t.name === "mouse_click");
  expect(clickTool).toBeDefined();
  const props = (clickTool?.parameters as { properties?: Record<string, unknown> })?.properties ?? {};
  expect(Boolean(props.coordinate_space)).toBe(true);
  expect(Boolean(props.screen)).toBe(true);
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

test("SseLineParser parses multi-chunk SSE frames and skips [DONE]", () => {
  const parser = new SseLineParser();
  const ev1 = parser.push('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
  expect(ev1.length).toBe(1);
  expect((ev1[0].data.choices as Array<Record<string, unknown>>)[0]).toBeTruthy();

  const ev2 = parser.push('data: {"choices":[{"delta":{"content":"世界"}}]}\n\ndata: [DONE]\n\n');
  expect(ev2.length).toBe(1);
  expect(parser.flush().length).toBe(0);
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

test("isLiveActionCancelIntent matches short stop/cancel commands and ignores longer task instructions", () => {
  expect(isLiveActionCancelIntent("停")).toBe(true);
  expect(isLiveActionCancelIntent("停一下！")).toBe(true);
  expect(isLiveActionCancelIntent("别点了")).toBe(true);
  expect(isLiveActionCancelIntent("先别动")).toBe(true);
  expect(isLiveActionCancelIntent("莫动")).toBe(true);
  expect(isLiveActionCancelIntent("算了吧")).toBe(true);
  expect(isLiveActionCancelIntent("stop it")).toBe(true);
  expect(isLiveActionCancelIntent("Cancel")).toBe(true);

  expect(isLiveActionCancelIntent("帮我取消订阅这个频道")).toBe(false);
  expect(isLiveActionCancelIntent("点击停止录制按钮")).toBe(false);
  expect(isLiveActionCancelIntent("把音乐暂停一下")).toBe(false);
  expect(isLiveActionCancelIntent("stop the background music app")).toBe(false);
});

async function withVoiceMode(fn: () => Promise<void> | void): Promise<void> {
  const prev = settings().interactionMode;
  setInteractionMode("voice");
  try {
    await fn();
  } finally {
    setInteractionMode(prev);
  }
}

test("Full-Duplex LocalSpeechPipeline allows fluent speech while operating tools and blocks premature completion claims", async () => {
  await withVoiceMode(async () => {
  expect(isPrematureCompletionClaim("已经帮你打开设置了！")).toBe(true);
  expect(isPrematureCompletionClaim("搞定了，已经切到深色模式。")).toBe(true);
  expect(isPrematureCompletionClaim("All done, switched to dark mode.")).toBe(true);
  expect(isPrematureCompletionClaim("好，我帮你打开设置看下")).toBe(false);

  const spoken: Array<{ turnGen: number; clause: string }> = [];
  const sink = async (turnGen: number, clause: string) => {
    spoken.push({ turnGen, clause });
  };

  // Case 1: Model prematurely claims "已经帮你点开设置了！" right before a tool call -> skipped!
  const step0 = new LocalSpeechPipeline({
    turnGen: 500,
    stepIndex: 0,
    deferPrematureCompletion: true,
    enqueueSink: sink,
  });
  step0.pushDelta("已经帮你点开设置了！");
  step0.markToolCallStarted("mouse_click");
  await step0.finish(true);
  expect(spoken.length).toBe(0);

  // Case 2: Full-duplex live narration WHILE executing tools flows naturally (not locked at 24 chars!)
  const step0Good = new LocalSpeechPipeline({
    turnGen: 501,
    stepIndex: 0,
    deferPrematureCompletion: true,
    enqueueSink: sink,
  });
  step0Good.pushDelta("好嘞，我先把系统设置拉起来。");
  step0Good.markToolCallStarted("open_app");
  step0Good.pushDelta("顺便帮你看一眼外观设置在哪里。");
  await step0Good.finish(true);
  expect(spoken.length).toBe(2);
  expect(spoken[0]).toEqual({ turnGen: 501, clause: "好嘞，我先把系统设置拉起来。" });
  expect(spoken[1]).toEqual({ turnGen: 501, clause: "顺便帮你看一眼外观设置在哪里。" });

  // Case 3: Intermediate step 1 while previous step is still speaking STILL speaks live updates on the same turnGen!
  const step1Live = new LocalSpeechPipeline({
    turnGen: 501,
    stepIndex: 1,
    deferPrematureCompletion: true,
    isSpeakerActive: () => true,
    enqueueSink: sink,
  });
  step1Live.pushDelta("我点开外观菜单给你切深色。");
  step1Live.markToolCallStarted("mouse_click");
  await step1Live.finish(true);
  expect(spoken.length).toBe(3);
  expect(spoken[2]).toEqual({ turnGen: 501, clause: "我点开外观菜单给你切深色。" });

  // Case 4: Final step 2 (zero tool calls) releases the completion summary on the SAME shared turnGen!
  const step2Final = new LocalSpeechPipeline({
    turnGen: 501,
    stepIndex: 2,
    deferPrematureCompletion: true,
    enqueueSink: sink,
  });
  step2Final.pushDelta("搞定了，已经给你切到深色模式啦！");
  await step2Final.finish(false);
  expect(spoken.length).toBe(4);
  expect(spoken[3]).toEqual({ turnGen: 501, clause: "搞定了，已经给你切到深色模式啦！" });
  });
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

test("buildLiveCursorPayload always tracks the real macOS system cursor across all live phases", () => {
  // Real macOS cursor mode: companion HUD ALWAYS follows the real system pointer (no simulated cursor!)
  const speaking = buildLiveCursorPayload("speaking");
  expect(speaking.cmd).toBe("mode");
  expect(speaking.mode).toBe("live");
  expect(speaking.level).toBeUndefined();
  expect(speaking.follow).toBe(true);
  expect(speaking.forceFollow).toBe(true);
  expect(speaking.label).toBe("正在说话…");

  // All in-progress live phases use minimalist text-only `live` mode with trailing `…` for animated three dots
  for (const phase of ["connecting", "listening", "hearing", "transcribing", "ptt_hold", "thinking", "speaking"] as const) {
    const p = buildLiveCursorPayload(phase);
    expect(p.cmd).toBe("mode");
    expect(p.mode).toBe("live");
    expect(p.level).toBeUndefined();
    expect(p.follow).toBe(true);
    expect(p.forceFollow).toBe(true);
    expect(p.label?.endsWith("…")).toBe(true);
  }

  // Muted state is static (no trailing `…`, no redundant glyph or audio level)
  const muted = buildLiveCursorPayload("muted");
  expect(muted.cmd).toBe("mode");
  expect(muted.mode).toBe("live");
  expect(muted.level).toBeUndefined();
  expect(muted.follow).toBe(true);
  expect(muted.forceFollow).toBe(true);
  expect(muted.label).toBe("通话已静音");

  // Even when keepDetached is passed, real-mouse HUD never spawns a detached fake cursor
  const midMouseThinking = buildLiveCursorPayload("thinking", { keepDetached: true });
  expect(midMouseThinking.follow).toBe(true);
  expect(midMouseThinking.forceFollow).toBe(true);

  // PTT standby hides cleanly
  expect(buildLiveCursorPayload("ptt_standby")).toEqual({ cmd: "hide" });
});

test("live interruption pivot detection, noise transcript filtering, speech sync, and long-dialog OpenAI hygiene", async () => {
  await withVoiceMode(async () => {
  // 1. Topic pivot vs pure cancel vs minor refinement
  expect(isLivePivotOrInterruptIntent("先别弄这个了，帮我看看日历")).toBe(true);
  expect(isLivePivotOrInterruptIntent("换个话题，我想问一下明天的天气")).toBe(true);
  expect(isLivePivotOrInterruptIntent("等等，我是想搜 React 文档")).toBe(true);
  expect(isLivePivotOrInterruptIntent("Wait, actually check my emails instead")).toBe(true);
  expect(isLivePivotOrInterruptIntent("停一下")).toBe(false); // pure cancel handled separately
  expect(isLivePivotOrInterruptIntent("再往下滚一点")).toBe(false); // mid-action refinement

  // 2. Ambient noise / ASR hallucination filtering preserves real short commands
  expect(isLikelyNoiseTranscript("")).toBe(true);
  expect(isLikelyNoiseTranscript("。。。")).toBe(true);
  expect(isLikelyNoiseTranscript("[音乐]")).toBe(true);
  expect(isLikelyNoiseTranscript("嗯。")).toBe(true);
  expect(isLikelyNoiseTranscript("谢谢观看")).toBe(true);
  expect(isLikelyNoiseTranscript("停")).toBe(false);
  expect(isLikelyNoiseTranscript("好")).toBe(false);
  expect(isLikelyNoiseTranscript("继续")).toBe(false);
  expect(isLikelyNoiseTranscript("打开系统设置")).toBe(false);

  // 3. LocalSpeechPipeline tracks spoken text on interruption & caps redundant intermediate backlog
  const emitted: string[] = [];
  let speakingNow = false;
  const pipe = new LocalSpeechPipeline({
    turnGen: 601,
    stepIndex: 0,
    isSpeakerActive: () => speakingNow,
    enqueueSink: async (_gen, clause) => {
      emitted.push(clause);
      speakingNow = true;
    },
  });
  pipe.pushDelta("好嘞，我先帮你打开系统设置。");
  const started = await pipe.waitForAudioStart(200);
  expect(started).toBe(true);
  expect(pipe.getSpokenText()).toBe("好嘞，我先帮你打开系统设置。");
  pipe.cancel();
  expect(pipe.wasInterrupted()).toBe(true);

  const step1Backlog: string[] = [];
  const step1Pipe = new LocalSpeechPipeline({
    turnGen: 601,
    stepIndex: 1,
    isSpeakerActive: () => true,
    enqueueSink: async (_gen, clause) => {
      step1Backlog.push(clause);
    },
  });
  step1Pipe.markToolCallStarted("mouse_click");
  step1Pipe.pushDelta("第一句边聊边操作。第二句也能顺畅接上。第三句同样自然播完不截断。");
  await step1Pipe.finish(true);
  expect(step1Backlog.join("")).toBe("第一句边聊边操作。第二句也能顺畅接上。第三句同样自然播完不截断。");

  // 4. Long-conversation sanitization strips empty assistant turns & merges consecutive OpenAI user turns
  const messyHistory: ChatMessage[] = [
    { role: "user", text: "第一句" },
    { role: "assistant", text: "   " },
    { role: "user", text: "第二句补充" },
    { role: "assistant", text: "收到，我来帮你处理。" },
  ];
  const cleaned = sanitizeMessageHistory(messyHistory);
  expect(cleaned.length).toBe(3);
  const oai = formatOpenAIMessages("SYS", cleaned);
  expect(oai.map((m) => m.role)).toEqual(["system", "user", "assistant"]);
  expect(String(oai[1].content)).toContain("第一句");
  expect(String(oai[1].content)).toContain("第二句补充");
  });
});

test("full-duplex talk-while-acting speaks freely across tool steps while holding premature completion claims and supporting step-paced waitForLocalSpeechIdle", async () => {
  await withVoiceMode(async () => {
  expect(isCriticalMidActionSpeech("这里需要你先扫码登录一下。")).toBe(true);
  expect(isCriticalMidActionSpeech("没找到目标按钮，请问要点哪一个？")).toBe(true);
  expect(isCriticalMidActionSpeech("我再帮你点开设置看看。")).toBe(false);

  const spoken: string[] = [];
  const sink = async (_gen: number, clause: string) => {
    spoken.push(clause);
  };

  // Explicit maxToolStepClauses is still honored if a caller sets it
  const step0 = new LocalSpeechPipeline({
    turnGen: 700,
    stepIndex: 0,
    deferPrematureCompletion: true,
    maxToolStepClauses: 1,
    enqueueSink: sink,
  });
  step0.pushDelta("好，我来帮你弄。");
  step0.markToolCallStarted("open_app");
  step0.pushDelta("我先点一下这里再看看。");
  await step0.finish(true);
  expect(spoken).toEqual(["好，我来帮你弄。"]);

  // Default proactive full-duplex mode speaks naturally on intermediate tool steps (no legacy quiet-step lock)
  const step1Narration = new LocalSpeechPipeline({
    turnGen: 700,
    stepIndex: 1,
    deferPrematureCompletion: true,
    enqueueSink: sink,
  });
  step1Narration.pushDelta("我先把鼠标移到输入框这里，准备粘贴内容。");
  step1Narration.markToolCallStarted("mouse_click");
  await step1Narration.finish(true);
  expect(spoken).toEqual([
    "好，我来帮你弄。",
    "我先把鼠标移到输入框这里，准备粘贴内容。",
  ]);

  // Step-paced synchronization (`waitForLocalSpeechIdle`) waits cleanly until busy probe turns idle
  let checks = 0;
  const drained = await waitForLocalSpeechIdle(600, undefined, {
    minGraceMs: 0,
    probeBusy: () => {
      checks += 1;
      return checks < 3;
    },
  });
  expect(drained).toBe(true);
  expect(checks).toBeGreaterThanOrEqual(3);
  });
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

test("updater closed loop supports silent download for both hot package and shell, defers prompt when busy, and recovers cleanly from hung restart", async () => {
  resetUpdaterStateForTests();
  const memStore = new Map<string, string>();
  let nowMs = 1_000_000;
  let busy = true;
  let pkgDownloads = 0;
  let shellDownloads = 0;
  let installOnQuitCalls = 0;
  let beforeRestartCalls = 0;
  let restartCalls = 0;
  let notifiedCount = 0;

  try {
    expect(compareSemver("0.1.15", "0.1.14")).toBe(1);
    expect(compareSemver("v0.1.14", "0.1.14")).toBe(0);
    expect(buildReleaseKey("package", "0.1.14", 35)).toBe("package:0.1.14:35");
    expect(buildReleaseKey("shell", "0.1.15", 36)).toBe("shell:0.1.15");

    const curSummary = {
      shellVersion: "0.1.14",
      shellBuild: 34,
      packageVersion: "0.1.14",
      packageBuild: 34,
      nshVersion: "0.9.0",
      packagesSupported: true,
      displayVersion: "v0.1.14 (34)",
    };
    expect(isRemoteReleaseNewer({ track: "package", version: "0.1.14", build: 34 }, curSummary)).toBe(false);
    expect(isRemoteReleaseNewer({ track: "package", version: "0.1.14", build: 35 }, curSummary)).toBe(true);
    expect(isRemoteReleaseNewer({ track: "shell", version: "0.1.14", build: null }, curSummary)).toBe(false);
    expect(isRemoteReleaseNewer({ track: "shell", version: "0.1.15", build: null }, curSummary)).toBe(true);

    setUpdaterAdaptersForTests({
      shellInfo: () => ({ version: "0.1.14", build: 34, nshVersion: "0.9.0", packages: true }),
      runningPackage: () => ({ version: "0.1.14", build: 34 }),
      checkForUpdate: async () => null,
      checkForPackage: async () => ({
        version: "0.1.14",
        build: 35,
        notes: "优化实时推送与安装弹窗",
        size: 1_000_000,
      }),
      downloadPackage: async (onProgress) => {
        pkgDownloads += 1;
        onProgress?.({ received: 500_000, total: 1_000_000 });
        onProgress?.({ received: 1_000_000, total: 1_000_000 });
      },
      downloadUpdate: async (onProgress) => {
        shellDownloads += 1;
        onProgress?.({ received: 100, total: 100 });
      },
      installOnQuit: async () => {
        installOnQuitCalls += 1;
      },
      restartToPackage: async () => {
        restartCalls += 1;
        // Simulate hung restart on first call, clean success on second call
        if (restartCalls === 1) {
          await new Promise<void>(() => {});
        }
      },
      showNotification: async () => {
        notifiedCount += 1;
      },
      storageGet: async (k) => memStore.get(k) ?? null,
      storageSet: async (k, v) => {
        memStore.set(k, v);
      },
      now: () => nowMs,
      restartTimeoutMs: 40,
      beforeRestartTimeoutMs: 50,
      startupDelayMs: 60_000,
      connectWebSocket: async () => new Promise<UpdaterSocketLike>(() => {}),
    });

    await saveSettings({ ...settings(), autoUpdateEnabled: true });
    startBackgroundUpdateChecks({
      isBusy: () => busy,
      beforeRestart: async () => {
        beforeRestartCalls += 1;
      },
    });

    // 1. Push release arrives while Halo is busy -> checks, silently downloads, marks ready, DEFERS prompt!
    const handled = await handlePushReleaseEvent({
      type: "release",
      releaseKey: "package:0.1.14:35",
      track: "package",
      version: "0.1.14",
      build: 35,
      notes: "优化实时推送与安装弹窗",
    });
    expect(handled).toBe(true);
    expect(pkgDownloads).toBe(1);
    expect(updateState().status).toBe("ready");
    expect(updatePromptOpen()).toBe(false);
    expect(notifiedCount).toBe(0);

    // 2. Halo finishes task -> becomes idle -> prompt opens & notification fires cleanly!
    busy = false;
    flushDeferredUpdatePrompt();
    expect(updatePromptOpen()).toBe(true);
    expect(notifiedCount).toBe(1);

    // 3. Re-checking the same ready release MUST NOT downgrade status or re-download!
    nowMs += 30_000;
    await checkForHaloUpdates({ quiet: true, reason: "startup" });
    expect(updateState().status).toBe("ready");
    expect(pkgDownloads).toBe(1);

    // 4. First restart hangs -> watchdog recovers back to `ready` instead of freezing in `installing`!
    const firstRestartOk = await applyPreparedUpdateNow();
    expect(firstRestartOk).toBe(false);
    expect(beforeRestartCalls).toBe(1);
    expect(updateState().status).toBe("ready");
    expect(updatePromptOpen()).toBe(true);

    // 5. Second restart succeeds cleanly!
    const secondRestartOk = await applyPreparedUpdateNow();
    expect(secondRestartOk).toBe(true);
    expect(beforeRestartCalls).toBe(2);
    expect(restartCalls).toBe(2);

    // 6. Full shell update ALSO downloads silently in background and stages installOnQuit!
    resetUpdaterStateForTests();
    setUpdaterAdaptersForTests({
      shellInfo: () => ({ version: "0.1.14", build: 34, nshVersion: "0.9.0", packages: true }),
      runningPackage: () => ({ version: "0.1.14", build: 34 }),
      checkForUpdate: async () => ({
        version: "0.1.15",
        notes: "原生能力升级",
        url: "https://halo.evanlong.me/updates/Halo-0.1.15.tar.gz",
        canInstall: true,
        shell: true,
      }),
      checkForPackage: async () => null,
      downloadUpdate: async (onProgress) => {
        shellDownloads += 1;
        onProgress?.({ received: 2_000_000, total: 2_000_000 });
      },
      installOnQuit: async () => {
        installOnQuitCalls += 1;
      },
      showNotification: async () => {},
      storageGet: async (k) => memStore.get(k) ?? null,
      storageSet: async (k, v) => {
        memStore.set(k, v);
      },
      now: () => nowMs,
      startupDelayMs: 60_000,
      connectWebSocket: async () => new Promise<UpdaterSocketLike>(() => {}),
    });

    const shellHandled = await handlePushReleaseEvent({
      type: "release",
      releaseKey: "shell:0.1.15",
      track: "shell",
      version: "0.1.15",
      build: null,
    });
    expect(shellHandled).toBe(true);
    expect(shellDownloads).toBe(1);
    expect(installOnQuitCalls).toBe(1);
    expect(updateState().status).toBe("ready");
    expect(updateState().installOnQuitArmed).toBe(true);
    expect(updatePromptOpen()).toBe(true);
  } finally {
    resetUpdaterStateForTests();
  }
});

test("updater eliminates polling dead-loops via single-flight locks, push fast-filtering, skip persistence, and silent retry caps", async () => {
  resetUpdaterStateForTests();
  const memStore = new Map<string, string>();
  let nowMs = 2_000_000;
  let checkCalls = 0;
  let downloadAttempts = 0;

  try {
    setUpdaterAdaptersForTests({
      shellInfo: () => ({ version: "0.1.14", build: 34, nshVersion: "0.9.0", packages: true }),
      runningPackage: () => ({ version: "0.1.14", build: 34 }),
      checkForUpdate: async () => null,
      checkForPackage: async () => {
        checkCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return { version: "0.1.14", build: 36, notes: "新版本 36", size: 500_000 };
      },
      downloadPackage: async () => {
        downloadAttempts += 1;
        throw new Error("simulated network failure");
      },
      showNotification: async () => {},
      storageGet: async (k) => memStore.get(k) ?? null,
      storageSet: async (k, v) => {
        memStore.set(k, v);
      },
      now: () => nowMs,
      eventCooldownMs: 15_000,
    });

    await saveSettings({ ...settings(), autoUpdateEnabled: true });

    // 1. Push for same/older build triggers ZERO manifest checks!
    const ignored = await handlePushReleaseEvent({
      type: "release",
      releaseKey: "package:0.1.14:34",
      track: "package",
      version: "0.1.14",
      build: 34,
    });
    expect(ignored).toBe(false);
    expect(checkCalls).toBe(0);

    // 2. Concurrent check calls deduplicate into a SINGLE manifest check (single-flight)
    const [r1, r2, r3] = await Promise.all([
      checkForHaloUpdates({ quiet: true, reason: "startup" }),
      checkForHaloUpdates({ quiet: true, reason: "startup" }),
      checkForHaloUpdates({ quiet: true, reason: "startup" }),
    ]);
    expect(r1 && r2 && r3).toBe(true);
    expect(checkCalls).toBe(1);

    // 3. Repeated silent download failures obey backoff and STOP after max 3 attempts (no infinite loop!)
    await downloadAndPrepareUpdate({ silent: true, openPromptWhenReady: true });
    expect(downloadAttempts).toBe(1);
    // Immediate retry within backoff window is blocked
    await downloadAndPrepareUpdate({ silent: true, openPromptWhenReady: true });
    expect(downloadAttempts).toBe(1);

    // Advance past 1st and 2nd backoff windows
    nowMs += 120_000;
    await downloadAndPrepareUpdate({ silent: true, openPromptWhenReady: true });
    expect(downloadAttempts).toBe(2);

    nowMs += 10 * 60_000;
    await downloadAndPrepareUpdate({ silent: true, openPromptWhenReady: true });
    expect(downloadAttempts).toBe(3);

    // 4th silent retry is permanently blocked for this releaseKey even far in the future!
    nowMs += 24 * 60 * 60_000;
    await downloadAndPrepareUpdate({ silent: true, openPromptWhenReady: true });
    expect(downloadAttempts).toBe(3);

    // 4. Skipping this version persists and suppresses future quiet/push triggers, while manual check still surfaces it
    await skipCurrentUpdateVersion();
    expect(updatePromptOpen()).toBe(false);
    expect(updateState().status).toBe("up_to_date");

    nowMs += 30_000;
    const skippedPush = await handlePushReleaseEvent({
      type: "release",
      releaseKey: "package:0.1.14:36",
      track: "package",
      version: "0.1.14",
      build: 36,
    });
    expect(skippedPush).toBe(false);
    expect(checkCalls).toBe(1);

    const manualFound = await checkForHaloUpdates({ quiet: false, reason: "manual" });
    expect(manualFound).toBe(true);
    expect(updateState().status).toBe("available");
    expect(updatePromptOpen()).toBe(true);

    // Dismissing "稍后提醒" closes prompt without discarding available state
    dismissUpdatePromptLater();
    expect(updatePromptOpen()).toBe(false);
    expect(updateState().status).toBe("available");

    // Cancelling an active download cleanly reverts to `available`
    setUpdaterAdaptersForTests({
      downloadPackage: async () => new Promise<void>(() => {}),
    });
    const dlPromise = downloadAndPrepareUpdate({ silent: false, openPromptWhenReady: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(updateState().status).toBe("downloading");
    cancelActiveDownload();
    expect(await dlPromise).toBe(false);
    expect(updateState().status).toBe("available");
  } finally {
    resetUpdaterStateForTests();
  }
});

test("updater WebSocket push client reacts immediately to live release broadcasts and disconnects when auto-update is disabled", async () => {
  resetUpdaterStateForTests();
  const memStore = new Map<string, string>();
  let pushQueue: Array<string | null> = [];
  let pushWaiter: ((val: string | null) => void) | null = null;
  let socketClosed = false;
  let connectCount = 0;
  let pkgDownloads = 0;

  const pushFrame = (frame: string | null) => {
    if (pushWaiter) {
      const fn = pushWaiter;
      pushWaiter = null;
      fn(frame);
    } else {
      pushQueue.push(frame);
    }
  };

  try {
    setUpdaterAdaptersForTests({
      shellInfo: () => ({ version: "0.1.14", build: 34, nshVersion: "0.9.0", packages: true }),
      runningPackage: () => ({ version: "0.1.14", build: 34 }),
      checkForUpdate: async () => null,
      checkForPackage: async () => ({
        version: "0.1.14",
        build: 37,
        notes: "Webhook 主动推送版本",
        size: 120_000,
      }),
      downloadPackage: async (onProgress) => {
        pkgDownloads += 1;
        onProgress?.({ received: 120_000, total: 120_000 });
      },
      showNotification: async () => {},
      storageGet: async (k) => memStore.get(k) ?? null,
      storageSet: async (k, v) => {
        memStore.set(k, v);
      },
      startupDelayMs: 60_000,
      pushPingIntervalMs: 60_000,
      connectWebSocket: async () => {
        connectCount += 1;
        socketClosed = false;
        return {
          read: () =>
            pushQueue.length > 0
              ? Promise.resolve(pushQueue.shift() ?? null)
              : new Promise<string | null>((resolve) => {
                  pushWaiter = resolve;
                }),
          write: async () => {},
          close: async () => {
            socketClosed = true;
            pushFrame(null);
          },
        };
      },
    });

    await saveSettings({ ...settings(), autoUpdateEnabled: true });
    startBackgroundUpdateChecks({ isBusy: () => false });

    // Wait for WS handshake
    await new Promise((r) => setTimeout(r, 15));
    expect(connectCount).toBe(1);
    expect(updateState().pushStatus).toBe("connected");

    // Server sends `hello` with current build 34 -> zero downloads
    pushFrame(
      JSON.stringify({
        type: "hello",
        latest: {
          type: "release",
          releaseKey: "package:0.1.14:34",
          track: "package",
          version: "0.1.14",
          build: 34,
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(pkgDownloads).toBe(0);

    // Server broadcasts live `release` for build 37 -> auto-downloads & opens install prompt!
    pushFrame(
      JSON.stringify({
        type: "release",
        event: {
          type: "release",
          releaseKey: "package:0.1.14:37",
          track: "package",
          version: "0.1.14",
          build: 37,
          notes: "Webhook 主动推送版本",
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(pkgDownloads).toBe(1);
    expect(updateState().status).toBe("ready");
    expect(updatePromptOpen()).toBe(true);

    // Turning off auto-update immediately closes the push connection
    setAutoUpdateEnabled(false);
    await new Promise((r) => setTimeout(r, 15));
    expect(socketClosed).toBe(true);
    expect(updateState().pushStatus).toBe("disconnected");
  } finally {
    resetUpdaterStateForTests();
    await saveSettings({ ...settings(), autoUpdateEnabled: true });
  }
});

test("updater push bypasses cooldown after recent startup check, retries manifest lag, and surfaces prompt on silent download failure", async () => {
  resetUpdaterStateForTests();
  const memStore = new Map<string, string>();
  let nowMs = 5_000_000;
  let pkgCheckCalls = 0;

  try {
    setUpdaterAdaptersForTests({
      shellInfo: () => ({ version: "0.1.15", build: 36, nshVersion: "0.9.0", packages: true }),
      runningPackage: () => ({ version: "0.1.15", build: 36 }),
      checkForUpdate: async () => null,
      checkForPackage: async () => {
        pkgCheckCalls += 1;
        // Call 1: startup check finds nothing.
        // Call 2: push arrives 1s later (within 15s cooldown), first manifest read lags -> null.
        // Call 3: automatic push retry sees build 37!
        if (pkgCheckCalls <= 2) return null;
        return { version: "0.1.15", build: 37, notes: "推送版本 37", size: 200_000 };
      },
      downloadPackage: async () => {
        throw new Error("transient network error");
      },
      showNotification: async () => {},
      storageGet: async (k) => memStore.get(k) ?? null,
      storageSet: async (k, v) => {
        memStore.set(k, v);
      },
      now: () => nowMs,
      eventCooldownMs: 15_000,
      pushManifestRetryDelayMs: 10,
    });

    await saveSettings({ ...settings(), autoUpdateEnabled: true });

    // Startup check runs at t=0 -> finds nothing, sets lastEventCheckAt
    await checkForHaloUpdates({ quiet: true, reason: "startup" });
    expect(pkgCheckCalls).toBe(1);

    // 1 second later (WELL inside 15s cooldown!), a brand-new push arrives:
    // MUST bypass cooldown, retry once past CDN lag, and STILL open prompt even if silent download fails!
    nowMs += 1_000;
    await handlePushReleaseEvent({
      type: "release",
      releaseKey: "package:0.1.15:37",
      track: "package",
      version: "0.1.15",
      build: 37,
      notes: "推送版本 37",
    });
    expect(pkgCheckCalls).toBe(3);
    expect(updateState().status).toBe("available");
    expect(updatePromptOpen()).toBe(true);
  } finally {
    resetUpdaterStateForTests();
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

test("classifyRealtimeInterruption cleanly separates normal side interruptions from explicit task steering, pivot, cancel, and Action Guard voice replies", () => {
  // 1. Normal interruptions while a background task is running MUST NOT steer or abort the task
  expect(
    classifyRealtimeInterruption("现在几点了？", { hasActiveTask: true }),
  ).toBe("normal_interrupt");
  expect(
    classifyRealtimeInterruption("顺便问一下明天北京天气怎么样", { hasActiveTask: true }),
  ).toBe("normal_interrupt");
  expect(
    classifyRealtimeInterruption("Rust 的 Pin 是干什么用的", { hasActiveTask: true }),
  ).toBe("normal_interrupt");
  expect(
    classifyRealtimeInterruption("换个话题，明天星期几？", { hasActiveTask: true }),
  ).toBe("normal_interrupt");
  expect(
    classifyRealtimeInterruption("Quick question, what day is tomorrow?", { hasActiveTask: true }),
  ).toBe("normal_interrupt");

  // 2. Explicit task steering commands reliably steer the ongoing task
  expect(
    classifyRealtimeInterruption("改用 Chrome 打开", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("不对，点左边那个按钮", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("再往下滚一点", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("顺便把标题也改一下", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("把输出改成中文表格", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("跳过这步", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("switch to Safari instead", { hasActiveTask: true }),
  ).toBe("steer");

  // 3. Explicit abandon / natural topic pivot cleanly switches tasks
  expect(
    classifyRealtimeInterruption("先别弄这个了，帮我看看日历", { hasActiveTask: true }),
  ).toBe("pivot");
  expect(
    classifyRealtimeInterruption("算了，帮我查一下明天的机票", { hasActiveTask: true }),
  ).toBe("pivot");
  expect(
    classifyRealtimeInterruption("换个话题，帮我打开备忘录", { hasActiveTask: true }),
  ).toBe("pivot");
  expect(
    classifyRealtimeInterruption("先放一放，帮我看下邮件", { hasActiveTask: true }),
  ).toBe("pivot");
  expect(
    classifyRealtimeInterruption("Forget that, open Slack", { hasActiveTask: true }),
  ).toBe("pivot");
  expect(
    classifyRealtimeInterruption("Switch topic, open Calendar", { hasActiveTask: true }),
  ).toBe("pivot");

  // 4. Short stop / cancel commands including newly covered interjections
  for (const phrase of ["停", "等等", "等一下", "暂停", "取消", "别打了", "stop", "hold on"]) {
    expect(classifyRealtimeInterruption(phrase, { hasActiveTask: true })).toBe("cancel");
  }

  // 5. Action Guard voice replies ALWAYS route to pure LLM semantic interpretation (no hardcoded keywords!)
  for (const utterance of [
    "没事那个缓存本来就要删，放手干吧",
    "算了太危险了先别动",
    "这条命令会影响我桌面上的文件吗？",
    "go ahead and run it",
  ]) {
    expect(
      classifyRealtimeInterruption(utterance, { hasActiveTask: true, hasPendingActionGuard: true }),
    ).toBe("action_guard_semantic");
  }
  expect(
    classifyRealtimeInterruption("嗯", { hasActiveTask: true, hasPendingActionGuard: true }),
  ).toBe("noise");

  // 6. Soft reset takes precedence over cancel/pivot, and noise is always filtered
  expect(
    classifyRealtimeInterruption("算了，重新开始", { hasActiveTask: true, isSoftReset: true }),
  ).toBe("soft_reset");
  expect(classifyRealtimeInterruption("嗯", { hasActiveTask: true })).toBe("noise");
  expect(classifyRealtimeInterruption("[音乐]", { hasActiveTask: true })).toBe("noise");

  // 7. When no background task is running, regular speech starts a normal foreground turn
  expect(
    classifyRealtimeInterruption("帮我看看今天的新闻", { hasActiveTask: false }),
  ).toBe("new_turn");
});

test("Unified cursor status coordinator keeps display strictly single-line compact, syncs background silent tasks, and shows +N badge on concurrency", () => {
  expect(sanitizeSingleLineCursorLabel("第一行\n第二行\t  第三行")).toBe("第一行 第二行 第三行");
  expect(sanitizeSingleLineCursorLabel("这是一个非常非常非常非常非常长的鼠标状态文案测试超过二十四个字符").length).toBeLessThanOrEqual(24);

  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });

  try {
    // 1. Passive realtime listening alone -> clean single-line, no badge, forceFollow
    setCursorActivity({
      id: "live_voice",
      label: "实时聆听中…",
      mode: "live",
      priority: CURSOR_PRIORITY.PASSIVE_LIVE,
      isWork: false,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      label: "实时聆听中…",
      badge: "",
      forceFollow: true,
    });

    // 2. Background silent task starts while listening -> surfaces silent task cleanly without bogus +1 for passive listening
    setCursorActivity({
      id: "bg_evolution",
      label: "后台整理记忆…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      label: "后台整理记忆…",
      badge: "",
      forceFollow: true,
    });

    // 3. Second concurrent background silent task starts -> single-line + `+1` badge!
    setCursorActivity({
      id: "bg_updater",
      label: "后台下载更新 45%",
      mode: "spinner",
      priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      badge: "+1",
      forceFollow: true,
    });

    // 4. Foreground task + concurrent silent tasks -> follows real macOS pointer with `+2` badge
    setCursorActivity({
      id: "fg_task",
      label: "执行命令…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
      keepDetached: true,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      follow: true,
      forceFollow: true,
      label: "执行命令…",
      badge: "+2",
    });

    // 5. Normal voice interruption (side-channel reply) while detached task + silent tasks run -> primary voice + `+3`
    setCursorActivity({
      id: "rt_side_reply",
      label: "正在说话…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      label: "正在说话…",
      badge: "+3",
    });

    // 6. Clearing all slots cleanly emits `hide`
    clearCursorActivity("rt_side_reply");
    clearCursorActivity("fg_task");
    clearCursorActivity("bg_updater");
    clearCursorActivity("bg_evolution");
    clearCursorActivity("live_voice");
    expect(dispatched.at(-1)).toEqual({ cmd: "hide" });

    // 7. Pure reducer sanity check for 3 parallel read-only tools -> single line + `+2`
    const snap = formatCompactCursorSnapshot([
      {
        id: "tool:1",
        label: "搜索网页中…",
        mode: "spinner",
        priority: CURSOR_PRIORITY.FOREGROUND_TASK,
        keepDetached: true,
        isWork: true,
        resumeFromLast: false,
        updatedAt: 3,
      },
      {
        id: "tool:2",
        label: "读取网页中…",
        mode: "spinner",
        priority: CURSOR_PRIORITY.FOREGROUND_TASK,
        keepDetached: true,
        isWork: true,
        resumeFromLast: false,
        updatedAt: 2,
      },
      {
        id: "tool:3",
        label: "查阅知识库…",
        mode: "spinner",
        priority: CURSOR_PRIORITY.FOREGROUND_TASK,
        keepDetached: true,
        isWork: true,
        resumeFromLast: false,
        updatedAt: 1,
      },
    ]);
    expect(snap.label).toBe("搜索网页中…");
    expect(snap.badge).toBe("+2");
    expect(snap.activeWorkCount).toBe(3);
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});

test("beginSpatialCursorAction blocks mid-gesture forceFollow hijacks, avoids phantom +1 badge, and cleanly syncs post-action label", () => {
  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });

  try {
    // Active foreground task running before a spatial drag/scroll
    setCursorActivity({
      id: "fg_task",
      label: "整理窗口中…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
      keepDetached: true,
      isWork: true,
    });
    const beforeCount = dispatched.length;

    // Starting a native spatial action reserves SPATIAL_ACTION without firing a redundant pre-action IPC
    const token = beginSpatialCursorAction("拖拽");
    expect(dispatched.length).toBe(beforeCount);

    // Concurrent live voice update (priority 92) arrives mid-drag:
    // MUST preserve primary spatial label, keep tracking real cursor (`follow: true`), and avoid phantom +1 badge!
    setCursorActivity({
      id: "live_voice",
      label: "听你说…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: false,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      mode: "pointer",
      follow: true,
      forceFollow: true,
      label: "拖拽",
      badge: "",
    });

    // A genuine concurrent background task starts mid-drag -> badge accurately updates to "+1"
    setCursorActivity({
      id: "bg_evolution",
      label: "后台整理记忆…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      follow: true,
      forceFollow: true,
      label: "拖拽",
      badge: "+1",
    });

    // Ending the spatial action immediately invalidates cache and flushes the next active state cleanly (zero stale "拖拽")
    endSpatialCursorAction(token);
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      mode: "waveform",
      label: "听你说…",
      badge: "+2",
    });
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});

test("isIncompleteTrailingUtterance holds unfinished half-sentences while passing complete commands with 0ms delay, and actionable mid-task directives steer instead of dropping to side-channel", () => {
  // Incomplete half-sentences (including ASR-appended trailing "。") -> hold briefly to stitch continuation
  for (const frag of [
    "帮我把",
    "打开那个",
    "点一下那个",
    "把刚才",
    "然后",
    "那个",
    "兄弟，把你所有记忆和。",
    "还有我们之前的。",
    "open the",
    "can you",
  ]) {
    expect(isIncompleteTrailingUtterance(frag)).toBe(true);
  }
  // Complete commands & short stops -> 0ms wait
  for (const full of [
    "停",
    "停。",
    "确认",
    "打开微信",
    "打开微信。",
    "播放周杰伦的稻香",
    "点一下发送",
    "帮我把窗口关掉",
    "open Safari",
  ]) {
    expect(isIncompleteTrailingUtterance(full)).toBe(false);
  }

  // Mid-task actionable continuations & corrections route to `steer` instead of toolless side-channel
  for (const directive of [
    "播放周杰伦的稻香",
    "我让你点的是搜索框",
    "点那个红色的",
    "搜一下周杰伦",
    "输入你好",
    "点偏了",
    "play the next song",
  ]) {
    expect(classifyRealtimeInterruption(directive, { hasActiveTask: true })).toBe("steer");
  }

  // Pure unrelated questions remain on concurrent side-channel
  expect(classifyRealtimeInterruption("现在几点了？", { hasActiveTask: true })).toBe("normal_interrupt");
  expect(classifyRealtimeInterruption("Rust 的 Pin 是干什么用的", { hasActiveTask: true })).toBe(
    "normal_interrupt",
  );
});

test("spatial mouse & annotate tools require explicit coordinate_space and buildGuiTraceEntry captures full observability fields", () => {
  const liveTools = getToolsForMode(true, { liveScreenShare: true });
  for (const name of ["mouse_click", "mouse_move", "mouse_drag", "mouse_scroll", "annotate_screen"]) {
    const spec = liveTools.find((t) => t.name === name);
    expect(spec).toBeDefined();
    expect(spec?.parameters.required).toContain("coordinate_space");
  }

  const trace = buildGuiTraceEntry({
    mode: "live",
    turnId: 7,
    step: 1,
    ok: true,
    tool: "mouse_click",
    label: "播放",
    requestedSpace: "normalized",
    rawCoords: [500, 920],
    resolvedCoords: [756, 903],
    axSnapped: false,
    windowApp: "Music",
    windowWasInactive: true,
    activatedBeforeClick: true,
    hitRole: "AXButton",
    hitTitle: "播放",
    hitValue: "0",
    frameSource: "scstream_fresh",
    frameAgeMs: 18,
    captureMs: 22,
    screenChanged: true,
    roiChanged: true,
  });
  expect(trace.ts).toBeTruthy();
  expect(trace.frameSource).toBe("scstream_fresh");
  expect(trace.screenChanged).toBe(true);
  expect(trace.activatedBeforeClick).toBe(true);
});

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

test("Halo exposes logs_query & feedback_prepare tools and cloud feedback builds redacted payload & submits cleanly", async () => {
  resetLoggerStateForTest();
  resetFeedbackStateForTest();

  const tools = getToolsForMode(true);
  expect(tools.some((t) => t.name === "logs_query")).toBe(true);
  expect(tools.some((t) => t.name === "feedback_prepare")).toBe(true);

  const parsedOs = parseMacOsSystemVersionPlist(
    `<plist><dict><key>ProductVersion</key><string>15.3.1</string><key>ProductBuildVersion</key><string>24D70</string></dict></plist>`,
  );
  expect(parsedOs).toEqual({ osVersion: "15.3.1", osBuild: "24D70" });

  // Model config summary must never leak API keys or raw endpoints
  const modelCfg = collectModelConfigSummary();
  expect(Object.keys(modelCfg)).not.toContain("apiKey");
  expect(Object.keys(modelCfg)).not.toContain("baseUrl");

  const fixedNow = Date.UTC(2026, 11, 19, 9, 0, 0);
  setLoggerAdaptersForTest({
    now: () => fixedNow,
    appendJsonl: async () => undefined,
    readText: async () => ({ ok: true, exists: false, content: "" }),
    pruneExpired: async () => undefined,
  });

  logEvent({
    level: "error",
    module: "tool",
    event: "tool.error",
    sessionId: "agent_fb_001",
    runId: "run_fb_001",
    ok: false,
    msg: "Failed reading /Users/alice/Desktop/secret.txt with sk-1234567890abcdefghij",
  });

  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  let capturedBody = "";

  setFeedbackAdaptersForTest({
    endpoint: "https://halo.evanlong.me/api/feedback",
    readSystemVersionPlist: async () =>
      `<plist><dict><key>ProductVersion</key><string>15.4</string><key>ProductBuildVersion</key><string>24E10</string></dict></plist>`,
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({ ok: true, ticketId: "FB-20261219-TEST", receivedAt: "2026-12-19T09:00:01Z" }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch,
  });

  try {
    const draft = await prepareFeedbackDraft({
      sessionId: "agent_fb_001",
      source: "agent_prefilled",
      category: "gui_accuracy",
      title: "点击按钮未生效",
      description: "排查日志发现 /Users/alice/project 路径触发异常",
      includeLogs: true,
    });
    expect(pendingFeedbackDraft()?.draftId).toBe(draft.draftId);
    expect(draft.logEntries.length).toBe(1);
    expect(draft.environment.osVersion).toBe("15.4");

    const payload = buildFeedbackPayload(draft);
    const payloadStr = JSON.stringify(payload);
    expect(payloadStr).not.toContain("/Users/alice/");
    expect(payloadStr).not.toContain("sk-1234567890abcdefghij");
    expect(payload.logs.attached).toBe(true);

    updatePendingFeedbackDraft({ title: "用户修改后的标题" });
    expect(pendingFeedbackDraft()?.title).toBe("用户修改后的标题");

    const submitRes = await submitPendingFeedbackDraft();
    expect(submitRes.ok).toBe(true);
    expect(submitRes.ticketId).toBe("FB-20261219-TEST");
    expect(capturedUrl).toBe("https://halo.evanlong.me/api/feedback");
    expect(capturedHeaders["X-Idempotency-Key"]).toBe(draft.draftId);
    expect(capturedHeaders["X-Halo-Client"]).toContain("desktop/");
    expect(JSON.parse(capturedBody).title).toBe("用户修改后的标题");
    expect(pendingFeedbackDraft()).toBeNull();
    expect(feedbackNotice()?.ticketId).toBe("FB-20261219-TEST");

    cancelPendingFeedbackDraft();
  } finally {
    resetLoggerStateForTest();
    resetFeedbackStateForTest();
  }
});

test("full-duplex interruption history annotation and live real-time frame deduplication work cleanly", () => {
  // 1. Annotating an already-committed assistant reply replaces the unspoken tail with an explicit interruption marker
  const historyWithCommitted: ChatMessage[] = [
    { role: "user", text: "给我介绍一下 Rust 生命周期" },
    {
      role: "assistant",
      text: "生命周期是 Rust 用来保证引用有效的机制。第一部分讲借用检查器，第二部分讲静态生命周期，第三部分讲高阶生命周期。",
    },
  ];
  const marked = annotateInterruptedAssistantHistory(
    historyWithCommitted,
    "生命周期是 Rust 用来保证引用有效的机制。",
  );
  expect(marked.length).toBe(2);
  expect(marked[1].role).toBe("assistant");
  expect((marked[1] as { text: string }).text).toContain("生命周期是 Rust 用来保证引用有效的机制。");
  expect((marked[1] as { text: string }).text).toContain("被用户插话打断");
  expect((marked[1] as { text: string }).text).not.toContain("第三部分讲高阶生命周期");

  // Re-annotating the same already-marked reply is idempotent
  const markedAgain = annotateInterruptedAssistantHistory(marked, "重复调用");
  expect(markedAgain).toEqual(marked);

  // When interrupted mid-stream before assistant message was pushed, appends the interrupted partial turn
  const midStreamHistory: ChatMessage[] = [{ role: "user", text: "讲个故事" }];
  const appended = annotateInterruptedAssistantHistory(midStreamHistory, "从前有座山");
  expect(appended.length).toBe(2);
  expect(appended[1].role).toBe("assistant");
  expect((appended[1] as { text: string }).text).toContain("从前有座山");
  expect((appended[1] as { text: string }).text).toContain("被用户插话打断");

  // 2. Explicit screen query detection
  expect(isExplicitScreenQuery("你看屏幕上这个按钮怎么点")).toBe(true);
  expect(isExplicitScreenQuery("帮我看一眼现在的报错")).toBe(true);
  expect(isExplicitScreenQuery("What's on my screen right now?")).toBe(true);
  expect(isExplicitScreenQuery("明天北京天气怎么样")).toBe(false);

  // 3. Static-screen live frame dedup saves visual tokens during chitchat, never hides real changes
  expect(
    shouldDedupeLiveScreenFrame({
      prevFrameHash: "12345",
      prevFrontmostApp: "Chrome",
      nextFrameHash: "12345",
      nextFrontmostApp: "Chrome",
      forceIncludeImage: false,
      historyHasImage: true,
    }),
  ).toBe(true);
  expect(
    shouldDedupeLiveScreenFrame({
      prevFrameHash: "12345",
      prevFrontmostApp: "Chrome",
      nextFrameHash: "99999",
      nextFrontmostApp: "Chrome",
      forceIncludeImage: false,
      historyHasImage: true,
    }),
  ).toBe(false);
  expect(
    shouldDedupeLiveScreenFrame({
      prevFrameHash: "12345",
      prevFrontmostApp: "Chrome",
      nextFrameHash: "12345",
      nextFrontmostApp: "Cursor",
      forceIncludeImage: false,
      historyHasImage: true,
    }),
  ).toBe(false);
  expect(
    shouldDedupeLiveScreenFrame({
      prevFrameHash: "12345",
      prevFrontmostApp: "Chrome",
      nextFrameHash: "12345",
      nextFrontmostApp: "Chrome",
      forceIncludeImage: true,
      historyHasImage: true,
    }),
  ).toBe(false);
  expect(
    shouldDedupeLiveScreenFrame({
      prevFrameHash: "12345",
      prevFrontmostApp: "Chrome",
      nextFrameHash: "12345",
      nextFrontmostApp: "Chrome",
      forceIncludeImage: false,
      historyHasImage: false,
    }),
  ).toBe(false);
});

test("Real macOS cursor companion HUD tracks speaking/listening seamlessly and exposes wait_for_speech pacing", () => {
  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });

  try {
    expect(isSpatialCursorDwellActive()).toBe(false);
    const token = beginSpatialCursorAction("悬停进度条");
    expect(isSpatialCursorDwellActive()).toBe(true);
    endSpatialCursorAction(token);
    expect(isSpatialCursorDwellActive()).toBe(true);

    // Transitioning to speaking or listening always follows the real macOS pointer cleanly (no simulated cursor)
    setCursorActivity({
      id: "live_voice",
      label: "正在说话…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      mode: "waveform",
      follow: true,
      forceFollow: true,
      label: "正在说话…",
    });

    // Explicitly releasing spatial dwell keeps HUD synchronized cleanly
    releaseSpatialCursorDwell({ force: true });
    expect(isSpatialCursorDwellActive()).toBe(false);
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      follow: true,
      forceFollow: true,
      label: "正在说话…",
    });
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});

test("LocalSpeechPipeline skips onSpeakingStart when TTS enqueue is dropped/rejected and exposes probe & wait_for_speech schemas", async () => {
  await withVoiceMode(async () => {
  let speakingStarted = 0;
  const dropped = new LocalSpeechPipeline({
    turnGen: 777,
    stepIndex: 0,
    onSpeakingStart: () => {
      speakingStarted += 1;
    },
    enqueueSink: async () => false,
  });
  dropped.pushDelta("这句已经被打断丢弃了。");
  await dropped.finish(false);
  expect(speakingStarted).toBe(0);

  const accepted = new LocalSpeechPipeline({
    turnGen: 778,
    stepIndex: 0,
    onSpeakingStart: () => {
      speakingStarted += 1;
    },
    enqueueSink: async () => true,
  });
  accepted.pushDelta("这句正常入队播报。");
  await accepted.finish(false);
  expect(speakingStarted).toBe(1);

  const tools = getToolsForMode(true, { liveScreenShare: true });
  const sweep = tools.find((t) => t.name === "screen_sweep_sample");
  const modeEnum = ((sweep?.parameters.properties as Record<string, Record<string, unknown>>)?.mode?.enum ??
    []) as string[];
  expect(modeEnum).toContain("probe");
  expect(Object.keys((sweep?.parameters.properties ?? {}) as Record<string, unknown>)).toContain("points");
  expect(Object.keys((sweep?.parameters.properties ?? {}) as Record<string, unknown>)).toContain("wake_hover");

  // Step-paced narration controls: dedicated `wait_for_speech` tool + optional `wait_for_speech` param on real mouse tools
  const waitSpeech = tools.find((t) => t.name === "wait_for_speech");
  expect(waitSpeech).toBeDefined();
  const mouseMove = tools.find((t) => t.name === "mouse_move");
  const mouseClick = tools.find((t) => t.name === "mouse_click");
  expect(Object.keys((mouseMove?.parameters.properties ?? {}) as Record<string, unknown>)).toContain("wait_for_speech");
  expect(Object.keys((mouseClick?.parameters.properties ?? {}) as Record<string, unknown>)).toContain("wait_for_speech");

  // Semantic farewell `end_voice_session` tool is exposed in live voice mode (with or without vision) and hidden in text mode
  expect(tools.find((t) => t.name === "end_voice_session")).toBeDefined();
  expect(getToolsForMode(false, { liveVoiceMode: true }).find((t) => t.name === "end_voice_session")).toBeDefined();
  expect(getToolsForMode(true).find((t) => t.name === "end_voice_session")).toBeUndefined();

  // Semantic voice directive stream parser cleanly handles partial prefixes, guard decisions, farewell, and plain speech
  expect(parseSemanticVoiceDirective("[GUARD_", false)).toEqual({
    pending: true,
    directive: null,
    spokenText: "",
  });
  expect(parseSemanticVoiceDirective("[GUARD_APPROVE] 好，这就帮你执行。", false)).toEqual({
    pending: false,
    directive: "guard_approve",
    spokenText: "好，这就帮你执行。",
  });
  expect(parseSemanticVoiceDirective("[GUARD_REJECT] 好的，已取消这步。", false)).toEqual({
    pending: false,
    directive: "guard_reject",
    spokenText: "好的，已取消这步。",
  });
  expect(parseSemanticVoiceDirective("[END_SESSION] 好嘞，有事随时叫我，拜拜！", false)).toEqual({
    pending: false,
    directive: "end_session",
    spokenText: "好嘞，有事随时叫我，拜拜！",
  });
  expect(parseSemanticVoiceDirective("这条命令只会清理缓存目录，确认要继续吗？", false)).toEqual({
    pending: false,
    directive: null,
    spokenText: "这条命令只会清理缓存目录，确认要继续吗？",
  });
  });
});

test("three-state LocalSpeechPipeline handles act_first buffering, pure Q&A release, speak_first override, and turn-locked pace instruct", async () => {
  await withVoiceMode(async () => {
  // 1. Tag parser cleanly strips [TIMING:...] without touching spoken prose
  expect(parseTimingTag("[TIMING:speak_first] 大家好，这一步演示结束后再停录屏。")).toEqual({
    cleanText: "大家好，这一步演示结束后再停录屏。",
    timingMode: "speak_first",
  });
  expect(parseTimingTag("[TIMING:act_first] 好，马上静音。")).toEqual({
    cleanText: "好，马上静音。",
    timingMode: "act_first",
  });

  // 2. `act_first` + pending tool calls: silently drops pre-action filler (zero TTS enqueued!)
  const actFirstDropped: string[] = [];
  const pActTool = new LocalSpeechPipeline({
    turnGen: 801,
    stepIndex: 0,
    initialTimingMode: "act_first",
    enqueueSink: async (_gen, clause) => {
      actFirstDropped.push(clause);
      return true;
    },
  });
  pActTool.pushDelta("好的，我马上帮你点一下静音按钮。");
  pActTool.markToolCallStarted("mouse_click");
  await pActTool.finish(true);
  expect(actFirstDropped).toEqual([]);
  expect(pActTool.hasEnqueuedSpeech()).toBe(false);

  // 3. `act_first` + NO tool calls (pure Q&A): releases ALL held clauses in exact sentence order
  const actFirstChat: string[] = [];
  const pActChat = new LocalSpeechPipeline({
    turnGen: 802,
    stepIndex: 0,
    initialTimingMode: "act_first",
    enqueueSink: async (_gen, clause) => {
      actFirstChat.push(clause);
      return true;
    },
  });
  pActChat.pushDelta("今天北京晴天，最高温度二十度。");
  pActChat.pushDelta("晚上稍微有点凉，记得带件外套。");
  await pActChat.finish(false);
  expect(actFirstChat.join("")).toBe("今天北京晴天，最高温度二十度。晚上稍微有点凉，记得带件外套。");

  // 4. Concurrent System One promise resolves before finish + locks turn pace instruct for clause coalescing
  const seenInstructs: string[] = [];
  const pConcurrent = new LocalSpeechPipeline({
    turnGen: 803,
    stepIndex: 0,
    initialTimingMode: "concurrent",
    timingDecisionPromise: Promise.resolve({ timingMode: "speak_first", pace: "steady" }),
    timingWaitBudgetMs: 120,
    enqueueSink: async (_gen, _clause, _voice, instruct) => {
      seenInstructs.push(instruct);
      return true;
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  pConcurrent.pushDelta("先介绍一下这里的功能。");
  pConcurrent.pushDelta("介绍完我再帮你点进去。");
  await pConcurrent.finish(true);
  expect(pConcurrent.getEffectiveTimingMode()).toBe("speak_first");
  expect(seenInstructs.length).toBe(2);
  expect(seenInstructs[0]).toBe(resolvePaceVoiceInstruct("steady"));
  expect(seenInstructs[1]).toBe(seenInstructs[0]);

  // 5. Explicit LLM `[TIMING:speak_first]` tag overrides initial `act_first` immediately
  const explicitClauses: string[] = [];
  const pExplicit = new LocalSpeechPipeline({
    turnGen: 804,
    stepIndex: 0,
    initialTimingMode: "act_first",
    enqueueSink: async (_gen, clause) => {
      explicitClauses.push(clause);
      return true;
    },
  });
  pExplicit.pushDelta("[TIMING:speak_first] 这一段讲完之后，我们再停止录屏。");
  pExplicit.markToolCallStarted("mouse_click");
  await pExplicit.finish(true);
  expect(pExplicit.getEffectiveTimingMode()).toBe("speak_first");
  expect(explicitClauses.join("")).toBe("这一段讲完之后，我们再停止录屏。");
  });
});

test("multi-style progressive on-screen drawing/writing, tool spoken_text playback, and visual speech sync", async () => {
  await withVoiceMode(async () => {
  // 1. Multi-style screen annotation trajectory selection (including new shapes & progressive writing)
  expect(resolveScreenAnnotationStyle("auto", 310, 48, "B站搜索框")).toBe("underline");
  expect(resolveScreenAnnotationStyle(undefined, 120, 340, "侧边栏")).toBe("bracket");
  expect(resolveScreenAnnotationStyle("auto", 280, 190, "视频画面")).toBe("box");
  expect(resolveScreenAnnotationStyle("auto", 36, 36, "关闭图标")).toBe("arrow");
  expect(resolveScreenAnnotationStyle("auto", 110, 42, "换一换按钮")).toBe("circle");
  expect(resolveScreenAnnotationStyle("box", 36, 36, "小图标")).toBe("box");
  expect(resolveScreenAnnotationStyle("arrow", 300, 40, "标题")).toBe("arrow");
  expect(resolveScreenAnnotationStyle("text", 300, 40, "")).toBe("text");
  expect(resolveScreenAnnotationStyle("highlight", 200, 30, "")).toBe("highlight");
  expect(resolveScreenAnnotationStyle("check", 48, 48, "")).toBe("check");
  expect(resolveScreenAnnotationStyle("cross", 48, 48, "")).toBe("cross");
  expect(resolveScreenAnnotationStyle("star", 60, 60, "")).toBe("star");
  expect(resolveScreenAnnotationStyle("freehand", 100, 100, "")).toBe("freehand");
  expect(resolveScreenAnnotationStyle("clear", 0, 0, "")).toBe("clear");

  // 2. annotate_screen tool exposes full on-screen drawing & progressive writing schema
  const tools = getToolsForMode(true, { liveScreenShare: true, liveVoiceMode: true });
  const annotateTool = tools.find((t) => t.name === "annotate_screen");
  const annotateProps = (
    annotateTool?.parameters as { properties?: Record<string, { enum?: string[] }> }
  )?.properties;
  expect(annotateProps?.style?.enum).toEqual([
    "auto",
    "circle",
    "box",
    "underline",
    "arrow",
    "line",
    "highlight",
    "bracket",
    "check",
    "cross",
    "star",
    "freehand",
    "text",
    "clear",
  ]);
  expect(annotateProps?.text).toBeDefined();
  expect(annotateProps?.points).toBeDefined();
  expect(annotateProps?.to_x).toBeDefined();
  expect(annotateProps?.to_y).toBeDefined();
  expect(annotateProps?.keep_existing).toBeDefined();
  expect(annotateProps?.color).toBeDefined();
  expect(annotateProps?.wait_for_speech).toBeDefined();

  // 3. LocalSpeechPipeline.speakImmediate actually speaks tool spoken_text & deduplicates
  const enqueued: Array<{ turnGen: number; clause: string }> = [];
  const pipe = new LocalSpeechPipeline({
    turnGen: 77,
    stepIndex: 0,
    initialTimingMode: "speak_first",
    enqueueSink: async (turnGen, clause) => {
      enqueued.push({ turnGen, clause });
      return true;
    },
  });
  const spoke = await pipe.speakImmediate("大家好，我是 Halo。先看看上面的搜索框。");
  expect(spoke).toBe(true);
  expect(pipe.hasEnqueuedSpeech()).toBe(true);
  expect(enqueued.length).toBeGreaterThanOrEqual(1);
  expect(enqueued[0].turnGen).toBe(77);
  const dupCountBefore = enqueued.length;
  const dupSpoke = await pipe.speakImmediate("大家好，我是 Halo。先看看上面的搜索框。");
  expect(dupSpoke).toBe(false);
  expect(enqueued.length).toBe(dupCountBefore);

  // 4. LocalSpeechPipeline holds narration under visual_first until on-screen drawing finishes
  expect(parseTimingTag("[TIMING:visual_first] 你看这里就是设置按钮。")).toEqual({
    cleanText: "你看这里就是设置按钮。",
    timingMode: "visual_first",
  });
  const spokenOrder: string[] = [];
  const pVisual = new LocalSpeechPipeline({
    turnGen: 901,
    stepIndex: 0,
    initialTimingMode: "visual_first",
    enqueueSink: async (_gen, clause) => {
      spokenOrder.push(clause);
      return true;
    },
  });
  pVisual.pushDelta("你看右上角这个齿轮图标，点进去就能改快捷键。");
  pVisual.markToolCallStarted("annotate_screen");
  await pVisual.finish(true, ["annotate_screen"]);
  expect(spokenOrder).toEqual([]);
  expect(pVisual.hasHeldVisualSpeech()).toBe(true);
  const released = await pVisual.releaseHeldVisualSpeech();
  expect(released).toBe(true);
  expect(spokenOrder.join("")).toBe("你看右上角这个齿轮图标，点进去就能改快捷键。");

  // 5. Teardown speech protection applies to annotate_screen(clear) and end_voice_session
  expect(isVisualTeardownToolCall("annotate_screen", { style: "clear" })).toBe(true);
  expect(isVisualTeardownToolCall("annotate_screen", { style: "circle" })).toBe(false);
  expect(isVisualTeardownToolCall("end_voice_session")).toBe(true);

  expect(
    decidePreToolSpeechGate({
      timingMode: "concurrent",
      toolCalls: [{ name: "annotate_screen", arguments: { style: "clear" } }],
      hasEnqueuedSpeechInThisStep: false,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
    }),
  ).toBe("wait_idle");

  expect(
    decidePreToolSpeechGate({
      timingMode: "concurrent",
      toolCalls: [{ name: "annotate_screen", arguments: { x: 500, y: 300, label: "按钮" } }],
      hasEnqueuedSpeechInThisStep: false,
      hasHeldVisualSpeechInThisStep: true,
      priorOrCurrentSpeechBusy: true,
    }),
  ).toBe("wait_idle");

  expect(
    decidePreToolSpeechGate({
      timingMode: "act_first",
      toolCalls: [{ name: "mouse_click", arguments: { x: 500, y: 300 } }],
      hasEnqueuedSpeechInThisStep: false,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
    }),
  ).toBe("none");

  for (const name of ["annotate_screen", "open_app", "keyboard_hotkey"]) {
    const props = (
      tools.find((t) => t.name === name)?.parameters as {
        properties?: Record<string, unknown>;
      }
    )?.properties;
    expect(props?.wait_for_speech).toBeDefined();
  }

  // 6. Clearing all cursor activities always emits `hide` even after spatial actions (never leaves stale labels)
  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });
  try {
    const tok = beginSpatialCursorAction("点击按钮");
    setCursorActivity({
      id: "live_voice",
      label: "聆听中…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      isWork: false,
    });
    endSpatialCursorAction(tok);
    clearCursorActivity("live_voice");
    expect(dispatched.at(-1)).toEqual({ cmd: "hide" });
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
  });
});

test("desktop beta account enforces top-100 eligibility, strict 1-device lock, and anti-tamper gate", async () => {
  const keychain = new Map<string, string>();
  const fpA = "a".repeat(64);
  const nowSec = 1_765_900_000;

  const makeMockResponse = (status: number, body: unknown) =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    }) as Response;

  // 1. Integrity check failure immediately locks the app
  resetAccountStateForTest();
  setAccountAdaptersForTest({
    checkRuntimeIntegrity: async () => ({
      ok: false,
      isBundled: true,
      debuggerAttached: true,
      injectionEnvDetected: false,
      suspiciousDylibs: [],
      codeSignatureValid: true,
      bundleSha256: "deadbeef",
      reasons: ["debugger_attached"],
    }),
    getDeviceIdentity: async () => ({
      deviceFingerprint: fpA,
      deviceName: "MacBook Pro (Apple M3 Max)",
      model: "Mac15,9",
      cpuBrand: "Apple M3 Max",
      osVersion: "15.2.0",
      arch: "aarch64",
    }),
  });
  const integrityStatus = await initAccountSession();
  expect(integrityStatus).toBe("integrity_error");
  expect(isAccountAuthorized()).toBe(false);
  expect(accountState().error).toContain("debugger_attached");

  // 2. Normal login -> binds Mac A, verifies native license, persists to Keychain, and unlocks
  resetAccountStateForTest();
  let mode: "ok" | "already_bound" | "heartbeat_revoked" = "ok";
  setAccountAdaptersForTest({
    checkRuntimeIntegrity: async () => ({
      ok: true,
      isBundled: true,
      debuggerAttached: false,
      injectionEnvDetected: false,
      suspiciousDylibs: [],
      codeSignatureValid: true,
      bundleSha256: "abc",
      reasons: [],
    }),
    getDeviceIdentity: async () => ({
      deviceFingerprint: fpA,
      deviceName: "MacBook Pro (Apple M3 Max)",
      model: "Mac15,9",
      cpuBrand: "Apple M3 Max",
      osVersion: "15.2.0",
      arch: "aarch64",
    }),
    verifyLicense: async (canonical, signature) => ({
      valid: signature === "valid-sig" && canonical.includes(fpA),
      reason: signature === "valid-sig" && canonical.includes(fpA) ? "ok" : "device_mismatch",
      memberId: 7,
      position: 12,
      maskedEmail: "be***@example.com",
      issuedAt: nowSec,
      expiresAt: nowSec + 72 * 3600,
    }),
    keychainGet: async (k) => keychain.get(k) ?? null,
    keychainSet: async (k, v) => {
      keychain.set(k, v);
    },
    keychainDelete: async (k) => {
      keychain.delete(k);
    },
    nowMs: () => nowSec * 1000,
    fetchFn: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("/request-otp")) {
        return makeMockResponse(200, { ok: true, sent: true, cooldownSec: 60 });
      }
      if (u.endsWith("/verify")) {
        if (mode === "already_bound") {
          return makeMockResponse(403, {
            ok: false,
            error: "device_already_bound",
            boundDevice: { deviceName: "Mac Studio", boundAt: nowSec - 86400 },
          });
        }
        return makeMockResponse(200, {
          ok: true,
          sessionToken: "s".repeat(64),
          license: {
            canonical: `v1|7|12|be***@example.com|${fpA}|${nowSec}|${nowSec + 72 * 3600}|n1`,
            signature: "valid-sig",
            payload: { issuedAt: nowSec, expiresAt: nowSec + 72 * 3600 },
          },
          member: {
            id: 7,
            position: 12,
            email: "beta@example.com",
            maskedEmail: "be***@example.com",
          },
          device: {
            deviceName: "MacBook Pro (Apple M3 Max)",
            boundAt: nowSec,
            lastSeenAt: nowSec,
          },
        });
      }
      if (u.endsWith("/heartbeat")) {
        if (mode === "heartbeat_revoked") {
          return makeMockResponse(403, { ok: false, error: "beta_revoked" });
        }
        return makeMockResponse(200, {
          ok: true,
          license: {
            canonical: `v1|7|12|be***@example.com|${fpA}|${nowSec}|${nowSec + 72 * 3600}|n2`,
            signature: "valid-sig",
            payload: { issuedAt: nowSec, expiresAt: nowSec + 72 * 3600 },
          },
          member: {
            id: 7,
            position: 12,
            email: "beta@example.com",
            maskedEmail: "be***@example.com",
          },
          device: {
            deviceName: "MacBook Pro (Apple M3 Max)",
            boundAt: nowSec,
            lastSeenAt: nowSec + 60,
          },
        });
      }
      return makeMockResponse(200, { ok: true });
    }) as typeof fetch,
  });

  expect(await initAccountSession()).toBe("unauthenticated");
  expect(await requestDesktopOtp("beta@example.com")).toBe(true);
  expect(accountState().otpSent).toBe(true);

  expect(await verifyDesktopOtpAndBind("123456")).toBe(true);
  expect(isAccountAuthorized()).toBe(true);
  expect(accountState().account?.position).toBe(12);
  expect(keychain.size).toBe(1);

  // 3. Revocation on heartbeat immediately clears Keychain & re-locks app
  mode = "heartbeat_revoked";
  expect(await refreshAccountHeartbeat({ silent: true })).toBe(false);
  expect(isAccountAuthorized()).toBe(false);
  expect(accountState().status).toBe("revoked");
  expect(keychain.size).toBe(0);

  // 4. Attempting to login from a second Mac surfaces strict device_already_bound conflict
  mode = "already_bound";
  expect(await requestDesktopOtp("beta@example.com")).toBe(true);
  expect(await verifyDesktopOtpAndBind("123456")).toBe(false);
  expect(accountState().status).toBe("device_mismatch");
  expect(accountState().error).toContain("Mac Studio");

  // 5. Error copy clearly explains top-100 queue limit
  expect(mapAuthErrorMessage("not_beta_eligible", { position: 135, limit: 100 })).toContain("#135");
  await signOutDesktopAccount();
  resetAccountStateForTest();
});

test("atomic cursor batch teardown emits a single hide with zero stale mode flashes", () => {
  resetCursorCoordinatorForTests();
  const dispatched: Array<{ cmd: string; label?: string }> = [];
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push({ cmd: payload.cmd, label: payload.label });
  });

  try {
    // Simulate Halo self-closing via `end_voice_session` while live_voice + fg_task + dwell are active
    setCursorActivity({
      id: "live_voice",
      label: "思考中…",
      mode: "live",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
    });
    setCursorActivity({
      id: "fg_task",
      label: "结束实时对话…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
    });
    retainSpatialCursorDwell();
    dispatched.length = 0;

    batchCursorUpdates(
      () => {
        clearCursorActivity("live_voice", { force: true });
        clearCursorActivity("fg_task");
        clearCursorActivitiesByPrefix("tool:");
        releaseSpatialCursorDwell({ force: true });
      },
      { force: true },
    );

    expect(dispatched).toEqual([{ cmd: "hide", label: undefined }]);
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});

test("serialized native cursor transport strictly orders hide after in-flight mode and coalesces stale modes", async () => {
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests(null);

  const started: Array<{ cmd: string; label?: string }> = [];
  const completed: Array<{ cmd: string; label?: string }> = [];
  let releaseFirst!: () => void;
  let firstCall = true;

  setNativeCursorTransportForTests(async (payload) => {
    const entry = { cmd: payload.cmd, label: payload.label };
    started.push(entry);
    if (firstCall) {
      firstCall = false;
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
    }
    completed.push(entry);
  });

  try {
    // 1. First mode IPC enters transport and stays in flight
    setCursorActivity({
      id: "live_voice",
      label: "思考中…",
      mode: "live",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
    });
    // 2. While first IPC is still in flight, an intermediate mode update and then hide arrive
    setCursorActivity({
      id: "fg_task",
      label: "结束实时对话…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
    });
    clearCursorActivity("fg_task");
    clearCursorActivity("live_voice", { force: true });

    // Hide must NOT start concurrently before the first in-flight IPC settles
    expect(started).toEqual([{ cmd: "mode", label: "思考中…" }]);

    releaseFirst();
    await new Promise((r) => setTimeout(r, 20));

    // Stale intermediate mode updates coalesced directly into hide, arriving strictly AFTER mode
    expect(completed).toEqual([
      { cmd: "mode", label: "思考中…" },
      { cmd: "hide", label: undefined },
    ]);
  } finally {
    setNativeCursorTransportForTests(null);
    resetCursorCoordinatorForTests();
  }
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

test("StreamingActionQueue executes multi-step streamed commands sequentially without deferral barriers and cancels cleanly on explicit abort", async () => {
  const guard = new InputGuard();
  guard.reset(1000);
  guard.recordLlmRtt(480);

  const executedOrder: string[] = [];
  const queue = new StreamingActionQueue<string>({
    executor: async (tc) => {
      await new Promise((r) => setTimeout(r, 8));
      executedOrder.push(tc.id);
      return `ok:${tc.name}`;
    },
  });

  // Enqueue 3 streamed actions sequentially while draining concurrently (zero deferral barriers)
  expect(
    queue.enqueueFromStream({ id: "a1", name: "mouse_click", arguments: { x: 100, y: 200 } }),
  ).toBe(true);
  expect(
    queue.enqueueFromStream({ id: "a2", name: "keyboard_type", arguments: { text: "halo" } }),
  ).toBe(true);
  expect(
    queue.enqueueFromStream({ id: "a3", name: "keyboard_hotkey", arguments: { keys: ["return"] } }),
  ).toBe(true);

  const [r1, r2, r3] = await Promise.all([
    queue.getPromise("a1")!,
    queue.getPromise("a2")!,
    queue.getPromise("a3")!,
  ]);
  expect(executedOrder).toEqual(["a1", "a2", "a3"]);
  expect(r1.status).toBe("executed");
  expect(r2.status).toBe("executed");
  expect(r3.status).toBe("executed");
  expect(r1.timing.executionMs).toBeGreaterThanOrEqual(5);

  guard.recordConfirmedCommand({
    id: "a1",
    tool: "mouse_click",
    summary: "点击搜索框",
    ok: true,
    readyToStartMs: r1.timing.readyToStartMs,
    executionMs: r1.timing.executionMs,
  });
  guard.annotateLatestScreenChange(true);
  const temporal = guard.formatTemporalContext({
    frontmostApp: "Safari",
    frontmostWindow: "GitHub",
    cursorX: 412,
    cursorY: 228,
    frameAgeMs: 14,
    frameSource: "scstream_live",
  });
  expect(temporal).toContain("RTT: 480ms");
  expect(temporal).toContain("FrameAge: 14ms");
  expect(temporal).toContain("Confirmed commands:");
  expect(temporal).toContain("changed=true");

  // Explicit abort cancels remaining queued actions immediately
  const ac = new AbortController();
  const q2 = new StreamingActionQueue<string>({
    signal: ac.signal,
    executor: async (tc) => {
      if (tc.id === "t1") {
        ac.abort("user_stop");
      }
      return `done:${tc.id}`;
    },
  });
  q2.enqueueFromStream({ id: "t1", name: "mouse_click", arguments: { x: 10, y: 10 } });
  q2.enqueueFromStream({ id: "t2", name: "keyboard_type", arguments: { text: "abc" } });
  const [tr1, tr2] = await Promise.all([q2.getPromise("t1")!, q2.getPromise("t2")!]);
  expect(tr1.status).toBe("executed");
  expect(tr2.status).toBe("cancelled");
});

test("Streaming JSON detection, Anthropic KV caching, multi-display coordinates, and app-aware recall", () => {
  // 1. Streaming OpenAI tool JSON completion detection
  expect(tryParseCompleteToolArgsObject('{"x": 120')).toBeNull();
  expect(tryParseCompleteToolArgsObject("[]")).toBeNull();
  expect(tryParseCompleteToolArgsObject('{"x":120,"y":240,"coordinate_space":"normalized"}')).toEqual({
    x: 120,
    y: 240,
    coordinate_space: "normalized",
  });

  // 2. KV-cache split system prompt & Anthropic explicit cache_control blocks
  const split = buildSplitSystemPrompt("STATIC_CORE_RULES", "ROLLING_MEMORY", {
    originalGoal: "完成任务",
    plan: [{ title: "打开设置", status: "in_progress" }],
  });
  expect(split.staticPrefix).toBe("STATIC_CORE_RULES");
  expect(split.dynamicTail).toContain("完成任务");
  expect(split.dynamicTail).toContain("ROLLING_MEMORY");

  const cachedParts = buildAnthropicCachedPayloadParts({
    staticSystem: split.staticPrefix,
    dynamicSystem: split.dynamicTail,
    tools: [
      { name: "t1", description: "first", parameters: { type: "object", properties: {} } },
      { name: "t2", description: "last", parameters: { type: "object", properties: {} } },
    ],
    enableCacheControl: true,
  });
  expect(Array.isArray(cachedParts.system)).toBe(true);
  const sysBlocks = cachedParts.system as Array<Record<string, unknown>>;
  expect(sysBlocks.length).toBe(2);
  expect(sysBlocks[0].cache_control).toEqual({ type: "ephemeral" });
  expect(sysBlocks[1].cache_control).toBeUndefined();
  expect(cachedParts.tools?.[0].cache_control).toBeUndefined();
  expect(cachedParts.tools?.[1].cache_control).toEqual({ type: "ephemeral" });

  // 3. Multi-display coordinate mapping
  const layout = {
    compositeWidth: 1600,
    compositeHeight: 800,
    activeRect: {
      screenIndex: 1,
      normX: 0,
      normY: 0,
      normW: 800,
      normH: 1000,
      logicalOriginX: 0,
      logicalOriginY: 0,
      logicalWidth: 1440,
      logicalHeight: 900,
    },
    thumbnails: [
      {
        screenIndex: 2,
        normX: 810,
        normY: 10,
        normW: 180,
        normH: 240,
        logicalOriginX: 1440,
        logicalOriginY: 0,
        logicalWidth: 2560,
        logicalHeight: 1440,
      },
    ],
  };
  const activeHit = resolveTargetCoords(
    { x: 400, y: 500, coordinateSpace: "normalized" },
    [],
    null,
    layout,
  );
  expect(activeHit.logicalX).toBe(720);
  expect(activeHit.logicalY).toBe(450);

  const thumbHit = resolveTargetCoords(
    { x: 900, y: 130, coordinateSpace: "normalized" },
    [],
    null,
    layout,
  );
  expect(thumbHit.logicalX).toBe(2720);
  expect(thumbHit.logicalY).toBe(720);
  expect(formatCompositeLayoutSummary(layout)).toContain("Screen 2 thumbnail");

  // 4. App-aware experience hint filters generic apps and formats app-specific memory bullets
  expect(buildAppAwareMemoryHint("Desktop", [{ content: "ignore" }])).toBe("");
  const hint = buildAppAwareMemoryHint("Figma", [
    { content: "Figma 里优先用 Cmd+K 快速搜命令", category: "preference" },
  ]);
  expect(hint).toContain("[App Experience · Figma]");
  expect(hint).toContain("Cmd+K");
});

test("beta feedback fixes: mouseTakeoverGuard default/toggle, Gemini prefix cache split + thinking downgrade cache, and voice capability discovery prompts", async () => {
  const prev = settings();
  const prevFetch = globalThis.fetch;
  resetThinkingCompatibilityCachesForTest();
  try {
    // 1. Smart mouse takeover guard defaults ON and toggles cleanly
    expect(settings().mouseTakeoverGuard).toBe(true);
    setMouseTakeoverGuard(false);
    expect(settings().mouseTakeoverGuard).toBe(false);
    setMouseTakeoverGuard(true);
    expect(settings().mouseTakeoverGuard).toBe(true);

    // 2. autoSpeakOutcome toggle persists cleanly
    setAutoSpeakOutcome(false);
    expect(settings().autoSpeakOutcome).toBe(false);
    setAutoSpeakOutcome(true);

    // 3. Gemini & OpenAI keep static system prompt immutable and append systemPromptDynamic to trailing user turn
    const sampleMsgs: ChatMessage[] = [{ role: "user", text: "帮我点一下提交按钮" }];
    const gemContents = formatGeminiContents(sampleMsgs, "## Active Plan\n1. [>] 点击提交");
    expect(gemContents.length).toBe(1);
    const gemParts = gemContents[0].parts as Array<{ text?: string }>;
    expect(gemParts.some((p) => (p.text ?? "").includes("[Runtime Context]"))).toBe(true);
    expect(gemParts.some((p) => (p.text ?? "").includes("点击提交"))).toBe(true);

    const oaiMsgs = formatOpenAIMessages("STATIC_SYS_ONLY", sampleMsgs, "## Active Plan\n1. [>] 点击提交");
    expect(oaiMsgs[0]).toEqual({ role: "system", content: "STATIC_SYS_ONLY" });
    expect(String(oaiMsgs[oaiMsgs.length - 1].content)).toContain("[Runtime Context]");

    // 4. Gemini minimal->low thinking downgrade is cached so Turn 2+ avoids repeated HTTP 400 round-trips
    const seenBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenBodies.push(parsed);
      const genCfg = parsed.generationConfig as { thinkingConfig?: { thinkingLevel?: string } } | undefined;
      if (genCfg?.thinkingConfig?.thinkingLevel === "MINIMAL") {
        return new Response(
          JSON.stringify({ error: { message: "Unsupported thinkingLevel MINIMAL for this model" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "好的" }] }, finishReason: "STOP" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const geminiPreset = PROVIDERS.find((p) => p.id === "gemini")!;
    const geminiCreds = {
      ...prev.providers.gemini,
      apiKey: "AIzaTestKey1234567890",
      model: "gemini-4-helium-test",
      thinkingLevel: "minimal" as const,
    };
    const r1 = await callModel({
      preset: geminiPreset,
      creds: geminiCreds,
      systemPrompt: "STATIC_PREFIX",
      systemPromptDynamic: "TURN_1_DYNAMIC",
      messages: [{ role: "user", text: "第一轮" }],
      tools: [],
    });
    expect(r1.text).toBe("好的");
    expect(seenBodies.length).toBe(2); // 1st fails MINIMAL, 2nd succeeds with LOW
    // Static systemInstruction stays strictly STATIC_PREFIX (never polluted with dynamic tail)
    expect(seenBodies[1].systemInstruction).toEqual({ parts: [{ text: "STATIC_PREFIX" }] });

    const r2 = await callModel({
      preset: geminiPreset,
      creds: geminiCreds,
      systemPrompt: "STATIC_PREFIX",
      systemPromptDynamic: "TURN_2_DYNAMIC",
      messages: [{ role: "user", text: "第二轮" }],
      tools: [],
    });
    expect(r2.text).toBe("好的");
    // Turn 2 goes straight to LOW in a single request (no wasted 400 retry!)
    expect(seenBodies.length).toBe(3);
    expect(
      (seenBodies[2].generationConfig as { thinkingConfig?: { thinkingLevel?: string } })?.thinkingConfig
        ?.thinkingLevel,
    ).toBe("LOW");

    // 5. Voice system prompt includes conversational feedback, auto-close farewell, and contextual feature discovery
    const voicePrompt = buildSystemPromptParts(true, true, "测试语音引导");
    expect(voicePrompt.staticPrefix).toContain("feedback_prepare");
    expect(voicePrompt.staticPrefix).toContain("end_voice_session");
    expect(voicePrompt.staticPrefix).toContain("CONTEXTUAL FEATURE DISCOVERY");
    expect(voicePrompt.staticPrefix).toContain("没事了");
  } finally {
    globalThis.fetch = prevFetch;
    resetThinkingCompatibilityCachesForTest();
    await saveSettings(prev);
  }
});

test("model catalog strips redundant notes/recommendations and sorts newest-first by release date", () => {
  resetOpenRouterCatalogForTest();
  // 1. Built-in catalogs carry no redundant recommendation flags or notes
  for (const provider of PROVIDERS) {
    for (const model of provider.catalogModels) {
      expect(model.note).toBeUndefined();
      expect(model.recommended).toBeUndefined();
      expect((model.releasedAt ?? 0) > 0).toBe(true);
    }
  }

  // 2. Built-in OpenAI catalog sorts newest -> oldest (6.3 > 6.2 > 6.1 > 6 > 4.1)
  const openaiIds = getMergedCatalogForProvider("openai").map((m) => m.id);
  expect(openaiIds.slice(0, 6)).toEqual([
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
    "gpt-4.1-mini",
  ]);

  // 3. API timestamps & explicit dates sort accurately when fetched models merge in
  expect(inferModelReleaseTimestamp("custom-a", 1_760_000_000)).toBe(1_760_000_000_000);
  expect(inferModelReleaseTimestamp("claude-x", "2026-11-20T00:00:00Z")).toBe(
    Date.UTC(2026, 10, 20),
  );
  expect(inferModelReleaseTimestamp("gpt-5-2026-12-01")).toBe(Date.UTC(2026, 11, 1));

  try {
    setFetchedProviderModels("openai", [
      {
        id: "gpt-7-preview-2026-12-15",
        releasedAt: inferModelReleaseTimestamp("gpt-7-preview-2026-12-15"),
        capabilities: { vision: true, tools: true, background: true },
        source: "fetched",
      },
      {
        id: "gpt-4o-2024-05-13",
        releasedAt: inferModelReleaseTimestamp("gpt-4o-2024-05-13"),
        capabilities: { vision: true, tools: true, background: true },
        source: "fetched",
      },
    ]);
    const merged = getMergedCatalogForProvider("openai").map((m) => m.id);
    expect(merged[0]).toBe("gpt-7-preview-2026-12-15");
    expect(merged[1]).toBe("gpt-6.3-astra");
    expect(merged[merged.length - 1]).toBe("gpt-4o-2024-05-13");
  } finally {
    setFetchedProviderModels("openai", []);
  }

  // 4. Direct helper sort check & monochrome dark progress bar fill
  const sorted = sortCatalogByReleaseDate([
    { id: "older", releasedAt: Date.UTC(2025, 0, 1) },
    { id: "newest", releasedAt: Date.UTC(2026, 11, 1) },
    { id: "middle", releasedAt: Date.UTC(2026, 5, 1) },
  ]);
  expect(sorted.map((x) => x.id)).toEqual(["newest", "middle", "older"]);
  expect(DARK_THEME.progressFill).toBe("#FFFFFF");
});

test("formatProtectedWindowsNotice surfaces NSWindowSharingNone windows (e.g. WeChat) clearly", async () => {
  const { formatProtectedWindowsNotice } = await import("./src/agent/runner");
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

test("execution mode (default) silences LocalSpeechPipeline, unlocks fast execution streaming/instant speed, and voice mode restores eye-hand-mouth narration", async () => {
  const { LocalSpeechPipeline } = await import("./src/agent/local-live");
  const {
    buildSystemPromptParts,
    canStreamExecuteVoiceTool,
    decidePreToolSpeechGate,
    formatSilentVisualFallbackText,
    resolveEffectiveActionSpeed,
  } = await import("./src/agent/runner");
  const { setInteractionMode, settings } = await import("./src/llm/providers");

  const prevMode = settings().interactionMode;
  try {
    setInteractionMode("execution");
    expect(settings().interactionMode).toBe("execution");
    expect(settings().autoSpeakOutcome).toBe(false);
    expect(resolveEffectiveActionSpeed()).toBe("instant");

    // 1. LocalSpeechPipeline must still emit display text, yet enqueue ZERO TTS clauses in execution mode
    const enqueued: string[] = [];
    const displayed: string[] = [];
    const pipe = new LocalSpeechPipeline({
      turnGen: 99,
      enqueueSink: async (_gen, clause) => {
        enqueued.push(clause);
        return true;
      },
      onDisplayText: (txt) => displayed.push(txt),
    });
    pipe.pushDelta("我已经帮你把文件整理好了。");
    const finalDisplay = await pipe.finish(false);
    expect(finalDisplay).toContain("我已经帮你把文件整理好了");
    expect(displayed.length).toBeGreaterThan(0);
    expect(enqueued).toEqual([]);
    expect(pipe.hasEnqueuedSpeech()).toBe(false);

    const immediateSpoke = await pipe.speakImmediate("这条工具播报也必须保持静默。");
    expect(immediateSpoke).toBe(false);
    expect(enqueued).toEqual([]);

    // 2. Execution Mode unlocks immediate SSE streaming for visible desktop actions and bypasses speech gates
    expect(
      canStreamExecuteVoiceTool({
        toolCall: { name: "mouse_click", arguments: { x: 500, y: 500 } },
        sawReadOnlyInStream: false,
        hasLiveTurnSteers: false,
        requiresConfirmation: false,
        executionMode: true,
      }),
    ).toBe(true);
    expect(
      decidePreToolSpeechGate({
        timingMode: "speak_first",
        toolCalls: [{ name: "mouse_click", arguments: { x: 500, y: 500 } }],
        hasEnqueuedSpeechInThisStep: true,
        hasHeldVisualSpeechInThisStep: false,
        priorOrCurrentSpeechBusy: true,
        executionMode: true,
      }),
    ).toBe("none");

    // 3. System prompt injects EXECUTION MODE directly into immutable staticPrefix with EMPTY dynamicSections (pure append-only KV-cache)
    const execPrompt = buildSystemPromptParts(true, true, "帮我打开设置");
    expect(execPrompt.staticPrefix).toContain("EXECUTION MODE");
    expect(execPrompt.staticPrefix).not.toContain("LIVE VOICE (知行合一)");
    expect(execPrompt.dynamicSections).toEqual([]);

    // 4. Dual-speed panel-configurable fastThinkingLevel + Decision Model escalation + slim Execution Mode toolsets
    const { classifyExecutionPromptLane, DualSpeedExecutionController } = await import("./src/agent/dual-speed");
    const { getToolsForMode, inferExecutionToolGroups } = await import("./src/agent/tools");
    const { getControlProvider, setControlFastThinkingLevel } = await import("./src/llm/providers");
    const prevFastLevel = getControlProvider().fastThinkingLevel;
    try {
      setControlFastThinkingLevel("minimal");
      expect(getControlProvider().fastThinkingLevel).toBe("minimal");
      expect(classifyExecutionPromptLane("打开DeepSeek GitHub仓库并点开论文")).toBe("fast");
      expect(classifyExecutionPromptLane("详细分析一下这个项目的架构设计方案")).toBe("deep");

      const ctrl = new DualSpeedExecutionController({ initialLane: "fast" });
      expect(
        ctrl.resolveThinkingLevel({
          executionMode: true,
          fastThinkingLevel: "minimal",
          deepThinkingLevel: "medium",
        }),
      ).toEqual({ level: "minimal", lane: "fast" });

      // Decision Model unexpected popup / stall escalates transparently to panel's deepThinkingLevel
      ctrl.applyDecisionVisualVerdict("unexpected_popup");
      expect(
        ctrl.resolveThinkingLevel({
          executionMode: true,
          fastThinkingLevel: "minimal",
          deepThinkingLevel: "medium",
        }),
      ).toEqual({ level: "medium", lane: "deep" });
      expect(ctrl.consumeEscalationNote()).toContain("意外弹窗");

      // Progress returns cleanly to fast lane
      ctrl.applyDecisionVisualVerdict("progress_ok");
      ctrl.recordStepOutcome({
        ranGuiMutation: true,
        screenChanged: true,
        hadToolError: false,
        toolSignature: "mouse_click:1",
      });
      expect(
        ctrl.resolveThinkingLevel({
          executionMode: true,
          fastThinkingLevel: "minimal",
          deepThinkingLevel: "medium",
        }),
      ).toEqual({ level: "minimal", lane: "fast" });

      // Slim Execution Mode toolset keeps full visual/4D tools (annotate_screen, mouse_sketch, sweep) while dropping unused heavy groups
      const slimPlain = getToolsForMode(true, {
        liveScreenShare: true,
        executionMode: true,
        slimExecutionTools: true,
        promptHint: "点开右上角的设置按钮",
      });
      expect(slimPlain.some((t) => t.name === "mouse_click")).toBe(true);
      expect(slimPlain.some((t) => t.name === "annotate_screen")).toBe(true);
      expect(slimPlain.some((t) => t.name === "mouse_sketch")).toBe(true);
      expect(slimPlain.some((t) => t.name === "enable_toolset")).toBe(true);
      expect(slimPlain.some((t) => t.name === "web_search")).toBe(false);
      expect(slimPlain.some((t) => t.name === "memory_save")).toBe(false);
      expect(slimPlain.length).toBeLessThanOrEqual(17);

      expect(inferExecutionToolGroups("打开DeepSeek GitHub仓库看论文")).toContain("web");
      const slimWeb = getToolsForMode(true, {
        liveScreenShare: true,
        executionMode: true,
        slimExecutionTools: true,
        promptHint: "打开DeepSeek GitHub仓库看论文",
      });
      expect(slimWeb.some((t) => t.name === "web_search")).toBe(true);
      expect(slimWeb.some((t) => t.name === "web_fetch")).toBe(true);
    } finally {
      setControlFastThinkingLevel(prevFastLevel);
    }

    // 5. Switching to Voice Mode restores LIVE VOICE narration and smooth mouse speed
    setInteractionMode("voice");
    expect(settings().interactionMode).toBe("voice");
    expect(settings().autoSpeakOutcome).toBe(true);
    expect(resolveEffectiveActionSpeed()).toBe(settings().mouseSpeed);
    const voicePrompt = buildSystemPromptParts(true, true, "帮我看看这里");
    expect(voicePrompt.staticPrefix).not.toContain("EXECUTION MODE");
    expect(voicePrompt.staticPrefix).toContain("LIVE VOICE (知行合一)");

    // 6. Visual fallback text formatter strips tags/markdown cleanly & splits long notes across multiple cards without truncation
    expect(formatSilentVisualFallbackText("[TONE:warm] **已完成**：点击了右上角按钮。")).toBe(
      "已完成：点击了右上角按钮。",
    );
    const longVisualReply = [
      "第一部分：我已经检查完当前仓库的所有配置文件、依赖版本与原生桥接模块，基础校验全部通过。",
      "第二部分：接下来会把屏幕上的文字卡片升级成与主面板一致的原生毛玻璃浮窗，去掉左侧竖条并消除末尾裁切。",
      "第三部分：当内容较多时会自动按段落和句读拆成多张互不重叠的卡片，完整展示每一句话，不再截断成省略号。",
      "第四部分：卡片停留时间会随字数自动延长，鼠标悬停在任意卡片上会立刻暂停倒计时，并可随时点击右上角关闭按钮。",
    ].join("\n");
    const splitCards = splitScreenNoteCards(longVisualReply, { maxWeightedChars: 100, maxLines: 3 });
    expect(splitCards.length).toBeGreaterThanOrEqual(2);
    expect(splitCards.join("\n")).toContain("第一部分");
    expect(splitCards.join("\n")).toContain("第四部分");
    expect(splitCards.join("\n")).not.toContain("…");
    expect(computeAdaptiveNoteHoldSeconds("已完成操作", 1)).toBeGreaterThanOrEqual(8);
    expect(computeAdaptiveNoteHoldSeconds(longVisualReply, splitCards.length)).toBeGreaterThanOrEqual(20);
  } finally {
    setInteractionMode(prevMode);
  }
});

test("panel toggles for memoryEnabled, knowledgeEnabled, skillsEnabled, and slot thinkingLevel take full effect", async () => {
  const { getToolsForMode } = await import("./src/agent/tools");
  const { setMemoryEnabled } = await import("./src/agent/memory");
  const { setSkillsMasterEnabled } = await import("./src/agent/skills");
  const {
    getControlProvider,
    getBackgroundProvider,
    setKnowledgeEnabled,
    setModelSlotThinkingLevel,
    settings,
  } = await import("./src/llm/providers");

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

test("standalone floating feedback window opens on draft, supports authorized agent submit, and shows receipt", async () => {
  const {
    closeFeedbackWindow,
    feedbackSubmittedReceipt,
    feedbackWindowOpen,
    submitFeedbackOnUserBehalf,
  } = await import("./src/agent/feedback");
  const { getToolsForMode } = await import("./src/agent/tools");

  expect(getToolsForMode(true).some((t) => t.name === "feedback_submit")).toBe(true);

  resetFeedbackStateForTest();
  let submittedBodies: Array<Record<string, unknown>> = [];
  setFeedbackAdaptersForTest({
    readSystemVersionPlist: async () =>
      "<key>ProductVersion</key><string>27.2.1</string><key>ProductBuildVersion</key><string>26B131</string>",
    fetchImpl: (async (_url, init) => {
      submittedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return new Response(
        JSON.stringify({ ok: true, ticketId: "FB-20261220-TEST", receivedAt: "2026-12-20T14:30:00Z" }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch,
  });

  try {
    // 1. Preparing a draft opens the standalone floating feedback window
    const draft = await prepareFeedbackDraft({
      source: "agent_prefilled",
      category: "bug",
      title: "弹窗测试标题",
      description: "原始描述",
    });
    expect(feedbackWindowOpen()).toBe(true);
    expect(pendingFeedbackDraft()?.draftId).toBe(draft.draftId);
    expect(feedbackSubmittedReceipt()).toBeNull();

    // 2. Unauthorized agent submit is rejected without calling network
    const blocked = await submitFeedbackOnUserBehalf({ userAuthorized: false });
    expect(blocked.ok).toBe(false);
    expect(submittedBodies.length).toBe(0);
    expect(pendingFeedbackDraft()?.draftId).toBe(draft.draftId);

    // 3. User-authorized agent submit applies optional edits, submits once, and shows confirmation receipt
    const res = await submitFeedbackOnUserBehalf({
      userAuthorized: true,
      title: "用户修改后的标题",
      contact: "test@example.com",
    });
    expect(res.ok).toBe(true);
    expect(res.ticketId).toBe("FB-20261220-TEST");
    expect(submittedBodies.length).toBe(1);
    expect(submittedBodies[0]?.title).toBe("用户修改后的标题");
    expect(submittedBodies[0]?.contact).toBe("test@example.com");
    expect(pendingFeedbackDraft()).toBeNull();
    expect(feedbackWindowOpen()).toBe(true);
    expect(feedbackSubmittedReceipt()?.ticketId).toBe("FB-20261220-TEST");
    expect(feedbackSubmittedReceipt()?.submittedBy).toBe("agent");

    closeFeedbackWindow();
    expect(feedbackWindowOpen()).toBe(false);
    expect(feedbackSubmittedReceipt()).toBeNull();
  } finally {
    resetFeedbackStateForTest();
  }
});

test("paused takeover cursor phase, header status, and live talk-while-acting narration helpers work", async () => {
  const { realtimeLivePausedInfo } = await import("./src/agent/local-live");
  const { buildNaturalToolLeadIn, buildSystemPromptParts } = await import("./src/agent/runner");
  const { resolveMainHeaderStatus } = await import("./src/ui/MainView");
  const { setAutoSpeakOutcome, settings } = await import("./src/llm/providers");

  const prevAutoSpeak = settings().autoSpeakOutcome;
  try {
    // 1. Paused takeover cursor payload & header badge
    realtimeLivePausedInfo.set({
      statusLabel: "已暂停（剩余 2 步）· 说「继续」恢复",
      cursorLabel: "已暂停(2步待续)·说继续",
      remainingSteps: ["点击发送GIF", "输入补充消息"],
    });
    const pausedCursor = buildLiveCursorPayload("paused");
    expect(pausedCursor.cmd).toBe("mode");
    expect(pausedCursor.label).toBe("已暂停(2步待续)·说继续");

    const hdr = resolveMainHeaderStatus({
      realtimeLiveConnecting: false,
      realtimeLiveActive: true,
      realtimeLiveStatus: "已暂停（剩余 2 步）· 说「继续」恢复",
      realtimeLiveMuted: false,
      realtimeSessionMode: "live",
      pttPressed: false,
      pttHotkeyLabel: "Fn",
      agentStatus: "idle",
      agentStatusText: "",
      voiceNotice: null,
      recentMemoryHint: null,
      lastSkillLoadedHint: null,
      hasCurrentSession: true,
    });
    expect(hdr.primary).toBe("已暂停");
    expect(hdr.dotTone).toBe("amber");
    expect(hdr.pulse).toBe(false);

    // 2. Talk-while-acting prompt guidance & silent-tool bridge cues
    setAutoSpeakOutcome(true);
    const livePrompt = buildSystemPromptParts(true, true, "帮我给微信发张图");
    expect(livePrompt.staticPrefix).toContain("TALK WHILE ACTING");
    expect(livePrompt.staticPrefix).toContain("feedback_submit");
    expect(buildNaturalToolLeadIn("mouse_click", { label: "发送GIF" })).toBe("好，我先点一下发送GIF");
    expect(buildNaturalToolLeadIn("mcp_image_relay__image_generate", {})).toContain("生成图片");
  } finally {
    realtimeLivePausedInfo.set(null);
    setAutoSpeakOutcome(prevAutoSpeak);
  }
});

test("mergeMemoryStores preserves disk memories and user preferences across app updates/empty Storage", async () => {
  const { mergeMemoryStores } = await import("./src/agent/memory");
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

test("shouldAutoClosePttSession closes standalone PTT only when completely idle and never closes live calls", async () => {
  const { shouldAutoClosePttSession } = await import("./src/agent/runner");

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

test("LiveSpeechBeatScheduler keeps shallow lookahead buffer, naturally drops stale beats while finishing active clause, and preserves must-deliver + continuity", async () => {
  await withVoiceMode(async () => {
  let audioState: LocalAudioTelemetrySnapshot = {
    speaking: false,
    ttsInFlight: false,
    bufferedMs: 0,
  };
  const dispatched: Array<{ turnGen: number; clause: string; instruct: string }> = [];
  const scheduler = new LiveSpeechBeatScheduler({
    turnGen: 777,
    ephemeralLookaheadMs: 1000,
    mustDeliverLookaheadMs: 1400,
    inFlightHoldMs: 0,
    telemetryProbe: () => audioState,
    dispatchSink: async (turnGen, clause, _voice, instruct) => {
      dispatched.push({ turnGen, clause, instruct });
      // Simulate Rust setting ttsInFlight immediately when a clause is sent to Qwen3-TTS
      audioState = { speaking: true, ttsInFlight: true, bufferedMs: 2200 };
      return true;
    },
  });

  const supersededEvents: Array<{ beatId: number; droppedClause: string; dispatchedText: string }> = [];
  const beat1 = new LocalSpeechPipeline({
    turnGen: 777,
    stepIndex: 0,
    beatId: 1,
    scheduler,
    defaultDroppable: true,
    onClauseSuperseded: (info) => supersededEvents.push(info),
  });

  // Step 1 streams 3 clauses: only Clause 1A enters TTS immediately; 1B & 1C stay shallow in Slot B!
  beat1.pushDelta("好，我先写第一段标题。");
  beat1.pushDelta("然后顺便把时间格式调成按月统计。");
  beat1.pushDelta("这样待会儿对比起来更清楚。");
  beat1.markToolCallStarted("keyboard_type");
  await beat1.finish(true);

  expect(dispatched.length).toBe(1);
  expect(dispatched[0].clause).toBe("好，我先写第一段标题。");
  expect(scheduler.getPendingCount()).toBe(2);

  // While Slot A (Clause 1A) is still playing with 2200ms buffered, Step 2 advances!
  const beat2 = new LocalSpeechPipeline({
    turnGen: 777,
    stepIndex: 1,
    beatId: 2,
    scheduler,
    defaultDroppable: true,
    onFirstClause: (bId) => {
      scheduler.supersedeOlderBeats(bId, "next_beat_speech");
    },
  });
  beat2.pushDelta("好，接着把第二段正文写进去。");
  beat2.markToolCallStarted("keyboard_type");
  await beat2.finish(true);

  // Stale un-dispatched clauses 1B & 1C from Beat 1 were naturally dropped without hard-cutting 1A!
  expect(supersededEvents.length).toBe(2);
  expect(beat1.getDispatchedText()).toBe("好，我先写第一段标题。");
  expect(beat1.getSupersededClauses()).toEqual([
    "然后顺便把时间格式调成按月统计。",
    "这样待会儿对比起来更清楚。",
  ]);
  // Still holding Beat 2's clause while Slot A has 2200ms left (> 1000ms lookahead)
  expect(dispatched.length).toBe(1);

  // Now Slot A finishes synthesis and drains to 850ms remaining (inside 1000ms predictive lookahead!)
  audioState = { speaking: true, ttsInFlight: false, bufferedMs: 850 };
  scheduler.onAudioTelemetry(audioState);
  await Promise.resolve();
  await Promise.resolve();

  // Beat 2's clause seamlessly dispatches on the SAME turnGen with conversational continuity!
  expect(dispatched.length).toBe(2);
  expect(dispatched[1].turnGen).toBe(777);
  expect(dispatched[1].clause).toBe("好，接着把第二段正文写进去。");
  expect(dispatched[1].instruct).toContain("衔接");

  // Final wrap-up (no tools) promotes remaining clauses to must-deliver & prosodically coalesces them!
  audioState = { speaking: true, ttsInFlight: true, bufferedMs: 1800 };
  const beat3Final = new LocalSpeechPipeline({
    turnGen: 777,
    stepIndex: 2,
    beatId: 3,
    scheduler,
    defaultDroppable: true,
  });
  beat3Final.pushDelta("三点纪要都写好了。");
  beat3Final.pushDelta("你看这样排版舒服吗？");
  await beat3Final.finish(false);

  // Even if another beat supersedes, beat 3's must-deliver final reply is NEVER dropped!
  const dropCheck = scheduler.supersedeOlderBeats(4, "noop");
  expect(dropCheck.droppedCount).toBe(0);

  audioState = { speaking: true, ttsInFlight: false, bufferedMs: 1100 };
  scheduler.onAudioTelemetry(audioState);
  await Promise.resolve();
  await Promise.resolve();
  expect(dispatched.length).toBeGreaterThanOrEqual(3);
  expect(dispatched.some((d) => d.clause.includes("三点纪要都写好了"))).toBe(true);

  scheduler.cancelAll();
  });
});

test("LiveSpeechBeatScheduler protects critical mid-action questions while dropping stale filler on silent action advance", async () => {
  await withVoiceMode(async () => {
  let audioState: LocalAudioTelemetrySnapshot = {
    speaking: false,
    ttsInFlight: false,
    bufferedMs: 0,
  };
  const dispatched: string[] = [];
  const scheduler = new LiveSpeechBeatScheduler({
    turnGen: 888,
    ephemeralLookaheadMs: 1000,
    inFlightHoldMs: 0,
    telemetryProbe: () => audioState,
    dispatchSink: async (_turnGen, clause) => {
      dispatched.push(clause);
      audioState = { speaking: true, ttsInFlight: true, bufferedMs: 2000 };
      return true;
    },
  });

  const beat1 = new LocalSpeechPipeline({
    turnGen: 888,
    stepIndex: 0,
    beatId: 1,
    scheduler,
    defaultDroppable: true,
  });
  beat1.pushDelta("我先打开这个文档看一下。");
  beat1.pushDelta("顺便把字体再调大一点。");
  beat1.pushDelta("这里需要你先扫码登录一下？");
  beat1.markToolCallStarted("annotate_screen");
  await beat1.finish(true);

  // Silent Beat 2 advances to a new action without speaking: drops stale filler, KEEPS critical login question!
  const res = scheduler.supersedeOlderBeats(2, "next_beat_action");
  expect(res.droppedClauses).toEqual(["顺便把字体再调大一点。"]);
  expect(scheduler.getPendingCount()).toBe(1);

  audioState = { speaking: true, ttsInFlight: false, bufferedMs: 900 };
  scheduler.onAudioTelemetry(audioState);
  await Promise.resolve();
  await Promise.resolve();
  expect(dispatched).toEqual(["我先打开这个文档看一下。", "这里需要你先扫码登录一下？"]);

  scheduler.cancelAll();
  });
});

test("Eye-Hand-Mouth LiveVisualSyncController detects external SCStream drift, triggers speech soft-supersede, clears stale annotations, and guards blind actions", async () => {
  await withVoiceMode(async () => {
  // 1. Suppresses self-caused edits while catching external app switch & major scene shift
  expect(
    evaluateExternalVisualDrift({
      pulse: {
        running: true,
        seq: 12,
        baselineSeq: 10,
        frameAgeMs: 40,
        quietMs: 80,
        motionActive: false,
        lastChangeRatio: 0.35,
        driftRatio: 0.42,
        frontmostApp: "Notes",
        frontmostPid: 100,
        frontmostChangedSinceBaseline: false,
        sceneShifted: true,
      },
      expectedApp: "Notes",
      selfActionInFlight: true,
      msSinceSelfActionEnded: 0,
    }),
  ).toBeNull();

  const externalShift = evaluateExternalVisualDrift({
    pulse: {
      running: true,
      seq: 15,
      baselineSeq: 10,
      frameAgeMs: 50,
      quietMs: 120,
      motionActive: false,
      lastChangeRatio: 0.45,
      driftRatio: 0.48,
      frontmostApp: "Safari",
      frontmostPid: 200,
      frontmostChangedSinceBaseline: true,
      sceneShifted: true,
    },
    expectedApp: "Notes",
    selfActionInFlight: false,
    msSinceSelfActionEnded: 1500,
  });
  expect(externalShift?.kind).toBe("app_switched");
  expect(externalShift?.summary).toContain("Notes");
  expect(externalShift?.summary).toContain("Safari");

  // 2. Pre-Action Visual Guard stops blind clicks/typing on stale screens while allowing open_app
  const blockedClick = evaluatePreActionVisualGuard({
    toolName: "mouse_click",
    pulse: {
      running: true,
      seq: 20,
      baselineSeq: 15,
      frameAgeMs: 30,
      quietMs: 90,
      motionActive: false,
      lastChangeRatio: 0.4,
      driftRatio: 0.46,
      frontmostApp: "Safari",
      frontmostPid: 200,
      frontmostChangedSinceBaseline: false,
      sceneShifted: true,
    },
    expectedApp: "Safari",
    stepAlreadyMutatedScreen: false,
  });
  expect(blockedClick.allow).toBe(false);
  expect(blockedClick.kind).toBe("scene_shifted");

  const blockedMidBatchType = evaluatePreActionVisualGuard({
    toolName: "keyboard_type",
    pulse: {
      running: true,
      seq: 22,
      baselineSeq: 20,
      frameAgeMs: 25,
      quietMs: 60,
      motionActive: false,
      lastChangeRatio: 0.5,
      driftRatio: 0.5,
      frontmostApp: "Finder",
      frontmostPid: 300,
      frontmostChangedSinceBaseline: true,
      sceneShifted: true,
    },
    expectedApp: "Notes",
    stepAlreadyMutatedScreen: true,
    batchLaunchedApp: false,
  });
  expect(blockedMidBatchType.allow).toBe(false);
  expect(blockedMidBatchType.kind).toBe("app_switched");

  const allowedOpenApp = evaluatePreActionVisualGuard({
    toolName: "open_app",
    pulse: {
      running: true,
      seq: 22,
      baselineSeq: 20,
      frameAgeMs: 25,
      quietMs: 60,
      motionActive: false,
      lastChangeRatio: 0.5,
      driftRatio: 0.8,
      frontmostApp: "Finder",
      frontmostPid: 300,
      frontmostChangedSinceBaseline: true,
      sceneShifted: true,
    },
    expectedApp: "Notes",
    stepAlreadyMutatedScreen: false,
  });
  expect(allowedOpenApp.allow).toBe(true);

  // 3. End-to-end: External scene shift while Halo is narrating drops stale queued clauses & clears annotation
  let audioState: LocalAudioTelemetrySnapshot = {
    speaking: false,
    ttsInFlight: false,
    bufferedMs: 0,
  };
  const dispatched: string[] = [];
  const scheduler = new LiveSpeechBeatScheduler({
    turnGen: 999,
    ephemeralLookaheadMs: 1000,
    inFlightHoldMs: 0,
    telemetryProbe: () => audioState,
    dispatchSink: async (_turnGen, clause) => {
      dispatched.push(clause);
      audioState = { speaking: true, ttsInFlight: true, bufferedMs: 2000 };
      return true;
    },
  });

  let clearedAnnotation = false;
  let beatSeq = 1;
  let currentPulse = {
    running: true,
    seq: 5,
    baselineSeq: 5,
    frameAgeMs: 30,
    quietMs: 400,
    motionActive: false,
    lastChangeRatio: 0.0,
    driftRatio: 0.0,
    frontmostApp: "Notes",
    frontmostPid: 100,
    frontmostChangedSinceBaseline: false,
    sceneShifted: false,
  };
  const visualSync = new LiveVisualSyncController({
    pulseProbe: async () => currentPulse,
    onExternalSceneShift: () => {
      scheduler.supersedeOlderBeats(++beatSeq, "visual_scene_shift");
    },
    onClearStaleAnnotation: () => {
      clearedAnnotation = true;
    },
  });
  visualSync.onFrameAnchored("Notes", 5);
  visualSync.markAnnotationActive(true);

  const step1 = new LocalSpeechPipeline({
    turnGen: 999,
    stepIndex: 0,
    beatId: 1,
    scheduler,
    defaultDroppable: true,
  });
  step1.pushDelta("你看备忘录左上角这个按钮。");
  step1.pushDelta("我待会儿顺便把下面的标签也整理一下。");
  step1.markToolCallStarted("annotate_screen");
  await step1.finish(true);
  expect(dispatched).toEqual(["你看备忘录左上角这个按钮。"]);
  expect(scheduler.getPendingCount()).toBe(1);

  // Screen switches externally to Safari while Halo is still speaking Clause 1A
  currentPulse = {
    ...currentPulse,
    seq: 9,
    driftRatio: 0.62,
    lastChangeRatio: 0.62,
    frontmostApp: "Safari",
    frontmostPid: 200,
    frontmostChangedSinceBaseline: true,
    sceneShifted: true,
  };
  const driftEvt = await visualSync.tick();
  expect(driftEvt?.kind).toBe("app_switched");
  expect(clearedAnnotation).toBe(true);
  // Stale un-spoken clause about Notes was naturally dropped; active clause 1A was NOT hard-cut!
  expect(scheduler.getPendingCount()).toBe(0);
  expect(step1.getSupersededClauses()).toEqual(["我待会儿顺便把下面的标签也整理一下。"]);
  expect(visualSync.consumePendingShiftNote()).toContain("Safari");

  const tel = formatLiveVideoStreamTelemetry({
    motionActive: true,
    quietMs: 55,
    lastChangeRatio: 0.18,
    externalShiftNote: "画面已切换",
  });
  expect(tel).toContain("video_stream=animating(delta=18%, quiet=55ms)");
  expect(tel).toContain("画面已切换");

  visualSync.stop();
  scheduler.cancelAll();
  });
});

test("resolveAdaptiveFirstByteTimeoutMs enforces crisp TTFT watchdogs in live voice and relaxes for local/heavy thinking", () => {
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: true, thinkingLevel: "minimal" })).toBe(12_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: true, thinkingLevel: "low" })).toBe(12_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: true, thinkingLevel: "medium" })).toBe(45_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: true, thinkingLevel: "high" })).toBe(75_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: false, thinkingLevel: "minimal" })).toBe(22_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: false, thinkingLevel: "medium" })).toBe(60_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: false, thinkingLevel: "high" })).toBe(90_000);
  expect(
    resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: true, thinkingLevel: "minimal", isLocal: true }),
  ).toBeUndefined();
});

test("Gemini streaming thought heartbeat and non-retryable spending-cap quota detection", () => {
  const patchMed = buildThinkingPatch({
    protocol: "gemini",
    providerId: "gemini",
    model: "gemini-4-helium",
    level: "medium",
    includeThoughts: true,
  }) as { generationConfig: { thinkingConfig: Record<string, unknown> } };
  expect(patchMed.generationConfig.thinkingConfig.thinkingLevel).toBe("MEDIUM");
  expect(patchMed.generationConfig.thinkingConfig.includeThoughts).toBe(true);

  const patchMin = buildThinkingPatch({
    protocol: "gemini",
    providerId: "gemini",
    model: "gemini-4-helium",
    level: "minimal",
    includeThoughts: true,
  }) as { generationConfig: { thinkingConfig: Record<string, unknown> } };
  expect(patchMin.generationConfig.thinkingConfig.thinkingLevel).toBe("MINIMAL");
  expect(patchMin.generationConfig.thinkingConfig.includeThoughts).toBeUndefined();

  expect(
    isNonRetryableQuotaError(429, {
      error: {
        message:
          "Your project is temporarily rate-limited to prevent exceeding its monthly spending cap.",
      },
    }),
  ).toBe(true);
  expect(
    isNonRetryableQuotaError(429, { error: { message: "Too many requests, please slow down." } }),
  ).toBe(false);
  expect(
    formatFriendlyHttpError(
      429,
      "Your project is temporarily rate-limited to prevent exceeding its monthly spending cap.",
    ),
  ).toContain("消费上限或额度限流");
});

test("mouse_sketch parses structured & shorthand curved strokes and flows alongside narration", () => {
  const parsed = parseSketchStrokesArg([
    {
      points: [
        { x: 320, y: 410 },
        { x: 380, y: 310, pause_ms: 120 },
        { x: 490, y: 340 },
      ],
    },
    [
      [490, 340],
      [560, 420, 90],
    ],
  ]);
  expect(parsed.length).toBe(2);
  expect(parsed[0].length).toBe(3);
  expect(parsed[0][1].pauseMs).toBe(120);
  expect(parsed[1].length).toBe(2);
  expect(parsed[1][1].pauseMs).toBe(90);

  expect(isGuiStateMutationTool("mouse_sketch")).toBe(true);
  expect(isVisibleDesktopActionTool("mouse_sketch")).toBe(true);
  expect(TRAJECTORY_TOOLS.has("mouse_sketch")).toBe(true);

  // Pure mouse_sketch beat flows concurrently with its own narration ("边画边说、边画边想")
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "mouse_sketch", arguments: { strokes: [] } }],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: false,
    }),
  ).toBe("wait_audio_start_or_backlog");

  // Still waits for prior beat's unfinished speech or mixed click+sketch turns
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "mouse_sketch", arguments: { strokes: [] } }],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: true,
    }),
  ).toBe("wait_idle");
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [
        { name: "mouse_click", arguments: { x: 200, y: 200 } },
        { name: "mouse_sketch", arguments: { strokes: [] } },
      ],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: false,
    }),
  ).toBe("wait_idle");
});

test("visual sync ignores transient overlays, prevents sticky frontmost spam, and deduplicates scene_shifted per baseline", async () => {
  expect(isTransientOverlayAppName("CleanShot X")).toBe(true);
  expect(isTransientOverlayAppName("Halo")).toBe(true);
  expect(isTransientOverlayAppName("ControlCenter")).toBe(true);
  expect(isTransientOverlayAppName("Safari")).toBe(false);

  const recorderFlickerPulse = {
    running: true,
    seq: 20,
    baselineSeq: 18,
    frameAgeMs: 40,
    quietMs: 320,
    motionActive: false,
    lastChangeRatio: 0.005,
    driftRatio: 0.005,
    frontmostApp: "CleanShot X",
    frontmostPid: 888,
    frontmostChangedSinceBaseline: true,
    sceneShifted: false,
  };
  expect(
    evaluateExternalVisualDrift({
      pulse: recorderFlickerPulse,
      expectedApp: "Grok Build",
      selfActionInFlight: false,
      msSinceSelfActionEnded: 2000,
    }),
  ).toBeNull();
  expect(
    evaluatePreActionVisualGuard({
      toolName: "mouse_click",
      pulse: recorderFlickerPulse,
      expectedApp: "Grok Build",
      stepAlreadyMutatedScreen: false,
    }).allow,
  ).toBe(true);

  // Sticky ObjC flag when prevApp === currentApp must NEVER emit false app_switched
  expect(
    evaluateExternalVisualDrift({
      pulse: {
        ...recorderFlickerPulse,
        frontmostApp: "Notes",
        frontmostChangedSinceBaseline: true,
      },
      expectedApp: "Notes",
      selfActionInFlight: false,
      msSinceSelfActionEnded: 2000,
    }),
  ).toBeNull();

  // LiveVisualSyncController fires scene_shifted at most once per anchored baselineSeq
  let shiftCount = 0;
  let currentPulse = {
    running: true,
    seq: 42,
    baselineSeq: 40,
    frameAgeMs: 30,
    quietMs: 400,
    motionActive: false,
    lastChangeRatio: 0.45,
    driftRatio: 0.45,
    frontmostApp: "Safari",
    frontmostPid: 300,
    frontmostChangedSinceBaseline: false,
    sceneShifted: true,
  };
  const controller = new LiveVisualSyncController({
    pulseProbe: async () => currentPulse,
    onExternalSceneShift: () => {
      shiftCount += 1;
    },
  });
  controller.onFrameAnchored("Safari", 40);
  await controller.tick();
  await controller.tick();
  expect(shiftCount).toBe(1);
  controller.stop();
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

test("non-droppable live voice narration preserves all queued clauses across beats while still dropping stale synthetic fillers", async () => {
  await withVoiceMode(async () => {
  let audioState: LocalAudioTelemetrySnapshot = {
    speaking: false,
    ttsInFlight: false,
    bufferedMs: 0,
  };
  const dispatched: string[] = [];
  const scheduler = new LiveSpeechBeatScheduler({
    turnGen: 901,
    ephemeralLookaheadMs: 1000,
    mustDeliverLookaheadMs: 1400,
    inFlightHoldMs: 0,
    telemetryProbe: () => audioState,
    dispatchSink: async (_turnGen, clause) => {
      dispatched.push(clause);
      audioState = { speaking: true, ttsInFlight: true, bufferedMs: 2200 };
      return true;
    },
  });

  // Beat 1: real LLM narration (`defaultDroppable: false`) with 3 clauses + a tool call
  const beat1 = new LocalSpeechPipeline({
    turnGen: 901,
    stepIndex: 0,
    beatId: 1,
    scheduler,
    defaultDroppable: false,
  });
  beat1.pushDelta("这一页先看核心痛点。");
  beat1.pushDelta("传统方式需要频繁手动切换窗口。");
  beat1.pushDelta("而我们用一条龙流程直接打通。");
  beat1.markToolCallStarted("mouse_click");
  await beat1.finish(true);

  // Also queue a synthetic droppable filler on Beat 1
  scheduler.enqueue({
    turnGen: 901,
    beatId: 1,
    clause: "嗯，我想一下…",
    voice: "Vivian",
    instruct: "",
    droppable: true,
  });

  expect(dispatched).toEqual(["这一页先看核心痛点。"]);

  // Beat 2 starts speaking while Beat 1's remaining clauses are still queued in Slot B
  const beat2 = new LocalSpeechPipeline({
    turnGen: 901,
    stepIndex: 1,
    beatId: 2,
    scheduler,
    defaultDroppable: false,
    onFirstClause: (bId) => {
      scheduler.supersedeOlderBeats(bId, "next_beat_speech");
    },
  });
  beat2.pushDelta("接着我们翻到下一页看产品架构。");
  beat2.markToolCallStarted("mouse_click");
  await beat2.finish(true);

  // Beat 1's real clauses MUST NOT be superseded; only the synthetic filler is dropped
  expect(beat1.getSupersededClauses()).toEqual([]);

  // Drain remaining beats naturally
  for (let i = 0; i < 4; i++) {
    audioState = { speaking: true, ttsInFlight: false, bufferedMs: 900 };
    scheduler.onAudioTelemetry(audioState);
    await Promise.resolve();
    await Promise.resolve();
  }

  const allSpoken = dispatched.join("");
  expect(allSpoken).toContain("这一页先看核心痛点。");
  expect(allSpoken).toContain("传统方式需要频繁手动切换窗口。");
  expect(allSpoken).toContain("而我们用一条龙流程直接打通。");
  expect(allSpoken).toContain("接着我们翻到下一页看产品架构。");
  expect(allSpoken).not.toContain("嗯，我想一下…");

  // Long multi-clause step (>8 clauses) with a tool call must NOT drop the trailing flushed clause
  const longDispatched: string[] = [];
  const longBeat = new LocalSpeechPipeline({
    turnGen: 902,
    stepIndex: 0,
    beatId: 1,
    defaultDroppable: false,
    enqueueSink: async (_tg, clause) => {
      longDispatched.push(clause);
      return true;
    },
  });
  for (let i = 1; i <= 9; i++) {
    longBeat.pushDelta(`这是第${i}条完整说明内容。`);
  }
  longBeat.pushDelta("最后这条收尾句也不能被截断");
  await longBeat.finish(true);
  expect(longDispatched.join("")).toContain("最后这条收尾句也不能被截断");

  // Transient overlay (CleanShot X) over an active animating page must NOT trigger false app_switched
  expect(
    evaluateExternalVisualDrift({
      pulse: {
        running: true,
        seq: 30,
        baselineSeq: 25,
        frameAgeMs: 30,
        quietMs: 200,
        motionActive: false,
        lastChangeRatio: 0.28,
        driftRatio: 0.22,
        frontmostApp: "CleanShot X",
        frontmostPid: 888,
        frontmostChangedSinceBaseline: true,
        sceneShifted: false,
      },
      expectedApp: "Google Chrome",
      selfActionInFlight: false,
      msSinceSelfActionEnded: 2000,
    }),
  ).toBeNull();

  scheduler.disposeWhenIdle();
  });
});

test("settled thought-speech-action rhythm blocks mid-stream desktop jump-ahead, bridges post-dispatch IPC gaps, and confirms quiet settle before acting", async () => {
  // 1. Live Voice Mode never stream-executes visible desktop actions mid-SSE before speech settles
  for (const name of [
    "mouse_click",
    "mouse_move",
    "mouse_drag",
    "mouse_scroll",
    "keyboard_hotkey",
    "keyboard_type",
    "open_app",
    "open_url",
    "annotate_screen",
    "screen_sweep_sample",
  ]) {
    expect(
      canStreamExecuteVoiceTool({
        toolCall: { name, arguments: {} },
        sawReadOnlyInStream: false,
        hasLiveTurnSteers: false,
        requiresConfirmation: false,
      }),
    ).toBe(false);
  }
  expect(
    canStreamExecuteVoiceTool({
      toolCall: { name: "memory_save", arguments: { content: "note" } },
      sawReadOnlyInStream: false,
      hasLiveTurnSteers: false,
      requiresConfirmation: false,
    }),
  ).toBe(true);

  // 2. Default `speak_first` gates page flips, clicks, typing, and prior-beat overlap behind `wait_idle`
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "keyboard_hotkey", arguments: { keys: ["right"] } }],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
    }),
  ).toBe("wait_idle");
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "mouse_click", arguments: { x: 500, y: 500 } }],
      hasEnqueuedSpeechInThisStep: false,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
    }),
  ).toBe("wait_idle");
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "annotate_screen", arguments: { x: 400, y: 300 } }],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: true,
    }),
  ).toBe("wait_idle");

  // 3. `LiveSpeechBeatScheduler.hasPendingWork()` stays true during post-dispatch IPC hold window
  // until audio telemetry confirms synthesis/playback started
  const holdScheduler = new LiveSpeechBeatScheduler({
    turnGen: 950,
    inFlightHoldMs: 220,
    telemetryProbe: () => ({ speaking: false, ttsInFlight: false, bufferedMs: 0 }),
    dispatchSink: async () => true,
  });
  holdScheduler.enqueue({
    turnGen: 950,
    beatId: 1,
    clause: "先说完这一句再翻页。",
    voice: "Vivian",
    instruct: "",
    droppable: false,
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(holdScheduler.getPendingCount()).toBe(0);
  expect(holdScheduler.hasPendingWork()).toBe(true);
  holdScheduler.onAudioTelemetry({ speaking: true, ttsInFlight: true, bufferedMs: 1200 });
  expect(holdScheduler.hasPendingWork()).toBe(false);
  holdScheduler.disposeWhenIdle();

  // 4. `waitForLocalSpeechIdle` resists brief inter-clause silence flickers via `settleQuietMs`
  // and exits safely on stalled non-advancing telemetry via `stallTimeoutMs`
  let tick = 0;
  // Ticks: busy, busy, 1-tick gap (false), busy again (next clause!), then quiet continuously
  const busyPattern = [true, true, false, true, true, false, false, false, false, false, false];
  const drained = await waitForLocalSpeechIdle(2_000, undefined, {
    minGraceMs: 0,
    settleQuietMs: 100,
    probeBusy: () => {
      const val = busyPattern[Math.min(tick, busyPattern.length - 1)];
      tick += 1;
      return val;
    },
  });
  expect(drained).toBe(true);
  expect(tick).toBeGreaterThanOrEqual(7);

  const stalled = await waitForLocalSpeechIdle(5_000, undefined, {
    minGraceMs: 0,
    settleQuietMs: 0,
    stallTimeoutMs: 1_000,
    probeBusy: () => true,
    probeProgress: () => "stuck:1:1:10:0:1",
  });
  expect(stalled).toBe(false);
});

test("unified OpenRouter catalog sync maps all providers safely with real vision/tools capabilities and filters incompatible models", () => {
  const sampleRaw = [
    {
      id: "deepseek/deepseek-v4.1-flash-1214",
      name: "DeepSeek: DeepSeek V4.1 Flash (1214)",
      created: 1797250980,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning", "max_tokens"],
    },
    {
      id: "deepseek/deepseek-v4.1-flash-1214:batch",
      name: "DeepSeek: DeepSeek V4.1 Flash (1214) (batch)",
      created: 1797250980,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "deepseek/deepseek-v4-pro-0813",
      name: "DeepSeek: DeepSeek V4 Pro",
      created: 1786549364,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning"],
    },
    {
      id: "anthropic/claude-sonnet-5.6",
      name: "Anthropic: Claude Sonnet 5.6",
      created: 1797877358,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning"],
    },
    {
      id: "anthropic/claude-mythos-5.2",
      name: "Anthropic: Claude Mythos 5.2",
      created: 1794189415,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "~google/gemini-helium-latest",
      name: "Internal Alias",
      created: 1797612339,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "google/gemini-helium",
      name: "Google: Gemini Helium",
      created: 1797612338,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning"],
    },
    {
      id: "google/gemini-nano-banana-3",
      name: "Google: Nano Banana 3",
      created: 1796749366,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["image", "text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "google/lyria-4",
      name: "Google: Lyria 4",
      created: 1797376078,
      architecture: { input_modalities: ["text"], output_modalities: ["text", "audio"] },
      supported_parameters: [],
    },
    {
      id: "openai/gpt-6.3-astra",
      name: "OpenAI: GPT-6.3 Astra",
      created: 1796996550,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning"],
    },
    {
      id: "openai/gpt-6.2-cyber",
      name: "OpenAI: GPT-6.2 Cyber",
      created: 1797888342,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["reasoning"],
    },
    {
      id: "qwen/qwen4-max",
      name: "Qwen: Qwen4 Max",
      created: 1794795526,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "qwen/qwen3.8-max-0902",
      name: "Qwen: Qwen3.8 Max",
      created: 1788469704,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "z-ai/glm-5.4",
      name: "Z.AI: GLM 5.4",
      created: 1796186836,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "z-ai/glm-5.3",
      name: "Z.AI: GLM 5.3",
      created: 1787086655,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "moonshotai/kimi-k3.1-pro",
      name: "MoonshotAI: Kimi K3.1 Pro",
      created: 1792778188,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "minimax/minimax-m4",
      name: "MiniMax: MiniMax M4",
      created: 1796311489,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "bytedance-seed/seed-2-1-turbo",
      name: "ByteDance Seed: Seed 2.1 Turbo",
      created: 1786552176,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
  ];

  const parsed = parseRawOpenRouterModels(sampleRaw);
  const parsedIds = parsed.map((m) => m.id);
  // Filters out `:batch`, `~` internal aliases, image-gen (`gemini-nano-banana-3`), audio-gen (`lyria-4`)
  expect(parsedIds).not.toContain("deepseek/deepseek-v4.1-flash-1214:batch");
  expect(parsedIds).not.toContain("~google/gemini-helium-latest");
  expect(parsedIds).not.toContain("google/gemini-nano-banana-3");
  expect(parsedIds).not.toContain("google/lyria-4");
  expect(parsedIds).toContain("deepseek/deepseek-v4.1-flash-1214");

  try {
    openRouterCatalogState.set(buildOpenRouterSyncState(parsed, Date.now()));

    // 1. OpenRouter keeps verbatim slugs
    const orCatalog = getMergedCatalogForProvider("openrouter");
    expect(orCatalog.some((m) => m.id === "deepseek/deepseek-v4.1-flash-1214")).toBe(true);
    expect(orCatalog.some((m) => m.id === "anthropic/claude-sonnet-5.6")).toBe(true);
    // Dedicated native decision models remain preserved
    expect(orCatalog.some((m) => m.id === "google/gemini-decision-2")).toBe(true);

    // 2. Direct providers receive 100% official direct-API-compatible IDs
    const dsCatalog = getMergedCatalogForProvider("deepseek");
    const dsFlash = dsCatalog.find((m) => m.id === "deepseek-flash");
    const dsPro = dsCatalog.find((m) => m.id === "deepseek-v4-pro");
    expect(dsFlash?.label).toContain("V4.1 Flash");
    expect(dsFlash?.capabilities.vision).toBe(true);
    expect(dsFlash?.capabilities.decision).toBe(true);
    expect(dsPro?.capabilities.vision).toBe(false);
    expect(dsPro?.capabilities.decision).toBe(false);
    // Must NEVER emit raw OpenRouter dated snapshot to direct api.deepseek.com
    expect(dsCatalog.some((m) => m.id === "deepseek-v4.1-flash-1214")).toBe(false);

    const claudeCatalog = getMergedCatalogForProvider("anthropic");
    expect(claudeCatalog.some((m) => m.id === "claude-sonnet-5-6")).toBe(true);
    expect(claudeCatalog.some((m) => m.id === "claude-sonnet-5.6")).toBe(false);

    const geminiCatalog = getMergedCatalogForProvider("gemini");
    expect(geminiCatalog.some((m) => m.id === "gemini-helium")).toBe(true);
    expect(geminiCatalog.some((m) => m.id === "gemini-decision-2")).toBe(true);

    const qwenCatalog = getMergedCatalogForProvider("qwen");
    expect(qwenCatalog.some((m) => m.id === "qwen4-max")).toBe(true);
    expect(qwenCatalog.some((m) => m.id === "qwen3.8-max")).toBe(true);

    const zhipuCatalog = getMergedCatalogForProvider("zhipu");
    expect(zhipuCatalog.find((m) => m.id === "glm-5.4")?.capabilities.vision).toBe(true);
    expect(zhipuCatalog.find((m) => m.id === "glm-5.3")?.capabilities.vision).toBe(false);

    const kimiCatalog = getMergedCatalogForProvider("kimi");
    expect(kimiCatalog.some((m) => m.id === "kimi-k3.1-pro")).toBe(true);

    const minimaxCatalog = getMergedCatalogForProvider("minimax");
    expect(minimaxCatalog.some((m) => m.id === "MiniMax-M4")).toBe(true);

    const doubaoCatalog = getMergedCatalogForProvider("doubao");
    expect(doubaoCatalog.some((m) => m.id === "doubao-seed-2-1-turbo")).toBe(true);

    // 3. Real vision & role compatibility enforcement
    expect(isVisionModel("deepseek-flash", "deepseek")).toBe(true);
    expect(isVisionModel("deepseek-v4-pro", "deepseek")).toBe(false);
    expect(isVisionModel("glm-5.3", "zhipu")).toBe(false);
    expect(isVisionModel("glm-5.4", "zhipu")).toBe(true);

    const openaiPreset = PROVIDERS.find((p) => p.id === "openai")!;
    const cyberEntry = getMergedCatalogForProvider("openai").find((m) => m.id === "gpt-6.2-cyber")!;
    expect(evaluateModelForRole(openaiPreset, cyberEntry, "control").supported).toBe(false);
    expect(evaluateModelForRole(openaiPreset, cyberEntry, "decision").supported).toBe(false);

    const anthropicPreset = PROVIDERS.find((p) => p.id === "anthropic")!;
    const mythosEntry = claudeCatalog.find((m) => m.id === "claude-mythos-5-2")!;
    expect(evaluateModelForRole(anthropicPreset, mythosEntry, "decision").supported).toBe(false);

    // 4. Direct mapping helper spot-check
    expect(
      mapOpenRouterModelToDirectProvider({
        id: "anthropic/claude-opus-5.6",
        createdMs: 1797877359000,
        vision: true,
        tools: true,
      })?.modelId,
    ).toBe("claude-opus-5-6");
  } finally {
    resetOpenRouterCatalogForTest();
  }
});

test("HandMotorBus dual-slot soft-lift, 4D brush pressure parsing, and Always-On Look-While-Acting visual anomaly detection", async () => {
  // 1. 4D per-stroke weight and per-waypoint pressure parsing
  const detailed = parseSketchStrokesDetailedArg([
    {
      weight: "light",
      points: [
        { x: 200, y: 300, pressure: 0.22 },
        { x: 350, y: 260, pause_ms: 90, pressure: 0.35 },
      ],
    },
    {
      weight: "heavy",
      points: [
        { x: 350, y: 260, pressure: 0.92 },
        { x: 520, y: 340, pressure: 0.85 },
      ],
    },
  ]);
  expect(detailed.length).toBe(2);
  expect(detailed[0].weight).toBe("light");
  expect(detailed[0].points[0].pressure).toBe(0.22);
  expect(detailed[1].weight).toBe("heavy");
  expect(detailed[1].points[0].pressure).toBe(0.92);
  expect(isSoftLiftCapableTool("mouse_sketch")).toBe(true);
  expect(isSoftLiftCapableTool("mouse_click")).toBe(false);

  // 2. Always-On Sight (`evaluateMidActionVisualAnomaly`): normal local strokes do NOT false-alarm,
  //    while unexpected focus steal or massive scene jump fires immediately MID-ACTION!
  const normalDrawPulse = {
    running: true,
    seq: 40,
    baselineSeq: 38,
    frameAgeMs: 40,
    quietMs: 80,
    motionActive: true,
    lastChangeRatio: 0.12,
    driftRatio: 0.14,
    frontmostApp: "Google Chrome",
    frontmostPid: 100,
    frontmostChangedSinceBaseline: false,
    sceneShifted: false,
  };
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: normalDrawPulse,
      expectedApp: "Google Chrome",
      activeToolName: "mouse_sketch",
    }),
  ).toBeNull();

  const focusStealPulse = {
    ...normalDrawPulse,
    seq: 41,
    frontmostApp: "System Settings",
    frontmostChangedSinceBaseline: true,
  };
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: focusStealPulse,
      expectedApp: "Google Chrome",
      activeToolName: "mouse_sketch",
    })?.kind,
  ).toBe("mid_action_focus_steal");

  // Intentional app launcher (`open_app`) does NOT trigger focus-steal anomaly
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: focusStealPulse,
      expectedApp: "Google Chrome",
      activeToolName: "open_app",
    }),
  ).toBeNull();

  const sceneJumpPulse = {
    ...normalDrawPulse,
    seq: 42,
    driftRatio: 0.62,
    sceneShifted: true,
  };
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: sceneJumpPulse,
      expectedApp: "Google Chrome",
      activeToolName: "mouse_sketch",
    })?.kind,
  ).toBe("mid_action_scene_jump");

  // 3. LiveVisualSyncController + HandMotorBus integration:
  //    While Slot A is actively sketching, a mid-action anomaly triggers graceful soft-lift on Slot A
  //    and silently supersedes stale queued Slot B strokes!
  let softLiftCalls = 0;
  let releaseSlotA!: () => void;
  const handBus = new HandMotorBus({
    softLiftSink: () => {
      softLiftCalls += 1;
    },
  });

  let anomalyCount = 0;
  let currentPulse = normalDrawPulse;
  const visualSync = new LiveVisualSyncController({
    pulseProbe: async () => currentPulse,
    onMidActionAnomaly: (ev) => {
      anomalyCount += 1;
      handBus.supersedeOlderBeats(2, { softLiftActive: true, reason: ev.summary });
    },
  });
  visualSync.onFrameAnchored("Google Chrome", 38);
  visualSync.beginSelfAction("mouse_sketch");

  const slotAPromise = handBus.enqueue({
    id: "stroke_1",
    beatId: 1,
    toolName: "mouse_sketch",
    weight: "heavy",
    softLiftCapable: true,
    interruptible: true,
    execute: () =>
      new Promise<string>((resolve) => {
        releaseSlotA = () => resolve("lifted_cleanly");
      }),
  });
  const slotBPromise = handBus.enqueue({
    id: "stroke_2",
    beatId: 1,
    toolName: "mouse_sketch",
    weight: "light",
    softLiftCapable: true,
    interruptible: true,
    execute: async () => "should_never_run",
  });

  // Normal drawing tick: eyes open, zero false alarms
  await visualSync.tick();
  expect(anomalyCount).toBe(0);
  expect(softLiftCalls).toBe(0);
  expect(handBus.formatTelemetry()).toContain("hand=active(mouse_sketch, weight=heavy");

  // Sudden popup steals focus mid-stroke -> immediate soft-lift + Slot B superseded
  currentPulse = focusStealPulse;
  await visualSync.tick();
  expect(anomalyCount).toBe(1);
  expect(softLiftCalls).toBe(1);

  const slotBRes = await slotBPromise;
  expect(slotBRes.status).toBe("superseded");

  releaseSlotA();
  const slotARes = await slotAPromise;
  expect(slotARes.status).toBe("executed");
  expect(slotARes.softLifted).toBe(true);
  visualSync.endSelfAction({ updatedFrontmostApp: "System Settings" });
  visualSync.stop();
});

test("supports ChatGPT OAuth + OpenAI Responses API, GitHub Copilot Device Flow, OpenCode, and domestic Token/Coding Plans while excluding Claude & Gemini subscriptions", async () => {
  resetOAuthAdaptersForTest();
  const vault = new Map<string, string>();

  const makeJwt = (payload: Record<string, unknown>) => {
    const enc = (obj: Record<string, unknown>) =>
      btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    return `${enc({ alg: "none", typ: "JWT" })}.${enc(payload)}.sig`;
  };

  // 1. Claude & Gemini strictly remain API-key-only (no OAuth subscription modes)
  const anthropicPreset = PROVIDERS.find((p) => p.id === "anthropic")!;
  const geminiPreset = PROVIDERS.find((p) => p.id === "gemini")!;
  expect(anthropicPreset.authKind).toBeUndefined();
  expect(anthropicPreset.plans).toBeUndefined();
  expect(geminiPreset.authKind).toBeUndefined();
  expect(geminiPreset.plans).toBeUndefined();

  // 2. Domestic Token/Coding Plan & OpenCode plan switching updates baseUrl and plan headers cleanly
  setProviderPlan("qwen", "token_plan");
  expect(resolveEffectiveBaseUrl(getProviderCreds("qwen").preset, getProviderCreds("qwen").creds)).toBe(
    "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
  );
  setProviderPlan("qwen", "coding_cn");
  expect(resolveEffectiveBaseUrl(getProviderCreds("qwen").preset, getProviderCreds("qwen").creds)).toBe(
    "https://coding.dashscope.aliyuncs.com/v1",
  );
  setProviderPlan("zhipu", "coding_cn");
  expect(resolveEffectiveBaseUrl(getProviderCreds("zhipu").preset, getProviderCreds("zhipu").creds)).toBe(
    "https://open.bigmodel.cn/api/coding/paas/v4",
  );
  setProviderPlan("kimi", "coding_cn");
  expect(resolveEffectiveBaseUrl(getProviderCreds("kimi").preset, getProviderCreds("kimi").creds)).toBe(
    "https://api.kimi.com/coding/v1",
  );
  expect(
    resolveEffectivePlanHeaders(getProviderCreds("kimi").preset, getProviderCreds("kimi").creds)[
      "X-Client-Name"
    ],
  ).toBe("claude-code");
  setProviderPlan("doubao", "coding");
  expect(resolveEffectiveBaseUrl(getProviderCreds("doubao").preset, getProviderCreds("doubao").creds)).toBe(
    "https://ark.cn-beijing.volces.com/api/coding/v3",
  );
  setProviderPlan("opencode", "go");
  expect(resolveEffectiveBaseUrl(getProviderCreds("opencode").preset, getProviderCreds("opencode").creds)).toBe(
    "https://opencode.ai/zen/go/v1",
  );
  setProviderPlan("opencode", "zen");
  expect(resolveEffectiveBaseUrl(getProviderCreds("opencode").preset, getProviderCreds("opencode").creds)).toBe(
    "https://opencode.ai/inference/openai/v1",
  );

  // 3. OpenAI ChatGPT OAuth PKCE flow + JWT claim parsing + Responses API SSE streaming
  const sampleAccessJwt = makeJwt({
    email: "alice@example.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
    "https://api.openai.com/auth": {
      chatgpt_account_id: "acct_chatgpt_99",
      chatgpt_plan_type: "pro",
    },
  });
  const parsedClaims = parseOpenAiJwtClaims(sampleAccessJwt);
  expect(parsedClaims.email).toBe("alice@example.com");
  expect(parsedClaims.accountId).toBe("acct_chatgpt_99");
  expect(parsedClaims.planLabel).toBe("Pro");

  let openedAuthUrl = "";
  setOAuthAdaptersForTest({
    openExternalUrl: async (url) => {
      openedAuthUrl = url;
    },
    keychainGet: async (k) => vault.get(k) ?? null,
    keychainSet: async (k, v) => {
      vault.set(k, v);
    },
    keychainDelete: async (k) => {
      vault.delete(k);
    },
    pkceGenerate: async () => ({
      verifier: "test_verifier_1234567890",
      challenge: "test_challenge_s256",
      state: "test_state_xyz",
    }),
    loopbackStart: async () => ({
      ok: true,
      sessionId: 7,
      port: 1455,
      redirectUri: "http://localhost:1455/auth/callback",
    }),
    loopbackPoll: async () => ({
      status: "done",
      sessionId: 7,
      code: "code_from_chatgpt",
      state: "test_state_xyz",
    }),
    loopbackCancel: async () => undefined,
    readCodexAuth: async () => ({
      exists: true,
      path: "/Users/test/.codex/auth.json",
      accessToken: sampleAccessJwt,
      refreshToken: "rt_codex_local",
      accountId: "acct_chatgpt_99",
    }),
    sleepMs: async () => undefined,
    fetchFn: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("auth.openai.com/oauth/token")) {
        return new Response(
          JSON.stringify({
            access_token: sampleAccessJwt,
            refresh_token: "rt_openai_1",
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("github.com/login/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "dev_code_1",
            user_code: "ABCD-1234",
            verification_uri: "https://github.com/login/device",
            expires_in: 600,
            interval: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("github.com/login/oauth/access_token")) {
        return new Response(
          JSON.stringify({ access_token: "ghu_test_copilot_token" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("api.github.com/user")) {
        return new Response(JSON.stringify({ login: "halo-dev" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("api.github.com/copilot_internal/v2/token")) {
        return new Response(
          JSON.stringify({
            token: "tid=copilot_session_abc",
            expires_at: Math.floor(Date.now() / 1000) + 1800,
            sku: "copilot_for_individuals",
            endpoints: { api: "https://api.githubcopilot.com" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch,
  });

  const loginRes = await startOpenAiOAuthLogin();
  expect(loginRes.ok).toBe(true);
  expect(openedAuthUrl).toContain("auth.openai.com/oauth/authorize");
  expect(openedAuthUrl).toContain("code_challenge=test_challenge_s256");
  expect(isOAuthProviderConnected("openai")).toBe(true);
  expect(oauthSessions().openai.planLabel).toBe("Pro");
  expect(oauthSessions().openai.accountLabel).toBe("al***e@example.com");

  setProviderPlan("openai", "chatgpt_oauth");
  expect(isProviderUsingOAuth(getProviderCreds("openai").preset, getProviderCreds("openai").creds)).toBe(
    true,
  );
  expect(
    resolveEffectiveProtocol(getProviderCreds("openai").preset, getProviderCreds("openai").creds),
  ).toBe("openai-responses");
  expect(hasProviderAuth("openai")).toBe(true);

  // Verify Responses API input serialization preserves images + function calls + outputs
  const respInput = formatOpenAIResponsesInput(
    [
      {
        role: "user",
        text: "看看截图",
        images: [{ base64: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" }],
      },
      {
        role: "assistant",
        text: "我点击一下",
        toolCalls: [{ id: "call_1", name: "mouse_click", arguments: { x: 100, y: 200 } }],
      },
      { role: "tool", toolCallId: "call_1", toolName: "mouse_click", content: '{"ok":true}' },
    ],
    "Frontmost: Safari",
  );
  expect(respInput.some((i) => i.type === "function_call" && i.call_id === "call_1")).toBe(true);
  expect(respInput.some((i) => i.type === "function_call_output" && i.call_id === "call_1")).toBe(
    true,
  );

  // Verify live SSE execution through callModel -> chatgpt.com/backend-api/codex/responses
  const origFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  try {
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      const ssePayload = [
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "好的，" })}\n\n`,
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "马上点。" })}\n\n`,
        `event: response.output_item.added\ndata: ${JSON.stringify({ type: "response.output_item.added", output_index: 1, item: { type: "function_call", id: "fc_1", call_id: "call_r1", name: "mouse_click", arguments: "" } })}\n\n`,
        `event: response.function_call_arguments.delta\ndata: ${JSON.stringify({ type: "response.function_call_arguments.delta", output_index: 1, item_id: "fc_1", delta: '{"x":42,"y":84}' })}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 120, output_tokens: 18, total_tokens: 138, input_tokens_details: { cached_tokens: 40 } } } })}\n\n`,
      ].join("");
      return new Response(ssePayload, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    const streamedDeltas: string[] = [];
    const readyTools: string[] = [];
    const { preset: oaPreset, creds: oaCreds } = getProviderCreds("openai");
    const modelRes = await callModel({
      preset: oaPreset,
      creds: oaCreds,
      systemPrompt: "You are Halo.",
      messages: [{ role: "user", text: "点一下按钮" }],
      tools: [
        {
          name: "mouse_click",
          description: "click",
          parameters: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } } },
        },
      ],
      onTextDelta: (d) => streamedDeltas.push(d),
      onToolCallReady: (tc) => readyTools.push(tc.name),
    });
    expect(capturedUrl).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(capturedHeaders["chatgpt-account-id"]).toBe("acct_chatgpt_99");
    expect(capturedHeaders.Authorization).toBe(`Bearer ${sampleAccessJwt}`);
    expect(capturedHeaders.originator).toBe("codex_cli_rs");
    expect(capturedHeaders.version).toBe("0.179.0");
    expect(capturedHeaders["User-Agent"]).toBe("codex_cli_rs/0.179.0");
    expect(modelRes.text).toBe("好的，马上点。");
    expect(streamedDeltas.join("")).toBe("好的，马上点。");
    expect(readyTools).toEqual(["mouse_click"]);
    expect(modelRes.toolCalls[0]?.arguments).toEqual({ x: 42, y: 84 });
    expect(modelRes.usage?.cachedTokens).toBe(40);
  } finally {
    globalThis.fetch = origFetch;
  }

  // 4. Codex CLI local import works cleanly
  await signOutOAuthProvider("openai");
  expect(hasProviderAuth("openai")).toBe(false);
  const imported = await importCodexLocalAuth();
  expect(imported.ok).toBe(true);
  expect(hasProviderAuth("openai")).toBe(true);

  // 5. GitHub Copilot OAuth Device Flow + session token exchange
  const copilotLogin = await startGitHubCopilotDeviceLogin({ autoOpenBrowser: false });
  expect(copilotLogin.ok).toBe(true);
  expect(hasProviderAuth("github_copilot")).toBe(true);
  expect(oauthSessions().github_copilot.accountLabel).toBe("@halo-dev");
  const copilotAuth = await resolveOAuthRequestAuth("github_copilot");
  expect(copilotAuth.bearerToken).toBe("tid=copilot_session_abc");
  expect(copilotAuth.extraHeaders["Copilot-Integration-Id"]).toBe("vscode-chat");

  // 6. Minimalist AgentSettingsView progressive disclosure UI verification
  setProviderPlan("openai", "api");
  await signOutOAuthProvider("openai");
  await signOutOAuthProvider("github_copilot");
  const app = await open("./App.tsx");
  await app.press("Agent");

  // OpenAI shows 接入方式 (API 密钥 / ChatGPT 订阅); switching to ChatGPT 订阅 hides API 密钥 input
  expect(app.texts()).toContain("Copilot");
  expect(app.texts()).toContain("OpenCode");
  expect(app.texts()).toContain("接入方式");
  expect(app.texts()).toContain("ChatGPT 订阅");
  await app.press("ChatGPT 订阅");
  const openaiSubTexts = app.texts();
  expect(
    openaiSubTexts.includes("登录 ChatGPT") ||
      (openaiSubTexts.includes("刷新") && openaiSubTexts.includes("退出")),
  ).toBe(true);
  expect(openaiSubTexts).not.toContain("服务地址");

  // GitHub Copilot shows direct 登录 GitHub (or connected 刷新/退出) with zero redundant plan strip
  await app.press("Copilot");
  const copilotTexts = app.texts();
  expect(copilotTexts).toContain("GitHub Copilot");
  expect(
    copilotTexts.includes("登录 GitHub") ||
      (copilotTexts.includes("刷新") && copilotTexts.includes("退出")),
  ).toBe(true);
  expect(copilotTexts).not.toContain("套餐线路");

  // OpenCode & OpenCode-tier peer gateways (Kilo, Synthetic, NanoGPT + progressive disclosure +4)
  expect(app.texts()).toContain("订阅与聚合网关");
  expect(app.texts()).toContain("Kilo");
  expect(app.texts()).toContain("Synthetic");
  expect(app.texts()).toContain("NanoGPT");
  expect(app.texts()).toContain("+4");
  expect(app.texts()).not.toContain("Chutes");

  await app.press("+4");
  expect(app.texts()).toContain("Chutes");
  expect(app.texts()).toContain("Ollama Cloud");
  expect(app.texts()).toContain("Requesty");
  expect(app.texts()).toContain("Vercel");
  expect(app.texts()).toContain("收起");

  await app.press("NanoGPT");
  expect(app.texts()).toContain("包月订阅");
  expect(app.texts()).toContain("按量余额");
  setProviderPlan("nanogpt", "payg");
  expect(resolveEffectiveBaseUrl(getProviderCreds("nanogpt").preset, getProviderCreds("nanogpt").creds)).toBe(
    "https://api.nano-gpt.com/api/v1",
  );
  setProviderPlan("nanogpt", "subscription");
  expect(resolveEffectiveBaseUrl(getProviderCreds("nanogpt").preset, getProviderCreds("nanogpt").creds)).toBe(
    "https://api.nano-gpt.com/api/subscription/v1",
  );

  // Domestic SiliconFlow dual region
  await app.press("硅基流动");
  expect(app.texts()).toContain("硅基流动 (SiliconFlow)");
  setProviderPlan("siliconflow", "intl");
  expect(
    resolveEffectiveBaseUrl(getProviderCreds("siliconflow").preset, getProviderCreds("siliconflow").creds),
  ).toBe("https://api.siliconflow.com/v1");
  setProviderPlan("siliconflow", "cn");

  await app.press("OpenCode");
  expect(app.texts()).toContain("Go 订阅");
  expect(app.texts()).toContain("Zen 按量");

  // Qwen shows 按量 / Coding 国内 / Coding 国际 / Token Plan
  await app.press("千问");
  expect(app.texts()).toContain("Coding 国内");
  expect(app.texts()).toContain("Token Plan");

  // Claude & Gemini strictly exclude subscription OAuth UI
  await app.press("Claude");
  expect(app.texts()).not.toContain("接入方式");
  expect(app.texts()).not.toContain("套餐线路");
  expect(app.texts()).not.toContain("登录 ChatGPT");

  await app.press("Gemini");
  expect(app.texts()).not.toContain("接入方式");
  expect(app.texts()).not.toContain("套餐线路");

  // Restore clean default state
  setProviderPlan("openai", "api");
  setProviderPlan("qwen", "payg");
  setProviderPlan("zhipu", "payg");
  setProviderPlan("kimi", "payg");
  setProviderPlan("doubao", "payg");
  setProviderPlan("opencode", "go");
  resetOAuthAdaptersForTest();
});

test("hardens Codex Responses fallbacks, Copilot vision & OpenCode session headers, and gateway empty/200 errors", async () => {
  const {
    callModel,
    fetchProviderModels,
    resetThinkingCompatibilityCachesForTest,
  } = await import("./src/llm/client");
  const {
    importCodexLocalAuth,
    resetOAuthAdaptersForTest,
    setOAuthAdaptersForTest,
    setOAuthVaultIoEnabledForTests,
    startGitHubCopilotDeviceLogin,
  } = await import("./src/llm/oauth");
  const {
    getProviderCreds,
    setProviderPlan,
  } = await import("./src/llm/providers");

  setOAuthVaultIoEnabledForTests(false);
  resetOAuthAdaptersForTest();
  resetThinkingCompatibilityCachesForTest();

  const b64u = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  const sampleAccessJwt = `${b64u({ alg: "RS256" })}.${b64u({
    email: "tester@example.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
    "https://api.openai.com/auth": {
      chatgpt_account_id: "acct_codex_test",
      chatgpt_plan_type: "plus",
    },
  })}.sig`;

  setOAuthAdaptersForTest({
    openExternalUrl: async () => undefined,
    keychainGet: async () => null,
    keychainSet: async () => undefined,
    keychainDelete: async () => undefined,
    readCodexAuth: async () => ({
      exists: true,
      path: "/tmp/codex-auth.json",
      accessToken: sampleAccessJwt,
      refreshToken: "rt_test",
      accountId: "acct_codex_test",
    }),
    sleepMs: async () => undefined,
    fetchFn: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("github.com/login/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "dc_1",
            user_code: "TEST-9999",
            verification_uri: "https://github.com/login/device",
            expires_in: 600,
            interval: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("github.com/login/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "ghu_copilot_test" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("api.github.com/user")) {
        return new Response(JSON.stringify({ login: "copilot-tester" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("api.github.com/copilot_internal/v2/token")) {
        return new Response(
          JSON.stringify({
            token: "tid=copilot_sess_1",
            expires_at: Math.floor(Date.now() / 1000) + 1800,
            sku: "copilot_for_individuals",
            endpoints: { api: "https://api.githubcopilot.com" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch,
  });

  await importCodexLocalAuth();
  await startGitHubCopilotDeviceLogin({ autoOpenBrowser: false });
  setProviderPlan("openai", "chatgpt_oauth");

  const origFetch = globalThis.fetch;
  try {
    // 1. Codex Responses API: recovers text from response.completed.response.output and retries once without reasoning on response.incomplete
    const seenBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenBodies.push(parsed);
      if (seenBodies.length === 1) {
        const incompleteSse = `event: response.incomplete\ndata: ${JSON.stringify({
          type: "response.incomplete",
          response: { incomplete_details: { reason: "max_output_tokens" } },
        })}\n\n`;
        return new Response(incompleteSse, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      const completedOnlySse = `event: response.completed\ndata: ${JSON.stringify({
        type: "response.completed",
        response: {
          output: [
            { type: "message", content: [{ type: "output_text", text: "从 completed 恢复成功" }] },
          ],
          usage: { input_tokens: 50, output_tokens: 12, total_tokens: 62 },
        },
      })}\n\n`;
      return new Response(completedOnlySse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    const oa = getProviderCreds("openai");
    const oaCreds = { ...oa.creds, model: "gpt-6.1-terra" };
    const recovered = await callModel({
      preset: oa.preset,
      creds: oaCreds,
      systemPrompt: "You are Halo.",
      messages: [{ role: "user", text: "你好" }],
      tools: [],
      thinkingLevelOverride: "medium",
    });
    expect(seenBodies.length).toBe(2);
    expect(seenBodies[0].reasoning).toEqual({ effort: "medium" });
    expect("reasoning" in seenBodies[1]).toBe(false);
    expect(recovered.text).toBe("从 completed 恢复成功");
    expect(recovered.usage?.outputTokens).toBe(12);

    // 2. Codex Responses API: never silently returns empty text on HTTP 200 HTML/empty body
    globalThis.fetch = (async () =>
      new Response("<html>challenge</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      })) as typeof fetch;
    await expect(
      callModel({
        preset: oa.preset,
        creds: oaCreds,
        systemPrompt: "You are Halo.",
        messages: [{ role: "user", text: "你好" }],
        tools: [],
      }),
    ).rejects.toThrow("空响应");

    // 3. Codex OAuth live model catalog sync uses chatgpt.com/backend-api/codex/models
    let codexModelsUrl = "";
    globalThis.fetch = (async (url: string | URL | Request) => {
      codexModelsUrl = String(url);
      return new Response(
        JSON.stringify({
          models: [
            {
              slug: "gpt-6.1-terra",
              display_name: "GPT-6.1 Terra",
              visibility: "list",
              supported_in_api: true,
              input_modalities: ["text", "image"],
            },
            {
              slug: "hidden-internal",
              visibility: "hide",
              supported_in_api: true,
              input_modalities: ["text"],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    const codexModels = await fetchProviderModels(oa.preset, oa.creds);
    expect(codexModelsUrl).toContain("https://chatgpt.com/backend-api/codex/models?client_version=0.179.0");
    expect(codexModels.map((m) => m.id)).toEqual(["gpt-6.1-terra"]);
    expect(codexModels[0]?.capabilities.vision).toBe(true);

    // 4. GitHub Copilot: auto-injects Copilot-Vision-Request header ONLY when images are present
    const copilotHeadersLog: Array<Record<string, string>> = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      copilotHeadersLog.push((init?.headers as Record<string, string>) ?? {});
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "收到" } }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    const cop = getProviderCreds("github_copilot");
    await callModel({
      preset: cop.preset,
      creds: cop.creds,
      systemPrompt: "You are Halo.",
      messages: [
        {
          role: "user",
          text: "看屏幕",
          images: [{ base64: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" }],
        },
      ],
      tools: [],
    });
    await callModel({
      preset: cop.preset,
      creds: cop.creds,
      systemPrompt: "You are Halo.",
      messages: [{ role: "user", text: "纯文本" }],
      tools: [],
    });
    expect(copilotHeadersLog[0]["Copilot-Vision-Request"]).toBe("true");
    expect(copilotHeadersLog[1]["Copilot-Vision-Request"]).toBeUndefined();

    // 5. OpenCode Go: auto-injects x-opencode-session / x-opencode-request / x-opencode-client and omits reasoning_effort on minimal for non-OpenAI models
    setProviderPlan("opencode", "go");
    let ocHeaders: Record<string, string> = {};
    let ocBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      ocHeaders = (init?.headers as Record<string, string>) ?? {};
      ocBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "OK" } }],
          usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    const oc = getProviderCreds("opencode");
    await callModel({
      preset: oc.preset,
      creds: { ...oc.creds, apiKey: "sk-opencode-test", model: "deepseek-v4.1-flash" },
      systemPrompt: "You are Halo.",
      messages: [{ role: "user", text: "hi" }],
      tools: [],
      thinkingLevelOverride: "minimal",
    });
    expect(ocHeaders["x-opencode-session"]).toMatch(/^ses_halo_/);
    expect(ocHeaders["x-opencode-request"]).toMatch(/^req_halo_/);
    expect(ocHeaders["x-opencode-client"]).toBe("cli");
    expect("reasoning_effort" in ocBody).toBe(false);

    // 6. Gateways: string `{"error":"..."}` (Synthetic/Chutes) and HTTP 200 `{ error }` & SSE `chunk.error` throw real errors
    const syn = getProviderCreds("synthetic");
    const synCreds = { ...syn.creds, apiKey: "syn_test_key" };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "Authorization header required." }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    await expect(
      callModel({
        preset: syn.preset,
        creds: synCreds,
        systemPrompt: "You are Halo.",
        messages: [{ role: "user", text: "hi" }],
        tools: [],
      }),
    ).rejects.toThrow("Authorization header required.");

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ error: { message: "Upstream model overloaded" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    await expect(
      callModel({
        preset: syn.preset,
        creds: synCreds,
        systemPrompt: "You are Halo.",
        messages: [{ role: "user", text: "hi" }],
        tools: [],
      }),
    ).rejects.toThrow("Upstream model overloaded");

    globalThis.fetch = (async () =>
      new Response(
        `data: ${JSON.stringify({ error: { message: "Provider rate limit hit" } })}\n\n`,
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      )) as typeof fetch;
    await expect(
      callModel({
        preset: syn.preset,
        creds: synCreds,
        systemPrompt: "You are Halo.",
        messages: [{ role: "user", text: "hi" }],
        tools: [],
        onTextDelta: () => undefined,
      }),
    ).rejects.toThrow("额度不足");
  } finally {
    globalThis.fetch = origFetch;
    setProviderPlan("openai", "api");
    resetThinkingCompatibilityCachesForTest();
    resetOAuthAdaptersForTest();
  }
});

test("regression: stream-sniffing handles empty Content-Type SSE, JSON fallback on streaming callers, concurrent OAuth hydration, plan-scoped catalogs, and history sanitization", async () => {
  const {
    callModel,
    fetchProviderModels,
    formatAnthropicMessages,
    formatGeminiContents,
    formatOpenAIMessages,
    formatOpenAIResponsesInput,
    formatFriendlyError,
    resetThinkingCompatibilityCachesForTest,
  } = await import("./src/llm/client");
  const {
    loadOAuthSessions,
    resetOAuthAdaptersForTest,
    resolveOAuthRequestAuth,
    setOAuthAdaptersForTest,
    setOAuthVaultIoEnabledForTests,
  } = await import("./src/llm/oauth");
  const {
    buildOpenRouterSyncState,
    openRouterCatalogState,
    resetOpenRouterCatalogForTest,
  } = await import("./src/llm/openrouter-catalog");
  const {
    getMergedCatalogForProvider,
    getProviderCreds,
    setProviderPlan,
  } = await import("./src/llm/providers");

  setOAuthVaultIoEnabledForTests(false);
  resetOAuthAdaptersForTest();
  resetThinkingCompatibilityCachesForTest();
  resetOpenRouterCatalogForTest();

  const b64u = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  const jwt = `${b64u({ alg: "RS256" })}.${b64u({
    email: "evan@example.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
    "https://api.openai.com/auth": {
      chatgpt_account_id: "acct_stream_fix",
      chatgpt_plan_type: "pro",
    },
  })}.sig`;

  // 1. Concurrent loadOAuthSessions() callers must all await the same vault hydration
  let releaseKeychain!: () => void;
  const keychainGate = new Promise<void>((resolve) => {
    releaseKeychain = resolve;
  });
  setOAuthAdaptersForTest({
    keychainGet: async (account) => {
      if (account === "llm_oauth_openai_v1") {
        await keychainGate;
        return JSON.stringify({
          providerId: "openai",
          accessToken: jwt,
          refreshToken: "rt_concurrent",
          accountId: "acct_stream_fix",
          accountLabel: "ev***n@example.com",
          planLabel: "Pro",
          expiresAtMs: Date.now() + 3_600_000,
          updatedAtMs: Date.now(),
        });
      }
      return null;
    },
    keychainSet: async () => undefined,
    keychainDelete: async () => undefined,
    readCodexAuth: async () => ({ exists: false, path: "" }),
  });

  const firstHydrate = loadOAuthSessions();
  const concurrentResolve = resolveOAuthRequestAuth("openai");
  releaseKeychain();
  await firstHydrate;
  const resolvedAuth = await concurrentResolve;
  expect(resolvedAuth.bearerToken).toBe(jwt);
  expect(resolvedAuth.accountId).toBe("acct_stream_fix");

  setProviderPlan("openai", "chatgpt_oauth");
  const origFetch = globalThis.fetch;
  try {
    // 2. Empty/missing Content-Type SSE stream from Codex Responses MUST stream live without locking resp.body!
    globalThis.fetch = (async () => {
      const sseBody = [
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", item_id: "msg_1", content_index: 0, delta: "你好呀，" })}\n\n`,
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", item_id: "msg_1", content_index: 0, delta: "我在呢！" })}\n\n`,
        // Second content part delivered only via output_text.done (must not be dropped!)
        `event: response.output_text.done\ndata: ${JSON.stringify({ type: "response.output_text.done", item_id: "msg_1", content_index: 1, text: "有什么需要帮忙的？" })}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 80, output_tokens: 15, total_tokens: 95 } } })}\n\n`,
      ].join("");
      // Intentionally omit Content-Type header (reproduces the exact NSH/Codex production log bug!)
      return new Response(sseBody, { status: 200 });
    }) as typeof fetch;

    const oa = getProviderCreds("openai");
    const deltas: string[] = [];
    const liveRes = await callModel({
      preset: oa.preset,
      creds: { ...oa.creds, model: "gpt-6.1-terra" },
      systemPrompt: "You are Halo.",
      messages: [{ role: "user", text: "你好啊。" }],
      tools: [],
      thinkingLevelOverride: "medium",
      onTextDelta: (d) => deltas.push(d),
    });
    expect(liveRes.text).toBe("你好呀，我在呢！有什么需要帮忙的？");
    expect(deltas.join("")).toBe("你好呀，我在呢！有什么需要帮忙的？");
    expect(liveRes.usage?.outputTokens).toBe(15);

    // 3. Streaming caller (`onTextDelta`) receiving non-SSE JSON response MUST read JSON cleanly without stream-lock failure!
    const qwen = getProviderCreds("qwen");
    let qwenAttempt = 0;
    globalThis.fetch = (async (_u: string | URL | Request, init?: RequestInit) => {
      qwenAttempt += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      // First attempt rejects Chinese thinking parameter -> auto-strip and retry
      if (qwenAttempt === 1 && "enable_thinking" in body) {
        return new Response(JSON.stringify({ error: { message: "当前模型不支持思考模式" } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "非流式JSON兼容成功" } }],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const qwenDeltas: string[] = [];
    const qwenRes = await callModel({
      preset: qwen.preset,
      creds: { ...qwen.creds, apiKey: "sk-qwen-test", model: "qwen4-max" },
      systemPrompt: "You are Halo.",
      messages: [{ role: "user", text: "hi" }],
      tools: [],
      thinkingLevelOverride: "minimal",
      onTextDelta: (d) => qwenDeltas.push(d),
    });
    expect(qwenAttempt).toBe(2);
    expect(qwenRes.text).toBe("非流式JSON兼容成功");
    expect(qwenDeltas).toEqual(["非流式JSON兼容成功"]);

    // 4. Plan-scoped authoritative catalog prevents API-only models from polluting ChatGPT OAuth picker
    openRouterCatalogState.set(
      buildOpenRouterSyncState([
        { id: "openai/gpt-6.1-terra", name: "GPT-6.1 Terra", createdMs: Date.UTC(2026, 6, 1), vision: true, tools: true },
        { id: "openai/o3-pro-api-only", name: "O3 Pro API Only", createdMs: Date.UTC(2026, 7, 1), vision: true, tools: true },
      ]),
    );
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          models: [
            { slug: "gpt-6.1-terra", display_name: "GPT-6.1 Terra", visibility: "list", supported_in_api: true, input_modalities: ["text", "image"] },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    await fetchProviderModels(oa.preset, oa.creds);
    const oauthCatalogIds = getMergedCatalogForProvider("openai", "chatgpt_oauth").map((m) => m.id);
    const apiCatalogIds = getMergedCatalogForProvider("openai", "api").map((m) => m.id);
    expect(oauthCatalogIds).toEqual(["gpt-6.1-terra"]);
    expect(apiCatalogIds).toContain("o3-pro-api-only");

    // 5. Cross-protocol history sanitization removes orphaned tool messages & strips images for text-only models
    const messyHistory = [
      { role: "tool" as const, toolCallId: "orphan_1", toolName: "mouse_click", content: "stale" },
      {
        role: "user" as const,
        text: "看看",
        images: [{ base64: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" }],
      },
      {
        role: "assistant" as const,
        text: "准备操作",
        toolCalls: [
          { id: "valid_call", name: "mouse_click", arguments: { x: 1, y: 2 } },
          { id: "dropped_call", name: "key_press", arguments: { key: "enter" } },
        ],
      },
      { role: "tool" as const, toolCallId: "valid_call", toolName: "mouse_click", content: "ok" },
    ];
    const oaFormatted = formatOpenAIMessages("sys", messyHistory, undefined, { allowImages: false });
    expect(JSON.stringify(oaFormatted)).not.toContain("orphan_1");
    expect(JSON.stringify(oaFormatted)).not.toContain("dropped_call");
    expect(JSON.stringify(oaFormatted)).not.toContain("image_url");

    const respFormatted = formatOpenAIResponsesInput(messyHistory, undefined, { allowImages: false });
    expect(JSON.stringify(respFormatted)).not.toContain("orphan_1");
    expect(JSON.stringify(respFormatted)).not.toContain("dropped_call");
    expect(JSON.stringify(respFormatted)).not.toContain("input_image");

    const anthFormatted = formatAnthropicMessages(messyHistory, { allowImages: false });
    expect(JSON.stringify(anthFormatted)).not.toContain("orphan_1");
    expect(JSON.stringify(anthFormatted)).not.toContain("dropped_call");
    expect(JSON.stringify(anthFormatted)).not.toContain('"type":"image"');

    const gemFormatted = formatGeminiContents(messyHistory, undefined, { allowImages: false });
    expect(JSON.stringify(gemFormatted)).not.toContain("dropped_call");
    expect(JSON.stringify(gemFormatted)).not.toContain("inlineData");

    // 6. Friendly Chinese error messages for TLS & unsupported subscription models
    expect(formatFriendlyError(new TypeError("Network request failed: A TLS error caused the secure connection to fail."))).toContain("TLS");
    expect(formatFriendlyError(new Error("The model 'o3-pro' is not supported when using Codex with a ChatGPT account."))).toContain("不被该订阅支持");
  } finally {
    globalThis.fetch = origFetch;
    setProviderPlan("openai", "api");
    resetOpenRouterCatalogForTest();
    resetThinkingCompatibilityCachesForTest();
    resetOAuthAdaptersForTest();
  }
});

test("abnormal disconnect notice, network proxy validation/bypass, and hysteresis long-task compaction work end-to-end", async () => {
  const { buildAbnormalDisconnectNotice } = await import("./src/agent/runner");
  const { validateProxyUrl, shouldBypassProxy } = await import("./src/llm/network");
  const { pruneEphemeralPayloads, buildLocalFallbackSummary } = await import("./src/agent/context");
  const { setNetworkConfig, DEFAULT_NETWORK_CONFIG } = await import("./src/llm/providers");

  // 1. Disconnect voice & silent visual notices
  const quotaAlert = buildAbnormalDisconnectNotice(new Error("The usage limit has been reached"));
  expect(quotaAlert.spoken).toContain("额度");
  expect(quotaAlert.visual).toContain("额度");

  const netAlert = buildAbnormalDisconnectNotice(
    new TypeError("Network request failed: A TLS error caused the secure connection to fail."),
  );
  expect(netAlert.spoken).toContain("网络");
  expect(netAlert.visual).toContain("网络");

  const authAlert = buildAbnormalDisconnectNotice(new Error("HTTP 401 unauthorized api key"));
  expect(authAlert.spoken).toContain("授权");
  expect(authAlert.visual).toContain("设置");

  const voiceAlert = buildAbnormalDisconnectNotice("本地语音流中断: audio pipe closed");
  expect(voiceAlert.spoken).toContain("语音流");
  expect(voiceAlert.visual).toContain("语音流");

  // 2. Network proxy URL validation & bypass matching
  expect(validateProxyUrl("http://127.0.0.1:7890").ok).toBe(true);
  expect(validateProxyUrl("socks5://127.0.0.1:7891").scheme).toBe("socks5");
  expect(validateProxyUrl("127.0.0.1:7890").normalized).toBe("http://127.0.0.1:7890");
  expect(validateProxyUrl("ftp://127.0.0.1:21").ok).toBe(false);
  expect(validateProxyUrl("http://127.0.0.1").ok).toBe(false);
  expect(validateProxyUrl("").ok).toBe(false);

  expect(shouldBypassProxy("http://localhost:1455/auth", "localhost, 127.0.0.1")).toBe(true);
  expect(shouldBypassProxy("https://printer.local/api", "localhost, *.local")).toBe(true);
  expect(shouldBypassProxy("https://api.openai.com/v1/responses", "localhost, 127.0.0.1, *.local")).toBe(false);
  expect(shouldBypassProxy("https://corp.internal/v1", "*.internal")).toBe(true);

  // Settings persistence update
  const prevNet = settings().network;
  try {
    setNetworkConfig({ mode: "custom", proxyUrl: "http://127.0.0.1:7890" });
    expect(settings().network.mode).toBe("custom");
    expect(settings().network.proxyUrl).toBe("http://127.0.0.1:7890");
    setNetworkConfig({ mode: "direct" });
    expect(settings().network.mode).toBe("direct");
  } finally {
    setNetworkConfig(prevNet ?? DEFAULT_NETWORK_CONFIG);
  }

  // 3. Hysteresis image pruning keeps prefix stable under 12 images (hot KV-cache), trims back to 3 at >= 12
  const img = [{ base64: "AAAA", mimeType: "image/jpeg" }];
  const elevenImgMsgs = Array.from({ length: 11 }, (_, i) => ({
    role: "user" as const,
    text: `step ${i}`,
    images: img,
  }));
  const keptAllEleven = pruneEphemeralPayloads(elevenImgMsgs);
  expect(keptAllEleven.filter((m) => m.role === "user" && m.images?.length).length).toBe(11);

  const twelveImgMsgs = [
    ...elevenImgMsgs,
    { role: "user" as const, text: "step 11", images: img },
  ];
  const trimmedToThree = pruneEphemeralPayloads(twelveImgMsgs);
  expect(trimmedToThree.filter((m) => m.role === "user" && m.images?.length).length).toBe(3);

  // 4. Structured local rolling summary preserves goal, entities, and plan
  const summary = buildLocalFallbackSummary(
    "",
    [
      { role: "user", text: "User says (voice): 帮我核查 https://console.cloud.google.com/billing 并导出到 ~/Desktop/report.md" },
      { role: "assistant", text: "好的，我先打开结算页", toolCalls: [{ id: "c1", name: "open_url", arguments: { url: "https://console.cloud.google.com/billing" } }] },
      { role: "tool", toolCallId: "c1", toolName: "open_url", content: '{"ok":true}' },
    ],
    {
      originalGoal: "核查赠金并导出报告",
      plan: [
        { title: "打开结算页", status: "done" },
        { title: "核对赠金记录", status: "in_progress" },
      ],
    },
  );
  expect(summary).toContain("核查赠金并导出报告");
  expect(summary).toContain("https://console.cloud.google.com/billing");
  expect(summary).toContain("~/Desktop/report.md");
  expect(summary).toContain("[>] 核对赠金记录");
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

test("single continuous conversation never resets on trajectory operations & local matcher reuses similar trajectories", async () => {
  const { Storage } = await import("nsh");
  const {
    backToAgentsHome,
    getContinuousConversationSnapshot,
    loadContinuousConversation,
    removeAllAgents,
    resetFlowStateForTests,
    resetWorkingContext,
  } = await import("./src/agent/runner");
  const {
    buildTrajectoryHintSection,
    matchReusableTrajectories,
  } = await import("./src/agent/sessions");

  // 1. Hydrating single continuous conversation from Storage restores messages + rolling summary
  //    and trajectory lifecycle actions (Home / Delete All / soft reset) NEVER wipe conversation memory.
  resetFlowStateForTests();
  const prevStored = await Storage.getItem("halo.conversation.v1").catch(() => null);
  try {
    await Storage.setItem(
      "halo.conversation.v1",
      JSON.stringify({
        version: 1,
        updatedAt: Date.now(),
        memorySummary: "刚才一起排查了 Cloudflare Workers 的配置。",
        compactedCount: 4,
        messages: [
          { role: "user", text: "[14:20 · Cursor] User says (voice): 帮我看下这个报错" },
          { role: "assistant", text: "这是一个类型不匹配报错，需要把返回值改成 string。" },
        ],
      }),
    );
    await loadContinuousConversation();
    const loaded = getContinuousConversationSnapshot();
    expect(loaded.messageCount).toBe(2);
    expect(loaded.memorySummary).toContain("Cloudflare Workers");
    expect(loaded.compactedCount).toBe(4);

    // Navigating Home, deleting trajectory cards, or resetting active run must NEVER wipe the single conversation
    backToAgentsHome();
    removeAllAgents();
    resetWorkingContext({ silent: true });
    const afterOps = getContinuousConversationSnapshot();
    expect(afterOps.messageCount).toBe(2);
    expect(afterOps.memorySummary).toContain("Cloudflare Workers");
  } finally {
    if (prevStored != null) {
      await Storage.setItem("halo.conversation.v1", prevStored).catch(() => undefined);
    } else {
      await Storage.removeItem("halo.conversation.v1").catch(() => undefined);
    }
    resetFlowStateForTests();
  }

  // 2. Zero-latency local trajectory matcher retrieves similar proven multi-step workflows
  //    without hardcoded coordinates and ignores unrelated queries or trivial 1-step items.
  const now = Date.now();
  const sampleTrajectories: import("./src/agent/sessions").AgentSession[] = [
    {
      id: "traj_wechat_msg",
      title: "打开微信给张三发早安",
      prompt: "打开微信给张三发早安",
      mode: "control",
      actionKind: "desktop",
      createdAt: now - 3600_000,
      updatedAt: now - 3600_000,
      stepCount: 4,
      replayCount: 2,
      lastOutcome: "已发送消息",
      recordedSteps: [
        { id: "1", kind: "open", label: "打开微信", tool: "open_app", args: { app: "WeChat" }, app: "WeChat", timestamp: now },
        { id: "2", kind: "click", label: "点击搜索框", tool: "mouse_click", args: {}, logicalX: 120, logicalY: 80, app: "WeChat", timestamp: now },
        { id: "3", kind: "type", label: "输入联系人名字", tool: "keyboard_type", args: { text: "张三", press_enter: true }, app: "WeChat", timestamp: now },
        { id: "4", kind: "type", label: "输入消息并发送", tool: "keyboard_type", args: { text: "早安", press_enter: true }, app: "WeChat", timestamp: now },
      ],
    },
    {
      id: "traj_screenshots",
      title: "整理桌面上的截屏文件",
      prompt: "帮我整理桌面上的截屏文件放到文件夹里",
      mode: "control",
      actionKind: "desktop",
      createdAt: now - 7200_000,
      updatedAt: now - 7200_000,
      stepCount: 3,
      lastOutcome: "已整理 12 张截屏",
      recordedSteps: [
        { id: "1", kind: "open", label: "打开访达桌面", tool: "open_app", args: { app: "Finder" }, app: "Finder", timestamp: now },
        { id: "2", kind: "hotkey", label: "新建截屏文件夹", tool: "keyboard_hotkey", args: { keys: ["command", "shift", "n"] }, app: "Finder", timestamp: now },
        { id: "3", kind: "drag", label: "拖入截屏文件", tool: "mouse_drag", args: {}, app: "Finder", timestamp: now },
      ],
    },
    {
      id: "traj_single_step",
      title: "打开计算器",
      prompt: "打开计算器",
      mode: "control",
      actionKind: "desktop",
      createdAt: now - 1000,
      updatedAt: now - 1000,
      stepCount: 1,
      lastOutcome: "已打开",
      recordedSteps: [
        { id: "1", kind: "open", label: "打开计算器", tool: "open_app", args: { app: "Calculator" }, app: "Calculator", timestamp: now },
      ],
    },
  ];

  const wechatMatches = matchReusableTrajectories("帮我打开微信给李四发消息", sampleTrajectories, {
    currentApp: "WeChat",
  });
  expect(wechatMatches.length).toBeGreaterThanOrEqual(1);
  expect(wechatMatches[0].session.id).toBe("traj_wechat_msg");

  const hint = buildTrajectoryHintSection(wechatMatches);
  expect(hint).toContain("Reusable Past Action Trajectories");
  expect(hint).toContain("打开微信给张三发早安");
  expect(hint).toContain("点击搜索框");
  expect(hint).not.toContain("120");

  // Unrelated question returns ZERO matches (no prompt bloat)
  expect(matchReusableTrajectories("今天北京天气怎么样", sampleTrajectories)).toEqual([]);
  // Trivial 1-step item is skipped
  expect(matchReusableTrajectories("打开计算器", sampleTrajectories)).toEqual([]);
});
