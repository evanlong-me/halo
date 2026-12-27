import { Native } from "../../native";
import { logEvent } from "../system/logger";
import { settings } from "../../llm/providers";
import { isPrematureCompletionClaim, resolveBeatClauseInstruct, resolvePaceVoiceInstruct, StreamingSpeechChunker, type ParsedPointTag, type SpeechPace, type SpeechTimingMode } from "../voice";
import { isLocalSpeakerActive, nextLocalTurnGen } from "./audio-telemetry";
import { isCriticalMidActionSpeech, LiveSpeechBeatScheduler } from "./beat-scheduler";
import { VISUAL_COMPANION_TOOL_NAMES, type LocalSpeechPipelineOptions, type LocalSpeechTimingDecision } from "./speech-pipeline-types";

export { VISUAL_COMPANION_TOOL_NAMES, type LocalSpeechPipelineOptions, type LocalSpeechTimingDecision } from "./speech-pipeline-types";

export class LocalSpeechPipeline {
  readonly turnGen: number;
  readonly beatId: number;
  private readonly stepIndex: number;
  private readonly scheduler?: LiveSpeechBeatScheduler;
  private readonly defaultDroppable: boolean;
  private readonly deferPrematureCompletion: boolean;
  private readonly maxToolStepClauses?: number;
  private readonly isSpeakerActiveProbe?: () => boolean;
  private readonly timingWaitBudgetMs: number;
  private readonly enqueueSink: (
    turnGen: number,
    clause: string,
    voice: string,
    instruct: string,
  ) => Promise<boolean | void>;
  private cancelled = false;
  private interrupted = false;
  private toolCallStarted = false;
  private sawVisualToolCall = false;
  private sawNonVisualToolCall = false;
  private flushingFinal = false;
  private timingMode: SpeechTimingMode;
  private explicitLlmTimingMode: SpeechTimingMode | null = null;
  private turnPaceInstruct: string | null;
  private lockedBeatInstruct: string | null = null;
  private awaitingTimingDecision = false;
  private decisionWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPreDecisionClauses: Array<{ clause: string; toneInstruct: string | null }> = [];
  private emittedClauseCount = 0;
  private firedFirstClause = false;
  private spokenClauses: string[] = [];
  private dispatchedClauses: string[] = [];
  private supersededClauses: string[] = [];
  private heldClauses: Array<{ clause: string; toneInstruct: string | null }> = [];
  private visualHeldClauses: Array<{ clause: string; toneInstruct: string | null }> = [];
  private chunker: StreamingSpeechChunker;
  private contextHint: string;
  private enqueueChain: Promise<void> = Promise.resolve();
  private onSpeakingStart?: () => void;
  private onDisplayText?: (text: string) => void;
  private onFirstClause?: (beatId: number, clause: string) => void;
  private onClauseSuperseded?: (info: {
    beatId: number;
    droppedClause: string;
    dispatchedText: string;
  }) => void;

  constructor(opts: LocalSpeechPipelineOptions) {
    this.turnGen = opts.turnGen ?? opts.scheduler?.turnGen ?? nextLocalTurnGen();
    this.stepIndex = opts.stepIndex ?? 0;
    this.beatId = opts.beatId ?? this.stepIndex + 1;
    this.scheduler = opts.scheduler;
    this.defaultDroppable = opts.defaultDroppable ?? Boolean(opts.scheduler);
    this.deferPrematureCompletion = opts.deferPrematureCompletion ?? false;
    this.maxToolStepClauses = opts.maxToolStepClauses;
    this.isSpeakerActiveProbe = opts.isSpeakerActive;
    this.timingMode = opts.initialTimingMode ?? "concurrent";
    this.timingWaitBudgetMs = Math.max(0, Math.min(800, opts.timingWaitBudgetMs ?? 180));
    this.turnPaceInstruct = opts.turnPaceInstruct?.trim() || null;
    this.enqueueSink =
      opts.enqueueSink ??
      (async (turnGen, clause, voice, instruct) => {
        const res = await Native.voiceTtsEnqueue(turnGen, clause, voice, instruct);
        return res?.accepted !== false;
      });
    this.contextHint = opts.contextHint ?? "";
    this.onSpeakingStart = opts.onSpeakingStart;
    this.onDisplayText = opts.onDisplayText;
    this.onFirstClause = opts.onFirstClause;
    this.onClauseSuperseded = opts.onClauseSuperseded;

    if (opts.timingDecisionPromise) {
      this.awaitingTimingDecision = true;
      opts.timingDecisionPromise
        .then((decision) => {
          if (this.cancelled) return;
          if (decision) {
            this.applyTimingDecision(decision.timingMode, decision.pace);
          }
          this.settlePendingDecisionWait();
        })
        .catch(() => {
          if (this.cancelled) return;
          this.settlePendingDecisionWait();
        });
    }

    this.chunker = new StreamingSpeechChunker({
      onPoint: opts.onPoint,
      onTimingTag: (mode) => {
        if (this.cancelled) return;
        this.explicitLlmTimingMode = mode;
        // Explicit LLM `[TIMING:...]` tag resolves timing immediately without waiting for System One
        if (this.awaitingTimingDecision) {
          this.settlePendingDecisionWait();
        }
      },
      onClause: (clause, toneInstruct) => {
        if (this.cancelled) return;
        this.handleChunkerClause(clause, toneInstruct, this.flushingFinal);
      },
    });
  }

