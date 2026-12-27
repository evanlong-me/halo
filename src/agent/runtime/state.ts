import { signal } from "nsh";
import type { ChatMessage, ImageAttachment, ToolCall } from "../../llm/protocol";
import type { CapturedScreen, CompositeDisplayLayout } from "../../native";
import type { TaskPlanStep } from "../memory/context";
import { shouldReturnHomeOnWake, type WorkingMemoryEcho } from "../memory/flow";
import { isRealtimeActivelyBusy, realtimeLiveConnecting } from "../live";
import { activeAgent, activeAgentId, clearEphemeralAgent, findAgentById, promoteEphemeralAgent, TRAJECTORY_TOOLS, updateAgent, type RecordedStep, type TimelineItem } from "../memory/sessions";
import type { ExecutionToolsetGroup } from "../tools/catalog";
import { InputGuard } from "../cursor/input-guard";
import type { ScreenAnnotationStyle } from "../cursor/coords";
import type { GuiActionTraceMeta } from "./prompt-builder";

export type AgentStatus = "idle" | "running" | "paused" | "error";
export type ReplayStage = "idle" | "intent" | "steps" | "speak";

export const agentStatus = signal<AgentStatus>("idle");
export const agentStatusText = signal<string>("就绪");
export const liveTimeline = signal<TimelineItem[]>([]);
export const liveTaskPlan = signal<TaskPlanStep[]>([]);
export const activeReplayStepIndex = signal<number>(-1);
export const replayStage = signal<ReplayStage>("idle");
export const completedReplaySteps = signal<number>(0);
export const realtimeActionRunning = signal<boolean>(false);

export interface PendingActionGuard {
  id: string;
  toolName: string;
  title: string;
  detail: string;
}

/** High-risk tool action awaiting one-click user confirmation (Action Guard). */
export const pendingActionGuard = signal<PendingActionGuard | null>(null);


export interface CaptureMeta {
  imageWidth: number;
  imageHeight: number;
  logicalOriginX: number;
  logicalOriginY: number;
  logicalWidth: number;
  logicalHeight: number;
}


