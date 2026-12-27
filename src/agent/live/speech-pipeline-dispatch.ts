import { isPrematureCompletionClaim, type SpeechTimingMode } from "../voice";
import { logEvent } from "../system/logger";
import { isCriticalMidActionSpeech, type LiveSpeechBeatScheduler } from "./beat-scheduler";

export type ClauseDisposition = "emit" | "hold_visual" | "hold_act" | "drop";

export function decideResolvedClauseDisposition(opts: {
  clause: string;
  effectiveMode: SpeechTimingMode;
  isFinalFlush: boolean;
  toolCallStarted: boolean;
  sawVisualToolCall: boolean;
  emittedClauseCount: number;
  deferPrematureCompletion: boolean;
  maxToolStepClauses?: number;
}): ClauseDisposition {
  if (opts.effectiveMode === "visual_first") {
    if (!opts.isFinalFlush || (opts.toolCallStarted && opts.sawVisualToolCall)) {
      return "hold_visual";
    }
  }
  if (opts.toolCallStarted && opts.sawVisualToolCall && opts.emittedClauseCount === 0) {
    return "hold_visual";
  }
  if (opts.effectiveMode === "act_first") {
    if (opts.toolCallStarted) return "drop";
    if (!opts.isFinalFlush) return "hold_act";
  }
  if (opts.deferPrematureCompletion && isPrematureCompletionClaim(opts.clause)) {
    if (opts.toolCallStarted) return "drop";
    if (!opts.isFinalFlush) return "hold_act";
  }
  if (opts.toolCallStarted && (!opts.isFinalFlush || opts.maxToolStepClauses !== undefined)) {
    const maxClauses = opts.maxToolStepClauses !== undefined ? opts.maxToolStepClauses : 24;
    if (opts.emittedClauseCount >= maxClauses) return "drop";
  }
  return "emit";
}

export function dispatchPipelineClauseToScheduler(opts: {
  scheduler: LiveSpeechBeatScheduler;
  turnGen: number;
  beatId: number;
  stepIndex: number;
  clause: string;
  voice: string;
  instruct: string;
  defaultDroppable: boolean;
  hasExplicitTone: boolean;
  timingMode: string;
  isCancelled: () => boolean;
  onAccepted: () => void;
  onSuperseded: (droppedClause: string) => void;
}): void {
  const droppable = opts.defaultDroppable && !isCriticalMidActionSpeech(opts.clause);
  opts.scheduler.enqueue({
    turnGen: opts.turnGen,
    beatId: opts.beatId,
    clause: opts.clause,
    voice: opts.voice,
    instruct: opts.instruct,
    droppable,
    allowContinuityBridge: !opts.hasExplicitTone,
    onDispatched: (accepted) => {
      if (opts.isCancelled()) return;
      if (!accepted) {
        logEvent({
          level: "debug",
          module: "tts",
          event: "tts.dropped",
          ok: true,
          msg: `TTS clause skipped/dropped (turnGen=${opts.turnGen}, beat=${opts.beatId}, ${opts.clause.length} chars)`,
          data: {
            turnGen: opts.turnGen,
            stepIndex: opts.stepIndex,
            beatId: opts.beatId,
            chars: opts.clause.length,
          },
        });
        return;
      }
      opts.onAccepted();
      logEvent({
        level: "debug",
        module: "tts",
        event: "tts.enqueue",
        ok: true,
        msg: `TTS dispatched (${opts.voice}, ${opts.clause.length} chars, turnGen=${opts.turnGen}, beat=${opts.beatId})`,
        data: {
          turnGen: opts.turnGen,
          stepIndex: opts.stepIndex,
          beatId: opts.beatId,
          voice: opts.voice,
          chars: opts.clause.length,
          droppable,
          timingMode: opts.timingMode,
        },
      });
    },
    onSuperseded: () => {
      opts.onSuperseded(opts.clause);
    },
  });
}

export async function dispatchPipelineClauseDirect(opts: {
  enqueueSink: (
    turnGen: number,
    clause: string,
    voice: string,
    instruct: string,
  ) => Promise<boolean | void>;
  turnGen: number;
  stepIndex: number;
  clause: string;
  voice: string;
  instruct: string;
  timingMode: string;
  isCancelled: () => boolean;
  onAccepted: () => void;
}): Promise<void> {
  if (opts.isCancelled()) return;
  const t0 = Date.now();
  try {
    const accepted = await opts.enqueueSink(opts.turnGen, opts.clause, opts.voice, opts.instruct);
    if (opts.isCancelled()) return;
    if (accepted === false) {
      logEvent({
        level: "debug",
        module: "tts",
        event: "tts.dropped",
        ok: true,
        durationMs: Date.now() - t0,
        msg: `TTS clause skipped/dropped (turnGen=${opts.turnGen}, ${opts.clause.length} chars)`,
        data: { turnGen: opts.turnGen, stepIndex: opts.stepIndex, chars: opts.clause.length },
      });
      return;
    }
    opts.onAccepted();
    logEvent({
      level: "debug",
      module: "tts",
      event: "tts.enqueue",
      ok: true,
      durationMs: Date.now() - t0,
      msg: `TTS enqueued (${opts.voice}, ${opts.clause.length} chars, turnGen=${opts.turnGen})`,
      data: {
        turnGen: opts.turnGen,
        stepIndex: opts.stepIndex,
        voice: opts.voice,
        chars: opts.clause.length,
        timingMode: opts.timingMode,
      },
    });
  } catch (err) {
    logEvent({
      level: "warn",
      module: "tts",
      event: "tts.enqueue_error",
      ok: false,
      durationMs: Date.now() - t0,
      msg: `TTS enqueue failed (turnGen=${opts.turnGen})`,
      data: {
        turnGen: opts.turnGen,
        stepIndex: opts.stepIndex,
        voice: opts.voice,
        chars: opts.clause.length,
      },
      error: err,
    });
  }
}
