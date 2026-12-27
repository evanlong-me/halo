import { withVoiceMode } from "../helpers/test-utils";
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
