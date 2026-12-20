import { batch, signal } from "nsh";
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
  getControlProvider,
  settings,
} from "../llm/providers";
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
  isRealtimeActivelyBusy,
  LocalSpeechPipeline,
  nextLocalTurnGen,
  parseSemanticVoiceDirective,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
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
import { Native, type AxNode, type CapturedScreen, type CompositeDisplayLayout, type ScreenCaptureResult } from "../native";
import {
  buildEffectiveSystemPrompt,
  buildSplitSystemPrompt,
  compactConversationIfNeeded,
  isContextOverflowError,
  sanitizeMessageHistory,
  type PlanStepStatus,
  type TaskPlanStep,
} from "./context";
import { InputGuard, STALE_INPUT_NACK_PAYLOAD } from "./input-guard";
import { StreamingActionQueue } from "./action-queue";
import {
  activeAgent,
  activeAgentId,
  agents,
  appendSessionPrompt,
  buildReplayPrompt,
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
import { getToolsForMode } from "./tools";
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
  decideActionGuardVoiceReply,
  decideLiveInterruption,
  decideLiveTurnProfile,
  decideTurnTimingByRules,
  type LiveTurnProfileDecision,
} from "./system-one";
import {
  isSystemOneReady,
  outcomeSpeaking,
  parsePointTag,
  parseTimingTag,
  parseVoiceToneTag,
  resolvePaceVoiceInstruct,
  speakTextIfReady,
  stopVoiceAll,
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
import { prepareFeedbackDraft, type FeedbackCategory } from "./feedback";
import { webFetch, webSearch } from "./web";
import {
  annotateOnBoard,
  boardOpen,
  buildBoardContextSummary,
  controlBoard,
  presentOnBoard,
  waitForBoardVisualSettle,
  type BoardAnnotationKind,
  type BoardLayout,
  type PresentBoardItemInput,
} from "./board";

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

const DEFAULT_LONG_TASK_TURN_CAP = 60;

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
/** Engages synchronous AX micro-snap ONLY after a visual click produced `screenChanged=false`. */
let liveNoChangeRecoveryActive = false;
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

/** Task-scoped live execution & rolling memory state (preserved across pause/resume & rapid follow-ups). */
let liveMessages: ChatMessage[] = [];
let liveMemorySummary = "";
let liveCompactedCount = 0;
let liveOriginalGoal = "";
let livePendingSteers: string[] = [];
let lastFailedTaskPrompt = "";
let liveCorrectionNotes: string[] = [];
let liveHadUserCorrection = false;
let liveRealtimeTranscriptBuffer: Array<{ role: "user" | "assistant"; text: string }> = [];

function getLiveContextSession() {
  return findAgentById(liveContextSessionId);
}

function recordTaskEcho(entry: WorkingMemoryEcho): void {
  recentTaskEchoes = upsertWorkingMemoryEcho(recentTaskEchoes, entry);
}

function resetLiveSessionMemory(opts?: { clearVisualCache?: boolean }): void {
  liveMessages = [];
  liveMemorySummary = "";
  liveCompactedCount = 0;
  liveOriginalGoal = "";
  livePendingSteers = [];
  liveCorrectionNotes = [];
  liveHadUserCorrection = false;
  liveTaskPlan.set([]);
  if (opts?.clearVisualCache !== false) {
    lastCaptureMeta = null;
    lastCaptureScreens = [];
    lastCompositeLayout = null;
    lastFrontmostApp = "";
    lastCursorPos = null;
    liveNoChangeRecoveryActive = false;
    lastFailedTaskPrompt = "";
  }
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

export type ScreenAnnotationStyle = "auto" | "circle" | "underline" | "box" | "arrow" | "bracket";

const VALID_SCREEN_ANNOTATION_STYLES = new Set<ScreenAnnotationStyle>([
  "auto",
  "circle",
  "underline",
  "box",
  "arrow",
  "bracket",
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

  // Skydive-style MultiDisplayComposition coordinate mapping:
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
  }).catch(() => {
    circleVirtualCursorAt(globalPt.x, globalPt.y, label, 76, 44, 5.2, "arrow");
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

function friendlyToolStatus(name: string): string {
  switch (name) {
    case "capture_screen":
      return "查看屏幕…";
    case "get_ui_tree":
      return "识别界面…";
    case "mouse_click":
      return "点击目标…";
    case "mouse_move":
      return "移动光标…";
    case "mouse_drag":
      return "拖拽中…";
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
    case "board_present":
      return "展示小黑板…";
    case "board_annotate":
      return "标注小黑板…";
    case "board_control":
      return "调整小黑板…";
    case "update_plan":
      return "更新计划…";
    case "load_skill":
      return "加载技能…";
    case "logs_query":
      return "查询诊断日志…";
    case "feedback_prepare":
      return "准备问题反馈…";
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
  "EXECUTION & VERIFICATION:",
  "- Single-step & verify for app launches, toggles (play/pause, mute, switches, checkboxes), submit/send clicks, or uncertain targets; chain 2-4 clearly deterministic micro-steps in one turn (e.g. click input -> Cmd+A -> type -> Enter, or consecutive scrolls/nav keys).",
  "- Use `screen_sweep_sample` to scan multiple candidate spots (`mode: 'probe'`), scrub a slider/progress bar (`mode: 'scrub'`), or scroll-scan a long page (`mode: 'scroll'`) in one gesture.",
  "- Before clicking any toggle, check the latest screen state (and `hitValue`/`hitSelected`/`get_ui_tree` if needed) so you don't accidentally flip an already-active state. Judge completion only from the post-action screen; never claim success before it is visibly confirmed.",
  "- Coordinates: always pass `coordinate_space` (`'normalized'` 0..1000 for visual targets, `'logical'` for `get_ui_tree` `(cx, cy)`, or `'image'` for raw pixels). If a click produces `screenChanged=false` or `haloOccluded=true`, inspect via `get_ui_tree` or change approach instead of repeating.",
  "- Track 3+ step tasks with `update_plan` (skip for simple 1-2 step tasks) and skip redundant `wait`/`capture_screen` when fresh post-action frames arrive automatically.",
].join("\n");

const AGENT_RESEARCH_TOOLS_RULE =
  "Use available web, memory, knowledge-base, skill, and MCP tools directly whenever relevant.";

const BOARD_USAGE_RULE =
  "HALO BOARD (小黑板): Halo's own floating visual board (`board_present`, `board_annotate`, `board_control`) for showing media, files, code, comparisons, or key points. Keep cards short, visual, and scannable—never dump walls of text. Reveal or annotate ONE beat at a time so Halo finishes rendering/drawing before speaking about it, and let the final spoken line finish before hiding or clearing the board.";

const MID_RUN_STEER_CANCEL_RULE =
  "MID-RUN STEERING: If the user changes direction or cancels mid-task (`[用户中途实时修改/调整指令]`), immediately adopt the new instruction, update the plan if needed, and act right away—never refuse or defer until the old step finishes.";

const DIAGNOSTIC_LOG_RULE =
  "DIAGNOSTICS: When asked why a recent action or session failed, call `logs_query` first to pinpoint the cause; use `feedback_prepare` if the user wants to file an issue draft.";

/**
 * Builds the KV-cache-stable static prefix and per-turn dynamic tail separately so OpenAI/Gemini
 * prefix caching and Anthropic explicit `cache_control` achieve maximum cache hit rate.
 */
function buildSystemPromptParts(
  visionEnabled: boolean,
  liveVoiceMode = false,
  userPromptHint = "",
  excludeEchoSessionId?: string | null,
): { staticPrefix: string; dynamicSections: string[] } {
  const memorySection = buildMemoryPromptSection(userPromptHint);
  const knowledgeSection = buildKnowledgePromptSection(userPromptHint);
  const skillsSection = buildSkillsPromptSection();
  const boardSection = buildBoardContextSummary();
  const workingEchoSection = buildWorkingMemoryEchoSection(
    recentTaskEchoes,
    Date.now(),
    excludeEchoSessionId,
  );

  const modeDesc =
    "Act directly with macOS mouse/keyboard tools when asked to do something. When pointing out UI elements without clicking, use `annotate_screen` (choose a fitting `style`: `underline`, `box`, `arrow`, `bracket`, `circle`, or `auto`) or inline `[POINT:x,y:label]`.";

  const obsHint = liveVoiceMode && visionEnabled
    ? "LIVE SCREEN ACTIVE: Fresh frames arrive automatically when the user speaks, when the screen changes, and after actions. Call `capture_screen` only if a slow page/animation finishes loading later or when `high_res: true` is needed for tiny text."
    : visionEnabled
      ? "LIVE STREAM ACTIVE: Fresh frames arrive automatically after GUI actions; call `capture_screen` only for fresh visual inspection (pass `high_res: true` for dense code/tiny text)."
      : "Vision is disabled; use `get_ui_tree` (`coordinate_space: 'logical'`) and keyboard tools.";

  const liveRules = liveVoiceMode
    ? [
        "LIVE VOICE & PACING: You are conversing naturally in real-time voice while seeing and operating the screen together.",
        "- **先做后说 (`[TIMING:act_first]`)**: Quick instant controls (mute, pause/play, scroll, open/close) or actions requiring visual verification first—act immediately, then report concisely.",
        "- **先画/先展后说 (`[TIMING:visual_first]`)**: Screen annotations (`annotate_screen`) and Halo Board presentations (`board_present` / `board_annotate`). Halo finishes tracing the real-cursor annotation or rendering the board card/stroke BEFORE speaking that beat so voice never jumps ahead of visuals; reveal one point per beat and finish speaking before advancing or hiding the board.",
        "- **边说边做 (`[TIMING:concurrent]`)**: Ordinary multi-step tasks or searches—speak concisely alongside actions without reading coordinates aloud.",
        "- **先说后做 (`[TIMING:speak_first]`)**: Walkthroughs, introductions, capability demos, screen recordings, closing remarks, or farewells. Pace like a real person: present one beat at a time, let each spoken point finish before clicking, switching away, or stopping.",
        "- INTERRUPTION & FAREWELL: On interruption (`[被用户打断]` / `User interrupted`), immediately drop the cut-off thought and follow the user's new intent. When the user naturally wraps up or says goodbye, say a brief warm farewell and call `end_voice_session` in the same turn.",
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
    BOARD_USAGE_RULE,
    DIAGNOSTIC_LOG_RULE,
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
    boardSection,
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
    case "get_ui_tree":
      return realtimeLiveActive() ? "定位控件…" : "读取界面…";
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
    case "clipboard_read":
      return "读取剪贴板…";
    case "clipboard_write":
      return "写入剪贴板…";
    case "board_present":
      return "更新小黑板…";
    case "board_annotate":
      return "标注小黑板…";
    case "board_control":
      return "调整小黑板…";
    case "logs_query":
      return "查询诊断日志…";
    case "feedback_prepare":
      return "准备问题反馈…";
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

const INTERACTIVE_AX_ROLES = new Set([
  "AXButton",
  "AXLink",
  "AXMenuItem",
  "AXMenuBarItem",
  "AXTextField",
  "AXTextArea",
  "AXSearchField",
  "AXComboBox",
  "AXPopUpButton",
  "AXTab",
  "AXRadioButton",
  "AXCheckBox",
  "AXCell",
]);

export const MAX_AX_SNAP_RADIUS_PX = 72;

export interface AxSnapNodeInput {
  node: AxNode;
  fromOverlay?: boolean;
  ownerApp?: string;
}

export interface AxSnapMatch {
  x: number;
  y: number;
  w?: number;
  h?: number;
  matchedTitle: string;
  distPx: number;
}

/**
 * Pure local micro-snap matcher for Realtime visual clicks:
 * - Strictly bounded to `maxRadiusPx` (default 72pt) for ALL candidates (exact, contains, or
 *   single-candidate alike) so AX snapping can NEVER teleport a click across the screen.
 * - Requires matched node text length >= 2 (eliminating 1-char false matches like "1" or "关").
 * - Ignores Halo's own floating overlay nodes unless the user's target label explicitly mentions Halo.
 */
export function pickAxSnapCandidate(
  rawLabel: string,
  approxX: number,
  approxY: number,
  nodes: readonly AxSnapNodeInput[],
  maxRadiusPx = MAX_AX_SNAP_RADIUS_PX,
): AxSnapMatch | null {
  const cleaned = rawLabel
    .replace(/^(点击|单击|双击|三击|右键|打开|选择|勾选|进入|切换|按下|点一下|点)\s*/g, "")
    .replace(/(按钮|图标|链接|菜单|输入框|标签|选项)$/g, "")
    .trim()
    .toLowerCase();
  if (cleaned.length < 2 || nodes.length === 0) return null;

  const targetMentionsHalo = /halo|小黑板|设置|更新/.test(cleaned);
  const candidates: Array<{
    x: number;
    y: number;
    w?: number;
    h?: number;
    title: string;
    exact: boolean;
    fromOverlay: boolean;
    dist: number;
  }> = [];

  for (const { node, fromOverlay = false, ownerApp = "" } of nodes) {
    if (!node || typeof node !== "object") continue;
    if (fromOverlay && ownerApp.toLowerCase() === "halo" && !targetMentionsHalo) {
      continue;
    }
    if (node.enabled === false) continue;
    const role = String(node.role ?? "");
    const title = String(node.title ?? "").trim();
    const val = String(node.value ?? "").trim();
    const text = (title || val).toLowerCase();
    if (text.length < 2 || !INTERACTIVE_AX_ROLES.has(role)) continue;
    const cx = typeof node.cx === "number" ? node.cx : typeof node.x === "number" ? node.x : null;
    const cy = typeof node.cy === "number" ? node.cy : typeof node.y === "number" ? node.y : null;
    if (cx === null || cy === null) continue;

    const dist = Math.hypot(cx - approxX, cy - approxY);
    // Hard local micro-snap radius: NEVER teleport a click far from the visual target!
    if (dist > maxRadiusPx) continue;

    const exact = text === cleaned;
    const contains = !exact && (text.includes(cleaned) || cleaned.includes(text));
    if (!exact && !contains) continue;

    candidates.push({
      x: cx,
      y: cy,
      w: typeof node.w === "number" && node.w > 0 ? node.w : undefined,
      h: typeof node.h === "number" && node.h > 0 ? node.h : undefined,
      title: title || val,
      exact,
      fromOverlay,
      dist,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (a.fromOverlay !== b.fromOverlay) return a.fromOverlay ? -1 : 1;
    return a.dist - b.dist;
  });
  const best = candidates[0];
  return {
    x: best.x,
    y: best.y,
    ...(best.w ? { w: best.w } : {}),
    ...(best.h ? { h: best.h } : {}),
    matchedTitle: best.title,
    distPx: Math.round(best.dist),
  };
}

/**
 * In Realtime mode, when the model predicts visual coordinates for a named button/input,
 * micro-snaps ONLY within a strict 72pt radius to an interactive AX node `(cx, cy)`.
 */
async function snapRealtimeClickToAxTree(
  rawLabel: string,
  approxX: number,
  approxY: number,
): Promise<AxSnapMatch | null> {
  // Hard 60ms latency budget so heavy Electron/Chrome AX trees never slow down live mouse clicks
  const tree = await Promise.race([
    Native.getUiTree(90, { includeSystemOverlays: true }).catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 60)),
  ]);
  if (!tree) return null;
  const overlayNodes: AxSnapNodeInput[] = (tree.systemOverlays ?? []).flatMap((ov) =>
    (Array.isArray(ov.nodes) ? ov.nodes : []).map((node) => ({
      node,
      fromOverlay: true,
      ownerApp: ov.appName ?? "",
    })),
  );
  const allNodes: AxSnapNodeInput[] = [
    ...overlayNodes,
    ...(Array.isArray(tree.nodes) ? tree.nodes : []).map((node) => ({
      node,
      fromOverlay: false,
      ownerApp: tree.frontmostApp ?? "",
    })),
  ];
  return pickAxSnapCandidate(rawLabel, approxX, approxY, allNodes);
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

async function executeToolBody(
  name: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
  opts?: { skipCursorHint?: boolean },
): Promise<ToolExecOutcome> {
  const s = settings();

  if (s.mouseTakeoverGuard && (name.startsWith("mouse_") || name.startsWith("keyboard_"))) {
    const takeover = await Native.checkHumanTakeover(65);
    if (takeover.moved) {
      controlInputGuard.invalidate("human_takeover");
      throw new Error("__HUMAN_TAKEOVER__");
    }
  }

  // Explicit wait_for_speech pacing gate when requested by any interactive/visual tool call
  if (
    args.wait_for_speech === true &&
    (name.startsWith("mouse_") ||
      name === "screen_sweep_sample" ||
      name === "annotate_screen" ||
      name === "board_present" ||
      name === "board_annotate" ||
      name === "board_control" ||
      name === "open_app" ||
      name === "keyboard_hotkey")
  ) {
    if (realtimeLiveActive()) {
      await waitForLocalSpeechIdle(15_000, signalRef);
    } else if (outcomeSpeaking()) {
      await waitForStandaloneSpeechIdle(12_000, signalRef);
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
      const target = String(args.query_or_id ?? "").trim();
      const res = await forgetMemory(target);
      return {
        ok: true,
        summary: res.removedCount > 0 ? `遗忘 ${res.removedCount} 条记忆` : "未找到匹配记忆",
        content: JSON.stringify({ ok: true, ...res }),
      };
    }

    case "memory_update_profile": {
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
      const highRes = args.high_res === true;
      const maxWidth = highRes ? 1920 : 1280;
      const quality = highRes ? 0.85 : 0.74;
      const cap: ScreenCaptureResult = await Native.captureScreen(maxWidth, false, {
        cursorOnly: false,
        useStreamCache: !highRes,
        composeMultiDisplay: true,
        quality,
        aspectAlign: preset.protocol === "anthropic",
        ...(!highRes ? { maxFrameAgeMs: 400 } : {}),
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
      lastCompositeLayout = cap.compositeLayout ?? null;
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
      const activeSystemOverlays = Array.isArray(cap.activeSystemOverlays)
        ? cap.activeSystemOverlays
        : [];
      const totalDisplays = cap.compositeLayout
        ? 1 + (cap.compositeLayout.thumbnails?.length ?? 0)
        : lastCaptureScreens.length;
      const screenSuffix = totalDisplays > 1 ? ` · ${totalDisplays} 屏合成` : "";
      const overlaySuffix =
        activeSystemOverlays.length > 0
          ? ` + 系统浮层(${activeSystemOverlays.map((o) => o.appName).join(",")})`
          : "";
      const label = `预览 ${cap.frontmostApp || "桌面"}${cap.frontmostWindow ? ` · ${cap.frontmostWindow.slice(0, 18)}` : ""}${screenSuffix}${overlaySuffix}`;
      const compositeNote = formatCompositeLayoutSummary(cap.compositeLayout);
      const appHint = getAppAwareMemoryHintForApp(cap.frontmostApp || lastFrontmostApp);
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
          screenCount: Math.max(1, totalDisplays),
          ...(compositeNote ? { multiDisplayGuide: compositeNote } : {}),
          ...(appHint ? { appExperience: appHint } : {}),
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
          ...(activeSystemOverlays.length > 0
            ? {
                activeSystemOverlays,
                systemOverlayNote: activeSystemOverlays.some((o) => o.hiddenFromScreenshot)
                  ? "One or more active macOS system overlays are hidden from screenshots via NSWindowSharingNone. Click their controls directly using their exact logical (cx, cy) with coordinate_space='logical', or call get_ui_tree(target_app='screencaptureui')."
                  : "Active macOS system overlay detected (e.g. Cmd+Shift+5 screencaptureui toolbar). Prefer its exact logical (cx, cy) coordinates with coordinate_space='logical' (0px click error), or call get_ui_tree(target_app='screencaptureui') for full controls.",
              }
            : {}),
        }),
        images: multiImages,
      };
    }

    case "get_ui_tree": {
      const maxNodes = typeof args.max_nodes === "number" ? args.max_nodes : 120;
      const includeSystemOverlays =
        typeof args.include_system_overlays === "boolean" ? args.include_system_overlays : true;
      const targetApp = typeof args.target_app === "string" ? args.target_app.trim() : undefined;
      const tree = await Native.getUiTree(maxNodes, {
        includeSystemOverlays,
        targetApp: targetApp || undefined,
      });
      if (tree.frontmostApp && !targetApp) lastFrontmostApp = tree.frontmostApp;
      const overlayCount = (tree.systemOverlays ?? []).reduce(
        (sum, ov) => sum + (Array.isArray(ov.nodes) ? ov.nodes.length : 0),
        0,
      );
      const overlayNote = overlayCount > 0 ? ` + ${overlayCount} 系统浮层控件` : "";
      const label = `预览界面 (${tree.frontmostApp || "Desktop"}, ${tree.nodes.length} 控件${overlayNote})`;
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({
          coordinateSpace: "logical",
          usageHint:
            "Use node (cx, cy) from `nodes` OR `systemOverlays[].nodes` with coordinate_space='logical' in mouse_click / mouse_move / annotate_screen.",
          ...tree,
        }),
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
          speed: s.mouseSpeed,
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

      // Skydive-style pure-vision fast path: skip synchronous AX tree traversal on normal clicks!
      // Engage local AX micro-snap (<=72pt) ONLY during self-healing recovery after a missed click.
      let snappedAx: AxSnapMatch | null = null;
      if (
        liveNoChangeRecoveryActive &&
        target.coordinateSpace !== "logical" &&
        rawLabel
      ) {
        snappedAx = await snapRealtimeClickToAxTree(rawLabel, target.logicalX, target.logicalY);
      }

      const useLogical = Boolean(snappedAx) || target.coordinateSpace !== "image";
      const spatialToken = beginSpatialCursorAction(cursorLabel);
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action,
          x: snappedAx ? snappedAx.x : target.coordinateSpace === "image" ? x : target.logicalX,
          y: snappedAx ? snappedAx.y : target.coordinateSpace === "image" ? y : target.logicalY,
          coordinateSpace: useLogical ? "logical" : "image",
          imageWidth: !useLogical ? target.screenMeta?.imageWidth : undefined,
          imageHeight: !useLogical ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: !useLogical ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: !useLogical ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: !useLogical ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: !useLogical ? target.screenMeta?.logicalHeight : undefined,
          label: cursorLabel,
          modifiers: modifiers && modifiers.length > 0 ? modifiers : undefined,
          speed: s.mouseSpeed,
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      const stepLabel = rawLabel
        ? `${rawLabel} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`
        : `${action} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`;
      const enrichedPayload: Record<string, unknown> = {
        ...res,
        ...(snappedAx
          ? {
              axSnapped: {
                from: [Math.round(target.logicalX), Math.round(target.logicalY)],
                to: [Math.round(snappedAx.x), Math.round(snappedAx.y)],
                title: snappedAx.matchedTitle,
                deltaPx: snappedAx.distPx,
              },
            }
          : {}),
        ...(res.haloOccluded
          ? {
              warning:
                "Target coordinate was covered by Halo's own floating window! Hide/move Halo's window or click an unobstructed area.",
            }
          : {}),
      };
      return {
        ok: res.ok,
        summary: res.ok ? stepLabel : "已取消点击",
        content: JSON.stringify(enrichedPayload),
        guiTrace: {
          tool: "mouse_click",
          label: rawLabel || undefined,
          requestedSpace:
            typeof args.coordinate_space === "string" ? args.coordinate_space : "(default)",
          rawCoords: [x, y],
          resolvedCoords: [Math.round(res.logicalX), Math.round(res.logicalY)],
          axSnapped: Boolean(snappedAx),
          axSnapDeltaPx: snappedAx?.distPx,
          axSnapTitle: snappedAx?.matchedTitle,
          windowApp: res.windowApp,
          windowWasInactive: res.windowWasInactive,
          activatedBeforeClick: res.activatedBeforeClick,
          haloOccluded: res.haloOccluded,
          hitRole: res.hitRole,
          hitTitle: res.hitTitle,
          hitValue: res.hitValue,
          hitSelected: res.hitSelected,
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
          coordinateSpace: target.coordinateSpace === "image" ? "image" : "logical",
          imageWidth: target.coordinateSpace === "image" ? target.screenMeta?.imageWidth : undefined,
          imageHeight: target.coordinateSpace === "image" ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: target.coordinateSpace === "image" ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: target.coordinateSpace === "image" ? target.screenMeta?.logicalHeight : undefined,
          label: dragLabel,
          modifiers: modifiers && modifiers.length > 0 ? modifiers : undefined,
          speed: s.mouseSpeed,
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
          speed: s.mouseSpeed,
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
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      const focusWarn =
        res.focusedEditable === false
          ? "Focused element did not report as editable; verify the target text input actually received the text before continuing."
          : undefined;
      return {
        ok: res.ok,
        summary: label,
        content: JSON.stringify({
          ok: res.ok,
          typedLength: text.length,
          ...(res.focusedRole ? { focusedRole: res.focusedRole } : {}),
          ...(res.focusedEditable !== undefined ? { focusedEditable: res.focusedEditable } : {}),
          ...(focusWarn ? { warning: focusWarn } : {}),
        }),
        guiTrace: {
          tool: "keyboard_type",
          label,
          hitRole: res.focusedRole,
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
        if (realtimeLiveActive()) {
          const promptText = `这步涉及高风险命令，我已经弹出确认窗了。同意的话直接跟我说一声，或者点弹窗允许。`;
          if (activeLiveTurnSpeakHook) {
            activeLiveTurnSpeakHook(promptText);
          } else {
            void speakTextIfReady(promptText, true);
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

    case "board_present": {
      const rawItems = Array.isArray(args.items) ? (args.items as PresentBoardItemInput[]) : [];
      const mode =
        args.mode === "append" || args.mode === "update" || args.mode === "replace"
          ? args.mode
          : "replace";
      const layout =
        typeof args.layout === "string" ? (args.layout as BoardLayout) : undefined;
      const spokenText = typeof args.spoken_text === "string" ? args.spoken_text.trim() : "";
      const res = await presentOnBoard({
        title: typeof args.title === "string" ? args.title : undefined,
        subtitle: typeof args.subtitle === "string" ? args.subtitle : undefined,
        layout,
        mode,
        items: rawItems,
      });
      // Wait for Halo Board's panel & card enter animation to visibly settle before returning
      // so accompanying speech always starts naturally right after the card appears.
      const settle = await waitForBoardVisualSettle("present", res.version, {
        firstOpen: !res.wasAlreadyOpen,
        signal: signalRef,
      });
      return {
        ok: res.ok,
        summary: `小黑板展示 ${res.itemIds.length} 项 (${res.layout})`,
        content: JSON.stringify({
          ok: res.ok,
          itemIds: res.itemIds,
          layout: res.layout,
          count: res.count,
          warnings: res.warnings,
          renderedMs: settle.waitedMs,
        }),
        spokenText: spokenText || undefined,
      };
    }

    case "board_annotate": {
      const regionRaw =
        args.region && typeof args.region === "object"
          ? (args.region as Record<string, unknown>)
          : null;
      const region =
        regionRaw && typeof regionRaw.x === "number" && typeof regionRaw.y === "number"
          ? {
              x: regionRaw.x,
              y: regionRaw.y,
              w: typeof regionRaw.w === "number" ? regionRaw.w : undefined,
              h: typeof regionRaw.h === "number" ? regionRaw.h : undefined,
            }
          : undefined;
      const spokenText = typeof args.spoken_text === "string" ? args.spoken_text.trim() : "";
      const res = annotateOnBoard({
        targetItemId: typeof args.target_item_id === "string" ? args.target_item_id : undefined,
        kind:
          typeof args.kind === "string" ? (args.kind as BoardAnnotationKind) : "circle",
        region,
        toItemId: typeof args.to_item_id === "string" ? args.to_item_id : undefined,
        label: typeof args.label === "string" ? args.label : undefined,
        step: typeof args.step === "number" ? args.step : undefined,
        color: typeof args.color === "string" ? args.color : undefined,
        replace: Boolean(args.replace),
        spotlight: Boolean(args.spotlight),
      });
      // Wait for the hand-drawn SVG annotation stroke inside Halo Board to finish drawing
      // before returning so voice narration naturally follows the completed drawing.
      const settle = await waitForBoardVisualSettle("annotate", res.version, {
        firstOpen: !res.wasAlreadyOpen,
        signal: signalRef,
      });
      return {
        ok: res.ok,
        summary: `小黑板标注${typeof args.label === "string" && args.label ? ` "${args.label}"` : ""}`,
        content: JSON.stringify({
          ok: res.ok,
          annotationId: res.annotationId,
          count: res.count,
          drawnMs: settle.waitedMs,
        }),
        spokenText: spokenText || undefined,
      };
    }

    case "board_control": {
      const action = String(args.action ?? "show") as Parameters<typeof controlBoard>[0]["action"];
      const res = controlBoard({
        action,
        layout: typeof args.layout === "string" ? (args.layout as BoardLayout) : undefined,
        width: typeof args.width === "number" ? args.width : undefined,
        height: typeof args.height === "number" ? args.height : undefined,
        itemId: typeof args.item_id === "string" ? args.item_id : undefined,
        pinned: typeof args.pinned === "boolean" ? args.pinned : undefined,
      });
      return {
        ok: res.ok,
        summary: `小黑板操作: ${action}`,
        content: JSON.stringify(res),
      };
    }

    case "annotate_screen": {
      const rawX = Number(args.x ?? 100);
      const rawY = Number(args.y ?? 100);
      const hasExplicitW = typeof args.width === "number" && Number.isFinite(args.width) && args.width > 0;
      const hasExplicitH = typeof args.height === "number" && Number.isFinite(args.height) && args.height > 0;
      const target = resolveTargetCoords({
        x: rawX,
        y: rawY,
        w: hasExplicitW ? args.width as number : undefined,
        h: hasExplicitH ? args.height as number : undefined,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const label = String(args.label ?? "这里").trim() || "这里";
      const spokenText = typeof args.spoken_text === "string" ? args.spoken_text.trim() : "";
      let boxW = Math.max(36, target.logicalW ?? 88);
      let boxH = Math.max(26, target.logicalH ?? 44);
      let finalX = target.logicalX;
      let finalY = target.logicalY;
      if (realtimeLiveActive() && target.coordinateSpace !== "logical" && label !== "这里") {
        const snapped = await snapRealtimeClickToAxTree(label, finalX, finalY);
        if (snapped) {
          finalX = snapped.x;
          finalY = snapped.y;
          if (!hasExplicitW && snapped.w && snapped.w >= 20 && snapped.w <= 900) {
            boxW = Math.round(snapped.w);
          }
          if (!hasExplicitH && snapped.h && snapped.h >= 16 && snapped.h <= 600) {
            boxH = Math.round(snapped.h);
          }
        }
      }
      const style = resolveScreenAnnotationStyle(args.style, boxW, boxH, label);
      const screenMeta = target.screenMeta ?? lastCaptureScreens[0] ?? lastCaptureMeta;
      // Smoothly glide the real macOS system cursor along the annotation trajectory and draw
      // frame-by-frame at 120Hz, awaiting completion before returning so voice flows right after.
      const spatialToken = beginSpatialCursorAction(label);
      let drawRes: Awaited<ReturnType<typeof Native.annotateScreen>>;
      try {
        drawRes = await Native.annotateScreen({
          x: finalX,
          y: finalY,
          width: boxW,
          height: boxH,
          style,
          label,
          holdSeconds: 5.6,
          speed: s.mouseSpeed,
          logicalOriginX: screenMeta?.logicalOriginX,
          logicalOriginY: screenMeta?.logicalOriginY,
          logicalWidth: screenMeta?.logicalWidth,
          logicalHeight: screenMeta?.logicalHeight,
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      if (!drawRes.ok || drawRes.cancelled) {
        return {
          ok: false,
          summary: `已取消屏幕标注 "${label}"`,
          content: JSON.stringify({
            ok: false,
            cancelled: true,
            x: finalX,
            y: finalY,
            style,
          }),
        };
      }
      setCursorCircleHoldActive(true);
      return {
        ok: true,
        summary: `屏幕标注 "${label}" (${style})`,
        content: JSON.stringify({
          ok: true,
          x: finalX,
          y: finalY,
          width: boxW,
          height: boxH,
          style,
          drawnMs: drawRes.drawnMs,
          spokeAfterDraw: Boolean(spokenText),
        }),
        annotatedTarget: { x: finalX, y: finalY, width: boxW, height: boxH, label, style },
        spokenText: spokenText || undefined,
        recordedStep: {
          kind: "annotate",
          label: `屏幕标注 "${label}"`,
          tool: "annotate_screen",
          args: { label, style },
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
      const sessionIdArg = typeof args.session_id === "string" ? args.session_id.trim() : undefined;
      const includeLogs = typeof args.include_logs === "boolean" ? args.include_logs : true;
      const draft = await prepareFeedbackDraft({
        sessionId: sessionIdArg,
        source: "agent_prefilled",
        category,
        title,
        description,
        includeLogs,
      });
      return {
        ok: true,
        summary: `已生成反馈草稿（附带 ${draft.logEntries.length} 条脱敏日志）`,
        content: JSON.stringify({
          status: "awaiting_user_confirmation",
          draftId: draft.draftId,
          sessionId: draft.sessionId,
          attachedLogCount: draft.includeLogs ? draft.logEntries.length : 0,
          estimatedBytes: draft.estimatedBytes,
          note: "Feedback draft is now displayed in Halo's UI. Do NOT claim it has been submitted yet—tell the user they can review, edit, and click '确认提交' in the card.",
        }),
      };
    }

    case "wait": {
      const ms = Math.min(Math.max(Number(args.ms ?? 120), 50), 1500);
      await sleepAbortable(ms, signalRef);
      return {
        ok: true,
        summary: `等待 ${ms}ms`,
        content: JSON.stringify({ waitedMs: ms }),
        recordedStep: {
          kind: "wait",
          label: `等待 ${ms}ms`,
          tool: "wait",
          args: { ms },
        },
      };
    }

    case "wait_for_speech": {
      const maxMs = Math.min(Math.max(Number(args.max_ms ?? 15_000), 500), 25_000);
      const t0 = Date.now();
      const finished = realtimeLiveActive()
        ? await waitForLocalSpeechIdle(maxMs, signalRef)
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
      // (260ms grace ensures CoreAudio/TTS poll ticks observe the just-enqueued goodbye speech).
      // If the user interrupts mid-goodbye (`signalRef.aborted`), keep the live call open!
      await waitForLocalSpeechIdle(10_000, signalRef, { minGraceMs: 260 });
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
          if (realtimeLiveActive()) {
            const promptText = `这步涉及敏感外部操作，我已经弹出确认窗了。同意的话直接跟我说一声，或者点弹窗允许。`;
            if (activeLiveTurnSpeakHook) {
              activeLiveTurnSpeakHook(promptText);
            } else {
              void speakTextIfReady(promptText, true);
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
      const cap = await Native.captureScreen(1280, false, {
        cursorOnly: false,
        useStreamCache: true,
        composeMultiDisplay: true,
        quality: 0.74,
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
          screenCount: cap.compositeLayout
            ? 1 + (cap.compositeLayout.thumbnails?.length ?? 0)
            : Math.max(1, Array.isArray(cap.screens) ? cap.screens.length : 1),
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
      lastCompositeLayout = cap.compositeLayout ?? null;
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
      const totalDisplays = cap.compositeLayout
        ? 1 + (cap.compositeLayout.thumbnails?.length ?? 0)
        : lastCaptureScreens.length;
      const multiNote =
        totalDisplays > 1
          ? cap.compositeLayout
            ? `, ${totalDisplays} displays stitched into 1 composite frame`
            : `, ${totalDisplays} displays captured (screen 1 is cursor primary focus)`
          : "";
      turnContext += `\nFrontmost app: ${cap.frontmostApp || "Desktop"} (${cap.frontmostWindow || "no title"}), screen ${cap.imageWidth}x${cap.imageHeight} (logical ${Math.round(cap.logicalWidth)}x${Math.round(cap.logicalHeight)})${multiNote}. Pass coordinate_space='normalized' (0..1000) for visual targets or 'logical' for get_ui_tree (cx, cy).`;
      const runtimeBlock = controlInputGuard.formatTemporalContext({
        frontmostApp: cap.frontmostApp || lastFrontmostApp,
        frontmostWindow: cap.frontmostWindow,
        cursorX: cap.cursorX,
        cursorY: cap.cursorY,
        frameAgeMs: cap.frameAgeMs,
        frameSource: cap.frameSource,
        multiDisplaySummary: formatCompositeLayoutSummary(cap.compositeLayout),
        appMemoryHint: getAppAwareMemoryHintForApp(cap.frontmostApp || lastFrontmostApp),
      });
      if (runtimeBlock) {
        turnContext += `\n${runtimeBlock}`;
      }
      if (Array.isArray(cap.activeSystemOverlays) && cap.activeSystemOverlays.length > 0) {
        const overlaySummary = JSON.stringify(cap.activeSystemOverlays).slice(0, 2600);
        turnContext += `\nActive macOS system overlays (click buttons using exact logical (cx, cy) with coordinate_space='logical'): ${overlaySummary}`;
      }
    } catch (capErr) {
      logEvent({
        level: "warn",
        module: "screen",
        event: "screen.capture_fallback",
        ok: false,
        durationMs: Date.now() - capStartedAt,
        msg: "Screen capture failed; falling back to UI tree",
        error: capErr,
      });
      const tree = await Native.getUiTree(80).catch(() => null);
      if (tree) {
        turnContext += `\nScreen capture unavailable; UI tree (coordinateSpace=logical): ${JSON.stringify(tree).slice(0, 4000)}`;
      }
    }
  } else {
    const tree = await Native.getUiTree(80).catch(() => null);
    if (tree) {
      turnContext += `\nFrontmost UI tree (coordinateSpace=logical): ${JSON.stringify(tree).slice(0, 4000)}`;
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
  const { preset, creds } = getControlProvider();
  const effectiveVision = creds.visionEnabled;
  let tools = getToolsForMode(effectiveVision);
  const runSessionObj = () => findAgentById(sessionId) ?? activeAgent();
  let lastContextVersion = workspaceContextVersion();
  let promptParts = buildSystemPromptParts(
    effectiveVision,
    false,
    liveOriginalGoal || runSessionObj()?.prompt || "",
    sessionId,
  );
  let baseSystemPrompt = buildSystemPrompt(
    effectiveVision,
    false,
    liveOriginalGoal || runSessionObj()?.prompt || "",
    sessionId,
  );
  const maxTurns = Math.max(DEFAULT_LONG_TASK_TURN_CAP, s.maxSteps || 20);
  controlInputGuard.reset(Date.now());
  liveNoChangeRecoveryActive = false;

  const abortCtrl = new AbortController();
  currentAbort = abortCtrl;
  runningSessionId = sessionId;
  const signalRef = abortCtrl.signal;

  agentStatus.set("running");
  let lastFailedSig = "";
  let repeatFailCount = 0;
  let lastActionSig = "";
  let repeatSameActionCount = 0;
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
  let autoContinueCount = 0;
  let runUsedWebSearch = false;
  let runUsedWebFetch = false;
  let runUsedSubstantiveTool = false;
  let runHadToolFailure = false;
  const runFetchedSources: Array<{ title: string; url: string; content: string }> = [];
  const runStartedAt = Date.now();
  const activeModelName = (creds.model || preset.defaultModel || "").trim();

  // Launch local System One timing & vocal-pace judgment in parallel with first LLM TTFT
  // so Control Mode speech pacing, board reveals, and screen annotations share the same natural rhythm.
  const controlGoalForTiming = liveOriginalGoal || runSessionObj()?.prompt || "";
  const controlTurnProfileBox: { current: LiveTurnProfileDecision | null } = { current: null };
  if (controlGoalForTiming && (forceSpeakOutcome || s.autoSpeakOutcome)) {
    void decideLiveTurnProfile({
      utterance: controlGoalForTiming,
      frontmostApp: lastFrontmostApp,
      hasActivePlan: liveTaskPlan().length > 0,
      boardOpen: boardOpen(),
      timeoutMs: 220,
    })
      .then((profile) => {
        controlTurnProfileBox.current = profile;
      })
      .catch(() => undefined);
  }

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
      promptPreview: (liveOriginalGoal || runSessionObj()?.prompt || "").slice(0, 140),
    },
  });

  try {
    while (true) {
      if (signalRef.aborted || runId !== activeRunId) {
        if (runId === activeRunId) {
          agentStatus.set("idle");
          agentStatusText.set("已停止");
        }
        return;
      }

      // Hot-refresh Skills / MCP tools / Agent prompt if an event-driven workspace update arrived
      const curCtxVer = workspaceContextVersion();
      if (curCtxVer !== lastContextVersion) {
        lastContextVersion = curCtxVer;
        tools = getToolsForMode(effectiveVision);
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
      if (turnCount > maxTurns) {
        const capSummary =
          "任务已达到单次连续执行步数上限，为避免无限循环已自动暂停。可输入「继续」接着推进未完成步骤。";
        agentStatus.set("paused");
        agentStatusText.set("步骤较多已暂停，点击继续");
        hideVirtualCursor();
        flashCursorStatus("已暂停");
        playSfx("stop");
        appendTimeline({
          kind: "system",
          title: "已达单次长任务安全轮次上限",
          detail: capSummary,
        });
        return;
      }

      // Always heal history before compaction/model call to guarantee valid tool_calls pairing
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
          baseUrl: creds.baseUrl,
          defaultBaseUrl: preset.defaultBaseUrl,
          providerId: preset.id,
        });
      }
      if (signalRef.aborted || runId !== activeRunId) return;

      liveMessages = compacted.messages;
      if (compacted.compacted) {
        liveMemorySummary = compacted.memorySummary;
        liveCompactedCount = compacted.compactedCount;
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

      const wrapUpNote =
        turnCount >= maxTurns - 2
          ? "[System notice: you are approaching the safety turn ceiling for this run. Finish the remaining critical step or summarize clearly what is done and what remains.]"
          : "";
      const splitPrompt = buildSplitSystemPrompt(promptParts.staticPrefix, liveMemorySummary, {
        originalGoal: liveOriginalGoal,
        plan: liveTaskPlan(),
        extraDynamicSections: [
          ...promptParts.dynamicSections,
          wrapUpNote,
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

      // Skydive-style Streaming ActionQueue: begins executing eligible desktop/stateful commands
      // the instant SSE finishes decoding their arguments — overlapping LLM decoding with 120Hz
      // cursor glides & clicks so adjacent actions chain in <1ms!
      let streamRanGuiMutation = false;
      let streamExecutedGuiCount = 0;
      let streamLastGuiToolName: string | undefined;
      let streamLastGuiToolArgs: Record<string, unknown> | undefined;
      let streamLastGuiHitRole: string | undefined;
      let streamFrontmostChanged = false;
      const streamFrontmostBefore = lastFrontmostApp;
      let streamSeenParallelReadOnly = false;
      const streamActionQueue = new StreamingActionQueue<ToolExecOutcome>({
        guard: controlInputGuard,
        signal: controlStepAbort.signal,
        canStreamExecute: (tc) => {
          if (streamSeenParallelReadOnly) return false;
          if (isConcurrentSafeTool(tc.name)) {
            streamSeenParallelReadOnly = true;
            return false;
          }
          if (assessToolRisk(tc.name, tc.arguments).requiresConfirmation) return false;
          if (
            (spokeInPreviousToolTurn || outcomeSpeaking()) &&
            (LIVE_VISUAL_COMPANION_TOOLS.has(tc.name) ||
              isVisualTeardownToolCall(tc.name, tc.arguments))
          ) {
            return false;
          }
          return true;
        },
        shouldDefer: (tc) =>
          shouldDeferGuiBatchTool(streamRanGuiMutation, tc.name, {
            executedGuiCount: streamExecutedGuiCount,
            lastToolName: streamLastGuiToolName,
            lastToolArgs: streamLastGuiToolArgs,
            lastHitRole: streamLastGuiHitRole,
            frontmostChanged: streamFrontmostChanged,
            nextToolArgs: tc.arguments,
            sameTargetClick: isSameTargetMouseClick(streamLastGuiToolName, streamLastGuiToolArgs, tc.name, tc.arguments),
          }),
        executor: async (tc) => {
          batch(() => {
            if (replayStage() === "intent") {
              replayStage.set("steps");
            }
            agentStatusText.set(friendlyToolStatus(tc.name));
          });
          const outcome = await executeTool(tc.name, tc.arguments, signalRef);
          if (outcome.ok && isGuiStateMutationTool(tc.name)) {
            streamRanGuiMutation = true;
            streamExecutedGuiCount += 1;
            streamLastGuiToolName = tc.name;
            streamLastGuiToolArgs = tc.arguments;
            streamLastGuiHitRole = outcome.guiTrace?.hitRole;
            if (
              outcome.guiTrace?.windowApp &&
              streamFrontmostBefore &&
              outcome.guiTrace.windowApp !== streamFrontmostBefore
            ) {
              streamFrontmostChanged = true;
            }
          }
          return outcome;
        },
      });

      const onToolCallReady = (tc: ToolCall) => {
        if (signalRef.aborted || controlStepAbort.signal.aborted || runId !== activeRunId) return;
        if (!llmFirstDeltaAt) llmFirstDeltaAt = Date.now();
        streamActionQueue.enqueueFromStream(tc);
      };

      try {
        response = await callModel({
          preset,
          creds,
          systemPrompt: splitPrompt.staticPrefix,
          systemPromptDynamic: splitPrompt.dynamicTail,
          messages: liveMessages,
          tools,
          signal: controlStepAbort.signal,
          onTextDelta,
          onToolCallStart,
          onToolCallReady,
        });
      } catch (callErr) {
        streamActionQueue.haltPending("cancelled");
        if (streamFlushTimer) {
          clearTimeout(streamFlushTimer);
          streamFlushTimer = null;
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
              baseUrl: creds.baseUrl,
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
          thinkingLevel: creds.thinkingLevel,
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
          baseUrl: creds.baseUrl,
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

      if (parsedPoint.x !== null && parsedPoint.y !== null) {
        pointedToTarget = triggerCursorPointFromTag(parsedPoint, undefined, sessionId);
      }

      if (response.toolCalls.length === 0) {
        // Prevent long tasks from stopping prematurely mid-plan when the model merely narrated progress
        const autoCont = shouldAutoContinueUnfinishedPlan(
          liveTaskPlan(),
          displayText,
          autoContinueCount,
        );
        if (autoCont.shouldContinue && turnCount < maxTurns - 1) {
          autoContinueCount += 1;
          liveMessages.push({
            role: "user",
            text: `[System: your task plan still has unfinished steps (${autoCont.remainingTitles.slice(0, 4).join("、")}). Continue executing the next step directly via tools unless you genuinely need user input, or mark finished steps done via update_plan.]`,
          });
          continue;
        }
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
          if (forceSpeakOutcome || settings().autoSpeakOutcome) {
            handoffToSpeech = true;
            const spokenText = extractSpokenSummary(displayText) || displayText;
            const paceInstruct =
              parsedTone.toneInstruct ??
              resolvePaceVoiceInstruct(controlTurnProfileBox.current?.pace) ??
              undefined;
            void speakTextIfReady(
              spokenText,
              forceSpeakOutcome,
              undefined,
              paceInstruct,
              lastUserText,
              forceSpeakOutcome,
            );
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

        // Fast/Slow Dual-Loop GUI guard: allows safe deterministic fast-loop micro-chains
        // (e.g. focus input -> Cmd+A -> type -> Enter, chained scrolls/nav keys, same-target
        // rapid clicks) while strictly deferring slow-loop mutations.
        if (
          !streamedPromise &&
          shouldDeferGuiBatchTool(ranGuiMutationInBatch, tc.name, {
            executedGuiCount: controlExecutedGuiCount,
            lastToolName: controlLastGuiToolName,
            lastToolArgs: controlLastGuiToolArgs,
            lastHitRole: controlLastGuiHitRole,
            frontmostChanged: controlBatchFrontmostChanged,
            nextToolArgs: tc.arguments,
            sameTargetClick: isSameTargetMouseClick(controlLastGuiToolName, controlLastGuiToolArgs, tc.name, tc.arguments),
          })
        ) {
          for (const rem of response.toolCalls.slice(tcIdx)) {
            liveMessages.push({
              role: "tool",
              toolCallId: rem.id,
              toolName: rem.name || "unknown",
              content: JSON.stringify(SINGLE_STEP_DEFER_PAYLOAD),
            });
          }
          break;
        }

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
            if (settled.status === "deferred") {
              for (const rem of response.toolCalls.slice(tcIdx)) {
                liveMessages.push({
                  role: "tool",
                  toolCallId: rem.id,
                  toolName: rem.name || "unknown",
                  content: JSON.stringify(SINGLE_STEP_DEFER_PAYLOAD),
                });
              }
              break;
            }
            if (settled.status === "stale") {
              if (settled.staleReason === "human_takeover") {
                throw new Error("__HUMAN_TAKEOVER__");
              }
              for (const rem of response.toolCalls.slice(tcIdx)) {
                liveMessages.push({
                  role: "tool",
                  toolCallId: rem.id,
                  toolName: rem.name || "unknown",
                  content: JSON.stringify({
                    ...STALE_INPUT_NACK_PAYLOAD,
                    detail: settled.staleReason,
                  }),
                });
              }
              break;
            }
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
            // Control Mode speech-visual beat sync: wait for active narration from an earlier
            // annotation/board beat before drawing the next annotation, flipping/replacing the board,
            // or hiding/clearing Halo Board!
            if (
              (spokeInPreviousToolTurn || outcomeSpeaking()) &&
              (LIVE_VISUAL_COMPANION_TOOLS.has(tc.name) ||
                isVisualTeardownToolCall(tc.name, tc.arguments))
            ) {
              await waitForStandaloneSpeechIdle(12_000, signalRef);
              if (signalRef.aborted || runId !== activeRunId) {
                appendMissingToolPlaceholders(
                  response.toolCalls.slice(tcIdx),
                  "Task stopped by user before tool execution.",
                );
                return;
              }
            }
            const tExec0 = Date.now();
            result = await executeTool(tc.name, tc.arguments, signalRef);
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

          if (
            (tc.name === "annotate_screen" ||
              tc.name === "board_present" ||
              tc.name === "board_annotate") &&
            result.ok
          ) {
            if (tc.name === "annotate_screen") {
              pointedToTarget = true;
              if (result.annotatedTarget) {
                lastAnnotatedTarget = result.annotatedTarget;
              }
            }
            if (result.spokenText) {
              saveSessionOutcome(sessionId, result.spokenText);
              appendTimeline({
                kind: "assistant",
                title: result.spokenText,
              });
              if (forceSpeakOutcome || settings().autoSpeakOutcome) {
                spokeInPreviousToolTurn = true;
                const paceInstruct =
                  resolvePaceVoiceInstruct(controlTurnProfileBox.current?.pace) ?? undefined;
                void speakTextIfReady(
                  result.spokenText,
                  forceSpeakOutcome,
                  undefined,
                  paceInstruct,
                  liveOriginalGoal,
                  forceSpeakOutcome,
                );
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

          const sig = `${tc.name}:${JSON.stringify(tc.arguments)}`;
          let finalContent = result.content;
          if (!result.ok) {
            if (sig === lastFailedSig) {
              repeatFailCount += 1;
            } else {
              lastFailedSig = sig;
              repeatFailCount = 1;
            }
            if (repeatFailCount >= 3) {
              finalContent +=
                "\n[System hint: this exact tool call has failed 3 times consecutively; switch to a different approach or ask the user.]";
              repeatFailCount = 0;
            }
            lastActionSig = "";
            repeatSameActionCount = 0;
          } else {
            lastFailedSig = "";
            repeatFailCount = 0;
            // Detect no-progress loops (e.g. clicking the exact same spot or looping capture_screen)
            if (tc.name !== "mouse_scroll" && tc.name !== "wait" && sig === lastActionSig) {
              repeatSameActionCount += 1;
            } else {
              lastActionSig = sig;
              repeatSameActionCount = 1;
            }
            if (repeatSameActionCount >= 4) {
              finalContent +=
                "\n[System hint: you repeated this exact tool call 4 times in a row. Check if the UI actually changed; if stuck, try a different coordinate/shortcut/strategy instead of repeating.]";
              repeatSameActionCount = 0;
            }
          }

          liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: finalContent,
            images: result.images,
          });
        } catch (err) {
          if (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") {
            liveHadUserCorrection = true;
            updateAgent(sessionId, (prev) => ({ ...prev, hadUserCorrection: true }));
            // Synthesize clean tool responses for this and all remaining calls so Resume never hits HTTP 400!
            appendMissingToolPlaceholders(
              response.toolCalls.slice(tcIdx),
              "Paused automatically because the user moved the physical mouse.",
            );
            if (runId === activeRunId) {
              agentStatus.set("paused");
              agentStatusText.set("已暂停，点击继续");
              hideVirtualCursor();
              flashCursorStatus("已暂停");
              playSfx("stop");
              appendTimeline({
                kind: "system",
                title: "已自动暂停：检测到人工移动鼠标",
                detail: "点击「继续」恢复执行（会自动重新观察屏幕），或直接输入补充指令。",
              });
            }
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

      // Attach a fresh post-action verification frame automatically after any GUI mutation in
      // Control mode when the model didn't already call `capture_screen`, so the next LLM turn
      // ALWAYS inspects real post-action icons/toggle states before acting again.
      if (
        ranGuiMutationInBatch &&
        !capturedScreenAfterGuiMutation &&
        effectiveVision &&
        !signalRef.aborted &&
        runId === activeRunId
      ) {
        setCursorStatus("确认画面变化…", undefined, "spinner");
        const freshFrame = await grabLiveSharedScreenFrame({
          requireFreshAfterAction: true,
          freshWaitBudgetMs: ranAppLaunchInBatch ? 650 : 240,
        });
        const postChanged = Boolean(freshFrame?.screenChanged || freshFrame?.roiChanged);
        controlInputGuard.annotateLatestScreenChange(postChanged);
        liveNoChangeRecoveryActive = Boolean(freshFrame && !postChanged);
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
            liveMessages[lastIdx] = {
              ...lastMsg,
              content: `${lastMsg.content}\n[Post-action verified screen — inspect actual UI & toggle icons (e.g. play ▶ vs pause ⏸) before deciding the next step: ${freshFrame.metaLine}]\n${runtimeNote}`,
              images: freshFrame.images,
            };
          }
        }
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
  } finally {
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
      scheduleSpatialCursorDwellRelease(3500);
    }
  }
}

const LIVE_GUI_MUTATION_TOOLS = new Set([
  "mouse_click",
  "mouse_drag",
  "mouse_scroll",
  "screen_sweep_sample",
  "keyboard_type",
  "keyboard_hotkey",
  "open_app",
  "open_url",
  "open_path",
]);

/** Visual companion tools that naturally draw/render FIRST, then flow seamlessly into narration. */
const LIVE_VISUAL_COMPANION_TOOLS = new Set([
  "annotate_screen",
  "board_present",
  "board_annotate",
]);

/** All desktop/app/navigation/board tools gated by speech pacing under `speak_first`. */
const LIVE_SPEAK_FIRST_GATED_TOOLS = new Set([
  ...LIVE_GUI_MUTATION_TOOLS,
  "mouse_move",
  "annotate_screen",
  "board_present",
  "board_annotate",
  "board_control",
  "end_voice_session",
]);

const BOARD_TEARDOWN_ACTIONS = new Set([
  "hide",
  "clear",
  "remove_item",
  "clear_annotations",
]);

/**
 * Returns true when a tool tears down visible content or ends the live session
 * (e.g. hiding/clearing Halo Board or hanging up), which MUST ALWAYS wait for active
 * speech to finish so visuals never vanish mid-sentence.
 */
export function isVisualTeardownToolCall(
  toolName: string,
  args?: Record<string, unknown>,
): boolean {
  if (toolName === "end_voice_session") return true;
  if (toolName === "board_control") {
    const action = typeof args?.action === "string" ? args.action.trim().toLowerCase() : "";
    return BOARD_TEARDOWN_ACTIONS.has(action);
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
}): PreToolSpeechGate {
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

  // Protect prior beat's speech before drawing a new screen annotation or updating Halo Board!
  if (hasVisualPresentation) {
    if (!input.hasEnqueuedSpeechInThisStep || input.hasHeldVisualSpeechInThisStep) {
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

const LIVE_APP_LAUNCH_TOOLS = new Set(["open_app", "open_url", "open_path"]);

const FAST_LOOP_MAX_GUI_STEPS = 4;

const FAST_LOOP_EDITABLE_ROLES = new Set([
  "AXTextField",
  "AXSecureTextField",
  "AXTextArea",
  "AXSearchField",
  "AXComboBox",
  "AXWebArea",
]);

const SLOW_LOOP_TOGGLE_LABEL_RE =
  /(?:播放|暂停|静音|开关|切换|勾选|取消勾选|发送|提交|确认|删除|关闭|退出|下载|安装|play|pause|mute|toggle|switch|checkbox|send|submit|confirm|delete|close|quit)/i;

const FAST_LOOP_INPUT_LABEL_RE =
  /(?:输入|搜索|地址栏|文本框|编辑框|评论|聊天框|消息框|标题|名称|search|input|field|box|address|url|editor|prompt|text)/i;

const FAST_LOOP_NAV_EDIT_HOTKEYS = new Set([
  "return",
  "enter",
  "tab",
  "escape",
  "esc",
  "backspace",
  "delete",
  "up",
  "down",
  "left",
  "right",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "pageup",
  "pagedown",
  "home",
  "end",
  "space",
  "cmd+a",
  "cmd+c",
  "cmd+v",
  "cmd+x",
  "cmd+z",
  "cmd+l",
  "cmd+k",
  "cmd+f",
  "cmd+return",
  "shift+tab",
  "shift+return",
]);

export interface GuiBatchChainContext {
  executedGuiCount: number;
  lastToolName?: string;
  lastToolArgs?: Record<string, unknown>;
  lastHitRole?: string;
  frontmostChanged?: boolean;
  nextToolArgs?: Record<string, unknown>;
  /** True when consecutive `mouse_click` calls target the same spot (<=16 units apart), enabling rapid multi-click chains. */
  sameTargetClick?: boolean;
}

/** Detects consecutive `mouse_click` calls aimed at the exact same target spot (<=16 units apart). */
export function isSameTargetMouseClick(
  lastToolName: string | undefined,
  lastToolArgs: Record<string, unknown> | undefined,
  nextToolName: string,
  nextToolArgs: Record<string, unknown> | undefined,
): boolean {
  if (lastToolName !== "mouse_click" || nextToolName !== "mouse_click") return false;
  if (!lastToolArgs || !nextToolArgs) return false;
  const x1 = Number(lastToolArgs.x);
  const y1 = Number(lastToolArgs.y);
  const x2 = Number(nextToolArgs.x);
  const y2 = Number(nextToolArgs.y);
  if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
    return false;
  }
  const s1 = String(lastToolArgs.coordinate_space ?? "normalized");
  const s2 = String(nextToolArgs.coordinate_space ?? "normalized");
  if (s1 !== s2) return false;
  const lbl = typeof lastToolArgs.label === "string" ? lastToolArgs.label.trim() : "";
  if (lbl && SLOW_LOOP_TOGGLE_LABEL_RE.test(lbl)) return false;
  return Math.hypot(x2 - x1, y2 - y1) <= 16;
}

function normalizeHotkeySignature(args?: Record<string, unknown>): string {
  if (!args || !Array.isArray(args.keys)) return "";
  return args.keys
    .map((k) => String(k).trim().toLowerCase())
    .map((k) => (k === "command" || k === "meta" ? "cmd" : k === "control" ? "ctrl" : k === "option" ? "opt" : k))
    .filter(Boolean)
    .join("+");
}

function isLikelyTextFocusClick(ctx: GuiBatchChainContext): boolean {
  const label = typeof ctx.lastToolArgs?.label === "string" ? ctx.lastToolArgs.label.trim() : "";
  if (label && SLOW_LOOP_TOGGLE_LABEL_RE.test(label)) {
    return false;
  }
  if (ctx.lastHitRole && FAST_LOOP_EDITABLE_ROLES.has(ctx.lastHitRole)) {
    return true;
  }
  if (!ctx.lastHitRole && label && FAST_LOOP_INPUT_LABEL_RE.test(label)) {
    return true;
  }
  return false;
}

const SINGLE_STEP_DEFER_PAYLOAD = {
  deferred: true,
  reason: "single_step_visual_verification_required",
  note: "Stopped chained GUI execution to verify the latest post-action screen (slow-loop barrier for app switches, button/toggle clicks, or window transitions). Inspect the latest screen first before deciding the next step.",
} as const;

/** Returns true if a tool mutates desktop GUI state and participates in fast/slow visual verification. */
export function isGuiStateMutationTool(toolName: string): boolean {
  return LIVE_GUI_MUTATION_TOOLS.has(toolName);
}

/**
 * Fast/Slow Dual-Loop execution guard:
 * - Without `ctx` (strict default): defers any second GUI mutation in the same batch.
 * - With `ctx`: permits up to 4 deterministic fast-loop steps in one turn (e.g. focus input ->
 *   Cmd+A -> type -> Enter, Cmd+L/K/F -> type -> Enter, consecutive scrolls, consecutive nav/edit
 *   hotkeys), while strictly deferring slow-loop mutations (app/URL launches, second clicks,
 *   toggle clicks, sweep contact-sheets, or unexpected frontmost window changes).
 */
export function shouldDeferGuiBatchTool(
  hasExecutedGuiMutation: boolean,
  nextToolName: string,
  ctx?: GuiBatchChainContext,
): boolean {
  if (!hasExecutedGuiMutation || !isGuiStateMutationTool(nextToolName)) {
    return false;
  }
  if (!ctx) {
    return true;
  }
  if (ctx.executedGuiCount >= FAST_LOOP_MAX_GUI_STEPS || ctx.frontmostChanged) {
    return true;
  }
  const prev = ctx.lastToolName ?? "";
  // Slow-loop boundaries: app launches & sweep contact sheets ALWAYS require visual inspection before continuing
  if (LIVE_APP_LAUNCH_TOOLS.has(prev) || prev === "screen_sweep_sample") {
    return true;
  }
  // Never chain app launch, sweep, drag, or a different-target second click after an earlier GUI mutation
  // (Skydive-style same-target rapid multi-clicks are permitted when `sameTargetClick === true`).
  if (
    LIVE_APP_LAUNCH_TOOLS.has(nextToolName) ||
    nextToolName === "screen_sweep_sample" ||
    nextToolName === "mouse_drag"
  ) {
    return true;
  }
  if (nextToolName === "mouse_click") {
    if (prev === "mouse_click" && ctx.sameTargetClick === true) {
      return false;
    }
    return true;
  }
  // 1. Consecutive smooth scrolling
  if (prev === "mouse_scroll" && nextToolName === "mouse_scroll") {
    return false;
  }
  // 2. Deterministic text input chain: focus-input click -> Cmd+A/Backspace/Paste -> type -> Enter
  if (prev === "mouse_click" && isLikelyTextFocusClick(ctx)) {
    if (nextToolName === "keyboard_type") return false;
    if (nextToolName === "keyboard_hotkey") {
      const sig = normalizeHotkeySignature(ctx.nextToolArgs);
      if (FAST_LOOP_NAV_EDIT_HOTKEYS.has(sig)) return false;
    }
  }
  // 3. Hotkey (e.g. Cmd+L / Cmd+K / Cmd+F / Cmd+A / Tab / Backspace) -> type or nav/edit hotkey
  if (prev === "keyboard_hotkey") {
    const prevSig = normalizeHotkeySignature(ctx.lastToolArgs);
    if (nextToolName === "keyboard_type" && FAST_LOOP_NAV_EDIT_HOTKEYS.has(prevSig)) {
      return false;
    }
    if (nextToolName === "keyboard_hotkey") {
      const nextSig = normalizeHotkeySignature(ctx.nextToolArgs);
      if (FAST_LOOP_NAV_EDIT_HOTKEYS.has(prevSig) && FAST_LOOP_NAV_EDIT_HOTKEYS.has(nextSig)) {
        return false;
      }
    }
  }
  // 4. Streaming/chunked typing -> more typing or commit/navigation hotkey (Return / Tab / Esc / Cmd+Return)
  if (prev === "keyboard_type") {
    if (nextToolName === "keyboard_type") return false;
    if (nextToolName === "keyboard_hotkey") {
      const nextSig = normalizeHotkeySignature(ctx.nextToolArgs);
      if (FAST_LOOP_NAV_EDIT_HOTKEYS.has(nextSig)) {
        return false;
      }
    }
  }
  return true;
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
  "get_ui_tree",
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
 * Grabs a real-time frame from Halo's persistent 30fps damage-driven SCStream with freshness
 * verification:
 *  - `tier: "action"` -> crisp 1:1 logical up to 1920px, JPEG 0.85 (GUI clicking & visual verify)
 *  - `tier: "chat"`   -> fast 1280px, JPEG 0.76 (live conversation & side-channel perception)
 *  - `maxFrameAgeMs`  -> prevents stale cached frames after Space switches / idle stalls
 */
async function grabLiveSharedScreenFrame(opts?: {
  tier?: "chat" | "action";
  requireFreshAfterAction?: boolean;
  freshWaitBudgetMs?: number;
  maxFrameAgeMs?: number;
  prevFrameHash?: string;
  skipIfUnchanged?: boolean;
}): Promise<LiveSharedScreenFrame | null> {
  const { preset, creds } = getControlProvider();
  if (!creds.visionEnabled) return null;
  const tier = opts?.tier ?? "action";
  // Skydive-tuned frame tiers: 1024px for rapid conversational checks, 1280px for crisp action targeting
  const maxWidth = tier === "chat" ? 1024 : 1280;
  const quality = tier === "chat" ? 0.68 : 0.74;
  const maxFrameAgeMs = opts?.requireFreshAfterAction
    ? undefined
    : (opts?.maxFrameAgeMs ?? 2500);
  const capStartedAt = Date.now();
  try {
    const cap = await Native.captureScreen(maxWidth, false, {
      cursorOnly: tier === "chat",
      useStreamCache: true,
      composeMultiDisplay: tier === "action",
      quality,
      aspectAlign: preset.protocol === "anthropic",
      requireFreshAfterAction: opts?.requireFreshAfterAction ?? false,
      freshWaitBudgetMs: opts?.freshWaitBudgetMs,
      maxFrameAgeMs,
      prevFrameHash: opts?.prevFrameHash,
      skipIfUnchanged: opts?.skipIfUnchanged ?? false,
    });
    if (cap.unchanged) {
      if (cap.frontmostApp) lastFrontmostApp = cap.frontmostApp;
      return {
        images: [],
        metaLine: `Live screen unchanged (${cap.frontmostApp || lastFrontmostApp || "Desktop"}) [source=${cap.frameSource || "scstream_unchanged"}]`,
        unchanged: true,
        screenChanged: false,
        roiChanged: false,
        frameSource: cap.frameSource || "scstream_unchanged",
        frameAgeMs: cap.frameAgeMs,
        captureMs: cap.captureMs,
        frameHash: cap.frameHash,
        frontmostApp: cap.frontmostApp || lastFrontmostApp || "",
        frontmostWindow: cap.frontmostWindow || "",
      };
    }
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
    lastCompositeLayout = cap.compositeLayout ?? null;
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
    const screenChanged = cap.screenChanged !== undefined ? Boolean(cap.screenChanged) : !cap.unchanged;
    const roiChanged = Boolean(cap.roiChanged);
    const frameSource = cap.frameSource || "scstream_live";
    const statusTag = opts?.requireFreshAfterAction
      ? ` [source=${frameSource}, screenChanged=${screenChanged}${roiChanged ? ", roiChanged=true" : ""}]`
      : ` [source=${frameSource}${typeof cap.frameAgeMs === "number" ? `, age=${cap.frameAgeMs}ms` : ""}]`;
    let metaLine = `Live real-time screen (${cap.frontmostApp || "Desktop"}${cap.frontmostWindow ? ` · ${cap.frontmostWindow}` : ""}), frame ${cap.imageWidth}x${cap.imageHeight}${statusTag}. Pass coordinate_space='normalized' (0..1000) for visual targets or 'logical' for get_ui_tree (cx, cy).`;
    const compositeSummary = formatCompositeLayoutSummary(cap.compositeLayout);
    if (compositeSummary) {
      metaLine += `\n${compositeSummary}`;
    }
    const appHint = getAppAwareMemoryHintForApp(cap.frontmostApp || lastFrontmostApp);
    if (appHint) {
      metaLine += `\n${appHint}`;
    }
    if (Array.isArray(cap.activeSystemOverlays) && cap.activeSystemOverlays.length > 0) {
      metaLine += `\nActive macOS system overlays (click via logical (cx, cy)): ${JSON.stringify(cap.activeSystemOverlays).slice(0, 2000)}`;
    }
    logEvent({
      level: "debug",
      module: "screen",
      event: opts?.requireFreshAfterAction ? "screen.post_action_frame" : "screen.live_frame",
      ok: true,
      durationMs: cap.captureMs ?? Date.now() - capStartedAt,
      msg: `${frameSource} ${cap.frontmostApp || "Desktop"} (${cap.imageWidth}x${cap.imageHeight})${opts?.requireFreshAfterAction ? ` changed=${screenChanged}` : ""}`,
      data: {
        frameSource,
        tier,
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
    tier?: "chat" | "action";
    maxFrameAgeMs?: number;
    prevFrameHash?: string | null;
    prevFrontmostApp?: string;
    forceIncludeImage?: boolean;
    historyHasImage?: boolean;
  },
): Promise<{
  msg: ChatMessage;
  frameHash?: string;
  frontmostApp?: string;
  includedImage: boolean;
}> {
  const frame = await grabLiveSharedScreenFrame({
    tier: opts?.tier ?? "action",
    maxFrameAgeMs: opts?.maxFrameAgeMs ?? 2000,
  });
  if (frame) {
    const dedupe = shouldDedupeLiveScreenFrame({
      prevFrameHash: opts?.prevFrameHash ?? null,
      prevFrontmostApp: opts?.prevFrontmostApp ?? "",
      nextFrameHash: frame.frameHash,
      nextFrontmostApp: frame.frontmostApp,
      forceIncludeImage: Boolean(opts?.forceIncludeImage),
      historyHasImage: Boolean(opts?.historyHasImage),
    });
    if (dedupe) {
      return {
        msg: {
          role: "user",
          text: `${promptPrefix}\n[实时画面已核验：与上一帧完全一致，无视觉变化 (${frame.frontmostApp || "Desktop"}${frame.frontmostWindow ? ` · ${frame.frontmostWindow}` : ""})]`,
        },
        frameHash: frame.frameHash,
        frontmostApp: frame.frontmostApp,
        includedImage: false,
      };
    }
    return {
      msg: {
        role: "user",
        text: `${promptPrefix}\n${frame.metaLine}`,
        images: frame.images,
      },
      frameHash: frame.frameHash,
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

  const { preset, creds, model: activeModelName, thinkingLevel } = getControlProvider();
  warmUpProviderTls(preset, creds);
  voiceNotice.set(null);
  if (agentStatus() !== "running") {
    liveTimeline.set([]);
    liveTaskPlan.set([]);
  }

  if (!creds.apiKey.trim() && preset.id !== "custom") {
    const title = `请先在 Agent 设置中配置 ${preset.shortName} 的 API Key`;
    voiceNotice.set({ ok: false, text: title });
    appendTimeline({
      kind: "system",
      title,
      ok: false,
    });
    return;
  }

  await Native.resetCursorTracking().catch(() => undefined);

  const effectiveVision = creds.visionEnabled;
  // In live voice mode with vision, SCStream screen sharing streams fresh frames automatically;
  // omit `capture_screen` so the model never wastes a round-trip taking manual screenshots.
  let tools = getToolsForMode(effectiveVision, {
    liveScreenShare: effectiveVision,
    liveVoiceMode: true,
  });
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
  let liveConversation: ChatMessage[] = [];
  let liveVoiceMemorySummary = "";
  let liveVoiceCompactedCount = 0;
  let liveVoiceOriginalGoal = "";
  let activeTurnAbort: AbortController | null = null;
  let activeStepAbort: AbortController | null = null;
  let activeSpeech: LocalSpeechPipeline | null = null;
  let activeSideAbort: AbortController | null = null;
  let activeSideSpeech: LocalSpeechPipeline | null = null;
  let activeSideTurnGen = 0;
  let sideReplySeq = 0;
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
      activeSideSpeech?.getSpokenText().trim() ||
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
    const voice = settings().localTtsVoice || "Vivian";
    void Native.voiceTtsEnqueue(activeSharedTurnGen, clean, voice, "").catch(() => undefined);
  };

  const speakShortAck = (text: string) => {
    const clean = text.trim();
    if (!clean || sessionAbort.signal.aborted) return;
    const ackGen = nextLocalTurnGen();
    activeSharedTurnGen = ackGen;
    const voice = settings().localTtsVoice || "Vivian";
    void Native.voiceStopSpeak()
      .catch(() => undefined)
      .then(() => {
        if (sessionAbort.signal.aborted) return;
        return Native.voiceTtsEnqueue(ackGen, clean, voice, "").catch(() => {
          void speakTextIfReady(clean, true);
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
              tier: isExplicitScreenQuery(spokenText) ? "action" : "chat",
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
          SPOKEN_OUTPUT_NOTE,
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
              void Native.cancelActiveExecution().catch(() => undefined);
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
          thinkingLevelOverride: "minimal",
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
            baseUrl: creds.baseUrl,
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
    // Keep the latest 2 screen frames (pre-action + post-action) so the model can directly
    // compare visual state before vs after every click/toggle/scroll without blind guesswork.
    let keptCount = 0;
    for (let i = liveConversation.length - 1; i >= 0; i--) {
      const m = liveConversation[i];
      if (m.role !== "assistant" && m.images && m.images.length > 0) {
        if (keptCount < 2) {
          keptCount += 1;
        } else {
          liveConversation[i] = { ...m, images: undefined };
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
    liveVoiceOriginalGoal = spokenText;
    liveTaskPlan.set([]);

    // Launch local System One (Qwen3-0.6B-4bit, 0-token, ~30-60ms) IN PARALLEL with screen capture
    // & main LLM TTFT so speech-action timing (`speak_first` / `concurrent` / `act_first`), vocal
    // pace, and complexity resolve with ~0ms perceived latency.
    const ruleTimingFallback = decideTurnTimingByRules({
      utterance: spokenText,
      recentGoal: prevGoalForTurn,
      boardOpen: boardOpen(),
    });
    const hasPriorLiveTurn = liveConversation.length >= 2 && Boolean(prevGoalForTurn);
    const turnProfileBox: { current: LiveTurnProfileDecision | null } = { current: null };
    const turnProfilePromise = decideLiveTurnProfile({
      utterance: spokenText,
      frontmostApp: lastFrontmostApp,
      recentGoal: prevGoalForTurn,
      hasActivePlan: liveTaskPlan().length > 0,
      boardOpen: boardOpen(),
      taskRoutingInput: hasPriorLiveTurn
        ? {
            prompt: spokenText,
            hasActiveLiveContext: true,
            liveContextStatus: "idle",
            lastCompletedAt: lastTurnCompletedAt,
            lastCompletedApp: lastTurnCompletedApp,
            currentFrontmostApp: lastFrontmostApp,
            nowMs: Date.now(),
          }
        : null,
      timeoutMs: 220,
    }).then((profile) => {
      turnProfileBox.current = profile;
      return profile;
    });

    isTurnBusy = true;
    isExecutingTools = false;
    turnHasSpokenOrActed = false;
    activeStepIndex = 0;
    liveTurnSteers.length = 0;
    realtimeLiveStatus.set("思考中…");
    syncLiveCursorState("thinking");

    let lastFailedSig = "";
    let repeatFailCount = 0;
    let lastActionSig = "";
    let repeatSameActionCount = 0;
    let autoContinueCount = 0;
    let turnUsedSpatialMouse = false;
    let consecutiveNoChangeCount = 0;
    let lastUnchangedClickPt: { x: number; y: number } | null = null;

    const pushMissingToolPlaceholders = (remaining: ToolCall[], payload: Record<string, unknown>) => {
      for (const rem of remaining) {
        liveConversation.push({
          role: "tool",
          toolCallId: rem.id,
          toolName: rem.name || "unknown",
          content: JSON.stringify(payload),
        });
      }
    };

    try {
      if (turnOpts?.coalesceReplace && lastPushedUserMsgRef) {
        const dupIdx = liveConversation.lastIndexOf(lastPushedUserMsgRef);
        if (dupIdx >= 0) {
          liveConversation.splice(dupIdx, 1);
        }
        lastPushedUserMsgRef = null;
      }
      const interruptedSnippet = lastInterruptedAssistantSnippet;
      lastInterruptedAssistantSnippet = null;
      if (interruptedSnippet || turnOpts?.interruptedPivot) {
        liveConversation = annotateInterruptedAssistantHistory(liveConversation, interruptedSnippet);
      }
      const promptPrefix =
        turnOpts?.interruptedPivot || interruptedSnippet
          ? `User interrupted you and switched direction (voice): ${spokenText}`
          : `User says (voice): ${spokenText}`;
      const historyHasImage = liveConversation.some(
        (m) => m.role !== "assistant" && Array.isArray(m.images) && m.images.length > 0,
      );
      const explicitScreen = isExplicitScreenQuery(spokenText);
      const obsRes = await captureLiveSharedScreenMessage(promptPrefix, {
        tier: explicitScreen ? "action" : "chat",
        maxFrameAgeMs: explicitScreen ? 800 : 2000,
        prevFrameHash: lastFedFrameHash,
        prevFrontmostApp: lastFedFrontmostApp,
        forceIncludeImage: explicitScreen || Boolean(turnOpts?.interruptedPivot),
        historyHasImage,
      });
      if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
      if (obsRes.frameHash) lastFedFrameHash = obsRes.frameHash;
      if (obsRes.frontmostApp) lastFedFrontmostApp = obsRes.frontmostApp;
      // If local System One already detected an unrelated topic switch (`new_task`), drop stale
      // historical screen frames before appending the fresh turn frame to save 3K–15K input tokens.
      const settledProfile = turnProfileBox.current;
      if (settledProfile?.source === "local_qwen3" && settledProfile.taskRouting === "new_task") {
        for (let idx = 0; idx < liveConversation.length; idx++) {
          const prevMsg = liveConversation[idx];
          if (prevMsg.role !== "assistant" && prevMsg.images && prevMsg.images.length > 0) {
            liveConversation[idx] = { ...prevMsg, images: undefined };
          }
        }
      }
      liveConversation.push(obsRes.msg);
      lastPushedUserMsgRef = obsRes.msg;
      pruneOldScreenImages();

      const maxSteps = Math.max(DEFAULT_LONG_TASK_TURN_CAP, settings().maxSteps || 20);
      let completedCleanly = false;
      // Adaptive thinking level: stay `"minimal"` by default for ultra-low live latency,
      // and only nudge up to `"low"` on complex requests when user's configured level permits it.
      const configuredThinking = creds.thinkingLevel ?? "low";
      const liveThinkingLevel: "minimal" | "low" =
        turnProfileBox.current?.complexity === "complex" && configuredThinking !== "minimal"
          ? "low"
          : "minimal";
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
      liveNoChangeRecoveryActive = false;
      let cachedPromptContextVersion = workspaceContextVersion();
      if (cachedPromptContextVersion !== lastLiveToolsContextVersion) {
        lastLiveToolsContextVersion = cachedPromptContextVersion;
        tools = getToolsForMode(effectiveVision, {
          liveScreenShare: effectiveVision,
          liveVoiceMode: true,
        });
      }

      for (let step = 0; step < maxSteps; step++) {
        activeStepIndex = step;
        patchActiveLogContext({
          sessionId: callSessionId ?? traceSessionId,
          runId: callRunId,
          turnId: voiceTurnId,
          step,
        });
        if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;

        // Hot-refresh live voice Skills / MCP tools / Agent prompt when an event-driven update arrives
        const curLiveCtxVer = workspaceContextVersion();
        if (curLiveCtxVer !== cachedPromptContextVersion) {
          cachedPromptContextVersion = curLiveCtxVer;
          lastLiveToolsContextVersion = curLiveCtxVer;
          tools = getToolsForMode(effectiveVision, {
            liveScreenShare: effectiveVision,
            liveVoiceMode: true,
          });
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
              tier: "action",
              maxFrameAgeMs: 800,
              forceIncludeImage: true,
              historyHasImage: true,
            },
          );
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
          if (steerObs.frameHash) lastFedFrameHash = steerObs.frameHash;
          if (steerObs.frontmostApp) lastFedFrontmostApp = steerObs.frontmostApp;
          liveConversation.push(steerObs.msg);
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
        liveConversation = sanitizeMessageHistory(liveConversation);
        const baseSystemPrompt = cachedBaseSystemPrompt;
        const compacted = await compactConversationIfNeeded({
          preset,
          creds,
          baseSystemPrompt,
          messages: liveConversation,
          existingSummary: liveVoiceMemorySummary,
          compactedCount: liveVoiceCompactedCount,
          originalGoal: liveVoiceOriginalGoal,
          plan: liveTaskPlan(),
          signal: turnAbort.signal,
          preferLocalSummary: true,
        });
        if (compacted.usage) {
          if (callSessionId) {
            recordSessionTokenUsage(callSessionId, compacted.usage, activeModelName, {
              baseUrl: creds.baseUrl,
              defaultBaseUrl: preset.defaultBaseUrl,
              providerId: preset.id,
            });
          } else {
            pendingUsage.push({ usage: compacted.usage, model: activeModelName });
          }
        }
        if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
        liveConversation = compacted.messages;
        if (compacted.compacted) {
          liveVoiceMemorySummary = compacted.memorySummary;
          liveVoiceCompactedCount = compacted.compactedCount;
        }

        const wrapUpNote =
          step >= maxSteps - 2
            ? "[System notice: you are approaching the safety turn ceiling for this run. Finish the remaining critical step or summarize clearly what is done and what remains.]"
            : "";
        const liveSplitPrompt = buildSplitSystemPrompt(
          cachedPromptParts.staticPrefix,
          liveVoiceMemorySummary,
          {
            originalGoal: liveVoiceOriginalGoal,
            plan: liveTaskPlan(),
            extraDynamicSections: [
              ...cachedPromptParts.dynamicSections,
              wrapUpNote,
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
          // Step 0 races concurrent System One decision; on Step 1+, carry `speak_first` and
          // `visual_first` across multi-step walkthroughs/board presentations while switching
          // `act_first` back to `concurrent` so post-action verified replies stream with low TTFA.
          const curProfile = turnProfileBox.current;
          const resolvedTurnMode = curProfile?.timingMode ?? ruleTimingFallback.timingMode;
          const stepInitialTiming: SpeechTimingMode =
            step === 0
              ? resolvedTurnMode
              : resolvedTurnMode === "speak_first" || resolvedTurnMode === "visual_first"
                ? resolvedTurnMode
                : "concurrent";
          const stepTurnPaceInstruct = resolvePaceVoiceInstruct(
            curProfile?.pace ?? ruleTimingFallback.pace,
          );
          const speech = new LocalSpeechPipeline({
            turnGen: activeSharedTurnGen,
            stepIndex: step,
            contextHint: spokenText,
            initialTimingMode: stepInitialTiming,
            timingDecisionPromise:
              step === 0 && !curProfile
                ? turnProfilePromise.then((p) => ({
                    timingMode: p.timingMode,
                    pace: p.pace,
                  }))
                : undefined,
            timingWaitBudgetMs: 180,
            turnPaceInstruct: stepTurnPaceInstruct,
            deferPrematureCompletion: tools.length > 0,
            isSpeakerActive: isLocalSpeakerActive,
            enqueueSink: async (turnGen, clause, voice, instruct) => {
              // Audio arbitration: never clobber an active concurrent side-channel reply
              // answering the user's live interruption while this background step runs.
              if (step >= 1 && isSideChannelAudioActive() && activeSideTurnGen !== turnGen) {
                return false;
              }
              if (activeSideTurnGen > 0 && !isSideChannelAudioActive()) {
                activeSideTurnGen = 0;
              }
              const res = await Native.voiceTtsEnqueue(turnGen, clause, voice, instruct);
              return res?.accepted !== false;
            },
            onDisplayText: (display) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              if (!streamingAssistantId) {
                streamingAssistantId = appendTimeline({ kind: "assistant", title: display });
              } else {
                updateTimelineTitle(streamingAssistantId, display);
              }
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
          return { speech, getStreamingId: () => streamingAssistantId };
        };

        let { speech, getStreamingId } = createStepSpeech();
        activeSpeech = speech;

        let response;
        const liveLlmStartedAt = Date.now();
        let liveLlmFirstDeltaAt = 0;
        let liveLlmCompacted = false;

        // Skydive-style Streaming ActionQueue in Realtime Voice Mode:
        // Active on fast `act_first` / `concurrent` steps when no spoken narration is blocking
        // tool execution — overlaps LLM SSE streaming with 120Hz cursor glides & clicks!
        let voiceStreamRanGui = false;
        let voiceStreamExecutedGuiCount = 0;
        let voiceStreamLastGuiName: string | undefined;
        let voiceStreamLastGuiArgs: Record<string, unknown> | undefined;
        let voiceStreamLastGuiHitRole: string | undefined;
        let voiceStreamFrontmostChanged = false;
        const voiceStreamFrontmostBefore = lastFrontmostApp;
        let voiceStreamSawReadOnly = false;
        const voiceActionQueue = new StreamingActionQueue<ToolExecOutcome>({
          guard: voiceInputGuard,
          signal: stepAbort.signal,
          canStreamExecute: (tc) => {
            if (voiceStreamSawReadOnly) return false;
            if (isConcurrentSafeTool(tc.name)) {
              voiceStreamSawReadOnly = true;
              return false;
            }
            if (tc.name === "end_voice_session") return false;
            if (assessToolRisk(tc.name, tc.arguments).requiresConfirmation) return false;
            const curTiming = speech.getEffectiveTimingMode();
            if (curTiming === "speak_first" || curTiming === "visual_first") return false;
            if (LIVE_VISUAL_COMPANION_TOOLS.has(tc.name) || isVisualTeardownToolCall(tc.name, tc.arguments)) {
              return false;
            }
            if (isAsrTranscribingOrQueued() || liveTurnSteers.length > 0) return false;
            if (speech.hasEnqueuedSpeech() || isLocalSpeechBusy()) return false;
            return true;
          },
          shouldDefer: (tc) =>
            shouldDeferGuiBatchTool(voiceStreamRanGui, tc.name, {
              executedGuiCount: voiceStreamExecutedGuiCount,
              lastToolName: voiceStreamLastGuiName,
              lastToolArgs: voiceStreamLastGuiArgs,
              lastHitRole: voiceStreamLastGuiHitRole,
              frontmostChanged: voiceStreamFrontmostChanged,
              nextToolArgs: tc.arguments,
              sameTargetClick: isSameTargetMouseClick(voiceStreamLastGuiName, voiceStreamLastGuiArgs, tc.name, tc.arguments),
            }),
          executor: async (tc) => {
            isExecutingTools = true;
            turnHasSpokenOrActed = true;
            realtimeActionRunning.set(true);
            if (isSubstantiveActionTool(tc.name)) {
              ensureVoiceTrajectory();
            }
            const out = await executeTool(tc.name, tc.arguments, turnAbort.signal);
            if (out.ok && LIVE_GUI_MUTATION_TOOLS.has(tc.name)) {
              voiceStreamRanGui = true;
              voiceStreamExecutedGuiCount += 1;
              voiceStreamLastGuiName = tc.name;
              voiceStreamLastGuiArgs = tc.arguments;
              voiceStreamLastGuiHitRole = out.guiTrace?.hitRole;
              if (
                out.guiTrace?.windowApp &&
                voiceStreamFrontmostBefore &&
                out.guiTrace.windowApp !== voiceStreamFrontmostBefore
              ) {
                voiceStreamFrontmostChanged = true;
              }
            }
            return out;
          },
        });

        try {
          response = await callModel({
            preset,
            creds,
            systemPrompt: liveSplitPrompt.staticPrefix,
            systemPromptDynamic: liveSplitPrompt.dynamicTail,
            messages: liveConversation,
            tools,
            thinkingLevelOverride: liveThinkingLevel,
            signal: stepAbort.signal,
            onTextDelta: (delta) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              if (slowThinkHintTimer) {
                clearTimeout(slowThinkHintTimer);
                slowThinkHintTimer = null;
              }
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              speech.pushDelta(delta);
            },
            onToolCallStart: (toolName) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              if (slowThinkHintTimer) {
                clearTimeout(slowThinkHintTimer);
                slowThinkHintTimer = null;
              }
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              speech.markToolCallStarted(toolName);
              const label = friendlyToolStatus(toolName);
              realtimeLiveStatus.set(label);
              setCursorStatus(label, undefined, "spinner", undefined, {
                keepDetached: turnUsedSpatialMouse,
              });
            },
            onToolCallReady: (tc) => {
              if (stepAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
              if (slowThinkHintTimer) {
                clearTimeout(slowThinkHintTimer);
                slowThinkHintTimer = null;
              }
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              voiceActionQueue.enqueueFromStream(tc);
            },
          });
        } catch (callErr) {
          voiceActionQueue.haltPending("cancelled");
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
              messages: liveConversation,
              existingSummary: liveVoiceMemorySummary,
              compactedCount: liveVoiceCompactedCount,
              originalGoal: liveVoiceOriginalGoal,
              plan: liveTaskPlan(),
              signal: stepAbort.signal,
              force: true,
              compactionTimeoutMs: 7_000,
            });
            if (forced.usage) {
              if (callSessionId) {
                recordSessionTokenUsage(callSessionId, forced.usage, activeModelName, {
                  baseUrl: creds.baseUrl,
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
            liveConversation = forced.messages;
            liveVoiceMemorySummary = forced.memorySummary;
            liveVoiceCompactedCount = forced.compactedCount;
            syncLiveCursorState("thinking", {
              label: buildPlanProgressLabel("思考中…"),
              keepDetached: turnUsedSpatialMouse,
            });
            const retryBundle = createStepSpeech();
            speech = retryBundle.speech;
            getStreamingId = retryBundle.getStreamingId;
            activeSpeech = speech;
            const retryVoiceSplit = buildSplitSystemPrompt(
              cachedPromptParts.staticPrefix,
              liveVoiceMemorySummary,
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
              messages: liveConversation,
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
          if (slowThinkHintTimer) {
            clearTimeout(slowThinkHintTimer);
            slowThinkHintTimer = null;
          }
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
              baseUrl: creds.baseUrl,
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

        liveConversation.push({
          role: "assistant",
          text: cleanReply || response.text,
          toolCalls: hasToolCalls ? response.toolCalls : undefined,
        });

        if (!hasToolCalls) {
          // If the user steered while the final reply was streaming, keep the turn alive to handle it!
          if (liveTurnSteers.length > 0 && step < maxSteps - 1) {
            continue;
          }
          // Auto-continue if the multi-step plan still has unfinished steps and the model didn't ask a question
          const autoCont = shouldAutoContinueUnfinishedPlan(
            liveTaskPlan(),
            cleanReply,
            autoContinueCount,
          );
          if (autoCont.shouldContinue && step < maxSteps - 1) {
            autoContinueCount += 1;
            liveConversation.push({
              role: "user",
              text: `[System: your task plan still has unfinished steps (${autoCont.remainingTitles.slice(0, 4).join("、")}). Continue executing the next step directly via tools unless you genuinely need user input, or mark finished steps done via update_plan.]`,
            });
            continue;
          }
          if (liveTaskPlan().some((st) => st.status === "in_progress")) {
            liveTaskPlan.update((prev) =>
              prev.map((st) => (st.status === "in_progress" ? { ...st, status: "done" } : st)),
            );
          }
          completedCleanly = true;
          break;
        }

        // Four-state speech-action & visual synchronization (`speak_first` / `visual_first` /
        // `concurrent` / `act_first`) via `decidePreToolSpeechGate`:
        const hasGuiMutationTool = response.toolCalls.some((tc) =>
          LIVE_GUI_MUTATION_TOOLS.has(tc.name),
        );
        const effectiveTimingMode = speech.getEffectiveTimingMode();
        const priorOrCurrentSpeechActive = speech.hasEnqueuedSpeech() || isLocalSpeechBusy();
        const preToolGate = decidePreToolSpeechGate({
          timingMode: effectiveTimingMode,
          toolCalls: response.toolCalls,
          hasEnqueuedSpeechInThisStep: speech.hasEnqueuedSpeech(),
          hasHeldVisualSpeechInThisStep: speech.hasHeldVisualSpeech(),
          priorOrCurrentSpeechBusy: priorOrCurrentSpeechActive,
        });
        if (
          preToolGate !== "none" &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId
        ) {
          if (preToolGate === "wait_idle") {
            await waitForLocalSpeechIdle(15_000, turnAbort.signal, { minGraceMs: 220 });
          } else if (preToolGate === "wait_audio_start_or_backlog") {
            if (!isLocalSpeakerActive()) {
              await speech.waitForAudioStart(240, turnAbort.signal);
            } else {
              await waitForLocalSpeechBacklogBelow(1200, 2600, 4500, turnAbort.signal);
            }
          }
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) return;
        }

        // Lightweight Pre-Action ASR Commit Gate: ONLY pause briefly (<= 280ms) when an ASR chunk
        // from a just-finished user utterance is actively in flight (in case they just said "stop!"
        // or corrected the target), NEVER blocking desktop actions while the user chats casually.
        if (
          hasGuiMutationTool &&
          isAsrTranscribingOrQueued() &&
          !turnAbort.signal.aborted &&
          activeTurnRunId === myTurnRunId
        ) {
          const gateDeadline = Date.now() + 280;
          while (
            Date.now() < gateDeadline &&
            isAsrTranscribingOrQueued() &&
            !turnAbort.signal.aborted &&
            activeTurnRunId === myTurnRunId &&
            liveTurnSteers.length === 0
          ) {
            await sleepAbortable(30, turnAbort.signal);
          }
          if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
            pushMissingToolPlaceholders(response.toolCalls, {
              cancelled: true,
              note: "User interrupted before GUI action committed.",
            });
            return;
          }
          if (liveTurnSteers.length > 0) {
            pushMissingToolPlaceholders(response.toolCalls, {
              skipped: true,
              note: "User gave a live correction right before click; skipped obsolete action to adapt immediately.",
            });
            continue;
          }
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
        let voiceExecutedGuiCount = 0;
        let voiceLastGuiToolName: string | undefined;
        let voiceLastGuiToolArgs: Record<string, unknown> | undefined;
        let voiceLastGuiHitRole: string | undefined;
        let voiceBatchFrontmostChanged = false;
        let batchGuiTrace: GuiActionTraceMeta | null = null;
        let batchGuiOk = true;
        const frontmostBeforeBatch = lastFrontmostApp;

        const voiceToolGroups = partitionToolCallBatch(response.toolCalls);
        let voiceProcessed = 0;

        for (const group of voiceToolGroups) {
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
                  liveConversation.push({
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
                liveConversation.push({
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

          // Fast/Slow Dual-Loop GUI guard: chains deterministic input/scroll/nav/same-target
          // micro-sequences smoothly while verifying toggles, different clicks, sweeps, and launches!
          if (
            !voiceStreamedPromise &&
            shouldDeferGuiBatchTool(ranGuiMutation, tc.name, {
              executedGuiCount: voiceExecutedGuiCount,
              lastToolName: voiceLastGuiToolName,
              lastToolArgs: voiceLastGuiToolArgs,
              lastHitRole: voiceLastGuiHitRole,
              frontmostChanged: voiceBatchFrontmostChanged,
              nextToolArgs: tc.arguments,
              sameTargetClick: isSameTargetMouseClick(voiceLastGuiToolName, voiceLastGuiToolArgs, tc.name, tc.arguments),
            })
          ) {
            pushMissingToolPlaceholders(response.toolCalls.slice(i), SINGLE_STEP_DEFER_PAYLOAD);
            break;
          }
          if (!tc.name || tc.parseError) {
            liveConversation.push({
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
              if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return;
              }
              voiceReadyToStartMs = settled.timing.readyToStartMs;
              voiceExecutionMs = settled.timing.executionMs;
              if (settled.status === "deferred") {
                pushMissingToolPlaceholders(response.toolCalls.slice(i), SINGLE_STEP_DEFER_PAYLOAD);
                break;
              }
              if (settled.status === "stale") {
                if (settled.staleReason === "human_takeover") {
                  throw new Error("__HUMAN_TAKEOVER__");
                }
                pushMissingToolPlaceholders(response.toolCalls.slice(i), {
                  ...STALE_INPUT_NACK_PAYLOAD,
                  detail: settled.staleReason,
                });
                break;
              }
              if (settled.status === "cancelled") {
                pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return;
              }
              if (settled.status === "error") {
                throw settled.error ?? new Error("Streamed voice tool failed");
              }
              outcome = settled.value!;
            } else {
              // Inter-tool speech beat gate: whenever an earlier visual tool in THIS batch already
              // started speaking, wait for that beat to finish cleanly before drawing the next
              // annotation, updating/hiding the board, or (in speak_first/visual_first) acting!
              if (
                spokeToolTextInBatch &&
                (LIVE_VISUAL_COMPANION_TOOLS.has(tc.name) ||
                  isVisualTeardownToolCall(tc.name, tc.arguments) ||
                  ((effectiveTimingMode === "speak_first" || effectiveTimingMode === "visual_first") &&
                    LIVE_SPEAK_FIRST_GATED_TOOLS.has(tc.name)))
              ) {
                await waitForLocalSpeechIdle(15_000, turnAbort.signal, { minGraceMs: 220 });
                if (turnAbort.signal.aborted || activeTurnRunId !== myTurnRunId) {
                  pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                  return;
                }
              }
              if (isSubstantiveActionTool(tc.name)) {
                ensureVoiceTrajectory();
              }
              const tVoiceExec0 = Date.now();
              outcome = await executeTool(tc.name, tc.arguments, turnAbort.signal);
              voiceExecutionMs = Math.max(0, Date.now() - tVoiceExec0);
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
              voiceExecutedGuiCount += 1;
              voiceLastGuiToolName = tc.name;
              voiceLastGuiToolArgs = tc.arguments;
              voiceLastGuiHitRole = outcome.guiTrace?.hitRole;
              if (
                outcome.guiTrace?.windowApp &&
                frontmostBeforeBatch &&
                outcome.guiTrace.windowApp !== frontmostBeforeBatch
              ) {
                voiceBatchFrontmostChanged = true;
              }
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
            // Post-visual natural speech handoff ("画完/展示完再自然衔接说话"):
            // If `board_present` is immediately followed by `board_annotate` in the SAME batch,
            // wait until `board_annotate` also finishes drawing before releasing the held narration!
            const nextToolInBatch = response.toolCalls[i + 1];
            const deferHeldSpeechForPairedBoardAnnotate =
              tc.name === "board_present" && nextToolInBatch?.name === "board_annotate";
            if (
              outcome.ok &&
              LIVE_VISUAL_COMPANION_TOOLS.has(tc.name) &&
              !deferHeldSpeechForPairedBoardAnnotate
            ) {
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

            // Anti-stuck self-healing parity with runLoop
            const sig = `${tc.name}:${JSON.stringify(tc.arguments)}`;
            let finalContent = outcome.content;
            if (!outcome.ok) {
              if (sig === lastFailedSig) {
                repeatFailCount += 1;
              } else {
                lastFailedSig = sig;
                repeatFailCount = 1;
              }
              if (repeatFailCount >= 3) {
                finalContent +=
                  "\n[System hint: this exact tool call failed 3 times consecutively; switch to a different approach or ask the user.]";
                repeatFailCount = 0;
              }
              lastActionSig = "";
              repeatSameActionCount = 0;
            } else {
              lastFailedSig = "";
              repeatFailCount = 0;
              if (tc.name !== "mouse_scroll" && tc.name !== "wait" && sig === lastActionSig) {
                repeatSameActionCount += 1;
              } else {
                lastActionSig = sig;
                repeatSameActionCount = 1;
              }
              if (repeatSameActionCount >= 4) {
                finalContent +=
                  "\n[System hint: you repeated this exact tool call 4 times in a row. Check the live shared screen and switch strategy if stuck.]";
                repeatSameActionCount = 0;
              }
            }

            liveConversation.push({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name,
              content: finalContent,
              images: outcome.images,
            });
            pruneOldScreenImages();
          } catch (err) {
            if (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") {
              turnUsedSpatialMouse = false;
              clearCursorActivity("fg_task");
              releaseSpatialCursorDwell({ force: true });
              appendTimeline({
                kind: "system",
                title: "检测到人工移动鼠标，已跳过本次点击",
                ok: true,
              });
              pushMissingToolPlaceholders(response.toolCalls.slice(i), {
                paused: true,
                note: "User moved the physical mouse; pause desktop clicks and ask user if they want to continue.",
              });
              break;
            }
            const errMsg = err instanceof Error ? err.message : String(err);
            appendTimeline({
              kind: "tool",
              title: `${tc.name} 失败`,
              detail: errMsg,
              ok: false,
            });
            liveConversation.push({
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
          setCursorStatus("确认画面变化…", undefined, "spinner", undefined, {
            keepDetached: turnUsedSpatialMouse,
          });
          const freshFrame = await grabLiveSharedScreenFrame({
            tier: "action",
            requireFreshAfterAction: true,
            freshWaitBudgetMs: ranAppLaunchTool ? 520 : 220,
          });
          if (freshFrame?.frameHash) lastFedFrameHash = freshFrame.frameHash;
          if (freshFrame?.frontmostApp) lastFedFrontmostApp = freshFrame.frontmostApp;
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
            liveConversation.length > 0
          ) {
            const frontmostChanged =
              Boolean(freshFrame.frontmostApp) &&
              Boolean(frontmostBeforeBatch) &&
              freshFrame.frontmostApp !== frontmostBeforeBatch;
            const effectivelyChanged =
              freshFrame.screenChanged || freshFrame.roiChanged || frontmostChanged;
            voiceInputGuard.annotateLatestScreenChange(effectivelyChanged);
            liveNoChangeRecoveryActive = !effectivelyChanged;
            let noChangeHint = "";
            if (!effectivelyChanged) {
              const clickPt = batchGuiTrace?.resolvedCoords;
              const isNearbyRepeat =
                Boolean(clickPt && lastUnchangedClickPt) &&
                Math.hypot(
                  clickPt![0] - lastUnchangedClickPt!.x,
                  clickPt![1] - lastUnchangedClickPt!.y,
                ) <= 36;
              consecutiveNoChangeCount += 1;
              if (clickPt) {
                lastUnchangedClickPt = { x: clickPt[0], y: clickPt[1] };
              }
              if (consecutiveNoChangeCount >= 2 || isNearbyRepeat) {
                noChangeHint =
                  "\n[System diagnostic: screen & local target region did NOT change after repeated/nearby action. Stop clicking nearby blindly—call `get_ui_tree` for exact logical `(cx, cy)` & control states, verify whether the desired state is already active, or switch to a keyboard shortcut.]";
              } else {
                noChangeHint =
                  "\n[Note: screenChanged=false after this action—inspect carefully whether the click missed, the control is already in the target state, or `get_ui_tree` is needed.]";
              }
            } else {
              consecutiveNoChangeCount = 0;
              lastUnchangedClickPt = null;
            }

            const lastIdx = liveConversation.length - 1;
            const lastMsg = liveConversation[lastIdx];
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
              liveConversation[lastIdx] = {
                ...lastMsg,
                content: `${lastMsg.content}\n[Live shared screen updated (post-action verified) — inspect actual UI & toggle icons (e.g. play ▶ vs pause ⏸) before deciding the next step: ${freshFrame.metaLine}]\n${voiceRuntimeNote}${noChangeHint}`,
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
          liveConversation.length > 0
        ) {
          const lastIdx = liveConversation.length - 1;
          const lastMsg = liveConversation[lastIdx];
          const batchAlreadyHasImage =
            lastMsg?.role === "tool" && Array.isArray(lastMsg.images) && lastMsg.images.length > 0;
          if (lastMsg && lastMsg.role === "tool" && !batchAlreadyHasImage) {
            const deltaFrame = await grabLiveSharedScreenFrame({
              tier: "action",
              maxFrameAgeMs: ranHoverTool ? undefined : 800,
              requireFreshAfterAction: ranHoverTool,
              freshWaitBudgetMs: ranHoverTool ? 180 : undefined,
              prevFrameHash: ranHoverTool ? undefined : (lastFedFrameHash ?? undefined),
              skipIfUnchanged: !ranHoverTool,
            });
            if (
              deltaFrame &&
              !deltaFrame.unchanged &&
              deltaFrame.images.length > 0 &&
              !turnAbort.signal.aborted &&
              activeTurnRunId === myTurnRunId
            ) {
              if (deltaFrame.frameHash) lastFedFrameHash = deltaFrame.frameHash;
              if (deltaFrame.frontmostApp) lastFedFrontmostApp = deltaFrame.frontmostApp;
              liveConversation[lastIdx] = {
                ...lastMsg,
                content: `${lastMsg.content}\n[Live real-time screen updated (${ranHoverTool ? "post-hover verified" : "visual change detected"}): ${deltaFrame.metaLine}]`,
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

      if (!completedCleanly && !turnAbort.signal.aborted && activeTurnRunId === myTurnRunId) {
        const capNote = "这个任务步骤比较多，我已经先推进到这里了，你直接说「继续」我就接着往下做。";
        appendTimeline({ kind: "system", title: "已达单次长任务安全轮次上限", detail: capNote, ok: true });
        enqueueLiveSystemVoice(capNote);
      }
    } catch (err) {
      if (!turnAbort.signal.aborted && !sessionAbort.signal.aborted && activeTurnRunId === myTurnRunId) {
        const msg = formatFriendlyError(err);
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
        appendTimeline({ kind: "system", title: "语音回复出错", detail: msg, ok: false });
        voiceNotice.set({ ok: false, text: msg });
        flashCursorStatus("语音回复出错");
      }
    } finally {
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
        activeSpeech = null;
        isTurnBusy = false;
        isExecutingTools = false;
        activeStepIndex = 0;
        realtimeActionRunning.set(false);
        clearCursorActivity("fg_task");
        clearCursorActivitiesByPrefix("tool:");
        if (realtimeLiveActive()) {
          if (realtimeLiveMuted()) {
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
      liveConversation = sanitizeMessageHistory(liveConversation);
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
      liveConversation = annotateInterruptedAssistantHistory(liveConversation, partial);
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

          // Fast 0-token local System One semantic approval (~35ms) before falling back to cloud LLM
          const localGuard = await decideActionGuardVoiceReply({
            spokenReply: spokenText,
            guardTitle: guard.title,
            guardDetail: guard.detail,
            timeoutMs: 180,
          });
          if (sideAbort.signal.aborted || sideReplySeq !== mySideId) return;
          if (localGuard && (localGuard.decision === "approve" || localGuard.decision === "reject")) {
            const approved = localGuard.decision === "approve";
            applyGuardDecision(approved ? "guard_approve" : "guard_reject");
            const ack = approved ? "好，这就执行。" : "好的，已经取消这步操作。";
            guardSpeech.pushDelta(ack);
            await guardSpeech.finish(false);
            return;
          }

          await callModel({
            preset,
            creds,
            systemPrompt: guardPrompt,
            messages: [{ role: "user", text: spokenText }],
            tools: [],
            thinkingLevelOverride: "minimal",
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
          liveConversation = [];
          liveVoiceMemorySummary = "";
          liveVoiceCompactedCount = 0;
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
        // Cancel any in-flight native drag/scroll/wait immediately so the new steering instruction
        // takes effect on the very next frame without waiting for stale actions to finish.
        void Native.cancelActiveExecution().catch(() => undefined);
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

    // When a background/multi-step task is running and local Qwen3-0.6B System One is ready,
    // semantically disambiguate nuanced mid-task interruptions (`steer` / `pivot` / `normal_interrupt`)
    // within <= 180ms; unambiguous fast paths (`cancel`, `soft_reset`, `action_guard_semantic`, `new_turn`)
    // dispatch synchronously with 0ms added latency.
    if (
      interruptCtx.hasActiveTask &&
      isSystemOneReady() &&
      (initialIntent === "steer" ||
        initialIntent === "pivot" ||
        initialIntent === "normal_interrupt")
    ) {
      const currentPlanTitle = liveTaskPlan().find((st) => st.status === "in_progress")?.title;
      void decideLiveInterruption({
        text: cleanPrompt,
        ctx: interruptCtx,
        activeGoal: liveVoiceOriginalGoal,
        currentStepHint: currentPlanTitle,
        timeoutMs: 180,
      })
        .then((res) => dispatchResolvedIntent(res.kind))
        .catch(() => dispatchResolvedIntent(initialIntent));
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
            void grabLiveSharedScreenFrame({ tier: "chat", maxFrameAgeMs: 1500 }).catch(
              () => undefined,
            );
          }
        },
        onBargeIn: () => {
          // Immediately silence outgoing TTS (both foreground & side-channel) in ANY state,
          // accurately capturing the interrupted spoken excerpt even after LLM streaming finished,
          // WITHOUT destructively aborting an ongoing multi-step task before ASR classifies intent!
          const partial = estimateInterruptedExcerpt();
          if (partial) {
            lastInterruptedAssistantSnippet = partial;
            liveConversation = annotateInterruptedAssistantHistory(liveConversation, partial);
          }
          lastSpokenTurnState = null;
          cancelSideChannelReply();
          activeSpeech?.cancel();
          activeSpeech = null;
          activeSharedTurnGen = nextLocalTurnGen();
        },
        onUserUtterance: handleIncomingUserInput,
        onSystemNote: (title, detail, ok) => {
          appendTimeline({ kind: "system", title, detail, ok });
          if (ok === false) {
            voiceNotice.set({ ok: false, text: detail || title });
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
          cancelSideChannelReply();
          if (!sessionAbort.signal.aborted) {
            sessionAbort.abort("session_stopped");
          }
          activeTurnRunId = ++turnRunSeq;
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

export async function stopRealtimeLiveCall(): Promise<void> {
  if (activeStopLiveCallPromise) {
    await activeStopLiveCallPromise;
    return;
  }
  const stopPromise = (async () => {
    const wasActive = realtimeLiveActive() || realtimeLiveConnecting();
    realtimeActionRunning.set(false);
    await stopLocalLiveSession();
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
    if (wasActive) {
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
  resetLiveSessionMemory({ clearVisualCache: true });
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
    resetLiveSessionMemory({ clearVisualCache: true });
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
      liveOriginalGoal = appendSessionPrompt(liveOriginalGoal || session.prompt, trimmed);
      updateAgent(session.id, (prev) => ({
        ...prev,
        prompt: appendSessionPrompt(prev.prompt, trimmed),
        updatedAt: Date.now(),
      }));
    } else {
      resetLiveSessionMemory({ clearVisualCache: true });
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

  if (!creds.apiKey.trim() && preset.id !== "custom") {
    if (runId === activeRunId) {
      agentStatus.set("idle");
      agentStatusText.set("请先配置模型密钥");
    }
    playSfx("error");
    appendTimeline({
      kind: "system",
      title: `请先在 Agent 设置中配置 ${preset.shortName} 的 API Key`,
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

  const initialMsg = await captureObservationMessage(`User request: ${effectivePromptText}`);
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
    forceSpeakOutcome: true,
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
  liveNoChangeRecoveryActive = false;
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
  resetLiveSessionMemory({ clearVisualCache: true });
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
    resetLiveSessionMemory({ clearVisualCache: true });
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
      resetLiveSessionMemory({ clearVisualCache: true });
      liveTimeline.set([]);
      activeReplayStepIndex.set(-1);
      completedReplaySteps.set(0);
      replayStage.set("idle");
      agentStatus.set("idle");
      agentStatusText.set("就绪");
    }
  }
}
