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
  } = await import("../../src/llm/protocol");
  const {
    loadOAuthSessions,
    resetOAuthAdaptersForTest,
    resolveOAuthRequestAuth,
    setOAuthAdaptersForTest,
    setOAuthVaultIoEnabledForTests,
  } = await import("../../src/llm/auth/oauth");
  const {
    buildOpenRouterSyncState,
    openRouterCatalogState,
    resetOpenRouterCatalogForTest,
  } = await import("../../src/llm/providers");
  const {
    getMergedCatalogForProvider,
    getProviderCreds,
    setProviderPlan,
  } = await import("../../src/llm/providers");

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
  const { buildAbnormalDisconnectNotice } = await import("../../src/agent/runtime");
  const { validateProxyUrl, shouldBypassProxy } = await import("../../src/llm/auth/network");
  const { pruneEphemeralPayloads, buildLocalFallbackSummary } = await import("../../src/agent/memory/context");
  const { setNetworkConfig, DEFAULT_NETWORK_CONFIG } = await import("../../src/llm/providers");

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
