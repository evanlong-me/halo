export type SessionMode = "control" | "realtime";

export interface TimelineItem {
  id: string;
  kind: "user" | "assistant" | "tool" | "system";
  title: string;
  detail?: string;
  ok?: boolean;
  timestamp?: number;
}

/**
 * A single executable desktop/mouse/keyboard/visual-guide trajectory step learned during a run.
 * Stored in order so Halo can replay the workflow end-to-end (from original intent to final mouse action).
 */
export interface RecordedStep {
  id: string;
  kind:
    | "move"
    | "click"
    | "drag"
    | "scroll"
    | "type"
    | "hotkey"
    | "open"
    | "clipboard"
    | "annotate"
    | "wait";
  label: string;
  tool: string;
  args: Record<string, unknown>;
  logicalX?: number;
  logicalY?: number;
  logicalX2?: number;
  logicalY2?: number;
  app?: string;
  windowTitle?: string;
  timestamp: number;
}

export interface SessionTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens: number;
  calls: number;
  estimated: boolean;
  model?: string;
  /** Subtotal of tokens consumed by the cloud Decision Model slot during this session. */
  decisionTokens?: number;
  /** Number of cloud Decision Model invocations during this session. */
  decisionCalls?: number;
  /** Cloud Decision Model identifier used in this session (when applicable). */
  decisionModel?: string;
}

export type ActionSessionKind = "desktop" | "deep" | "realtime";

/**
 * A persisted reusable desktop workflow or substantive action record (NOT a chat transcript).
 * Captures the original user intent (`prompt`), ordered desktop/mouse trajectory (`recordedSteps`),
 * per-session token usage (`tokenUsage`), execution duration (`lastDurationMs`),
 * and a concise summary of the latest outcome (`lastOutcome`).
 */
export interface AgentSession {
  id: string;
  title: string;
  prompt: string;
  mode: SessionMode;
  /** Semantic category for persisted action records (`desktop` workflow, `deep` tool/research deliverable, or `realtime` call). */
  actionKind?: ActionSessionKind;
  createdAt: number;
  updatedAt: number;
  /** Number of executable desktop/mouse/keyboard/circle trajectory steps. */
  stepCount: number;
  recordedSteps: RecordedStep[];
  /** Concise summary of the most recent run result (not a multi-turn chat log). */
  lastOutcome: string;
  /** Aggregated token usage recorded across all model calls for this trajectory session. */
  tokenUsage?: SessionTokenUsage;
  /** Wall-clock execution duration (ms) of the latest run. */
  lastDurationMs?: number;
  /** Number of successful one-click replays (used for automatic skill crystallization). */
  replayCount?: number;
  /** Slug of the auto-generated SKILL.md crystallized from this trajectory (if any). */
  autoSkillSlug?: string;
  /** Whether the user steered or manually intervened during this session. */
  hadUserCorrection?: boolean;
  /** Most recent trace runId bound to `~/.halo/logs/halo-YYYY-MM-DD.jsonl` for one-click log lookup. */
  lastRunId?: string;
  /** Concise redacted error summary if the latest run failed. */
  lastErrorSummary?: string;
}

export const TRAJECTORY_TOOLS = new Set([
  "open_app",
  "open_url",
  "mouse_move",
  "mouse_click",
  "mouse_drag",
  "mouse_sketch",
  "mouse_scroll",
  "keyboard_type",
  "keyboard_hotkey",
  "clipboard_write",
  "annotate_screen",
  "wait",
]);

const STORAGE_KEY = "halo.agents.v1";
const MAX_SAVED_AGENTS = 10_000;
const MAX_RECORDED_STEPS_PER_AGENT = 120;
const MAX_STORAGE_BYTES = 16_000_000;
const LARGE_PERSIST_THRESHOLD = 200;
const LARGE_PERSIST_DEBOUNCE_MS = 200;
