import type { ParsedPointTag, SpeechPace, SpeechTimingMode } from "../voice";
import type { LiveSpeechBeatScheduler } from "./beat-scheduler";

export interface LocalSpeechTimingDecision {
  timingMode: SpeechTimingMode;
  pace?: SpeechPace | null;
}

export interface LocalSpeechPipelineOptions {
  /** Shared turn generation ID across multi-step actions within one user turn (prevents step-to-step audio cutoff). */
  turnGen?: number;
  /** Zero-based step index inside the current turn. */
  stepIndex?: number;
  /** Monotonic beat ID inside a turn's `LiveSpeechBeatScheduler` (defaults to `stepIndex + 1`). */
  beatId?: number;
  /** Optional turn-level shallow speech scheduler enabling natural clause-boundary self-cancellation. */
  scheduler?: LiveSpeechBeatScheduler;
  /** Whether non-critical clauses of this step start as `droppable` while streaming (default `true` when scheduler is attached). */
  defaultDroppable?: boolean;
  contextHint?: string;
  /** Initial fallback timing mode before an async System One decision or explicit `[TIMING:...]` tag lands. */
  initialTimingMode?: SpeechTimingMode;
  /** Optional concurrent System One decision promise raced against LLM TTFT (0ms perceived overhead). */
  timingDecisionPromise?: Promise<LocalSpeechTimingDecision | null>;
  /** Max ms to wait if the first spoken clause arrives before `timingDecisionPromise` resolves (default 180ms). */
  timingWaitBudgetMs?: number;
  /** Optional turn-locked Qwen3-TTS instruct derived from System One `pace` (preserves clause coalescing). */
  turnPaceInstruct?: string | null;
  /** When true, holds premature "already done!" claims until finish(false) confirms no tool call is pending. */
  deferPrematureCompletion?: boolean;
  /** Optional explicit cap on clauses spoken during a step that emits tool calls. */
  maxToolStepClauses?: number;
  /** Live CoreAudio speaking probe used for lead-in sync. */
  isSpeakerActive?: () => boolean;
  onDisplayText?: (text: string) => void;
  onPoint?: (point: ParsedPointTag) => void;
  onSpeakingStart?: () => void;
  /** Fires right when this beat accepts its first speakable clause (useful for triggering `supersedeOlderBeats`). */
  onFirstClause?: (beatId: number, clause: string) => void;
  /** Fires whenever an un-dispatched clause of this beat is naturally dropped by a newer beat. */
  onClauseSuperseded?: (info: {
    beatId: number;
    droppedClause: string;
    dispatchedText: string;
  }) => void;
  /** Optional custom sink for deterministic unit testing; return `false` when audio was dropped/arbitrated away. */
  enqueueSink?: (turnGen: number, clause: string, voice: string, instruct: string) => Promise<boolean | void>;
}

/** Visual drawing tools (`annotate_screen`, `mouse_sketch`) whose accompanying narration can flow while sketching. */
export const VISUAL_COMPANION_TOOL_NAMES = new Set([
  "annotate_screen",
  "mouse_sketch",
]);

/**
 * Full-Duplex Action-Synced Speech Pipeline (四态时序同步管线 · 先说后做 / 先画先展后说 / 边说边做 / 先做后说):
 * - Shares one monotonic `turnGen` across multi-step desktop actions so clauses never cut each other off.
 * - Supports four explicit timing modes:
 *   1) `speak_first`: streams narration immediately and signals caller to wait for speech idle before mutating GUI/apps.
 *   2) `visual_first`: holds narration while drawing screen annotations or rendering Halo Board cards/strokes,
 *      then releases held clauses naturally right AFTER the visual finishes (zero premature voice jump-ahead!).
 *   3) `concurrent`: streams narration fluidly alongside real mouse/keyboard actions with anti-drift pacing.
 *   4) `act_first`: optimistically buffers pre-action narration until `toolCalls` arrive (silently dropping filler)
 *      or `finish(false)` confirms a pure Q&A reply (releasing all buffered clauses in exact order).
 * - Holds premature completion claims ("已经打开了 / 搞定了") until `finish(hasToolCalls=false)` confirms
 *   the action has actually completed, preventing "mouth ahead of mouse".
 */
