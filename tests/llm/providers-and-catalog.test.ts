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
  } = await import("../../src/llm/protocol");
  const {
    importCodexLocalAuth,
    resetOAuthAdaptersForTest,
    setOAuthAdaptersForTest,
    setOAuthVaultIoEnabledForTests,
    startGitHubCopilotDeviceLogin,
  } = await import("../../src/llm/auth/oauth");
  const {
    getProviderCreds,
    setProviderPlan,
  } = await import("../../src/llm/providers");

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
