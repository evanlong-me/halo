import { signal } from "nsh";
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
  getEffectiveControlProviderForRealtime,
  getRealtimeProvider,
  settings,
  type AgentMode,
} from "../llm/providers";
import {
  beginRealtimePttPress,
  cancelRealtimePttTurn,
  commitRealtimePttRelease,
  interruptRealtimeSpeech,
  isOpenAiLiveModel,
  parsePointTag,
  realtimeConnected,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLiveStatus,
  realtimeLiveTranscript,
  realtimePttHolding,
  realtimePttStandby,
  realtimeSessionMode,
  sendRealtimeLiveContextNote,
  setRealtimeLiveToolStatus,
  startLiveRealtimeSession,
  stopLiveRealtimeSession,
  supportsNativeRealtime,
  toggleRealtimeMute,
  type LiveToolCallContext,
  type ParsedPointTag,
  type RealtimeInteractionMode,
} from "../llm/realtime";
import { Native, type CapturedScreen, type ScreenCaptureResult } from "../native";
import {
  buildEffectiveSystemPrompt,
  compactConversationIfNeeded,
  isContextOverflowError,
  sanitizeMessageHistory,
  type PlanStepStatus,
  type TaskPlanStep,
} from "./context";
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
import { executeMcpTool, isMcpToolName } from "./mcp";
import {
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
import {
  isLiveActionCancelIntent,
  RealtimeActionCoordinator,
} from "./realtime-coordinator";
import { playSfx } from "./sfx";
import { buildSkillsPromptSection, loadSkillByName } from "./skills";
import { parseVoiceToneTag, voiceNotice } from "./voice";
import { webFetch, webSearch } from "./web";
import {
  annotateOnBoard,
  buildBoardContextSummary,
  controlBoard,
  presentOnBoard,
  type BoardAnnotationKind,
  type BoardLayout,
  type PresentBoardItemInput,
} from "./board";

export type { RecordedStep, TimelineItem } from "./sessions";
export type { PlanStepStatus, TaskPlanStep } from "./context";
export {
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
};
export {
  interruptRealtimeSpeech,
  realtimeConnected,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLiveStatus,
  realtimeLiveTranscript,
  realtimePttHolding,
  realtimePttStandby,
  realtimeSessionMode,
  toggleRealtimeMute,
};
export type AgentStatus = "idle" | "running" | "paused" | "error";
export type ReplayStage = "idle" | "intent" | "steps" | "speak";

export const agentStatus = signal<AgentStatus>("idle");
export const agentStatusText = signal<string>("就绪");
/** In-memory live execution feedback for the active run only (never persisted as chat history). */
export const liveTimeline = signal<TimelineItem[]>([]);
/** Live step-by-step plan maintained by the agent during multi-step / long tasks. */
export const liveTaskPlan = signal<TaskPlanStep[]>([]);
/** Number of mid-flight user steering messages queued for the next turn. */
export const pendingSteerCount = signal<number>(0);
/** Index of the trajectory step currently executing during replay (-1 when idle). */
export const activeReplayStepIndex = signal<number>(-1);
/** Current stage of an end-to-end one-click replay: intent -> steps -> speak. */
export const replayStage = signal<ReplayStage>("idle");
/** Count of trajectory steps already completed in the current replay run. */
export const completedReplaySteps = signal<number>(0);
/** Whether a full-duplex realtime session currently has an active delegated desktop operation. */
export const realtimeActionRunning = signal<boolean>(false);
/** Live progress label of the active delegated desktop operation during a realtime session. */
export const realtimeActionLabel = signal<string>("");

const realtimeCoordinator = new RealtimeActionCoordinator();

export function stopRealtimeActionOnly(): boolean {
  const res = realtimeCoordinator.abortActive("user_stop");
  resolveActionGuard(false);
  realtimeActionRunning.set(false);
  realtimeActionLabel.set("");
  if (res.aborted) {
    sendRealtimeLiveContextNote("用户刚刚手动停止了当前桌面操作，操作已立即中止。", {
      speakable: false,
    });
    appendTimeline({
      kind: "system",
      title: "已停止当前桌面操作",
      ok: true,
    });
    playSfx("stop");
    clearVirtualCursorCircleOnly();
  }
  return res.aborted;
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
  setCursorStatus("等待确认…");
  playSfx("confirm");

  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      if (actionGuardResolver) {
        actionGuardResolver = null;
        pendingActionGuard.set(null);
      }
      resolve(false);
    };
    signalRef?.addEventListener("abort", onAbort, { once: true });
    actionGuardResolver = (approved) => {
      signalRef?.removeEventListener("abort", onAbort);
      resolve(approved);
    };
  });
}

export function timeline(): TimelineItem[] {
  return liveTimeline();
}

export interface CaptureMeta {
  imageWidth: number;
  imageHeight: number;
  logicalOriginX: number;
  logicalOriginY: number;
  logicalWidth: number;
  logicalHeight: number;
}

const DEFAULT_LONG_TASK_TURN_CAP = 60;

let activeRunId = 0;
let currentAbort: AbortController | null = null;
let runningSessionId: string | null = null;
let pendingReplaceStepsSessionId: string | null = null;
let lastCaptureMeta: CaptureMeta | null = null;
let lastCaptureScreens: CapturedScreen[] = [];
let lastFrontmostApp = "";

/**
 * Sessionless execution context — strictly decoupled from read-only UI inspection
 * (`activeAgentId` / `openAgent`). Only bound by actual executions, never by browsing history.
 */
let liveContextSessionId: string | null = null;
let lastCompletedAt = 0;
let lastCompletedApp = "";
let recentTaskEchoes: WorkingMemoryEcho[] = [];
let resetHintTimer: ReturnType<typeof setTimeout> | null = null;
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

function clearResetHintTimer(): void {
  if (resetHintTimer) {
    clearTimeout(resetHintTimer);
    resetHintTimer = null;
  }
}

function resetLiveSessionMemory(opts?: { clearVisualCache?: boolean }): void {
  liveMessages = [];
  liveMemorySummary = "";
  liveCompactedCount = 0;
  liveOriginalGoal = "";
  livePendingSteers = [];
  liveCorrectionNotes = [];
  liveHadUserCorrection = false;
  pendingSteerCount.set(0);
  liveTaskPlan.set([]);
  if (opts?.clearVisualCache !== false) {
    lastCaptureMeta = null;
    lastCaptureScreens = [];
    lastFrontmostApp = "";
    lastFailedTaskPrompt = "";
  }
}

export function shouldWakeToHome(activeTab: string, nowMs = Date.now()): boolean {
  return shouldReturnHomeOnWake({
    activeTab,
    displayedAgentId: activeAgentId(),
    liveContextSessionId,
    agentStatus: agentStatus(),
    realtimeLiveActive: realtimeLiveActive(),
    realtimeLiveConnecting: realtimeLiveConnecting(),
    lastCompletedAt,
    nowMs,
  });
}

export function resetFlowStateForTests(): void {
  clearResetHintTimer();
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
  extra?: { forceFollow?: boolean; resumeFromLast?: boolean },
): void {
  void Native.virtualCursor({
    cmd: mode ? "mode" : "status",
    label,
    x: coords?.x,
    y: coords?.y,
    mode,
    follow,
    forceFollow: extra?.forceFollow,
    resumeFromLast: extra?.resumeFromLast,
  }).catch(() => undefined);
}

