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
