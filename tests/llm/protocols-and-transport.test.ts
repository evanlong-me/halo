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


test("SseLineParser parses multi-chunk SSE frames and skips [DONE]", () => {
  const parser = new SseLineParser();
  const ev1 = parser.push('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
  expect(ev1.length).toBe(1);
  expect((ev1[0].data.choices as Array<Record<string, unknown>>)[0]).toBeTruthy();

  const ev2 = parser.push('data: {"choices":[{"delta":{"content":"世界"}}]}\n\ndata: [DONE]\n\n');
  expect(ev2.length).toBe(1);
  expect(parser.flush().length).toBe(0);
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

    // 5. Voice system prompt includes local diagnostic logs, auto-close farewell, and contextual feature discovery
    const voicePrompt = buildSystemPromptParts(true, true, "测试语音引导");
    expect(voicePrompt.staticPrefix).toContain("logs_query");
    expect(voicePrompt.staticPrefix).toContain("end_voice_session");
    expect(voicePrompt.staticPrefix).toContain("CONTEXTUAL FEATURE DISCOVERY");
    expect(voicePrompt.staticPrefix).toContain("没事了");
  } finally {
    globalThis.fetch = prevFetch;
    resetThinkingCompatibilityCachesForTest();
    await saveSettings(prev);
  }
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