export interface ToolExecOutcome {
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


export const controlInputGuard = new InputGuard();

export const runtimeState = {
  activeLiveActionCancelHook: null as (() => boolean) | null,
  activeLiveSpeechInterruptHook: null as (() => boolean) | null,
  activeLiveTextInjectHook: null as ((text: string) => void) | null,
  activeLiveTurnSpeakHook: null as ((text: string) => void) | null,
  actionGuardResolver: null as ((approved: boolean) => void) | null,
  activeRunId: 0,
  currentAbort: null as AbortController | null,
  currentControlStepAbort: null as AbortController | null,
  runningSessionId: null as string | null,
  pendingReplaceStepsSessionId: null as string | null,
  lastCaptureMeta: null as CaptureMeta | null,
  lastCaptureScreens: [] as CapturedScreen[],
  lastCompositeLayout: null as CompositeDisplayLayout | null,
  lastFrontmostApp: "",
  lastCursorPos: null as { x: number; y: number } | null,
  liveContextSessionId: null as string | null,
  lastCompletedAt: 0,
  lastCompletedApp: "",
  recentTaskEchoes: [] as WorkingMemoryEcho[],
  lastRealtimeCallPrompt: "",
  lastRealtimeCallOutcome: "",
  liveMessages: [] as ChatMessage[],
  liveMemorySummary: "",
  liveCompactedCount: 0,
  liveOriginalGoal: "",
  livePendingSteers: [] as string[],
  lastFailedTaskPrompt: "",
  liveCorrectionNotes: [] as string[],
  liveHadUserCorrection: false,
  liveRealtimeTranscriptBuffer: [] as Array<{ role: "user" | "assistant"; text: string }>,
  persistConvTimer: null as ReturnType<typeof setTimeout> | null,
  conversationPersistenceSuppressed: false,
  activeUnlockedToolGroups: null as Set<ExecutionToolsetGroup> | null,
  activeToolsetChangedFlag: false,
  activeAnnotateScreenDepth: 0,
  lastAnnotateScreenAt: 0,
  schedulePersistConversation: () => {},
};

export const CONVERSATION_STORAGE_KEY = "halo.conversation.v1";
export const CONVERSATION_MAX_PERSISTED_MSGS = 24;
export const CONVERSATION_MAX_TOOL_CHARS = 1200;
export const HUMAN_TAKEOVER_THRESHOLD_PX = 180;
export const HUMAN_TAKEOVER_INSTANT_SWEEP_PX = 320;
export const HUMAN_TAKEOVER_WATCH_INTERVAL_MS = 200;
export const HUMAN_TAKEOVER_CONFIRM_POLLS = 2;
export const HUMAN_TAKEOVER_GUARDED_TOOLS = new Set([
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

export const VOICE_RESUME_PAUSED_RE =
  /^(?:好了|行了|搞定了|我弄完了|回完了|发完了|可以了|嗯|那|现在)?[\s，,。.]*(?:继续|继续吧|继续做|继续执行|接着|接着做|接着来|接着执行|恢复|恢复任务|恢复执行|往下做|continue|resume)(?:吧|啊|呀|哈|呗)?[\s，,。.!！]*$/i;


export function resetRunTransientState(opts?: { clearVisualCache?: boolean }): void {
  runtimeState.livePendingSteers = [];
  runtimeState.liveCorrectionNotes = [];
  runtimeState.liveHadUserCorrection = false;
  liveTaskPlan.set([]);
  if (opts?.clearVisualCache) {
    runtimeState.lastCaptureMeta = null;
    runtimeState.lastCaptureScreens = [];
    runtimeState.lastCompositeLayout = null;
    runtimeState.lastFrontmostApp = "";
    runtimeState.lastCursorPos = null;
    runtimeState.lastFailedTaskPrompt = "";
  }
}

export function resetLiveSessionMemory(opts?: { clearVisualCache?: boolean }): void {
  runtimeState.liveMessages = [];
  runtimeState.liveMemorySummary = "";
  runtimeState.liveCompactedCount = 0;
  runtimeState.liveOriginalGoal = "";
  resetRunTransientState({ clearVisualCache: opts?.clearVisualCache !== false });
}

export function shouldWakeToHome(activeTab: string, nowMs = Date.now()): boolean {
  return shouldReturnHomeOnWake({
    activeTab,
    displayedAgentId: activeAgentId(),
    liveContextSessionId: runtimeState.liveContextSessionId,
    agentStatus: agentStatus(),
    realtimeLiveActive: isRealtimeActivelyBusy(),
    realtimeLiveConnecting: realtimeLiveConnecting(),
    lastCompletedAt: runtimeState.lastCompletedAt,
    nowMs,
  });
}

export function resetFlowStateForTests(): void {
  runtimeState.conversationPersistenceSuppressed = true;
  if (runtimeState.persistConvTimer) {
    clearTimeout(runtimeState.persistConvTimer);
    runtimeState.persistConvTimer = null;
  }
  runtimeState.liveContextSessionId = null;
  runtimeState.lastCompletedAt = 0;
  runtimeState.lastCompletedApp = "";
  runtimeState.recentTaskEchoes = [];
  runtimeState.lastRealtimeCallPrompt = "";
  runtimeState.lastRealtimeCallOutcome = "";
  clearEphemeralAgent();
  resetLiveSessionMemory({ clearVisualCache: true });
}

export function nextId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function sleepAbortable(ms: number, signalRef?: AbortSignal): Promise<void> {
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


export function appendTimeline(item: Omit<TimelineItem, "id" | "timestamp">): string {
  const id = nextId("item");
  const entry: TimelineItem = {
    ...item,
    id,
    timestamp: Date.now(),
  };
  liveTimeline.update((prev) => [...prev.slice(-60), entry]);
  return id;
}

export function updateTimelineTitle(itemId: string, title: string): void {
  liveTimeline.update((prev) =>
    prev.map((item) => (item.id === itemId ? { ...item, title } : item)),
  );
}

export function appendRecordedStep(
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
  const shouldReplace = runtimeState.pendingReplaceStepsSessionId === sessionId;
  if (shouldReplace) {
    runtimeState.pendingReplaceStepsSessionId = null;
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

export function saveSessionOutcome(sessionId: string, outcome: string): void {
  const clean = outcome.trim();
  if (!clean) return;
  updateAgent(sessionId, (s) => ({
    ...s,
    updatedAt: Date.now(),
    lastOutcome: clean,
  }));
}
