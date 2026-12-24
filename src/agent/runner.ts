import { batch, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import {
  callModel,
  formatFriendlyError,
  warmUpProviderTls,
  type ChatMessage,
  type ImageAttachment,
  type TokenUsage,
  type ToolCall,
} from "../llm/client";
import {
  getBackgroundProvider,
  getControlProvider,
  getDecisionProvider,
  hasCredentialsAuth,
  isProviderUsingOAuth,
  isVoiceInteractionMode,
  resolveEffectiveBaseUrl,
  settings,
  type MouseSpeed,
} from "../llm/providers";
import {
  judgeLiveInterruptIntent,
  judgePostActionVisualOutcome,
  judgeTurnExecutionLane,
} from "./decision-router";
import {
  classifyExecutionPromptLane,
  DualSpeedExecutionController,
} from "./dual-speed";
import { SpeculativeCursorController } from "./speculative-cursor";
import {
  beginLocalPttPress,
  cancelLocalPttTurn,
  classifyRealtimeInterruption,
  commitLocalPttRelease,
  interruptLocalSpeech,
  isAsrTranscribingOrQueued,
  isLiveActionCancelIntent,
  isLocalSpeakerActive,
  isLocalSpeechBusy,
  isLocalUserSpeaking,
  isRealtimeActivelyBusy,
  LiveSpeechBeatScheduler,
  LocalSpeechPipeline,
  nextLocalTurnGen,
  parseSemanticVoiceDirective,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLivePausedInfo,
  realtimeLiveStatus,
  realtimePttHolding,
  realtimePttStandby,
  realtimeSessionMode,
  resetLiveCursorStateCache,
  startLocalLiveSession,
  stopLocalLiveSession,
  syncLiveCursorState,
  toggleLocalLiveMute,
  waitForLocalSpeechBacklogBelow,
  waitForLocalSpeechIdle,
  type LocalRealtimeMode,
} from "./local-live";
import {
  beginSpatialCursorAction,
  clearAllCursorActivities,
  clearCursorActivitiesByPrefix,
  clearCursorActivity,
  CURSOR_PRIORITY,
  dispatchCursorCommand,
  endSpatialCursorAction,
  flashCursorStatus,
  invalidateCursorSyncCache,
  releaseSpatialCursorDwell,
  retainSpatialCursorDwell,
  scheduleSpatialCursorDwellRelease,
  setCursorActivity,
  setCursorCircleHoldActive,
} from "./cursor-status";
import {
  Native,
  type CapturedScreen,
  type CompositeDisplayLayout,
  type ProtectedWindowInfo,
  type ScreenCaptureResult,
} from "../native";
import {
  buildEffectiveSystemPrompt,
  buildSplitSystemPrompt,
  compactConversationIfNeeded,
  IMAGE_PRUNE_HIGH_WATER,
  isContextOverflowError,
  refineCompactedSummaryAsync,
  sanitizeMessageHistory,
  type PlanStepStatus,
  type TaskPlanStep,
} from "./context";
import {
  HandMotorBus,
  isSoftLiftCapableTool,
  type BrushWeight,
} from "./hand-bus";
import { InputGuard } from "./input-guard";
import { StreamingActionQueue } from "./action-queue";
import {
  formatLiveVideoStreamTelemetry,
  LiveVisualSyncController,
} from "./visual-sync";
import {
  activeAgent,
  activeAgentId,
  agents,
  appendSessionPrompt,
  buildReplayPrompt,
  buildTrajectoryHintForPrompt,
  clearAllAgents,
  clearEphemeralAgent,
  closeActiveAgent,
  createAgent,
  createEphemeralAgent,
  deleteAgent,
  findAgentById,
  generateSessionId,
  isSessionPersisted,
  promoteEphemeralAgent,
  recordSessionTokenUsage,
  resetSessionTokenUsage,
  selectAgent,
  setSessionDuration,
  TRAJECTORY_TOOLS,
  updateAgent,
  type RecordedStep,
  type TimelineItem,
} from "./sessions";
import {
  getToolsForMode,
  type ExecutionToolsetGroup,
} from "./tools";
import { workspaceContextVersion } from "./live-sync";
import { executeMcpTool, isMcpToolName } from "./mcp";
import {
  buildAppAwareMemoryHint,
  buildKnowledgePromptSection,
  readKnowledgeNote,
  saveKnowledgeNote,
  searchKnowledge,
} from "./knowledge";
import {
  schedulePostTaskEvolution,
  scheduleRealtimeCallEvolution,
} from "./evolution";
import { markUserInteraction } from "./proactive";
import {
  buildMemoryPromptSection,
  forgetMemory,
  saveMemory,
  searchMemories,
  updateMemoryProfile,
  type MemoryCategory,
} from "./memory";
import {
  buildWorkingMemoryEchoSection,
  decideTaskRouting,
  isSubstantiveActionTool,
  parseSoftResetIntent,
  selectHomeReusableWorkflows,
  shouldPersistTaskAsAction,
  shouldReturnHomeOnWake,
  upsertWorkingMemoryEcho,
  type TaskPersistenceInput,
  type TaskRoutingDecision,
  type TaskRoutingInput,
  type WorkingMemoryEcho,
} from "./flow";
import { playSfx } from "./sfx";
import { buildSkillsPromptSection, loadSkillByName } from "./skills";
import {
  isTtsReady,
  outcomeSpeaking,
  parsePointTag,
  parseTimingTag,
  parseVoiceToneTag,
  resolveBeatClauseInstruct,
  speakTextIfReady,
  stopVoiceAll,
  StreamingSpeechChunker,
  voiceNotice,
  waitForStandaloneSpeechIdle,
  type ParsedPointTag,
  type SpeechTimingMode,
} from "./voice";
import {
  createRunId,
  createTurnId,
  logEvent,
  patchActiveLogContext,
  queryLogs,
  setActiveLogContext,
  summarizeToolArgsForLog,
  type LogLevel,
  type LogModule,
} from "./logger";
import {
  prepareFeedbackDraft,
  submitFeedbackOnUserBehalf,
  type FeedbackCategory,
} from "./feedback";
import { webFetch, webSearch } from "./web";

export {
  buildWorkingMemoryEchoSection,
  decideTaskRouting,
  isSubstantiveActionTool,
  parseSoftResetIntent,
  selectHomeReusableWorkflows,
  shouldPersistTaskAsAction,
  shouldReturnHomeOnWake,
  upsertWorkingMemoryEcho,
  type WorkingMemoryEcho,
};
export {
  isRealtimeActivelyBusy,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLivePausedInfo,
  realtimeLiveStatus,
  realtimePttHolding,
  realtimePttStandby,
  realtimeSessionMode,
  toggleLocalLiveMute as toggleRealtimeMute,
};
export type AgentStatus = "idle" | "running" | "paused" | "error";
export type ReplayStage = "idle" | "intent" | "steps" | "speak";

export const agentStatus = signal<AgentStatus>("idle");
export const agentStatusText = signal<string>("就绪");
/** In-memory live execution feedback for the active run only (never persisted as chat history). */
export const liveTimeline = signal<TimelineItem[]>([]);
/** Live step-by-step plan maintained by the agent during multi-step / long tasks. */
export const liveTaskPlan = signal<TaskPlanStep[]>([]);
/** Index of the trajectory step currently executing during replay (-1 when idle). */
export const activeReplayStepIndex = signal<number>(-1);
/** Current stage of an end-to-end one-click replay: intent -> steps -> speak. */
export const replayStage = signal<ReplayStage>("idle");
/** Count of trajectory steps already completed in the current replay run. */
export const completedReplaySteps = signal<number>(0);
/** Whether a full-duplex realtime session currently has an active desktop operation. */
export const realtimeActionRunning = signal<boolean>(false);

export function shouldAutoClosePttSession(state: {
  liveActive: boolean;
  sessionMode: "idle" | "live" | "ptt";
  pttHolding: boolean;
  isTurnBusy: boolean;
  hasSideReply: boolean;
  isAsrBusy: boolean;
  voiceTakeoverPaused: boolean;
}): boolean {
  return (
    state.liveActive &&
    state.sessionMode === "ptt" &&
    !state.pttHolding &&
    !state.isTurnBusy &&
    !state.hasSideReply &&
    !state.isAsrBusy &&
    !state.voiceTakeoverPaused
  );
}

let activeLiveActionCancelHook: (() => boolean) | null = null;
let activeLiveSpeechInterruptHook: (() => boolean) | null = null;
let activeLiveTextInjectHook: ((text: string) => void) | null = null;
let activeLiveTurnSpeakHook: ((text: string) => void) | null = null;

/** Routes typed text directly into an active live voice session when one is running. */
export function injectRealtimeTextTurn(text: string): boolean {
  const clean = text.trim();
  if (!clean || !activeLiveTextInjectHook || !realtimeLiveActive()) return false;
  activeLiveTextInjectHook(clean);
  return true;
}

/**
 * Interrupts active speech or active task execution during a realtime session without
 * hanging up the live call (used by Escape and UI stop controls).
 */
export function stopRealtimeActionOnly(): boolean {
  const wasLiveActionRunning = activeLiveActionCancelHook ? activeLiveActionCancelHook() : false;
  const wasLiveSpeechInterrupted = activeLiveSpeechInterruptHook
    ? activeLiveSpeechInterruptHook()
    : false;
  const wasTaskRunning = agentStatus() === "running" || agentStatus() === "paused";
  if (wasTaskRunning && !wasLiveSpeechInterrupted) {
    stopTask({ keepLiveCall: true });
  }
  resolveActionGuard(false);
  realtimeActionRunning.set(false);
  const stoppedAny = wasTaskRunning || wasLiveActionRunning || wasLiveSpeechInterrupted;
  if (stoppedAny) {
    playSfx("stop");
    clearVirtualCursorCircleOnly();
  }
  return stoppedAny;
}

export interface PendingActionGuard {
  id: string;
  toolName: string;
  title: string;
  detail: string;
}

/** High-risk tool action awaiting one-click user confirmation (Action Guard). */
export const pendingActionGuard = signal<PendingActionGuard | null>(null);

let actionGuardResolver: ((approved: boolean) => void) | null = null;

const HIGH_RISK_SHELL_RE =
  /(^|[;&|]\s*)(sudo\b|rm\s+-[^\s]*r|rm\s+-[^\s]*f|chmod\s+-R|chown\s+-R|mkfs\b|dd\s+if=|diskutil\s+erase|killall\b|shutdown\b|reboot\b|launchctl\s+(unload|remove|bootout)|defaults\s+delete|git\s+push\s+[^\n]*(--force|-f)\b|git\s+reset\s+--hard)/i;

const HIGH_RISK_MCP_TOOL_RE =
  /(^|_)(delete|remove|destroy|drop|purge|send|publish|post|pay|transfer|charge|purchase|order|submit)(_|$)/i;

/**
 * Classifies whether a tool call touches destructive system operations or external send/write
 * actions that require explicit one-click user confirmation before execution.
 */
export function assessToolRisk(
  toolName: string,
  args: Record<string, unknown>,
): { requiresConfirmation: boolean; title: string; detail: string } {
  if (toolName === "run_shell") {
    const command = String(args.command ?? "").trim();
    if (command && HIGH_RISK_SHELL_RE.test(command)) {
      return {
        requiresConfirmation: true,
        title: "高风险终端命令，确认执行？",
        detail: command.slice(0, 120),
      };
    }
  }
  if (isMcpToolName(toolName)) {
    const parts = toolName.split("__");
    const rawTool = parts[parts.length - 1] ?? toolName;
    if (HIGH_RISK_MCP_TOOL_RE.test(rawTool)) {
      return {
        requiresConfirmation: true,
        title: `外部扩展敏感操作 (${rawTool})，确认执行？`,
        detail: JSON.stringify(args).slice(0, 120),
      };
    }
  }
  return { requiresConfirmation: false, title: "", detail: "" };
}

export function resolveActionGuard(approved: boolean): void {
  const resolver = actionGuardResolver;
  actionGuardResolver = null;
  pendingActionGuard.set(null);
  clearCursorActivity("action_guard");
  resolver?.(approved);
}

async function requestActionConfirmation(
  toolName: string,
  title: string,
  detail: string,
  signalRef?: AbortSignal,
): Promise<boolean> {
  if (signalRef?.aborted) return false;
  const id = nextId("guard");
  pendingActionGuard.set({ id, toolName, title, detail });
  agentStatusText.set("等待确认关键操作…");
  setCursorActivity({
    id: "action_guard",
    label: "等待确认…",
    mode: "spinner",
    priority: CURSOR_PRIORITY.ACTION_GUARD,
    isWork: true,
  });
  playSfx("confirm");

  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      if (actionGuardResolver) {
        actionGuardResolver = null;
        pendingActionGuard.set(null);
      }
      clearCursorActivity("action_guard");
      resolve(false);
    };
    signalRef?.addEventListener("abort", onAbort, { once: true });
    actionGuardResolver = (approved) => {
      signalRef?.removeEventListener("abort", onAbort);
      clearCursorActivity("action_guard");
      resolve(approved);
    };
  });
}

export interface CaptureMeta {
  imageWidth: number;
  imageHeight: number;
  logicalOriginX: number;
  logicalOriginY: number;
  logicalWidth: number;
  logicalHeight: number;
}

const PLAN_AWAITING_USER_RE =
  /(?:[?？]\s*$|请先登录|需要你(?:先)?(?:扫码|登录|输入|确认|选择|授权)|请确认|请你选择|要继续吗|要不要|请问|告诉我|需要密码|验证码|请扫码|\b(?:please\s+(?:log\s*in|sign\s*in|confirm|choose|verify)|let\s+me\s+know|which\s+one|would\s+you\s+like)\b)/i;

/**
 * Prevents multi-step long tasks from stopping prematurely mid-plan when the model emits a
 * narrative status update with zero tool calls while planned steps remain unfinished.
 * Respects genuine user questions / login / confirmation prompts cleanly.
 */
export function shouldAutoContinueUnfinishedPlan(
  plan: TaskPlanStep[],
  replyText: string,
  autoContinueCount: number,
): { shouldContinue: boolean; remainingTitles: string[] } {
  if (autoContinueCount >= 3 || plan.length === 0) {
    return { shouldContinue: false, remainingTitles: [] };
  }
  const remaining = plan.filter((s) => s.status === "pending" || s.status === "in_progress");
  if (remaining.length === 0) {
    return { shouldContinue: false, remainingTitles: [] };
  }
  const trimmed = replyText.trim();
  if (trimmed && PLAN_AWAITING_USER_RE.test(trimmed)) {
    return { shouldContinue: false, remainingTitles: [] };
  }
  return {
    shouldContinue: true,
    remainingTitles: remaining.map((s) => s.title),
  };
}

/**
 * Builds concise, human-friendly spoken and on-screen alerts for unexpected task/session
 * disconnects or failures (e.g. network drop, usage limit, auth failure, audio stream drop).
 */
export function buildAbnormalDisconnectNotice(errOrMsg: unknown): {
  spoken: string;
  visual: string;
} {
  const raw =
    errOrMsg instanceof Error
      ? errOrMsg.message
      : typeof errOrMsg === "string"
        ? errOrMsg
        : String(errOrMsg ?? "");
  const low = raw.toLowerCase();

  if (
    low.includes("usage limit") ||
    low.includes("spending cap") ||
    low.includes("rate-limit") ||
    low.includes("rate limit") ||
    low.includes("quota") ||
    low.includes("429") ||
    low.includes("额度")
  ) {
    return {
      spoken: "当前模型额度或限流已到上限，任务先停在这儿，换个模型或稍后再继续。",
      visual: "模型额度已达上限，任务已暂停（可切换模型或稍后继续）",
    };
  }
  if (
    low.includes("tls") ||
    low.includes("network") ||
    low.includes("timeout") ||
    low.includes("timed out") ||
    low.includes("failed to fetch") ||
    low.includes("socket") ||
    low.includes("dns") ||
    low.includes("econn") ||
    low.includes("代理") ||
    low.includes("网络") ||
    low.includes("超时")
  ) {
    return {
      spoken: "网络突然断开了，任务先停在这儿，检查网络或代理设置后随时让我继续。",
      visual: "网络连接异常断开，任务已暂停（可在设置 → 系统 → 网络与代理中排查）",
    };
  }
  if (
    low.includes("401") ||
    low.includes("403") ||
    low.includes("unauthorized") ||
    low.includes("api key") ||
    low.includes("apikey") ||
    low.includes("invalid_api_key") ||
    low.includes("登录") ||
    low.includes("密钥")
  ) {
    return {
      spoken: "模型授权或密钥校验没通过，任务先停在这儿，去设置里确认一下就行。",
      visual: "模型授权或密钥异常，任务已暂停（请前往 Agent 设置检查）",
    };
  }
  if (low.includes("语音流") || low.includes("语音启动") || low.includes("audio")) {
    return {
      spoken: "本地语音流异常断开了，我先帮你暂停，重新连上就能继续。",
      visual: "本地语音流异常断开，请重新开启对话",
    };
  }
  const shortDetail = raw.replace(/\s+/g, " ").trim().slice(0, 60);
  return {
    spoken: "刚才连接或模型出了点异常，任务先停在这儿，稍后可以让我继续。",
    visual: shortDetail ? `异常断开：${shortDetail}` : "遇到异常已暂停，请稍后重试",
  };
}

let activeRunId = 0;
let currentAbort: AbortController | null = null;
let currentControlStepAbort: AbortController | null = null;
let runningSessionId: string | null = null;
let pendingReplaceStepsSessionId: string | null = null;
let lastCaptureMeta: CaptureMeta | null = null;
let lastCaptureScreens: CapturedScreen[] = [];
let lastCompositeLayout: CompositeDisplayLayout | null = null;
let lastFrontmostApp = "";
let lastCursorPos: { x: number; y: number } | null = null;
const controlInputGuard = new InputGuard();

export function formatCompositeLayoutSummary(layout: CompositeDisplayLayout | null | undefined): string {
  if (!layout || !layout.activeRect) return "";
  const a = layout.activeRect;
  const thumbs = (layout.thumbnails ?? [])
    .map(
      (t) =>
        `Screen ${t.screenIndex} thumbnail [x:${Math.round(t.normX)}..${Math.round(t.normX + t.normW)}, y:${Math.round(t.normY)}..${Math.round(t.normY + t.normH)}]`,
    )
    .join(", ");
  return `Multi-display single frame: active Screen ${a.screenIndex} at top-left [x:0..${Math.round(a.normW)}, y:0..${Math.round(a.normH)}] (red border)${thumbs ? `; ${thumbs}` : ""}. Use coordinate_space='normalized' (0..1000) directly on this image; clicking/moving into a thumbnail switches to that display.`;
}

function getAppAwareMemoryHintForApp(frontmostApp: string): string {
  const clean = frontmostApp.trim();
  if (!clean || clean.length < 2) return "";
  const memHits = searchMemories(clean, { limit: 3 });
  return buildAppAwareMemoryHint(
    clean,
    memHits.map((m) => ({ content: m.content, category: m.category })),
  );
}

/**
 * Sessionless execution context — strictly decoupled from read-only UI inspection
 * (`activeAgentId` / `openAgent`). Only bound by actual executions, never by browsing history.
 */
let liveContextSessionId: string | null = null;
let lastCompletedAt = 0;
let lastCompletedApp = "";
let recentTaskEchoes: WorkingMemoryEcho[] = [];
let lastRealtimeCallPrompt = "";
let lastRealtimeCallOutcome = "";

const CONVERSATION_STORAGE_KEY = "halo.conversation.v1";
const CONVERSATION_MAX_PERSISTED_MSGS = 24;
const CONVERSATION_MAX_TOOL_CHARS = 1200;

/**
 * Single continuous conversation state shared across ALL interaction modes
 * (Panel text, Push-to-Talk, and Live Voice). Never reset by PTT auto-close,
 * app switches, idle timeouts, or trajectory browsing/deletion — kept lean
 * forever via Halo's 3-tier rolling compaction + image pruning.
 */
let liveMessages: ChatMessage[] = [];
let liveMemorySummary = "";
let liveCompactedCount = 0;
let liveOriginalGoal = "";
let livePendingSteers: string[] = [];
let lastFailedTaskPrompt = "";
let liveCorrectionNotes: string[] = [];
let liveHadUserCorrection = false;
let liveRealtimeTranscriptBuffer: Array<{ role: "user" | "assistant"; text: string }> = [];
let persistConvTimer: ReturnType<typeof setTimeout> | null = null;
let conversationPersistenceSuppressed = false;

function formatTurnContextAnchor(appName?: string, nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const cleanApp = (appName ?? "").trim();
  const appPart =
    cleanApp && cleanApp.toLowerCase() !== "halo" && cleanApp.toLowerCase() !== "desktop"
      ? ` · ${cleanApp}`
      : "";
  return `[${hh}:${mm}${appPart}]`;
}

function serializeConversationForStorage(): string {
  const sanitized = sanitizeMessageHistory(liveMessages);
  // Keep recent tail without heavy base64 images so disk state stays tiny (<35KB)
  const tail = sanitized.slice(-CONVERSATION_MAX_PERSISTED_MSGS).map((m): ChatMessage => {
    if (m.role === "user") {
      return { role: "user", text: m.text.slice(0, 4000) };
    }
    if (m.role === "assistant") {
      return {
        role: "assistant",
        text: m.text.slice(0, 4000),
        toolCalls: m.toolCalls,
      };
    }
    return {
      role: "tool",
      toolCallId: m.toolCallId,
      toolName: m.toolName,
      content: m.content.slice(0, CONVERSATION_MAX_TOOL_CHARS),
    };
  });
  const cleanedTail = sanitizeMessageHistory(tail);
  return JSON.stringify({
    version: 1,
    updatedAt: Date.now(),
    memorySummary: liveMemorySummary.slice(0, 6000),
    compactedCount: liveCompactedCount,
    messages: cleanedTail,
  });
}

function schedulePersistContinuousConversation(): void {
  if (conversationPersistenceSuppressed) return;
  if (persistConvTimer) clearTimeout(persistConvTimer);
  persistConvTimer = setTimeout(() => {
    persistConvTimer = null;
    if (conversationPersistenceSuppressed) return;
    try {
      const payload = serializeConversationForStorage();
      void Storage.setItem(CONVERSATION_STORAGE_KEY, payload).catch(() => undefined);
    } catch {
      // Non-fatal persistence failure
    }
  }, 350);
}

/**
 * Hydrates Halo's single continuous conversation (rolling summary + recent text turns)
 * from local Storage on startup so restarts never wipe ongoing context.
 */
export async function loadContinuousConversation(): Promise<void> {
  try {
    const raw = await Storage.getItem(CONVERSATION_STORAGE_KEY);
    if (!raw) return;
    // Never clobber an already active conversation created before async load resolved
    if (liveMessages.length > 0 || liveMemorySummary.trim().length > 0) return;
    const parsed = JSON.parse(raw) as {
      version?: number;
      memorySummary?: unknown;
      compactedCount?: unknown;
      messages?: unknown;
    };
    if (!parsed || typeof parsed !== "object") return;
    const loadedSummary = typeof parsed.memorySummary === "string" ? parsed.memorySummary : "";
    const loadedCompacted =
      typeof parsed.compactedCount === "number" && Number.isFinite(parsed.compactedCount)
        ? Math.max(0, Math.floor(parsed.compactedCount))
        : 0;
    const rawMsgs = Array.isArray(parsed.messages) ? (parsed.messages as ChatMessage[]) : [];
    const validMsgs = sanitizeMessageHistory(
      rawMsgs.filter(
        (m): m is ChatMessage =>
          Boolean(m && typeof m === "object") &&
          ((m.role === "user" && typeof m.text === "string") ||
            (m.role === "assistant" && typeof m.text === "string") ||
            (m.role === "tool" && typeof m.toolCallId === "string" && typeof m.content === "string")),
      ),
    );
    liveMessages = validMsgs;
    liveMemorySummary = loadedSummary;
    liveCompactedCount = loadedCompacted;
  } catch {
    // Corrupted or unavailable storage — start cleanly
  }
}

export function getContinuousConversationSnapshot(): {
  messageCount: number;
  memorySummary: string;
  compactedCount: number;
  messages: ChatMessage[];
} {
  return {
    messageCount: liveMessages.length,
    memorySummary: liveMemorySummary,
    compactedCount: liveCompactedCount,
    messages: [...liveMessages],
  };
}

function getLiveContextSession() {
  return findAgentById(liveContextSessionId);
}

function recordTaskEcho(entry: WorkingMemoryEcho): void {
  recentTaskEchoes = upsertWorkingMemoryEcho(recentTaskEchoes, entry);
}

/**
 * Resets per-run transient buffers (steers, active plan, correction flags) while PRESERVING
 * the single continuous conversation (`liveMessages`, `liveMemorySummary`, `liveCompactedCount`).
 */
function resetRunTransientState(opts?: { clearVisualCache?: boolean }): void {
  livePendingSteers = [];
  liveCorrectionNotes = [];
  liveHadUserCorrection = false;
  liveTaskPlan.set([]);
  if (opts?.clearVisualCache) {
    lastCaptureMeta = null;
    lastCaptureScreens = [];
    lastCompositeLayout = null;
    lastFrontmostApp = "";
    lastCursorPos = null;
    lastFailedTaskPrompt = "";
  }
}

function resetLiveSessionMemory(opts?: { clearVisualCache?: boolean }): void {
  liveMessages = [];
  liveMemorySummary = "";
  liveCompactedCount = 0;
  liveOriginalGoal = "";
  resetRunTransientState({ clearVisualCache: opts?.clearVisualCache !== false });
}

export function shouldWakeToHome(activeTab: string, nowMs = Date.now()): boolean {
  return shouldReturnHomeOnWake({
    activeTab,
    displayedAgentId: activeAgentId(),
    liveContextSessionId,
    agentStatus: agentStatus(),
    realtimeLiveActive: isRealtimeActivelyBusy(),
    realtimeLiveConnecting: realtimeLiveConnecting(),
    lastCompletedAt,
    nowMs,
  });
}

export function resetFlowStateForTests(): void {
  conversationPersistenceSuppressed = true;
  if (persistConvTimer) {
    clearTimeout(persistConvTimer);
    persistConvTimer = null;
  }
  liveContextSessionId = null;
  lastCompletedAt = 0;
  lastCompletedApp = "";
  recentTaskEchoes = [];
  lastRealtimeCallPrompt = "";
  lastRealtimeCallOutcome = "";
  clearEphemeralAgent();
  resetLiveSessionMemory({ clearVisualCache: true });
}

function nextId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function sleepAbortable(ms: number, signalRef?: AbortSignal): Promise<void> {
  if (signalRef?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signalRef?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signalRef?.addEventListener("abort", onAbort, { once: true });
  });
}

function setCursorStatus(
  label: string,
  coords?: { x: number; y: number },
  mode?: "pointer" | "waveform" | "spinner" | "live",
  follow?: boolean,
  extra?: {
    forceFollow?: boolean;
    resumeFromLast?: boolean;
    slotId?: string;
    priority?: number;
    keepDetached?: boolean;
  },
): void {
  if (coords) {
    invalidateCursorSyncCache();
    dispatchCursorCommand({
      cmd: mode ? "mode" : "status",
      label,
      x: coords.x,
      y: coords.y,
      mode,
      follow,
      forceFollow: extra?.forceFollow,
      resumeFromLast: extra?.resumeFromLast,
    });
    return;
  }
  const slotId = extra?.slotId ?? "fg_task";
  const keepDetached =
    extra?.keepDetached !== undefined
      ? extra.keepDetached
      : extra?.forceFollow === true
        ? false
        : follow === true
          ? false
          : true;
  setCursorActivity({
    id: slotId,
    label,
    mode: mode ?? "spinner",
    priority: extra?.priority ?? CURSOR_PRIORITY.FOREGROUND_TASK,
    keepDetached,
    isWork: true,
    resumeFromLast: extra?.resumeFromLast,
  });
}

export type ScreenAnnotationStyle =
  | "auto"
  | "circle"
  | "underline"
  | "box"
  | "arrow"
  | "bracket"
  | "line"
  | "highlight"
  | "check"
  | "cross"
  | "star"
  | "freehand"
  | "text"
  | "clear";

const VALID_SCREEN_ANNOTATION_STYLES = new Set<ScreenAnnotationStyle>([
  "auto",
  "circle",
  "underline",
  "box",
  "arrow",
  "bracket",
  "line",
  "highlight",
  "check",
  "cross",
  "star",
  "freehand",
  "text",
  "clear",
]);

/**
 * Picks a natural hand-drawn annotation trajectory for the target's shape and semantics
 * instead of hardcoding every screen highlight to a static circle.
 */
export function resolveScreenAnnotationStyle(
  requested: unknown,
  boxW: number,
  boxH: number,
  label = "",
): Exclude<ScreenAnnotationStyle, "auto"> {
  const norm = typeof requested === "string" ? requested.trim().toLowerCase() : "";
  if (norm && norm !== "auto" && VALID_SCREEN_ANNOTATION_STYLES.has(norm as ScreenAnnotationStyle)) {
    return norm as Exclude<ScreenAnnotationStyle, "auto">;
  }
  const safeW = Math.max(1, boxW);
  const safeH = Math.max(1, boxH);
  const aspect = safeW / safeH;
  const invAspect = safeH / safeW;
  const cleanLabel = label.trim().toLowerCase();

  // Wide horizontal targets (titles, search bars, tabs, links, text lines) -> hand-drawn underline
  if (
    (aspect >= 3.2 && safeW >= 150 && safeH <= 88) ||
    (aspect >= 2.35 && safeW >= 200 && safeH <= 88) ||
    (/(?:标题|搜索框|地址栏|输入框|链接|文字|句子|title|heading|search|input|link|url|tab)/i.test(
      cleanLabel,
    ) &&
      aspect >= 1.75 &&
      safeH <= 96)
  ) {
    return "underline";
  }
  // Tall vertical sections (sidebars, lists, vertical menus) -> embracing side brackets
  if (
    (invAspect >= 2.05 && safeH >= 140) ||
    (/(?:侧边栏|目录|列表|菜单栏|推荐栏|sidebar|list|menu|column)/i.test(cleanLabel) &&
      invAspect >= 1.35 &&
      safeH >= 110)
  ) {
    return "bracket";
  }
  // Large rectangular regions (cards, panels, videos, charts) -> hand-drawn rounded frame
  if (
    (safeW >= 200 && safeH >= 120) ||
    (/(?:区域|面板|卡片|窗口|画面|视频|图表|代码块|panel|card|window|region|area|chart|video|block)/i.test(
      cleanLabel,
    ) &&
      safeW >= 140 &&
      safeH >= 84)
  ) {
    return "box";
  }
  // Compact icons or directional targets -> curved pointer arrow
  if (
    (safeW <= 56 && safeH <= 48) ||
    (/(?:图标|开关|箭头|入口|角落|返回|关闭|icon|toggle|badge|dot|corner)/i.test(cleanLabel) &&
      safeW <= 90 &&
      safeH <= 64)
  ) {
    return "arrow";
  }
  return "circle";
}

function circleVirtualCursorAt(
  x: number,
  y: number,
  label: string,
  width?: number,
  height?: number,
  holdSeconds = 4.4,
  style: ScreenAnnotationStyle = "auto",
): void {
  invalidateCursorSyncCache();
  dispatchCursorCommand({
    cmd: "circle",
    x,
    y,
    width,
    height,
    label,
    holdSeconds,
    style,
  });
}

export interface ResolvedCoordTarget {
  coordinateSpace: "image" | "logical" | "normalized";
  logicalX: number;
  logicalY: number;
  logicalX2?: number;
  logicalY2?: number;
  logicalW?: number;
  logicalH?: number;
  screenMeta?: CaptureMeta;
}

/**
 * Resolves tool coordinates consistently across:
 *  - `coordinate_space === "logical"`: direct macOS global logical points (e.g. from `get_ui_tree`,
 *    supporting secondary monitors with negative or >main logical coordinates without clamping)
 *  - `coordinate_space === "normalized"`: resolution-independent `0..1000` grid (0 = left/top,
 *    1000 = right/bottom of the target screen — 100% immune to Retina & Gemini Live video resizing!)
 *  - `coordinate_space === "image"`: raw screenshot pixel coordinates on 1-based `screen`,
 *    mapped to that display's macOS logical origin & dimensions.
 */
export function resolveTargetCoords(
  args: {
    x: number;
    y: number;
    x2?: number;
    y2?: number;
    w?: number;
    h?: number;
    coordinateSpace?: unknown;
    screen?: unknown;
  },
  screens: CapturedScreen[] = lastCaptureScreens,
  fallbackMeta: CaptureMeta | null = lastCaptureMeta,
  compositeLayout: CompositeDisplayLayout | null = lastCompositeLayout,
): ResolvedCoordTarget {
  const requestedSpace =
    typeof args.coordinateSpace === "string" ? args.coordinateSpace.trim().toLowerCase() : "";

  const screenNum =
    typeof args.screen === "number" && Number.isFinite(args.screen)
      ? Math.round(args.screen)
      : null;

  // Multi-display single-frame composite coordinate mapping:
  // When the latest frame is a stitched multi-display composite image and `coordinate_space` is
  // `normalized` (0..1000 on the composite frame), map points inside `activeRect` to Screen 1's
  // exact logical space and points inside any secondary `thumbnail` to that monitor's logical space!
  if (
    requestedSpace === "normalized" &&
    compositeLayout &&
    compositeLayout.activeRect &&
    compositeLayout.activeRect.normW > 0 &&
    compositeLayout.activeRect.normH > 0
  ) {
    const mapInRect = (
      nx: number,
      ny: number,
      rect: CompositeDisplayLayout["activeRect"],
    ): { lx: number; ly: number } => {
      const rx = Math.max(0, Math.min(1, (nx - rect.normX) / rect.normW));
      const ry = Math.max(0, Math.min(1, (ny - rect.normY) / rect.normH));
      return {
        lx: Math.round(rect.logicalOriginX + rx * rect.logicalWidth),
        ly: Math.round(rect.logicalOriginY + ry * rect.logicalHeight),
      };
    };

    const pickRectForPoint = (nx: number, ny: number) => {
      if (screenNum && screenNum >= 2) {
        const explicitThumb = compositeLayout.thumbnails.find((t) => t.screenIndex === screenNum);
        if (explicitThumb) {
          // Explicit `screen >= 2` uses 0..1000 within that display directly
          const clampNorm = (v: number) => Math.max(0, Math.min(v, 1000));
          return {
            lx: Math.round(explicitThumb.logicalOriginX + (clampNorm(nx) / 1000) * explicitThumb.logicalWidth),
            ly: Math.round(explicitThumb.logicalOriginY + (clampNorm(ny) / 1000) * explicitThumb.logicalHeight),
            rect: explicitThumb,
          };
        }
      }
      for (const thumb of compositeLayout.thumbnails) {
        if (
          nx >= thumb.normX &&
          nx <= thumb.normX + thumb.normW &&
          ny >= thumb.normY &&
          ny <= thumb.normY + thumb.normH
        ) {
          const pt = mapInRect(nx, ny, thumb);
          return { ...pt, rect: thumb };
        }
      }
      const pt = mapInRect(nx, ny, compositeLayout.activeRect);
      return { ...pt, rect: compositeLayout.activeRect };
    };

    const p1 = pickRectForPoint(args.x, args.y);
    const p2 =
      typeof args.x2 === "number" && typeof args.y2 === "number"
        ? pickRectForPoint(args.x2, args.y2)
        : undefined;
    return {
      coordinateSpace: "normalized",
      logicalX: p1.lx,
      logicalY: p1.ly,
      logicalX2: p2?.lx,
      logicalY2: p2?.ly,
      logicalW:
        typeof args.w === "number"
          ? Math.round((args.w / Math.max(1, p1.rect.normW)) * p1.rect.logicalWidth)
          : undefined,
      logicalH:
        typeof args.h === "number"
          ? Math.round((args.h / Math.max(1, p1.rect.normH)) * p1.rect.logicalHeight)
          : undefined,
      screenMeta: {
        imageWidth: compositeLayout.compositeWidth,
        imageHeight: compositeLayout.compositeHeight,
        logicalOriginX: p1.rect.logicalOriginX,
        logicalOriginY: p1.rect.logicalOriginY,
        logicalWidth: p1.rect.logicalWidth,
        logicalHeight: p1.rect.logicalHeight,
      },
    };
  }

  const pickedScreen: CaptureMeta | null =
    screenNum && screenNum >= 1 && screenNum <= screens.length
      ? screens[screenNum - 1]
      : screens[0] ?? fallbackMeta;

  if (requestedSpace === "normalized" && pickedScreen && pickedScreen.logicalWidth > 0 && pickedScreen.logicalHeight > 0) {
    const clampNorm = (v: number) => Math.max(0, Math.min(v, 1000));
    return {
      coordinateSpace: "normalized",
      logicalX: Math.round(pickedScreen.logicalOriginX + (clampNorm(args.x) / 1000) * pickedScreen.logicalWidth),
      logicalY: Math.round(pickedScreen.logicalOriginY + (clampNorm(args.y) / 1000) * pickedScreen.logicalHeight),
      logicalX2:
        typeof args.x2 === "number"
          ? Math.round(pickedScreen.logicalOriginX + (clampNorm(args.x2) / 1000) * pickedScreen.logicalWidth)
          : undefined,
      logicalY2:
        typeof args.y2 === "number"
          ? Math.round(pickedScreen.logicalOriginY + (clampNorm(args.y2) / 1000) * pickedScreen.logicalHeight)
          : undefined,
      logicalW: typeof args.w === "number" ? Math.round((args.w / 1000) * pickedScreen.logicalWidth) : undefined,
      logicalH: typeof args.h === "number" ? Math.round((args.h / 1000) * pickedScreen.logicalHeight) : undefined,
      screenMeta: pickedScreen,
    };
  }

  if (requestedSpace === "logical" || !pickedScreen || pickedScreen.imageWidth <= 0 || pickedScreen.imageHeight <= 0) {
    return {
      coordinateSpace: "logical",
      logicalX: Math.round(args.x),
      logicalY: Math.round(args.y),
      logicalX2: typeof args.x2 === "number" ? Math.round(args.x2) : undefined,
      logicalY2: typeof args.y2 === "number" ? Math.round(args.y2) : undefined,
      logicalW: typeof args.w === "number" ? Math.round(args.w) : undefined,
      logicalH: typeof args.h === "number" ? Math.round(args.h) : undefined,
    };
  }

  const rx = pickedScreen.logicalWidth / pickedScreen.imageWidth;
  const ry = pickedScreen.logicalHeight / pickedScreen.imageHeight;
  const clampX = (v: number) => Math.max(0, Math.min(v, pickedScreen.imageWidth));
  const clampY = (v: number) => Math.max(0, Math.min(v, pickedScreen.imageHeight));

  return {
    coordinateSpace: "image",
    logicalX: Math.round(pickedScreen.logicalOriginX + clampX(args.x) * rx),
    logicalY: Math.round(pickedScreen.logicalOriginY + clampY(args.y) * ry),
    logicalX2:
      typeof args.x2 === "number"
        ? Math.round(pickedScreen.logicalOriginX + clampX(args.x2) * rx)
        : undefined,
    logicalY2:
      typeof args.y2 === "number"
        ? Math.round(pickedScreen.logicalOriginY + clampY(args.y2) * ry)
        : undefined,
    logicalW: typeof args.w === "number" ? Math.round(args.w * rx) : undefined,
    logicalH: typeof args.h === "number" ? Math.round(args.h * ry) : undefined,
    screenMeta: pickedScreen,
  };
}

function scaleScreenPointToGlobal(
  x: number,
  y: number,
  screenNumber?: number | null,
  explicitScreen?: CapturedScreen | null,
  coordMode: "image" | "normalized" = "image",
): { x: number; y: number } {
  const screens = explicitScreen ? [explicitScreen] : lastCaptureScreens;
  const resolved = resolveTargetCoords(
    { x, y, screen: explicitScreen ? 1 : screenNumber ?? 1, coordinateSpace: coordMode },
    screens,
    explicitScreen ?? lastCaptureMeta,
  );
  return { x: resolved.logicalX, y: resolved.logicalY };
}

function refreshVirtualCursorCircleHold(holdSeconds = 5.6): void {
  dispatchCursorCommand({
    cmd: "refresh_circle_hold",
    holdSeconds,
  });
}

function triggerCursorPointFromTag(
  parsed: ParsedPointTag,
  explicitScreen?: CapturedScreen | null,
  sessionId?: string | null,
  coordMode: "image" | "normalized" = "image",
): boolean {
  if (parsed.x === null || parsed.y === null) return false;
  const globalPt = scaleScreenPointToGlobal(
    parsed.x,
    parsed.y,
    parsed.screenNumber,
    explicitScreen,
    coordMode,
  );
  const label = parsed.label || "这里";
  const screenMeta = explicitScreen ?? lastCaptureScreens[0] ?? lastCaptureMeta;
  // Trace the hand-drawn arrow/annotation frame-by-frame with the real macOS mouse cursor
  setCursorCircleHoldActive(true);
  const pointToken = beginSpatialCursorAction("屏幕标注…");
  void Native.annotateScreen({
    x: globalPt.x,
    y: globalPt.y,
    width: 76,
    height: 44,
    style: "arrow",
    label,
    holdSeconds: 5.2,
    speed: settings().mouseSpeed,
    logicalOriginX: screenMeta?.logicalOriginX,
    logicalOriginY: screenMeta?.logicalOriginY,
    logicalWidth: screenMeta?.logicalWidth,
    logicalHeight: screenMeta?.logicalHeight,
  })
    .catch(() => {
      circleVirtualCursorAt(globalPt.x, globalPt.y, label, 76, 44, 5.2, "arrow");
    })
    .finally(() => {
      endSpatialCursorAction(pointToken);
    });
  if (sessionId) {
    appendRecordedStep(sessionId, {
      kind: "annotate",
      label: `画圈引导 "${label}"`,
      tool: "annotate_screen",
      args: { label },
      logicalX: Math.round(globalPt.x),
      logicalY: Math.round(globalPt.y),
      app: lastFrontmostApp || undefined,
    });
  }
  return true;
}

function hideVirtualCursor(): void {
  clearCursorActivity("fg_task");
  clearCursorActivitiesByPrefix("tool:");
}

function clearVirtualCursorCircleOnly(): void {
  lastAnnotateScreenAt = 0;
  setCursorCircleHoldActive(false);
  dispatchCursorCommand({ cmd: "clear_circle" });
}

function clearVirtualCursorAll(): void {
  clearAllCursorActivities("clear_all");
}

function appendTimeline(item: Omit<TimelineItem, "id" | "timestamp">): string {
  const id = nextId("item");
  const entry: TimelineItem = {
    ...item,
    id,
    timestamp: Date.now(),
  };
  liveTimeline.update((prev) => [...prev.slice(-60), entry]);
  return id;
}

function updateTimelineTitle(itemId: string, title: string): void {
  liveTimeline.update((prev) =>
    prev.map((item) => (item.id === itemId ? { ...item, title } : item)),
  );
}

function appendRecordedStep(
  sessionId: string,
  step: Omit<RecordedStep, "id" | "timestamp">,
): void {
  if (!TRAJECTORY_TOOLS.has(step.tool)) return;
  // Promote ephemeral draft into the persistent Action Trajectory library on first desktop step
  promoteEphemeralAgent(sessionId, "desktop");
  const entry: RecordedStep = {
    ...step,
    id: nextId("step"),
    timestamp: Date.now(),
  };
  const shouldReplace = pendingReplaceStepsSessionId === sessionId;
  if (shouldReplace) {
    pendingReplaceStepsSessionId = null;
  }
  updateAgent(sessionId, (s) => ({
    ...s,
    actionKind: "desktop",
    updatedAt: Date.now(),
    recordedSteps: shouldReplace ? [entry] : [...s.recordedSteps, entry],
  }));

  if (replayStage() !== "idle") {
    const nextCompleted = completedReplaySteps() + 1;
    completedReplaySteps.set(nextCompleted);
    activeReplayStepIndex.set(Math.max(0, nextCompleted - 1));
  }
}

function saveSessionOutcome(sessionId: string, outcome: string): void {
  const clean = outcome.trim();
  if (!clean) return;
  updateAgent(sessionId, (s) => ({
    ...s,
    updatedAt: Date.now(),
    lastOutcome: clean,
  }));
}

export function buildNaturalToolLeadIn(
  toolName: string,
  args: Record<string, unknown> = {},
): string | null {
  const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
  const cleanLabel = rawLabel && rawLabel.length <= 10 ? rawLabel : "";
  if (toolName.startsWith("mcp_")) {
    const lower = toolName.toLowerCase();
    if (lower.includes("image") || lower.includes("draw") || lower.includes("paint")) {
      return "正在帮你生成图片，稍等几秒";
    }
    return "正在调用扩展工具处理，稍等一下";
  }
  switch (toolName) {
    case "mouse_click":
      return cleanLabel ? `好，我先点一下${cleanLabel}` : "好，我来点一下";
    case "keyboard_type":
      return "好，我来输入内容";
    case "keyboard_hotkey":
      return "好，我用快捷键处理一下";
    case "mouse_scroll":
      return "好，我翻一下页面";
    case "mouse_drag":
      return "好，我来拖动一下";
    case "mouse_sketch":
      return cleanLabel ? `来，我顺着这儿${cleanLabel}` : "来，我顺着画板勾勒几笔";
    case "open_app": {
      const app = typeof args.app === "string" ? args.app.trim() : "";
      return app ? `好，我先打开${app}` : "好，我先打开应用";
    }
    case "web_search":
      return "我先帮你联网查一下";
    case "web_fetch":
      return "我先帮你看看这个网页";
    case "run_shell":
      return "我先在后台处理一下，稍等";
    default:
      return null;
  }
}

function friendlyToolStatus(name: string): string {
  switch (name) {
    case "capture_screen":
      return "查看屏幕…";
    case "mouse_click":
      return "点击目标…";
    case "mouse_move":
      return "移动光标…";
    case "mouse_drag":
      return "拖拽中…";
    case "mouse_sketch":
      return "画板勾勒…";
    case "mouse_scroll":
      return "滚动页面…";
    case "screen_sweep_sample":
      return "连贯扫图…";
    case "keyboard_type":
      return "输入文字…";
    case "keyboard_hotkey":
      return "按下快捷键…";
    case "open_app":
    case "open_url":
    case "open_path":
      return "打开中…";
    case "web_search":
    case "web_fetch":
      return "联网查找…";
    case "annotate_screen":
      return "屏幕标注…";
    case "clipboard_read":
    case "clipboard_write":
      return "处理剪贴板…";
    case "update_plan":
      return "更新计划…";
    case "enable_toolset":
      return "展开工具…";
    case "load_skill":
      return "加载技能…";
    case "logs_query":
      return "查询诊断日志…";
    case "feedback_prepare":
      return "弹出问题反馈…";
    case "feedback_submit":
      return "代为提交反馈…";
    case "wait":
      return "稍候…";
    case "wait_for_speech":
      return "等播报说完…";
    case "end_voice_session":
      return "结束对话…";
    case "run_shell":
      return "处理中…";
    default:
      if (name.startsWith("memory_")) return "整理记忆…";
      if (name.startsWith("kb_")) return "查阅知识库…";
      if (name.startsWith("mcp__")) return "调用扩展工具…";
      return "执行操作…";
  }
}

function buildPlanProgressLabel(fallback: string): string {
  const plan = liveTaskPlan();
  if (plan.length === 0) return fallback;
  const activeIdx = plan.findIndex((s) => s.status === "in_progress");
  if (activeIdx >= 0) {
    const title = plan[activeIdx].title.slice(0, 14);
    return `${activeIdx + 1}/${plan.length} ${title}…`;
  }
  const doneCount = plan.filter((s) => s.status === "done" || s.status === "skipped").length;
  if (doneCount < plan.length) {
    const next = plan[doneCount];
    return `${doneCount + 1}/${plan.length} ${next.title.slice(0, 14)}…`;
  }
  return fallback;
}

const CLIFFHANGER_INTRO_RE =
  /[，,、\s]*(?:整体布局|具体布局|具体内容|主要内容|主要情况|详细内容|详细信息|详细情况|详情|具体|结果|重点|情况|信息)?(?:如下|如下所示|以下|如下几点|如下内容)[：:]?\s*$/;

/**
 * Extracts a crisp, short spoken summary for TTS (~1-2 sentences, <= 95 chars) when a response
 * contains structured Markdown or multiple sections, so TTS never drags on for minutes and never
 * cuts off on a cliffhanger like "如下：" or a numbered list dot like "1.".
 */
export function extractSpokenSummary(raw: string): string {
  // Strip fenced code blocks and normalize Markdown syntax line-by-line
  const withoutCode = raw.replace(/```[\s\S]*?```/g, "\n");
  const lines = withoutCode
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*#{1,6}\s+/, "")
        .replace(/^\s*[-*•>]\s+/, "")
        .replace(/^\s*\d+[.)、]\s+/, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\s*#{1,6}\s+\d+[.)、]\s*/g, "。")
        .replace(/\s*#{1,6}\s+/g, "。")
        .replace(/\s+-\s+/g, "；")
        .replace(/[ \t]+/g, " ")
        .trim(),
    )
    .filter(Boolean);

  if (lines.length === 0) return "";

  const joined = lines
    .map((line, idx) => {
      let cleanLine = line;
      if (idx < lines.length - 1 && CLIFFHANGER_INTRO_RE.test(cleanLine)) {
        const stripped = cleanLine.replace(CLIFFHANGER_INTRO_RE, "").trim();
        cleanLine = stripped ? (/[。！？!?]$/.test(stripped) ? stripped : `${stripped}。`) : "";
      }
      if (!cleanLine) return "";
      if (idx === lines.length - 1) return cleanLine;
      return /[。！？!?：:，,；;]$/.test(cleanLine) ? cleanLine : `${cleanLine}。`;
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (!joined) return "";
  if (joined.length <= 95) {
    return joined.replace(CLIFFHANGER_INTRO_RE, "。").replace(/。{2,}/g, "。");
  }

  // Split ONLY on true sentence boundaries — never on numbered dots ("1."), versions ("v0.1.12"), or filenames ("app.ts")
  const rawSentences = joined
    .split(/(?<=[。！？!?])\s*|(?<![\dA-Za-z])\.(?=\s|$)\s*/g)
    .map((s) => s.trim())
    .filter(Boolean);

  const MAX_SPOKEN_CHARS = 92;
  let acc = "";
  let truncated = false;

  for (let i = 0; i < rawSentences.length; i++) {
    let seg = rawSentences[i];
    // If a sentence ends with a cliffhanger colon like "整体布局如下：", strip the cliffhanger lead-in
    // so we don't awkwardly stop right after "如下："!
    if (CLIFFHANGER_INTRO_RE.test(seg)) {
      const stripped = seg.replace(CLIFFHANGER_INTRO_RE, "").trim();
      if (stripped.length >= 10) {
        seg = /[。！？!?]$/.test(stripped) ? stripped : `${stripped}。`;
      } else {
        continue;
      }
    }
    if (!acc) {
      acc = seg;
      if (acc.length >= 42) {
        truncated = i < rawSentences.length - 1;
        break;
      }
    } else if (acc.length + seg.length <= MAX_SPOKEN_CHARS) {
      acc += seg;
    } else {
      truncated = true;
      break;
    }
  }

  if (!acc) {
    acc = joined.slice(0, MAX_SPOKEN_CHARS);
    truncated = true;
  }

  if (acc.length > MAX_SPOKEN_CHARS) {
    const sub = acc.slice(0, MAX_SPOKEN_CHARS);
    const lastPause = Math.max(
      sub.lastIndexOf("。"),
      sub.lastIndexOf("！"),
      sub.lastIndexOf("？"),
      sub.lastIndexOf("，"),
      sub.lastIndexOf("；"),
    );
    acc = lastPause >= 24 ? sub.slice(0, lastPause).replace(/[，；：:]+$/, "") : sub;
    truncated = true;
  }

  acc = acc
    .replace(CLIFFHANGER_INTRO_RE, "")
    .replace(/[，、；：:\s]+$/, "")
    .trim();
  if (!acc) return "";
  if (!/[。！？!?]$/.test(acc)) {
    acc += "。";
  }
  if (truncated && acc.length <= 76) {
    acc += "细节可以看卡片。";
  }
  return acc;
}

const CONCISE_FINAL_REPLY_RULE =
  "CONCISE REPLY: Keep final answers crisp and natural (usually 1-3 short sentences with the direct conclusion). Skip bloated headings or bullet essays unless the user asks for a detailed breakdown.";

const SPOKEN_OUTPUT_NOTE =
  "Output plain natural spoken prose matching the user's language, without markdown, emojis, or bracket tags.";

const PURE_MOUSE_KEYBOARD_RULE =
  "AUTONOMY: Operate macOS directly via real mouse/keyboard tools (`mouse_*`, `screen_sweep_sample`, `keyboard_*`, `open_app`, `open_url`) and use `run_shell` only for files, code, or CLI tasks (never GUI scripts). Complete normal requests end-to-end without unnecessary confirmations.";

const LONG_TASK_DISCIPLINE_RULE = [
  "EXECUTION & VISION:",
  "- You receive a continuous, complete, unobstructed live video stream of the user's screen(s). Rely directly on your own vision to read text, inspect UI states, judge whether actions succeeded, and decide the next step.",
  "- Use `coordinate_space: 'normalized'` (0..1000, where 0=left/top and 1000=right/bottom) for mouse/annotation coordinates (or `'image'` / `'logical'` when appropriate). For multi-monitor setups, pass `screen` (1-based display index).",
  "- Use `screen_sweep_sample` when you want to scrub a timeline/slider (`mode: 'scrub'`), scroll-scan a long page (`mode: 'scroll'`), or probe multiple spots (`mode: 'probe'`) in one gesture.",
  "- Track 3+ step tasks with `update_plan` (skip for simple 1-2 step tasks). If a slow webpage, popup, or reply is still loading, call `wait` (auto-returns early as soon as the live screen stream settles with the fresh frame) instead of polling repeatedly.",
].join("\n");

const AGENT_RESEARCH_TOOLS_RULE =
  "Use available web, memory, knowledge-base, skill, and MCP tools directly whenever relevant.";

const SCREEN_DRAW_WRITE_RULE =
  "DIRECT ON-SCREEN DRAWING & WRITING (`annotate_screen`): You can draw hand-drawn shapes (`circle`, `box`, `underline`, `arrow`, `line`, `highlight`, `bracket`, `check`, `cross`, `star`, `freehand`) and progressively write notes (`style: 'text'` or `text` param) directly on the user's screen—every stroke and character appears visibly with live cursor motion (never pops in). Set `keep_existing: true` to layer multiple marks or bullet notes together, and `style: 'clear'` to erase when done.";

const CANVAS_SKETCHING_RULE = [
  "ALWAYS-ON EYE-HAND-MOUTH CO-SCHEDULING & 4D BRUSHWORK (全时看屏、脑手随时调度、重笔轻笔意识):",
  "- Across ALL desktop tasks (not only drawing), your eyes stay continuously live while your hands move—prefer crisp, reactive micro-beats (1-3 focused actions/strokes per beat) rather than blind giant batches, so your brain, voice, and hands can continuously react to the live screen and mid-task user guidance.",
  "- Whenever drawing, painting, or sketching inside a real canvas/whiteboard/painting app (PaintMoo, Excalidraw, Freeform, Kleki, Figma, Photoshop, Sketchbook, etc.), ALWAYS use `mouse_sketch` with 4-14 ordered curved waypoints per stroke (never choppy straight-line `mouse_drag` sticks).",
  "- Use conscious **light / medium / heavy** brushwork (`weight` per stroke and optional per-point `pressure` 0.1..1.0): lay light exploratory guides (`weight: 'light'`), flow confident contours (`weight: 'medium'`), anchor key structural bends/skeletons (`weight: 'heavy'`), and let voice flow right alongside the brush (keep `wait_for_speech` false on `mouse_sketch`).",
].join("\n");

const EXECUTION_MODE_RULE = [
  "EXECUTION MODE (双速极速执行模式 — 视觉直达，无语音播报等待):",
  "- Act directly and decisively with tool calls; zero pre-action chatter or filler prose.",
  "- You watch a live full-resolution screen stream (`normalized` 0..1000). Batch deterministic adjacent actions in the SAME turn whenever safe (e.g. click + type, hotkey chains, or circling/underlining 2-3 highlights with `annotate_screen` + `keep_existing: true`) to minimize cloud round-trips.",
  "- FULL VISUAL & 4D CAPABILITIES ALWAYS ACTIVE: Use `annotate_screen` (`circle`, `box`, `underline`, `arrow`, `line`, `highlight`, `check`, `text`, `keep_existing: true`) to circle, underline, point out, or write concise visual notes directly on screen whenever explaining, answering a screen question, or highlighting targets; use `mouse_sketch` with 4D `light`/`medium`/`heavy` brushwork (`weight` / `pressure`) whenever sketching or drawing on any canvas/whiteboard.",
  "- If you need web search, shell/clipboard, memory/knowledge, diagnostics, or MCP tools not currently listed, call `enable_toolset` once to unlock them.",
  "- Finish with 1 crisp, clear summary sentence (displayed in Halo's panel & on-screen note).",
].join("\n");

/**
 * Resolves the native action speed for pointer/keyboard tools:
 * - Execution Mode (`!isVoiceInteractionMode()`): `"instant"` (0ms warp + fast transient paste)
 * - Voice Mode (`isVoiceInteractionMode()`): user's smooth 120Hz glide speed (`settings().mouseSpeed`)
 */
export function resolveEffectiveActionSpeed(): MouseSpeed {
  return isVoiceInteractionMode() ? settings().mouseSpeed : "instant";
}

const MID_RUN_STEER_CANCEL_RULE =
  "MID-RUN STEERING: If the user changes direction or cancels mid-task (`[用户中途实时修改/调整指令]`), immediately adopt the new instruction, update the plan if needed, and act right away—never refuse or defer until the old step finishes.";

const DIAGNOSTIC_LOG_RULE =
  "DIAGNOSTICS & CONVERSATIONAL FEEDBACK: When the user mentions a bug, glitch, misclick, slowness, unwanted speech, or asks why a recent action failed, call `logs_query` first if helpful to pinpoint the cause, and let them know they can submit feedback directly by telling you (with auto-redacted logs attached). Call `feedback_prepare` immediately whenever they ask to file/report an issue so Halo's standalone floating feedback window pops up right on screen for direct editing and one-click submission. ONLY call `feedback_submit` (with `user_authorized: true`) when the user explicitly authorizes Halo to submit the feedback directly on their behalf (e.g. 「直接帮我提交」「你替我发出去」「提交吧」).";

const BUILT_IN_CAPABILITY_DISCOVERY_RULE = [
  "CONTEXTUAL FEATURE DISCOVERY (when the user hits a matching scenario in voice or chat, casually introduce the relevant built-in Halo capability in at most 1 short natural sentence — NEVER dump feature lists unprompted and NEVER repeat the same tip twice in a session):",
  "- Direct conversational feedback (`feedback_prepare` + `feedback_submit` + `logs_query`): If the user complains about a bug, lag, or UX rough edge, briefly mention they can just tell you right here to pop up the floating feedback box with redacted logs attached (and even authorize you to submit it directly if they want).",
  "- Hands-free voice auto-close (`end_voice_session`): When wrapping up a live voice task or if the user hesitates/asks how to close the call, briefly mention they can simply say「没事了」「先这样」or「拜拜」anytime to end the conversation automatically.",
  "- Mouse-takeover auto-pause & mid-task steering: When resuming after a pause or when the user asks to pause/change direction mid-task, briefly mention they can move the mouse anytime to auto-pause and preserve progress without cursor fights, or speak directly mid-task to redirect/stop.",
  "- On-screen drawing/writing (`annotate_screen`), one-click trajectory replay, long-term memory & local knowledge base: Only mention the one matching capability briefly when the user asks you to point/explain on screen, repeats a routine task, or shares preferences/reference docs they want remembered.",
].join("\n");

/**
 * Builds the KV-cache-stable static prefix and per-turn dynamic tail separately so OpenAI/Gemini
 * prefix caching and Anthropic explicit `cache_control` achieve maximum cache hit rate.
 */
export function buildSystemPromptParts(
  visionEnabled: boolean,
  liveVoiceMode = false,
  userPromptHint = "",
  excludeEchoSessionId?: string | null,
): { staticPrefix: string; dynamicSections: string[] } {
  const memorySection = buildMemoryPromptSection(userPromptHint);
  const knowledgeSection = buildKnowledgePromptSection(userPromptHint);
  const skillsSection = buildSkillsPromptSection();
  const trajectoryHintSection = buildTrajectoryHintForPrompt(userPromptHint, {
    currentApp: lastFrontmostApp,
    excludeSessionId: excludeEchoSessionId,
  });
  const workingEchoSection =
    liveMessages.length === 0
      ? buildWorkingMemoryEchoSection(recentTaskEchoes, Date.now(), excludeEchoSessionId)
      : "";

  const modeDesc =
    "Act directly with macOS mouse/keyboard tools when asked to do something. To point out, explain, sketch, or write notes directly on screen without clicking, use `annotate_screen` (or inline `[POINT:x,y:label]`).";

  const obsHint = liveVoiceMode && visionEnabled
    ? "LIVE VIDEO STREAM ACTIVE (REAL-TIME SCREEN WATCHING — ZERO SCREENSHOTS): You continuously watch the user's live macOS screen stream automatically when the user speaks and after every action or wait. Never try to take manual screenshots; if a slow page, popup, or reply is still loading, call `wait` (1000-4500ms) so Halo watches the live stream until the screen settles and feeds you the fresh frame automatically."
    : visionEnabled
      ? "LIVE VIDEO STREAM ACTIVE: Complete full-screen frames arrive automatically on each turn and after actions/waits; use `wait` if a slow page is still rendering."
      : "Vision is disabled; use keyboard, app, and shell tools.";

  const voiceModeEnabled = isVoiceInteractionMode();
  if (!voiceModeEnabled) {
    // Lean, MiniSkydive-style immutable Message 0 for Execution Mode:
    // Bakes compact session-stable memory directly into `staticPrefix` and leaves `dynamicSections`
    // EMPTY so `messages` stays 100% pure append-only (maximizing Prefix KV-Cache hit rate from Step 2).
    const compactMemory = memorySection.length > 1200
      ? `${memorySection.slice(0, 1180).trimEnd()}\n…`
      : memorySection;
    const liveFarewellNote = liveVoiceMode
      ? "On interruption, immediately adopt the user's new instruction. When the user says goodbye (「没事了」「拜拜」「关闭对话」), call `end_voice_session`."
      : "";
    const execStaticPrefix = [
      "You are Halo, a fast macOS desktop AI agent.",
      EXECUTION_MODE_RULE,
      PURE_MOUSE_KEYBOARD_RULE,
      MID_RUN_STEER_CANCEL_RULE,
      obsHint,
      liveFarewellNote,
      compactMemory,
    ]
      .filter(Boolean)
      .join("\n\n");
    return {
      staticPrefix: execStaticPrefix,
      dynamicSections: [],
    };
  }

  const liveRules = liveVoiceMode
    ? [
        "LIVE VOICE (知行合一): Converse naturally in real-time voice while seeing, drawing/writing on screen, and operating macOS together.",
        "- TALK WHILE ACTING (CRITICAL): NEVER stay silent across all tool-call turns and dump a long summary only at the very end. Whenever you start a visible desktop action, switch phases in a multi-step task, or invoke a slow tool (such as MCP image generation, web search, shell command, or typing), output ONE short, natural, expressive spoken beat (6-18 Chinese chars, e.g. 「好，我先点进输入框打字」「我先帮你生成这张图，稍等几秒」「图好了，我粘贴发过去」) IN THE SAME RESPONSE alongside your tool call(s) so speech plays while the cursor moves or the tool runs. Speak only for what you are doing right now (never pre-narrate future steps in advance), keep tone warm and continuous with what you just said, never read coordinates aloud, skip narrating trivial back-to-back micro-clicks if you just spoke, and keep the final wrap-up to one crisp sentence.",
        "- When drawing/writing on screen with `annotate_screen`, reveal one clear beat at a time so speech and visual motion feel effortless and synchronized.",
        "- INTERRUPTION & FAREWELL: On interruption (`[被用户打断]` / `User interrupted`), immediately drop the cut-off thought and follow the user's new intent. When the user naturally wraps up, says goodbye, or signals they are done (e.g. 「没事了」「先这样」「好了」「拜拜」「关闭对话」「退下」), say a brief warm farewell and call `end_voice_session` in the same turn so the voice call closes automatically.",
        "- Advance multi-step plans smoothly until visibly completed; never give manual click instructions when you can act directly.",
        SPOKEN_OUTPUT_NOTE,
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  const staticPrefix = [
    "You are Halo, a macOS personal desktop assistant.",
    skillsSection,
    modeDesc,
    liveVoiceMode ? "" : CONCISE_FINAL_REPLY_RULE,
    AGENT_RESEARCH_TOOLS_RULE,
    SCREEN_DRAW_WRITE_RULE,
    CANVAS_SKETCHING_RULE,
    DIAGNOSTIC_LOG_RULE,
    BUILT_IN_CAPABILITY_DISCOVERY_RULE,
    PURE_MOUSE_KEYBOARD_RULE,
    MID_RUN_STEER_CANCEL_RULE,
    LONG_TASK_DISCIPLINE_RULE,
    obsHint,
    "Optionally pass a short 2-6 char `label` on `mouse_click` / `mouse_move`.",
    liveRules,
  ]
    .filter(Boolean)
    .join("\n\n");

  const dynamicSections = [
    memorySection,
    knowledgeSection,
    trajectoryHintSection,
    workingEchoSection,
  ].filter(Boolean);

  return { staticPrefix, dynamicSections };
}

function buildSystemPrompt(
  visionEnabled: boolean,
  liveVoiceMode = false,
  userPromptHint = "",
  excludeEchoSessionId?: string | null,
): string {
  const { staticPrefix, dynamicSections } = buildSystemPromptParts(
    visionEnabled,
    liveVoiceMode,
    userPromptHint,
    excludeEchoSessionId,
  );
  return dynamicSections.length > 0
    ? `${staticPrefix}\n\n${dynamicSections.join("\n\n")}`
    : staticPrefix;
}

function cursorHintForTool(name: string, args: Record<string, unknown>): string | null {
  switch (name) {
    case "update_plan":
      return buildPlanProgressLabel("规划步骤…");
    case "web_search":
      return "搜索网页中…";
    case "web_fetch":
      return "读取网页中…";
    case "load_skill":
      return "加载技能中…";
    case "memory_save":
    case "memory_update_profile":
      return "记录记忆中…";
    case "memory_search":
      return "检索记忆中…";
    case "memory_forget":
      return "整理记忆中…";
    case "kb_search":
    case "kb_read":
      return "查阅知识库…";
    case "kb_save":
      return "沉淀知识中…";
    case "capture_screen":
      return realtimeLiveActive() ? "同步画面…" : "观察屏幕…";
    case "keyboard_type":
    case "keyboard_hotkey":
      // Native Rust `keyboard_type` / `keyboard_hotkey` drives live typing caret & keycap visuals directly
      return null;
    case "run_shell":
      return "执行命令…";
    case "run_applescript":
      return "执行脚本…";
    case "open_app": {
      const appName = String(args.name ?? "").trim();
      return appName ? `打开 ${appName}` : "打开应用…";
    }
    case "open_url":
      return "打开链接…";
    case "open_path":
      return "打开文件…";
    case "annotate_screen":
      return "屏幕标注…";
    case "mouse_sketch": {
      const lbl = String(args.label ?? "").trim();
      return lbl ? `${lbl}…` : "画板勾勒…";
    }
    case "clipboard_read":
      return "读取剪贴板…";
    case "clipboard_write":
      return "写入剪贴板…";
    case "logs_query":
      return "查询诊断日志…";
    case "feedback_prepare":
      return "弹出问题反馈…";
    case "feedback_submit":
      return "代为提交反馈…";
    case "wait":
      return "等待中…";
    case "wait_for_speech":
      return "等待播报完成…";
    case "end_voice_session":
      return "结束实时对话…";
    default:
      if (isMcpToolName(name)) {
        const parts = name.split("__");
        const rawTool = parts[parts.length - 1] ?? "";
        return rawTool ? `MCP · ${rawTool.slice(0, 14)}` : "调用 MCP…";
      }
      return null;
  }
}

function normalizePlanSteps(raw: unknown): TaskPlanStep[] {
  if (!Array.isArray(raw)) return [];
  const validStatuses = new Set<PlanStepStatus>(["pending", "in_progress", "done", "skipped"]);
  const out: TaskPlanStep[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const title = String(obj.title ?? "").trim().slice(0, 60);
    if (!title) continue;
    const rawStatus = String(obj.status ?? "pending").trim() as PlanStepStatus;
    const status: PlanStepStatus = validStatuses.has(rawStatus) ? rawStatus : "pending";
    out.push({ title, status });
    if (out.length >= 12) break;
  }
  return out;
}

export interface GuiActionTraceMeta {
  tool: string;
  label?: string;
  requestedSpace?: string;
  rawCoords?: [number, number];
  resolvedCoords?: [number, number];
  axSnapped?: boolean;
  axSnapDeltaPx?: number;
  axSnapTitle?: string;
  windowApp?: string;
  windowWasInactive?: boolean;
  activatedBeforeClick?: boolean;
  haloOccluded?: boolean;
  hitRole?: string;
  hitTitle?: string;
  hitValue?: string;
  hitSelected?: boolean;
  actionMs?: number;
}

export interface GuiTraceEntry extends GuiActionTraceMeta {
  ts: string;
  mode: "live" | "control";
  turnId: number;
  step: number;
  ok: boolean;
  frontmostBefore?: string;
  frontmostAfter?: string;
  frameSource?: string;
  frameAgeMs?: number;
  captureMs?: number;
  frameHash?: string;
  screenChanged?: boolean;
  roiChanged?: boolean;
}

export function buildGuiTraceEntry(input: Omit<GuiTraceEntry, "ts">): GuiTraceEntry {
  return {
    ts: new Date().toISOString(),
    ...input,
  };
}

function recordGuiTraceAsync(
  entry: GuiTraceEntry,
  ctx?: { sessionId?: string; runId?: string; turnId?: string },
): void {
  try {
    const changed = Boolean(entry.screenChanged || entry.roiChanged);
    logEvent({
      level: !entry.ok ? "error" : entry.haloOccluded || !changed ? "warn" : "info",
      module: "gui",
      event: "gui.action",
      sessionId: ctx?.sessionId,
      runId: ctx?.runId,
      turnId: ctx?.turnId,
      step: entry.step,
      mode: entry.mode === "live" ? "realtime" : "control",
      ok: entry.ok,
      durationMs: entry.actionMs,
      msg: `${entry.tool}${entry.label ? ` (${entry.label})` : ""}${entry.windowApp ? ` @ ${entry.windowApp}` : ""} · screenChanged=${Boolean(entry.screenChanged)}`,
      data: {
        tool: entry.tool,
        ...(entry.label ? { label: entry.label } : {}),
        ...(entry.requestedSpace ? { requestedSpace: entry.requestedSpace } : {}),
        ...(entry.rawCoords ? { rawCoords: entry.rawCoords } : {}),
        ...(entry.resolvedCoords ? { resolvedCoords: entry.resolvedCoords } : {}),
        ...(entry.axSnapped ? { axSnapped: true, axSnapDeltaPx: entry.axSnapDeltaPx, axSnapTitle: entry.axSnapTitle } : {}),
        ...(entry.windowApp ? { windowApp: entry.windowApp } : {}),
        ...(entry.windowWasInactive ? { windowWasInactive: true } : {}),
        ...(entry.activatedBeforeClick ? { activatedBeforeClick: true } : {}),
        ...(entry.haloOccluded ? { haloOccluded: true } : {}),
        ...(entry.hitRole ? { hitRole: entry.hitRole } : {}),
        ...(entry.hitTitle ? { hitTitle: entry.hitTitle } : {}),
        ...(entry.hitValue ? { hitValue: entry.hitValue } : {}),
        ...(typeof entry.hitSelected === "boolean" ? { hitSelected: entry.hitSelected } : {}),
        ...(entry.frontmostBefore ? { frontmostBefore: entry.frontmostBefore } : {}),
        ...(entry.frontmostAfter ? { frontmostAfter: entry.frontmostAfter } : {}),
        ...(entry.frameSource ? { frameSource: entry.frameSource } : {}),
        ...(typeof entry.frameAgeMs === "number" ? { frameAgeMs: entry.frameAgeMs } : {}),
        ...(typeof entry.captureMs === "number" ? { captureMs: entry.captureMs } : {}),
        ...(entry.frameHash ? { frameHash: entry.frameHash } : {}),
        ...(typeof entry.screenChanged === "boolean" ? { screenChanged: entry.screenChanged } : {}),
        ...(typeof entry.roiChanged === "boolean" ? { roiChanged: entry.roiChanged } : {}),
      },
    });
  } catch {
    // Non-fatal in test/headless environments
  }
}

interface ToolExecOutcome {
  content: string;
  images?: ImageAttachment[];
  ok: boolean;
  summary: string;
  recordedStep?: Omit<RecordedStep, "id" | "timestamp">;
  annotatedTarget?: {
    x: number;
    y: number;
    width: number;
    height: number;
    label: string;
    style?: Exclude<ScreenAnnotationStyle, "auto">;
  };
  spokenText?: string;
  guiTrace?: GuiActionTraceMeta;
}

let activeUnlockedToolGroups: Set<ExecutionToolsetGroup> | null = null;
let activeToolsetChangedFlag = false;

const VALID_EXECUTION_TOOLSET_GROUPS: ReadonlyArray<ExecutionToolsetGroup> = [
  "web",
  "shell",
  "drawing",
  "memory",
  "diagnostics",
  "mcp",
];

function unlockExecutionToolGroups(rawGroups: unknown): ExecutionToolsetGroup[] {
  const arr = Array.isArray(rawGroups) ? rawGroups : typeof rawGroups === "string" ? [rawGroups] : [];
  const added: ExecutionToolsetGroup[] = [];
  for (const raw of arr) {
    const g = String(raw ?? "").trim().toLowerCase();
    if (g === "all") {
      for (const item of VALID_EXECUTION_TOOLSET_GROUPS) {
        activeUnlockedToolGroups?.add(item);
        added.push(item);
      }
    } else if ((VALID_EXECUTION_TOOLSET_GROUPS as readonly string[]).includes(g)) {
      const typed = g as ExecutionToolsetGroup;
      activeUnlockedToolGroups?.add(typed);
      added.push(typed);
    }
  }
  if (added.length > 0) {
    activeToolsetChangedFlag = true;
  }
  return [...new Set(added)];
}

async function executeTool(
  name: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
  opts?: { skipCursorHint?: boolean },
): Promise<ToolExecOutcome> {
  const startedAt = Date.now();
  try {
    const outcome = await executeToolBody(name, args, signalRef, opts);
    if (name !== "logs_query") {
      logEvent({
        level: outcome.ok ? "info" : "warn",
        module: "tool",
        event: "tool.exec",
        ok: outcome.ok,
        durationMs: Date.now() - startedAt,
        msg: `${name}: ${outcome.summary}`,
        data: {
          tool: name,
          isMcp: isMcpToolName(name),
          argsSummary: summarizeToolArgsForLog(name, args),
          resultSummary: outcome.summary.slice(0, 160),
          ...(outcome.ok ? {} : { errorPreview: outcome.content.slice(0, 240) }),
        },
      });
    }
    return outcome;
  } catch (err) {
    const isHumanTakeover = err instanceof Error && err.message === "__HUMAN_TAKEOVER__";
    logEvent({
      level: isHumanTakeover ? "warn" : "error",
      module: "tool",
      event: isHumanTakeover ? "tool.human_takeover" : "tool.error",
      ok: false,
      durationMs: Date.now() - startedAt,
      msg: isHumanTakeover ? `${name}: paused by human mouse takeover` : `${name} threw an error`,
      data: {
        tool: name,
        isMcp: isMcpToolName(name),
        argsSummary: summarizeToolArgsForLog(name, args),
      },
      ...(isHumanTakeover ? {} : { error: err }),
    });
    throw err;
  }
}

const HUMAN_TAKEOVER_THRESHOLD_PX = 180;
const HUMAN_TAKEOVER_INSTANT_SWEEP_PX = 320;
const HUMAN_TAKEOVER_WATCH_INTERVAL_MS = 200;
const HUMAN_TAKEOVER_CONFIRM_POLLS = 2;

export function shouldConfirmHumanTakeover(
  sample: {
    moved?: boolean;
    distance?: number;
    physicalEventVerified?: boolean;
    physicalMoveEvents?: number;
    physicalDragOrClick?: boolean;
  } | null,
  prevStreak: number,
): { confirm: boolean; nextStreak: number; reason?: "drag_or_click" | "large_sweep" | "sustained_move" } {
  if (!sample?.moved) {
    return { confirm: false, nextStreak: 0 };
  }
  const dist = typeof sample.distance === "number" ? sample.distance : 0;
  const moveEvents = typeof sample.physicalMoveEvents === "number" ? sample.physicalMoveEvents : 0;
  if (sample.physicalDragOrClick) {
    return { confirm: true, nextStreak: HUMAN_TAKEOVER_CONFIRM_POLLS, reason: "drag_or_click" };
  }
  if (
    dist >= HUMAN_TAKEOVER_INSTANT_SWEEP_PX &&
    (sample.physicalEventVerified !== true || moveEvents >= 6)
  ) {
    return { confirm: true, nextStreak: HUMAN_TAKEOVER_CONFIRM_POLLS, reason: "large_sweep" };
  }
  const nextStreak = prevStreak + 1;
  if (nextStreak >= HUMAN_TAKEOVER_CONFIRM_POLLS) {
    return { confirm: true, nextStreak, reason: "sustained_move" };
  }
  return { confirm: false, nextStreak };
}
export interface ParsedSketchPoint {
  x: number;
  y: number;
  pauseMs?: number;
  pressure?: number;
}

export interface ParsedSketchStroke {
  points: ParsedSketchPoint[];
  weight?: BrushWeight;
}

function normalizeBrushWeight(raw: unknown): BrushWeight | undefined {
  if (typeof raw !== "string") return undefined;
  const low = raw.trim().toLowerCase();
  if (low === "light" || low === "soft" || low === "thin") return "light";
  if (low === "heavy" || low === "bold" || low === "strong" || low === "thick") return "heavy";
  if (low === "medium" || low === "normal") return "medium";
  return undefined;
}

/**
 * Parses a single stroke's waypoint list from either structured objects (`[{x, y, pause_ms?, pressure?}]`)
 * or shorthand coordinate pairs (`[[x, y], ...]`).
 */
export function parseSketchPointsList(raw: unknown): ParsedSketchPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedSketchPoint[] = [];
  for (const item of raw) {
    if (out.length >= 48) break;
    if (Array.isArray(item) && item.length >= 2) {
      const x = Number(item[0]);
      const y = Number(item[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        const pauseRaw = item.length >= 3 ? Number(item[2]) : NaN;
        const pauseMs =
          Number.isFinite(pauseRaw) && pauseRaw > 0
            ? Math.min(600, Math.round(pauseRaw))
            : undefined;
        out.push(pauseMs ? { x, y, pauseMs } : { x, y });
      }
      continue;
    }
    if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const x = Number(obj.x);
      const y = Number(obj.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        const pauseRaw = Number(obj.pause_ms ?? obj.pauseMs);
        const pauseMs =
          Number.isFinite(pauseRaw) && pauseRaw > 0
            ? Math.min(600, Math.round(pauseRaw))
            : undefined;
        const pressureRaw = Number(obj.pressure ?? obj.force);
        const pressure =
          Number.isFinite(pressureRaw) && pressureRaw > 0
            ? Math.max(0.08, Math.min(1.0, pressureRaw))
            : undefined;
        out.push({
          x,
          y,
          ...(pauseMs ? { pauseMs } : {}),
          ...(pressure !== undefined ? { pressure } : {}),
        });
      }
    }
  }
  return out;
}

/**
 * Parses `mouse_sketch.strokes` supporting both `{ points: [{x, y, pause_ms?, pressure?}], weight? }`
 * objects and raw nested point arrays, returning per-stroke metadata.
 */
export function parseSketchStrokesDetailedArg(raw: unknown): ParsedSketchStroke[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedSketchStroke[] = [];
  for (const entry of raw) {
    if (out.length >= 12) break;
    let pts: ParsedSketchPoint[] = [];
    let weight: BrushWeight | undefined;
    if (Array.isArray(entry)) {
      pts = parseSketchPointsList(entry);
    } else if (entry && typeof entry === "object") {
      const obj = entry as Record<string, unknown>;
      pts = parseSketchPointsList(obj.points ?? obj.path ?? obj.waypoints);
      weight = normalizeBrushWeight(obj.weight ?? obj.brush_weight);
    }
    if (pts.length > 0) {
      out.push(weight ? { points: pts, weight } : { points: pts });
    }
  }
  return out;
}

/**
 * Backwards-compatible point-array view over `parseSketchStrokesDetailedArg`.
 */
export function parseSketchStrokesArg(raw: unknown): ParsedSketchPoint[][] {
  return parseSketchStrokesDetailedArg(raw).map((s) => s.points);
}

/** Ref-counter for active `annotate_screen` / `mouse_sketch` strokes so JS takeover pollers never falsely interrupt drawing. */
let activeAnnotateScreenDepth = 0;
let lastAnnotateScreenAt = 0;
const HUMAN_TAKEOVER_GUARDED_TOOLS = new Set([
  "mouse_move",
  "mouse_click",
  "mouse_drag",
  "mouse_sketch",
  "mouse_scroll",
  "keyboard_type",
  "keyboard_hotkey",
  "screen_sweep_sample",
  "open_app",
]);

const VOICE_RESUME_PAUSED_RE =
  /^(?:好了|行了|搞定了|我弄完了|回完了|发完了|可以了|嗯|那|现在)?[\s，,。.]*(?:继续|继续吧|继续做|继续执行|接着|接着做|接着来|接着执行|恢复|恢复任务|恢复执行|往下做|continue|resume)(?:吧|啊|呀|哈|呗)?[\s，,。.!！]*$/i;

async function executeToolBody(
  name: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
  opts?: { skipCursorHint?: boolean },
): Promise<ToolExecOutcome> {
  const s = settings();

  if (s.mouseTakeoverGuard && HUMAN_TAKEOVER_GUARDED_TOOLS.has(name)) {
    const takeover = await Native.checkHumanTakeover(HUMAN_TAKEOVER_THRESHOLD_PX).catch(() => null);
    if (takeover?.moved) {
      logEvent({
        level: "debug",
        module: "tool",
        event: "tool.human_takeover_probe",
        ok: false,
        msg: `Pre-tool mouse takeover detected before ${name}`,
        data: {
          tool: name,
          thresholdPx: HUMAN_TAKEOVER_THRESHOLD_PX,
          distance: Math.round(takeover.distance ?? 0),
          cursorX: Math.round(takeover.cursorX ?? 0),
          cursorY: Math.round(takeover.cursorY ?? 0),
          physicalEventVerified: Boolean(takeover.physicalEventVerified),
          physicalMoveEvents: takeover.physicalMoveEvents ?? 0,
          physicalDragOrClick: Boolean(takeover.physicalDragOrClick),
        },
      });
      controlInputGuard.invalidate("human_takeover");
      void Native.cancelActiveExecution().catch(() => undefined);
      throw new Error("__HUMAN_TAKEOVER__");
    }
  }

  // Explicit wait_for_speech pacing gate when requested by any interactive/visual tool call
  if (
    args.wait_for_speech === true &&
    (name.startsWith("mouse_") ||
      name === "screen_sweep_sample" ||
      name === "annotate_screen" ||
      name === "open_app" ||
      name === "keyboard_hotkey")
  ) {
    if (realtimeLiveActive()) {
      await waitForLocalSpeechIdle(180_000, signalRef, { minGraceMs: 120, settleQuietMs: 240 });
    } else if (outcomeSpeaking() || isLocalSpeechBusy()) {
      await waitForStandaloneSpeechIdle(180_000, signalRef);
    }
    if (signalRef?.aborted) {
      throw new Error("Aborted");
    }
  }

  const cursorHint = cursorHintForTool(name, args);
  if (cursorHint && !opts?.skipCursorHint) {
    setCursorStatus(cursorHint);
    if (realtimeLiveActive()) {
      realtimeLiveStatus.set(cursorHint);
    }
  }

  switch (name) {
    case "enable_toolset": {
      const unlocked = unlockExecutionToolGroups(args.groups);
      return {
        ok: unlocked.length > 0,
        summary: unlocked.length > 0 ? `已展开工具组: ${unlocked.join(", ")}` : "未指定有效工具组",
        content: JSON.stringify({
          ok: unlocked.length > 0,
          unlockedGroups: unlocked,
          hint: "Requested tools are now enabled and available on your very next step.",
        }),
      };
    }

    case "update_plan": {
      const steps = normalizePlanSteps(args.steps);
      if (steps.length === 0) {
        return {
          ok: false,
          summary: "计划步骤为空",
          content: JSON.stringify({ error: "steps array must contain at least 1 step with title and status" }),
        };
      }
      liveTaskPlan.set(steps);
      const doneCount = steps.filter((st) => st.status === "done" || st.status === "skipped").length;
      const activeStep = steps.find((st) => st.status === "in_progress");
      const progressText = activeStep
        ? `规划 (${doneCount}/${steps.length}) · ${activeStep.title}`
        : `规划完成 (${doneCount}/${steps.length})`;
      setCursorStatus(buildPlanProgressLabel(progressText));
      return {
        ok: true,
        summary: progressText,
        content: JSON.stringify({ ok: true, stepCount: steps.length, completed: doneCount }),
      };
    }

    case "web_search": {
      const query = String(args.query ?? "").trim();
      const maxResults = typeof args.max_results === "number" ? args.max_results : 6;
      const res = await webSearch(query, maxResults, signalRef);
      const summary = res.ok
        ? `搜索网页 "${query.slice(0, 22)}${query.length > 22 ? "…" : ""}" (${res.results.length} 条)`
        : `搜索失败: ${res.error || query}`;
      return {
        ok: res.ok,
        summary,
        content: JSON.stringify(res),
      };
    }

    case "web_fetch": {
      const url = String(args.url ?? "").trim();
      const maxChars = typeof args.max_chars === "number" ? args.max_chars : 8000;
      const res = await webFetch(url, maxChars, signalRef);
      const summary = res.ok
        ? `读取网页 ${res.title ? res.title.slice(0, 24) : url.slice(0, 28)}`
        : `读取网页失败: ${res.error || url.slice(0, 28)}`;
      return {
        ok: res.ok,
        summary,
        content: JSON.stringify(res),
      };
    }

    case "load_skill": {
      if (!settings().skillsEnabled) {
        return {
          ok: false,
          summary: "技能功能已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            error: "Skills are disabled in Agent Settings.",
          }),
        };
      }
      const skillName = String(args.name ?? "").trim();
      const relativeFile =
        typeof args.relative_file === "string" ? args.relative_file.trim() : undefined;
      const res = await loadSkillByName(skillName, relativeFile);
      return {
        ok: res.ok,
        summary: res.ok
          ? `加载技能 ${res.skillName || skillName}`
          : `加载技能失败: ${skillName}`,
        content: JSON.stringify(res),
      };
    }

    case "memory_save": {
      if (!settings().memoryEnabled) {
        return {
          ok: false,
          summary: "记忆功能已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            error: "Memory is disabled in Agent Settings.",
          }),
        };
      }
      const content = String(args.content ?? "").trim();
      const category = (typeof args.category === "string" ? args.category : "fact") as MemoryCategory;
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : [];
      const importance = typeof args.importance === "number" ? args.importance : 4;
      const res = await saveMemory({
        content,
        category,
        tags,
        importance,
        source: "explicit",
      });
      return {
        ok: true,
        summary: `${res.action === "updated" ? "更新记忆" : "记住"}: ${content.slice(0, 22)}${content.length > 22 ? "…" : ""}`,
        content: JSON.stringify({ ok: true, action: res.action, id: res.item.id }),
      };
    }

    case "memory_search": {
      if (!settings().memoryEnabled) {
        return {
          ok: false,
          summary: "记忆功能已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            count: 0,
            memories: [],
            error: "Memory is disabled in Agent Settings.",
          }),
        };
      }
      const query = String(args.query ?? "").trim();
      const category = typeof args.category === "string" ? (args.category as MemoryCategory) : undefined;
      const limit = typeof args.limit === "number" ? args.limit : 6;
      const hits = searchMemories(query, { category, limit });
      return {
        ok: true,
        summary: `检索记忆 (${hits.length} 条)`,
        content: JSON.stringify({
          ok: true,
          count: hits.length,
          memories: hits.map((m) => ({
            id: m.id,
            category: m.category,
            content: m.content,
            tags: m.tags,
            importance: m.importance,
            updatedAt: new Date(m.updatedAt).toISOString().slice(0, 10),
          })),
        }),
      };
    }

    case "memory_forget": {
      if (!settings().memoryEnabled) {
        return {
          ok: false,
          summary: "记忆功能已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            error: "Memory is disabled in Agent Settings.",
          }),
        };
      }
      const target = String(args.query_or_id ?? "").trim();
      const res = await forgetMemory(target);
      return {
        ok: true,
        summary: res.removedCount > 0 ? `遗忘 ${res.removedCount} 条记忆` : "未找到匹配记忆",
        content: JSON.stringify({ ok: true, ...res }),
      };
    }

    case "memory_update_profile": {
      if (!settings().memoryEnabled) {
        return {
          ok: false,
          summary: "记忆功能已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            error: "Memory is disabled in Agent Settings.",
          }),
        };
      }
      const patch: Record<string, string> = {};
      if (typeof args.preferred_name === "string" && args.preferred_name.trim()) {
        patch.preferredName = args.preferred_name.trim();
      }
      if (typeof args.role === "string" && args.role.trim()) {
        patch.role = args.role.trim();
      }
      if (typeof args.preferences === "string" && args.preferences.trim()) {
        patch.preferences = args.preferences.trim();
      }
      if (typeof args.current_focus === "string" && args.current_focus.trim()) {
        patch.currentFocus = args.current_focus.trim();
      }
      if (typeof args.boundaries === "string" && args.boundaries.trim()) {
        patch.boundaries = args.boundaries.trim();
      }
      const updated = await updateMemoryProfile(patch);
      return {
        ok: true,
        summary: patch.preferredName ? `记住称呼「${patch.preferredName}」` : "更新个人画像",
        content: JSON.stringify({ ok: true, profile: updated }),
      };
    }

    case "kb_search": {
      if (!settings().knowledgeEnabled) {
        return {
          ok: false,
          summary: "知识库已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            count: 0,
            notes: [],
            error: "Personal Knowledge Base is disabled in Agent Settings.",
          }),
        };
      }
      const query = String(args.query ?? "").trim();
      const limit = typeof args.limit === "number" ? args.limit : 6;
      const hits = searchKnowledge(query, { limit });
      return {
        ok: true,
        summary: `检索知识库 (${hits.length} 篇)`,
        content: JSON.stringify({
          ok: true,
          count: hits.length,
          notes: hits.map((n) => ({
            slug: n.slug,
            title: n.title,
            summary: n.summary,
            tags: n.tags,
            origin: n.origin,
            filePath: n.filePath,
            updatedAt: new Date(n.updatedAt).toISOString().slice(0, 10),
          })),
        }),
      };
    }

    case "kb_read": {
      if (!settings().knowledgeEnabled) {
        return {
          ok: false,
          summary: "知识库已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            content: "",
            error: "Personal Knowledge Base is disabled in Agent Settings.",
          }),
        };
      }
      const slugOrPath = String(args.slug_or_path ?? "").trim();
      const res = await readKnowledgeNote(slugOrPath);
      return {
        ok: res.ok,
        summary: res.ok
          ? `读取笔记「${res.meta?.title || slugOrPath}」`
          : `未找到笔记: ${slugOrPath.slice(0, 24)}`,
        content: JSON.stringify(res),
      };
    }

    case "kb_save": {
      if (!settings().knowledgeEnabled) {
        return {
          ok: false,
          summary: "知识库已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            error: "Personal Knowledge Base is disabled in Agent Settings.",
          }),
        };
      }
      const title = String(args.title ?? "").trim();
      const content = String(args.content ?? "").trim();
      const summary = typeof args.summary === "string" ? args.summary.trim() : undefined;
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : [];
      const source = typeof args.source === "string" ? args.source.trim() : undefined;
      const mode = args.mode === "replace" ? "replace" : "merge";
      const res = await saveKnowledgeNote({ title, content, summary, tags, source, mode });
      return {
        ok: true,
        summary: `${res.action === "merged" ? "更新" : "存入"}知识库「${res.meta.title.slice(0, 18)}」`,
        content: JSON.stringify({ ok: true, action: res.action, slug: res.meta.slug, path: res.meta.filePath }),
      };
    }

    case "capture_screen": {
      const { preset } = getControlProvider();
      const cap: ScreenCaptureResult = await Native.captureScreen(1920, true, {
        useStreamCache: true,
        quality: 0.84,
        aspectAlign: preset.protocol === "anthropic",
        maxFrameAgeMs: 600,
      });
      lastCaptureMeta = {
        imageWidth: cap.imageWidth,
        imageHeight: cap.imageHeight,
        logicalOriginX: cap.logicalOriginX ?? 0,
        logicalOriginY: cap.logicalOriginY ?? 0,
        logicalWidth: cap.logicalWidth,
        logicalHeight: cap.logicalHeight,
      };
      lastCaptureScreens = Array.isArray(cap.screens) ? cap.screens : [];
      lastCompositeLayout = null;
      if (cap.frontmostApp) lastFrontmostApp = cap.frontmostApp;
      if (Number.isFinite(cap.cursorX) && Number.isFinite(cap.cursorY)) {
        lastCursorPos = { x: cap.cursorX, y: cap.cursorY };
      }
      const multiImages: ImageAttachment[] =
        lastCaptureScreens.length > 0
          ? lastCaptureScreens.map((sc) => ({
              base64: sc.base64,
              mimeType: sc.mimeType,
              label: sc.label,
            }))
          : [{ base64: cap.base64, mimeType: cap.mimeType }];
      const totalDisplays = Math.max(1, lastCaptureScreens.length);
      const screenSuffix = totalDisplays > 1 ? ` · ${totalDisplays} 屏` : "";
      const label = `预览 ${cap.frontmostApp || "桌面"}${cap.frontmostWindow ? ` · ${cap.frontmostWindow.slice(0, 18)}` : ""}${screenSuffix}`;
      const appHint = getAppAwareMemoryHintForApp(cap.frontmostApp || lastFrontmostApp);
      const protectedNotice = formatProtectedWindowsNotice(cap.protectedWindows);
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({
          coordinateSpace: "normalized",
          imageWidth: cap.imageWidth,
          imageHeight: cap.imageHeight,
          logicalWidth: cap.logicalWidth,
          logicalHeight: cap.logicalHeight,
          frameSource: cap.frameSource || "scstream_live",
          frameAgeMs: cap.frameAgeMs ?? 0,
          screenCount: totalDisplays,
          ...(appHint ? { appExperience: appHint } : {}),
          ...(protectedNotice ? { protectedWindowNotice: protectedNotice } : {}),
          ...(Array.isArray(cap.protectedWindows) && cap.protectedWindows.length > 0
            ? { protectedWindows: cap.protectedWindows }
            : {}),
          screens: lastCaptureScreens.map((sc) => ({
            screen: sc.screenIndex,
            isCursorScreen: sc.isCursorScreen,
            imageWidth: sc.imageWidth,
            imageHeight: sc.imageHeight,
            logicalWidth: Math.round(sc.logicalWidth),
            logicalHeight: Math.round(sc.logicalHeight),
          })),
          cursorX: Math.round(cap.cursorX),
          cursorY: Math.round(cap.cursorY),
          frontmostApp: cap.frontmostApp,
          frontmostWindow: cap.frontmostWindow,
        }),
        images: multiImages,
      };
    }

    case "mouse_move": {
      const x = Number(args.x ?? 0);
      const y = Number(args.y ?? 0);
      const target = resolveTargetCoords({
        x,
        y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
      const cursorLabel = rawLabel || "移动中…";
      const useLogical = target.coordinateSpace !== "image";
      const spatialToken = beginSpatialCursorAction(cursorLabel);
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action: "move",
          x: target.coordinateSpace === "image" ? x : target.logicalX,
          y: target.coordinateSpace === "image" ? y : target.logicalY,
          coordinateSpace: useLogical ? "logical" : "image",
          imageWidth: !useLogical ? target.screenMeta?.imageWidth : undefined,
          imageHeight: !useLogical ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: !useLogical ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: !useLogical ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: !useLogical ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: !useLogical ? target.screenMeta?.logicalHeight : undefined,
          label: cursorLabel,
          speed: resolveEffectiveActionSpeed(),
          skipAxProbe: true,
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      const stepLabel = rawLabel
        ? `${rawLabel} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`
        : `移动至 (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`;
      return {
        ok: res.ok,
        summary: res.ok ? stepLabel : "已取消移动",
        content: JSON.stringify(res),
        recordedStep: res.ok
          ? {
              kind: "move",
              label: rawLabel || "移动鼠标",
              tool: "mouse_move",
              args: { label: rawLabel || undefined },
              logicalX: Math.round(res.logicalX),
              logicalY: Math.round(res.logicalY),
              app: lastFrontmostApp || undefined,
            }
          : undefined,
      };
    }

    case "mouse_click": {
      const x = Number(args.x ?? 0);
      const y = Number(args.y ?? 0);
      const target = resolveTargetCoords({
        x,
        y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const button = args.button === "right" ? "right" : args.button === "middle" ? "middle" : "left";
      const clicks = Number(args.clicks ?? 1);
      const modifiers = Array.isArray(args.modifiers)
        ? args.modifiers.map((m) => String(m).trim().toLowerCase()).filter(Boolean)
        : undefined;
      const action =
        button === "right"
          ? "right_click"
          : button === "middle"
            ? "middle_click"
            : clicks >= 3
              ? "triple_click"
              : clicks === 2
                ? "double_click"
                : "click";
      const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
      const modPrefix = modifiers && modifiers.length > 0 ? `${modifiers.join("+")}+` : "";
      const cursorLabel =
        rawLabel ||
        (button === "right"
          ? "右键"
          : button === "middle"
            ? "中键"
            : clicks === 2
              ? "双击"
              : `${modPrefix}点击`);

      const useLogical = target.coordinateSpace !== "image";
      const spatialToken = beginSpatialCursorAction(cursorLabel);
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action,
          x: target.coordinateSpace === "image" ? x : target.logicalX,
          y: target.coordinateSpace === "image" ? y : target.logicalY,
          coordinateSpace: useLogical ? "logical" : "image",
          imageWidth: !useLogical ? target.screenMeta?.imageWidth : undefined,
          imageHeight: !useLogical ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: !useLogical ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: !useLogical ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: !useLogical ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: !useLogical ? target.screenMeta?.logicalHeight : undefined,
          label: cursorLabel,
          modifiers: modifiers && modifiers.length > 0 ? modifiers : undefined,
          speed: resolveEffectiveActionSpeed(),
          skipAxProbe: true,
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      const stepLabel = rawLabel
        ? `${rawLabel} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`
        : `${action} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`;
      return {
        ok: res.ok,
        summary: res.ok ? stepLabel : "已取消点击",
        content: JSON.stringify(res),
        guiTrace: {
          tool: "mouse_click",
          label: rawLabel || undefined,
          requestedSpace:
            typeof args.coordinate_space === "string" ? args.coordinate_space : "(default)",
          rawCoords: [x, y],
          resolvedCoords: [Math.round(res.logicalX), Math.round(res.logicalY)],
          windowApp: res.windowApp,
          actionMs: res.actionMs,
        },
        recordedStep: res.ok
          ? {
              kind: "click",
              label:
                rawLabel ||
                (button === "right"
                  ? "右键点击"
                  : button === "middle"
                    ? "中键点击"
                    : clicks === 2
                      ? "双击"
                      : clicks >= 3
                        ? "三击"
                        : `${modPrefix}点击`),
              tool: "mouse_click",
              args: { button, clicks, modifiers, label: rawLabel || undefined },
              logicalX: Math.round(res.logicalX),
              logicalY: Math.round(res.logicalY),
              app: res.windowApp || lastFrontmostApp || undefined,
            }
          : undefined,
      };
    }

    case "mouse_drag": {
      const fx = Number(args.from_x ?? 0);
      const fy = Number(args.from_y ?? 0);
      const tx = Number(args.to_x ?? 0);
      const ty = Number(args.to_y ?? 0);
      const dragButton = args.button === "right" ? "right" : "left";
      const modifiers = Array.isArray(args.modifiers)
        ? args.modifiers.map((m) => String(m).trim().toLowerCase()).filter(Boolean)
        : undefined;
      const target = resolveTargetCoords({
        x: fx,
        y: fy,
        x2: tx,
        y2: ty,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      // If caller provided curved intermediate waypoints on `mouse_drag`, route smoothly through curved path engine
      const rawDragWaypoints = parseSketchPointsList(args.points);
      let curvedStrokes: Array<Array<{ x: number; y: number; pauseMs?: number }>> | undefined;
      if (rawDragWaypoints.length > 0) {
        const merged = [
          { x: fx, y: fy },
          ...rawDragWaypoints,
          { x: tx, y: ty },
        ];
        curvedStrokes = [
          merged.map((pt) => {
            const resolvedPt = resolveTargetCoords({
              x: pt.x,
              y: pt.y,
              coordinateSpace: args.coordinate_space,
              screen: args.screen,
            });
            return {
              x: resolvedPt.coordinateSpace === "image" ? pt.x : resolvedPt.logicalX,
              y: resolvedPt.coordinateSpace === "image" ? pt.y : resolvedPt.logicalY,
              ...(pt.pauseMs ? { pauseMs: pt.pauseMs } : {}),
            };
          }),
        ];
      }
      const dragLabel = dragButton === "right" ? "右键拖拽" : "拖拽";
      const spatialToken = beginSpatialCursorAction(dragLabel);
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action: dragButton === "right" ? "right_drag" : "drag",
          x: target.coordinateSpace === "image" ? fx : target.logicalX,
          y: target.coordinateSpace === "image" ? fy : target.logicalY,
          x2: target.coordinateSpace === "image" ? tx : (target.logicalX2 ?? tx),
          y2: target.coordinateSpace === "image" ? ty : (target.logicalY2 ?? ty),
          strokes: curvedStrokes,
          sketchStyle: curvedStrokes ? "precise" : undefined,
          sketchPace: curvedStrokes ? "thoughtful" : undefined,
          coordinateSpace: target.coordinateSpace === "image" ? "image" : "logical",
          imageWidth: target.coordinateSpace === "image" ? target.screenMeta?.imageWidth : undefined,
          imageHeight: target.coordinateSpace === "image" ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: target.coordinateSpace === "image" ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: target.coordinateSpace === "image" ? target.screenMeta?.logicalHeight : undefined,
          label: dragLabel,
          modifiers: modifiers && modifiers.length > 0 ? modifiers : undefined,
          speed: resolveEffectiveActionSpeed(),
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      return {
        ok: res.ok,
        summary: res.ok
          ? `拖拽至 (${Math.round(target.logicalX2 ?? tx)}, ${Math.round(target.logicalY2 ?? ty)})`
          : "已取消拖拽",
        content: JSON.stringify(res),
        recordedStep: res.ok
          ? {
              kind: "drag",
              label: dragButton === "right" ? "右键拖拽界面元素" : "拖拽界面元素",
              tool: "mouse_drag",
              args: { button: dragButton, modifiers },
              logicalX: Math.round(target.logicalX),
              logicalY: Math.round(target.logicalY),
              logicalX2: Math.round(target.logicalX2 ?? tx),
              logicalY2: Math.round(target.logicalY2 ?? ty),
              app: lastFrontmostApp || undefined,
            }
          : undefined,
      };
    }

    case "mouse_sketch": {
      const detailedStrokes = parseSketchStrokesDetailedArg(args.strokes);
      if (detailedStrokes.length === 0) {
        return {
          ok: false,
          summary: "画板勾勒参数为空",
          content: JSON.stringify({
            ok: false,
            error: "strokes must contain at least one stroke with points [{x, y}]",
          }),
        };
      }
      const rawStyle = typeof args.style === "string" ? args.style.trim().toLowerCase() : "sketch";
      const sketchStyle: "sketch" | "fluid" | "precise" =
        rawStyle === "fluid" ? "fluid" : rawStyle === "precise" ? "precise" : "sketch";
      const rawPace = typeof args.pace === "string" ? args.pace.trim().toLowerCase() : "thoughtful";
      const sketchPace: "delicate" | "thoughtful" | "expressive" =
        rawPace === "delicate"
          ? "delicate"
          : rawPace === "expressive"
            ? "expressive"
            : "thoughtful";
      const sketchWeight: BrushWeight = normalizeBrushWeight(args.weight) ?? "medium";
      const strokeWeights = detailedStrokes.map((st) => st.weight ?? null);
      const sketchLabel =
        typeof args.label === "string" && args.label.trim()
          ? args.label.trim().slice(0, 12)
          : sketchWeight === "light"
            ? "轻笔勾勒"
            : sketchWeight === "heavy"
              ? "重笔勾勒"
              : "勾勒笔触";

      const firstRaw = detailedStrokes[0].points[0];
      const lastRawStroke = detailedStrokes[detailedStrokes.length - 1].points;
      const lastRaw = lastRawStroke[lastRawStroke.length - 1];
      const anchorTarget = resolveTargetCoords({
        x: firstRaw.x,
        y: firstRaw.y,
        x2: lastRaw.x,
        y2: lastRaw.y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });

      const resolvedStrokes = detailedStrokes.map((stroke) =>
        stroke.points.map((pt) => {
          const r = resolveTargetCoords({
            x: pt.x,
            y: pt.y,
            coordinateSpace: args.coordinate_space,
            screen: args.screen,
          });
          return {
            x: r.coordinateSpace === "image" ? pt.x : r.logicalX,
            y: r.coordinateSpace === "image" ? pt.y : r.logicalY,
            ...(pt.pauseMs ? { pauseMs: pt.pauseMs } : {}),
            ...(pt.pressure !== undefined ? { pressure: pt.pressure } : {}),
          };
        }),
      );

      const spatialToken = beginSpatialCursorAction(sketchLabel);
      activeAnnotateScreenDepth += 1;
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action: "sketch",
          x: anchorTarget.coordinateSpace === "image" ? firstRaw.x : anchorTarget.logicalX,
          y: anchorTarget.coordinateSpace === "image" ? firstRaw.y : anchorTarget.logicalY,
          x2:
            anchorTarget.coordinateSpace === "image"
              ? lastRaw.x
              : (anchorTarget.logicalX2 ?? anchorTarget.logicalX),
          y2:
            anchorTarget.coordinateSpace === "image"
              ? lastRaw.y
              : (anchorTarget.logicalY2 ?? anchorTarget.logicalY),
          strokes: resolvedStrokes,
          sketchStyle,
          sketchPace,
          sketchWeight,
          strokeWeights: strokeWeights.some((w) => w !== null) ? strokeWeights : undefined,
          coordinateSpace: anchorTarget.coordinateSpace === "image" ? "image" : "logical",
          imageWidth:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.imageWidth
              : undefined,
          imageHeight:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.imageHeight
              : undefined,
          logicalOriginX:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.logicalOriginX
              : undefined,
          logicalOriginY:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.logicalOriginY
              : undefined,
          logicalWidth:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.logicalWidth
              : undefined,
          logicalHeight:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.logicalHeight
              : undefined,
          label: sketchLabel,
          speed: s.mouseSpeed,
        });
      } finally {
        activeAnnotateScreenDepth = Math.max(0, activeAnnotateScreenDepth - 1);
        endSpatialCursorAction(spatialToken);
      }

      const strokeCount = resolvedStrokes.length;
      const pointCount = resolvedStrokes.reduce((acc, st) => acc + st.length, 0);
      return {
        ok: res.ok,
        summary: res.ok
          ? `${sketchLabel}（${strokeCount} 笔曲线，${pointCount} 节点）`
          : "已取消画板勾勒",
        content: JSON.stringify({
          ...res,
          strokeCount,
          pointCount,
          style: sketchStyle,
          pace: sketchPace,
          weight: sketchWeight,
        }),
        recordedStep: res.ok
          ? {
              kind: "drag",
              label: sketchLabel,
              tool: "mouse_sketch",
              args: { style: sketchStyle, pace: sketchPace, weight: sketchWeight, strokeCount },
              logicalX: Math.round(anchorTarget.logicalX),
              logicalY: Math.round(anchorTarget.logicalY),
              logicalX2: Math.round(anchorTarget.logicalX2 ?? anchorTarget.logicalX),
              logicalY2: Math.round(anchorTarget.logicalY2 ?? anchorTarget.logicalY),
              app: lastFrontmostApp || undefined,
            }
          : undefined,
      };
    }

    case "mouse_scroll": {
      const x = Number(args.x ?? 400);
      const y = Number(args.y ?? 400);
      const dy = Number(args.dy ?? -240);
      const dx = Number(args.dx ?? 0);
      const target = resolveTargetCoords({
        x,
        y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const scrollDirLabel =
        Math.abs(dy) >= Math.abs(dx)
          ? dy <= 0
            ? "向下滚动"
            : "向上滚动"
          : dx >= 0
            ? "向左滚动"
            : "向右滚动";
      const spatialToken = beginSpatialCursorAction(scrollDirLabel);
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action: "scroll",
          x: target.coordinateSpace === "image" ? x : target.logicalX,
          y: target.coordinateSpace === "image" ? y : target.logicalY,
          dx,
          dy,
          coordinateSpace: target.coordinateSpace === "image" ? "image" : "logical",
          imageWidth: target.coordinateSpace === "image" ? target.screenMeta?.imageWidth : undefined,
          imageHeight: target.coordinateSpace === "image" ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: target.coordinateSpace === "image" ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: target.coordinateSpace === "image" ? target.screenMeta?.logicalHeight : undefined,
          label: scrollDirLabel,
          speed: resolveEffectiveActionSpeed(),
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      return {
        ok: res.ok,
        summary: res.ok ? `滚动 dy=${dy}` : "已取消滚动",
        content: JSON.stringify(res),
        recordedStep: res.ok
          ? {
              kind: "scroll",
              label: dy < 0 ? "向下滚动" : "向上滚动",
              tool: "mouse_scroll",
              args: { dx, dy },
              logicalX: Math.round(res.logicalX),
              logicalY: Math.round(res.logicalY),
              app: lastFrontmostApp || undefined,
            }
          : undefined,
      };
    }

    case "screen_sweep_sample": {
      const mode: "scrub" | "scroll" | "probe" =
        args.mode === "scroll" ? "scroll" : args.mode === "probe" ? "probe" : "scrub";
      const fx = Number(args.from_x ?? 0);
      const fy = Number(args.from_y ?? 0);
      const tx = args.to_x !== undefined ? Number(args.to_x) : fx;
      const ty = args.to_y !== undefined ? Number(args.to_y) : fy;
      const dx = args.dx !== undefined ? Number(args.dx) : 0;
      const dy = args.dy !== undefined ? Number(args.dy) : -420;
      const samples = args.samples !== undefined ? Number(args.samples) : mode === "scroll" ? 5 : 6;
      const holdButton = args.hold_button !== undefined ? Boolean(args.hold_button) : true;
      const wakeHover = args.wake_hover !== undefined ? Boolean(args.wake_hover) : holdButton;
      const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
      const sweepLabel =
        rawLabel || (mode === "scroll" ? "连滚浏览" : mode === "probe" ? "连贯试探" : "扫描进度条");
      const target = resolveTargetCoords({
        x: fx,
        y: fy,
        x2: tx,
        y2: ty,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const useLogical = target.coordinateSpace !== "image";
      const rawPoints = Array.isArray(args.points) ? args.points : [];
      const resolvedPoints =
        mode === "probe"
          ? rawPoints.slice(0, 6).map((rawPt) => {
              const obj = (rawPt && typeof rawPt === "object" ? rawPt : {}) as Record<string, unknown>;
              const px = Number(obj.x ?? fx);
              const py = Number(obj.y ?? fy);
              const ptResolved = resolveTargetCoords({
                x: px,
                y: py,
                coordinateSpace: args.coordinate_space,
                screen: args.screen,
              });
              const action: "hover" | "click" =
                typeof obj.action === "string" && obj.action.trim().toLowerCase() === "click"
                  ? "click"
                  : "hover";
              const label = typeof obj.label === "string" ? obj.label.trim() : undefined;
              return {
                x: ptResolved.coordinateSpace === "image" ? px : ptResolved.logicalX,
                y: ptResolved.coordinateSpace === "image" ? py : ptResolved.logicalY,
                action,
                ...(label ? { label } : {}),
              };
            })
          : undefined;
      const spatialToken = beginSpatialCursorAction(sweepLabel);
      let res: Awaited<ReturnType<typeof Native.screenSweepSample>>;
      try {
        res = await Native.screenSweepSample({
          mode,
          fromX: target.coordinateSpace === "image" ? fx : target.logicalX,
          fromY: target.coordinateSpace === "image" ? fy : target.logicalY,
          toX: mode === "scrub" ? (target.coordinateSpace === "image" ? tx : (target.logicalX2 ?? tx)) : undefined,
          toY: mode === "scrub" ? (target.coordinateSpace === "image" ? ty : (target.logicalY2 ?? ty)) : undefined,
          points: resolvedPoints && resolvedPoints.length > 0 ? resolvedPoints : undefined,
          dx: mode === "scroll" ? dx : undefined,
          dy: mode === "scroll" ? dy : undefined,
          samples,
          holdButton,
          wakeHover,
          coordinateSpace: useLogical ? "logical" : "image",
          imageWidth: !useLogical ? target.screenMeta?.imageWidth : undefined,
          imageHeight: !useLogical ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: !useLogical ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: !useLogical ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: !useLogical ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: !useLogical ? target.screenMeta?.logicalHeight : undefined,
          label: sweepLabel,
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      const images: ImageAttachment[] | undefined = res.base64
        ? [{ base64: res.base64, mimeType: res.mimeType || "image/jpeg" }]
        : undefined;
      const sampleSummary = res.samples
        .map((e) =>
          mode === "scroll"
            ? `${e.tag} (changed=${e.changed})`
            : `${e.tag} norm=(${e.normX},${e.normY})`,
        )
        .join(" | ");
      return {
        ok: res.ok,
        summary: res.ok
          ? `${sweepLabel} (${res.samples.length}帧, ${res.elapsedMs}ms)`
          : `已取消${sweepLabel}`,
        content: JSON.stringify({
          ok: res.ok,
          mode: res.mode,
          grid: `${res.cols}x${res.rows}`,
          sampleCount: res.samples.length,
          stoppedEarlyReason: res.stoppedEarlyReason,
          elapsedMs: res.elapsedMs,
          samples: res.samples,
          note: `Contact sheet attached (${res.cols}x${res.rows}): ${sampleSummary}. Pick the matching tile's normalized (normX, normY) to refine with a narrower sweep or drag/click directly.`,
        }),
        images,
      };
    }

    case "keyboard_type": {
      const text = String(args.text ?? "");
      const pressEnter = Boolean(args.press_enter);
      const label = `输入 "${text.slice(0, 24)}${text.length > 24 ? "…" : ""}"`;
      const spatialToken = beginSpatialCursorAction(label);
      let res: Awaited<ReturnType<typeof Native.keyboardType>>;
      try {
        res = await Native.keyboardType(text, pressEnter, {
          useActiveIme: true,
          speed: resolveEffectiveActionSpeed(),
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      return {
        ok: res.ok,
        summary: label,
        content: JSON.stringify({
          ok: res.ok,
          typedLength: text.length,
        }),
        guiTrace: {
          tool: "keyboard_type",
          label,
        },
        recordedStep: {
          kind: "type",
          label,
          tool: "keyboard_type",
          args: { text, press_enter: pressEnter },
          app: lastFrontmostApp || undefined,
        },
      };
    }

    case "keyboard_hotkey": {
      const keys = Array.isArray(args.keys) ? args.keys.map(String) : [];
      const label = `快捷键 ${keys.join("+")}`;
      const spatialToken = beginSpatialCursorAction(label);
      try {
        await Native.keyboardHotkey(keys);
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({ ok: true, keys }),
        recordedStep: {
          kind: "hotkey",
          label,
          tool: "keyboard_hotkey",
          args: { keys },
          app: lastFrontmostApp || undefined,
        },
      };
    }

    case "run_applescript": {
      return {
        ok: false,
        summary: "已禁用脚本操控界面，请改用鼠标与键盘",
        content: JSON.stringify({
          error:
            "GUI scripting via AppleScript is disabled. Use mouse_move, mouse_click, mouse_drag, mouse_scroll, keyboard_type, and keyboard_hotkey instead.",
        }),
      };
    }

    case "run_shell": {
      const command = String(args.command ?? "");
      if (isForbiddenGuiShellCommand(command)) {
        return {
          ok: false,
          summary: "禁止使用脚本模拟鼠标/窗口操作",
          content: JSON.stringify({
            error:
              "Using shell scripts (osascript/cliclick/System Events/CGEvent) to move/click/drag/resize/zoom UI is forbidden. Perform GUI operations directly with mouse_move, mouse_click, mouse_drag, mouse_scroll, keyboard_type, and keyboard_hotkey.",
          }),
        };
      }
      const risk = assessToolRisk("run_shell", args);
      if (risk.requiresConfirmation) {
        if (realtimeLiveActive() && settings().autoSpeakOutcome) {
          const promptText = `这步涉及高风险命令，我已经弹出确认窗了。同意的话直接跟我说一声，或者点弹窗允许。`;
          if (activeLiveTurnSpeakHook) {
            activeLiveTurnSpeakHook(promptText);
          } else {
            void speakTextIfReady(promptText, false);
          }
        }
        const approved = await requestActionConfirmation(
          "run_shell",
          risk.title,
          risk.detail,
          signalRef,
        );
        if (!approved) {
          return {
            ok: false,
            summary: "用户已取消高风险命令",
            content: JSON.stringify({
              cancelled: true,
              note: "User declined confirmation for this high-risk shell command. Do not retry it without explicit instruction.",
            }),
          };
        }
        if (!opts?.skipCursorHint) {
          setCursorStatus("执行命令…");
        }
      }
      if (signalRef?.aborted) {
        return {
          ok: false,
          summary: "命令已中止",
          content: JSON.stringify({ cancelled: true }),
        };
      }
      const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
      const rawTimeout = typeof args.timeout_ms === "number" ? args.timeout_ms : 30_000;
      const timeoutMs = Math.max(5_000, Math.min(300_000, Math.round(rawTimeout)));
      const onShellAbort = () => {
        void Native.cancelActiveExecution().catch(() => undefined);
      };
      signalRef?.addEventListener("abort", onShellAbort, { once: true });
      let res;
      try {
        res = await Native.runShell(command, cwd, timeoutMs);
      } finally {
        signalRef?.removeEventListener("abort", onShellAbort);
      }
      const summary = `$ ${command.slice(0, 32)}${command.length > 32 ? "…" : ""}`;
      return {
        ok: res.exitCode === 0 && !res.timedOut,
        summary,
        content: JSON.stringify(res),
      };
    }

    case "open_app": {
      const appName = String(args.name ?? "").trim();
      await Native.openTarget({ app: appName });
      // Wait briefly for the target app to come to the front so the next step doesn't click prematurely
      let frontmostApp = "";
      let frontmostWindow = "";
      const targetLower = appName.toLowerCase();
      for (let attempt = 0; attempt < 6; attempt++) {
        await sleepAbortable(45, signalRef);
        if (signalRef?.aborted) break;
        const info = await Native.getFrontmostInfo().catch(() => null);
        if (info) {
          frontmostApp = info.appName;
          frontmostWindow = info.windowTitle;
          if (frontmostApp) lastFrontmostApp = frontmostApp;
          if (
            frontmostApp &&
            (frontmostApp.toLowerCase().includes(targetLower) ||
              targetLower.includes(frontmostApp.toLowerCase()))
          ) {
            break;
          }
        }
      }
      return {
        ok: true,
        summary: `打开应用 ${appName}`,
        content: JSON.stringify({
          ok: true,
          app: appName,
          frontmostApp: frontmostApp || undefined,
          frontmostWindow: frontmostWindow || undefined,
        }),
        recordedStep: {
          kind: "open",
          label: `打开应用 ${appName}`,
          tool: "open_app",
          args: { name: appName },
          app: appName,
        },
      };
    }

    case "open_url": {
      const url = String(args.url ?? "").trim();
      await Native.openTarget({ url });
      await sleepAbortable(70, signalRef);
      const info = await Native.getFrontmostInfo().catch(() => null);
      if (info?.appName) lastFrontmostApp = info.appName;
      return {
        ok: true,
        summary: `打开链接 ${url.slice(0, 32)}`,
        content: JSON.stringify({
          ok: true,
          url,
          frontmostApp: info?.appName || undefined,
          frontmostWindow: info?.windowTitle || undefined,
        }),
        recordedStep: {
          kind: "open",
          label: `打开链接 ${url.slice(0, 36)}`,
          tool: "open_url",
          args: { url },
        },
      };
    }

    case "clipboard_read": {
      const res = await Native.clipboardRead();
      return {
        ok: true,
        summary: "读取剪贴板",
        content: JSON.stringify(res),
      };
    }

    case "clipboard_write": {
      const imagePath = typeof args.image_path === "string" ? args.image_path.trim() : "";
      const filePaths = Array.isArray(args.file_paths)
        ? args.file_paths.map((p) => String(p).trim()).filter(Boolean)
        : [];
      const text =
        typeof args.text === "string"
          ? args.text
          : typeof args.content === "string"
            ? args.content
            : "";
      if (imagePath) {
        const res = await Native.clipboardWrite({ imagePath });
        return {
          ok: true,
          summary: "已复制图片到剪贴板",
          content: JSON.stringify({
            ok: true,
            verified: res.verified ?? true,
            kind: "image",
            imagePath,
          }),
        };
      }
      if (filePaths.length > 0) {
        const res = await Native.clipboardWrite({ filePaths });
        return {
          ok: true,
          summary: `已复制 ${filePaths.length} 个文件到剪贴板`,
          content: JSON.stringify({
            ok: true,
            verified: res.verified ?? true,
            kind: "files",
            count: filePaths.length,
          }),
        };
      }
      if (!text) {
        return {
          ok: false,
          summary: "剪贴板写入内容为空",
          content: JSON.stringify({
            ok: false,
            error: "Provide non-empty text, image_path, or file_paths",
          }),
        };
      }
      const res = await Native.clipboardWrite(text);
      return {
        ok: true,
        summary: "写入剪贴板",
        content: JSON.stringify({
          ok: true,
          verified: res.verified ?? true,
          kind: "text",
          length: res.length ?? text.length,
        }),
        recordedStep: {
          kind: "clipboard",
          label: "写入剪贴板",
          tool: "clipboard_write",
          args: { text },
        },
      };
    }

    case "annotate_screen": {
      const requestedStyleRaw =
        typeof args.style === "string" ? args.style.trim().toLowerCase() : "";
      const coordSpace = args.coordinate_space ?? "normalized";
      const colorRaw = typeof args.color === "string" ? args.color.trim().toLowerCase() : "";
      const validColors = new Set(["coral", "amber", "emerald", "sky", "rose", "violet", "ink"]);
      const color = validColors.has(colorRaw)
        ? (colorRaw as "coral" | "amber" | "emerald" | "sky" | "rose" | "violet" | "ink")
        : undefined;
      const keepExisting =
        typeof args.keep_existing === "boolean"
          ? args.keep_existing
          : lastAnnotateScreenAt > 0 && Date.now() - lastAnnotateScreenAt < 4500;
      const fontSize =
        typeof args.font_size === "number" && Number.isFinite(args.font_size)
          ? Math.max(13, Math.min(34, args.font_size))
          : undefined;
      const text = typeof args.text === "string" ? args.text.trim() : "";
      const explicitHoldSeconds =
        typeof args.hold_seconds === "number" && Number.isFinite(args.hold_seconds)
          ? Math.max(1.2, Math.min(60, args.hold_seconds))
          : undefined;
      const holdSeconds =
        explicitHoldSeconds ??
        (text ? computeAdaptiveNoteHoldSeconds(text, splitScreenNoteCards(text).length) : 5.5);
      const spokenText = typeof args.spoken_text === "string" ? args.spoken_text.trim() : "";

      // Fast path: clear all drawings & written notes on screen
      if (requestedStyleRaw === "clear" || requestedStyleRaw === "erase") {
        lastAnnotateScreenAt = 0;
        await Native.annotateScreen({ x: 0, y: 0, style: "clear" });
        setCursorCircleHoldActive(false);
        return {
          ok: true,
          summary: "已清空屏幕标注与板书",
          content: JSON.stringify({ ok: true, style: "clear" }),
          spokenText: spokenText || undefined,
        };
      }

      const rawPoints = Array.isArray(args.points)
        ? (args.points as Array<{ x?: unknown; y?: unknown }>)
            .filter((pt) => pt && typeof pt.x === "number" && typeof pt.y === "number")
            .map((pt) => {
              const resolved = resolveTargetCoords({
                x: Number(pt.x),
                y: Number(pt.y),
                coordinateSpace: coordSpace,
                screen: args.screen,
              });
              return [resolved.logicalX, resolved.logicalY] as [number, number];
            })
        : [];

      const rawX =
        typeof args.x === "number" && Number.isFinite(args.x)
          ? args.x
          : rawPoints.length > 0
            ? Number((args.points as Array<{ x: number }>)[0].x)
            : 500;
      const rawY =
        typeof args.y === "number" && Number.isFinite(args.y)
          ? args.y
          : rawPoints.length > 0
            ? Number((args.points as Array<{ y: number }>)[0].y)
            : 400;
      const hasExplicitW =
        typeof args.width === "number" && Number.isFinite(args.width) && args.width > 0;
      const hasExplicitH =
        typeof args.height === "number" && Number.isFinite(args.height) && args.height > 0;
      const target = resolveTargetCoords({
        x: rawX,
        y: rawY,
        w: hasExplicitW ? (args.width as number) : undefined,
        h: hasExplicitH ? (args.height as number) : undefined,
        coordinateSpace: coordSpace,
        screen: args.screen,
      });

      const hasTo =
        typeof args.to_x === "number" &&
        Number.isFinite(args.to_x) &&
        typeof args.to_y === "number" &&
        Number.isFinite(args.to_y);
      const toTarget = hasTo
        ? resolveTargetCoords({
            x: args.to_x as number,
            y: args.to_y as number,
            coordinateSpace: coordSpace,
            screen: args.screen,
          })
        : null;

      const label = typeof args.label === "string" ? args.label.trim() : "";
      const boxW = Math.max(36, target.logicalW ?? (text ? 380 : 88));
      const boxH = Math.max(26, target.logicalH ?? 44);
      const finalX = target.logicalX;
      const finalY = target.logicalY;
      const style: Exclude<ScreenAnnotationStyle, "auto"> =
        !requestedStyleRaw || requestedStyleRaw === "auto"
          ? rawPoints.length >= 2
            ? "freehand"
            : text && !hasTo && !hasExplicitW && !hasExplicitH
              ? "text"
              : resolveScreenAnnotationStyle(args.style, boxW, boxH, label)
          : resolveScreenAnnotationStyle(requestedStyleRaw, boxW, boxH, label);

      const screenMeta = target.screenMeta ?? lastCaptureScreens[0] ?? lastCaptureMeta;
      const spatialHint =
        style === "text"
          ? "屏幕写字…"
          : label || (style === "freehand" ? "自由绘图…" : "屏幕标注…");
      // Smoothly glide the real macOS cursor along every stroke / written line at 120Hz
      const spatialToken = beginSpatialCursorAction(spatialHint);
      activeAnnotateScreenDepth += 1;
      let drawRes: Awaited<ReturnType<typeof Native.annotateScreen>>;
      try {
        drawRes = await Native.annotateScreen({
          x: finalX,
          y: finalY,
          toX: toTarget?.logicalX,
          toY: toTarget?.logicalY,
          points: rawPoints.length >= 2 ? rawPoints : undefined,
          width: boxW,
          height: boxH,
          style,
          text: text || undefined,
          label: label || undefined,
          color,
          keepExisting,
          fontSize,
          holdSeconds,
          speed: s.mouseSpeed,
          logicalOriginX: screenMeta?.logicalOriginX,
          logicalOriginY: screenMeta?.logicalOriginY,
          logicalWidth: screenMeta?.logicalWidth,
          logicalHeight: screenMeta?.logicalHeight,
        });
      } finally {
        activeAnnotateScreenDepth = Math.max(0, activeAnnotateScreenDepth - 1);
        endSpatialCursorAction(spatialToken);
      }
      if (!drawRes.ok || drawRes.cancelled) {
        return {
          ok: false,
          summary: `已取消屏幕${style === "text" ? "写字" : "标注"}`,
          content: JSON.stringify({
            ok: false,
            cancelled: true,
            x: finalX,
            y: finalY,
            style,
          }),
        };
      }
      lastAnnotateScreenAt = Date.now();
      setCursorCircleHoldActive(true);
      const summaryText =
        style === "text"
          ? `屏幕写字 "${(text || label).slice(0, 18)}"`
          : `屏幕标注${label ? ` "${label}"` : ""} (${style})`;
      return {
        ok: true,
        summary: summaryText,
        content: JSON.stringify({
          ok: true,
          x: finalX,
          y: finalY,
          width: boxW,
          height: boxH,
          style,
          keepExisting,
          drawnMs: drawRes.drawnMs,
          spokeAfterDraw: Boolean(spokenText),
        }),
        annotatedTarget: { x: finalX, y: finalY, width: boxW, height: boxH, label: label || text.slice(0, 16), style },
        spokenText: spokenText || undefined,
        recordedStep: {
          kind: "annotate",
          label: summaryText,
          tool: "annotate_screen",
          args: { label: label || undefined, text: text || undefined, style },
          logicalX: Math.round(finalX),
          logicalY: Math.round(finalY),
          app: lastFrontmostApp || undefined,
        },
      };
    }

    case "logs_query": {
      const validModules = new Set<LogModule>([
        "session",
        "asr",
        "tts",
        "llm",
        "tool",
        "screen",
        "gui",
        "system",
      ]);
      const rawModules = Array.isArray(args.modules)
        ? args.modules.map(String).filter((m): m is LogModule => validModules.has(m as LogModule))
        : undefined;
      const rawLevel = typeof args.min_level === "string" ? args.min_level.trim() : undefined;
      const minLevel: LogLevel | undefined =
        rawLevel === "debug" || rawLevel === "info" || rawLevel === "warn" || rawLevel === "error"
          ? rawLevel
          : undefined;
      const res = await queryLogs({
        sessionId: typeof args.session_id === "string" ? args.session_id : undefined,
        runId: typeof args.run_id === "string" ? args.run_id : undefined,
        sinceMinutes: typeof args.since_minutes === "number" ? args.since_minutes : undefined,
        modules: rawModules,
        minLevel,
        keyword: typeof args.keyword === "string" ? args.keyword : undefined,
        limit: typeof args.limit === "number" ? Math.min(100, Math.max(1, Math.round(args.limit))) : 40,
        view: args.view === "entries" ? "entries" : "summary",
      });
      // Keep tool output within a crisp ~6KB context budget
      let serialized = JSON.stringify(res);
      if (serialized.length > 6000 && res.entries.length > 8) {
        const compact = {
          ...res,
          truncated: true,
          entries: res.entries.slice(-Math.max(8, Math.floor(res.entries.length / 2))),
        };
        serialized = JSON.stringify(compact);
        if (serialized.length > 6000) {
          serialized = JSON.stringify({
            ...compact,
            entries: compact.entries.slice(-8).map((e) => ({
              ts: e.ts,
              level: e.level,
              module: e.module,
              event: e.event,
              ok: e.ok,
              durationMs: e.durationMs,
              msg: e.msg,
              ...(e.error ? { error: e.error.message } : {}),
            })),
          });
        }
      }
      return {
        ok: true,
        summary: `查到 ${res.matchedCount} 条日志（报错 ${res.errorCount}）`,
        content: serialized,
      };
    }

    case "feedback_prepare": {
      const validCats = new Set<FeedbackCategory>([
        "bug",
        "gui_accuracy",
        "voice",
        "model",
        "performance",
        "other",
      ]);
      const rawCat = String(args.category ?? "bug").trim() as FeedbackCategory;
      const category: FeedbackCategory = validCats.has(rawCat) ? rawCat : "bug";
      const title = String(args.title ?? "").trim() || "使用问题反馈";
      const description = String(args.description ?? "").trim();
      const contact = typeof args.contact === "string" ? args.contact.trim() : undefined;
      const sessionIdArg = typeof args.session_id === "string" ? args.session_id.trim() : undefined;
      const includeLogs = typeof args.include_logs === "boolean" ? args.include_logs : true;
      const draft = await prepareFeedbackDraft({
        sessionId: sessionIdArg,
        source: "agent_prefilled",
        category,
        title,
        description,
        contact,
        includeLogs,
      });
      return {
        ok: true,
        summary: `已弹出反馈悬浮窗（附带 ${draft.logEntries.length} 条脱敏日志）`,
        content: JSON.stringify({
          status: "awaiting_user_confirmation",
          draftId: draft.draftId,
          sessionId: draft.sessionId,
          attachedLogCount: draft.includeLogs ? draft.logEntries.length : 0,
          estimatedBytes: draft.estimatedBytes,
          note: "Standalone floating feedback window is now open and focused on top of the current screen. Do NOT claim it has been submitted yet—tell the user they can edit it directly and click '一键提交', or explicitly ask you to submit it on their behalf.",
        }),
      };
    }

    case "feedback_submit": {
      const userAuthorized = args.user_authorized === true;
      if (!userAuthorized) {
        return {
          ok: false,
          summary: "未获用户授权，取消代为提交",
          content: JSON.stringify({
            ok: false,
            error: "user_authorization_required",
            note: "Do not submit feedback without explicit user authorization. Call `feedback_prepare` so the user can review and submit in the floating dialog.",
          }),
        };
      }
      const validCats = new Set<FeedbackCategory>([
        "bug",
        "gui_accuracy",
        "voice",
        "model",
        "performance",
        "other",
      ]);
      const rawCat =
        typeof args.category === "string" ? (args.category.trim() as FeedbackCategory) : undefined;
      const category = rawCat && validCats.has(rawCat) ? rawCat : undefined;
      const title = typeof args.title === "string" ? args.title.trim() : undefined;
      const description = typeof args.description === "string" ? args.description.trim() : undefined;
      const contact = typeof args.contact === "string" ? args.contact.trim() : undefined;
      const sessionIdArg = typeof args.session_id === "string" ? args.session_id.trim() : undefined;
      const includeLogs = typeof args.include_logs === "boolean" ? args.include_logs : undefined;
      const res = await submitFeedbackOnUserBehalf({
        userAuthorized: true,
        sessionId: sessionIdArg,
        source: "agent_prefilled",
        category,
        title,
        description,
        contact,
        includeLogs,
      });
      if (!res.ok) {
        return {
          ok: false,
          summary: `代为提交反馈失败：${res.error || "未知错误"}`,
          content: JSON.stringify({
            ok: false,
            error: res.error || "submit_failed",
          }),
        };
      }
      return {
        ok: true,
        summary: `已代为提交反馈（${res.ticketId ?? ""}）`,
        content: JSON.stringify({
          ok: true,
          status: "submitted",
          ticketId: res.ticketId,
          receivedAt: res.receivedAt,
          note: "Feedback has been submitted on the user's behalf and confirmation is shown in the floating window. Report the ticketId concisely to the user.",
        }),
      };
    }

    case "wait": {
      const ms = Math.min(Math.max(Number(args.ms ?? 400), 50), 6000);
      const wantVisualSettle = args.until_settled !== false && ms >= 350;
      const startedAt = Date.now();
      let settled = false;
      let screenUpdated = false;
      if (wantVisualSettle) {
        const baseline = await Native.screenStreamPulse().catch(() => null);
        if (baseline?.running) {
          const startSeq = baseline.seq;
          const startApp = baseline.frontmostApp;
          const deadline = startedAt + ms;
          while (Date.now() < deadline && !signalRef?.aborted) {
            const slice = Math.min(140, Math.max(40, deadline - Date.now()));
            await sleepAbortable(slice, signalRef);
            if (signalRef?.aborted) break;
            const pulse = await Native.screenStreamPulse().catch(() => null);
            if (!pulse?.running) break;
            const changed =
              pulse.seq > startSeq &&
              (pulse.lastChangeRatio >= 0.015 ||
                pulse.driftRatio >= 0.02 ||
                pulse.frontmostChangedSinceBaseline ||
                (Boolean(startApp) && Boolean(pulse.frontmostApp) && pulse.frontmostApp !== startApp));
            if (changed) {
              screenUpdated = true;
            }
            const elapsed = Date.now() - startedAt;
            if (screenUpdated && !pulse.motionActive && pulse.quietMs >= 260 && elapsed >= 280) {
              settled = true;
              break;
            }
          }
        } else {
          await sleepAbortable(ms, signalRef);
        }
      } else {
        await sleepAbortable(ms, signalRef);
      }
      const waitedMs = Math.max(1, Date.now() - startedAt);
      return {
        ok: true,
        summary: settled ? `画面已落稳 (${waitedMs}ms)` : `等待 ${waitedMs}ms`,
        content: JSON.stringify({
          waitedMs,
          settled,
          screenUpdated,
        }),
        recordedStep: {
          kind: "wait",
          label: `等待 ${waitedMs}ms`,
          tool: "wait",
          args: { ms: waitedMs },
        },
      };
    }

    case "wait_for_speech": {
      const maxMs = Math.min(Math.max(Number(args.max_ms ?? 120_000), 500), 180_000);
      const t0 = Date.now();
      const finished = realtimeLiveActive()
        ? await waitForLocalSpeechIdle(maxMs, signalRef, { minGraceMs: 180, settleQuietMs: 240 })
        : await waitForStandaloneSpeechIdle(maxMs, signalRef);
      const waitedMs = Date.now() - t0;
      return {
        ok: true,
        summary: finished ? `播报说完 (${waitedMs}ms)` : `等待播报 (${waitedMs}ms)`,
        content: JSON.stringify({ finished, waitedMs }),
      };
    }

    case "end_voice_session": {
      // Wait for Halo's farewell sentence to finish speaking naturally before closing the session
      // (260ms grace & quiet settle ensure CoreAudio/TTS finish cleanly before hangup).
      // If the user interrupts mid-goodbye (`signalRef.aborted`), keep the live call open!
      await waitForLocalSpeechIdle(60_000, signalRef, { minGraceMs: 260, settleQuietMs: 260 });
      if (signalRef?.aborted) {
        return {
          ok: true,
          summary: "用户打断道别，继续对话",
          content: JSON.stringify({ ended: false, interruptedByUser: true }),
        };
      }
      if (realtimeLiveActive() || realtimeLiveConnecting()) {
        // Trigger and await the exact same end-session flow as pressing the live-toggle end shortcut.
        await stopRealtimeLiveCall();
      }
      return {
        ok: true,
        summary: "已结束实时语音会话",
        content: JSON.stringify({ ended: true }),
      };
    }

    default:
      if (isMcpToolName(name)) {
        const risk = assessToolRisk(name, args);
        if (risk.requiresConfirmation) {
          if (realtimeLiveActive() && settings().autoSpeakOutcome) {
            const promptText = `这步涉及敏感外部操作，我已经弹出确认窗了。同意的话直接跟我说一声，或者点弹窗允许。`;
            if (activeLiveTurnSpeakHook) {
              activeLiveTurnSpeakHook(promptText);
            } else {
              void speakTextIfReady(promptText, false);
            }
          }
          const approved = await requestActionConfirmation(name, risk.title, risk.detail, signalRef);
          if (!approved) {
            return {
              ok: false,
              summary: `用户已取消 ${name}`,
              content: JSON.stringify({
                cancelled: true,
                note: "User declined confirmation for this sensitive external MCP action.",
              }),
            };
          }
          if (!opts?.skipCursorHint) {
            const hint = cursorHintForTool(name, args);
            if (hint) setCursorStatus(hint);
          }
        }
        const mcpRes = await executeMcpTool(name, args, signalRef);
        return {
          ok: mcpRes.ok,
          summary: mcpRes.summary,
          content: mcpRes.content,
        };
      }
      return {
        ok: false,
        summary: `未知工具 ${name}`,
        content: JSON.stringify({ error: `Unknown tool: ${name}` }),
      };
  }
}

function appendMissingToolPlaceholders(
  remainingCalls: ToolCall[],
  reason: string,
): void {
  for (const tc of remainingCalls) {
    liveMessages.push({
      role: "tool",
      toolCallId: tc.id,
      toolName: tc.name,
      content: JSON.stringify({ interrupted: true, reason }),
    });
  }
}

async function captureObservationMessage(promptPrefix: string): Promise<ChatMessage> {
  const { preset, creds } = getControlProvider();
  let turnContext = promptPrefix;
  const images: ImageAttachment[] = [];

  if (creds.visionEnabled) {
    const capStartedAt = Date.now();
    try {
      const cap = await Native.captureScreen(1920, true, {
        useStreamCache: true,
        quality: 0.84,
        maxFrameAgeMs: 600,
        aspectAlign: preset.protocol === "anthropic",
      });
      logEvent({
        level: "debug",
        module: "screen",
        event: "screen.capture",
        ok: true,
        durationMs: cap.captureMs ?? Date.now() - capStartedAt,
        msg: `Captured ${cap.frontmostApp || "Desktop"} (${cap.imageWidth}x${cap.imageHeight})`,
        data: {
          frameSource: cap.frameSource || "scstream_live",
          imageSize: `${cap.imageWidth}x${cap.imageHeight}`,
          frontmostApp: cap.frontmostApp || "Desktop",
          screenCount: Math.max(1, Array.isArray(cap.screens) ? cap.screens.length : 1),
          ...(cap.frameHash ? { frameHash: cap.frameHash } : {}),
        },
      });
      lastCaptureMeta = {
        imageWidth: cap.imageWidth,
        imageHeight: cap.imageHeight,
        logicalOriginX: cap.logicalOriginX ?? 0,
        logicalOriginY: cap.logicalOriginY ?? 0,
        logicalWidth: cap.logicalWidth,
        logicalHeight: cap.logicalHeight,
      };
      lastCaptureScreens = Array.isArray(cap.screens) ? cap.screens : [];
      lastCompositeLayout = null;
      if (cap.frontmostApp) lastFrontmostApp = cap.frontmostApp;
      if (Number.isFinite(cap.cursorX) && Number.isFinite(cap.cursorY)) {
        lastCursorPos = { x: cap.cursorX, y: cap.cursorY };
      }
      if (lastCaptureScreens.length > 0) {
        for (const sc of lastCaptureScreens) {
          images.push({ base64: sc.base64, mimeType: sc.mimeType, label: sc.label });
        }
      } else {
        images.push({ base64: cap.base64, mimeType: cap.mimeType });
      }
      const totalDisplays = Math.max(1, lastCaptureScreens.length);
      const multiNote =
        totalDisplays > 1
          ? `, ${totalDisplays} displays captured in full (screen 1 has cursor)`
          : "";
      turnContext += `\nFrontmost app: ${cap.frontmostApp || "Desktop"} (${cap.frontmostWindow || "no title"}), screen ${cap.imageWidth}x${cap.imageHeight} (logical ${Math.round(cap.logicalWidth)}x${Math.round(cap.logicalHeight)})${multiNote}. Pass coordinate_space='normalized' (0..1000).`;
      const runtimeBlock = controlInputGuard.formatTemporalContext({
        frontmostApp: cap.frontmostApp || lastFrontmostApp,
        frontmostWindow: cap.frontmostWindow,
        cursorX: cap.cursorX,
        cursorY: cap.cursorY,
        frameAgeMs: cap.frameAgeMs,
        frameSource: cap.frameSource,
        appMemoryHint: getAppAwareMemoryHintForApp(cap.frontmostApp || lastFrontmostApp),
      });
      if (runtimeBlock) {
        turnContext += `\n${runtimeBlock}`;
      }
      const protectedNotice = formatProtectedWindowsNotice(cap.protectedWindows);
      if (protectedNotice) {
        turnContext += `\n${protectedNotice}`;
      }
    } catch (capErr) {
      logEvent({
        level: "warn",
        module: "screen",
        event: "screen.capture_fallback",
        ok: false,
        durationMs: Date.now() - capStartedAt,
        msg: "Screen capture failed",
        error: capErr,
      });
    }
  }

  return {
    role: "user",
    text: turnContext,
    images: images.length > 0 ? images : undefined,
  };
}

async function runLoop(
  runId: number,
  sessionId: string,
  forceSpeakOutcome = false,
  isReplay = false,
): Promise<void> {
  if (runId !== activeRunId) return;

  const traceRunId = createRunId(isReplay ? "replay" : "run");
  const traceMode = isReplay ? "replay" : "control";
  setActiveLogContext({ sessionId, runId: traceRunId, mode: traceMode });
  updateAgent(sessionId, (prev) => ({
    ...prev,
    lastRunId: traceRunId,
    lastErrorSummary: undefined,
  }));

  const s = settings();
  let { preset, creds } = getControlProvider();
  const effectiveVision = creds.visionEnabled;
  const runSessionObj = () => findAgentById(sessionId) ?? activeAgent();
  const initialGoalText = liveOriginalGoal || runSessionObj()?.prompt || "";
  const runUnlockedGroups = new Set<ExecutionToolsetGroup>();
  activeUnlockedToolGroups = runUnlockedGroups;
  activeToolsetChangedFlag = false;
  const buildControlTools = (voiceMode: boolean) =>
    getToolsForMode(effectiveVision, {
      executionMode: !voiceMode,
      slimExecutionTools: !voiceMode,
      promptHint: liveOriginalGoal || runSessionObj()?.prompt || "",
      extraToolGroups: runUnlockedGroups,
    });
  let lastControlVoiceMode = isVoiceInteractionMode();
  let tools = buildControlTools(lastControlVoiceMode);
  const controlDualSpeed = new DualSpeedExecutionController({
    initialLane: classifyExecutionPromptLane(initialGoalText),
  });
  let lastContextVersion = workspaceContextVersion();
  let promptParts = buildSystemPromptParts(
    effectiveVision,
    false,
    initialGoalText,
    sessionId,
  );
  let baseSystemPrompt = buildSystemPrompt(
    effectiveVision,
    false,
    initialGoalText,
    sessionId,
  );
  controlInputGuard.reset(Date.now());

  const abortCtrl = new AbortController();
  currentAbort = abortCtrl;
  runningSessionId = sessionId;
  const signalRef = abortCtrl.signal;

  agentStatus.set("running");
  let handoffToSpeech = false;
  let pointedToTarget = false;
  let lastAnnotatedTarget: {
    x: number;
    y: number;
    width: number;
    height: number;
    label: string;
    style?: Exclude<ScreenAnnotationStyle, "auto">;
  } | null = null;
  let spokeInPreviousToolTurn = false;
  let turnCount = 0;
  let runUsedWebSearch = false;
  let runUsedWebFetch = false;
  let runUsedSubstantiveTool = false;
  let runHadToolFailure = false;
  let hasRunGuiActionInRun = false;
  let takeoverPausedInRun = false;
  let takeoverWatchTimer: ReturnType<typeof setInterval> | null = null;
  let takeoverWatchInFlight = false;
  let takeoverConfirmStreak = 0;
  let lastControlTakeoverMeta: Record<string, unknown> | null = null;
  const runFetchedSources: Array<{ title: string; url: string; content: string }> = [];
  const runStartedAt = Date.now();
  const activeModelName = (creds.model || preset.defaultModel || "").trim();

  const stopTakeoverWatcher = () => {
    takeoverConfirmStreak = 0;
    if (takeoverWatchTimer) {
      clearInterval(takeoverWatchTimer);
      takeoverWatchTimer = null;
    }
  };

  const pauseControlRunForTakeover = (remainingCalls?: ToolCall[]) => {
    stopTakeoverWatcher();
    takeoverPausedInRun = true;
    liveHadUserCorrection = true;
    updateAgent(sessionId, (prev) => ({ ...prev, hadUserCorrection: true }));
    if (remainingCalls && remainingCalls.length > 0) {
      appendMissingToolPlaceholders(
        remainingCalls,
        "Paused automatically because the user moved the physical mouse to take over.",
      );
    }
    liveMessages = sanitizeMessageHistory(liveMessages);
    void Native.cancelActiveExecution().catch(() => undefined);
    releaseSpatialCursorDwell({ force: true });
    hideVirtualCursor();
    if (runId === activeRunId) {
      replayStage.set("idle");
      agentStatus.set("paused");
      agentStatusText.set("检测到手动操作已暂停，点继续恢复");
      flashCursorStatus("已暂停");
      playSfx("stop");
      appendTimeline({
        kind: "system",
        title: "检测到手动操作，已自动暂停",
        detail: "已保留当前进度与任务计划，避免抢夺光标。忙完后点击「继续」或补充指示即可接着执行。",
      });
    }
    logEvent({
      level: "info",
      module: "session",
      event: "session.paused_human_takeover",
      sessionId,
      runId: traceRunId,
      mode: traceMode,
      ok: true,
      durationMs: Date.now() - runStartedAt,
      msg: "Paused control run automatically due to physical mouse takeover",
      data: {
        turns: turnCount,
        planSteps: liveTaskPlan().length,
        thresholdPx: HUMAN_TAKEOVER_THRESHOLD_PX,
        ...(lastControlTakeoverMeta ?? {}),
      },
    });
  };

  const ensureTakeoverWatcher = () => {
    if (takeoverWatchTimer || !settings().mouseTakeoverGuard) return;
    takeoverWatchTimer = setInterval(() => {
      if (
        takeoverWatchInFlight ||
        takeoverPausedInRun ||
        activeAnnotateScreenDepth > 0 ||
        !hasRunGuiActionInRun ||
        !settings().mouseTakeoverGuard ||
        signalRef.aborted ||
        runId !== activeRunId
      ) {
        takeoverConfirmStreak = 0;
        return;
      }
      takeoverWatchInFlight = true;
      void Native.checkHumanTakeover(HUMAN_TAKEOVER_THRESHOLD_PX)
        .then((res) => {
          const decision = shouldConfirmHumanTakeover(res, takeoverConfirmStreak);
          takeoverConfirmStreak = decision.nextStreak;
          if (decision.confirm && !takeoverPausedInRun && !signalRef.aborted && runId === activeRunId) {
            lastControlTakeoverMeta = {
              trigger: decision.reason ?? "watcher",
              distance: Math.round(res?.distance ?? 0),
              cursorX: Math.round(res?.cursorX ?? 0),
              cursorY: Math.round(res?.cursorY ?? 0),
              physicalEventVerified: Boolean(res?.physicalEventVerified),
              physicalMoveEvents: res?.physicalMoveEvents ?? 0,
              physicalDragOrClick: Boolean(res?.physicalDragOrClick),
            };
            takeoverPausedInRun = true;
            controlInputGuard.invalidate("human_takeover");
            void Native.cancelActiveExecution().catch(() => undefined);
            currentControlStepAbort?.abort("human_takeover");
          }
        })
        .catch(() => undefined)
        .finally(() => {
          takeoverWatchInFlight = false;
        });
    }, HUMAN_TAKEOVER_WATCH_INTERVAL_MS);
  };

  let controlSpeechScheduler: LiveSpeechBeatScheduler | null = null;
  let controlBeatSeq = 0;
  let activeControlBeatId = 0;
  const controlHandBus = new HandMotorBus({
    softLiftSink: () => Native.softFinishActiveStroke().catch(() => undefined),
    hardAbortSink: () => Native.cancelActiveExecution().catch(() => undefined),
  });
  const controlVisualSync = effectiveVision
    ? new LiveVisualSyncController({
        onExternalSceneShift: () => {
          const sched = controlSpeechScheduler as LiveSpeechBeatScheduler | null;
          if (sched && activeControlBeatId > 0) {
            sched.supersedeOlderBeats(activeControlBeatId, "visual_scene_shift");
          }
        },
        onMidActionAnomaly: (anomaly) => {
          controlHandBus.supersedeOlderBeats(activeControlBeatId + 1, {
            softLiftActive: true,
            reason: anomaly.summary,
          });
          const sched = controlSpeechScheduler as LiveSpeechBeatScheduler | null;
          if (sched && activeControlBeatId > 0) {
            sched.supersedeOlderBeats(activeControlBeatId + 1, "mid_action_anomaly");
          }
        },
        onClearStaleAnnotation: () => {
          setCursorCircleHoldActive(false);
          lastAnnotatedTarget = null;
          void Native.annotateScreen({ x: 0, y: 0, style: "clear" }).catch(() => undefined);
        },
      })
    : null;
  controlVisualSync?.onFrameAnchored(lastFrontmostApp);
  controlVisualSync?.start();

  const ensureControlSpeechScheduler = (): LiveSpeechBeatScheduler => {
    if (!controlSpeechScheduler) {
      controlSpeechScheduler = new LiveSpeechBeatScheduler({
        turnGen: nextLocalTurnGen(),
        enableStandalonePolling: true,
      });
    }
    return controlSpeechScheduler;
  };

  const speakControlBeat = (
    rawText: string,
    opts: {
      beatId: number;
      droppable: boolean;
      toneInstruct?: string;
      contextHint?: string;
      allowSystemFallback?: boolean;
    },
  ): boolean => {
    const clean = rawText.trim();
    if (!clean || !settings().autoSpeakOutcome) return false;
    if (isTtsReady() && !realtimeLiveActive()) {
      const scheduler = ensureControlSpeechScheduler();
      scheduler.supersedeOlderBeats(opts.beatId, opts.droppable ? "control_beat" : "control_final");
      const voice = settings().localTtsVoice || "Vivian";
      let lockedTone: string | null = null;
      let queuedAny = false;
      const chunker = new StreamingSpeechChunker({
        onClause: (clause, explicitTone) => {
          if (!clause.trim()) return;
          const resolved = resolveBeatClauseInstruct({
            clause,
            explicitToneInstruct: explicitTone ?? opts.toneInstruct ?? null,
            lockedBeatInstruct: lockedTone,
            contextHint: opts.contextHint ?? "",
            voiceId: voice,
          });
          lockedTone = resolved.nextLockedBeatInstruct;
          const id = scheduler.enqueue({
            turnGen: scheduler.turnGen,
            beatId: opts.beatId,
            clause,
            voice,
            instruct: resolved.instruct,
            droppable: opts.droppable,
            allowContinuityBridge: !(explicitTone ?? opts.toneInstruct),
            onDispatched: (accepted) => {
              if (accepted) {
                outcomeSpeaking.set(true);
              }
            },
          });
          if (id > 0) queuedAny = true;
        },
      });
      chunker.push(clean);
      chunker.flush();
      return queuedAny;
    }
    void speakTextIfReady(
      clean,
      false,
      undefined,
      opts.toneInstruct,
      opts.contextHint,
      Boolean(opts.allowSystemFallback),
    );
    return true;
  };

  logEvent({
    level: "info",
    module: "session",
    event: "session.start",
    sessionId,
    runId: traceRunId,
    mode: traceMode,
    msg: `Started ${traceMode} run (${activeModelName || preset.id})`,
    data: {
      provider: preset.id,
      model: activeModelName,
      visionEnabled: effectiveVision,
      interactionMode: settings().interactionMode,
      promptPreview: (liveOriginalGoal || runSessionObj()?.prompt || "").slice(0, 140),
    },
  });

  const triggerSpeculativeCursorPreMove = async (target: {
    x: number;
    y: number;
    coordinateSpace: "normalized" | "logical" | "image";
    screen?: number;
  }) => {
    const resolved = resolveTargetCoords({
      x: target.x,
      y: target.y,
      coordinateSpace: target.coordinateSpace,
      screen: target.screen,
    });
    const useLogical = resolved.coordinateSpace !== "image";
    await Native.mouseAction({
      action: "move",
      x: resolved.coordinateSpace === "image" ? target.x : resolved.logicalX,
      y: resolved.coordinateSpace === "image" ? target.y : resolved.logicalY,
      coordinateSpace: useLogical ? "logical" : "image",
      imageWidth: !useLogical ? resolved.screenMeta?.imageWidth : undefined,
      imageHeight: !useLogical ? resolved.screenMeta?.imageHeight : undefined,
      logicalOriginX: !useLogical ? resolved.screenMeta?.logicalOriginX : undefined,
      logicalOriginY: !useLogical ? resolved.screenMeta?.logicalOriginY : undefined,
      logicalWidth: !useLogical ? resolved.screenMeta?.logicalWidth : undefined,
      logicalHeight: !useLogical ? resolved.screenMeta?.logicalHeight : undefined,
      speed: resolveEffectiveActionSpeed(),
      skipAxProbe: true,
    });
  };

  try {
    while (true) {
      const controlTurnBeatId = ++controlBeatSeq;
      activeControlBeatId = controlTurnBeatId;
      let controlTurnSuperseded = false;
      let controlStepMutatedScreen = false;
      let controlStepLaunchedApp = false;
      const advanceControlBeat = (reason: string) => {
        if (controlTurnBeatId > 1 && !controlTurnSuperseded && controlSpeechScheduler) {
          controlTurnSuperseded = true;
          controlSpeechScheduler.supersedeOlderBeats(controlTurnBeatId, reason);
        }
      };

      const executeControlToolWithVisualSync = async (
        tc: ToolCall,
        onDriftHalt?: () => void,
      ): Promise<ToolExecOutcome> => {
        if (controlVisualSync && isVisibleDesktopActionTool(tc.name)) {
          const guard = await controlVisualSync.checkPreActionGuard({
            toolName: tc.name,
            stepAlreadyMutatedScreen: controlStepMutatedScreen,
            batchLaunchedApp: controlStepLaunchedApp,
          });
          if (!guard.allow) {
            onDriftHalt?.();
            advanceControlBeat("visual_drift_guard");
            const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
            if (fresh) {
              controlVisualSync.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
            }
            return {
              ok: false,
              summary: "画面已变化，已暂停盲操作并同步最新画面",
              content: JSON.stringify({
                ok: false,
                visualDrift: true,
                kind: guard.kind,
                reason: guard.reason,
                currentFrontmostApp: fresh?.frontmostApp || guard.pulse?.frontmostApp || lastFrontmostApp,
              }),
              images: fresh?.images,
            };
          }
        }
        const trackSelfVisual = Boolean(controlVisualSync && isVisibleDesktopActionTool(tc.name));
        if (trackSelfVisual) controlVisualSync!.beginSelfAction(tc.name);
        try {
          const runMotorAction = () => executeTool(tc.name, tc.arguments, signalRef);
          let res: ToolExecOutcome;
          if (isVisibleDesktopActionTool(tc.name)) {
            const busOutcome = await controlHandBus.enqueue<ToolExecOutcome>({
              id: tc.id,
              beatId: activeControlBeatId,
              toolName: tc.name,
              label: typeof tc.arguments.label === "string" ? tc.arguments.label : undefined,
              weight: normalizeBrushWeight(tc.arguments.weight),
              softLiftCapable: isSoftLiftCapableTool(tc.name),
              interruptible: true,
              execute: runMotorAction,
            });
            if (busOutcome.status === "error") throw busOutcome.error;
            if (busOutcome.status === "superseded" || busOutcome.status === "aborted") {
              const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
              return {
                ok: false,
                summary: "画面或指令已更新，已平滑收手并同步最新画面",
                content: JSON.stringify({ ok: false, superseded: true }),
                images: fresh?.images,
              };
            }
            res = busOutcome.value!;
            if (busOutcome.softLifted) {
              const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
              if (fresh) {
                controlVisualSync?.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
              }
              res = {
                ...res,
                summary: `${res.summary}（中途平滑收锋）`,
                images: fresh?.images ?? res.images,
              };
            }
          } else {
            res = await runMotorAction();
          }
          if (res.ok && isVisibleDesktopActionTool(tc.name)) {
            controlStepMutatedScreen = true;
            if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) controlStepLaunchedApp = true;
            if (tc.name === "annotate_screen") {
              controlVisualSync?.markAnnotationActive(!isVisualTeardownToolCall(tc.name, tc.arguments));
            }
          }
          return res;
        } finally {
          if (trackSelfVisual) {
            controlVisualSync!.endSelfAction({ updatedFrontmostApp: lastFrontmostApp });
          }
        }
      };
      if (signalRef.aborted || runId !== activeRunId) {
        if (runId === activeRunId) {
          agentStatus.set("idle");
          agentStatusText.set("已停止");
        }
        return;
      }

      // Hot-refresh Skills / MCP tools / Agent prompt if workspace, Execution/Voice mode, or unlocked toolsets updated
      const curCtxVer = workspaceContextVersion();
      const curControlVoiceMode = isVoiceInteractionMode();
      if (
        curCtxVer !== lastContextVersion ||
        curControlVoiceMode !== lastControlVoiceMode ||
        activeToolsetChangedFlag
      ) {
        lastContextVersion = curCtxVer;
        lastControlVoiceMode = curControlVoiceMode;
        activeToolsetChangedFlag = false;
        tools = buildControlTools(curControlVoiceMode);
        promptParts = buildSystemPromptParts(
          effectiveVision,
          false,
          liveOriginalGoal || runSessionObj()?.prompt || "",
          sessionId,
        );
        baseSystemPrompt = buildSystemPrompt(
          effectiveVision,
          false,
          liveOriginalGoal || runSessionObj()?.prompt || "",
          sessionId,
        );
      }

      // Inject any mid-flight user steering messages queued while Halo was executing tools
      if (livePendingSteers.length > 0) {
        const steers = livePendingSteers.splice(0, livePendingSteers.length);
        const mergedSteer = steers.join("\n");
        agentStatusText.set("按引导调整中…");
        setCursorStatus("按引导调整…", undefined, "spinner");
        const steerMsg = await captureObservationMessage(
          `[用户中途实时修改/调整指令 — 请立刻采纳，直接修改剩余步骤并调用 update_plan 更新计划，严禁拒绝或反问]: ${mergedSteer}`,
        );
        if (signalRef.aborted || runId !== activeRunId) return;
        liveMessages.push(steerMsg);
      }

      turnCount += 1;
      const traceTurnId = createTurnId(traceRunId, turnCount);
      patchActiveLogContext({ turnId: traceTurnId, step: turnCount });

      // Refresh control provider slot (model / thinkingLevel) so mid-task setting edits take effect immediately.
      const latestCtrl = getControlProvider();
      preset = latestCtrl.preset;
      creds = latestCtrl.creds;

      // Always heal history before compaction/model call to guarantee valid tool_calls pairing.
      // Long tasks have NO hard step limit; rolling context compaction keeps memory & tokens bounded indefinitely.
      liveMessages = sanitizeMessageHistory(liveMessages);

      const compacted = await compactConversationIfNeeded({
        preset,
        creds,
        baseSystemPrompt,
        messages: liveMessages,
        existingSummary: liveMemorySummary,
        compactedCount: liveCompactedCount,
        originalGoal: liveOriginalGoal,
        plan: liveTaskPlan(),
        signal: signalRef,
      });

      if (compacted.usage) {
        recordSessionTokenUsage(sessionId, compacted.usage, activeModelName, {
          baseUrl: resolveEffectiveBaseUrl(preset, creds),
          defaultBaseUrl: preset.defaultBaseUrl,
          providerId: preset.id,
        });
      }
      if (signalRef.aborted || runId !== activeRunId) return;

      liveMessages = compacted.messages;
      if (compacted.compacted) {
        liveMemorySummary = compacted.memorySummary;
        liveCompactedCount = compacted.compactedCount;
        schedulePersistContinuousConversation();
        logEvent({
          level: "info",
          module: "session",
          event: "context.compacted",
          sessionId,
          runId: traceRunId,
          turnId: traceTurnId,
          step: turnCount,
          mode: traceMode,
          ok: true,
          msg: `Auto-compacted long-task context (${compacted.compactedCount} msgs archived)`,
          data: {
            compactedCount: compacted.compactedCount,
            remainingMessages: liveMessages.length,
            summaryChars: liveMemorySummary.length,
          },
        });
      }

      const currentSession = runSessionObj();
      const recorded = currentSession?.recordedSteps.length ?? 0;
      const planCursorLabel = buildPlanProgressLabel("思考中…");
      agentStatusText.set(
        liveTaskPlan().length > 0
          ? planCursorLabel
          : recorded > 0
            ? `${activeModelName} · 已记录 ${recorded} 步`
            : activeModelName || "执行中…",
      );
      setCursorStatus(planCursorLabel, undefined, "spinner");

      const controlExecutionMode = !isVoiceInteractionMode();
      if (turnCount === 1 && controlExecutionMode && getDecisionProvider().configured) {
        const laneDecision = await judgeTurnExecutionLane({
          sessionId,
          goal: liveOriginalGoal || runSessionObj()?.prompt || "",
          frontmostApp: lastFrontmostApp,
          signal: signalRef,
        }).catch(() => null);
        if (laneDecision?.confident) {
          controlDualSpeed.applyDecisionLaneVerdict(laneDecision.lane);
        }
      }
      const controlSpeedChoice = controlDualSpeed.resolveThinkingLevel({
        executionMode: controlExecutionMode,
        fastThinkingLevel: latestCtrl.fastThinkingLevel,
        deepThinkingLevel: latestCtrl.thinkingLevel,
      });
      const controlEscalationNote = controlDualSpeed.consumeEscalationNote();
      const controlPromptCacheKey = `halo:continuous:${controlExecutionMode ? "exec" : "voice"}`;
      // In Execution Mode, avoid repeating `originalGoal` inside a moving trailing `[Runtime Context]`
      // so normal steps have `dynamicTail === ""` -> 100% pure append-only Prefix KV-Cache reuse!
      const splitPrompt = buildSplitSystemPrompt(promptParts.staticPrefix, liveMemorySummary, {
        originalGoal: controlExecutionMode ? "" : liveOriginalGoal,
        plan: liveTaskPlan(),
        extraDynamicSections: [
          ...promptParts.dynamicSections,
          controlEscalationNote,
        ].filter(Boolean),
      });

      let response;
      let streamBubbleId: string | null = null;
      let streamRawText = "";
      let lastStreamPaintAt = 0;
      let streamFlushTimer: ReturnType<typeof setTimeout> | null = null;

      const flushStreamPreview = () => {
        if (streamFlushTimer) {
          clearTimeout(streamFlushTimer);
          streamFlushTimer = null;
        }
        if (signalRef.aborted || runId !== activeRunId) return;
        const cleanPreview = parseVoiceToneTag(
          parseTimingTag(parsePointTag(streamRawText).spokenText).cleanText,
        )
          .cleanText.replace(/\[(?:POINT|TONE|TIMING)[^\]]*$/i, "")
          .trim();
        if (!cleanPreview) return;
        lastStreamPaintAt = Date.now();
        if (!streamBubbleId) {
          streamBubbleId = appendTimeline({
            kind: "assistant",
            title: cleanPreview,
          });
        } else {
          updateTimelineTitle(streamBubbleId, cleanPreview);
        }
      };

      const llmStartedAt = Date.now();
      let llmFirstDeltaAt = 0;
      let llmCompactedRetry = false;
      const onTextDelta = (delta: string) => {
        if (!delta || signalRef.aborted || runId !== activeRunId) return;
        if (!llmFirstDeltaAt) llmFirstDeltaAt = Date.now();
        streamRawText += delta;
        const elapsed = Date.now() - lastStreamPaintAt;
        if (elapsed >= 65) {
          flushStreamPreview();
        } else if (!streamFlushTimer) {
          streamFlushTimer = setTimeout(flushStreamPreview, 65 - elapsed);
        }
      };

      const onToolCallStart = (toolName: string) => {
        if (signalRef.aborted || runId !== activeRunId) return;
        if (!llmFirstDeltaAt) llmFirstDeltaAt = Date.now();
        const label = friendlyToolStatus(toolName);
        agentStatusText.set(label);
        setCursorStatus(label, undefined, "spinner");
      };

      const controlStepAbort = new AbortController();
      currentControlStepAbort = controlStepAbort;
      const onParentAbortForControl = () => controlStepAbort.abort("cancelled");
      signalRef.addEventListener("abort", onParentAbortForControl, { once: true });

      // Streaming ActionQueue: begins executing eligible desktop/stateful commands
      // the instant SSE finishes decoding their arguments — overlapping LLM decoding with 120Hz
      // Streaming ActionQueue: overlaps LLM SSE tool-call decoding with sequential local execution
      // with zero artificial batch cutoffs or conflict barriers.
      let streamSeenParallelReadOnly = false;
      const streamActionQueue = new StreamingActionQueue<ToolExecOutcome>({
        signal: controlStepAbort.signal,
        canStreamExecute: (tc) => {
          if (streamSeenParallelReadOnly) return false;
          if (isConcurrentSafeTool(tc.name)) {
            streamSeenParallelReadOnly = true;
            return false;
          }
          if (assessToolRisk(tc.name, tc.arguments).requiresConfirmation) return false;
          if (!controlExecutionMode) {
            const activeCtrlSched = controlSpeechScheduler as LiveSpeechBeatScheduler | null;
            if (
              (spokeInPreviousToolTurn ||
                outcomeSpeaking() ||
                isLocalSpeechBusy() ||
                Boolean(activeCtrlSched?.hasPendingWork())) &&
              (isVisibleDesktopActionTool(tc.name) ||
                isVisualTeardownToolCall(tc.name, tc.arguments))
            ) {
              return false;
            }
          }
          return true;
        },
        executor: async (tc) => {
          if (isVisibleDesktopActionTool(tc.name)) {
            advanceControlBeat("control_stream_action");
          }
          batch(() => {
            if (replayStage() === "intent") {
              replayStage.set("steps");
            }
            agentStatusText.set(friendlyToolStatus(tc.name));
          });
          return executeControlToolWithVisualSync(tc, () => streamActionQueue.haltPending());
        },
      });

      const controlSpecCursor = new SpeculativeCursorController({
        canPreMove: () =>
          !signalRef.aborted &&
          !controlStepAbort.signal.aborted &&
          !takeoverPausedInRun &&
          runId === activeRunId &&
          !streamActionQueue.hasStreamedActions,
        performPreMove: triggerSpeculativeCursorPreMove,
      });

      const onToolCallDelta = (toolName: string, partialArgsJson: string, index: number) => {
        if (signalRef.aborted || controlStepAbort.signal.aborted || runId !== activeRunId) return;
        controlSpecCursor.onToolCallDelta(toolName, partialArgsJson, index);
      };

      const onToolCallReady = (tc: ToolCall) => {
        if (signalRef.aborted || controlStepAbort.signal.aborted || runId !== activeRunId) return;
        if (!llmFirstDeltaAt) llmFirstDeltaAt = Date.now();
        controlSpecCursor.dispose();
        streamActionQueue.enqueueFromStream(tc);
      };

      try {
        response = await callModel({
          preset,
          creds,
          systemPrompt: splitPrompt.staticPrefix,
          systemPromptDynamic: splitPrompt.dynamicTail || undefined,
          promptCacheKey: controlPromptCacheKey,
          messages: liveMessages,
          tools,
          thinkingLevelOverride: controlSpeedChoice.level,
          signal: controlStepAbort.signal,
          onTextDelta,
          onToolCallStart,
          onToolCallDelta,
          onToolCallReady,
        });
      } catch (callErr) {
        controlSpecCursor.dispose();
        streamActionQueue.haltPending();
        if (streamFlushTimer) {
          clearTimeout(streamFlushTimer);
          streamFlushTimer = null;
        }
        if (
          (controlStepAbort.signal.aborted && controlStepAbort.signal.reason === "human_takeover") ||
          takeoverPausedInRun
        ) {
          pauseControlRunForTakeover();
          return;
        }
        // Mid-run user steering aborted this stale LLM turn: immediately loop around to consume
        // `livePendingSteers` + fresh screen frame without losing task context or plan!
        if (
          controlStepAbort.signal.aborted &&
          controlStepAbort.signal.reason === "steered" &&
          !signalRef.aborted &&
          runId === activeRunId
        ) {
          continue;
        }
        if (!signalRef.aborted && runId === activeRunId && isContextOverflowError(callErr)) {
          llmCompactedRetry = true;
          logEvent({
            level: "warn",
            module: "llm",
            event: "llm.context_overflow_retry",
            sessionId,
            runId: traceRunId,
            turnId: traceTurnId,
            step: turnCount,
            mode: traceMode,
            msg: `Context overflow on ${activeModelName || preset.id}; compacting & retrying`,
            data: { provider: preset.id, model: activeModelName },
          });
          streamRawText = "";
          agentStatusText.set("整理对话记录…");
          setCursorStatus("整理上下文…");
          const forced = await compactConversationIfNeeded({
            preset,
            creds,
            baseSystemPrompt,
            messages: liveMessages,
            existingSummary: liveMemorySummary,
            compactedCount: liveCompactedCount,
            originalGoal: liveOriginalGoal,
            plan: liveTaskPlan(),
            signal: controlStepAbort.signal,
            force: true,
          });
          if (forced.usage) {
            recordSessionTokenUsage(sessionId, forced.usage, activeModelName, {
              baseUrl: resolveEffectiveBaseUrl(preset, creds),
              defaultBaseUrl: preset.defaultBaseUrl,
              providerId: preset.id,
            });
          }
          if (signalRef.aborted || runId !== activeRunId) return;
          if (controlStepAbort.signal.aborted && controlStepAbort.signal.reason === "steered") {
            continue;
          }
          liveMessages = forced.messages;
          liveMemorySummary = forced.memorySummary;
          liveCompactedCount = forced.compactedCount;
          schedulePersistContinuousConversation();
          setCursorStatus(buildPlanProgressLabel("思考中…"));
          const retrySplit = buildSplitSystemPrompt(promptParts.staticPrefix, liveMemorySummary, {
            originalGoal: liveOriginalGoal,
            plan: liveTaskPlan(),
            extraDynamicSections: promptParts.dynamicSections,
          });
          response = await callModel({
            preset,
            creds,
            systemPrompt: retrySplit.staticPrefix,
            systemPromptDynamic: retrySplit.dynamicTail,
            messages: liveMessages,
            tools,
            signal: controlStepAbort.signal,
            onTextDelta,
            onToolCallStart,
          });
        } else {
          logEvent({
            level: "error",
            module: "llm",
            event: "llm.call_error",
            sessionId,
            runId: traceRunId,
            turnId: traceTurnId,
            step: turnCount,
            mode: traceMode,
            ok: false,
            durationMs: Date.now() - llmStartedAt,
            msg: `Model call failed (${preset.id}/${activeModelName})`,
            data: { provider: preset.id, model: activeModelName, thinkingLevel: creds.thinkingLevel },
            error: callErr,
          });
          throw callErr;
        }
      } finally {
        signalRef.removeEventListener("abort", onParentAbortForControl);
        if (currentControlStepAbort === controlStepAbort) {
          currentControlStepAbort = null;
        }
        if (streamFlushTimer) {
          clearTimeout(streamFlushTimer);
          streamFlushTimer = null;
        }
      }

      controlInputGuard.recordLlmRtt(Date.now() - llmStartedAt);
      logEvent({
        level: "info",
        module: "llm",
        event: "llm.call",
        sessionId,
        runId: traceRunId,
        turnId: traceTurnId,
        step: turnCount,
        mode: traceMode,
        ok: true,
        durationMs: Date.now() - llmStartedAt,
        msg: `${activeModelName || preset.id} replied (${response.toolCalls.length} tools, ${Date.now() - llmStartedAt}ms)`,
        data: {
          provider: preset.id,
          model: activeModelName,
          thinkingLevel: controlSpeedChoice.level,
          speedLane: controlSpeedChoice.lane,
          ...(llmFirstDeltaAt ? { ttftMs: llmFirstDeltaAt - llmStartedAt } : {}),
          ...(response.usage
            ? {
                inputTokens: response.usage.inputTokens,
                outputTokens: response.usage.outputTokens,
                cachedTokens: response.usage.cachedTokens ?? 0,
              }
            : {}),
          toolCalls: response.toolCalls.map((t) => t.name).slice(0, 8),
          ...(llmCompactedRetry ? { compacted: true } : {}),
        },
      });

      if (response.usage) {
        recordSessionTokenUsage(sessionId, response.usage, activeModelName, {
          baseUrl: resolveEffectiveBaseUrl(preset, creds),
          defaultBaseUrl: preset.defaultBaseUrl,
          providerId: preset.id,
        });
      }
      if (signalRef.aborted || runId !== activeRunId) return;

      const parsedPoint = parsePointTag(response.text);
      const parsedTiming = parseTimingTag(parsedPoint.spokenText);
      const parsedTone = parseVoiceToneTag(parsedTiming.cleanText);
      const displayText = parsedTone.cleanText;

      if (displayText) {
        if (streamBubbleId) {
          updateTimelineTitle(streamBubbleId, displayText);
        } else {
          appendTimeline({
            kind: "assistant",
            title: displayText,
          });
        }
      }

      liveMessages.push({
        role: "assistant",
        text: displayText || response.text,
        toolCalls: response.toolCalls.length > 0 ? response.toolCalls : undefined,
      });
      if (response.toolCalls.length === 0) {
        schedulePersistContinuousConversation();
      }

      if (parsedPoint.x !== null && parsedPoint.y !== null) {
        pointedToTarget = triggerCursorPointFromTag(parsedPoint, undefined, sessionId);
      }

      if (response.toolCalls.length === 0) {
        // Mark any still-in-progress plan steps cleanly if the model wrapped up
        if (liveTaskPlan().some((st) => st.status === "in_progress")) {
          liveTaskPlan.update((prev) =>
            prev.map((st) => (st.status === "in_progress" ? { ...st, status: "done" } : st)),
          );
        }
        if (displayText) {
          saveSessionOutcome(sessionId, displayText);
        }
        const prePromoteSession = runSessionObj();
        const recordedStepCount = prePromoteSession?.recordedSteps.length ?? 0;
        const shouldPersist =
          isSessionPersisted(sessionId) ||
          shouldPersistTaskAsAction({
            recordedStepCount,
            usedSubstantiveTool: runUsedSubstantiveTool,
            usedWebSearch: runUsedWebSearch,
            planStepCount: liveTaskPlan().length,
            turnCount,
            outcomeText: displayText || prePromoteSession?.lastOutcome || "",
          });
        if (shouldPersist) {
          promoteEphemeralAgent(sessionId, recordedStepCount > 0 ? "desktop" : "deep");
        }
        if (displayText) {
          const completedSession = runSessionObj();
          schedulePostTaskEvolution({
            session: isSessionPersisted(sessionId) ? completedSession : null,
            userPrompt: liveOriginalGoal || completedSession?.prompt || "",
            assistantReply: displayText,
            usedWebSearch: runUsedWebSearch,
            usedWebFetch: runUsedWebFetch,
            fetchedSources: runFetchedSources,
            hadUserCorrection: liveHadUserCorrection,
            correctionNotes: [...liveCorrectionNotes],
            recoveredFromErrors: runHadToolFailure,
            onUsage: (u, bgModel) =>
              recordSessionTokenUsage(sessionId, u, bgModel, { isBackground: true }),
          });
        }
        const completedNow = Date.now();
        const completedSession = runSessionObj();
        lastCompletedAt = completedNow;
        lastCompletedApp = lastFrontmostApp;
        recordTaskEcho({
          sessionId,
          prompt: liveOriginalGoal || completedSession?.prompt || "",
          outcome: displayText || completedSession?.lastOutcome || "",
          app: lastFrontmostApp,
          completedAt: completedNow,
        });
        playSfx("done");
        if (displayText && !spokeInPreviousToolTurn) {
          const lastUserText =
            liveOriginalGoal ||
            ([...liveMessages].reverse().find((m) => m.role === "user")?.text ?? "");
          // If an earlier tool call already traced an annotation, gently extend its hold
          // WITHOUT re-drawing or flashing it from scratch!
          if (lastAnnotatedTarget && parsedPoint.x === null) {
            setCursorCircleHoldActive(true);
            refreshVirtualCursorCircleHold(5.6);
          }
          if (isVoiceInteractionMode()) {
            handoffToSpeech = true;
            const spokenText = extractSpokenSummary(displayText) || displayText;
            speakControlBeat(spokenText, {
              beatId: controlTurnBeatId,
              droppable: false,
              toneInstruct: parsedTone.toneInstruct ?? undefined,
              contextHint: lastUserText,
              allowSystemFallback: forceSpeakOutcome,
            });
          } else if (!lastAnnotatedTarget && !pointedToTarget) {
            const mainState = Window.get("main")?.state();
            const mainVisibleAndFocused = Boolean(mainState?.visible && mainState?.focused);
            if (!mainVisibleAndFocused) {
              void showSilentVisualFallbackNote(displayText);
            }
          }
        }
        if (runId === activeRunId) {
          replayStage.set("idle");
          if (!signalRef.aborted) {
            agentStatus.set("idle");
            agentStatusText.set("已完成");
            if (!handoffToSpeech && !pointedToTarget && !lastAnnotatedTarget) {
              flashCursorStatus("已完成");
            }
          }
        }
        logEvent({
          level: "info",
          module: "session",
          event: "session.complete",
          sessionId,
          runId: traceRunId,
          mode: traceMode,
          ok: true,
          durationMs: Date.now() - runStartedAt,
          msg: `Completed ${traceMode} run in ${turnCount} turn(s)`,
          data: { turns: turnCount, recordedSteps: recordedStepCount, hadToolFailure: runHadToolFailure },
        });
        return;
      }

      // Reset per-turn simultaneous-speech guard whenever a new tool batch begins
      spokeInPreviousToolTurn = false;
      let ranGuiMutationInBatch = false;
      let ranAppLaunchInBatch = false;
      let ranWaitInBatch = false;
      let capturedScreenAfterGuiMutation = false;
      let controlExecutedGuiCount = 0;
      let controlLastGuiToolName: string | undefined;
      let controlLastGuiToolArgs: Record<string, unknown> | undefined;
      let controlLastGuiHitRole: string | undefined;
      let controlBatchFrontmostChanged = false;
      let controlBatchGuiTrace: GuiActionTraceMeta | null = null;
      let controlBatchGuiOk = true;
      const controlFrontmostBefore = lastFrontmostApp;

      const toolGroups = partitionToolCallBatch(response.toolCalls);
      let processedCount = 0;

      for (const group of toolGroups) {
        if (signalRef.aborted || runId !== activeRunId) {
          appendMissingToolPlaceholders(
            response.toolCalls.slice(processedCount),
            "Task stopped by user before tool execution.",
          );
          if (runId === activeRunId) {
            batch(() => {
              agentStatus.set("idle");
              agentStatusText.set("已停止");
            });
          }
          return;
        }

        // If the user sent a live steering edit mid-batch, skip obsolete remaining tools immediately!
        if (processedCount > 0 && livePendingSteers.length > 0) {
          appendMissingToolPlaceholders(
            response.toolCalls.slice(processedCount),
            "User updated the task mid-run; skipped remaining obsolete tools to adapt immediately.",
          );
          break;
        }

        // High-concurrency read-only tool group (parallel web_search / web_fetch / kb_search / get_ui_tree)
        if (group.parallel && group.calls.length >= 2) {
          batch(() => {
            if (replayStage() === "intent") {
              replayStage.set("steps");
            }
            agentStatusText.set(`并行执行 ${group.calls.length} 项查询…`);
          });
          // Register each concurrent tool as its own slot so the cursor displays ONE compact line + `+N` badge
          clearCursorActivity("fg_task");
          for (const tc of group.calls) {
            const hint = cursorHintForTool(tc.name, tc.arguments) ?? friendlyToolStatus(tc.name);
            setCursorActivity({
              id: `tool:${tc.id}`,
              label: hint,
              mode: "spinner",
              priority: CURSOR_PRIORITY.FOREGROUND_TASK,
              keepDetached: true,
              isWork: true,
            });
          }

          const settled = await runWithConcurrencyLimit(
            group.calls,
            MAX_CONCURRENT_TOOLS,
            async (tc) => {
              try {
                const res = await executeTool(tc.name, tc.arguments, signalRef, {
                  skipCursorHint: true,
                });
                return { tc, result: res, error: null as unknown };
              } catch (err) {
                return { tc, result: null as ToolExecOutcome | null, error: err };
              } finally {
                clearCursorActivity(`tool:${tc.id}`);
              }
            },
          );
          clearCursorActivitiesByPrefix("tool:");
          if (runId !== activeRunId) return;

          batch(() => {
            for (const entry of settled) {
              const { tc, result, error } = entry;
              if (error || !result) {
                const msg = error instanceof Error ? error.message : String(error ?? "Tool execution failed");
                runHadToolFailure = true;
                appendTimeline({ kind: "tool", title: `${tc.name} 失败`, detail: msg, ok: false });
                liveMessages.push({
                  role: "tool",
                  toolCallId: tc.id,
                  toolName: tc.name,
                  content: JSON.stringify({ error: msg }),
                });
                continue;
              }
              if (tc.name === "capture_screen" && result.ok && ranGuiMutationInBatch) {
                capturedScreenAfterGuiMutation = true;
              }
              if (isSubstantiveActionTool(tc.name)) {
                runUsedSubstantiveTool = true;
                promoteEphemeralAgent(sessionId, "deep");
              }
              if (tc.name === "web_search" && result.ok) {
                runUsedWebSearch = true;
              } else if (tc.name === "web_fetch" && result.ok) {
                runUsedWebFetch = true;
                try {
                  const parsedFetch = JSON.parse(result.content) as {
                    title?: string;
                    url?: string;
                    content?: string;
                  };
                  if (parsedFetch.url && parsedFetch.content && runFetchedSources.length < 3) {
                    runFetchedSources.push({
                      title: parsedFetch.title || parsedFetch.url,
                      url: parsedFetch.url,
                      content: parsedFetch.content.slice(0, 12_000),
                    });
                  }
                } catch {
                  // Ignore non-JSON fetch output
                }
              }
              if (!result.ok) {
                runHadToolFailure = true;
              }
              appendTimeline({
                kind: "tool",
                title: result.summary,
                ok: result.ok,
              });
              liveMessages.push({
                role: "tool",
                toolCallId: tc.id,
                toolName: tc.name,
                content: result.content,
                images: result.images,
              });
            }
          });

          processedCount += group.calls.length;
          continue;
        }

        const tc = group.calls[0];
        const tcIdx = processedCount;
        processedCount += 1;

        const streamedPromise = streamActionQueue.getPromise(tc.id);

        if (!tc.name || tc.parseError) {
          const errDetail = tc.parseError || "Tool call name was empty";
          appendTimeline({
            kind: "tool",
            title: `${tc.name || "工具"} 参数解析失败`,
            detail: errDetail,
            ok: false,
          });
          liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name || "unknown",
            content: JSON.stringify({
              error: errDetail,
              hint: "Retry with valid JSON object arguments matching the tool schema.",
            }),
          });
          continue;
        }

        let result: ToolExecOutcome;
        let readyToStartMs = 0;
        let executionMs = 0;
        try {
          if (streamedPromise) {
            const settled = await streamedPromise;
            if (runId !== activeRunId) return;
            readyToStartMs = settled.timing.readyToStartMs;
            executionMs = settled.timing.executionMs;
            if (settled.status === "cancelled") {
              appendMissingToolPlaceholders(
                response.toolCalls.slice(tcIdx),
                "Task stopped by user before tool execution.",
              );
              return;
            }
            if (settled.status === "error") {
              throw settled.error ?? new Error("Streamed tool execution failed");
            }
            result = settled.value!;
          } else {
            batch(() => {
              if (replayStage() === "intent") {
                replayStage.set("steps");
              }
              agentStatusText.set(friendlyToolStatus(tc.name));
            });
            // Control Mode speech-action sync (Voice Mode only; Execution Mode fires with 0ms speech barrier):
            const activeCtrlSched = controlSpeechScheduler as LiveSpeechBeatScheduler | null;
            const controlSpeechActive =
              !controlExecutionMode &&
              (Boolean(activeCtrlSched?.hasPendingWork()) ||
                isLocalSpeechBusy() ||
                spokeInPreviousToolTurn ||
                outcomeSpeaking());
            if (
              !controlExecutionMode &&
              (isVisualTeardownToolCall(tc.name, tc.arguments) ||
                tc.arguments?.wait_for_speech === true ||
                (isVisibleDesktopActionTool(tc.name) && controlSpeechActive))
            ) {
              if (controlSpeechScheduler) {
                await waitForLocalSpeechIdle(180_000, signalRef, {
                  minGraceMs: 220,
                  settleQuietMs: 240,
                });
              } else if (spokeInPreviousToolTurn || outcomeSpeaking()) {
                await waitForStandaloneSpeechIdle(180_000, signalRef);
              }
              if (signalRef.aborted || runId !== activeRunId) {
                appendMissingToolPlaceholders(
                  response.toolCalls.slice(tcIdx),
                  "Task stopped by user before tool execution.",
                );
                return;
              }
              if (isVisibleDesktopActionTool(tc.name)) {
                advanceControlBeat("control_action");
              }
            } else if (isVisibleDesktopActionTool(tc.name)) {
              advanceControlBeat("control_action");
            }
            const tExec0 = Date.now();
            result = await executeControlToolWithVisualSync(tc);
            executionMs = Math.max(0, Date.now() - tExec0);
            if (runId !== activeRunId) return;
          }

          controlInputGuard.recordConfirmedCommand({
            id: tc.id,
            tool: tc.name,
            summary: result.summary,
            ok: result.ok,
            readyToStartMs,
            executionMs,
          });

          if (result.ok && isGuiStateMutationTool(tc.name)) {
            ranGuiMutationInBatch = true;
            hasRunGuiActionInRun = true;
            ensureTakeoverWatcher();
            controlExecutedGuiCount += 1;
            controlLastGuiToolName = tc.name;
            controlLastGuiToolArgs = tc.arguments;
            controlLastGuiHitRole = result.guiTrace?.hitRole;
            if (
              result.guiTrace?.windowApp &&
              controlFrontmostBefore &&
              result.guiTrace.windowApp !== controlFrontmostBefore
            ) {
              controlBatchFrontmostChanged = true;
            }
            capturedScreenAfterGuiMutation = tc.name === "screen_sweep_sample" && Boolean(result.images?.length);
            controlBatchGuiOk = result.ok;
            controlBatchGuiTrace = result.guiTrace ?? { tool: tc.name };
            if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) {
              ranAppLaunchInBatch = true;
            }
          } else if (tc.name === "capture_screen" && result.ok && ranGuiMutationInBatch) {
            capturedScreenAfterGuiMutation = true;
          } else if (tc.name === "wait") {
            ranWaitInBatch = true;
          }

          if (isSubstantiveActionTool(tc.name)) {
            runUsedSubstantiveTool = true;
            promoteEphemeralAgent(sessionId, "deep");
          }
          if (tc.name === "web_search" && result.ok) {
            runUsedWebSearch = true;
          } else if (tc.name === "web_fetch" && result.ok) {
            runUsedWebFetch = true;
            try {
              const parsedFetch = JSON.parse(result.content) as {
                title?: string;
                url?: string;
                content?: string;
              };
              if (parsedFetch.url && parsedFetch.content && runFetchedSources.length < 3) {
                runFetchedSources.push({
                  title: parsedFetch.title || parsedFetch.url,
                  url: parsedFetch.url,
                  content: parsedFetch.content.slice(0, 12_000),
                });
              }
            } catch {
              // Ignore non-JSON fetch output
            }
          }
          if (!result.ok) {
            runHadToolFailure = true;
          }

          if (tc.name === "annotate_screen" && result.ok) {
            pointedToTarget = true;
            if (result.annotatedTarget) {
              lastAnnotatedTarget = result.annotatedTarget;
            }
            if (result.spokenText) {
              saveSessionOutcome(sessionId, result.spokenText);
              appendTimeline({
                kind: "assistant",
                title: result.spokenText,
              });
              if (settings().autoSpeakOutcome) {
                spokeInPreviousToolTurn = true;
                speakControlBeat(result.spokenText, {
                  beatId: controlTurnBeatId,
                  droppable: false,
                  contextHint: liveOriginalGoal,
                  allowSystemFallback: forceSpeakOutcome,
                });
              }
            }
          }
          appendTimeline({
            kind: "tool",
            title: result.summary,
            ok: result.ok,
          });
          if (result.ok && result.recordedStep) {
            appendRecordedStep(sessionId, result.recordedStep);
          }

          liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: result.content,
            images: result.images,
          });
        } catch (err) {
          if (
            (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") ||
            takeoverPausedInRun
          ) {
            streamActionQueue.haltPending();
            pauseControlRunForTakeover(response.toolCalls.slice(tcIdx));
            return;
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          appendTimeline({
            kind: "tool",
            title: `${tc.name} 失败`,
            detail: errMsg,
            ok: false,
          });
          liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify({ error: errMsg }),
          });
        }
      }

      if (takeoverPausedInRun && !signalRef.aborted && runId === activeRunId) {
        pauseControlRunForTakeover();
        return;
      }

      // Attach a fresh live screen frame after GUI mutations when the model didn't already call `capture_screen`.
      if (
        ranGuiMutationInBatch &&
        !capturedScreenAfterGuiMutation &&
        effectiveVision &&
        !signalRef.aborted &&
        runId === activeRunId
      ) {
        setCursorStatus("同步画面…", undefined, "spinner");
        const freshFrame = await grabLiveSharedScreenFrame({
          requireFreshAfterAction: true,
          freshWaitBudgetMs: ranAppLaunchInBatch
            ? controlExecutionMode
              ? 520
              : 780
            : controlExecutionMode
              ? 220
              : 380,
        });
        if (freshFrame) {
          controlVisualSync?.onFrameAnchored(freshFrame.frontmostApp, freshFrame.streamSeq);
        }
        const postChanged = Boolean(freshFrame?.screenChanged || freshFrame?.roiChanged);
        controlInputGuard.annotateLatestScreenChange(postChanged);
        controlDualSpeed.recordStepOutcome({
          ranGuiMutation: true,
          screenChanged: postChanged,
          hadToolError: !controlBatchGuiOk,
          toolSignature: response.toolCalls
            .map((tc) => `${tc.name}:${JSON.stringify(tc.arguments ?? {})}`)
            .join("|"),
        });
        if (controlExecutionMode && getDecisionProvider().configured && !signalRef.aborted) {
          void (async () => {
            const pulse = await Native.screenStreamPulse().catch(() => null);
            const verdict = await judgePostActionVisualOutcome({
              sessionId,
              goal: liveOriginalGoal || runSessionObj()?.prompt || "",
              toolName: controlLastGuiToolName || "gui_action",
              toolSummary: controlBatchGuiTrace?.label || controlLastGuiToolName || "desktop action",
              pulse,
              signal: signalRef,
            }).catch(() => null);
            if (verdict?.confident) {
              controlDualSpeed.applyDecisionVisualVerdict(verdict.verdict);
            }
          })();
        }
        if (controlBatchGuiTrace) {
          recordGuiTraceAsync(
            buildGuiTraceEntry({
              mode: "control",
              turnId: turnCount,
              step: turnCount,
              ok: controlBatchGuiOk,
              ...controlBatchGuiTrace,
              frontmostBefore: controlFrontmostBefore || undefined,
              frontmostAfter: freshFrame?.frontmostApp || lastFrontmostApp || undefined,
              frameSource: freshFrame?.frameSource,
              frameAgeMs: freshFrame?.frameAgeMs,
              captureMs: freshFrame?.captureMs,
              frameHash: freshFrame?.frameHash,
              screenChanged: freshFrame?.screenChanged,
              roiChanged: freshFrame?.roiChanged,
            }),
            { sessionId, runId: traceRunId, turnId: traceTurnId },
          );
        }
        if (freshFrame && !signalRef.aborted && runId === activeRunId && liveMessages.length > 0) {
          const lastIdx = liveMessages.length - 1;
          const lastMsg = liveMessages[lastIdx];
          if (lastMsg && lastMsg.role === "tool") {
            const runtimeNote = controlInputGuard.formatTemporalContext({
              frontmostApp: freshFrame.frontmostApp || lastFrontmostApp,
              frontmostWindow: freshFrame.frontmostWindow,
              cursorX: lastCursorPos?.x,
              cursorY: lastCursorPos?.y,
              frameAgeMs: freshFrame.frameAgeMs,
              frameSource: freshFrame.frameSource,
              runStartedAtMs: runStartedAt,
              appMemoryHint: getAppAwareMemoryHintForApp(freshFrame.frontmostApp || lastFrontmostApp),
            });
            const shiftNote = controlVisualSync?.consumePendingShiftNote();
            const streamNote = formatLiveVideoStreamTelemetry({
              motionActive: freshFrame.motionActive,
              quietMs: freshFrame.quietMs,
              lastChangeRatio: freshFrame.lastChangeRatio,
              externalShiftNote: shiftNote,
            });
            liveMessages[lastIdx] = {
              ...lastMsg,
              content: `${lastMsg.content}\n[Live screen frame: ${freshFrame.metaLine}]${streamNote ? `\n${streamNote}` : ""}\n${runtimeNote}`,
              images: freshFrame.images,
            };
          }
        }
      } else if (
        ranWaitInBatch &&
        effectiveVision &&
        !signalRef.aborted &&
        runId === activeRunId &&
        liveMessages.length > 0
      ) {
        const freshFrame = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 350 });
        if (freshFrame && !signalRef.aborted && runId === activeRunId) {
          controlVisualSync?.onFrameAnchored(freshFrame.frontmostApp, freshFrame.streamSeq);
          const lastIdx = liveMessages.length - 1;
          const lastMsg = liveMessages[lastIdx];
          if (lastMsg && lastMsg.role === "tool") {
            const shiftNote = controlVisualSync?.consumePendingShiftNote();
            const streamNote = formatLiveVideoStreamTelemetry({
              motionActive: freshFrame.motionActive,
              quietMs: freshFrame.quietMs,
              lastChangeRatio: freshFrame.lastChangeRatio,
              externalShiftNote: shiftNote,
            });
            liveMessages[lastIdx] = {
              ...lastMsg,
              content: `${lastMsg.content}\n[Live screen frame: ${freshFrame.metaLine}]${streamNote ? `\n${streamNote}` : ""}`,
              images: freshFrame.images,
            };
          }
        }
      } else {
        controlDualSpeed.recordStepOutcome({
          ranGuiMutation: false,
          hadToolError: runHadToolFailure,
          toolSignature: response.toolCalls
            .map((tc) => `${tc.name}:${JSON.stringify(tc.arguments ?? {})}`)
            .join("|"),
        });
      }
    }
  } catch (err) {
    if (runId !== activeRunId) return;
    if (signalRef.aborted) {
      agentStatus.set("idle");
      agentStatusText.set("已停止");
      return;
    }
    const msg = formatFriendlyError(err);
    const disconnectAlert = buildAbnormalDisconnectNotice(err);
    logEvent({
      level: "error",
      module: "session",
      event: "session.error",
      sessionId,
      runId: traceRunId,
      mode: traceMode,
      ok: false,
      durationMs: Date.now() - runStartedAt,
      msg: `Run failed: ${msg}`,
      error: err,
    });
    updateAgent(sessionId, (prev) => ({
      ...prev,
      lastRunId: traceRunId,
      lastErrorSummary: msg.slice(0, 220),
    }));
    lastFailedTaskPrompt = liveOriginalGoal || runSessionObj()?.prompt || "";
    lastCompletedAt = Date.now();
    lastCompletedApp = lastFrontmostApp;
    agentStatus.set("error");
    agentStatusText.set("未能完成");
    flashCursorStatus("未能完成");
    playSfx("error");
    appendTimeline({
      kind: "system",
      title: "执行未能完成",
      detail: msg,
      ok: false,
    });
    if (isVoiceInteractionMode()) {
      void speakTextIfReady(disconnectAlert.spoken, true);
    } else {
      voiceNotice.set({ ok: false, text: disconnectAlert.visual });
    }
  } finally {
    if (activeUnlockedToolGroups === runUnlockedGroups) {
      activeUnlockedToolGroups = null;
      activeToolsetChangedFlag = false;
    }
    stopTakeoverWatcher();
    controlVisualSync?.stop();
    const activeControlScheduler = controlSpeechScheduler as LiveSpeechBeatScheduler | null;
    if (signalRef.aborted || takeoverPausedInRun) {
      activeControlScheduler?.cancelAll();
    } else {
      activeControlScheduler?.disposeWhenIdle();
    }
    if (runId === activeRunId) {
      setSessionDuration(sessionId, Date.now() - runStartedAt);
      if (currentAbort === abortCtrl) {
        currentAbort = null;
      }
      runningSessionId = null;
      pendingReplaceStepsSessionId = null;
      replayStage.set("idle");
      if (pointedToTarget && !lastAnnotatedTarget) {
        setCursorCircleHoldActive(true);
      }
      hideVirtualCursor();
      if (!takeoverPausedInRun) {
        scheduleSpatialCursorDwellRelease(3500);
      }
    }
  }
}

const LIVE_GUI_MUTATION_TOOLS = new Set([
  "mouse_click",
  "mouse_drag",
  "mouse_sketch",
  "mouse_scroll",
  "screen_sweep_sample",
  "keyboard_type",
  "keyboard_hotkey",
  "open_app",
  "open_url",
  "open_path",
]);

/** Visual companion tools (`annotate_screen`, `mouse_sketch`) whose narration can flow alongside drawing. */
const LIVE_VISUAL_COMPANION_TOOLS = new Set([
  "annotate_screen",
  "mouse_sketch",
]);

/** Desktop/app/navigation tools gated by speech pacing under `speak_first`. */
const LIVE_SPEAK_FIRST_GATED_TOOLS = new Set([
  ...LIVE_GUI_MUTATION_TOOLS,
  "mouse_move",
  "annotate_screen",
  "end_voice_session",
]);

/**
 * Returns true when a tool tears down visible content or ends the live session
 * (e.g. clearing on-screen annotations or hanging up), which MUST wait for active
 * speech to finish so visuals never vanish mid-sentence.
 */
export function isVisualTeardownToolCall(
  toolName: string,
  args?: Record<string, unknown>,
): boolean {
  if (toolName === "end_voice_session") return true;
  if (toolName === "annotate_screen") {
    const style = typeof args?.style === "string" ? args.style.trim().toLowerCase() : "";
    return style === "clear" || style === "erase";
  }
  return false;
}

export type PreToolSpeechGate = "wait_idle" | "wait_audio_start_or_backlog" | "none";

/**
 * Unified four-state pre-tool speech synchronization policy (`speak_first` / `visual_first` /
 * `concurrent` / `act_first`) used across live voice and visual companion beats:
 *  - Explicit `wait_for_speech: true` or visual teardown (`board_control(hide/clear)`, `end_voice_session`)
 *    ALWAYS waits for speech idle so content never vanishes mid-sentence.
 *  - Visual presentation tools (`annotate_screen`, `board_present`, `board_annotate`) ALWAYS wait for
 *    any *prior* beat's active speech to finish before drawing the next circle or flipping the board.
 *  - Under `speak_first`, mutating/navigation/click tools wait for speech idle before committing.
 *  - Under `visual_first`, mutating/navigation tools wait for visual narration to finish before leaving.
 *  - Under `concurrent`, GUI/mouse actions perform crisp lead-in onset sync + anti-drift backlog capping.
 *  - Under `act_first`, non-teardown actions execute with 0ms speech delay.
 */
export function decidePreToolSpeechGate(input: {
  timingMode: SpeechTimingMode;
  toolCalls: ReadonlyArray<{ name: string; arguments?: Record<string, unknown> }>;
  hasEnqueuedSpeechInThisStep: boolean;
  hasHeldVisualSpeechInThisStep: boolean;
  priorOrCurrentSpeechBusy: boolean;
  priorBeatSpeechBusy?: boolean;
  executionMode?: boolean;
}): PreToolSpeechGate {
  if (input.executionMode) {
    return "none";
  }
  if (!input.priorOrCurrentSpeechBusy || input.toolCalls.length === 0) {
    return "none";
  }
  if (input.toolCalls.some((tc) => tc.arguments?.wait_for_speech === true)) {
    return "wait_idle";
  }
  if (input.toolCalls.some((tc) => isVisualTeardownToolCall(tc.name, tc.arguments))) {
    return "wait_idle";
  }

  const hasVisualPresentation = input.toolCalls.some((tc) =>
    LIVE_VISUAL_COMPANION_TOOLS.has(tc.name),
  );
  const hasGuiOrMove = input.toolCalls.some(
    (tc) => LIVE_GUI_MUTATION_TOOLS.has(tc.name) || tc.name === "mouse_move",
  );
  const hasSpeakFirstGated = input.toolCalls.some((tc) =>
    LIVE_SPEAK_FIRST_GATED_TOOLS.has(tc.name),
  );
  const hasStrictPostSpeech = input.toolCalls.some(
    (tc) =>
      LIVE_SPEAK_FIRST_GATED_TOOLS.has(tc.name) &&
      !LIVE_VISUAL_COMPANION_TOOLS.has(tc.name),
  );

  // Protect prior beat's speech before drawing a new screen annotation!
  if (hasVisualPresentation) {
    if (
      input.priorBeatSpeechBusy ||
      !input.hasEnqueuedSpeechInThisStep ||
      input.hasHeldVisualSpeechInThisStep
    ) {
      return "wait_idle";
    }
    if (input.timingMode === "speak_first" && hasStrictPostSpeech) {
      return "wait_idle";
    }
    return "wait_audio_start_or_backlog";
  }

  if (input.timingMode === "speak_first" && hasSpeakFirstGated) {
    if (hasStrictPostSpeech || !input.hasEnqueuedSpeechInThisStep) {
      return "wait_idle";
    }
    return "wait_audio_start_or_backlog";
  }

  if (input.timingMode === "visual_first" && hasGuiOrMove) {
    return "wait_idle";
  }

  if (input.timingMode === "concurrent" && hasGuiOrMove) {
    return "wait_audio_start_or_backlog";
  }

  return "none";
}

/**
 * Determines whether a streamed tool call in Live/PTT sessions may start executing mid-SSE
 * before the cloud LLM finishes its turn and before `decidePreToolSpeechGate` runs.
 *
 * - In **Execution Mode** (`executionMode: true`): visible desktop actions stream-execute
 *   immediately as soon as their SSE arguments complete (zero wait for speech or `[DONE]`).
 * - In **Voice Mode** (`executionMode: false`): all visible desktop actions (`mouse_*`,
 *   `keyboard_*`, `open_*`, `screen_sweep_sample`, `annotate_screen`) MUST wait until cloud
 *   thinking/streaming settles and active speech lands cleanly so hands never jump ahead of the mouth.
 */
export function canStreamExecuteVoiceTool(input: {
  toolCall: { name: string; arguments?: Record<string, unknown> };
  sawReadOnlyInStream: boolean;
  hasLiveTurnSteers: boolean;
  requiresConfirmation: boolean;
  executionMode?: boolean;
}): boolean {
  if (input.sawReadOnlyInStream) return false;
  if (isConcurrentSafeTool(input.toolCall.name)) return false;
  if (input.toolCall.name === "end_voice_session") return false;
  if (input.requiresConfirmation) return false;
  if (!input.executionMode) {
    if (isVisibleDesktopActionTool(input.toolCall.name)) return false;
    if (isVisualTeardownToolCall(input.toolCall.name, input.toolCall.arguments)) return false;
    if (input.toolCall.arguments?.wait_for_speech === true) return false;
  }
  if (input.hasLiveTurnSteers) return false;
  return true;
}

const LIVE_APP_LAUNCH_TOOLS = new Set(["open_app", "open_url", "open_path"]);

/** Returns true if a tool mutates desktop GUI state. */
export function isGuiStateMutationTool(toolName: string): boolean {
  return LIVE_GUI_MUTATION_TOOLS.has(toolName);
}

/**
 * Returns true for any visible desktop action (typing in Notes, writing/drawing on screen,
 * clicking, scrolling, moving cursor, launching apps) — all governed by ONE universal
 * human beat-advance speech cadence.
 */
export function isVisibleDesktopActionTool(toolName: string): boolean {
  return (
    LIVE_GUI_MUTATION_TOOLS.has(toolName) ||
    LIVE_VISUAL_COMPANION_TOOLS.has(toolName) ||
    toolName === "mouse_move"
  );
}

/**
 * Strictly read-only, side-effect-free tools that can safely execute concurrently
 * within a multi-tool LLM turn without racing on desktop focus, mouse, or persistent files.
 */
const CONCURRENT_SAFE_TOOLS = new Set([
  "web_search",
  "web_fetch",
  "kb_search",
  "kb_read",
  "memory_search",
  "load_skill",
  // Legacy aliases kept for backwards-compatible tool-batch scheduling tests
  "knowledge_search",
  "knowledge_read",
  "memory_recall",
  "read_skill",
  "clipboard_read",
  "capture_screen",
  "logs_query",
]);

export const MAX_CONCURRENT_TOOLS = 4;

export function isConcurrentSafeTool(toolName: string): boolean {
  return CONCURRENT_SAFE_TOOLS.has(toolName.trim());
}

export interface ToolBatchGroup {
  parallel: boolean;
  calls: ToolCall[];
}

/**
 * Partitions an ordered LLM tool-call batch into execution groups:
 * - Contiguous runs of 2+ valid read-only tools execute concurrently (up to `MAX_CONCURRENT_TOOLS`).
 * - Any stateful / GUI-mutating / invalid tool executes strictly serially in original order,
 *   preserving Action Guard prompts and the single-step GUI visual verification barrier.
 */
export function partitionToolCallBatch(calls: readonly ToolCall[]): ToolBatchGroup[] {
  const groups: ToolBatchGroup[] = [];
  let pendingReadOnly: ToolCall[] = [];

  const flushReadOnly = () => {
    if (pendingReadOnly.length === 0) return;
    groups.push({
      parallel: pendingReadOnly.length >= 2,
      calls: pendingReadOnly,
    });
    pendingReadOnly = [];
  };

  for (const tc of calls) {
    const canParallel = Boolean(tc.name) && !tc.parseError && isConcurrentSafeTool(tc.name);
    if (canParallel) {
      pendingReadOnly.push(tc);
    } else {
      flushReadOnly();
      groups.push({ parallel: false, calls: [tc] });
    }
  }
  flushReadOnly();
  return groups;
}

/** Runs async workers with a bounded concurrency limit while preserving exact input order. */
export async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  const runWorker = async () => {
    while (true) {
      const idx = nextIdx;
      if (idx >= items.length) return;
      nextIdx += 1;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: cap }, () => runWorker()));
  return results;
}

interface LiveSharedScreenFrame {
  images: ImageAttachment[];
  metaLine: string;
  unchanged: boolean;
  screenChanged: boolean;
  roiChanged: boolean;
  frameSource: string;
  frameAgeMs?: number;
  captureMs?: number;
  frameHash?: string;
  streamSeq?: number;
  motionActive?: boolean;
  quietMs?: number;
  lastChangeRatio?: number;
  frontmostApp: string;
  frontmostWindow: string;
}

const EXPLICIT_SCREEN_QUERY_RE =
  /(?:屏幕|画面|界面|页面|窗口|按钮|图标|光标|上面|下面|左边|右边|右上角|左上角|右下角|左下角|这里|那里|这个|那个|帮我看|看一眼|看看现在|当前|报错|日志|代码|表格|图里|点哪|怎么点|在哪|screen|window|page|button|icon|look at|what'?s on|click|where is)/i;

/** Returns true when the user utterance explicitly references or inspects the current screen. */
export function isExplicitScreenQuery(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  return EXPLICIT_SCREEN_QUERY_RE.test(clean);
}

/**
 * Decides whether a live screen frame can safely be deduplicated (skipping duplicate visual tokens)
 * during back-to-back casual speech on a completely static screen, while guaranteeing fresh images
 * whenever pixels changed, the frontmost app changed, or the user explicitly inspects the screen.
 */
export function shouldDedupeLiveScreenFrame(opts: {
  prevFrameHash: string | null;
  prevFrontmostApp: string;
  nextFrameHash?: string;
  nextFrontmostApp: string;
  forceIncludeImage: boolean;
  historyHasImage: boolean;
}): boolean {
  if (opts.forceIncludeImage || !opts.historyHasImage) return false;
  if (!opts.prevFrameHash || !opts.nextFrameHash) return false;
  if (opts.prevFrameHash !== opts.nextFrameHash) return false;
  if (
    opts.prevFrontmostApp &&
    opts.nextFrontmostApp &&
    opts.prevFrontmostApp !== opts.nextFrontmostApp
  ) {
    return false;
  }
  return true;
}

/**
 * Marks or appends the interrupted assistant reply in conversation history so the LLM knows
 * exactly where the user cut in and NEVER continues reciting the unspoken remainder of an old reply.
 */
export function annotateInterruptedAssistantHistory(
  messages: ChatMessage[],
  spokenExcerpt?: string | null,
): ChatMessage[] {
  const marker = "[说到这里被用户插话打断，后半段未播完已作废，直接响应新意图，不要续念旧内容]";
  const cleanExcerpt = (spokenExcerpt ?? "").trim();
  const next = [...messages];
  const lastIdx = next.length - 1;
  const last = lastIdx >= 0 ? next[lastIdx] : null;

  if (last && last.role === "assistant" && (!last.toolCalls || last.toolCalls.length === 0)) {
    if (last.text.includes("被用户插话打断") || last.text.includes("被用户打断")) {
      return next;
    }
    const base = cleanExcerpt || last.text.trim().slice(0, 60);
    next[lastIdx] = {
      ...last,
      text: base ? `${base}… ${marker}` : marker,
    };
    return next;
  }

  if (cleanExcerpt) {
    next.push({
      role: "assistant",
      text: `${cleanExcerpt}… ${marker}`,
    });
  }
  return next;
}

/**
 * Builds an explicit visibility notice whenever macOS reports on-screen windows marked
 * `NSWindowSharingNone` (`kCGWindowSharingNone`), such as WeChat Mac 4.x's main window.
 * macOS WindowServer omits those pixels from all ScreenCaptureKit frames, so warning the
 * vision model prevents clicking windows visible underneath and lets Halo explain cleanly.
 */
export function formatProtectedWindowsNotice(
  protectedWindows?: ProtectedWindowInfo[] | null,
): string {
  if (!Array.isArray(protectedWindows) || protectedWindows.length === 0) {
    return "";
  }
  const items = protectedWindows.map((w) => {
    const app = (w.appName || w.bundleId || "App").trim();
    const titlePart = w.windowTitle && w.windowTitle !== app ? ` ("${w.windowTitle}")` : "";
    const screenPart = w.screenIndex > 1 ? ` on screen ${w.screenIndex}` : "";
    return `${app}${titlePart} at normalized box (${w.normX1},${w.normY1})-(${w.normX2},${w.normY2})${screenPart}`;
  });
  const hasWeChat = protectedWindows.some(
    (w) =>
      w.bundleId.toLowerCase().includes("wechat") ||
      w.appName.includes("微信") ||
      w.appName.toLowerCase().includes("wechat"),
  );
  const wechatTip = hasWeChat
    ? " For WeChat Mac 4.x, tell the user that WeChat's main window enables macOS NSWindowSharingNone privacy hiding, and suggest double-clicking the specific chat to pop it out into a standalone window (which macOS can share cleanly)."
    : " Tell the user that the app enabled macOS NSWindowSharingNone privacy hiding so macOS blocks screen sharing from seeing its window.";
  return `[SCREEN-CAPTURE PROTECTED WINDOW: ${items.join("; ")} — physically ON SCREEN, but hidden from macOS ScreenCaptureKit via NSWindowSharingNone. Pixels visible inside that rectangle belong to windows BEHIND it; DO NOT click them thinking they belong to the protected app!${wechatTip}]`;
}

function weightedScreenNoteLen(s: string): number {
  let w = 0;
  for (const ch of s) {
    if (/\s/.test(ch)) {
      w += 0.35;
    } else if (ch.charCodeAt(0) <= 0x7f) {
      w += 0.55;
    } else {
      w += 1.0;
    }
  }
  return w;
}

function splitLongScreenNoteSegment(segment: string, maxWeighted: number): string[] {
  const trimmed = segment.trim();
  if (!trimmed) return [];
  if (weightedScreenNoteLen(trimmed) <= maxWeighted) return [trimmed];

  const chars = Array.from(trimmed);
  const out: string[] = [];
  let start = 0;

  while (start < chars.length) {
    let acc = 0;
    let idx = start;
    let lastSentenceBreak = -1;
    let lastClauseBreak = -1;

    while (idx < chars.length) {
      const ch = chars[idx];
      const w = /\s/.test(ch) ? 0.35 : ch.charCodeAt(0) <= 0x7f ? 0.55 : 1.0;
      if (acc + w > maxWeighted && idx > start) break;
      acc += w;
      idx += 1;
      const nextCh = chars[idx] ?? "";
      const isSentence =
        /[。！？!?；;]/.test(ch) ||
        (ch === "." && (!nextCh || /\s/.test(nextCh) || !/[0-9A-Za-z]/.test(nextCh)));
      const isClause = /[，,、：:\s]/.test(ch);
      if (acc >= maxWeighted * 0.35) {
        if (isSentence) lastSentenceBreak = idx;
        else if (isClause) lastClauseBreak = idx;
      }
    }

    const cut =
      idx >= chars.length
        ? chars.length
        : lastSentenceBreak > start
          ? lastSentenceBreak
          : lastClauseBreak > start
            ? lastClauseBreak
            : Math.max(start + 1, idx);

    const chunk = chars.slice(start, cut).join("").trim();
    if (chunk) out.push(chunk);
    start = cut;
    while (start < chars.length && /\s/.test(chars[start])) start += 1;
  }

  return out;
}

/**
 * Strips control tags & Markdown formatting cleanly for on-screen glass notes.
 * When `maxChars` is omitted, preserves the full readable text without truncation.
 */
export function formatSilentVisualFallbackText(rawText: string, maxChars?: number): string {
  const stripped = parseVoiceToneTag(parseTimingTag(parsePointTag(rawText).spokenText).cleanText)
    .cleanText
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_#>]+/g, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
  if (!stripped) return "";
  if (typeof maxChars !== "number" || !Number.isFinite(maxChars) || stripped.length <= maxChars) {
    return stripped;
  }
  return `${stripped.slice(0, Math.max(24, maxChars - 1)).trimEnd()}…`;
}

/**
 * Splits long assistant text into multiple comfortable, non-truncated on-screen glass cards
 * along paragraph, bullet-line, and sentence boundaries.
 */
export function splitScreenNoteCards(
  rawText: string,
  opts?: { maxWeightedChars?: number; maxLines?: number; maxCards?: number },
): string[] {
  const cleaned = formatSilentVisualFallbackText(rawText);
  if (!cleaned) return [];
  const budget = Math.max(60, Math.min(260, opts?.maxWeightedChars ?? 135));
  const maxLines = Math.max(2, Math.min(12, opts?.maxLines ?? 5));
  const maxCards = Math.max(1, Math.min(12, opts?.maxCards ?? 8));

  const pieces: string[] = [];
  for (const line of cleaned.split("\n")) {
    pieces.push(...splitLongScreenNoteSegment(line, budget));
  }
  if (pieces.length === 0) return [];

  const cards: string[] = [];
  let curLines: string[] = [];
  let curWeight = 0;

  for (const piece of pieces) {
    const pw = weightedScreenNoteLen(piece);
    if (curLines.length > 0 && (curLines.length >= maxLines || curWeight + pw + 2 > budget)) {
      cards.push(curLines.join("\n"));
      curLines = [];
      curWeight = 0;
    }
    curLines.push(piece);
    curWeight += pw + 2;
  }
  if (curLines.length > 0) {
    cards.push(curLines.join("\n"));
  }

  // Merge tiny orphan trailing card into previous card when comfortable
  if (cards.length >= 2) {
    const lastW = weightedScreenNoteLen(cards[cards.length - 1]);
    const prevW = weightedScreenNoteLen(cards[cards.length - 2]);
    const prevLines = cards[cards.length - 2].split("\n").length;
    if (lastW < 16 && prevW + lastW <= budget * 1.24 && prevLines < maxLines + 1) {
      const tail = cards.pop()!;
      cards[cards.length - 1] = `${cards[cards.length - 1]}\n${tail}`;
    }
  }

  if (cards.length > maxCards) {
    const tail = cards.splice(maxCards - 1).join("\n");
    cards.push(tail);
  }

  return cards;
}

/**
 * Computes comfortable human reading hold time (seconds) based on total text length & card count.
 * Scales generously (8s..45s), complemented by native hover-to-pause in `halo-cursor`.
 */
export function computeAdaptiveNoteHoldSeconds(rawText: string, cardCount = 1): number {
  let units = 0;
  for (const ch of rawText) {
    if (/\s/.test(ch)) units += 0.2;
    else if (ch.charCodeAt(0) <= 0x7f) units += 0.45;
    else units += 1.0;
  }
  const extraCards = Math.max(0, cardCount - 1);
  return Math.max(8, Math.min(45, Math.round((5.5 + units / 6.5 + extraCards * 1.8) * 10) / 10));
}

function estimateFallbackNoteCardHeight(cardText: string, noteW: number, fontSize: number): number {
  const innerW = Math.max(100, noteW - 32);
  const lineH = fontSize * 1.44;
  let totalLines = 0;
  for (const rawLine of cardText.split("\n")) {
    if (!rawLine) {
      totalLines += 1;
      continue;
    }
    let colPx = 0;
    let linesHere = 1;
    for (const ch of rawLine) {
      const adv = ch.charCodeAt(0) <= 0x7f ? fontSize * 0.56 : fontSize * 1.0;
      if (colPx + adv > innerW) {
        colPx = adv;
        linesHere += 1;
      } else {
        colPx += adv;
      }
    }
    totalLines += linesHere;
  }
  return Math.max(1, totalLines) * lineH + 34;
}

/**
 * Automatic visual fallback when "自动播报语音" is disabled:
 * renders full readable text directly on screen via `Native.annotateScreen` (`style: "text"`)
 * across one or more frosted-glass cards with adaptive reading hold time (and hover-to-pause).
 */
export async function showSilentVisualFallbackNote(
  rawText: string,
  opts?: { anchorX?: number; anchorY?: number; holdSeconds?: number },
): Promise<boolean> {
  if (settings().autoSpeakOutcome) return false;
  const cards = splitScreenNoteCards(rawText);
  if (cards.length === 0) return false;
  const activeScreen = lastCaptureScreens[0] ?? lastCaptureMeta;
  const originX = activeScreen?.logicalOriginX ?? 0;
  const originY = activeScreen?.logicalOriginY ?? 0;
  const dispW = Math.max(640, activeScreen?.logicalWidth ?? 1440);
  const dispH = Math.max(480, activeScreen?.logicalHeight ?? 900);
  const noteW = Math.min(420, Math.max(280, Math.round(dispW * 0.28)));
  const fontSize = 17;
  const gap = 12;
  const minX = originX + 36;
  const maxX = Math.max(minX, originX + dispW - noteW - 36);
  const minY = originY + 56;
  const maxY = Math.max(minY + 120, originY + dispH - 56);

  const rawX =
    typeof opts?.anchorX === "number" && Number.isFinite(opts.anchorX)
      ? opts.anchorX
      : lastCursorPos
        ? lastCursorPos.x + 28
        : originX + dispW * 0.58;
  const rawY =
    typeof opts?.anchorY === "number" && Number.isFinite(opts.anchorY)
      ? opts.anchorY
      : cards.length > 1
        ? originY + Math.max(72, dispH * 0.14)
        : lastCursorPos
          ? lastCursorPos.y - 36
          : originY + dispH * 0.22;
  const baseX = Math.round(Math.max(minX, Math.min(maxX, rawX)));
  const baseY = Math.round(Math.max(minY, Math.min(maxY - 90, rawY)));
  const preferLeft = baseX + noteW * 0.5 > originX + dispW * 0.5;
  const holdSeconds =
    typeof opts?.holdSeconds === "number" && Number.isFinite(opts.holdSeconds)
      ? Math.max(2.5, Math.min(60, opts.holdSeconds))
      : computeAdaptiveNoteHoldSeconds(cards.join("\n"), cards.length);

  const spatialToken = beginSpatialCursorAction("写字中…");
  let curX = baseX;
  let curY = baseY;
  let colIdx = 0;
  let anyShown = false;
  try {
    for (let i = 0; i < cards.length; i += 1) {
      const cardText = cards[i];
      const estH = estimateFallbackNoteCardHeight(cardText, noteW, fontSize);
      if (i > 0 && curY + estH > maxY) {
        colIdx += 1;
        const shift = (noteW + gap) * colIdx;
        if (preferLeft) {
          curX = baseX - shift >= minX ? Math.round(baseX - shift) : Math.round(Math.min(maxX, baseX + noteW + gap));
        } else {
          curX = baseX + shift <= maxX ? Math.round(baseX + shift) : Math.round(Math.max(minX, baseX - noteW - gap));
        }
        curY = baseY;
      }

      const res = await Native.annotateScreen({
        x: curX,
        y: Math.round(curY),
        style: "text",
        text: cardText,
        width: noteW,
        color: "ink",
        fontSize,
        holdSeconds,
        keepExisting: i > 0,
        logicalOriginX: originX,
        logicalOriginY: originY,
        logicalWidth: dispW,
        logicalHeight: dispH,
      });
      if (res?.ok === false || res?.cancelled) {
        break;
      }
      anyShown = true;
      curY += estH + gap;
    }
    if (anyShown) {
      lastAnnotateScreenAt = Date.now();
      setCursorCircleHoldActive(true);
      return true;
    }
    return false;
  } catch {
    return anyShown;
  } finally {
    endSpatialCursorAction(spatialToken);
  }
}

/**
 * Grabs a real-time full-screen frame from Halo's persistent SCStream at a single
 * consistent crisp native resolution (up to 1920px 1:1 logical, JPEG 0.84) with ZERO resolution
 * flipping, ZERO window shielding, ZERO display hiding, and ZERO hash-based frame withholding.
 */
async function grabLiveSharedScreenFrame(opts?: {
  requireFreshAfterAction?: boolean;
  freshWaitBudgetMs?: number;
  maxFrameAgeMs?: number;
  /** Retained for call-site compatibility; full crisp 1920px / 0.84 clarity is ALWAYS preserved. */
  liveVoiceFast?: boolean;
}): Promise<LiveSharedScreenFrame | null> {
  const { preset, creds } = getControlProvider();
  if (!creds.visionEnabled) return null;
  // Always keep full sharpest visible resolution across Execution Mode and Voice Mode.
  const maxWidth = 1920;
  const quality = 0.84;
  const maxFrameAgeMs = opts?.requireFreshAfterAction
    ? undefined
    : (opts?.maxFrameAgeMs ?? 400);
  const capStartedAt = Date.now();
  try {
    const cap = await Native.captureScreen(maxWidth, true, {
      useStreamCache: true,
      quality,
      aspectAlign: preset.protocol === "anthropic",
      requireFreshAfterAction: opts?.requireFreshAfterAction ?? false,
      freshWaitBudgetMs: opts?.freshWaitBudgetMs,
      maxFrameAgeMs,
    });
    if (!cap.base64 && (!Array.isArray(cap.screens) || cap.screens.length === 0)) {
      logEvent({
        level: "warn",
        module: "screen",
        event: "screen.frame_empty",
        ok: false,
        durationMs: Date.now() - capStartedAt,
        msg: "Live shared screen frame returned empty",
      });
      return null;
    }
    lastCaptureMeta = {
      imageWidth: cap.imageWidth,
      imageHeight: cap.imageHeight,
      logicalOriginX: cap.logicalOriginX ?? 0,
      logicalOriginY: cap.logicalOriginY ?? 0,
      logicalWidth: cap.logicalWidth,
      logicalHeight: cap.logicalHeight,
    };
    lastCaptureScreens = Array.isArray(cap.screens) ? cap.screens : [];
    lastCompositeLayout = null;
    if (cap.frontmostApp) lastFrontmostApp = cap.frontmostApp;
    if (Number.isFinite(cap.cursorX) && Number.isFinite(cap.cursorY)) {
      lastCursorPos = { x: cap.cursorX, y: cap.cursorY };
    }
    const images: ImageAttachment[] =
      lastCaptureScreens.length > 0
        ? lastCaptureScreens.map((sc) => ({
            base64: sc.base64,
            mimeType: sc.mimeType,
            label: sc.label,
          }))
        : [{ base64: cap.base64, mimeType: cap.mimeType }];
    const screenChanged = cap.screenChanged !== undefined ? Boolean(cap.screenChanged) : true;
    const roiChanged = Boolean(cap.roiChanged);
    const frameSource = cap.frameSource || "scstream_live";
    const statusTag = typeof cap.frameAgeMs === "number"
      ? ` [source=${frameSource}, age=${cap.frameAgeMs}ms]`
      : ` [source=${frameSource}]`;
    const streamTelemetryTag = formatLiveVideoStreamTelemetry({
      motionActive: cap.motionActive,
      quietMs: cap.quietMs,
      lastChangeRatio: cap.lastChangeRatio,
    });
    let metaLine = `Live real-time screen (${cap.frontmostApp || "Desktop"}${cap.frontmostWindow ? ` · ${cap.frontmostWindow}` : ""}), frame ${cap.imageWidth}x${cap.imageHeight}${statusTag}${streamTelemetryTag ? ` ${streamTelemetryTag}` : ""}. Pass coordinate_space='normalized' (0..1000).`;
    const appHint = getAppAwareMemoryHintForApp(cap.frontmostApp || lastFrontmostApp);
    if (appHint) {
      metaLine += `\n${appHint}`;
    }
    const protectedNotice = formatProtectedWindowsNotice(cap.protectedWindows);
    if (protectedNotice) {
      metaLine += `\n${protectedNotice}`;
    }
    logEvent({
      level: "debug",
      module: "screen",
      event: opts?.requireFreshAfterAction ? "screen.post_action_frame" : "screen.live_frame",
      ok: true,
      durationMs: cap.captureMs ?? Date.now() - capStartedAt,
      msg: `${frameSource} ${cap.frontmostApp || "Desktop"} (${cap.imageWidth}x${cap.imageHeight})`,
      data: {
        frameSource,
        ...(typeof cap.frameAgeMs === "number" ? { frameAgeMs: cap.frameAgeMs } : {}),
        ...(typeof cap.captureMs === "number" ? { captureMs: cap.captureMs } : {}),
        imageSize: `${cap.imageWidth}x${cap.imageHeight}`,
        frontmostApp: cap.frontmostApp || "Desktop",
        ...(cap.frameHash ? { frameHash: cap.frameHash } : {}),
        screenChanged,
        roiChanged,
      },
    });
    return {
      images,
      metaLine,
      unchanged: false,
      screenChanged,
      roiChanged,
      frameSource,
      frameAgeMs: cap.frameAgeMs,
      captureMs: cap.captureMs,
      frameHash: cap.frameHash,
      streamSeq: cap.streamSeq,
      motionActive: cap.motionActive,
      quietMs: cap.quietMs,
      lastChangeRatio: cap.lastChangeRatio,
      frontmostApp: cap.frontmostApp || "",
      frontmostWindow: cap.frontmostWindow || "",
    };
  } catch (err) {
    logEvent({
      level: "warn",
      module: "screen",
      event: "screen.live_frame_error",
      ok: false,
      durationMs: Date.now() - capStartedAt,
      msg: "Failed to grab live shared screen frame",
      error: err,
    });
    return null;
  }
}

async function captureLiveSharedScreenMessage(
  promptPrefix: string,
  opts?: {
    maxFrameAgeMs?: number;
    liveVoiceFast?: boolean;
  },
): Promise<{
  msg: ChatMessage;
  frameHash?: string;
  streamSeq?: number;
  frontmostApp?: string;
  includedImage: boolean;
}> {
  const frame = await grabLiveSharedScreenFrame({
    maxFrameAgeMs: opts?.maxFrameAgeMs ?? 300,
    liveVoiceFast: opts?.liveVoiceFast ?? true,
  });
  if (frame) {
    return {
      msg: {
        role: "user",
        text: `${promptPrefix}\n${frame.metaLine}`,
        images: frame.images,
      },
      frameHash: frame.frameHash,
      streamSeq: frame.streamSeq,
      frontmostApp: frame.frontmostApp,
      includedImage: frame.images.length > 0,
    };
  }
  const fallback = await captureObservationMessage(promptPrefix);
  return {
    msg: fallback,
    includedImage: Boolean(
      fallback.role !== "assistant" && Array.isArray(fallback.images) && fallback.images.length > 0,
    ),
  };
}

/**
 * Starts a Unified Local Full-Duplex Realtime Voice & Desktop Control Session:
 *   - Local Qwen3-ASR 0.6B + Rust AEC3/Earshot VAD -> unified main brain (`getControlProvider()`)
 *   - Persistent SCStream live screen sharing (zero manual screenshots!)
 *   - Streaming SSE text -> Action-Synced LocalSpeechPipeline -> warm MLX Qwen3-TTS 1.7B
 *   - Direct high-speed desktop/MCP/Skill execution synchronized with 120Hz virtual cursor copy
 */
export async function startRealtimeSession(
  interactionMode: LocalRealtimeMode = "live",
): Promise<void> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) return;

  let { preset, creds, model: activeModelName, thinkingLevel, fastThinkingLevel } = getControlProvider();
  warmUpProviderTls(preset, creds);
  voiceNotice.set(null);
  if (agentStatus() !== "running") {
    liveTimeline.set([]);
    liveTaskPlan.set([]);
  }

  if (!hasCredentialsAuth(preset, creds)) {
    const title = isProviderUsingOAuth(preset, creds)
      ? `请先在 Agent 设置中登录 ${preset.shortName} 订阅账号`
      : `请先在 Agent 设置中配置 ${preset.shortName} 的 API Key`;
    voiceNotice.set({ ok: false, text: title });
    appendTimeline({
      kind: "system",
      title,
      ok: false,
    });
    return;
  }

  await Native.resetCursorTracking().catch(() => undefined);

  let effectiveVision = creds.visionEnabled;
  const refreshLiveControlProvider = () => {
    const latest = getControlProvider();
    preset = latest.preset;
    creds = latest.creds;
    activeModelName = latest.model;
    thinkingLevel = latest.thinkingLevel;
    fastThinkingLevel = latest.fastThinkingLevel;
    effectiveVision = latest.creds.visionEnabled;
  };
  const liveUnlockedGroups = new Set<ExecutionToolsetGroup>();
  const buildLiveTools = (goalHint: string, voiceMode: boolean) =>
    getToolsForMode(effectiveVision, {
      liveScreenShare: effectiveVision,
      liveVoiceMode: true,
      executionMode: !voiceMode,
      slimExecutionTools: !voiceMode,
      promptHint: goalHint,
      extraToolGroups: liveUnlockedGroups,
    });
  // In live voice mode with vision, SCStream screen sharing streams fresh frames automatically;
  // omit `capture_screen` so the model never wastes a round-trip taking manual screenshots.
  let tools = buildLiveTools("", isVoiceInteractionMode());
  let lastLiveToolsContextVersion = workspaceContextVersion();
  const callStartedAt = Date.now();
  markUserInteraction(callStartedAt);
  liveRealtimeTranscriptBuffer = [];
  lastRealtimeCallPrompt = "";
  lastRealtimeCallOutcome = "";
  const pendingUsage: Array<{ usage: TokenUsage; model: string }> = [];
  let lastSpokenPrompt = "";
  let callSessionId: string | null = null;
  let traceSessionId = generateSessionId();
  let callRunId = createRunId(interactionMode === "ptt" ? "ptt" : "live");
  const liveTraceMode = interactionMode === "ptt" ? "ptt" : "realtime";
  setActiveLogContext({
    sessionId: traceSessionId,
    runId: callRunId,
    mode: liveTraceMode,
  });
  logEvent({
    level: "info",
    module: "session",
    event: "session.start",
    sessionId: traceSessionId,
    runId: callRunId,
    mode: liveTraceMode,
    msg: `Started ${liveTraceMode} voice session (${activeModelName || preset.id})`,
    data: {
      provider: preset.id,
      model: activeModelName,
      visionEnabled: effectiveVision,
      voice: settings().localTtsVoice || "Vivian",
    },
  });
  let sessionActiveDurationMs = 0;
  let lastTurnCompletedAt = 0;
  let lastTurnCompletedApp = "";
  let turnIntentMerged = false;
  // Shares Halo's single continuous conversation (`liveMessages`, `liveMemorySummary`, `liveCompactedCount`)
  // across Panel text, Push-to-Talk, and Live Voice so PTT auto-close NEVER drops context.
  let liveVoiceOriginalGoal = "";
  let pausedVoiceTask: { goal: string; plan: TaskPlanStep[]; pausedAt: number } | null = null;
  let activeTurnAbort: AbortController | null = null;
  let activeStepAbort: AbortController | null = null;
  let activeSpeech: LocalSpeechPipeline | null = null;
  let activeTurnScheduler: LiveSpeechBeatScheduler | null = null;
  let activeTurnHandBus: HandMotorBus | null = null;
  let activeSideAbort: AbortController | null = null;
  let activeSideSpeech: LocalSpeechPipeline | null = null;
  let activeSideTurnGen = 0;
  let sideReplySeq = 0;
  let pttAutoCloseAbort: AbortController | null = null;

  const cancelPendingPttAutoClose = () => {
    if (pttAutoCloseAbort) {
      pttAutoCloseAbort.abort("cancelled");
      pttAutoCloseAbort = null;
    }
  };

  const canAutoClosePttNow = () =>
    shouldAutoClosePttSession({
      liveActive: realtimeLiveActive(),
      sessionMode: realtimeSessionMode(),
      pttHolding: realtimePttHolding(),
      isTurnBusy,
      hasSideReply: Boolean(activeSideAbort),
      isAsrBusy: isAsrTranscribingOrQueued(),
      voiceTakeoverPaused: pausedVoiceTask !== null,
    });

  /**
   * Automatically tears down a standalone Push-to-Talk session (mic stream, SCStream capture,
   * and floating status) once the task and its spoken reply complete, unless the user holds PTT
   * again or another turn starts.
   */
  const schedulePttAutoCloseIfIdle = (reason: string) => {
    if (!canAutoClosePttNow()) return;
    cancelPendingPttAutoClose();
    const ac = new AbortController();
    pttAutoCloseAbort = ac;
    const onStop = () => ac.abort("session_stopped");
    sessionAbort.signal.addEventListener("abort", onStop, { once: true });
    void (async () => {
      try {
        const mayHaveFreshSpeech =
          settings().autoSpeakOutcome &&
          (reason === "turn_completed" ||
            reason === "side_reply_completed" ||
            reason === "turn_error");
        if (mayHaveFreshSpeech || isLocalSpeechBusy()) {
          await waitForLocalSpeechIdle(20_000, ac.signal, {
            minGraceMs: mayHaveFreshSpeech ? 420 : 120,
          });
        }
        if (ac.signal.aborted || sessionAbort.signal.aborted) return;
        if (!canAutoClosePttNow() || isLocalSpeechBusy()) return;
        logEvent({
          level: "info",
          module: "session",
          event: "session.ptt_auto_close",
          sessionId: callSessionId ?? traceSessionId,
          runId: callRunId,
          mode: "ptt",
          ok: true,
          msg: `Auto-closed Push-to-Talk session (${reason})`,
          data: { reason },
        });
        await stopRealtimeLiveCall({ silentSfx: true });
      } finally {
        sessionAbort.signal.removeEventListener("abort", onStop);
        if (pttAutoCloseAbort === ac) {
          pttAutoCloseAbort = null;
        }
      }
    })();
  };
  let activeSharedTurnGen = nextLocalTurnGen();
  let isTurnBusy = false;
  let isExecutingTools = false;
  let turnHasSpokenOrActed = false;
  let activeStepIndex = 0;
  let turnRunSeq = 0;
  let activeTurnRunId = 0;
  let lastInterruptedAssistantSnippet: string | null = null;
  let lastSpokenTurnState: {
    turnGen: number;
    clauses: string[];
    fullText: string;
    startedAt: number;
  } | null = null;
  let lastFedFrameHash: string | null = null;
  let lastFedFrontmostApp = "";
  let lastSpeechPrewarmAt = 0;
  let lastUserInputAtMs = 0;
  let lastPendingUserText = "";
  let lastPushedUserMsgRef: ChatMessage | null = null;
  let turnExecutionChain: Promise<void> = Promise.resolve();
  const liveTurnSteers: string[] = [];
  const sessionAbort = new AbortController();

  const isSideChannelAudioActive = (): boolean =>
    Boolean(activeSideAbort) || (activeSideTurnGen > 0 && isLocalSpeakerActive());

  const estimateInterruptedExcerpt = (): string => {
    const activePartial =
      activeSideSpeech?.getDispatchedText().trim() ||
      activeSideSpeech?.getSpokenText().trim() ||
      activeSpeech?.getDispatchedText().trim() ||
      activeSpeech?.getSpokenText().trim() ||
      "";
    if (activePartial) return activePartial;
    if (lastSpokenTurnState && isLocalSpeakerActive()) {
      const elapsedSec = Math.max(0.2, (Date.now() - lastSpokenTurnState.startedAt) / 1000);
      // Approximate ~4.8 Chinese chars/sec spoken rate so history reflects what the user actually heard
      const estChars = Math.max(12, Math.min(lastSpokenTurnState.fullText.length, Math.round(elapsedSec * 4.8)));
      return lastSpokenTurnState.fullText.slice(0, estChars).trim();
    }
    return "";
  };

  const hasActiveRealtimeTask = (): boolean =>
    isTurnBusy && (isExecutingTools || activeStepIndex > 0 || liveTaskPlan().length > 0 || turnHasSpokenOrActed);

  const hasAnyActiveBackgroundTask = (): boolean =>
    hasActiveRealtimeTask() || agentStatus() === "running";

  const enqueueLiveSystemVoice = (text: string) => {
    const clean = text.trim();
    if (!clean || sessionAbort.signal.aborted) return;
    if (!isVoiceInteractionMode()) {
      flashCursorStatus(clean.slice(0, 14));
      return;
    }
    const voice = settings().localTtsVoice || "Vivian";
    void Native.voiceTtsEnqueue(activeSharedTurnGen, clean, voice, "").catch(() => undefined);
  };

  const speakShortAck = (text: string) => {
    const clean = text.trim();
    if (!clean || sessionAbort.signal.aborted) return;
    if (!isVoiceInteractionMode()) {
      flashCursorStatus(clean.slice(0, 14));
      return;
    }
    const ackGen = nextLocalTurnGen();
    activeSharedTurnGen = ackGen;
    const voice = settings().localTtsVoice || "Vivian";
    void Native.voiceStopSpeak()
      .catch(() => undefined)
      .then(() => {
        if (sessionAbort.signal.aborted) return;
        return Native.voiceTtsEnqueue(ackGen, clean, voice, "").catch(() => {
          void speakTextIfReady(clean, false);
        });
      });
  };

  const cancelSideChannelReply = (): boolean => {
    const wasRunning = Boolean(activeSideAbort || activeSideSpeech || activeSideTurnGen > 0);
    sideReplySeq += 1;
    activeSideTurnGen = 0;
    activeSideSpeech?.cancel();
    activeSideSpeech = null;
    activeSideAbort?.abort("interrupted");
    activeSideAbort = null;
    clearCursorActivity("rt_side_reply");
    return wasRunning;
  };

  /**
   * Concurrent side-channel reply for NORMAL interruptions (unrelated questions / chitchat /
   * screen commentary) while a background or multi-step task is running. Equipped with live
   * real-time screen frames and recent conversation context, while NEVER aborting or polluting
   * the active background task's plan or tool execution!
   */
  const runSideChannelReply = (spokenText: string) => {
    cancelSideChannelReply();
    const mySideId = ++sideReplySeq;
    const sideTurnGen = nextLocalTurnGen();
    activeSideTurnGen = sideTurnGen;
    const sideAbort = new AbortController();
    activeSideAbort = sideAbort;
    const onSessionAbort = () => sideAbort.abort("session_stopped");
    sessionAbort.signal.addEventListener("abort", onSessionAbort, { once: true });

    const bgTaskSummary = (
      liveVoiceOriginalGoal ||
      liveOriginalGoal ||
      agentStatusText() ||
      "正在执行的后台任务"
    ).slice(0, 120);

    setCursorActivity({
      id: "rt_side_reply",
      label: "快捷回复…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: true,
    });
    realtimeLiveStatus.set("快捷回复…");

    void (async () => {
      refreshLiveControlProvider();
      let streamingId: string | null = null;
      const sideSpeech = new LocalSpeechPipeline({
        turnGen: sideTurnGen,
        stepIndex: 0,
        contextHint: spokenText,
        deferPrematureCompletion: false,
        onDisplayText: (display) => {
          if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
          if (!streamingId) {
            streamingId = appendTimeline({ kind: "assistant", title: display });
          } else {
            updateTimelineTitle(streamingId, display);
          }
        },
        onSpeakingStart: () => {
          // Real CoreAudio playback (`poll.speaking`) drives the "正在说话…" waveform state;
          // side-channel enqueue acceptance simply clears the transient "快捷回复…" spinner.
          if (!sideAbort.signal.aborted && sideReplySeq === mySideId) {
            clearCursorActivity("rt_side_reply");
          }
        },
      });
      activeSideSpeech = sideSpeech;

      try {
        const recentTurns = liveRealtimeTranscriptBuffer
          .slice(-6)
          .map((t) => `${t.role === "user" ? "用户" : "Halo"}：${t.text.slice(0, 160)}`)
          .join("\n");
        const sideFrame = effectiveVision
          ? await grabLiveSharedScreenFrame({
              maxFrameAgeMs: 2000,
            })
          : null;
        if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;

        const sidePrompt = [
          "你是 Halo 的实时语音伴随对话通道。当前后台正在独立运行一项操作任务，用户在一边插话。",
          `当前后台任务：${bgTaskSummary}`,
          recentTurns ? `最近几句对话上下文：\n${recentTurns}` : "",
          "路由判断规则（完全基于自然语义理解，不要死板匹配关键词）：",
          "1. 如果用户表达了要**结束整个实时语音会话/道别/暂时没事了**（例如告别、先这样、不用了你歇着吧等），请**只在回复最开头输出 `[END_SESSION]`**，紧跟一句简短自然的道别（Halo 会在你说完后再自动挂断退出）。",
          "2. 如果用户其实是在**取消/停止**当前任务（但不一定是挂断会话），请**只在回复最开头输出 `[CANCEL_TASK]`**，系统会立刻帮你停掉任务，紧跟一句简短自然的回应（如「好，已经停下了」）。",
          "3. 如果用户其实是在**修改当前任务的步骤、要求、目标或操作方向**，请**只在回复最开头输出 `[STEER_TASK]`**，系统会立刻打断旧动作并把用户这句话交给主执行器热更新计划执行，紧跟一句简短自然的回应（如「好，马上改」）。严禁回复「正在进行中暂时没办法改」或反问用户重说！",
          "4. 如果只是纯闲聊、问时间/知识/屏幕信息且不影响后台任务，则不要加任何标签，像朋友一样自然陪聊即可。",
          !settings().autoSpeakOutcome
            ? "当前已关闭自动播报语音（静默模式）：回复将自动以屏幕文字标注形式呈现在屏幕上，请控制在 1 句精炼短语内。"
            : SPOKEN_OUTPUT_NOTE,
        ]
          .filter(Boolean)
          .join("\n\n");

        const sideUserMsg: ChatMessage = sideFrame && sideFrame.images.length > 0
          ? {
              role: "user",
              text: `${spokenText}\n${sideFrame.metaLine}`,
              images: sideFrame.images,
            }
          : { role: "user", text: spokenText };

        let sideControlBuffer = "";
        let sideControlResolved = false;
        let sideRequestedEndSession = false;
        const dispatchSideAction = (kind: "cancel" | "steer" | "end_session") => {
          if (kind === "end_session") {
            sideRequestedEndSession = true;
            return;
          }
          if (kind === "cancel") {
            liveTurnSteers.length = 0;
            liveTaskPlan.set([]);
            if (isTurnBusy || isExecutingTools || realtimeActionRunning()) {
              cancelLiveActionOnly();
            }
            if (agentStatus() === "running" || agentStatus() === "paused") {
              stopTask({ keepLiveCall: true });
            }
            flashCursorStatus("已停下");
          } else {
            if (isTurnBusy) {
              liveVoiceOriginalGoal = liveVoiceOriginalGoal
                ? appendSessionPrompt(liveVoiceOriginalGoal, spokenText)
                : spokenText;
              liveTurnSteers.push(spokenText);
              const steerSoftLifted = activeTurnHandBus?.supersedeOlderBeats(Number.MAX_SAFE_INTEGER, {
                softLiftActive: true,
                reason: "user_voice_steer",
              }).softLiftedActive;
              if (!steerSoftLifted) {
                void Native.cancelActiveExecution().catch(() => undefined);
              }
              activeSpeech?.cancel();
              activeSpeech = null;
              activeStepAbort?.abort("steered");
            } else if (agentStatus() === "running" || agentStatus() === "paused") {
              steerTask(spokenText);
            }
            flashCursorStatus("按引导调整…");
          }
        };

        const res = await callModel({
          preset,
          creds,
          systemPrompt: sidePrompt,
          messages: [sideUserMsg],
          tools: [],
          thinkingLevelOverride: creds.thinkingLevel,
          signal: sideAbort.signal,
          onTextDelta: (delta) => {
            if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
            if (!sideControlResolved) {
              sideControlBuffer += delta;
              const parsed = parseSemanticVoiceDirective(sideControlBuffer, false);
              if (parsed.pending) {
                return;
              }
              sideControlResolved = true;
              if (parsed.directive === "cancel_task") {
                dispatchSideAction("cancel");
              } else if (parsed.directive === "steer_task") {
                dispatchSideAction("steer");
              } else if (parsed.directive === "end_session") {
                dispatchSideAction("end_session");
              }
              if (parsed.spokenText) sideSpeech.pushDelta(parsed.spokenText);
              return;
            }
            sideSpeech.pushDelta(delta);
          },
        });
        if (!sideControlResolved && sideControlBuffer) {
          const parsed = parseSemanticVoiceDirective(sideControlBuffer, true);
          if (parsed.directive === "cancel_task") {
            dispatchSideAction("cancel");
          } else if (parsed.directive === "steer_task") {
            dispatchSideAction("steer");
          } else if (parsed.directive === "end_session") {
            dispatchSideAction("end_session");
          }
          if (parsed.spokenText) sideSpeech.pushDelta(parsed.spokenText);
          sideControlResolved = true;
        }
        const finalDisplay = await sideSpeech.finish(false);
        if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
        const cleanReply = (
          finalDisplay || parseVoiceToneTag(parsePointTag(res.text).spokenText).cleanText
        )
          .replace(/^\s*\[(?:CANCEL_TASK|STEER_TASK|END_SESSION)\]\s*/i, "")
          .trim();
        if (sideSpeech.hasEnqueuedSpeech() && cleanReply) {
          lastSpokenTurnState = {
            turnGen: sideTurnGen,
            clauses: sideSpeech.getEnqueuedClauses(),
            fullText: cleanReply,
            startedAt: Date.now(),
          };
        }
        if (cleanReply && !streamingId) {
          appendTimeline({ kind: "assistant", title: cleanReply });
        }
        if (cleanReply) {
          liveRealtimeTranscriptBuffer.push({ role: "assistant", text: cleanReply });
        }
        if (sideRequestedEndSession) {
          await waitForLocalSpeechIdle(10_000, sideAbort.signal, { minGraceMs: 260 });
          if (!sideAbort.signal.aborted && sideReplySeq === mySideId && (realtimeLiveActive() || realtimeLiveConnecting())) {
            await stopRealtimeLiveCall();
          }
        }
      } catch {
        // Silent on abort / transient side-channel failure so background task stays undisturbed
      } finally {
        sessionAbort.signal.removeEventListener("abort", onSessionAbort);
        if (activeSideSpeech === sideSpeech) activeSideSpeech = null;
        if (activeSideAbort === sideAbort) activeSideAbort = null;
        if (sideReplySeq === mySideId) {
          clearCursorActivity("rt_side_reply");
          if (realtimeLiveActive() && !isTurnBusy && agentStatus() !== "running") {
            syncLiveCursorState(
              realtimeLiveMuted()
                ? "muted"
                : realtimeSessionMode() === "ptt"
                  ? "ptt_standby"
                  : "listening",
            );
            if (realtimeSessionMode() === "ptt") {
              schedulePttAutoCloseIfIdle("side_reply_completed");
            }
          }
        }
      }
    })();
  };

  const mergeTurnPromptIntoCallSession = (sid: string, spoken: string) => {
    const clean = spoken.trim();
    if (!clean) return;
    updateAgent(sid, (prev) => {
      const isPlaceholder = prev.prompt === "实时语音任务" || prev.title === "实时语音任务";
      const nextPrompt = isPlaceholder ? clean : appendSessionPrompt(prev.prompt, clean);
      const firstLine = clean.split(/\r?\n/)[0] ?? clean;
      const nextTitle = isPlaceholder
        ? firstLine.length > 36
          ? `${firstLine.slice(0, 36)}…`
          : firstLine
        : prev.title;
      return {
        ...prev,
        title: nextTitle,
        prompt: nextPrompt,
        updatedAt: Date.now(),
      };
    });
  };

  const ensureVoiceTrajectory = (): string => {
    if (!callSessionId) {
      const created = createAgent(
        lastSpokenPrompt || "实时语音任务",
        "realtime",
        "realtime",
        traceSessionId,
      );
      callSessionId = created.id;
      updateAgent(created.id, (prev) => ({ ...prev, lastRunId: callRunId }));
      turnIntentMerged = Boolean(lastSpokenPrompt.trim());
      if (pendingUsage.length > 0) {
        for (const item of pendingUsage.splice(0, pendingUsage.length)) {
          recordSessionTokenUsage(created.id, item.usage, item.model, {
            baseUrl: resolveEffectiveBaseUrl(preset, creds),
            defaultBaseUrl: preset.defaultBaseUrl,
            providerId: preset.id,
          });
        }
      }
      return created.id;
    }
    if (!turnIntentMerged && lastSpokenPrompt.trim()) {
      mergeTurnPromptIntoCallSession(callSessionId, lastSpokenPrompt);
      turnIntentMerged = true;
    }
    return callSessionId;
  };

  const pruneOldScreenImages = () => {
    // Hysteresis batch-prune ONLY once >= IMAGE_PRUNE_HIGH_WATER image messages accumulate
    // (trimming back down to the latest 3): keeps the message prefix 100% immutable across
    // 10+ consecutive steps so cloud Prefix KV-Cache stays hot with full-res frames.
    let totalImageMsgs = 0;
    for (let i = 0; i < liveMessages.length; i++) {
      const m = liveMessages[i];
      if (m.role !== "assistant" && m.images && m.images.length > 0) {
        totalImageMsgs += 1;
      }
    }
    if (totalImageMsgs < IMAGE_PRUNE_HIGH_WATER) return;
    let keptCount = 0;
    for (let i = liveMessages.length - 1; i >= 0; i--) {
      const m = liveMessages[i];
      if (m.role !== "assistant" && m.images && m.images.length > 0) {
        if (keptCount < 3) {
          keptCount += 1;
        } else {
          liveMessages[i] = { ...m, images: undefined };
        }
      }
    }
  };

  const runVoiceTurn = async (
    spokenText: string,
    myTurnRunId: number,
    turnOpts?: { interruptedPivot?: boolean; coalesceReplace?: boolean },
  ) => {
    if (sessionAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;

    const turnStartedAt = Date.now();
    const voiceTurnId = createTurnId(callRunId, myTurnRunId);
    setActiveLogContext({
      sessionId: callSessionId ?? traceSessionId,
      runId: callRunId,
      turnId: voiceTurnId,
      step: 0,
      mode: liveTraceMode,
    });
    logEvent({
      level: "info",
      module: "session",
      event: "session.turn_start",
      sessionId: callSessionId ?? traceSessionId,
      runId: callRunId,
      turnId: voiceTurnId,
      mode: liveTraceMode,
      msg: `Voice turn ${myTurnRunId}: ${spokenText.slice(0, 100)}`,
      data: {
        interruptedPivot: Boolean(turnOpts?.interruptedPivot),
        coalesceReplace: Boolean(turnOpts?.coalesceReplace),
      },
    });
    // Never leak token usage from prior casual Q&A turns into a later trajectory session
    if (!callSessionId) {
      pendingUsage.length = 0;
    }
    const getLiveSessionDurationMs = () =>
      sessionActiveDurationMs + Math.max(1, Date.now() - turnStartedAt);

    const turnAbort = new AbortController();
    activeTurnAbort = turnAbort;
    const onSessionAbort = () => turnAbort.abort("session_stopped");
    sessionAbort.signal.addEventListener("abort", onSessionAbort, { once: true });

    // Single monotonic turnGen shared across steps in this turn so multi-step speech flows
    // smoothly without abrupt step-to-step audio cutoffs; bumped automatically after barge-in/steer.
    activeSharedTurnGen = nextLocalTurnGen();
    const prevGoalForTurn = liveVoiceOriginalGoal;
    const resumingPausedVoiceTask =
      pausedVoiceTask !== null && VOICE_RESUME_PAUSED_RE.test(spokenText.trim());
    const pausedSnapshot = pausedVoiceTask;
    pausedVoiceTask = null;
    realtimeLivePausedInfo.set(null);
    if (resumingPausedVoiceTask && pausedSnapshot) {
      liveVoiceOriginalGoal = pausedSnapshot.goal;
      liveTaskPlan.set(pausedSnapshot.plan);
    } else {
      liveVoiceOriginalGoal = spokenText;
      liveTaskPlan.set([]);
    }

    isTurnBusy = true;
    isExecutingTools = false;
    turnHasSpokenOrActed = false;
    activeStepIndex = 0;
    liveTurnSteers.length = 0;
    realtimeLiveStatus.set(resumingPausedVoiceTask ? "恢复执行中…" : "思考中…");
    syncLiveCursorState("thinking", {
      label: resumingPausedVoiceTask ? "恢复执行…" : undefined,
    });
    await Native.resetCursorTracking().catch(() => undefined);
    if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;

    let turnUsedSpatialMouse = false;
    let voiceHasRunGuiAction = false;
    let turnSpokeCompanionCue = false;
    let voiceTakeoverPaused = false;
    let voiceTakeoverTimer: ReturnType<typeof setInterval> | null = null;
    let voiceTakeoverProbing = false;
    let voiceTakeoverConfirmStreak = 0;
    let lastVoiceTakeoverMeta: Record<string, unknown> | null = null;

    const stopVoiceTakeoverWatcher = () => {
      voiceTakeoverConfirmStreak = 0;
      if (voiceTakeoverTimer) {
        clearInterval(voiceTakeoverTimer);
        voiceTakeoverTimer = null;
      }
    };

    const ensureVoiceTakeoverWatcher = () => {
      if (voiceTakeoverTimer || !settings().mouseTakeoverGuard) return;
      voiceTakeoverTimer = setInterval(() => {
        if (
          voiceTakeoverProbing ||
          voiceTakeoverPaused ||
          activeAnnotateScreenDepth > 0 ||
          !voiceHasRunGuiAction ||
          !settings().mouseTakeoverGuard ||
          turnAbort.signal.aborted ||
          activeTurnRunId !== myTurnRunId
        ) {
          voiceTakeoverConfirmStreak = 0;
          return;
        }
        voiceTakeoverProbing = true;
        void Native.checkHumanTakeover(HUMAN_TAKEOVER_THRESHOLD_PX)
          .then((res) => {
            const decision = shouldConfirmHumanTakeover(res, voiceTakeoverConfirmStreak);
            voiceTakeoverConfirmStreak = decision.nextStreak;
            if (
              decision.confirm &&
              !voiceTakeoverPaused &&
              !turnAbort.signal.aborted &&
              activeTurnRunId === myTurnRunId
            ) {
              lastVoiceTakeoverMeta = {
                trigger: decision.reason ?? "watcher",
                distance: Math.round(res?.distance ?? 0),
                cursorX: Math.round(res?.cursorX ?? 0),
                cursorY: Math.round(res?.cursorY ?? 0),
                physicalEventVerified: Boolean(res?.physicalEventVerified),
                physicalMoveEvents: res?.physicalMoveEvents ?? 0,
                physicalDragOrClick: Boolean(res?.physicalDragOrClick),
              };
              voiceTakeoverPaused = true;
              void Native.cancelActiveExecution().catch(() => undefined);
              activeSpeech?.cancel();
              activeStepAbort?.abort("human_takeover");
              turnAbort.abort("human_takeover");
            }
          })
          .catch(() => undefined)
          .finally(() => {
            voiceTakeoverProbing = false;
          });
      }, HUMAN_TAKEOVER_WATCH_INTERVAL_MS);
    };

    const pauseVoiceTurnForTakeover = (remainingCalls?: ToolCall[]) => {
      stopVoiceTakeoverWatcher();
      voiceTakeoverPaused = true;
      if (remainingCalls && remainingCalls.length > 0) {
        pushMissingToolPlaceholders(remainingCalls, {
          paused: true,
          reason: "Paused automatically because the user moved the physical mouse to take over.",
        });
      }
      liveMessages = sanitizeMessageHistory(liveMessages);
      pausedVoiceTask = {
        goal: liveVoiceOriginalGoal || spokenText,
        plan: liveTaskPlan().map((s) => ({ ...s })),
        pausedAt: Date.now(),
      };
      const remainingSteps = pausedVoiceTask.plan
        .filter((s) => s.status !== "done")
        .map((s) => s.title)
        .filter(Boolean);
      const pausedStatusLabel =
        remainingSteps.length > 0
          ? `已暂停（剩余 ${remainingSteps.length} 步）· 说「继续」恢复`
          : "已暂停（手动接管）· 说「继续」恢复";
      const pausedCursorLabel =
        remainingSteps.length > 0
          ? `已暂停(${remainingSteps.length}步待续)·说继续`
          : "已暂停 · 说「继续」恢复";
      realtimeLivePausedInfo.set({
        statusLabel: pausedStatusLabel,
        cursorLabel: pausedCursorLabel,
        remainingSteps,
      });
      void Native.cancelActiveExecution().catch(() => undefined);
      activeTurnScheduler?.cancelAll();
      activeTurnScheduler = null;
      activeSpeech?.cancel();
      activeSpeech = null;
      releaseSpatialCursorDwell({ force: true });
      hideVirtualCursor();
      playSfx("stop");
      if (activeTurnRunId === myTurnRunId) {
        realtimeLiveStatus.set(pausedStatusLabel);
        syncLiveCursorState("paused", {
          label: pausedCursorLabel,
          keepDetached: false,
          force: true,
        });
        const remainingPreview =
          remainingSteps.length > 0
            ? `\n待继续步骤：${remainingSteps.slice(0, 3).join(" → ")}${remainingSteps.length > 3 ? " …" : ""}`
            : "";
        appendTimeline({
          kind: "system",
          title:
            remainingSteps.length > 0
              ? `已暂停（剩余 ${remainingSteps.length} 步待继续）`
              : "检测到手动操作，已自动暂停",
          detail: `已保留当前进度与计划，避免抢夺光标。忙完后直接说「继续」就会接着往下做。${remainingPreview}`,
        });
      }
      logEvent({
        level: "info",
        module: "session",
        event: "session.voice_paused_human_takeover",
        sessionId: callSessionId ?? traceSessionId,
        runId: callRunId,
        turnId: voiceTurnId,
        mode: liveTraceMode,
        ok: true,
        durationMs: Date.now() - turnStartedAt,
        msg: "Paused live voice task automatically due to physical mouse takeover",
        data: {
          thresholdPx: HUMAN_TAKEOVER_THRESHOLD_PX,
          ...(lastVoiceTakeoverMeta ?? {}),
        },
      });
    };

    const pushMissingToolPlaceholders = (remaining: ToolCall[], payload: Record<string, unknown>) => {
      for (const rem of remaining) {
        liveMessages.push({
          role: "tool",
          toolCallId: rem.id,
          toolName: rem.name || "unknown",
          content: JSON.stringify(payload),
        });
      }
    };

    let turnSpeechScheduler: LiveSpeechBeatScheduler | null = null;
    let turnHandBus: HandMotorBus | null = null;
    let turnVisualSync: LiveVisualSyncController | null = null;
    let turnErrored = false;
    try {
      refreshLiveControlProvider();
      if (turnOpts?.coalesceReplace && lastPushedUserMsgRef) {
        const dupIdx = liveMessages.lastIndexOf(lastPushedUserMsgRef);
        if (dupIdx >= 0) {
          liveMessages.splice(dupIdx, 1);
        }
        lastPushedUserMsgRef = null;
      }
      const interruptedSnippet = lastInterruptedAssistantSnippet;
      lastInterruptedAssistantSnippet = null;
      if (interruptedSnippet || turnOpts?.interruptedPivot) {
        liveMessages = annotateInterruptedAssistantHistory(liveMessages, interruptedSnippet);
      }
      const turnAnchor = formatTurnContextAnchor(lastFrontmostApp);
      const turnGoalHint = liveVoiceOriginalGoal || spokenText;
      const turnInitialExecMode = !isVoiceInteractionMode();
      const execTrajectoryHint = turnInitialExecMode
        ? buildTrajectoryHintForPrompt(turnGoalHint, {
            currentApp: lastFrontmostApp,
            excludeSessionId: callSessionId,
          })
        : "";
      const promptBody = resumingPausedVoiceTask && pausedSnapshot
        ? `[恢复执行] 用户刚刚手动接管操作并已忙完，现在说「${spokenText}」要求继续原任务「${pausedSnapshot.goal}」。请结合当前最新屏幕状态与未完成计划接着往下做，不要重复已完成的步骤。`
        : turnOpts?.interruptedPivot || interruptedSnippet
          ? `${turnAnchor} User interrupted you and switched direction (voice): ${spokenText}`
          : `${turnAnchor} User says (voice): ${spokenText}`;
      const promptPrefix = execTrajectoryHint ? `${promptBody}\n\n${execTrajectoryHint}` : promptBody;
      const turnDualSpeed = new DualSpeedExecutionController({
        initialLane: classifyExecutionPromptLane(turnGoalHint),
      });
      activeUnlockedToolGroups = liveUnlockedGroups;
      activeToolsetChangedFlag = false;
      // Run Turn-1 Decision Model lane routing IN PARALLEL with SCStream frame grab (0ms extra stall!)
      const [obsRes, turnLaneDecision] = await Promise.all([
        captureLiveSharedScreenMessage(promptPrefix, {
          maxFrameAgeMs: 300,
        }),
        turnInitialExecMode && getDecisionProvider().configured
          ? judgeTurnExecutionLane({
              sessionId: callSessionId ?? traceSessionId,
              goal: turnGoalHint,
              frontmostApp: lastFrontmostApp,
              signal: turnAbort.signal,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (turnLaneDecision?.confident) {
        turnDualSpeed.applyDecisionLaneVerdict(turnLaneDecision.lane);
      }
      if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
      if (obsRes.frameHash) lastFedFrameHash = obsRes.frameHash;
      if (obsRes.frontmostApp) lastFedFrontmostApp = obsRes.frontmostApp;
      liveMessages.push(obsRes.msg);
      lastPushedUserMsgRef = obsRes.msg;
      pruneOldScreenImages();

      tools = buildLiveTools(turnGoalHint, !turnInitialExecMode);
      lastLiveToolsContextVersion = workspaceContextVersion();

      let liveThinkingLevel = thinkingLevel;
      let compactionRefineSeq = 0;
      let repeatedToolSig = "";
      let repeatedToolStreak = 0;
      let cachedPromptParts = buildSystemPromptParts(
        effectiveVision,
        true,
        liveVoiceOriginalGoal || spokenText,
        callSessionId,
      );
      let cachedBaseSystemPrompt = buildSystemPrompt(
        effectiveVision,
        true,
        liveVoiceOriginalGoal || spokenText,
        callSessionId,
      );
      const voiceInputGuard = new InputGuard();
      voiceInputGuard.reset(turnStartedAt);
      let cachedPromptContextVersion = workspaceContextVersion();
      let cachedAutoSpeakOutcome = settings().autoSpeakOutcome;
      let turnUsedAnnotateScreen = false;
      let turnUsedThinkingHum = false;
      if (activeTurnScheduler) {
        activeTurnScheduler.cancelAll();
        activeTurnScheduler = null;
      }
      // Universal beat-aware shallow speech scheduler shared across ALL steps of this turn:
      // keeps active in-flight clause landing smoothly while naturally dropping stale queued
      // narration whenever Halo advances to a new action or spoken beat (typing, drawing, clicking).
      const turnSpeechSchedulerLocal = new LiveSpeechBeatScheduler({
        turnGen: activeSharedTurnGen,
        dispatchSink: async (turnGen, clause, voice, instruct) => {
          if (!settings().autoSpeakOutcome) {
            return false;
          }
          // Audio arbitration: never clobber an active concurrent side-channel reply
          // answering the user's live interruption while this background step runs.
          if (activeStepIndex >= 1 && isSideChannelAudioActive() && activeSideTurnGen !== turnGen) {
            return false;
          }
          if (activeSideTurnGen > 0 && !isSideChannelAudioActive()) {
            activeSideTurnGen = 0;
          }
          const res = await Native.voiceTtsEnqueue(turnGen, clause, voice, instruct);
          return res?.accepted !== false;
        },
      });
      turnSpeechScheduler = turnSpeechSchedulerLocal;
      activeTurnScheduler = turnSpeechSchedulerLocal;
      let turnBeatSeq = 0;
      let activeVoiceBeatId = 0;
      const turnHandBusLocal = new HandMotorBus({
        softLiftSink: () => Native.softFinishActiveStroke().catch(() => undefined),
        hardAbortSink: () => Native.cancelActiveExecution().catch(() => undefined),
      });
      turnHandBus = turnHandBusLocal;
      activeTurnHandBus = turnHandBusLocal;
      const turnVisualSyncLocal = effectiveVision
        ? new LiveVisualSyncController({
            onExternalSceneShift: () => {
              if (activeVoiceBeatId > 0) {
                turnSpeechSchedulerLocal.supersedeOlderBeats(activeVoiceBeatId, "visual_scene_shift");
              }
            },
            onMidActionAnomaly: (anomaly) => {
              turnHandBusLocal.supersedeOlderBeats(activeVoiceBeatId + 1, {
                softLiftActive: true,
                reason: anomaly.summary,
              });
              if (activeVoiceBeatId > 0) {
                turnSpeechSchedulerLocal.supersedeOlderBeats(
                  activeVoiceBeatId + 1,
                  "mid_action_anomaly",
                );
              }
            },
            onClearStaleAnnotation: () => {
              setCursorCircleHoldActive(false);
              void Native.annotateScreen({ x: 0, y: 0, style: "clear" }).catch(() => undefined);
            },
          })
        : null;
      turnVisualSync = turnVisualSyncLocal;
      turnVisualSyncLocal?.onFrameAnchored(obsRes.frontmostApp || lastFrontmostApp, obsRes.streamSeq);
      turnVisualSyncLocal?.start();
      const stepBeatRecords = new Map<
        number,
        {
          timelineId: string | null;
          convMsgRef: Extract<ChatMessage, { role: "assistant" }> | null;
          hasToolCalls: boolean;
        }
      >();
      if (cachedPromptContextVersion !== lastLiveToolsContextVersion) {
        lastLiveToolsContextVersion = cachedPromptContextVersion;
        tools = getToolsForMode(effectiveVision, {
          liveScreenShare: effectiveVision,
          liveVoiceMode: true,
        });
      }

      // Unlimited long-task loop: never cuts off active tasks at a fixed step count;
      // relies on rolling auto-compaction to keep context bounded indefinitely.
      for (let step = 0; ; step++) {
        if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) break;
        activeStepIndex = step;
        const stepBeatId = ++turnBeatSeq;
        activeVoiceBeatId = stepBeatId;
        let stepSupersededOlder = false;
        let voiceStepMutatedScreen = false;
        let voiceStepLaunchedApp = false;
        const advanceBeatForStep = (reason: string) => {
          if (step > 0 && !stepSupersededOlder) {
            stepSupersededOlder = true;
            turnSpeechSchedulerLocal.supersedeOlderBeats(stepBeatId, reason);
          }
        };

        const executeVoiceToolWithVisualSync = async (
          tc: ToolCall,
          onDriftHalt?: () => void,
        ): Promise<ToolExecOutcome> => {
          if (turnVisualSyncLocal && isVisibleDesktopActionTool(tc.name)) {
            const guard = await turnVisualSyncLocal.checkPreActionGuard({
              toolName: tc.name,
              stepAlreadyMutatedScreen: voiceStepMutatedScreen,
              batchLaunchedApp: voiceStepLaunchedApp,
            });
            if (!guard.allow) {
              onDriftHalt?.();
              turnSpeechSchedulerLocal.supersedeOlderBeats(stepBeatId, "visual_drift_guard");
              const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
              if (fresh) {
                if (fresh.frameHash) lastFedFrameHash = fresh.frameHash;
                if (fresh.frontmostApp) lastFedFrontmostApp = fresh.frontmostApp;
                turnVisualSyncLocal.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
              }
              return {
                ok: false,
                summary: "画面已变化，已暂停盲操作并同步最新画面",
                content: JSON.stringify({
                  ok: false,
                  visualDrift: true,
                  kind: guard.kind,
                  reason: guard.reason,
                  currentFrontmostApp: fresh?.frontmostApp || guard.pulse?.frontmostApp || lastFrontmostApp,
                }),
                images: fresh?.images,
              };
            }
          }
          const trackSelfVisual = Boolean(turnVisualSyncLocal && isVisibleDesktopActionTool(tc.name));
          if (trackSelfVisual) turnVisualSyncLocal!.beginSelfAction(tc.name);
          try {
            const runVoiceMotor = () => executeTool(tc.name, tc.arguments, turnAbort.signal);
            let res: ToolExecOutcome;
            if (isVisibleDesktopActionTool(tc.name)) {
              const busOutcome = await turnHandBusLocal.enqueue<ToolExecOutcome>({
                id: tc.id,
                beatId: activeVoiceBeatId,
                toolName: tc.name,
                label: typeof tc.arguments.label === "string" ? tc.arguments.label : undefined,
                weight: normalizeBrushWeight(tc.arguments.weight),
                softLiftCapable: isSoftLiftCapableTool(tc.name),
                interruptible: true,
                execute: runVoiceMotor,
              });
              if (busOutcome.status === "error") throw busOutcome.error;
              if (busOutcome.status === "superseded" || busOutcome.status === "aborted") {
                const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
                return {
                  ok: false,
                  summary: "实时画面或语音指令已更新，已平滑收手并同步最新画面",
                  content: JSON.stringify({ ok: false, superseded: true }),
                  images: fresh?.images,
                };
              }
              res = busOutcome.value!;
              if (busOutcome.softLifted) {
                const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
                if (fresh) {
                  if (fresh.frameHash) lastFedFrameHash = fresh.frameHash;
                  if (fresh.frontmostApp) lastFedFrontmostApp = fresh.frontmostApp;
                  turnVisualSyncLocal?.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
                }
                res = {
                  ...res,
                  summary: `${res.summary}（中途平滑收锋）`,
                  images: fresh?.images ?? res.images,
                };
              }
            } else {
              res = await runVoiceMotor();
            }
            if (res.ok && isVisibleDesktopActionTool(tc.name)) {
              voiceStepMutatedScreen = true;
              if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) voiceStepLaunchedApp = true;
              if (tc.name === "annotate_screen") {
                turnVisualSyncLocal?.markAnnotationActive(!isVisualTeardownToolCall(tc.name, tc.arguments));
              }
            }
            return res;
          } finally {
            if (trackSelfVisual) {
              turnVisualSyncLocal!.endSelfAction({ updatedFrontmostApp: lastFrontmostApp });
            }
          }
        };
        patchActiveLogContext({
          sessionId: callSessionId ?? traceSessionId,
          runId: callRunId,
          turnId: voiceTurnId,
          step,
        });
        if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;

        // Hot-refresh live model / thinking level / provider credentials if user changed Agent Settings mid-session
        const prevVision = effectiveVision;
        refreshLiveControlProvider();
        liveThinkingLevel = thinkingLevel;

        // Hot-refresh live Skills / MCP tools / Agent prompt when workspace, vision, mode, or unlocked toolsets change
        const curLiveCtxVer = workspaceContextVersion();
        const curAutoSpeak = settings().autoSpeakOutcome;
        if (
          curLiveCtxVer !== cachedPromptContextVersion ||
          curAutoSpeak !== cachedAutoSpeakOutcome ||
          effectiveVision !== prevVision ||
          activeToolsetChangedFlag
        ) {
          cachedPromptContextVersion = curLiveCtxVer;
          cachedAutoSpeakOutcome = curAutoSpeak;
          lastLiveToolsContextVersion = curLiveCtxVer;
          activeToolsetChangedFlag = false;
          tools = buildLiveTools(liveVoiceOriginalGoal || spokenText, curAutoSpeak);
          cachedPromptParts = buildSystemPromptParts(
            effectiveVision,
            true,
            liveVoiceOriginalGoal || spokenText,
            callSessionId,
          );
          cachedBaseSystemPrompt = buildSystemPrompt(
            effectiveVision,
            true,
            liveVoiceOriginalGoal || spokenText,
            callSessionId,
          );
        }

        if (liveTurnSteers.length > 0) {
          voiceInputGuard.invalidate("voice_steer");
          // Advance turnGen after consuming a mid-task user steer so any earlier barge-in
          // never mutes Halo's reply to the user's new guidance!
          activeSharedTurnGen = nextLocalTurnGen();
          const mergedSteer = liveTurnSteers.splice(0, liveTurnSteers.length).join("\n");
          realtimeLiveStatus.set("按引导调整…");
          syncLiveCursorState("thinking", {
            label: "按引导调整…",
            keepDetached: turnUsedSpatialMouse,
          });
          const steerObs = await captureLiveSharedScreenMessage(
            `[用户中途实时修改/调整指令 — 必须立即采纳，直接修改剩余步骤并调用 update_plan 热更新计划，严禁拒绝或反问]: ${mergedSteer}`,
            {
              maxFrameAgeMs: 300,
            },
          );
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
          if (steerObs.frameHash) lastFedFrameHash = steerObs.frameHash;
          if (steerObs.frontmostApp) lastFedFrontmostApp = steerObs.frontmostApp;
          turnVisualSyncLocal?.onFrameAnchored(steerObs.frontmostApp || lastFrontmostApp, steerObs.streamSeq);
          liveMessages.push(steerObs.msg);
          pruneOldScreenImages();
          cachedPromptParts = buildSystemPromptParts(
            effectiveVision,
            true,
            liveVoiceOriginalGoal || spokenText,
            callSessionId,
          );
          cachedBaseSystemPrompt = buildSystemPrompt(
            effectiveVision,
            true,
            liveVoiceOriginalGoal || spokenText,
            callSessionId,
          );
        }

        // Full Agent long-task context hygiene: heal tool pairs + zero-latency local rolling compaction
        // in real-time voice mode (eliminates 5-7s synchronous LLM compaction stalls & cache thrashing!).
        liveMessages = sanitizeMessageHistory(liveMessages);
        const baseSystemPrompt = cachedBaseSystemPrompt;
        const compacted = await compactConversationIfNeeded({
          preset,
          creds,
          baseSystemPrompt,
          messages: liveMessages,
          existingSummary: liveMemorySummary,
          compactedCount: liveCompactedCount,
          originalGoal: liveVoiceOriginalGoal,
          plan: liveTaskPlan(),
          signal: turnAbort.signal,
          preferLocalSummary: true,
        });
        if (compacted.usage) {
          if (callSessionId) {
            recordSessionTokenUsage(callSessionId, compacted.usage, activeModelName, {
              baseUrl: resolveEffectiveBaseUrl(preset, creds),
              defaultBaseUrl: preset.defaultBaseUrl,
              providerId: preset.id,
            });
          } else {
            pendingUsage.push({ usage: compacted.usage, model: activeModelName });
          }
        }
        if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
        liveMessages = compacted.messages;
        if (compacted.compacted) {
          liveMemorySummary = compacted.memorySummary;
          liveCompactedCount = compacted.compactedCount;
          schedulePersistContinuousConversation();
          logEvent({
            level: "info",
            module: "session",
            event: "context.compacted",
            sessionId: callSessionId ?? traceSessionId,
            runId: callRunId,
            turnId: voiceTurnId,
            step,
            mode: liveTraceMode,
            ok: true,
            msg: `Auto-compacted live long-task context (${compacted.compactedCount} msgs archived)`,
            data: {
              compactedCount: compacted.compactedCount,
              remainingMessages: liveMessages.length,
              summaryChars: liveMemorySummary.length,
            },
          });
          // Quietly refine the rolling summary with the background model slot (zero foreground stall!)
          if (compacted.archivedTranscript) {
            const bg = getBackgroundProvider();
            if (hasCredentialsAuth(bg.preset, bg.creds)) {
              const myRefineSeq = ++compactionRefineSeq;
              const prevSummarySnapshot = liveMemorySummary;
              void refineCompactedSummaryAsync({
                preset: bg.preset,
                creds: bg.creds,
                originalGoal: liveVoiceOriginalGoal,
                existingSummary: prevSummarySnapshot,
                archivedTranscript: compacted.archivedTranscript,
                signal: turnAbort.signal,
              }).then((refined) => {
                if (
                  refined?.summary &&
                  myRefineSeq === compactionRefineSeq &&
                  !turnAbort.signal.aborted &&
                  activeTurnRunId === myTurnRunId
                ) {
                  liveMemorySummary = refined.summary;
                  schedulePersistContinuousConversation();
                }
                if (refined?.usage) {
                  const bgModelName = (bg.creds.model || bg.preset.defaultBackgroundModel || bg.preset.defaultModel).trim();
                  if (callSessionId) {
                    recordSessionTokenUsage(callSessionId, refined.usage, bgModelName, {
                      baseUrl: resolveEffectiveBaseUrl(bg.preset, bg.creds),
                      defaultBaseUrl: bg.preset.defaultBaseUrl,
                      providerId: bg.preset.id,
                    });
                  } else {
                    pendingUsage.push({ usage: refined.usage, model: bgModelName });
                  }
                }
              });
            }
          }
        }

        const stepExecutionMode = !isVoiceInteractionMode();
        const stepSpeedChoice = turnDualSpeed.resolveThinkingLevel({
          executionMode: stepExecutionMode,
          fastThinkingLevel,
          deepThinkingLevel: thinkingLevel,
        });
        liveThinkingLevel = stepSpeedChoice.level;
        const stepEscalationNote = turnDualSpeed.consumeEscalationNote();
        const livePromptCacheKey = `halo:continuous:${stepExecutionMode ? "exec" : "voice"}`;

        const doomLoopNudge =
          repeatedToolStreak >= 5
            ? "[System hint: the last several identical actions did not change the screen or kept failing. Pause briefly, reassess the live screen, and try a different approach or ask the user if needed.]"
            : "";
        // In Execution Mode, avoid repeating `originalGoal` in the moving trailing `[Runtime Context]`
        // so normal fast steps keep `dynamicTail === ""` and hit 100% Append-Only Prefix KV-Cache!
        const liveSplitPrompt = buildSplitSystemPrompt(
          cachedPromptParts.staticPrefix,
          liveMemorySummary,
          {
            originalGoal: stepExecutionMode ? "" : liveVoiceOriginalGoal,
            plan: liveTaskPlan(),
            extraDynamicSections: [
              ...cachedPromptParts.dynamicSections,
              stepEscalationNote,
              doomLoopNudge,
            ].filter(Boolean),
          },
        );

        // Per-step AbortController linked to `turnAbort` so mid-thinking Steering can abort ONLY
        // this stale LLM call and seamlessly re-enter the loop without destroying the task or plan!
        const stepAbort = new AbortController();
        activeStepAbort = stepAbort;
        const onTurnAbortForStep = () => stepAbort.abort(turnAbort.signal.reason || "turn_aborted");
        turnAbort.signal.addEventListener("abort", onTurnAbortForStep, { once: true });

        // Avoid flashing "思考中…" on every fast continuous step; only show it if an LLM call
        // genuinely takes >420ms before the first text or tool delta arrives.
        let slowThinkHintTimer: ReturnType<typeof setTimeout> | null = null;
        if (step > 0 && !isLocalSpeakerActive()) {
          const planHint = buildPlanProgressLabel("继续推进…");
          slowThinkHintTimer = setTimeout(() => {
            slowThinkHintTimer = null;
            if (!stepAbort.signal.aborted && activeTurnRunId === myTurnRunId && !isExecutingTools) {
              realtimeLiveStatus.set(planHint);
              syncLiveCursorState("thinking", { label: planHint, keepDetached: turnUsedSpatialMouse });
            }
          }, 420);
        }

        const createStepSpeech = () => {
          let streamingAssistantId: string | null = null;
          const beatRecord = {
            timelineId: null as string | null,
            convMsgRef: null as Extract<ChatMessage, { role: "assistant" }> | null,
            hasToolCalls: false,
          };
          stepBeatRecords.set(stepBeatId, beatRecord);
          // Settled thought-speech-action cadence (`speak_first` default):
          // streams spoken clauses immediately as tokens arrive while holding visible desktop
          // actions until cloud streaming settles and active speech lands cleanly (unless the
          // model explicitly emits `[TIMING:visual_first]` or `[TIMING:act_first]`).
          const speech = new LocalSpeechPipeline({
            turnGen: activeSharedTurnGen,
            stepIndex: step,
            beatId: stepBeatId,
            scheduler: turnSpeechSchedulerLocal,
            defaultDroppable: false,
            contextHint: spokenText,
            initialTimingMode: "speak_first",
            deferPrematureCompletion: tools.length > 0,
            isSpeakerActive: isLocalSpeakerActive,
            onFirstClause: () => {
              advanceBeatForStep("next_beat_speech");
            },
            onClauseSuperseded: ({ beatId, dispatchedText }) => {
              const rec = stepBeatRecords.get(beatId);
              if (!rec || !rec.hasToolCalls) return;
              const actual = dispatchedText.trim();
              if (rec.timelineId && actual) {
                updateTimelineTitle(rec.timelineId, actual);
              }
              if (rec.convMsgRef) {
                rec.convMsgRef.text = actual
                  ? `${actual} [后续过场口播已随新动作自然收口]`
                  : "[本步过场口播已随新动作自然收口]";
              }
            },
            onDisplayText: (display) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              if (!streamingAssistantId) {
                streamingAssistantId = appendTimeline({ kind: "assistant", title: display });
              } else {
                updateTimelineTitle(streamingAssistantId, display);
              }
              beatRecord.timelineId = streamingAssistantId;
            },
            onPoint: (point) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              resetLiveCursorStateCache();
              const sid = ensureVoiceTrajectory();
              triggerCursorPointFromTag(point, undefined, sid, "normalized");
              setSessionDuration(sid, getLiveSessionDurationMs());
            },
            onSpeakingStart: () => {
              if (!stepAbort.signal.aborted && activeTurnRunId === myTurnRunId) {
                // Mark that speech was accepted; actual "说话中… / 正在说话…" UI & cursor state is
                // driven by real CoreAudio playback (`poll.speaking`), never faked before sound starts.
                turnHasSpokenOrActed = true;
              }
            },
          });
          return { speech, getStreamingId: () => streamingAssistantId, beatRecord };
        };

        let { speech, getStreamingId, beatRecord } = createStepSpeech();
        activeSpeech = speech;

        let response;
        const liveLlmStartedAt = Date.now();
        let liveLlmFirstDeltaAt = 0;
        let liveLlmCompacted = false;

        const SLOW_BRIDGE_TOOL_RE = /^(?:mcp_|run_shell$|web_search$|web_fetch$)/;
        const FIRST_STEP_GUI_BRIDGE_TOOLS = new Set([
          "mouse_click",
          "keyboard_type",
          "keyboard_hotkey",
          "mouse_scroll",
          "mouse_drag",
          "mouse_sketch",
          "open_app",
        ]);
        let stepSpokeFallbackBridge = false;
        const enqueueStepBridgeCue = (cue: string) => {
          const clean = cue.trim();
          if (!clean || !settings().autoSpeakOutcome || turnAbort.signal.aborted) return;
          if (isLocalSpeechBusy()) return;
          const voice = settings().localTtsVoice || "Vivian";
          const resolved = resolveBeatClauseInstruct({
            clause: clean,
            contextHint: spokenText,
            voiceId: voice,
          });
          turnSpeechSchedulerLocal.enqueue({
            turnGen: activeSharedTurnGen,
            beatId: stepBeatId,
            clause: clean,
            voice,
            instruct: resolved.instruct,
            droppable: true,
            allowContinuityBridge: true,
          });
        };
        const triggerSilentToolBridgeIfNeeded = (tc: ToolCall): (() => void) => {
          if (
            !settings().autoSpeakOutcome ||
            stepSpokeFallbackBridge ||
            turnAbort.signal.aborted ||
            activeTurnRunId !== myTurnRunId
          ) {
            return () => undefined;
          }
          const alreadySpokeThisStep = speech.getSpokenText().trim().length > 0;
          if (alreadySpokeThisStep) {
            turnSpokeCompanionCue = true;
            return () => undefined;
          }
          const cue = buildNaturalToolLeadIn(tc.name, tc.arguments);
          if (!cue) return () => undefined;
          // Immediate brief lead-in on step 0 first GUI action when the model emitted zero text
          if (step === 0 && !turnSpokeCompanionCue && FIRST_STEP_GUI_BRIDGE_TOOLS.has(tc.name)) {
            stepSpokeFallbackBridge = true;
            turnSpokeCompanionCue = true;
            enqueueStepBridgeCue(cue);
            return () => undefined;
          }
          // Delayed reassuring cue if a slow tool (MCP image gen, shell, web) runs >1.8s in silence
          if (SLOW_BRIDGE_TOOL_RE.test(tc.name)) {
            const timer = setTimeout(() => {
              if (
                stepSpokeFallbackBridge ||
                turnAbort.signal.aborted ||
                activeTurnRunId !== myTurnRunId ||
                !settings().autoSpeakOutcome ||
                speech.getSpokenText().trim().length > 0 ||
                isLocalSpeechBusy()
              ) {
                return;
              }
              stepSpokeFallbackBridge = true;
              turnSpokeCompanionCue = true;
              enqueueStepBridgeCue(cue);
            }, 1800);
            return () => clearTimeout(timer);
          }
          return () => undefined;
        };

        // Streaming ActionQueue in Realtime Voice Mode:
        // Only allows non-visible bookkeeping tools to overlap SSE streaming; all visible desktop
        // actions wait until cloud thinking settles and `decidePreToolSpeechGate` confirms speech
        // has landed cleanly so hands never jump ahead of the mouth.
        let voiceStreamSawReadOnly = false;
        const voiceActionQueue = new StreamingActionQueue<ToolExecOutcome>({
          signal: stepAbort.signal,
          canStreamExecute: (tc) => {
            if (isConcurrentSafeTool(tc.name)) {
              voiceStreamSawReadOnly = true;
              return false;
            }
            return canStreamExecuteVoiceTool({
              toolCall: tc,
              sawReadOnlyInStream: voiceStreamSawReadOnly,
              hasLiveTurnSteers: liveTurnSteers.length > 0,
              requiresConfirmation: assessToolRisk(tc.name, tc.arguments).requiresConfirmation,
              executionMode: stepExecutionMode,
            });
          },
          executor: async (tc) => {
            if (isVisibleDesktopActionTool(tc.name)) {
              advanceBeatForStep("next_beat_stream_action");
            }
            isExecutingTools = true;
            turnHasSpokenOrActed = true;
            realtimeActionRunning.set(true);
            if (isSubstantiveActionTool(tc.name)) {
              ensureVoiceTrajectory();
            }
            const clearBridge = triggerSilentToolBridgeIfNeeded(tc);
            try {
              return await executeVoiceToolWithVisualSync(tc, () => voiceActionQueue.haltPending());
            } finally {
              clearBridge();
            }
          },
        });

        // Human-like slow-thinking bridge: if a cloud LLM turn takes >3.8s before emitting its
        // first token while Halo is completely silent (and user is not speaking), murmur ONE brief
        // droppable natural filler so Halo never feels frozen like a statue on a rare tail-latency turn.
        const SLOW_THINK_HUM_CUES = ["嗯，我想一下…", "稍等，我看一眼…"];
        let slowThinkVoiceTimer: ReturnType<typeof setTimeout> | null =
          settings().autoSpeakOutcome && !turnUsedThinkingHum
            ? setTimeout(() => {
                slowThinkVoiceTimer = null;
                if (
                  liveLlmFirstDeltaAt > 0 ||
                  turnUsedThinkingHum ||
                  stepAbort.signal.aborted ||
                  turnAbort.signal.aborted ||
                  activeTurnRunId !== myTurnRunId ||
                  !settings().autoSpeakOutcome ||
                  isExecutingTools ||
                  isLocalSpeechBusy() ||
                  isLocalUserSpeaking() ||
                  isAsrTranscribingOrQueued()
                ) {
                  return;
                }
                turnUsedThinkingHum = true;
                const hum = SLOW_THINK_HUM_CUES[step % SLOW_THINK_HUM_CUES.length];
                enqueueStepBridgeCue(hum);
              }, 3800)
            : null;
        const clearSlowThinkTimers = () => {
          if (slowThinkHintTimer) {
            clearTimeout(slowThinkHintTimer);
            slowThinkHintTimer = null;
          }
          if (slowThinkVoiceTimer) {
            clearTimeout(slowThinkVoiceTimer);
            slowThinkVoiceTimer = null;
          }
        };

        const liveSpecCursor = new SpeculativeCursorController({
          canPreMove: () =>
            !stepAbort.signal.aborted &&
            !turnAbort.signal.aborted &&
            !voiceTakeoverPaused &&
            activeTurnRunId === myTurnRunId &&
            (stepExecutionMode || (!isLocalSpeechBusy() && !speech.hasEnqueuedSpeech())) &&
            !voiceActionQueue.hasStreamedActions,
          performPreMove: async (target) => {
            const resolved = resolveTargetCoords({
              x: target.x,
              y: target.y,
              coordinateSpace: target.coordinateSpace,
              screen: target.screen,
            });
            const useLogical = resolved.coordinateSpace !== "image";
            await Native.mouseAction({
              action: "move",
              x: resolved.coordinateSpace === "image" ? target.x : resolved.logicalX,
              y: resolved.coordinateSpace === "image" ? target.y : resolved.logicalY,
              coordinateSpace: useLogical ? "logical" : "image",
              imageWidth: !useLogical ? resolved.screenMeta?.imageWidth : undefined,
              imageHeight: !useLogical ? resolved.screenMeta?.imageHeight : undefined,
              logicalOriginX: !useLogical ? resolved.screenMeta?.logicalOriginX : undefined,
              logicalOriginY: !useLogical ? resolved.screenMeta?.logicalOriginY : undefined,
              logicalWidth: !useLogical ? resolved.screenMeta?.logicalWidth : undefined,
              logicalHeight: !useLogical ? resolved.screenMeta?.logicalHeight : undefined,
              speed: resolveEffectiveActionSpeed(),
              skipAxProbe: true,
            });
          },
        });

        try {
          response = await callModel({
            preset,
            creds,
            systemPrompt: liveSplitPrompt.staticPrefix,
            systemPromptDynamic: liveSplitPrompt.dynamicTail || undefined,
            promptCacheKey: livePromptCacheKey,
            messages: liveMessages,
            tools,
            thinkingLevelOverride: liveThinkingLevel,
            liveVoiceMode: !stepExecutionMode,
            signal: stepAbort.signal,
            onFirstByteRetry: (attempt, timeoutMs) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              logEvent({
                level: "warn",
                module: "llm",
                event: "llm.first_byte_retry",
                sessionId: callSessionId ?? traceSessionId,
                runId: callRunId,
                turnId: voiceTurnId,
                step,
                mode: liveTraceMode,
                ok: false,
                durationMs: Date.now() - liveLlmStartedAt,
                msg: `Live LLM stalled ${Math.round(timeoutMs / 1000)}s before first byte; re-dialing (attempt ${attempt})`,
                data: { provider: preset.id, model: activeModelName, attempt, timeoutMs },
              });
              realtimeLiveStatus.set("重连思考中…");
              syncLiveCursorState("thinking", {
                label: "重连思考中…",
                keepDetached: turnUsedSpatialMouse,
              });
            },
            onTextDelta: (delta) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              clearSlowThinkTimers();
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              speech.pushDelta(delta);
            },
            onToolCallStart: (toolName) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              clearSlowThinkTimers();
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              speech.markToolCallStarted(toolName);
              // Keep the calm "说话中…" status while Halo is still narrating before a visible
              // desktop action, instead of flashing a premature "点击/快捷键" spinner mid-sentence.
              if (
                isVisibleDesktopActionTool(toolName) &&
                (speech.hasEnqueuedSpeech() || isLocalSpeechBusy())
              ) {
                return;
              }
              const label = friendlyToolStatus(toolName);
              realtimeLiveStatus.set(label);
              setCursorStatus(label, undefined, "spinner", undefined, {
                keepDetached: turnUsedSpatialMouse,
              });
            },
            onToolCallDelta: (toolName, partialArgsJson, index) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              liveSpecCursor.onToolCallDelta(toolName, partialArgsJson, index);
            },
            onToolCallReady: (tc) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              clearSlowThinkTimers();
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              liveSpecCursor.dispose();
              voiceActionQueue.enqueueFromStream(tc);
            },
          });
        } catch (callErr) {
          liveSpecCursor.dispose();
          voiceActionQueue.haltPending();
          if (
            voiceTakeoverPaused ||
            stepAbort.signal.reason === "human_takeover" ||
            turnAbort.signal.reason === "human_takeover"
          ) {
            speech.cancel();
            if (activeSpeech === speech) activeSpeech = null;
            pauseVoiceTurnForTakeover();
            return;
          }
          // Explicit steering interrupted the in-flight LLM stream: keep task & plan intact and
          // immediately loop to consume `liveTurnSteers` with a fresh screen observation!
          if (
            !turnAbort.signal.aborted &&
            stepAbort.signal.aborted &&
            stepAbort.signal.reason === "steered" &&
            activeTurnRunId === myTurnRunId
          ) {
            speech.cancel();
            if (activeSpeech === speech) activeSpeech = null;
            continue;
          }
          if (
            !stepAbort.signal.aborted &&
            activeTurnRunId === myTurnRunId &&
            isContextOverflowError(callErr)
          ) {
            liveLlmCompacted = true;
            logEvent({
              level: "warn",
              module: "llm",
              event: "llm.context_overflow_retry",
              sessionId: callSessionId ?? traceSessionId,
              runId: callRunId,
              turnId: voiceTurnId,
              step,
              mode: liveTraceMode,
              msg: `Live context overflow on ${activeModelName || preset.id}; compacting`,
            });
            realtimeLiveStatus.set("整理上下文…");
            syncLiveCursorState("thinking", {
              label: "整理上下文…",
              keepDetached: turnUsedSpatialMouse,
            });
            const forced = await compactConversationIfNeeded({
              preset,
              creds,
              baseSystemPrompt,
              messages: liveMessages,
              existingSummary: liveMemorySummary,
              compactedCount: liveCompactedCount,
              originalGoal: liveVoiceOriginalGoal,
              plan: liveTaskPlan(),
              signal: stepAbort.signal,
              force: true,
              compactionTimeoutMs: 7_000,
            });
            if (forced.usage) {
              if (callSessionId) {
                recordSessionTokenUsage(callSessionId, forced.usage, activeModelName, {
                  baseUrl: resolveEffectiveBaseUrl(preset, creds),
                  defaultBaseUrl: preset.defaultBaseUrl,
                  providerId: preset.id,
                });
              } else {
                pendingUsage.push({ usage: forced.usage, model: activeModelName });
              }
            }
            if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
            if (stepAbort.signal.aborted && stepAbort.signal.reason === "steered") {
              speech.cancel();
              if (activeSpeech === speech) activeSpeech = null;
              continue;
            }
            liveMessages = forced.messages;
            liveMemorySummary = forced.memorySummary;
            liveCompactedCount = forced.compactedCount;
            schedulePersistContinuousConversation();
            syncLiveCursorState("thinking", {
              label: buildPlanProgressLabel("思考中…"),
              keepDetached: turnUsedSpatialMouse,
            });
            const retryBundle = createStepSpeech();
            speech = retryBundle.speech;
            getStreamingId = retryBundle.getStreamingId;
            beatRecord = retryBundle.beatRecord;
            activeSpeech = speech;
            const retryVoiceSplit = buildSplitSystemPrompt(
              cachedPromptParts.staticPrefix,
              liveMemorySummary,
              {
                originalGoal: liveVoiceOriginalGoal,
                plan: liveTaskPlan(),
                extraDynamicSections: cachedPromptParts.dynamicSections,
              },
            );
            response = await callModel({
              preset,
              creds,
              systemPrompt: retryVoiceSplit.staticPrefix,
              systemPromptDynamic: retryVoiceSplit.dynamicTail,
              messages: liveMessages,
              tools,
              thinkingLevelOverride: liveThinkingLevel,
              signal: stepAbort.signal,
              onTextDelta: (delta) => {
                if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
                speech.pushDelta(delta);
              },
              onToolCallStart: (toolName) => {
                if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
                speech.markToolCallStarted(toolName);
                const label = friendlyToolStatus(toolName);
                realtimeLiveStatus.set(label);
                setCursorStatus(label, undefined, "spinner", undefined, {
                  keepDetached: turnUsedSpatialMouse,
                });
              },
            });
          } else {
            if (!stepAbort.signal.aborted) {
              logEvent({
                level: "error",
                module: "llm",
                event: "llm.call_error",
                sessionId: callSessionId ?? traceSessionId,
                runId: callRunId,
                turnId: voiceTurnId,
                step,
                mode: liveTraceMode,
                ok: false,
                durationMs: Date.now() - liveLlmStartedAt,
                msg: `Live model call failed (${preset.id}/${activeModelName})`,
                data: { provider: preset.id, model: activeModelName, thinkingLevel: liveThinkingLevel },
                error: callErr,
              });
            }
            throw callErr;
          }
        } finally {
          clearSlowThinkTimers();
          turnAbort.signal.removeEventListener("abort", onTurnAbortForStep);
          if (activeStepAbort === stepAbort) activeStepAbort = null;
        }

        const hasToolCalls = response.toolCalls.length > 0;
        const finalDisplay = await speech.finish(
          hasToolCalls,
          response.toolCalls.map((tc) => tc.name),
        );
        if (activeSpeech === speech) {
          activeSpeech = null;
        }
        if (response.usage) {
          if (callSessionId) {
            recordSessionTokenUsage(callSessionId, response.usage, activeModelName, {
              baseUrl: resolveEffectiveBaseUrl(preset, creds),
              defaultBaseUrl: preset.defaultBaseUrl,
              providerId: preset.id,
            });
          } else {
            pendingUsage.push({ usage: response.usage, model: activeModelName });
            if (pendingUsage.length > 64) pendingUsage.shift();
          }
        }
        voiceInputGuard.recordLlmRtt(Date.now() - liveLlmStartedAt);
        logEvent({
          level: "info",
          module: "llm",
          event: "llm.call",
          sessionId: callSessionId ?? traceSessionId,
          runId: callRunId,
          turnId: voiceTurnId,
          step,
          mode: liveTraceMode,
          ok: true,
          durationMs: Date.now() - liveLlmStartedAt,
          msg: `Live ${activeModelName || preset.id} replied (${response.toolCalls.length} tools, ${Date.now() - liveLlmStartedAt}ms)`,
          data: {
            provider: preset.id,
            model: activeModelName,
            thinkingLevel: liveThinkingLevel,
            speedLane: stepSpeedChoice.lane,
            ...(liveLlmFirstDeltaAt ? { ttftMs: liveLlmFirstDeltaAt - liveLlmStartedAt } : {}),
            ...(response.usage
              ? {
                  inputTokens: response.usage.inputTokens,
                  outputTokens: response.usage.outputTokens,
                  cachedTokens: response.usage.cachedTokens ?? 0,
                }
              : {}),
            toolCalls: response.toolCalls.map((t) => t.name).slice(0, 8),
            ...(liveLlmCompacted ? { compacted: true } : {}),
          },
        });
        if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;

        const cleanReply =
          finalDisplay ||
          parseVoiceToneTag(parseTimingTag(parsePointTag(response.text).spokenText).cleanText)
            .cleanText;
        const streamingAssistantId = getStreamingId();
        if (speech.hasEnqueuedSpeech() && cleanReply) {
          lastSpokenTurnState = {
            turnGen: speech.turnGen,
            clauses: speech.getEnqueuedClauses(),
            fullText: cleanReply,
            startedAt: Date.now(),
          };
        }
        if (cleanReply) {
          if (!hasToolCalls) {
            if (!streamingAssistantId) {
              appendTimeline({ kind: "assistant", title: cleanReply });
            } else {
              updateTimelineTitle(streamingAssistantId, cleanReply);
            }
            lastRealtimeCallOutcome = cleanReply;
            liveRealtimeTranscriptBuffer.push({ role: "assistant", text: cleanReply });
            if (liveRealtimeTranscriptBuffer.length >= 12) {
              const flushed = liveRealtimeTranscriptBuffer.splice(0, liveRealtimeTranscriptBuffer.length);
              scheduleRealtimeCallEvolution({ transcriptTurns: flushed });
            }
            if (callSessionId) {
              saveSessionOutcome(callSessionId, cleanReply);
              setSessionDuration(callSessionId, getLiveSessionDurationMs());
            }
          } else {
            if (streamingAssistantId) {
              updateTimelineTitle(streamingAssistantId, cleanReply);
            }
            if (speech.hasEnqueuedSpeech()) {
              liveRealtimeTranscriptBuffer.push({ role: "assistant", text: cleanReply });
            }
          }
        }

        const assistantConvMsg: Extract<ChatMessage, { role: "assistant" }> = {
          role: "assistant",
          text: cleanReply || response.text,
          toolCalls: hasToolCalls ? response.toolCalls : undefined,
        };
        beatRecord.hasToolCalls = hasToolCalls;
        beatRecord.convMsgRef = assistantConvMsg;
        if (streamingAssistantId) {
          beatRecord.timelineId = streamingAssistantId;
        }
        liveMessages.push(assistantConvMsg);
        if (!hasToolCalls) {
          schedulePersistContinuousConversation();
        }

        if (!hasToolCalls) {
          // If the user steered while the final reply was streaming, keep the turn alive to handle it!
          if (liveTurnSteers.length > 0) {
            continue;
          }
          if (liveTaskPlan().some((st) => st.status === "in_progress")) {
            liveTaskPlan.update((prev) =>
              prev.map((st) => (st.status === "in_progress" ? { ...st, status: "done" } : st)),
            );
          }
          // In Execution Mode, when Halo finishes with a text answer and didn't already draw/annotate
          // on screen, display a crisp non-blocking visual note on screen whenever the main panel is hidden.
          if (
            !isVoiceInteractionMode() &&
            cleanReply &&
            !turnUsedAnnotateScreen &&
            !turnAbort.signal.aborted &&
            activeTurnRunId === myTurnRunId
          ) {
            const mainState = Window.get("main")?.state();
            const mainVisibleAndFocused = Boolean(mainState?.visible && mainState?.focused);
            if (!mainVisibleAndFocused) {
              void showSilentVisualFallbackNote(cleanReply);
            }
          }
          break;
        }

        // Track consecutive identical single-tool repeats without stopping legitimate long tasks
        const stepToolSig = response.toolCalls
          .map((tc) => `${tc.name}:${JSON.stringify(tc.arguments ?? {})}`)
          .join("|");
        if (stepToolSig && stepToolSig === repeatedToolSig) {
          repeatedToolStreak += 1;
        } else {
          repeatedToolSig = stepToolSig;
          repeatedToolStreak = 1;
        }

        // Universal human beat-advance: before running any visible desktop action on a new step
        // (typing, screen writing/drawing, clicking, scrolling), naturally drop stale un-spoken
        // clauses from older beats while letting the currently playing short clause finish smoothly.
        if (response.toolCalls.some((tc) => isVisibleDesktopActionTool(tc.name))) {
          advanceBeatForStep("next_beat_batch_action");
        }

        // Settled speech-action gate ("先想完、说稳、再动手"):
        // Under default `speak_first` (or explicit `wait_for_speech` / teardown), waits calmly
        // with progress-aware tracking and a brief natural breath settle until active narration
        // completes before committing visible desktop mutations (page flips, clicks, typing).
        const effectiveTimingMode = speech.getEffectiveTimingMode();
        const priorBeatSpeechBusy = turnSpeechSchedulerLocal.hasQueuedWorkBeforeBeat(stepBeatId);
        const priorOrCurrentSpeechActive = speech.hasEnqueuedSpeech() || isLocalSpeechBusy();
        const preToolGate = decidePreToolSpeechGate({
          timingMode: effectiveTimingMode,
          toolCalls: response.toolCalls,
          hasEnqueuedSpeechInThisStep: speech.hasEnqueuedSpeech(),
          hasHeldVisualSpeechInThisStep: speech.hasHeldVisualSpeech(),
          priorOrCurrentSpeechBusy: priorOrCurrentSpeechActive,
          priorBeatSpeechBusy,
          executionMode: stepExecutionMode,
        });
        if (
          preToolGate === "wait_idle" &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId
        ) {
          if (isLocalSpeakerActive() && !realtimeLiveMuted()) {
            realtimeLiveStatus.set("说话中…");
            syncLiveCursorState("speaking", { keepDetached: turnUsedSpatialMouse });
          }
          await waitForLocalSpeechIdle(180_000, turnAbort.signal, {
            minGraceMs: 260,
            settleQuietMs: 260,
          });
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
        } else if (
          preToolGate === "wait_audio_start_or_backlog" &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId
        ) {
          if (speech.hasEnqueuedSpeech() && !isLocalSpeakerActive()) {
            await speech.waitForAudioStart(900, turnAbort.signal);
          }
          await waitForLocalSpeechBacklogBelow(1400, 2600, 6000, turnAbort.signal);
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
        }

        isExecutingTools = true;
        turnHasSpokenOrActed = true;
        resetLiveCursorStateCache();
        realtimeActionRunning.set(true);
        let ranGuiMutation = false;
        let ranHoverTool = false;
        let ranAppLaunchTool = false;
        let spokeToolTextInBatch = false;
        let voiceRanSweepWithImage = false;
        let batchGuiTrace: GuiActionTraceMeta | null = null;
        let batchGuiOk = true;
        const frontmostBeforeBatch = lastFrontmostApp;

        const voiceToolGroups = partitionToolCallBatch(response.toolCalls);
        let voiceProcessed = 0;

        for (const group of voiceToolGroups) {
          if (voiceTakeoverPaused || turnAbort.signal.reason === "human_takeover") {
            voiceActionQueue.haltPending();
            pauseVoiceTurnForTakeover(response.toolCalls.slice(voiceProcessed));
            return;
          }
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
            pushMissingToolPlaceholders(response.toolCalls.slice(voiceProcessed), { cancelled: true });
            return;
          }
          // If the user spoke a live steering instruction while an earlier tool in this batch ran,
          // stop running obsolete remaining tools in the batch so Halo reacts immediately!
          if (voiceProcessed > 0 && liveTurnSteers.length > 0) {
            pushMissingToolPlaceholders(response.toolCalls.slice(voiceProcessed), {
              skipped: true,
              note: "User gave a live steering update; skipped remaining batched tools to respond immediately.",
            });
            break;
          }

          if (group.parallel && group.calls.length >= 2) {
            realtimeLiveStatus.set(`并行查询 (${group.calls.length})…`);
            clearCursorActivity("fg_task");
            for (const tc of group.calls) {
              const hint = cursorHintForTool(tc.name, tc.arguments) ?? friendlyToolStatus(tc.name);
              setCursorActivity({
                id: `tool:${tc.id}`,
                label: hint,
                mode: "spinner",
                priority: CURSOR_PRIORITY.FOREGROUND_TASK,
                keepDetached: turnUsedSpatialMouse,
                isWork: true,
              });
            }
            const settled = await runWithConcurrencyLimit(
              group.calls,
              MAX_CONCURRENT_TOOLS,
              async (tc) => {
                const clearBridge = triggerSilentToolBridgeIfNeeded(tc);
                try {
                  if (isSubstantiveActionTool(tc.name)) {
                    ensureVoiceTrajectory();
                  }
                  const outcome = await executeTool(tc.name, tc.arguments, turnAbort.signal, {
                    skipCursorHint: true,
                  });
                  return { tc, outcome, error: null as unknown };
                } catch (err) {
                  return { tc, outcome: null as ToolExecOutcome | null, error: err };
                } finally {
                  clearBridge();
                  clearCursorActivity(`tool:${tc.id}`);
                }
              },
            );
            clearCursorActivitiesByPrefix("tool:");
            if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
              pushMissingToolPlaceholders(response.toolCalls.slice(voiceProcessed), {
                cancelled: true,
              });
              return;
            }
            batch(() => {
              for (const entry of settled) {
                const { tc, outcome, error } = entry;
                if (error || !outcome) {
                  const errMsg = error instanceof Error ? error.message : String(error ?? "Tool failed");
                  appendTimeline({
                    kind: "tool",
                    title: `${tc.name} 失败`,
                    detail: errMsg,
                    ok: false,
                  });
                  liveMessages.push({
                    role: "tool",
                    toolCallId: tc.id,
                    toolName: tc.name,
                    content: JSON.stringify({ error: errMsg }),
                  });
                  continue;
                }
                appendTimeline({
                  kind: "tool",
                  title: outcome.summary,
                  ok: outcome.ok,
                });
                liveMessages.push({
                  role: "tool",
                  toolCallId: tc.id,
                  toolName: tc.name,
                  content: outcome.content,
                  images: outcome.images,
                });
              }
              if (callSessionId) {
                setSessionDuration(callSessionId, getLiveSessionDurationMs());
              }
            });
            pruneOldScreenImages();
            voiceProcessed += group.calls.length;
            continue;
          }

          const tc = group.calls[0];
          const i = voiceProcessed;
          voiceProcessed += 1;

          const voiceStreamedPromise = voiceActionQueue.getPromise(tc.id);

          if (!tc.name || tc.parseError) {
            liveMessages.push({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name || "unknown",
              content: JSON.stringify({ error: tc.parseError || "Invalid tool call" }),
            });
            continue;
          }
          try {
            let outcome: ToolExecOutcome;
            let voiceReadyToStartMs = 0;
            let voiceExecutionMs = 0;
            if (voiceStreamedPromise) {
              const settled = await voiceStreamedPromise;
              if (voiceTakeoverPaused || turnAbort.signal.reason === "human_takeover") {
                voiceActionQueue.haltPending();
                pauseVoiceTurnForTakeover(response.toolCalls.slice(i));
                return;
              }
              if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return;
              }
              voiceReadyToStartMs = settled.timing.readyToStartMs;
              voiceExecutionMs = settled.timing.executionMs;
              if (settled.status === "cancelled") {
                pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return;
              }
              if (settled.status === "error") {
                throw settled.error ?? new Error("Streamed voice tool failed");
              }
              outcome = settled.value!;
            } else {
              // Inter-tool speech beat gate (Voice Mode only; Execution Mode fires with 0ms wait)
              if (
                !stepExecutionMode &&
                spokeToolTextInBatch &&
                (LIVE_VISUAL_COMPANION_TOOLS.has(tc.name) ||
                  isVisualTeardownToolCall(tc.name, tc.arguments) ||
                  ((effectiveTimingMode === "speak_first" || effectiveTimingMode === "visual_first") &&
                    LIVE_SPEAK_FIRST_GATED_TOOLS.has(tc.name)))
              ) {
                await waitForLocalSpeechIdle(180_000, turnAbort.signal, {
                  minGraceMs: 260,
                  settleQuietMs: 260,
                });
                if (voiceTakeoverPaused || turnAbort.signal.reason === "human_takeover") {
                  voiceActionQueue.haltPending();
                  pauseVoiceTurnForTakeover(response.toolCalls.slice(i));
                  return;
                }
                if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                  pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                  return;
                }
              }
              if (isVisibleDesktopActionTool(tc.name)) {
                advanceBeatForStep("next_beat_tool_action");
              }
              if (isSubstantiveActionTool(tc.name)) {
                ensureVoiceTrajectory();
              }
              const tVoiceExec0 = Date.now();
              const clearBridge = triggerSilentToolBridgeIfNeeded(tc);
              try {
                outcome = await executeVoiceToolWithVisualSync(tc);
              } finally {
                clearBridge();
              }
              voiceExecutionMs = Math.max(0, Date.now() - tVoiceExec0);
              if (voiceTakeoverPaused || turnAbort.signal.reason === "human_takeover") {
                voiceActionQueue.haltPending();
                pauseVoiceTurnForTakeover(response.toolCalls.slice(i + 1));
                return;
              }
              if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return;
              }
            }
            voiceInputGuard.recordConfirmedCommand({
              id: tc.id,
              tool: tc.name,
              summary: outcome.summary,
              ok: outcome.ok,
              readyToStartMs: voiceReadyToStartMs,
              executionMs: voiceExecutionMs,
            });
            if (outcome.ok && LIVE_GUI_MUTATION_TOOLS.has(tc.name)) {
              ranGuiMutation = true;
              voiceHasRunGuiAction = true;
              ensureVoiceTakeoverWatcher();
              if (tc.name === "screen_sweep_sample" && Boolean(outcome.images?.length)) {
                voiceRanSweepWithImage = true;
              }
              batchGuiOk = outcome.ok;
              batchGuiTrace = outcome.guiTrace ?? { tool: tc.name };
              if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) {
                ranAppLaunchTool = true;
              }
            }
            if (
              tc.name.startsWith("mouse_") ||
              tc.name === "annotate_screen" ||
              tc.name === "screen_sweep_sample"
            ) {
              turnUsedSpatialMouse = true;
              retainSpatialCursorDwell();
            }
            if (outcome.ok && tc.name === "mouse_move") {
              ranHoverTool = true;
            }
            // Post-visual natural speech handoff ("画完/写完再自然衔接说话")
            if (outcome.ok && LIVE_VISUAL_COMPANION_TOOLS.has(tc.name)) {
              if (tc.name === "annotate_screen") {
                turnUsedAnnotateScreen = true;
              }
              if (speech.hasHeldVisualSpeech()) {
                const released = await speech.releaseHeldVisualSpeech();
                if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                  pushMissingToolPlaceholders(response.toolCalls.slice(i + 1), { cancelled: true });
                  return;
                }
                if (released) {
                  spokeToolTextInBatch = true;
                  turnHasSpokenOrActed = true;
                  const spokenFull = speech.getSpokenText() || cleanReply;
                  lastSpokenTurnState = {
                    turnGen: speech.turnGen,
                    clauses: speech.getEnqueuedClauses(),
                    fullText: spokenFull,
                    startedAt: Date.now(),
                  };
                  if (spokenFull) {
                    liveRealtimeTranscriptBuffer.push({ role: "assistant", text: spokenFull });
                    if (callSessionId) {
                      saveSessionOutcome(callSessionId, spokenFull);
                    }
                  }
                }
              }
              if (outcome.spokenText) {
                const spokeToolText = await speech.speakImmediate(outcome.spokenText);
                if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                  pushMissingToolPlaceholders(response.toolCalls.slice(i + 1), { cancelled: true });
                  return;
                }
                if (spokeToolText) {
                  spokeToolTextInBatch = true;
                  turnHasSpokenOrActed = true;
                  lastSpokenTurnState = {
                    turnGen: speech.turnGen,
                    clauses: speech.getEnqueuedClauses(),
                    fullText: outcome.spokenText,
                    startedAt: Date.now(),
                  };
                  appendTimeline({ kind: "assistant", title: outcome.spokenText });
                  liveRealtimeTranscriptBuffer.push({ role: "assistant", text: outcome.spokenText });
                  if (callSessionId) {
                    saveSessionOutcome(callSessionId, outcome.spokenText);
                  }
                } else if (!settings().autoSpeakOutcome) {
                  appendTimeline({ kind: "assistant", title: outcome.spokenText });
                  liveRealtimeTranscriptBuffer.push({ role: "assistant", text: outcome.spokenText });
                  if (callSessionId) {
                    saveSessionOutcome(callSessionId, outcome.spokenText);
                  }
                }
              }
            }
            appendTimeline({
              kind: "tool",
              title: outcome.summary,
              ok: outcome.ok,
            });
            if (outcome.ok && outcome.recordedStep && TRAJECTORY_TOOLS.has(outcome.recordedStep.tool)) {
              const sid = ensureVoiceTrajectory();
              appendRecordedStep(sid, outcome.recordedStep);
            }
            if (callSessionId) {
              setSessionDuration(callSessionId, getLiveSessionDurationMs());
            }

            liveMessages.push({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name,
              content: outcome.content,
              images: outcome.images,
            });
            pruneOldScreenImages();
          } catch (err) {
            if (
              (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") ||
              voiceTakeoverPaused ||
              turnAbort.signal.reason === "human_takeover"
            ) {
              voiceActionQueue.haltPending();
              pauseVoiceTurnForTakeover(response.toolCalls.slice(i));
              return;
            }
            const errMsg = err instanceof Error ? err.message : String(err);
            appendTimeline({
              kind: "tool",
              title: `${tc.name} 失败`,
              detail: errMsg,
              ok: false,
            });
            liveMessages.push({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name,
              content: JSON.stringify({ error: errMsg }),
            });
          }
        }

        // Safety net: if any held visual narration remained unreleased after the batch (e.g. a
        // paired board_annotate errored), release it cleanly unless the turn was aborted.
        if (
          speech.hasHeldVisualSpeech() &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId
        ) {
          const released = await speech.releaseHeldVisualSpeech();
          if (released) {
            turnHasSpokenOrActed = true;
            const spokenFull = speech.getSpokenText() || cleanReply;
            if (spokenFull) {
              lastSpokenTurnState = {
                turnGen: speech.turnGen,
                clauses: speech.getEnqueuedClauses(),
                fullText: spokenFull,
                startedAt: Date.now(),
              };
            }
          }
        }

        // Event-driven post-action freshness barrier (zero hardcoded fixed sleep):
        //  - After GUI mutations: returns settled high-clarity SCStream frame + change telemetry.
        //  - After non-GUI-mutation tools (mouse_move, wait, run_shell, get_ui_tree, etc.): runs
        //    a fast change-driven live check and pushes the latest real-time frame whenever the
        //    screen actually changed, so the model never operates on stale visuals.
        if (
          ranGuiMutation &&
          !voiceRanSweepWithImage &&
          effectiveVision &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId
        ) {
          setCursorStatus("同步画面…", undefined, "spinner", undefined, {
            keepDetached: turnUsedSpatialMouse,
          });
          const freshFrame = await grabLiveSharedScreenFrame({
            requireFreshAfterAction: true,
            freshWaitBudgetMs: ranAppLaunchTool
              ? stepExecutionMode
                ? 520
                : 780
              : stepExecutionMode
                ? 220
                : 380,
            liveVoiceFast: true,
          });
          if (freshFrame?.frameHash) lastFedFrameHash = freshFrame.frameHash;
          if (freshFrame?.frontmostApp) lastFedFrontmostApp = freshFrame.frontmostApp;
          if (freshFrame) {
            turnVisualSyncLocal?.onFrameAnchored(freshFrame.frontmostApp, freshFrame.streamSeq);
          }
          if (batchGuiTrace) {
            recordGuiTraceAsync(
              buildGuiTraceEntry({
                mode: "live",
                turnId: myTurnRunId,
                step,
                ok: batchGuiOk,
                ...batchGuiTrace,
                frontmostBefore: frontmostBeforeBatch || undefined,
                frontmostAfter: freshFrame?.frontmostApp || lastFrontmostApp || undefined,
                frameSource: freshFrame?.frameSource,
                frameAgeMs: freshFrame?.frameAgeMs,
                captureMs: freshFrame?.captureMs,
                frameHash: freshFrame?.frameHash,
                screenChanged: freshFrame?.screenChanged,
                roiChanged: freshFrame?.roiChanged,
              }),
              {
                sessionId: callSessionId ?? traceSessionId,
                runId: callRunId,
                turnId: voiceTurnId,
              },
            );
          }
          if (
            freshFrame &&
            !turnAbort.signal.aborted &&
            activeTurnRunId === myTurnRunId &&
            liveMessages.length > 0
          ) {
            const frontmostChanged =
              Boolean(freshFrame.frontmostApp) &&
              Boolean(frontmostBeforeBatch) &&
              freshFrame.frontmostApp !== frontmostBeforeBatch;
            const effectivelyChanged =
              freshFrame.screenChanged || freshFrame.roiChanged || frontmostChanged;
            if (effectivelyChanged) {
              repeatedToolStreak = 0;
            }
            voiceInputGuard.annotateLatestScreenChange(effectivelyChanged);
            turnDualSpeed.recordStepOutcome({
              ranGuiMutation: true,
              screenChanged: effectivelyChanged,
              hadToolError: !batchGuiOk,
              toolSignature: stepToolSig,
            });
            if (stepExecutionMode && getDecisionProvider().configured && !turnAbort.signal.aborted) {
              void (async () => {
                const pulse = await Native.screenStreamPulse().catch(() => null);
                const verdict = await judgePostActionVisualOutcome({
                  sessionId: callSessionId ?? traceSessionId,
                  goal: liveVoiceOriginalGoal || spokenText,
                  toolName: batchGuiTrace?.tool || "gui_action",
                  toolSummary: batchGuiTrace?.label || batchGuiTrace?.tool || "desktop action",
                  pulse,
                  signal: turnAbort.signal,
                }).catch(() => null);
                if (verdict?.confident) {
                  turnDualSpeed.applyDecisionVisualVerdict(verdict.verdict);
                }
              })();
            }

            const lastIdx = liveMessages.length - 1;
            const lastMsg = liveMessages[lastIdx];
            if (lastMsg && lastMsg.role === "tool") {
              const voiceRuntimeNote = voiceInputGuard.formatTemporalContext({
                frontmostApp: freshFrame.frontmostApp || lastFrontmostApp,
                frontmostWindow: freshFrame.frontmostWindow,
                cursorX: lastCursorPos?.x,
                cursorY: lastCursorPos?.y,
                frameAgeMs: freshFrame.frameAgeMs,
                frameSource: freshFrame.frameSource,
                runStartedAtMs: turnStartedAt,
              });
              const shiftNote = turnVisualSyncLocal?.consumePendingShiftNote();
              const streamNote = formatLiveVideoStreamTelemetry({
                motionActive: freshFrame.motionActive,
                quietMs: freshFrame.quietMs,
                lastChangeRatio: freshFrame.lastChangeRatio,
                externalShiftNote: shiftNote,
              });
              liveMessages[lastIdx] = {
                ...lastMsg,
                content: `${lastMsg.content}\n[Live screen frame: ${freshFrame.metaLine}]${streamNote ? `\n${streamNote}` : ""}\n${voiceRuntimeNote}`,
                images: freshFrame.images,
              };
              pruneOldScreenImages();
            }
          }
        } else if (
          !ranGuiMutation &&
          effectiveVision &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId &&
          liveMessages.length > 0
        ) {
          const lastIdx = liveMessages.length - 1;
          const lastMsg = liveMessages[lastIdx];
          const batchAlreadyHasImage =
            lastMsg?.role === "tool" && Array.isArray(lastMsg.images) && lastMsg.images.length > 0;
          if (lastMsg && lastMsg.role === "tool" && !batchAlreadyHasImage) {
            const deltaFrame = await grabLiveSharedScreenFrame({
              maxFrameAgeMs: ranHoverTool ? undefined : 350,
              requireFreshAfterAction: ranHoverTool,
              freshWaitBudgetMs: ranHoverTool ? 280 : undefined,
              liveVoiceFast: true,
            });
            if (
              deltaFrame &&
              deltaFrame.images.length > 0 &&
              !turnAbort.signal.aborted &&
              activeTurnRunId === myTurnRunId
            ) {
              turnDualSpeed.recordStepOutcome({
                ranGuiMutation: false,
                hadToolError: !batchGuiOk,
                toolSignature: stepToolSig,
              });
              if (deltaFrame.frameHash) lastFedFrameHash = deltaFrame.frameHash;
              if (deltaFrame.frontmostApp) lastFedFrontmostApp = deltaFrame.frontmostApp;
              turnVisualSyncLocal?.onFrameAnchored(deltaFrame.frontmostApp, deltaFrame.streamSeq);
              const shiftNote = turnVisualSyncLocal?.consumePendingShiftNote();
              const streamNote = formatLiveVideoStreamTelemetry({
                motionActive: deltaFrame.motionActive,
                quietMs: deltaFrame.quietMs,
                lastChangeRatio: deltaFrame.lastChangeRatio,
                externalShiftNote: shiftNote,
              });
              liveMessages[lastIdx] = {
                ...lastMsg,
                content: `${lastMsg.content}\n[Live screen frame: ${deltaFrame.metaLine}]${streamNote ? `\n${streamNote}` : ""}`,
                images: deltaFrame.images,
              };
              pruneOldScreenImages();
            }
          }
        }

        if (activeTurnRunId === myTurnRunId) {
          isExecutingTools = false;
          realtimeActionRunning.set(false);
          clearCursorActivity("fg_task");
          clearCursorActivitiesByPrefix("tool:");
          if (isLocalSpeakerActive() && !realtimeLiveMuted()) {
            syncLiveCursorState("speaking", { keepDetached: turnUsedSpatialMouse });
          } else {
            syncLiveCursorState("thinking", {
              label: buildPlanProgressLabel("思考中…"),
              keepDetached: turnUsedSpatialMouse,
            });
          }
        }
      }

    } catch (err) {
      if (!turnAbort.signal.aborted && !sessionAbort.signal.aborted && activeTurnRunId === myTurnRunId) {
        turnErrored = true;
        const msg = formatFriendlyError(err);
        const disconnectAlert = buildAbnormalDisconnectNotice(err);
        logEvent({
          level: "error",
          module: "session",
          event: "session.voice_turn_error",
          sessionId: callSessionId ?? traceSessionId,
          runId: callRunId,
          turnId: voiceTurnId,
          mode: liveTraceMode,
          ok: false,
          durationMs: Date.now() - turnStartedAt,
          msg: `Voice turn failed: ${msg}`,
          error: err,
        });
        if (callSessionId) {
          updateAgent(callSessionId, (prev) => ({
            ...prev,
            lastRunId: callRunId,
            lastErrorSummary: msg.slice(0, 220),
          }));
        }
        playSfx("error");
        appendTimeline({ kind: "system", title: "语音回复出错", detail: msg, ok: false });
        voiceNotice.set({ ok: false, text: msg });
        flashCursorStatus("语音回复出错");
        if (isVoiceInteractionMode()) {
          enqueueLiveSystemVoice(disconnectAlert.spoken);
        }
      }
    } finally {
      if (activeUnlockedToolGroups === liveUnlockedGroups) {
        activeUnlockedToolGroups = null;
        activeToolsetChangedFlag = false;
      }
      stopVoiceTakeoverWatcher();
      turnVisualSync?.stop();
      sessionAbort.signal.removeEventListener("abort", onSessionAbort);
      const turnElapsedMs = Math.max(0, Date.now() - turnStartedAt);
      if (callSessionId) {
        sessionActiveDurationMs += turnElapsedMs;
        setSessionDuration(callSessionId, sessionActiveDurationMs);
      } else {
        // Turn completed without producing a trajectory -> discard its pending usage
        pendingUsage.length = 0;
      }
      lastTurnCompletedAt = Date.now();
      lastTurnCompletedApp = lastFrontmostApp;
      if (activeTurnRunId === myTurnRunId) {
        if (activeTurnAbort === turnAbort) activeTurnAbort = null;
        if (turnHandBus && activeTurnHandBus === turnHandBus) {
          if (turnAbort.signal.aborted || voiceTakeoverPaused) {
            turnHandBus.hardAbort("turn_ended");
          }
          activeTurnHandBus = null;
        }
        if (turnSpeechScheduler && activeTurnScheduler === turnSpeechScheduler) {
          if (turnAbort.signal.aborted || voiceTakeoverPaused) {
            turnSpeechScheduler.cancelAll();
            activeTurnScheduler = null;
          } else {
            turnSpeechScheduler.disposeWhenIdle();
          }
        }
        activeSpeech = null;
        isTurnBusy = false;
        isExecutingTools = false;
        activeStepIndex = 0;
        realtimeActionRunning.set(false);
        clearCursorActivity("fg_task");
        clearCursorActivitiesByPrefix("tool:");
        if (realtimeLiveActive()) {
          if (voiceTakeoverPaused) {
            const pausedInfo = realtimeLivePausedInfo();
            realtimeLiveStatus.set(
              pausedInfo?.statusLabel || "已暂停（手动接管）· 说「继续」恢复",
            );
            syncLiveCursorState("paused", {
              label: pausedInfo?.cursorLabel || "已暂停 · 说「继续」恢复",
              keepDetached: false,
              force: true,
            });
          } else if (realtimeLiveMuted()) {
            realtimeLiveStatus.set("已静音");
            syncLiveCursorState("muted", { keepDetached: turnUsedSpatialMouse });
          } else if (isLocalSpeakerActive()) {
            realtimeLiveStatus.set("说话中…");
            syncLiveCursorState("speaking", { keepDetached: turnUsedSpatialMouse });
          } else if (realtimeSessionMode() === "ptt") {
            realtimeLiveStatus.set("松手待命");
            syncLiveCursorState("ptt_standby");
          } else {
            realtimeLiveStatus.set("聆听中…");
            syncLiveCursorState("listening", { keepDetached: turnUsedSpatialMouse });
          }
          if (realtimeSessionMode() === "ptt" && !voiceTakeoverPaused) {
            schedulePttAutoCloseIfIdle(turnErrored ? "turn_error" : "turn_completed");
          }
        }
        // Keep the simulated pointer stably parked for 4s after spatial actions (or until user
        // moves physical mouse) so hover controls/progress bars stay open & follow-ups stay seamless.
        if (turnUsedSpatialMouse && !turnAbort.signal.aborted) {
          scheduleSpatialCursorDwellRelease(4000);
        } else if (turnAbort.signal.aborted) {
          releaseSpatialCursorDwell({ force: true });
        }
      }
    }
  };

  const scheduleVoiceTurn = (
    effectiveSpoken: string,
    opts?: { interruptedPivot?: boolean; coalesceReplace?: boolean },
  ) => {
    cancelPendingPttAutoClose();
    const myTurnRunId = ++turnRunSeq;
    activeTurnRunId = myTurnRunId;
    lastUserInputAtMs = Date.now();
    lastPendingUserText = effectiveSpoken;
    const wasPreemptingBusy = isTurnBusy;
    if (wasPreemptingBusy) {
      const partial = estimateInterruptedExcerpt();
      if (partial && !lastInterruptedAssistantSnippet) {
        lastInterruptedAssistantSnippet = partial;
      }
      lastSpokenTurnState = null;
      activeTurnScheduler?.cancelAll();
      activeTurnScheduler = null;
      activeSpeech?.cancel();
      activeSpeech = null;
      activeStepAbort?.abort("preempted");
      activeStepAbort = null;
      activeTurnAbort?.abort("preempted");
      void Native.cancelActiveExecution().catch(() => undefined);
    }
    // Wait briefly (<= 180ms when preempting a slow tool) so normal cleanup completes first
    // without ever letting a sluggish shell/app tool block a fresh user voice intent!
    const prevChain = turnExecutionChain.catch(() => undefined);
    const gate = wasPreemptingBusy
      ? Promise.race([prevChain, new Promise<void>((r) => setTimeout(r, 180))])
      : prevChain;
    turnExecutionChain = gate.then(() => {
      if (activeTurnRunId !== myTurnRunId) return;
      liveMessages = sanitizeMessageHistory(liveMessages);
      return runVoiceTurn(effectiveSpoken, myTurnRunId, opts);
    });
  };

  const cancelLiveActionOnly = (): boolean => {
    const hadSide = cancelSideChannelReply();
    const hadTask = isTurnBusy || isExecutingTools || realtimeActionRunning();
    if (!hadTask && !hadSide) return false;
    if (hadTask) {
      activeTurnRunId = ++turnRunSeq;
      activeSpeech?.cancel();
      activeSpeech = null;
      activeStepAbort?.abort("user_stop");
      activeStepAbort = null;
      activeTurnAbort?.abort("user_stop");
      activeTurnAbort = null;
      isTurnBusy = false;
      isExecutingTools = false;
      activeStepIndex = 0;
      liveTurnSteers.length = 0;
      liveTaskPlan.set([]);
      pausedVoiceTask = null;
      realtimeLivePausedInfo.set(null);
      lastCaptureMeta = null;
      lastCaptureScreens = [];
      realtimeActionRunning.set(false);
      clearCursorActivity("fg_task");
      clearCursorActivitiesByPrefix("tool:");
      releaseSpatialCursorDwell({ force: true });
      void Native.cancelActiveExecution().catch(() => undefined);
      appendTimeline({ kind: "system", title: "已停止当前桌面操作", ok: true });
    }
    if (realtimeLiveActive()) {
      syncLiveCursorState(
        realtimeLiveMuted()
          ? "muted"
          : realtimeSessionMode() === "ptt"
            ? "ptt_standby"
            : "listening",
        { force: true },
      );
      if (realtimeSessionMode() === "ptt") {
        schedulePttAutoCloseIfIdle("task_cancelled");
      }
    }
    return true;
  };

  const interruptLiveSpeechOnly = (): boolean => {
    const hadSide = cancelSideChannelReply();
    const hadSpeech = Boolean(activeSpeech) || isLocalSpeakerActive();
    if (!hadSide && !hadSpeech) return false;
    const partial = estimateInterruptedExcerpt();
    if (partial) {
      lastInterruptedAssistantSnippet = partial;
      liveMessages = annotateInterruptedAssistantHistory(liveMessages, partial);
    }
    lastSpokenTurnState = null;
    activeSpeech?.cancel();
    activeSpeech = null;
    activeSharedTurnGen = nextLocalTurnGen();
    interruptLocalSpeech();
    return true;
  };

  const handleIncomingUserInput = (text: string) => {
    const cleanPrompt = text.trim();
    if (!cleanPrompt) return;

    const nowMs = Date.now();
    const resetIntent = parseSoftResetIntent(cleanPrompt);
    const interruptCtx = {
      hasActiveTask: hasAnyActiveBackgroundTask(),
      hasPendingActionGuard: pendingActionGuard() !== null,
      isSoftReset: resetIntent.isReset,
    };
    const initialIntent = classifyRealtimeInterruption(cleanPrompt, interruptCtx);

    if (initialIntent === "noise") {
      return;
    }

    const dispatchResolvedIntent = (intent: ReturnType<typeof classifyRealtimeInterruption>) => {
      if (sessionAbort.signal.aborted || intent === "noise") {
        return;
      }

      logEvent({
        level: "debug",
        module: "asr",
        event: "asr.intent_routed",
        sessionId: callSessionId ?? traceSessionId,
        runId: callRunId,
        mode: liveTraceMode,
        msg: `Voice input routed as ${intent}`,
        data: { intent, textPreview: cleanPrompt.slice(0, 100) },
      });

    /**
     * Pure LLM semantic voice confirmation while a high-risk Action Guard dialog is awaiting user
     * authorization (ZERO hardcoded approve/reject keyword lists). Understands consent, refusal,
     * or clarifying questions naturally in any phrasing or dialect.
     */
    const runSemanticActionGuardInterpreter = (
      spokenText: string,
      guard: PendingActionGuard,
    ) => {
      cancelSideChannelReply();
      const mySideId = ++sideReplySeq;
      const sideTurnGen = nextLocalTurnGen();
      activeSideTurnGen = sideTurnGen;
      const sideAbort = new AbortController();
      activeSideAbort = sideAbort;
      const onSessionAbort = () => sideAbort.abort("session_stopped");
      sessionAbort.signal.addEventListener("abort", onSessionAbort, { once: true });

      appendTimeline({ kind: "user", title: spokenText });
      realtimeLiveStatus.set("理解确认意图…");

      void (async () => {
        let streamingId: string | null = null;
        const guardSpeech = new LocalSpeechPipeline({
          turnGen: sideTurnGen,
          stepIndex: 0,
          contextHint: spokenText,
          deferPrematureCompletion: false,
          onDisplayText: (display) => {
            if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
            if (!streamingId) {
              streamingId = appendTimeline({ kind: "assistant", title: display });
            } else {
              updateTimelineTitle(streamingId, display);
            }
          },
        });
        activeSideSpeech = guardSpeech;

        try {
          const guardPrompt = [
            "你是 Halo 的高风险操作语义确认引擎。当前系统正弹出独立置顶确认窗，等待用户决定是否放行以下操作：",
            `- 操作类型：${guard.toolName}`,
            `- 风险说明：${guard.title}`,
            `- 具体内容：${guard.detail}`,
            "",
            "请完全基于自然语义理解用户刚才说的话（严禁死板匹配关键词），按以下规则回复：",
            "1. 如果用户明确表达了同意、允许、授权、放心继续执行的意思（无论怎么表达或用什么方言），请**只在回复最开头输出 `[GUARD_APPROVE]`**，紧跟一句极短自然的回应（如「好，这就执行」）。",
            "2. 如果用户明确表达了拒绝、取消、先别做、跳过、太危险等不同意执行的意思，请**只在回复最开头输出 `[GUARD_REJECT]`**，紧跟一句简短自然的回应（如「好的，已经取消这步操作」）。",
            "3. 如果用户是在追问细节、确认影响范围、犹豫提问，或者说了一句与授权无关的话，则**不要输出任何标签**（弹窗保持打开继续等待），直接简短清晰地回答用户的问题并询问是否放行。",
            SPOKEN_OUTPUT_NOTE,
          ].join("\n");

          let ctrlBuf = "";
          let ctrlResolved = false;
          const applyGuardDecision = (decision: "guard_approve" | "guard_reject") => {
            if (pendingActionGuard()?.id !== guard.id) return;
            if (decision === "guard_approve") {
              playSfx("confirm");
              resolveActionGuard(true);
            } else {
              playSfx("stop");
              resolveActionGuard(false);
            }
          };

          await callModel({
            preset,
            creds,
            systemPrompt: guardPrompt,
            messages: [{ role: "user", text: spokenText }],
            tools: [],
            thinkingLevelOverride: creds.thinkingLevel,
            signal: sideAbort.signal,
            onTextDelta: (delta) => {
              if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
              if (!ctrlResolved) {
                ctrlBuf += delta;
                const parsed = parseSemanticVoiceDirective(ctrlBuf, false);
                if (parsed.pending) return;
                ctrlResolved = true;
                if (parsed.directive === "guard_approve" || parsed.directive === "guard_reject") {
                  applyGuardDecision(parsed.directive);
                }
                if (parsed.spokenText) guardSpeech.pushDelta(parsed.spokenText);
                return;
              }
              guardSpeech.pushDelta(delta);
            },
          });

          if (!ctrlResolved && ctrlBuf) {
            const parsed = parseSemanticVoiceDirective(ctrlBuf, true);
            if (parsed.directive === "guard_approve" || parsed.directive === "guard_reject") {
              applyGuardDecision(parsed.directive);
            }
            if (parsed.spokenText) guardSpeech.pushDelta(parsed.spokenText);
            ctrlResolved = true;
          }
          await guardSpeech.finish(false);
        } catch {
          // Non-fatal: floating confirmation window stays visible so user can still click or speak again
        } finally {
          sessionAbort.signal.removeEventListener("abort", onSessionAbort);
          if (activeSideSpeech === guardSpeech) activeSideSpeech = null;
          if (activeSideAbort === sideAbort) activeSideAbort = null;
        }
      })();
    };

    if (intent === "action_guard_semantic") {
      const activeGuard = pendingActionGuard();
      if (activeGuard) {
        runSemanticActionGuardInterpreter(cleanPrompt, activeGuard);
        return;
      }
    }

    if (intent === "cancel") {
      liveTurnSteers.length = 0;
      liveTaskPlan.set([]);
      lastInterruptedAssistantSnippet = null;
      cancelSideChannelReply();
      let stoppedAny = false;
      if (isTurnBusy || isExecutingTools || realtimeActionRunning()) {
        stoppedAny = cancelLiveActionOnly() || stoppedAny;
      }
      if (agentStatus() === "running" || agentStatus() === "paused") {
        stopTask({ keepLiveCall: true });
        stoppedAny = true;
      }
      if (!stoppedAny) {
        interruptLocalSpeech();
      }
      flashCursorStatus("已停下");
      speakShortAck("好，先停下，你说。");
      return;
    }

    if (intent === "soft_reset") {
      cancelSideChannelReply();
      if (agentStatus() === "running" || agentStatus() === "paused") {
        stopTask({ keepLiveCall: true });
      }
      activeTurnRunId = ++turnRunSeq;
      activeSpeech?.cancel();
      activeSpeech = null;
      activeStepAbort?.abort("reset");
      activeStepAbort = null;
      activeTurnAbort?.abort("reset");
      activeTurnAbort = null;
      isTurnBusy = false;
      isExecutingTools = false;
      activeStepIndex = 0;
      realtimeActionRunning.set(false);
      clearCursorActivity("fg_task");
      clearCursorActivitiesByPrefix("tool:");
      releaseSpatialCursorDwell({ force: true });
      void Native.cancelActiveExecution().catch(() => undefined);
      turnExecutionChain = turnExecutionChain
        .catch(() => undefined)
        .then(() => {
          // Single continuous conversation: cancel only the active task & plan, never wipe conversation history
          liveVoiceOriginalGoal = "";
          lastPushedUserMsgRef = null;
          lastFedFrameHash = null;
          lastFedFrontmostApp = "";
          lastSpokenTurnState = null;
          liveTaskPlan.set([]);
        });
      if (liveRealtimeTranscriptBuffer.length > 0) {
        const flushed = liveRealtimeTranscriptBuffer.splice(
          0,
          liveRealtimeTranscriptBuffer.length,
        );
        scheduleRealtimeCallEvolution({ transcriptTurns: flushed });
      }
      if (callSessionId) {
        const prevCallSession = agents().find((a) => a.id === callSessionId);
        if (prevCallSession) {
          recordTaskEcho({
            sessionId: prevCallSession.id,
            prompt: prevCallSession.prompt,
            outcome: prevCallSession.lastOutcome,
            app: lastFrontmostApp,
            completedAt: Date.now(),
          });
        }
        callSessionId = null;
        traceSessionId = generateSessionId();
        callRunId = createRunId(interactionMode === "ptt" ? "ptt" : "live");
        setActiveLogContext({ sessionId: traceSessionId, runId: callRunId, mode: liveTraceMode });
        sessionActiveDurationMs = 0;
        turnIntentMerged = false;
      }
      pendingUsage.length = 0;
      if (!resetIntent.remainingPrompt) {
        recentTaskEchoes = [];
        appendTimeline({ kind: "user", title: cleanPrompt });
        flashCursorStatus("已重新开始");
        speakShortAck("好，我们重新开始。");
        return;
      }
      const nextSpoken = resetIntent.remainingPrompt;
      turnIntentMerged = false;
      lastSpokenPrompt = nextSpoken;
      lastRealtimeCallPrompt = nextSpoken;
      liveRealtimeTranscriptBuffer.push({ role: "user", text: nextSpoken });
      appendTimeline({ kind: "user", title: nextSpoken });
      scheduleVoiceTurn(nextSpoken, { interruptedPivot: true });
      return;
    }

    // Coalesce rapid split speech fragments (e.g. user paused 500ms mid-sentence before AI spoke
    // or ran any tool) into one unified intent so Halo never replies mechanically twice ("对念").
    if (
      isTurnBusy &&
      !turnHasSpokenOrActed &&
      !isExecutingTools &&
      activeStepIndex === 0 &&
      lastPendingUserText &&
      nowMs - lastUserInputAtMs <= 1600
    ) {
      const merged = `${lastPendingUserText}，${cleanPrompt}`;
      lastSpokenPrompt = merged;
      lastRealtimeCallPrompt = merged;
      appendTimeline({ kind: "user", title: `补充：${cleanPrompt}` });
      scheduleVoiceTurn(merged, {
        interruptedPivot: Boolean(lastInterruptedAssistantSnippet),
        coalesceReplace: true,
      });
      return;
    }

    // Explicit Task Steering: IMMEDIATELY interrupts in-flight input/LLM and adapts the active task!
    if (intent === "steer") {
      cancelSideChannelReply();
      if (isTurnBusy) {
        liveVoiceOriginalGoal = liveVoiceOriginalGoal
          ? appendSessionPrompt(liveVoiceOriginalGoal, cleanPrompt)
          : cleanPrompt;
        liveTurnSteers.push(cleanPrompt);
        liveRealtimeTranscriptBuffer.push({ role: "user", text: cleanPrompt });
        appendTimeline({ kind: "user", title: `引导：${cleanPrompt}` });
        playSfx("confirm");
        activeSpeech?.cancel();
        activeSpeech = null;
        // Gracefully feather-lift active brush strokes or cancel non-stroke actions so the new
        // steering instruction takes effect on the very next frame without waiting for stale actions.
        const steerSoftLifted = activeTurnHandBus?.supersedeOlderBeats(Number.MAX_SAFE_INTEGER, {
          softLiftActive: true,
          reason: "user_steer",
        }).softLiftedActive;
        if (!steerSoftLifted) {
          void Native.cancelActiveExecution().catch(() => undefined);
        }
        if (activeStepAbort) {
          activeStepAbort.abort("steered");
        }
        return;
      }
      if (agentStatus() === "running" || agentStatus() === "paused") {
        steerTask(cleanPrompt);
        flashCursorStatus("按引导调整…");
        speakShortAck("好，马上改。");
        return;
      }
    }

    // Explicit Abandon / Pivot: user explicitly cancelled the old task and switched to a new task
    if (intent === "pivot") {
      cancelSideChannelReply();
      if (agentStatus() === "running" || agentStatus() === "paused") {
        stopTask({ keepLiveCall: true });
      }
      liveTurnSteers.length = 0;
      liveTaskPlan.set([]);
      clearVirtualCursorCircleOnly();
      turnIntentMerged = false;
      lastSpokenPrompt = cleanPrompt;
      lastRealtimeCallPrompt = cleanPrompt;
      liveRealtimeTranscriptBuffer.push({ role: "user", text: cleanPrompt });
      appendTimeline({ kind: "user", title: cleanPrompt });
      scheduleVoiceTurn(cleanPrompt, { interruptedPivot: true });
      return;
    }

    // Normal Interruption while a background / multi-step task is running:
    // Answer concurrently on the lightweight side channel WITHOUT disturbing the running task!
    if (intent === "normal_interrupt" && hasAnyActiveBackgroundTask()) {
      liveRealtimeTranscriptBuffer.push({ role: "user", text: cleanPrompt });
      appendTimeline({ kind: "user", title: cleanPrompt });
      runSideChannelReply(cleanPrompt);
      return;
    }

    const effectiveSpoken = cleanPrompt;

    // In long-lived PTT standby sessions, slice unrelated tasks after idle window or standalone openers
    // so separate voice tasks never merge all their tokens & steps into the very first trajectory.
    if (callSessionId && interactionMode === "ptt" && !isTurnBusy) {
      const routing = decideTaskRouting({
        prompt: effectiveSpoken,
        hasActiveLiveContext: true,
        liveContextStatus: "idle",
        lastCompletedAt: lastTurnCompletedAt,
        lastCompletedApp: lastTurnCompletedApp,
        currentFrontmostApp: lastFrontmostApp,
        nowMs: Date.now(),
      });
      if (routing.action === "new_task") {
        const prevCallSession = agents().find((a) => a.id === callSessionId);
        if (prevCallSession) {
          recordTaskEcho({
            sessionId: prevCallSession.id,
            prompt: prevCallSession.prompt,
            outcome: prevCallSession.lastOutcome,
            app: lastTurnCompletedApp || lastFrontmostApp,
            completedAt: Date.now(),
          });
        }
        callSessionId = null;
        traceSessionId = generateSessionId();
        callRunId = createRunId("ptt");
        setActiveLogContext({ sessionId: traceSessionId, runId: callRunId, mode: liveTraceMode });
        sessionActiveDurationMs = 0;
        pendingUsage.length = 0;
      }
    }

    turnIntentMerged = false;
    lastSpokenPrompt = effectiveSpoken;
    lastRealtimeCallPrompt = effectiveSpoken;
    liveRealtimeTranscriptBuffer.push({ role: "user", text: effectiveSpoken });
    appendTimeline({ kind: "user", title: effectiveSpoken });
      scheduleVoiceTurn(effectiveSpoken, {
        interruptedPivot: Boolean(lastInterruptedAssistantSnippet),
      });
    };

    if (
      initialIntent === "normal_interrupt" &&
      interruptCtx.hasActiveTask &&
      getDecisionProvider().configured
    ) {
      void judgeLiveInterruptIntent({
        sessionId: callSessionId,
        utterance: cleanPrompt,
        activeGoal: liveVoiceOriginalGoal || liveOriginalGoal || agentStatusText() || "",
        hasPendingActionGuard: interruptCtx.hasPendingActionGuard,
        signal: sessionAbort.signal,
      })
        .then((decision) => {
          if (sessionAbort.signal.aborted) return;
          if (decision?.confident) {
            if (decision.kind === "cancel") {
              dispatchResolvedIntent("cancel");
              return;
            }
            if (decision.kind === "steer") {
              dispatchResolvedIntent("steer");
              return;
            }
            if (decision.kind === "pivot") {
              dispatchResolvedIntent("pivot");
              return;
            }
          }
          dispatchResolvedIntent(initialIntent);
        })
        .catch(() => {
          if (!sessionAbort.signal.aborted) {
            dispatchResolvedIntent(initialIntent);
          }
        });
      return;
    }

    dispatchResolvedIntent(initialIntent);
  };

  activeLiveActionCancelHook = cancelLiveActionOnly;
  activeLiveSpeechInterruptHook = interruptLiveSpeechOnly;
  activeLiveTextInjectHook = handleIncomingUserInput;
  activeLiveTurnSpeakHook = enqueueLiveSystemVoice;

  if (interactionMode === "live") {
    playSfx("ptt_start");
  }

  try {
    const started = await startLocalLiveSession({
      interactionMode,
      isAssistantBusy: () => isTurnBusy || Boolean(activeSideAbort),
      isExecutingTools: () => isExecutingTools,
      callbacks: {
        onUserSpeechStart: () => {
          // Pre-warm SCStream & content filter as soon as the user begins speaking so the live
          // frame is hot and zero-latency when ASR completes a second later.
          const now = Date.now();
          if (effectiveVision && !sessionAbort.signal.aborted && now - lastSpeechPrewarmAt >= 1200) {
            lastSpeechPrewarmAt = now;
            void grabLiveSharedScreenFrame({ maxFrameAgeMs: 350, liveVoiceFast: true }).catch(
              () => undefined,
            );
          }
        },
        onBargeIn: () => {
          cancelPendingPttAutoClose();
          // Immediately silence outgoing TTS (both foreground & side-channel) in ANY state,
          // accurately capturing the interrupted spoken excerpt even after LLM streaming finished,
          // WITHOUT destructively aborting an ongoing multi-step task before ASR classifies intent!
          const partial = estimateInterruptedExcerpt();
          if (partial) {
            lastInterruptedAssistantSnippet = partial;
            liveMessages = annotateInterruptedAssistantHistory(liveMessages, partial);
          }
          lastSpokenTurnState = null;
          cancelPendingPttAutoClose();
          cancelSideChannelReply();
          activeTurnScheduler?.cancelAll();
          activeTurnScheduler = null;
          activeSpeech?.cancel();
          activeSpeech = null;
          activeSharedTurnGen = nextLocalTurnGen();
        },
        onUserUtterance: handleIncomingUserInput,
        onPttIdleWithoutTurn: (reason) => {
          schedulePttAutoCloseIfIdle(reason);
        },
        onSystemNote: (title, detail, ok) => {
          appendTimeline({ kind: "system", title, detail, ok });
          if (ok === false) {
            voiceNotice.set({ ok: false, text: detail || title });
          }
        },
        onAbnormalDisconnect: (reason, detail) => {
          const alert = buildAbnormalDisconnectNotice(detail ? `${reason}: ${detail}` : reason);
          playSfx("error");
          flashCursorStatus(reason);
          if (isVoiceInteractionMode()) {
            void speakTextIfReady(alert.spoken, true);
          } else {
            voiceNotice.set({ ok: false, text: alert.visual });
          }
        },
        onSessionStopped: () => {
          if (activeLiveActionCancelHook === cancelLiveActionOnly) {
            activeLiveActionCancelHook = null;
          }
          if (activeLiveSpeechInterruptHook === interruptLiveSpeechOnly) {
            activeLiveSpeechInterruptHook = null;
          }
          if (activeLiveTextInjectHook === handleIncomingUserInput) {
            activeLiveTextInjectHook = null;
          }
          if (activeLiveTurnSpeakHook === enqueueLiveSystemVoice) {
            activeLiveTurnSpeakHook = null;
          }
          cancelPendingPttAutoClose();
          cancelSideChannelReply();
          if (!sessionAbort.signal.aborted) {
            sessionAbort.abort("session_stopped");
          }
          activeTurnRunId = ++turnRunSeq;
          activeTurnScheduler?.cancelAll();
          activeTurnScheduler = null;
          activeSpeech?.cancel();
          activeSpeech = null;
          activeStepAbort?.abort("session_stopped");
          activeStepAbort = null;
          activeTurnAbort?.abort("session_stopped");
          activeTurnAbort = null;
          const wasExecuting = isExecutingTools || realtimeActionRunning();
          isTurnBusy = false;
          isExecutingTools = false;
          realtimeActionRunning.set(false);
          liveTaskPlan.set([]);
          if (wasExecuting) {
            void Native.cancelActiveExecution().catch(() => undefined);
          }
          clearCursorActivity("fg_task");
          clearCursorActivitiesByPrefix("tool:");
          clearCursorActivity("spatial_action");
          clearCursorActivity("transient_feedback");
          releaseSpatialCursorDwell({ force: true });
        },
      },
    });
    if (!started) {
      if (activeLiveActionCancelHook === cancelLiveActionOnly) {
        activeLiveActionCancelHook = null;
      }
      if (activeLiveSpeechInterruptHook === interruptLiveSpeechOnly) {
        activeLiveSpeechInterruptHook = null;
      }
      if (activeLiveTextInjectHook === handleIncomingUserInput) {
        activeLiveTextInjectHook = null;
      }
      if (activeLiveTurnSpeakHook === enqueueLiveSystemVoice) {
        activeLiveTurnSpeakHook = null;
      }
      return;
    }
    // Pre-warm persistent SCStream live screen-share cache immediately in the background,
    // guarding against fast start/stop so a stopped session never leaks an active SCStream.
    if (effectiveVision && !sessionAbort.signal.aborted) {
      void grabLiveSharedScreenFrame()
        .then(() => {
          if (sessionAbort.signal.aborted) {
            void Native.stopCaptureStream().catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }
    if (interactionMode === "live") {
      playSfx("call_start");
    }
  } catch (err) {
    if (activeLiveActionCancelHook === cancelLiveActionOnly) {
      activeLiveActionCancelHook = null;
    }
    if (activeLiveSpeechInterruptHook === interruptLiveSpeechOnly) {
      activeLiveSpeechInterruptHook = null;
    }
    if (activeLiveTextInjectHook === handleIncomingUserInput) {
      activeLiveTextInjectHook = null;
    }
    if (activeLiveTurnSpeakHook === enqueueLiveSystemVoice) {
      activeLiveTurnSpeakHook = null;
    }
    const msg = formatFriendlyError(err);
    playSfx("error");
    voiceNotice.set({ ok: false, text: msg || "无法启动实时对话" });
    appendTimeline({
      kind: "system",
      title: "无法启动实时对话",
      detail: msg,
      ok: false,
    });
  }
}

let liveToggleInFlight = false;
let activeStopLiveCallPromise: Promise<void> | null = null;

export async function stopRealtimeLiveCall(opts?: { silentSfx?: boolean }): Promise<void> {
  if (activeStopLiveCallPromise) {
    await activeStopLiveCallPromise;
    return;
  }
  const stopPromise = (async () => {
    const wasActive = realtimeLiveActive() || realtimeLiveConnecting();
    const prevMode = realtimeSessionMode();
    realtimeActionRunning.set(false);
    await stopLocalLiveSession();
    if (wasActive) {
      logEvent({
        level: "info",
        module: "session",
        event: "session.stop",
        mode: prevMode === "ptt" ? "ptt" : "realtime",
        ok: true,
        msg: `Stopped ${prevMode} voice session`,
      });
    }
    if (lastRealtimeCallPrompt || lastRealtimeCallOutcome) {
      recordTaskEcho({
        sessionId: `live_${Date.now()}`,
        prompt: lastRealtimeCallPrompt,
        outcome: lastRealtimeCallOutcome,
        app: lastFrontmostApp,
        completedAt: Date.now(),
      });
      lastRealtimeCallPrompt = "";
      lastRealtimeCallOutcome = "";
    }
    if (liveRealtimeTranscriptBuffer.length > 0) {
      const flushed = liveRealtimeTranscriptBuffer.splice(0, liveRealtimeTranscriptBuffer.length);
      scheduleRealtimeCallEvolution({ transcriptTurns: flushed });
    }
    schedulePersistContinuousConversation();
    if (wasActive && !opts?.silentSfx) {
      playSfx("call_end");
    }
  })();
  activeStopLiveCallPromise = stopPromise;
  try {
    await stopPromise;
  } finally {
    if (activeStopLiveCallPromise === stopPromise) {
      activeStopLiveCallPromise = null;
    }
  }
}

export async function toggleRealtimeLiveCall(): Promise<void> {
  if (liveToggleInFlight) return;
  liveToggleInFlight = true;
  try {
    if (activeStopLiveCallPromise) {
      await activeStopLiveCallPromise;
    }
    if (realtimeLiveActive() || realtimeLiveConnecting()) {
      const curMode = realtimeSessionMode();
      await stopRealtimeLiveCall();
      if (curMode === "ptt") {
        await startRealtimeSession("live");
      }
    } else {
      await startRealtimeSession("live");
    }
  } finally {
    liveToggleInFlight = false;
  }
}

export function handleRealtimePttPress(): void {
  // Never kill an active background Control task on PTT press — user may be doing a
  // normal interruption (side question) or explicit voice steering!
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    beginLocalPttPress();
    return;
  }
  void startRealtimeSession("ptt");
}

export function handleRealtimePttRelease(_heldMs: number, cancelledShortTap: boolean): void {
  if (cancelledShortTap) {
    cancelLocalPttTurn();
    return;
  }
  void commitLocalPttRelease();
}

/**
 * Mid-flight steering for running or paused long tasks:
 * - While `running`: queues the user's instruction so the very next LLM turn naturally adapts
 *   without discarding in-progress work.
 * - While `paused`: resumes immediately with the user's new instruction attached.
 */
export function steerTask(instruction: string): boolean {
  const trimmed = instruction.trim();
  if (!trimmed) return false;

  const status = agentStatus();
  if (status === "running" || status === "paused") {
    if (isLiveActionCancelIntent(trimmed)) {
      stopTask();
      return true;
    }
  }

  if (status === "running") {
    livePendingSteers.push(trimmed);
    liveCorrectionNotes.push(trimmed);
    liveHadUserCorrection = true;
    liveOriginalGoal = liveOriginalGoal
      ? appendSessionPrompt(liveOriginalGoal, trimmed)
      : trimmed;
    const targetId = runningSessionId ?? liveContextSessionId ?? activeAgentId();
    if (targetId) {
      updateAgent(targetId, (prev) => ({
        ...prev,
        prompt: appendSessionPrompt(prev.prompt, trimmed),
        hadUserCorrection: true,
        updatedAt: Date.now(),
      }));
    }
    appendTimeline({
      kind: "user",
      title: `补充：${trimmed}`,
    });
    playSfx("confirm");
    // Immediately interrupt any running drag/scroll/wait, invalidate queued streaming actions,
    // and abort the stale LLM step so the new steering instruction takes effect immediately.
    controlInputGuard.invalidate("user_steer");
    void Native.cancelActiveExecution().catch(() => undefined);
    currentControlStepAbort?.abort("steered");
    return true;
  }

  if (status === "paused") {
    void resumeTask(trimmed);
    return true;
  }

  return false;
}

export function resetWorkingContext(opts?: {
  clearEchoes?: boolean;
  showCursorHint?: boolean;
  silent?: boolean;
}): void {
  if (agentStatus() === "running") {
    stopTask();
  } else {
    activeRunId += 1;
    clearVirtualCursorAll();
  }
  liveContextSessionId = null;
  lastCompletedAt = 0;
  lastCompletedApp = "";
  if (opts?.clearEchoes !== false) {
    recentTaskEchoes = [];
  }
  clearEphemeralAgent();
  closeActiveAgent();
  resetRunTransientState({ clearVisualCache: false });
  liveOriginalGoal = "";
  liveTimeline.set([]);
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set("idle");
  agentStatus.set("idle");
  agentStatusText.set("就绪");

  if (!opts?.silent) {
    playSfx("confirm");
    voiceNotice.set({ ok: true, text: "已重新开始" });
  }
  if (opts?.showCursorHint) {
    flashCursorStatus("已重新开始", 1150);
  }
}

export async function startTask(
  prompt: string,
  opts?: {
    allowBargeIn?: boolean;
    replaceSessionId?: string;
    executionPrompt?: string;
    forceSpeakOutcome?: boolean;
    isReplay?: boolean;
    forceNewTask?: boolean;
  },
): Promise<void> {
  const rawTrimmed = prompt.trim();
  if (!rawTrimmed) return;
  markUserInteraction();
  stopVoiceAll();

  // Natural-language escape valve ("算了，重来" / "忘了刚才的，帮我...") — zero LLM latency
  let trimmed = rawTrimmed;
  let effectiveForceNew = Boolean(opts?.forceNewTask);
  if (!opts?.replaceSessionId && !opts?.isReplay) {
    const resetIntent = parseSoftResetIntent(rawTrimmed);
    if (resetIntent.isReset) {
      if (!resetIntent.remainingPrompt) {
        resetWorkingContext({ clearEchoes: true, showCursorHint: true });
        return;
      }
      recentTaskEchoes = [];
      effectiveForceNew = true;
      trimmed = resetIntent.remainingPrompt;
    }
  }

  const prevStatusBeforeRun = agentStatus();
  if (prevStatusBeforeRun === "running") {
    if (opts?.allowBargeIn) {
      stopTask();
    } else {
      steerTask(trimmed);
      return;
    }
  }

  const { preset, creds } = getControlProvider();
  warmUpProviderTls(preset, creds);

  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLocalLiveSession();
  }

  const runId = ++activeRunId;
  // Set running guard synchronously BEFORE any `await` so rapid double-submits cannot race!
  agentStatus.set("running");
  agentStatusText.set("准备中…");

  liveTimeline.set([]);
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set(opts?.isReplay ? "intent" : "idle");

  let session = null;
  let isContinuingSession = false;
  if (opts?.replaceSessionId) {
    session = selectAgent(opts.replaceSessionId);
    if (!session) {
      if (runId === activeRunId) {
        agentStatus.set("idle");
        agentStatusText.set("就绪");
      }
      return;
    }
    resetRunTransientState({ clearVisualCache: false });
    resetSessionTokenUsage(session.id);
    clearVirtualCursorAll();
    liveOriginalGoal = trimmed;
    liveContextSessionId = session.id;
    pendingReplaceStepsSessionId = session.id;
    updateAgent(session.id, (prev) => ({
      ...prev,
      updatedAt: Date.now(),
    }));
  } else {
    const liveSession = getLiveContextSession();
    const effectivePrevStatus: AgentStatus =
      prevStatusBeforeRun === "running" && opts?.allowBargeIn ? "idle" : prevStatusBeforeRun;
    let currentFrontmostApp = "";
    if (!effectiveForceNew && liveSession && effectivePrevStatus === "idle") {
      const info = await Native.getFrontmostInfo().catch(() => null);
      if (runId !== activeRunId) return;
      currentFrontmostApp = info?.appName ?? "";
    }

    const routing = decideTaskRouting({
      prompt: trimmed,
      hasActiveLiveContext: liveSession !== null,
      liveContextStatus: effectivePrevStatus,
      lastCompletedAt,
      lastCompletedApp,
      currentFrontmostApp,
      nowMs: Date.now(),
      forceNewTask: effectiveForceNew,
    });

    if (routing.action === "continue" && liveSession) {
      session = liveSession;
      selectAgent(session.id);
      isContinuingSession = true;
      liveContextSessionId = session.id;
      pendingReplaceStepsSessionId = null;
      liveOriginalGoal = trimmed;
      updateAgent(session.id, (prev) => ({
        ...prev,
        prompt: appendSessionPrompt(prev.prompt, trimmed),
        updatedAt: Date.now(),
      }));
    } else {
      // Single continuous conversation: slice ONLY the reusable trajectory record, NEVER wipe conversation history!
      resetRunTransientState({ clearVisualCache: false });
      clearVirtualCursorAll();
      liveOriginalGoal = trimmed;
      pendingReplaceStepsSessionId = null;
      // Lazily keep in memory until substantive desktop steps, heavy tools, or deep deliverables occur
      session = createEphemeralAgent(trimmed, "control");
      liveContextSessionId = session.id;
    }
  }

  const sessionId = session.id;
  const effectivePromptText = (opts?.executionPrompt ?? trimmed).trim();

  if (!hasCredentialsAuth(preset, creds)) {
    const useOAuth = isProviderUsingOAuth(preset, creds);
    if (runId === activeRunId) {
      agentStatus.set("idle");
      agentStatusText.set(useOAuth ? "请先登录订阅账号" : "请先配置模型密钥");
    }
    playSfx("error");
    appendTimeline({
      kind: "system",
      title: useOAuth
        ? `请先在 Agent 设置中登录 ${preset.shortName} 订阅账号`
        : `请先在 Agent 设置中配置 ${preset.shortName} 的 API Key`,
      ok: false,
    });
    return;
  }

  playSfx("send");
  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== activeRunId) return;

  agentStatusText.set("观察屏幕…");
  setCursorStatus("观察屏幕…", undefined, "spinner", undefined, {
    resumeFromLast: isContinuingSession,
  });

  const turnAnchor = formatTurnContextAnchor(lastFrontmostApp);
  const execTrajectoryHint =
    !isVoiceInteractionMode() && !opts?.isReplay
      ? buildTrajectoryHintForPrompt(trimmed, {
          currentApp: lastFrontmostApp,
          excludeSessionId: sessionId,
        })
      : "";
  const requestBody = `${turnAnchor} User request: ${effectivePromptText}`;
  const initialMsg = await captureObservationMessage(
    execTrajectoryHint ? `${requestBody}\n\n${execTrajectoryHint}` : requestBody,
  );
  if (runId !== activeRunId) return;

  liveMessages.push(initialMsg);
  void runLoop(runId, sessionId, Boolean(opts?.forceSpeakOutcome), Boolean(opts?.isReplay));
}

export async function retryLastTask(): Promise<void> {
  if (agentStatus() === "running") return;
  const session = getLiveContextSession() ?? activeAgent();
  if (!session) {
    if (lastFailedTaskPrompt) {
      await startTask(lastFailedTaskPrompt, { forceNewTask: true });
    }
    return;
  }
  liveContextSessionId = session.id;
  selectAgent(session.id);
  const runId = ++activeRunId;
  agentStatus.set("running");
  agentStatusText.set("重新观察屏幕…");
  setCursorStatus("重试中…", undefined, "spinner");

  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== activeRunId) return;

  liveMessages = sanitizeMessageHistory(liveMessages);
  if (liveMessages.length === 0) {
    const initialMsg = await captureObservationMessage(
      `User request: ${session.prompt || session.title}`,
    );
    if (runId !== activeRunId) return;
    liveMessages.push(initialMsg);
  } else {
    const refreshMsg = await captureObservationMessage(
      "[重试恢复] 上一步请求或执行出错，以下是当前最新屏幕状态，请接着继续完成任务。",
    );
    if (runId !== activeRunId) return;
    liveMessages.push(refreshMsg);
  }
  void runLoop(runId, session.id);
}

const FORBIDDEN_GUI_SHELL_RE =
  /\b(osascript|cliclick|xdotool|ydotool|automator|CGEventCreateMouseEvent|CGWarpMouseCursorPosition)\b|System Events/i;

/**
 * Blocks shell commands that attempt to script GUI mouse/window/box/drag/resize/zoom actions
 * instead of using Halo's genuine simulated mouse & keyboard tools.
 */
export function isForbiddenGuiShellCommand(command: string): boolean {
  return FORBIDDEN_GUI_SHELL_RE.test(command);
}

/**
 * Returns the executable desktop & mouse trajectory steps from a recorded Agent run
 * (open/mouse/keyboard/circle-guide actions), excluding observation probes (`capture_screen`,
 * `get_ui_tree`) and shell commands (`run_shell`) that have no standalone desktop replay effect.
 */
export function getReplayableCachedSteps(steps: RecordedStep[]): RecordedStep[] {
  return steps.filter((step) => Boolean(step.tool) && TRAJECTORY_TOOLS.has(step.tool));
}

/**
 * Resolves the spoken broadcast text at the end of a one-click trajectory replay.
 * Always prefers the genuine outcome captured when the task was recorded; falls back to
 * a natural spoken completion sentence derived from the original demand if empty.
 */
export function resolveReplaySpokenOutcome(
  session: { title: string; prompt: string; lastOutcome: string },
  stepCount: number,
): string {
  const saved = session.lastOutcome?.trim();
  if (saved) return saved;
  const rawDemand = (session.prompt || session.title || "这个任务").trim();
  const cleanDemand = rawDemand.replace(/[。？！?!\s]+$/g, "");
  return stepCount > 0
    ? `搞定了，${cleanDemand}已经按步骤帮你执行完了。`
    : `搞定了，${cleanDemand}已经处理好了。`;
}

export async function replayAgentSteps(sessionId: string): Promise<void> {
  if (agentStatus() === "running") return;
  const source = findAgentById(sessionId);
  if (!source) return;

  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLocalLiveSession();
  }

  selectAgent(source.id);
  updateAgent(source.id, (prev) => ({
    ...prev,
    replayCount: (prev.replayCount ?? 0) + 1,
  }));
  const originalIntent = source.prompt || source.title;
  const semanticPlaybook = buildReplayPrompt(source);

  await startTask(originalIntent, {
    replaceSessionId: source.id,
    executionPrompt: semanticPlaybook,
    isReplay: true,
  });
}

export async function resumeTask(followUpNote?: string): Promise<void> {
  if (agentStatus() !== "paused") return;
  const session = getLiveContextSession() ?? activeAgent();
  if (!session) return;
  liveContextSessionId = session.id;
  selectAgent(session.id);

  const runId = ++activeRunId;
  agentStatus.set("running");
  agentStatusText.set("重新观察屏幕并恢复…");
  setCursorStatus(buildPlanProgressLabel("恢复执行…"), undefined, "spinner");

  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== activeRunId) return;

  liveMessages = sanitizeMessageHistory(liveMessages);
  const cleanNote = followUpNote?.trim() ?? "";
  if (cleanNote) {
    liveOriginalGoal = appendSessionPrompt(liveOriginalGoal || session.prompt, cleanNote);
    updateAgent(session.id, (prev) => ({
      ...prev,
      prompt: appendSessionPrompt(prev.prompt, cleanNote),
      updatedAt: Date.now(),
    }));
    appendTimeline({ kind: "user", title: `补充：${cleanNote}` });
  }

  const resumePrompt = cleanNote
    ? `[恢复执行] 用户暂停接管后已点击继续，并补充指示：「${cleanNote}」。以下是最新屏幕状态，请结合已有进度继续完成任务：`
    : "[恢复执行] 用户刚刚手动接管操作后已点击继续。以下是当前最新屏幕状态，请检查屏幕变化并接着完成剩余步骤：";

  const obsMsg = await captureObservationMessage(resumePrompt);
  if (runId !== activeRunId) return;

  liveMessages.push(obsMsg);
  void runLoop(runId, session.id);
}

export function stopTask(opts?: { keepLiveCall?: boolean }): void {
  const keepLiveCall = Boolean(opts?.keepLiveCall);
  const wasRunning =
    agentStatus() === "running" ||
    agentStatus() === "paused" ||
    (!keepLiveCall && realtimeLiveActive());
  activeRunId += 1;
  controlInputGuard.invalidate("user_stop");
  resolveActionGuard(false);
  if (currentControlStepAbort) {
    currentControlStepAbort.abort("cancelled");
    currentControlStepAbort = null;
  }
  if (currentAbort) {
    currentAbort.abort();
    currentAbort = null;
  }
  runningSessionId = null;
  pendingReplaceStepsSessionId = null;
  livePendingSteers = [];
  void Native.cancelActiveExecution().catch(() => undefined);
  if (!keepLiveCall) {
    realtimeActionRunning.set(false);
    void Native.stopCaptureStream().catch(() => undefined);
    void stopLocalLiveSession();
  }
  clearVirtualCursorCircleOnly();
  hideVirtualCursor();
  releaseSpatialCursorDwell({ force: true });
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set("idle");
  agentStatus.set("idle");
  agentStatusText.set("已停止");
  if (wasRunning) {
    flashCursorStatus("已停止");
    playSfx("stop");
  }
}

export function openAgent(id: string): void {
  if (agentStatus() === "running" && runningSessionId !== id) {
    return;
  }
  const found = selectAgent(id);
  if (!found) return;
  // Pure read-only trajectory inspection: NEVER bind `liveContextSessionId` or wipe working memory.
  if (agentStatus() !== "running" && id !== liveContextSessionId) {
    liveTimeline.set([]);
    activeReplayStepIndex.set(-1);
    completedReplaySteps.set(0);
    replayStage.set("idle");
  }
}

export function closeTrajectoryPreview(): void {
  const currentId = activeAgentId();
  closeActiveAgent();
  if (currentId && currentId !== liveContextSessionId && !isSessionPersisted(currentId)) {
    clearEphemeralAgent(currentId);
  }
}

export function backToAgentsHome(): void {
  if (agentStatus() === "running") {
    stopTask();
  } else {
    activeRunId += 1;
    clearVirtualCursorAll();
  }
  liveContextSessionId = null;
  lastCompletedAt = 0;
  lastCompletedApp = "";
  clearEphemeralAgent();
  closeActiveAgent();
  resetRunTransientState({ clearVisualCache: false });
  liveTimeline.set([]);
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set("idle");
  agentStatus.set("idle");
  agentStatusText.set("就绪");
}

export function removeAgent(id: string): void {
  if (runningSessionId === id) {
    stopTask();
  }
  const wasActive = activeAgentId() === id;
  const wasLiveContext = liveContextSessionId === id;
  recentTaskEchoes = recentTaskEchoes.filter((e) => e.sessionId !== id);
  deleteAgent(id);
  if (wasLiveContext) {
    liveContextSessionId = null;
    lastCompletedAt = 0;
    lastCompletedApp = "";
    resetRunTransientState({ clearVisualCache: false });
  }
  if (wasActive) {
    activeRunId += 1;
    liveTimeline.set([]);
    activeReplayStepIndex.set(-1);
    completedReplaySteps.set(0);
    replayStage.set("idle");
    agentStatus.set("idle");
    agentStatusText.set("就绪");
  }
}

export function removeAllAgents(): void {
  const keepId = agentStatus() === "running" ? runningSessionId : null;
  const activeId = activeAgentId();
  const clearedActive = Boolean(activeId && (!keepId || activeId !== keepId));
  clearAllAgents(keepId);
  if (clearedActive || !keepId) {
    if (!keepId) {
      activeRunId += 1;
      liveContextSessionId = null;
      lastCompletedAt = 0;
      lastCompletedApp = "";
      recentTaskEchoes = [];
      clearVirtualCursorAll();
      resetRunTransientState({ clearVisualCache: false });
      liveTimeline.set([]);
      activeReplayStepIndex.set(-1);
      completedReplaySteps.set(0);
      replayStage.set("idle");
      agentStatus.set("idle");
      agentStatusText.set("就绪");
    }
  }
}