  private applyTimingDecision(mode: SpeechTimingMode, pace?: SpeechPace | null): void {
    this.timingMode = mode;
    if (!this.turnPaceInstruct && pace) {
      this.turnPaceInstruct = resolvePaceVoiceInstruct(pace);
    }
  }

  private clearDecisionWaitTimer(): void {
    if (this.decisionWaitTimer) {
      clearTimeout(this.decisionWaitTimer);
      this.decisionWaitTimer = null;
    }
  }

  private settlePendingDecisionWait(): void {
    this.clearDecisionWaitTimer();
    if (!this.awaitingTimingDecision) return;
    this.awaitingTimingDecision = false;
    if (this.cancelled || this.pendingPreDecisionClauses.length === 0) {
      this.pendingPreDecisionClauses = [];
      return;
    }
    const queued = this.pendingPreDecisionClauses.splice(0, this.pendingPreDecisionClauses.length);
    for (const item of queued) {
      this.handleResolvedClause(item.clause, item.toneInstruct, this.flushingFinal);
    }
  }

  getEffectiveTimingMode(): SpeechTimingMode {
    return this.explicitLlmTimingMode ?? this.timingMode;
  }

  getTurnPaceInstruct(): string | null {
    return this.turnPaceInstruct;
  }

  hasEnqueuedSpeech(): boolean {
    return this.emittedClauseCount > 0;
  }

  hasHeldVisualSpeech(): boolean {
    return this.visualHeldClauses.length > 0;
  }

  sawVisualCompanionTool(): boolean {
    return this.sawVisualToolCall;
  }

  /**
   * Releases narration clauses held during `visual_first` (or visual tool co-occurrence) right
   * AFTER the real cursor finished drawing `annotate_screen` or Halo Board finished rendering/drawing.
   */
  async releaseHeldVisualSpeech(): Promise<boolean> {
    if (this.cancelled || this.visualHeldClauses.length === 0) return false;
    const pending = this.visualHeldClauses.splice(0, this.visualHeldClauses.length);
    const beforeCount = this.emittedClauseCount;
    for (const item of pending) {
      if (this.cancelled) break;
      this.enqueueNow(item.clause, item.toneInstruct);
    }
    await this.enqueueChain;
    return this.emittedClauseCount > beforeCount;
  }

  getSpokenText(): string {
    return this.spokenClauses.join("").trim();
  }

  /** Text actually dispatched to TTS (excludes clauses naturally dropped via soft supersede). */
  getDispatchedText(): string {
    return this.dispatchedClauses.join("").trim();
  }

  getSupersededClauses(): string[] {
    return [...this.supersededClauses];
  }

  wasPartiallySuperseded(): boolean {
    return this.supersededClauses.length > 0;
  }

  getEnqueuedClauses(): string[] {
    return [...this.spokenClauses];
  }

  wasInterrupted(): boolean {
    return this.interrupted;
  }