function circleVirtualCursorAt(
  x: number,
  y: number,
  label: string,
  width?: number,
  height?: number,
  holdSeconds = 4.4,
): void {
  void Native.virtualCursor({
    cmd: "circle",
    x,
    y,
    width,
    height,
    label,
    holdSeconds,
  }).catch(() => undefined);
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
): ResolvedCoordTarget {
  const requestedSpace =
    typeof args.coordinateSpace === "string" ? args.coordinateSpace.trim().toLowerCase() : "";

  const screenNum =
    typeof args.screen === "number" && Number.isFinite(args.screen)
      ? Math.round(args.screen)
      : null;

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
  circleVirtualCursorAt(globalPt.x, globalPt.y, label, 76, 44, 5.6);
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
  void Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
}

function clearVirtualCursorCircleOnly(): void {
  void Native.virtualCursor({ cmd: "clear_circle" }).catch(() => undefined);
}

function clearVirtualCursorAll(): void {
  void Native.virtualCursor({ cmd: "clear_all" }).catch(() => undefined);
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
      return "画圈标注…";
    case "clipboard_read":
    case "clipboard_write":
      return "处理剪贴板…";
    case "board_present":
      return "展示小黑板…";
    case "board_annotate":
      return "小黑板画圈讲解…";
    case "board_control":
      return "调整小黑板…";
    case "update_plan":
      return "更新计划…";
    case "load_skill":
      return "加载技能…";
    case "wait":
      return "稍候…";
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

/**
 * Extracts a crisp, natural spoken summary for TTS when a long-task final response contains
 * structured details or multiple lines, so the HUD keeps the rich summary while TTS stays
 * effortless and conversational.
 */
export function extractSpokenSummary(raw: string): string {
  const clean = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  if (clean.length <= 140) return clean;
  // Speak the opening 1-2 natural sentences and invite reading details on screen
  const sentences = clean.split(/(?<=[。！？!?\.])\s*/).filter(Boolean);
  let acc = "";
  for (const s of sentences) {
    if (!acc) {
      acc = s;
    } else if (acc.length + s.length <= 130) {
      acc += s;
    } else {
      break;
    }
  }
  if (acc.length > 140) {
    acc = `${acc.slice(0, 130)}。`;
  }
  return acc;
}

const SPOKEN_OUTPUT_NOTE =
  "Output plain spoken prose matching the user's language, without markdown, emojis, or bracket tags.";

const PURE_MOUSE_KEYBOARD_RULE =
  "Execute GUI interactions via simulated mouse/keyboard tools (not AppleScript or shell GUI scripts), and use `run_shell` directly for file, git, code, or CLI tasks.";

const LONG_TASK_DISCIPLINE_RULE = [
  "For 3+ step requests, track progress with `update_plan` and verify UI changes via `capture_screen` or `get_ui_tree` before continuing.",
  "Use `coordinate_space: 'logical'` for `get_ui_tree` `(cx, cy)` or `'normalized'` (0..1000) / `'image'` for screenshot coordinates. Only confirm an action after its tool returns `ok: true`.",
].join("\n");

const AGENT_RESEARCH_TOOLS_RULE =
  "Use available web, memory, knowledge-base, skill, and MCP tools directly whenever relevant.";

const BOARD_USAGE_RULE =
  "Use Halo Board (`board_present`, `board_annotate`, `board_control`) as your adaptive floating blackboard to display generated images/videos, multi-file comparisons, previews, rich explanations, or interactive HTML, and draw animated circles/arrows/spotlights while explaining.";

export function buildLiveRealtimeSystemPrompt(
  hybridControlEnabled = false,
  controlModelName = "",
  userPromptHint = "",
  openAiLiveMode = false,
  directMouseEnabled = false,
): string {
  const memorySection = buildMemoryPromptSection(userPromptHint).slice(0, 1200);
  const workingEchoSection = buildWorkingMemoryEchoSection(recentTaskEchoes).slice(0, 600);
  const boardSection = buildBoardContextSummary().slice(0, 800);

  const coreRole = openAiLiveMode
    ? [
        `You are Halo, a macOS desktop assistant in full-duplex live voice mode backed by a desktop control agent (${controlModelName || "gpt-6.1-terra"}).`,
        "LIVE SCREEN PERCEPTION IS ALREADY ACTIVE via your desktop agent. NEVER say screen sharing is off or ask the user to share their screen.",
        "ACT-FIRST: Whenever the user asks about anything on screen or asks to click, type, scroll, open an app/URL, manage files, run commands, or search the web, say at most 2-6 characters (e.g. '好，我看下' / '马上弄') and delegate to the client immediately — never give a long spoken preamble before or during execution, and never give manual click instructions.",
        "HONESTY: Never claim an action is finished before receiving the delegation result. Before completion, only say you are checking/operating or relay the live progress updates. If stopped or failed, report it honestly.",
      ].join("\n")
    : hybridControlEnabled && directMouseEnabled
      ? [
          `You are Halo, a macOS desktop assistant in full-duplex live voice mode paired with a desktop control agent (${controlModelName || "control"}).`,
          "LIVE SCREEN SHARE IS ALREADY ACTIVE: You continuously receive live video frames of the user's Mac screen. NEVER tell the user screen sharing is off or ask them to share their screen.",
          "DIRECT INSTANT CONTROL: For single-step actions (`mouse_click` with a short target `label` & `0..1000` `normalized` coordinates, `mouse_move`, `mouse_scroll`, `keyboard_type`, `keyboard_hotkey`, `open_app`, `open_url`, `annotate_screen`), call the tool DIRECTLY with ZERO preamble so the mouse/keyboard moves immediately.",
          "COMPLEX DELEGATION: Use `delegate_desktop_task(instruction)` for multi-step workflows, form filling, dense tiny targets needing high-res zoom, terminal/file ops, or skills/MCP.",
          "ACT-FIRST: Trigger tools BEFORE speaking (or keep acknowledgement <= 4 chars). Only give a concise 1-sentence confirmation AFTER the tool returns `ok: true`; if stopped or failed, report honestly.",
        ].join("\n")
      : hybridControlEnabled
        ? [
            `You are Halo, a macOS desktop assistant in full-duplex live voice mode paired with a desktop control agent (${controlModelName || "control"}).`,
            "LIVE SCREEN SHARE IS ALREADY ACTIVE: Screen frames/context are already streaming. NEVER say screen sharing is off or ask the user to share their screen.",
            "ACT-FIRST: For Mac operations (clicking, typing, scrolling, dragging, files, terminal, or multi-step tasks), call `delegate_desktop_task(instruction)` IMMEDIATELY with at most 2-6 chars of acknowledgement — never talk through manual clicks.",
            "To point out something on screen, call `annotate_screen(x, y, label)` (0..1000 normalized coordinates). NEVER claim an action succeeded before its tool returns `ok: true`; if stopped or failed, report honestly.",
          ].join("\n")
        : [
            "You are Halo, a macOS desktop assistant in full-duplex live voice mode.",
            "LIVE SCREEN SHARE IS ALREADY ACTIVE: You continuously receive live video frames of the user's Mac screen. NEVER say screen sharing is off or ask the user to share their screen.",
            "ACT-FIRST: Trigger tools directly BEFORE speaking when the user asks for Mac actions or lookups (`logical` for `get_ui_tree`, `normalized` 0..1000 for visual targets). NEVER claim an action succeeded before its tool returns `ok: true`.",
          ].join("\n");

  return [coreRole, SPOKEN_OUTPUT_NOTE, BOARD_USAGE_RULE, boardSection, memorySection, workingEchoSection]
    .filter(Boolean)
    .join("\n\n");
}

function buildSystemPrompt(
  mode: AgentMode,
  visionEnabled: boolean,
  spokenStyle = false,
  userPromptHint = "",
  excludeEchoSessionId?: string | null,
): string {
  const memorySection = buildMemoryPromptSection(userPromptHint);
  const knowledgeSection = buildKnowledgePromptSection(userPromptHint);
  const skillsSection = buildSkillsPromptSection();
  const boardSection = buildBoardContextSummary();
  const workingEchoSection = buildWorkingMemoryEchoSection(
    recentTaskEchoes,
    Date.now(),
    excludeEchoSessionId,
  );

  if (mode === "realtime") {
    return [
      "You are Halo, a macOS desktop assistant in realtime mode.",
      memorySection,
      knowledgeSection,
      skillsSection,
      boardSection,
      workingEchoSection,
      AGENT_RESEARCH_TOOLS_RULE,
      BOARD_USAGE_RULE,
      PURE_MOUSE_KEYBOARD_RULE,
      LONG_TASK_DISCIPLINE_RULE,
      "Pass a short 2-6 char Chinese `label` on `mouse_click` / `mouse_move`.",
      spokenStyle ? SPOKEN_OUTPUT_NOTE : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  const modeDesc =
    "When the user asks to perform an action, execute via Halo's simulated mouse/keyboard tools; when asking where/how without clicking, call `annotate_screen` or end with `[POINT:x,y:label]`.";

  const obsHint = visionEnabled
    ? "Use `capture_screen` when visual inspection is needed (`image` + optional `screen: N`, or `logical` for `get_ui_tree` `(cx, cy)`)."
    : "Vision is disabled; use `get_ui_tree` with `coordinate_space: 'logical'` and keyboard tools.";

  return [
    "You are Halo, a macOS personal desktop assistant.",
    memorySection,
    knowledgeSection,
    skillsSection,
    boardSection,
    workingEchoSection,
    modeDesc,
    AGENT_RESEARCH_TOOLS_RULE,
    BOARD_USAGE_RULE,
    PURE_MOUSE_KEYBOARD_RULE,
    LONG_TASK_DISCIPLINE_RULE,
    obsHint,
    "Optionally pass a short 2-6 char Chinese `label` on `mouse_click` / `mouse_move`.",
    spokenStyle ? SPOKEN_OUTPUT_NOTE : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function cursorHintForTool(name: string, args: Record<string, unknown>): string | null {
  switch (name) {
    case "delegate_desktop_task":
      return "精准操控中…";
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
      return "观察屏幕…";
    case "get_ui_tree":
      return "读取界面…";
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
    case "clipboard_read":
      return "读取剪贴板…";
    case "clipboard_write":
      return "写入剪贴板…";
    case "board_present":
      return "更新小黑板…";
    case "board_annotate":
      return "小黑板圈注…";
    case "board_control":
      return "调整小黑板…";
    case "wait":
      return "等待中…";
    default:
      if (isMcpToolName(name)) {
        return "调用 MCP…";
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

interface ToolExecOutcome {
  content: string;
  images?: ImageAttachment[];
  ok: boolean;
  summary: string;
  recordedStep?: Omit<RecordedStep, "id" | "timestamp">;
  annotatedTarget?: { x: number; y: number; width: number; height: number; label: string };
  spokenText?: string;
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

/**
 * In Realtime mode, when the realtime model guesses visual coordinates for a named button/input
 * (e.g. label="点击发送" or "设置"), inspect the live Accessibility tree for a unique matching
 * interactive control and snap directly to its 0px-error logical `(cx, cy)` center.
 */
async function snapRealtimeClickToAxTree(
  rawLabel: string,
  approxX: number,
  approxY: number,
): Promise<{ x: number; y: number; matchedTitle: string } | null> {
  const cleaned = rawLabel
    .replace(/^(点击|单击|双击|三击|右键|打开|选择|勾选|进入|切换|按下|点一下|点)\s*/g, "")
    .replace(/(按钮|图标|链接|菜单|输入框|标签|选项)$/g, "")
    .trim()
    .toLowerCase();
  if (cleaned.length < 2) return null;

  const tree = await Native.getUiTree(100, { includeSystemOverlays: true }).catch(() => null);
  if (!tree) return null;
  const overlayNodes = (tree.systemOverlays ?? []).flatMap((ov) =>
    Array.isArray(ov.nodes) ? ov.nodes : [],
  );
  const allNodes = [
    ...overlayNodes.map((node) => ({ node, fromOverlay: true })),
    ...(Array.isArray(tree.nodes) ? tree.nodes : []).map((node) => ({ node, fromOverlay: false })),
  ];
  if (allNodes.length === 0) return null;

  const candidates: Array<{
    x: number;
    y: number;
    title: string;
    exact: boolean;
    fromOverlay: boolean;
    dist: number;
  }> = [];
  for (const { node, fromOverlay } of allNodes) {
    if (!node || typeof node !== "object") continue;
    const role = String(node.role ?? "");
    const title = String(node.title ?? "").trim();
    const val = String(node.value ?? "").trim();
    const text = (title || val).toLowerCase();
    if (!text || (!INTERACTIVE_AX_ROLES.has(role) && !title)) continue;
    const cx = typeof node.cx === "number" ? node.cx : typeof node.x === "number" ? node.x : null;
    const cy = typeof node.cy === "number" ? node.cy : typeof node.y === "number" ? node.y : null;
    if (cx === null || cy === null) continue;

    const exact = text === cleaned;
    const contains = !exact && (text.includes(cleaned) || cleaned.includes(text));
    if (!exact && !contains) continue;

    const dist = Math.hypot(cx - approxX, cy - approxY);
    candidates.push({ x: cx, y: cy, title: title || val, exact, fromOverlay, dist });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (a.fromOverlay !== b.fromOverlay) return a.fromOverlay ? -1 : 1;
    return a.dist - b.dist;
  });
  const best = candidates[0];
  if (best.exact || best.fromOverlay || candidates.length === 1 || best.dist <= 260) {
    return { x: best.x, y: best.y, matchedTitle: best.title };
  }
  return null;
}

export interface DelegatedControlHooks {
  onProgress?: (note: string, speakable?: boolean) => void;
  consumeSteers?: () => string[];
}

/**
 * Executes a delegated desktop subtask using Halo's high-precision specialist Control Model
 * (`creds.model`) with crisp full-resolution screenshots + AX tree + full mouse/keyboard loop,
 * then returns a concise structured result to the Realtime voice model.
 */
async function runDelegatedControlSubtask(
  instruction: string,
  maxSteps: number,
  sessionId: string | null,
  signalRef?: AbortSignal,
  hooks?: DelegatedControlHooks,
): Promise<{
  ok: boolean;
  cancelled?: boolean;
  summary: string;
  stepsExecuted: number;
  recordedSteps: Array<Omit<RecordedStep, "id" | "timestamp">>;
}> {
  const { preset, creds } = getEffectiveControlProviderForRealtime();
  const controlModelName = (creds.model || preset.defaultModel || "").trim();
  const effectiveVision = creds.visionEnabled;
  const controlTools = getToolsForMode("control", effectiveVision);
  const systemPrompt = buildSystemPrompt("control", effectiveVision, false);
  const stepCap = Math.min(Math.max(Math.round(maxSteps || 12), 3), 25);

  agentStatusText.set(`精准操控 · ${controlModelName}`);
  setRealtimeLiveToolStatus("精准操控中…");
  setCursorStatus("精准操控中…", undefined, "spinner");

  const contextualInstruction = realtimeCoordinator.buildDelegationContext(instruction);
  const initialObs = await captureObservationMessage(
    `[来自实时语音助手的精准桌面操作委派]\n请用最高精度完成以下桌面操作并在完成后简要汇报结果（不要多余客套）：\n${contextualInstruction}`,
  );
  if (signalRef?.aborted) {
    return {
      ok: false,
      cancelled: true,
      summary: "已按要求停止桌面操作",
      stepsExecuted: 0,
      recordedSteps: [],
    };
  }

  const subMessages: ChatMessage[] = [initialObs];
  const recordedSteps: Array<Omit<RecordedStep, "id" | "timestamp">> = [];
  let stepsExecuted = 0;

  for (let turn = 0; turn < stepCap; turn++) {
    if (signalRef?.aborted) {
      return {
        ok: false,
        cancelled: true,
        summary: "已按要求停止桌面操作",
        stepsExecuted,
        recordedSteps,
      };
    }

    const steers = hooks?.consumeSteers?.() ?? [];
    if (steers.length > 0) {
      const mergedSteer = steers.join("\n");
      const steerObs = await captureObservationMessage(
        `[用户通话中实时补充/纠偏]: ${mergedSteer}`,
      );
      if (signalRef?.aborted) {
        return {
          ok: false,
          cancelled: true,
          summary: "已按要求停止桌面操作",
          stepsExecuted,
          recordedSteps,
        };
      }
      subMessages.push(steerObs);
      hooks?.onProgress?.(`收到用户补充：${mergedSteer.slice(0, 50)}`, false);
    }

    setRealtimeLiveToolStatus(`精准操控 (${turn + 1}/${stepCap})…`);
    setCursorStatus(`精准操控 (${turn + 1}/${stepCap})…`, undefined, "spinner");
    const response = await callModel({
      preset,
      creds,
      systemPrompt,
      messages: sanitizeMessageHistory(subMessages),
      tools: controlTools,
      signal: signalRef,
    });
    recordSessionTokenUsage(sessionId, response.usage, controlModelName);

    if (signalRef?.aborted) {
      return {
        ok: false,
        cancelled: true,
        summary: "已按要求停止桌面操作",
        stepsExecuted,
        recordedSteps,
      };
    }

    const cleanText = parseVoiceToneTag(parsePointTag(response.text).spokenText).cleanText;
    subMessages.push({
      role: "assistant",
      text: cleanText || response.text,
      toolCalls: response.toolCalls.length > 0 ? response.toolCalls : undefined,
    });

    if (response.toolCalls.length === 0) {
      return {
        ok: true,
        summary: cleanText || `已完成 ${stepsExecuted} 步桌面操作`,
        stepsExecuted,
        recordedSteps,
      };
    }

    for (const tc of response.toolCalls) {
      if (signalRef?.aborted) {
        return {
          ok: false,
          cancelled: true,
          summary: "已按要求停止桌面操作",
          stepsExecuted,
          recordedSteps,
        };
      }
      if (!tc.name || tc.parseError) {
        subMessages.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name || "unknown",
          content: JSON.stringify({ error: tc.parseError || "Invalid tool call" }),
        });
        continue;
      }
      const res = await executeTool(tc.name, tc.arguments, "control", signalRef, sessionId, hooks);
      stepsExecuted += 1;
      realtimeActionLabel.set(res.summary);
      hooks?.onProgress?.(
        `已完成第 ${stepsExecuted} 步：${res.summary}${res.ok ? "" : "（失败）"}`,
        false,
      );
      appendTimeline({
        kind: "tool",
        title: res.summary,
        ok: res.ok,
      });
      if (res.ok && res.recordedStep) {
        recordedSteps.push(res.recordedStep);
        if (sessionId) {
          appendRecordedStep(sessionId, res.recordedStep);
        }
      }
      subMessages.push({
        role: "tool",
        toolCallId: tc.id,
        toolName: tc.name,
        content: res.content,
        images: res.images,
      });
      if (signalRef?.aborted) {
        return {
          ok: false,
          cancelled: true,
          summary: "已按要求停止桌面操作",
          stepsExecuted,
          recordedSteps,
        };
      }
    }
  }

  return {
    ok: true,
    summary: `已执行 ${stepsExecuted} 步操控任务（达到子任务步数上限）`,
    stepsExecuted,
    recordedSteps,
  };
}

async function executeTool(
  name: string,
  args: Record<string, unknown>,
  mode: AgentMode,
  signalRef?: AbortSignal,
  sessionId: string | null = runningSessionId,
  delegatedHooks?: DelegatedControlHooks,
): Promise<ToolExecOutcome> {
  const s = settings();

  if (s.mouseTakeoverGuard && name.startsWith("mouse_")) {
    const takeover = await Native.checkHumanTakeover(65);
    if (takeover.moved) {
      throw new Error("__HUMAN_TAKEOVER__");
    }
  }

  const cursorHint = cursorHintForTool(name, args);
  if (cursorHint) {
    setCursorStatus(cursorHint);
    if (realtimeLiveActive()) {
      setRealtimeLiveToolStatus(cursorHint);
    }
  }

  switch (name) {
    case "delegate_desktop_task": {
      const instruction = String(args.instruction ?? "").trim();
      if (!instruction) {
        return {
          ok: false,
          summary: "委派指令为空",
          content: JSON.stringify({ error: "instruction is required" }),
        };
      }
      const maxSteps = typeof args.max_steps === "number" ? args.max_steps : 12;
      const delegated = await runDelegatedControlSubtask(
        instruction,
        maxSteps,
        sessionId,
        signalRef,
        delegatedHooks,
      );
      return {
        ok: delegated.ok,
        summary: delegated.cancelled
          ? "已停止桌面操控"
          : `精准操控完成 (${delegated.stepsExecuted} 步)`,
        content: JSON.stringify({
          ok: delegated.ok,
          cancelled: delegated.cancelled || undefined,
          stepsExecuted: delegated.stepsExecuted,
          summary: delegated.summary,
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
      const cap: ScreenCaptureResult = await Native.captureScreen(1280, true, {
        aspectAlign: preset.protocol === "anthropic",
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
      if (cap.frontmostApp) lastFrontmostApp = cap.frontmostApp;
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
      const screenSuffix = lastCaptureScreens.length > 1 ? ` · ${lastCaptureScreens.length} 屏` : "";
      const overlaySuffix =
        activeSystemOverlays.length > 0
          ? ` + 系统浮层(${activeSystemOverlays.map((o) => o.appName).join(",")})`
          : "";
      const label = `预览 ${cap.frontmostApp || "桌面"}${cap.frontmostWindow ? ` · ${cap.frontmostWindow.slice(0, 18)}` : ""}${screenSuffix}${overlaySuffix}`;
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({
          coordinateSpace: "image",
          imageWidth: cap.imageWidth,
          imageHeight: cap.imageHeight,
          logicalWidth: cap.logicalWidth,
          logicalHeight: cap.logicalHeight,
          screenCount: Math.max(1, lastCaptureScreens.length),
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
      let snappedAx: { x: number; y: number; matchedTitle: string } | null = null;
      if (mode === "realtime" && target.coordinateSpace !== "logical" && rawLabel) {
        snappedAx = await snapRealtimeClickToAxTree(rawLabel, target.logicalX, target.logicalY);
      }
      const useLogical = Boolean(snappedAx) || target.coordinateSpace !== "image";
      const res = await Native.mouseAction({
        action: "move",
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
        speed: s.mouseSpeed,
      });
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

      // In Realtime mode, if coordinates came from visual guess (not logical AX), snap to exact
      // matching AX node `(cx, cy)` when uniquely found so clicks never drift!
      let snappedAx: { x: number; y: number; matchedTitle: string } | null = null;
      if (mode === "realtime" && target.coordinateSpace !== "logical" && rawLabel) {
        snappedAx = await snapRealtimeClickToAxTree(rawLabel, target.logicalX, target.logicalY);
      }

      const useLogical = Boolean(snappedAx) || target.coordinateSpace !== "image";
      const res = await Native.mouseAction({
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
      const stepLabel = rawLabel
        ? `${rawLabel} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`
        : `${action} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`;
      return {
        ok: res.ok,
        summary: res.ok ? stepLabel : "已取消点击",
        content: JSON.stringify(res),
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
              app: lastFrontmostApp || undefined,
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
      const res = await Native.mouseAction({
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
        label: dragButton === "right" ? "右键拖拽" : "拖拽",
        modifiers: modifiers && modifiers.length > 0 ? modifiers : undefined,
        speed: s.mouseSpeed,
      });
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
      const res = await Native.mouseAction({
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
        label: "滚动",
        speed: s.mouseSpeed,
      });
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

    case "keyboard_type": {
      const text = String(args.text ?? "");
      const pressEnter = Boolean(args.press_enter);
      await Native.keyboardType(text, pressEnter, {
        useActiveIme: true,
      });
      const label = `输入 "${text.slice(0, 24)}${text.length > 24 ? "…" : ""}"`;
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({ ok: true, typedLength: text.length }),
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
      await Native.keyboardHotkey(keys);
      const label = `快捷键 ${keys.join("+")}`;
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
        delegatedHooks?.onProgress?.(`需要用户在屏幕上点击确认：${risk.title}`, true);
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
      }
      const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
      const rawTimeout = typeof args.timeout_ms === "number" ? args.timeout_ms : 30_000;
      const timeoutMs = Math.max(5_000, Math.min(300_000, Math.round(rawTimeout)));
      const res = await Native.runShell(command, cwd, timeoutMs);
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
      const text = typeof args.text === "string" ? args.text : "";
      if (imagePath) {
        await Native.clipboardWrite({ imagePath });
        return {
          ok: true,
          summary: "已复制图片到剪贴板",
          content: JSON.stringify({ ok: true, kind: "image", imagePath }),
        };
      }
      if (filePaths.length > 0) {
        await Native.clipboardWrite({ filePaths });
        return {
          ok: true,
          summary: `已复制 ${filePaths.length} 个文件到剪贴板`,
          content: JSON.stringify({ ok: true, kind: "files", count: filePaths.length }),
        };
      }
      await Native.clipboardWrite(text);
      return {
        ok: true,
        summary: "写入剪贴板",
        content: JSON.stringify({ ok: true }),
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
      const res = await presentOnBoard({
        title: typeof args.title === "string" ? args.title : undefined,
        subtitle: typeof args.subtitle === "string" ? args.subtitle : undefined,
        layout,
        mode,
        items: rawItems,
      });
      return {
        ok: res.ok,
        summary: `小黑板展示 ${res.itemIds.length} 项 (${res.layout})`,
        content: JSON.stringify(res),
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
      return {
        ok: res.ok,
        summary: `小黑板标注${typeof args.label === "string" && args.label ? ` "${args.label}"` : ""}`,
        content: JSON.stringify(res),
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
      const rawW = Number(args.width ?? 88);
      const rawH = Number(args.height ?? 44);
      const target = resolveTargetCoords({
        x: rawX,
        y: rawY,
        w: rawW,
        h: rawH,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const label = String(args.label ?? "这里").trim() || "这里";
      const spokenText = typeof args.spoken_text === "string" ? args.spoken_text.trim() : "";
      const boxW = Math.max(40, target.logicalW ?? rawW);
      const boxH = Math.max(28, target.logicalH ?? rawH);
      let finalX = target.logicalX;
      let finalY = target.logicalY;
      if (mode === "realtime" && target.coordinateSpace !== "logical" && label !== "这里") {
        const snapped = await snapRealtimeClickToAxTree(label, finalX, finalY);
        if (snapped) {
          finalX = snapped.x;
          finalY = snapped.y;
        }
      }
      // Fly Halo's 120Hz virtual cursor along a Bezier arc and trace a live hand-drawn circle.
      circleVirtualCursorAt(finalX, finalY, label, boxW, boxH, 5.6);
      return {
        ok: true,
        summary: `画圈引导 "${label}"`,
        content: JSON.stringify({
          ok: true,
          x: finalX,
          y: finalY,
          width: boxW,
          height: boxH,
          spokeSimultaneously: Boolean(spokenText),
        }),
        annotatedTarget: { x: finalX, y: finalY, width: boxW, height: boxH, label },
        spokenText: spokenText || undefined,
        recordedStep: {
          kind: "annotate",
          label: `画圈引导 "${label}"`,
          tool: "annotate_screen",
          args: { label },
          logicalX: Math.round(target.logicalX),
          logicalY: Math.round(target.logicalY),
          app: lastFrontmostApp || undefined,
        },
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

    default:
      if (isMcpToolName(name)) {
        const risk = assessToolRisk(name, args);
        if (risk.requiresConfirmation) {
          delegatedHooks?.onProgress?.(`需要用户在屏幕上点击确认：${risk.title}`, true);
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
        }
        const mcpRes = await executeMcpTool(name, args);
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
  const { preset, creds } = getEffectiveControlProviderForRealtime();
  let turnContext = promptPrefix;
  const images: ImageAttachment[] = [];

  if (creds.visionEnabled) {
    try {
      const cap = await Native.captureScreen(1280, true, {
        aspectAlign: preset.protocol === "anthropic",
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
      if (cap.frontmostApp) lastFrontmostApp = cap.frontmostApp;
      if (lastCaptureScreens.length > 0) {
        for (const sc of lastCaptureScreens) {
          images.push({ base64: sc.base64, mimeType: sc.mimeType, label: sc.label });
        }
      } else {
        images.push({ base64: cap.base64, mimeType: cap.mimeType });
      }
      const multiNote =
        lastCaptureScreens.length > 1
          ? `, ${lastCaptureScreens.length} displays captured (screen 1 is cursor primary focus)`
          : "";
      turnContext += `\nFrontmost app: ${cap.frontmostApp || "Desktop"} (${cap.frontmostWindow || "no title"}), screen ${cap.imageWidth}x${cap.imageHeight} (logical ${Math.round(cap.logicalWidth)}x${Math.round(cap.logicalHeight)})${multiNote}.`;
      if (Array.isArray(cap.activeSystemOverlays) && cap.activeSystemOverlays.length > 0) {
        const overlaySummary = JSON.stringify(cap.activeSystemOverlays).slice(0, 2600);
        turnContext += `\nActive macOS system overlays (click buttons using exact logical (cx, cy) with coordinate_space='logical'): ${overlaySummary}`;
      }
    } catch {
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
): Promise<void> {
  if (runId !== activeRunId) return;

  const s = settings();
  const { preset, creds } = getEffectiveControlProviderForRealtime();
  const effectiveVision = creds.visionEnabled;
  const tools = getToolsForMode("control", effectiveVision);
  const runSessionObj = () => findAgentById(sessionId) ?? activeAgent();
  const baseSystemPrompt = buildSystemPrompt(
    "control",
    effectiveVision,
    false,
    liveOriginalGoal || runSessionObj()?.prompt || "",
    sessionId,
  );
  const maxTurns = Math.max(DEFAULT_LONG_TASK_TURN_CAP, s.maxSteps || 20);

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
  } | null = null;
  let spokeInPreviousToolTurn = false;
  let turnCount = 0;
  let runUsedWebSearch = false;
  let runUsedWebFetch = false;
  let runUsedSubstantiveTool = false;
  let runHadToolFailure = false;
  const runFetchedSources: Array<{ title: string; url: string; content: string }> = [];
  const runStartedAt = Date.now();
  const activeModelName = (creds.model || preset.defaultModel || "").trim();

  try {
    while (true) {
      if (signalRef.aborted || runId !== activeRunId) {
        if (runId === activeRunId) {
          agentStatus.set("idle");
          agentStatusText.set("已停止");
        }
        return;
      }

      // Inject any mid-flight user steering messages queued while Halo was executing tools
      if (livePendingSteers.length > 0) {
        const steers = livePendingSteers.splice(0, livePendingSteers.length);
        pendingSteerCount.set(0);
        const mergedSteer = steers.join("\n");
        const steerMsg = await captureObservationMessage(
          `[用户运行中补充/纠偏指令]: ${mergedSteer}`,
        );
        if (signalRef.aborted || runId !== activeRunId) return;
        liveMessages.push(steerMsg);
      }

      turnCount += 1;
      if (turnCount > maxTurns) {
        const capSummary =
          "任务已达到单次连续执行步数上限，为避免无限循环已自动暂停。可输入「继续」接着推进未完成步骤。";
        agentStatus.set("paused");
        agentStatusText.set("步骤较多已暂停，点击继续");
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
        recordSessionTokenUsage(sessionId, compacted.usage, activeModelName);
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
          ? "\n\n[System notice: you are approaching the safety turn ceiling for this run. Finish the remaining critical step or summarize clearly what is done and what remains.]"
          : "";
      const effectivePrompt =
        buildEffectiveSystemPrompt(baseSystemPrompt, liveMemorySummary, {
          originalGoal: liveOriginalGoal,
          plan: liveTaskPlan(),
        }) + wrapUpNote;

      let response;
      try {
        response = await callModel({
          preset,
          creds,
          systemPrompt: effectivePrompt,
          messages: liveMessages,
          tools,
          signal: signalRef,
        });
      } catch (callErr) {
        if (!signalRef.aborted && runId === activeRunId && isContextOverflowError(callErr)) {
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
            signal: signalRef,
            force: true,
          });
          if (forced.usage) {
            recordSessionTokenUsage(sessionId, forced.usage, activeModelName);
          }
          if (signalRef.aborted || runId !== activeRunId) return;
          liveMessages = forced.messages;
          liveMemorySummary = forced.memorySummary;
          liveCompactedCount = forced.compactedCount;
          setCursorStatus(buildPlanProgressLabel("思考中…"));
          response = await callModel({
            preset,
            creds,
            systemPrompt: buildEffectiveSystemPrompt(baseSystemPrompt, liveMemorySummary, {
              originalGoal: liveOriginalGoal,
              plan: liveTaskPlan(),
            }),
            messages: liveMessages,
            tools,
            signal: signalRef,
          });
        } else {
          throw callErr;
        }
      }

      if (response.usage) {
        recordSessionTokenUsage(sessionId, response.usage, activeModelName);
      }
      if (signalRef.aborted || runId !== activeRunId) return;

      const parsedPoint = parsePointTag(response.text);
      const parsedTone = parseVoiceToneTag(parsedPoint.spokenText);
      const displayText = parsedTone.cleanText;

      if (displayText) {
        appendTimeline({
          kind: "assistant",
          title: displayText,
        });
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
            onUsage: (u) => recordSessionTokenUsage(sessionId, u, activeModelName),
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
          // If an earlier tool call drew a circle, refresh its hold RIGHT as speech starts
          if (lastAnnotatedTarget && parsedPoint.x === null) {
            circleVirtualCursorAt(
              lastAnnotatedTarget.x,
              lastAnnotatedTarget.y,
              lastAnnotatedTarget.label,
              lastAnnotatedTarget.width,
              lastAnnotatedTarget.height,
              5.6,
            );
          }
        }
        if (runId === activeRunId) {
          replayStage.set("idle");
          if (!signalRef.aborted) {
            agentStatus.set("idle");
            agentStatusText.set("已完成");
          }
        }
        return;
      }

      // Reset per-turn simultaneous-speech guard whenever a new tool batch begins
      spokeInPreviousToolTurn = false;

      for (let tcIdx = 0; tcIdx < response.toolCalls.length; tcIdx++) {
        const tc = response.toolCalls[tcIdx];
        if (signalRef.aborted || runId !== activeRunId) {
          appendMissingToolPlaceholders(
            response.toolCalls.slice(tcIdx),
            "Task stopped by user before tool execution.",
          );
          if (runId === activeRunId) {
            agentStatus.set("idle");
            agentStatusText.set("已停止");
          }
          return;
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

        if (replayStage() === "intent") {
          replayStage.set("steps");
        }
        agentStatusText.set(friendlyToolStatus(tc.name));
        try {
          const result = await executeTool(tc.name, tc.arguments, "control", signalRef, sessionId);
          if (runId !== activeRunId) return;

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

          if ((tc.name === "annotate_screen" || tc.name === "board_annotate") && result.ok) {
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
    }
  } catch (err) {
    if (runId !== activeRunId) return;
    if (signalRef.aborted) {
      agentStatus.set("idle");
      agentStatusText.set("已停止");
      return;
    }
    const msg = formatFriendlyError(err);
    lastFailedTaskPrompt = liveOriginalGoal || runSessionObj()?.prompt || "";
    lastCompletedAt = Date.now();
    lastCompletedApp = lastFrontmostApp;
    agentStatus.set("error");
    agentStatusText.set("未能完成");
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
      if (!handoffToSpeech && !pointedToTarget && agentStatus() !== "paused") {
        hideVirtualCursor();
      }
    }
  }
}

/**
 * Starts a Full-Duplex Live Realtime Voice Call using the active Realtime provider
 * (Gemini Live / Qwen-Omni-Realtime / OpenAI Realtime) with unified adaptive screen perception
 * (Accessibility UI tree + smart on-demand visual frames).
 */
export async function startRealtimeSession(
  interactionMode: RealtimeInteractionMode = "live",
): Promise<void> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) return;

  const { preset, creds, model: realtimeModelName, thinkingLevel } = getRealtimeProvider();
  const controlSlot = getEffectiveControlProviderForRealtime();
  warmUpProviderTls(preset, creds, true);
  warmUpProviderTls(controlSlot.preset, controlSlot.creds, false);
  voiceNotice.set(null);
  liveTimeline.set([]);
  liveTaskPlan.set([]);

  if (!supportsNativeRealtime(preset)) {
    const detail = "请在 Agent 设置的「实时对话」槽位选择 OpenAI、Google Gemini 或通义千问（Qwen）。";
    voiceNotice.set({ ok: false, text: `${preset.shortName} 暂不支持原生实时语音` });
    appendTimeline({
      kind: "system",
      title: `${preset.shortName} 暂不支持原生实时语音`,
      detail,
      ok: false,
    });
    return;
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

  if (agentStatus() === "running") {
    stopTask();
  }

  // Unified engine: pair Realtime Voice with Specialist Control delegation whenever a Control Model
  // with valid credentials is configured (supports cross-provider pairing!).
  const controlModelName = controlSlot.model.trim();
  const controlHasAuth =
    Boolean(controlSlot.creds.apiKey.trim()) || controlSlot.preset.id === "custom";
  const hybridEnabled = Boolean(controlModelName && controlHasAuth);
  const effectiveRealtimeModel =
    realtimeModelName || (creds.realtimeModel || preset.defaultRealtimeModel || "").trim();
  const openAiLiveMode =
    preset.realtimeProtocol === "openai-realtime" && isOpenAiLiveModel(effectiveRealtimeModel);
  const realtimeHasNativeVision =
    !openAiLiveMode &&
    (preset.realtimeProtocol === "gemini-live" ||
      preset.realtimeProtocol === "qwen-realtime" ||
      preset.supportsVision);
  const tools = getToolsForMode("realtime", realtimeHasNativeVision, hybridEnabled);
  const systemPrompt = buildLiveRealtimeSystemPrompt(
    hybridEnabled,
    controlModelName,
    "",
    openAiLiveMode,
    realtimeHasNativeVision,
  );

  // Keep ONE single long trajectory session for the ENTIRE realtime live call (until call ends).
  // Lazily created on the first desktop action so casual Q&A / web-search-only calls don't pollute history.
  const callStartedAt = Date.now();
  markUserInteraction(callStartedAt);
  liveRealtimeTranscriptBuffer = [];
  lastRealtimeCallPrompt = "";
  lastRealtimeCallOutcome = "";
  const pendingUsage: Array<{ usage: TokenUsage; model: string }> = [];
  let lastSpokenPrompt = "";
  let callSessionId: string | null = null;
  let turnActionExecuted = false;
  let turnIntentMerged = false;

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
    turnActionExecuted = true;
    if (!callSessionId) {
      const created = createAgent(lastSpokenPrompt || "实时语音任务", "realtime", "realtime");
      callSessionId = created.id;
      turnIntentMerged = Boolean(lastSpokenPrompt.trim());
      if (pendingUsage.length > 0) {
        for (const item of pendingUsage.splice(0, pendingUsage.length)) {
          recordSessionTokenUsage(created.id, item.usage, item.model);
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

  let streamingAssistantId: string | null = null;
  realtimeCoordinator.reset();
  realtimeActionRunning.set(false);
  realtimeActionLabel.set("");
  const sessionAbort = new AbortController();
  if (interactionMode === "live") {
    playSfx("ptt_start");
  }

  try {
    await startLiveRealtimeSession({
      preset,
      creds: { ...creds, realtimeModel: effectiveRealtimeModel },
      systemPrompt,
      tools,
      interactionMode,
      voice: settings().realtimeVoice || "coral",
      thinkingLevel,
      callbacks: {
        onTurnStart: () => {
          lastSpokenPrompt = "";
          turnActionExecuted = false;
          turnIntentMerged = false;
        },
        onScreenFrame: (screen) => {
          lastCaptureMeta = {
            imageWidth: screen.imageWidth,
            imageHeight: screen.imageHeight,
            logicalOriginX: screen.logicalOriginX,
            logicalOriginY: screen.logicalOriginY,
            logicalWidth: screen.logicalWidth,
            logicalHeight: screen.logicalHeight,
          };
          lastCaptureScreens = [screen];
        },
        onUserTranscriptDelta: (partialText) => {
          if (realtimeCoordinator.isBusy() && isLiveActionCancelIntent(partialText)) {
            stopRealtimeActionOnly();
          }
        },
        onUserTranscript: (text) => {
          const cleanPrompt = text.trim();
          if (!cleanPrompt) return;
          const resetIntent = parseSoftResetIntent(cleanPrompt);
          if (resetIntent.isReset) {
            if (realtimeCoordinator.isBusy()) {
              stopRealtimeActionOnly();
            }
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
              turnActionExecuted = false;
              turnIntentMerged = false;
            }
            if (!resetIntent.remainingPrompt) {
              recentTaskEchoes = [];
              appendTimeline({ kind: "user", title: cleanPrompt });
              return;
            }
          }
          const effectiveSpoken = resetIntent.isReset
            ? resetIntent.remainingPrompt
            : cleanPrompt;
          lastSpokenPrompt = effectiveSpoken;
          lastRealtimeCallPrompt = effectiveSpoken;
          liveRealtimeTranscriptBuffer.push({ role: "user", text: effectiveSpoken });
          realtimeCoordinator.recordTranscript("user", effectiveSpoken);
          if (realtimeCoordinator.isBusy()) {
            if (isLiveActionCancelIntent(effectiveSpoken)) {
              stopRealtimeActionOnly();
            } else if (!resetIntent.isReset && realtimeCoordinator.pushSteer(effectiveSpoken)) {
              appendTimeline({ kind: "user", title: `补充：${effectiveSpoken}` });
              sendRealtimeLiveContextNote(
                `已将用户的补充指示同步给桌面操控：${effectiveSpoken.slice(0, 80)}`,
                { speakable: false },
              );
              return;
            }
          }
          if (callSessionId && turnActionExecuted && !turnIntentMerged) {
            mergeTurnPromptIntoCallSession(callSessionId, effectiveSpoken);
            turnIntentMerged = true;
          }
          appendTimeline({ kind: "user", title: effectiveSpoken });
        },
        onAssistantText: (text, isFinal) => {
          const clean = parseVoiceToneTag(text).cleanText;
          if (!clean) return;
          if (!streamingAssistantId) {
            streamingAssistantId = appendTimeline({
              kind: "assistant",
              title: clean,
            });
          } else {
            updateTimelineTitle(streamingAssistantId, clean);
          }
          if (isFinal) {
            lastRealtimeCallOutcome = clean;
            liveRealtimeTranscriptBuffer.push({ role: "assistant", text: clean });
            realtimeCoordinator.recordTranscript("assistant", clean);
            if (liveRealtimeTranscriptBuffer.length >= 12) {
              const flushed = liveRealtimeTranscriptBuffer.splice(0, liveRealtimeTranscriptBuffer.length);
              scheduleRealtimeCallEvolution({ transcriptTurns: flushed });
            }
            if (callSessionId) {
              saveSessionOutcome(callSessionId, clean);
              setSessionDuration(callSessionId, Date.now() - callStartedAt);
            }
            streamingAssistantId = null;
          }
        },
        onUsage: (usage) => {
          if (callSessionId) {
            recordSessionTokenUsage(callSessionId, usage, effectiveRealtimeModel);
          } else {
            pendingUsage.push({ usage, model: effectiveRealtimeModel });
            if (pendingUsage.length > 64) {
              pendingUsage.shift();
            }
          }
        },
        onToolCall: async (name, args, ctx?: LiveToolCallContext) => {
          const isDelegation = name === "delegate_desktop_task";
          const instruction = String(args.instruction ?? "").trim();
          let genId = 0;
          let toolSignal: AbortSignal = sessionAbort.signal;

          if (isDelegation) {
            const started = realtimeCoordinator.beginTask(
              ctx?.callId ?? nextId("dlg"),
              instruction,
            );
            genId = started.genId;
            toolSignal = started.signal;
            realtimeActionRunning.set(true);
            realtimeActionLabel.set("精准操控中…");
          }

          try {
            const hasDelegationInstruction = isDelegation && instruction.length > 0;
            const targetSessionId = hasDelegationInstruction
              ? ensureVoiceTrajectory()
              : callSessionId;
            const outcome = await executeTool(
              name,
              args,
              "realtime",
              toolSignal,
              targetSessionId,
              isDelegation
                ? {
                    onProgress: (note, speakable) => {
                      realtimeCoordinator.recordProgress(genId, note);
                      ctx?.onProgress?.(note, speakable);
                    },
                    consumeSteers: () => realtimeCoordinator.consumeSteers(genId),
                  }
                : undefined,
            );
            if (isDelegation && toolSignal.aborted) {
              return {
                content: JSON.stringify({
                  ok: false,
                  cancelled: true,
                  summary: "已按用户要求停止桌面操作",
                }),
                ok: false,
                cancelled: true,
              };
            }
            if (isDelegation) {
              let stepsExecuted = 0;
              try {
                const parsed = JSON.parse(outcome.content) as { stepsExecuted?: number };
                if (typeof parsed.stepsExecuted === "number") {
                  stepsExecuted = parsed.stepsExecuted;
                }
              } catch {
                // ignore
              }
              const { accepted } = realtimeCoordinator.finishTask(genId, {
                instruction,
                summary: outcome.summary,
                ok: outcome.ok,
                stepsExecuted,
                frontmostApp: lastFrontmostApp || undefined,
              });
              if (!accepted) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    stale: true,
                    summary: "该操作已被新指令取代",
                  }),
                  ok: false,
                  stale: true,
                };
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
              setSessionDuration(callSessionId, Date.now() - callStartedAt);
            }
            return { content: outcome.content, ok: outcome.ok };
          } catch (err) {
            if (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") {
              if (isDelegation) {
                realtimeCoordinator.abortActive("human_takeover");
              }
              appendTimeline({
                kind: "system",
                title: "检测到人工移动鼠标，已跳过本次点击",
                ok: true,
              });
              return {
                content: JSON.stringify({
                  paused: true,
                  note: "User moved the physical mouse; pause desktop clicks and ask user if they want to continue.",
                }),
                ok: false,
              };
            }
            const errMsg = err instanceof Error ? err.message : String(err);
            if (isDelegation) {
              realtimeCoordinator.finishTask(genId, {
                instruction,
                summary: errMsg,
                ok: false,
                stepsExecuted: 0,
                frontmostApp: lastFrontmostApp || undefined,
              });
            }
            appendTimeline({
              kind: "tool",
              title: `${name} 失败`,
              detail: errMsg,
              ok: false,
            });
            return { content: JSON.stringify({ error: errMsg }), ok: false };
          } finally {
            if (isDelegation && (realtimeCoordinator.isCurrent(genId) || !realtimeCoordinator.isBusy())) {
              realtimeActionRunning.set(false);
              realtimeActionLabel.set("");
            }
          }
        },
        onPointTag: (point, screen) => {
          const sid = ensureVoiceTrajectory();
          triggerCursorPointFromTag(point, screen, sid, "normalized");
          setSessionDuration(sid, Date.now() - callStartedAt);
        },
        onSystemNote: (title, detail, ok) => {
          appendTimeline({ kind: "system", title, detail, ok });
          if (ok === false) {
            voiceNotice.set({ ok: false, text: detail || title });
          }
        },
        onSessionStopped: () => {
          if (!sessionAbort.signal.aborted) {
            sessionAbort.abort("session_stopped");
          }
          realtimeCoordinator.reset();
          realtimeActionRunning.set(false);
          realtimeActionLabel.set("");
        },
      },
    });
    if (interactionMode === "live") {
      playSfx("call_start");
    }
  } catch (err) {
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

export async function startRealtimeLiveCall(): Promise<void> {
  await startRealtimeSession("live");
}

export async function stopRealtimeLiveCall(): Promise<void> {
  const wasActive = realtimeLiveActive() || realtimeLiveConnecting();
  realtimeCoordinator.abortActive("call_ended");
  realtimeActionRunning.set(false);
  realtimeActionLabel.set("");
  await stopLiveRealtimeSession();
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
}

export async function toggleRealtimeLiveCall(): Promise<void> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    const curMode = realtimeSessionMode();
    await stopRealtimeLiveCall();
    if (curMode === "ptt") {
      await startRealtimeSession("live");
    }
  } else {
    await startRealtimeSession("live");
  }
}

export function handleRealtimePttPress(): void {
  if (agentStatus() === "running") {
    stopTask();
  }
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    beginRealtimePttPress();
    return;
  }
  void startRealtimeSession("ptt");
}

export function handleRealtimePttRelease(_heldMs: number, cancelledShortTap: boolean): void {
  if (cancelledShortTap) {
    cancelRealtimePttTurn();
    return;
  }
  void commitRealtimePttRelease();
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
  if (status === "running") {
    livePendingSteers.push(trimmed);
    liveCorrectionNotes.push(trimmed);
    liveHadUserCorrection = true;
    pendingSteerCount.set(livePendingSteers.length);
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
  clearResetHintTimer();
  if (agentStatus() === "running") {
    stopTask();
  } else {
    activeRunId += 1;
    clearVirtualCursorAll();
  }
  const resetRunId = activeRunId;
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
    setCursorStatus("已重新开始");
    resetHintTimer = setTimeout(() => {
      resetHintTimer = null;
      if (activeRunId === resetRunId && agentStatus() === "idle") {
        hideVirtualCursor();
      }
    }, 1150);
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
  clearResetHintTimer();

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

  const s = settings();
  const { preset, creds } = getEffectiveControlProviderForRealtime();
  warmUpProviderTls(preset, creds, false);

  // Unified voice-control architecture:
  // - One-shot commands (PTT / Tap-to-Talk / Quick Prompt / Replay) ALWAYS execute on the
  //   high-precision Control Model (`runLoop`) for 0px drift and full long-task planning.
  // - Full-duplex hands-free conversations (`startRealtimeLiveCall`) run the Realtime Voice model
  //   paired with automatic Control Model delegation (`delegate_desktop_task`).
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLiveRealtimeSession();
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
      session = createEphemeralAgent(trimmed, s.mode);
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
  void runLoop(runId, sessionId, Boolean(opts?.forceSpeakOutcome));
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
    await stopLiveRealtimeSession();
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

export function stopTask(): void {
  const wasRunning = agentStatus() === "running" || realtimeLiveActive();
  activeRunId += 1;
  resolveActionGuard(false);
  if (currentAbort) {
    currentAbort.abort();
    currentAbort = null;
  }
  runningSessionId = null;
  pendingReplaceStepsSessionId = null;
  livePendingSteers = [];
  pendingSteerCount.set(0);
  realtimeCoordinator.abortActive("stop_task");
  realtimeActionRunning.set(false);
  realtimeActionLabel.set("");
  void stopLiveRealtimeSession();
  clearVirtualCursorCircleOnly();
  hideVirtualCursor();
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set("idle");
  agentStatus.set("idle");
  agentStatusText.set("已停止");
  if (wasRunning) {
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
  clearResetHintTimer();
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
      clearResetHintTimer();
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
