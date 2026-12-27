import type { ImageAttachment, ToolCall } from "../../llm/protocol";
import type { SpeechTimingMode } from "../voice";
import type { ExecutionToolsetGroup } from "../tools/catalog";
import { runtimeState } from "./state";

const VALID_EXECUTION_TOOLSET_GROUPS: ReadonlyArray<ExecutionToolsetGroup> = [
  "web",
  "shell",
  "drawing",
  "memory",
  "diagnostics",
  "mcp",
];

export function unlockExecutionToolGroups(rawGroups: unknown): ExecutionToolsetGroup[] {
  const arr = Array.isArray(rawGroups) ? rawGroups : typeof rawGroups === "string" ? [rawGroups] : [];
  const added: ExecutionToolsetGroup[] = [];
  for (const raw of arr) {
    const g = String(raw ?? "").trim().toLowerCase();
    if (g === "all") {
      for (const item of VALID_EXECUTION_TOOLSET_GROUPS) {
        runtimeState.activeUnlockedToolGroups?.add(item);
        added.push(item);
      }
    } else if ((VALID_EXECUTION_TOOLSET_GROUPS as readonly string[]).includes(g)) {
      const typed = g as ExecutionToolsetGroup;
      runtimeState.activeUnlockedToolGroups?.add(typed);
      added.push(typed);
    }
  }
  if (added.length > 0) {
    runtimeState.activeToolsetChangedFlag = true;
  }
  return [...new Set(added)];
}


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

export const LIVE_VISUAL_COMPANION_TOOLS = new Set([
  "annotate_screen",
  "mouse_sketch",
]);

export const LIVE_GUI_MUTATION_TOOLS = new Set([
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

export const LIVE_SPEAK_FIRST_GATED_TOOLS = new Set([
  ...LIVE_GUI_MUTATION_TOOLS,
  "mouse_move",
  "annotate_screen",
  "end_voice_session",
]);

export const LIVE_APP_LAUNCH_TOOLS = new Set(["open_app", "open_url", "open_path"]);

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