  /**
   * Waits briefly for CoreAudio speech playback to begin after enqueueing a lead-in clause,
   * keeping spoken narration tightly synchronized ahead of GUI cursor actions without ever
   * blocking longer than `maxWaitMs`.
   */
  async waitForAudioStart(maxWaitMs = 520, signal?: AbortSignal): Promise<boolean> {
    if (this.cancelled || this.emittedClauseCount === 0) return false;
    await this.enqueueChain;
    if (this.cancelled || signal?.aborted) return false;
    const probe = this.isSpeakerActiveProbe ?? isLocalSpeakerActive;
    if (probe()) return true;
    const deadline = Date.now() + Math.max(40, maxWaitMs);
    while (!this.cancelled && !signal?.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 24));
      if (probe()) return true;
    }
    return probe();
  }

  private enqueueNow(clause: string, toneInstruct: string | null): void {
    const cleanClause = clause.trim();
    if (this.cancelled || !cleanClause) return;
    // Strictly honor the master "自动播报语音" switch across all live & side-channel pipelines.
    if (!settings().autoSpeakOutcome) return;
    if (!this.firedFirstClause) {
      this.firedFirstClause = true;
      try {
        this.onFirstClause?.(this.beatId, cleanClause);
      } catch {
        // Ignore observer errors
      }
    }
    this.emittedClauseCount += 1;
    this.spokenClauses.push(cleanClause);
    const voice = settings().localTtsVoice || "Vivian";
    // Maintain cohesive prosody within a beat (locking inferred base tone unless an explicit
    // `[TONE:...]` or strong emotional turn occurs), preserving smooth natural vocal continuity.
    const toneResolved = resolveBeatClauseInstruct({
      clause: cleanClause,
      explicitToneInstruct: toneInstruct,
      turnPaceInstruct: this.turnPaceInstruct,
      lockedBeatInstruct: this.lockedBeatInstruct,
      contextHint: this.contextHint,
      voiceId: voice,
    });
    this.lockedBeatInstruct = toneResolved.nextLockedBeatInstruct;
    const instruct = toneResolved.instruct;

    if (this.scheduler) {
      const droppable = this.defaultDroppable && !isCriticalMidActionSpeech(cleanClause);
      this.scheduler.enqueue({
        turnGen: this.turnGen,
        beatId: this.beatId,
        clause: cleanClause,
        voice,
        instruct,
        droppable,
        allowContinuityBridge: !toneInstruct?.trim(),
        onDispatched: (accepted) => {
          if (this.cancelled) return;
          if (!accepted) {
            logEvent({
              level: "debug",
              module: "tts",
              event: "tts.dropped",
              ok: true,
              msg: `TTS clause skipped/dropped (turnGen=${this.turnGen}, beat=${this.beatId}, ${cleanClause.length} chars)`,
              data: { turnGen: this.turnGen, stepIndex: this.stepIndex, beatId: this.beatId, chars: cleanClause.length },
            });
            return;
          }
          this.dispatchedClauses.push(cleanClause);
          logEvent({
            level: "debug",
            module: "tts",
            event: "tts.enqueue",
            ok: true,
            msg: `TTS dispatched (${voice}, ${cleanClause.length} chars, turnGen=${this.turnGen}, beat=${this.beatId})`,
            data: {
              turnGen: this.turnGen,
              stepIndex: this.stepIndex,
              beatId: this.beatId,
              voice,
              chars: cleanClause.length,
              droppable,
              timingMode: this.getEffectiveTimingMode(),
            },
          });
          this.onSpeakingStart?.();
        },
        onSuperseded: () => {
          this.supersededClauses.push(cleanClause);
          try {
            this.onClauseSuperseded?.({
              beatId: this.beatId,
              droppedClause: cleanClause,
              dispatchedText: this.getDispatchedText(),
            });
          } catch {
            // Ignore observer errors
          }
        },
      });
      return;
    }

    this.enqueueChain = this.enqueueChain
      .then(async () => {
        if (this.cancelled) return;
        const t0 = Date.now();
        try {
          const accepted = await this.enqueueSink(this.turnGen, cleanClause, voice, instruct);
          if (this.cancelled) return;
          if (accepted === false) {
            logEvent({
              level: "debug",
              module: "tts",
              event: "tts.dropped",
              ok: true,
              durationMs: Date.now() - t0,
              msg: `TTS clause skipped/dropped (turnGen=${this.turnGen}, ${cleanClause.length} chars)`,
              data: { turnGen: this.turnGen, stepIndex: this.stepIndex, chars: cleanClause.length },
            });
            return;
          }
          this.dispatchedClauses.push(cleanClause);
          logEvent({
            level: "debug",
            module: "tts",
            event: "tts.enqueue",
            ok: true,
            durationMs: Date.now() - t0,
            msg: `TTS enqueued (${voice}, ${cleanClause.length} chars, turnGen=${this.turnGen})`,
            data: {
              turnGen: this.turnGen,
              stepIndex: this.stepIndex,
              voice,
              chars: cleanClause.length,
              timingMode: this.getEffectiveTimingMode(),
            },
          });
          this.onSpeakingStart?.();
        } catch (err) {
          logEvent({
            level: "warn",
            module: "tts",
            event: "tts.enqueue_error",
            ok: false,
            durationMs: Date.now() - t0,
            msg: `TTS enqueue failed (turnGen=${this.turnGen})`,
            data: { turnGen: this.turnGen, stepIndex: this.stepIndex, voice, chars: cleanClause.length },
            error: err,
          });
        }
      })
      .catch(() => undefined);
  }

  private handleChunkerClause(
    clause: string,
    toneInstruct: string | null,
    isFinalFlush: boolean,
  ): void {
    if (this.cancelled || !clause.trim()) return;

    if (this.awaitingTimingDecision && !isFinalFlush) {
      this.pendingPreDecisionClauses.push({ clause, toneInstruct });
      if (!this.decisionWaitTimer) {
        if (this.timingWaitBudgetMs <= 0) {
          this.settlePendingDecisionWait();
        } else {
          this.decisionWaitTimer = setTimeout(() => {
            this.decisionWaitTimer = null;
            this.settlePendingDecisionWait();
          }, this.timingWaitBudgetMs);
        }
      }
      return;
    }

    this.handleResolvedClause(clause, toneInstruct, isFinalFlush);
  }

  private handleResolvedClause(
    clause: string,
    toneInstruct: string | null,
    isFinalFlush: boolean,
  ): void {
    if (this.cancelled || !clause.trim()) return;
    const effectiveMode = this.getEffectiveTimingMode();

    // `visual_first`: hold narration while streaming until visual drawing/board rendering finishes
    // (or release immediately on finish(false) if this turns out to be pure Q&A without visual tools).
    if (effectiveMode === "visual_first") {
      if (!isFinalFlush || (this.toolCallStarted && this.sawVisualToolCall)) {
        this.visualHeldClauses.push({ clause, toneInstruct });
        return;
      }
    }

    // Dynamic visual-sync guard: if a visual tool (`annotate_screen`)
    // already started before any clause was spoken, hold this beat's narration until drawing finishes!
    if (this.toolCallStarted && this.sawVisualToolCall && this.emittedClauseCount === 0) {
      this.visualHeldClauses.push({ clause, toneInstruct });
      return;
    }

    // `act_first` optimistic holding: buffer narration while waiting to see if this step calls tools.
    // If tools run, drop pre-action filler silently; if no tools run (pure Q&A), release cleanly on finish(false).
    if (effectiveMode === "act_first") {
      if (this.toolCallStarted) {
        return;
      }
      if (!isFinalFlush) {
        this.heldClauses.push({ clause, toneInstruct });
        return;
      }
    }

    // Lightweight premature-completion guard:
    // Allow natural full-duplex narration/chat WHILE operating the real mouse & keyboard freely,
    // and only hold/skip explicit "already done!" completion claims when tool calls are pending.
    if (this.deferPrematureCompletion && isPrematureCompletionClaim(clause)) {
      if (this.toolCallStarted) {
        return;
      }
      if (!isFinalFlush) {
        this.heldClauses.push({ clause, toneInstruct });
        return;
      }
    }

    // Generous safety cap so natural multi-clause talk-while-acting narration flows freely
    // without silently truncating mid-sentence or dropping the final flushed tail.
    if (this.toolCallStarted && (!isFinalFlush || this.maxToolStepClauses !== undefined)) {
      const maxClauses = this.maxToolStepClauses !== undefined ? this.maxToolStepClauses : 24;
      if (this.emittedClauseCount >= maxClauses) {
        return;
      }
    }

    this.enqueueNow(clause, toneInstruct);
  }

  /** Called immediately when the LLM SSE stream starts emitting a tool call. */
  markToolCallStarted(toolName?: string): void {
    const cleanName = typeof toolName === "string" ? toolName.trim() : "";
    if (cleanName) {
      if (VISUAL_COMPANION_TOOL_NAMES.has(cleanName)) {
        this.sawVisualToolCall = true;
      } else {
        this.sawNonVisualToolCall = true;
      }
    }
    const firstStart = !this.toolCallStarted;
    this.toolCallStarted = true;
    // Settle any pending pre-decision clauses now that tool execution is confirmed
    this.settlePendingDecisionWait();
    if (this.sawVisualToolCall && !this.sawNonVisualToolCall && this.heldClauses.length > 0) {
      // Preserve narration buffered before a visual tool call so it speaks cleanly right after drawing!
      this.visualHeldClauses.push(...this.heldClauses.splice(0, this.heldClauses.length));
    } else if (firstStart || this.sawNonVisualToolCall) {
      // Discard held `act_first` pre-action filler and premature completion claims;
      // normal `concurrent` / `speak_first` narration already enqueued continues smoothly.
      this.heldClauses = [];
    }
  }

  pushDelta(delta: string): string {
    if (this.cancelled) return this.chunker.displayText();
    const display = this.chunker.push(delta);
    if (display) {
      this.onDisplayText?.(display);
    }
    return display;
  }

  async finish(hasToolCalls = false, toolNames?: readonly string[]): Promise<string> {
    if (this.cancelled) return this.chunker.displayText();
    if (Array.isArray(toolNames)) {
      for (const tn of toolNames) {
        if (VISUAL_COMPANION_TOOL_NAMES.has(tn)) {
          this.sawVisualToolCall = true;
        } else if (tn) {
          this.sawNonVisualToolCall = true;
        }
      }
    }
    this.settlePendingDecisionWait();
    if (hasToolCalls) {
      this.markToolCallStarted();
    } else {
      if (this.heldClauses.length > 0) {
        const pending = this.heldClauses.splice(0, this.heldClauses.length);
        for (const item of pending) {
          this.enqueueNow(item.clause, item.toneInstruct);
        }
      }
      if (this.visualHeldClauses.length > 0) {
        const visualPending = this.visualHeldClauses.splice(0, this.visualHeldClauses.length);
        for (const item of visualPending) {
          this.enqueueNow(item.clause, item.toneInstruct);
        }
      }
    }
    this.flushingFinal = true;
    const display = this.chunker.flush();
    this.flushingFinal = false;
    if (!hasToolCalls) {
      if (this.heldClauses.length > 0) {
        const trailingPending = this.heldClauses.splice(0, this.heldClauses.length);
        for (const item of trailingPending) {
          this.enqueueNow(item.clause, item.toneInstruct);
        }
      }
      if (this.visualHeldClauses.length > 0) {
        const trailingVisual = this.visualHeldClauses.splice(0, this.visualHeldClauses.length);
        for (const item of trailingVisual) {
          this.enqueueNow(item.clause, item.toneInstruct);
        }
      }
      // Confirmed final reply / pure Q&A: protect all remaining clauses of this beat as must-deliver
      // and unlock prosodic coalescing so the wrap-up flows with natural warmth.
      this.scheduler?.promoteBeatToMustDeliver(this.beatId);
    } else if (!this.sawVisualToolCall && this.visualHeldClauses.length > 0) {
      // `visual_first` turn called a prep/search/read tool first (no visual tool in THIS step):
      // speak its non-premature transition cleanly instead of going awkwardly silent!
      const prepPending = this.visualHeldClauses.splice(0, this.visualHeldClauses.length);
      for (const item of prepPending) {
        if (this.deferPrematureCompletion && isPrematureCompletionClaim(item.clause)) continue;
        this.enqueueNow(item.clause, item.toneInstruct);
      }
    }
    if (display) {
      this.onDisplayText?.(display);
    }
    await this.enqueueChain;
    return display;
  }

  /**
   * Immediately speaks tool-supplied narration (e.g. `annotate_screen.spoken_text` or
   * `board_annotate.spoken_text`) on this step's shared `turnGen`, avoiding duplicate playback
   * if the assistant already spoke the same text during this step.
   */
  async speakImmediate(rawText: string): Promise<boolean> {
    if (this.cancelled || !settings().autoSpeakOutcome) return false;
    const cleaned = rawText.trim();
    if (!cleaned) return false;
    const alreadySpoken = this.getSpokenText();
    if (alreadySpoken && alreadySpoken.includes(cleaned)) {
      return false;
    }
    const beforeCount = this.emittedClauseCount;
    const directChunker = new StreamingSpeechChunker({
      onClause: (clause, toneInstruct) => {
        if (this.cancelled) return;
        this.enqueueNow(clause, toneInstruct);
      },
    });
    directChunker.push(cleaned);
    directChunker.flush();
    await this.enqueueChain;
    return this.emittedClauseCount > beforeCount;
  }

  cancel(opts?: { stopAudio?: boolean }): void {
    this.cancelled = true;
    this.interrupted = true;
    this.clearDecisionWaitTimer();
    this.pendingPreDecisionClauses = [];
    this.heldClauses = [];
    this.visualHeldClauses = [];
    if (this.scheduler) {
      this.scheduler.dropBeat(this.beatId);
    }
    if (opts?.stopAudio !== false) {
      void Native.voiceStopSpeak().catch(() => undefined);
    }
  }
}
