import { Native } from "../../native";
import { logEvent } from "../system/logger";
import { buildContinuityVoiceInstruct, hasStrongMoodShift, resolveBeatClauseInstruct } from "../voice";
import { activeSpeechSchedulers, getLocalSpeechBufferedMs, isLocalSpeakerActive, isLocalTtsSynthesizing, type LocalAudioTelemetrySnapshot } from "./audio-telemetry";
import { liveCtx, realtimeLiveActive } from "./state";

const CRITICAL_MID_ACTION_SPEECH_RE =
  /(?:[?？]\s*$|需要你|请你|请先|请确认|扫码|登录|验证码|密码|权限|授权|失败|出错|报错|异常|没找到|找不到|打不开|无法|卡住|被拦截|要不要|哪一个|哪种|\b(?:error|failed|unable|please\s+(?:confirm|log\s*in|sign\s*in|choose)|which\s+one)\b)/i;

/**
 * Returns true if a mid-action spoken clause conveys a genuine blocker, error, or question
 * requiring user attention (as opposed to redundant play-by-play click narration).
 */
export function isCriticalMidActionSpeech(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  return CRITICAL_MID_ACTION_SPEECH_RE.test(clean);
}

export interface ScheduledSpeechItem {
  id: number;
  turnGen: number;
  beatId: number;
  clause: string;
  voice: string;
  instruct: string;
  /** True for intermediate action narration that can be naturally dropped when a newer beat advances. */
  droppable: boolean;
  /** Whether a warm conversational continuity cue may be blended if this clause smoothly follows a soft supersede. */
  allowContinuityBridge?: boolean;
  onDispatched?: (accepted: boolean) => void;
  onSuperseded?: () => void;
}

export interface LiveSpeechBeatSchedulerOptions {
  turnGen: number;
  /** Lookahead watermark (ms of CoreAudio buffer left) before feeding next ephemeral clause (default 1050ms). */
  ephemeralLookaheadMs?: number;
  /** Lookahead watermark (ms of CoreAudio buffer left) before feeding next must-deliver clause (default 1450ms). */
  mustDeliverLookaheadMs?: number;
  /** Minimum hold (ms) right after dispatching a clause before dispatching another, preventing 30ms poll burst races. */
  inFlightHoldMs?: number;
  /** Max characters when prosodically coalescing consecutive must-deliver clauses of the same beat/tone. */
  mustDeliverCoalesceMaxChars?: number;
  /** Enable lightweight self-managed `voiceStreamPoll` pump when running outside an active live mic session (e.g. Control Mode). */
  enableStandalonePolling?: boolean;
  /** Optional callback notified on stabilized standalone speaking state transitions (for Control Mode cursor/UI). */
  onStandaloneSpeakingChange?: (speaking: boolean) => void;
  /** Optional audio telemetry probe override (for deterministic unit tests). */
  telemetryProbe?: () => LocalAudioTelemetrySnapshot;
  /** Optional dispatch sink override (defaults to `Native.voiceTtsEnqueue`). */
  dispatchSink?: (
    turnGen: number,
    clause: string,
    voice: string,
    instruct: string,
  ) => Promise<boolean | void>;
}

/**
 * Universal Human-Like Beat-Aware Shallow Speech Scheduler (通用节拍浅缓冲语音调度器):
 *
 * Works identically across ALL tools & modes (typing in Notes, drawing/writing on screen via
 * `annotate_screen`, clicking, browsing, Control Mode, Live Voice, PTT):
 * - Physical Slot A (In-Flight): The single short clause currently synthesizing or playing in CoreAudio.
 *   Never hard-cut by Halo's own step transitions — always finishes landing smoothly with full cadence.
 * - Physical Slot B (Pending Queue): Un-dispatched clauses held in memory with `(beatId, droppable)`.
 *   Fed just-in-time via predictive lookahead (`!ttsInFlight && bufferedMs <= lookaheadMs`) so Qwen3-TTS's
 *   ~500ms TTFA lands seamlessly before CoreAudio drains (zero dead-air gap, zero premature GPU flooding).
 * - Natural Self-Cancellation (`supersedeOlderBeats`): When Halo advances to a new beat (new speech or
 *   new visible desktop action), Slot A finishes naturally while stale un-dispatched `droppable` clauses
 *   from older beats are silently dropped in 0ms — keeping voice & hands effortlessly aligned like a human.
 * - Must-Deliver Protection: Final replies, questions, errors, and alerts are never silently dropped, and
 *   consecutive `must_deliver` clauses with the same tone coalesce up to 68 chars for warm prosodic flow.
 */
export class LiveSpeechBeatScheduler {
  readonly turnGen: number;
  private readonly ephemeralLookaheadMs: number;
  private readonly mustDeliverLookaheadMs: number;
  private readonly inFlightHoldMs: number;
  private readonly mustDeliverCoalesceMaxChars: number;
  private readonly enableStandalonePolling: boolean;
  private readonly onStandaloneSpeakingChange?: (speaking: boolean) => void;
  private readonly telemetryProbe: () => LocalAudioTelemetrySnapshot;
  private readonly dispatchSink: (
    turnGen: number,
    clause: string,
    voice: string,
    instruct: string,
  ) => Promise<boolean | void>;

  private seq = 0;
  private dispatchCount = 0;
  private activeBeatId = 0;
  private pending: ScheduledSpeechItem[] = [];
  private dispatching = false;
  private inFlightHoldUntilMs = 0;
  private sawSynthActiveSinceDispatch = false;
  private bufferedMsAtDispatch = 0;
  private hadRecentSupersede = false;
  private cancelled = false;
  private disposed = false;
  private autoDisposeWhenIdle = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private standalonePollTimer: ReturnType<typeof setInterval> | null = null;
  private standaloneObservedBusy = false;
  private standaloneReportedSpeaking = false;
  private standaloneHoldUntilMs = 0;
  private standaloneLastAudio: LocalAudioTelemetrySnapshot = {
    speaking: false,
    ttsInFlight: false,
    bufferedMs: 0,
  };

  constructor(opts: LiveSpeechBeatSchedulerOptions) {
    this.turnGen = opts.turnGen;
    this.ephemeralLookaheadMs = Math.max(250, opts.ephemeralLookaheadMs ?? 1050);
    this.mustDeliverLookaheadMs = Math.max(this.ephemeralLookaheadMs, opts.mustDeliverLookaheadMs ?? 1450);
    this.inFlightHoldMs = Math.max(0, opts.inFlightHoldMs ?? 220);
    this.mustDeliverCoalesceMaxChars = Math.max(24, opts.mustDeliverCoalesceMaxChars ?? 68);
    this.enableStandalonePolling = Boolean(opts.enableStandalonePolling);
    this.onStandaloneSpeakingChange = opts.onStandaloneSpeakingChange;
    this.telemetryProbe =
      opts.telemetryProbe ??
      (() =>
        this.enableStandalonePolling && !realtimeLiveActive()
          ? this.standaloneLastAudio
          : {
              speaking: liveCtx.latestSpeakerActive,
              ttsInFlight: liveCtx.latestTtsInFlight,
              bufferedMs: liveCtx.latestBufferedMs,
            });
    this.dispatchSink =
      opts.dispatchSink ??
      (async (turnGen, clause, voice, instruct) => {
        const res = await Native.voiceTtsEnqueue(turnGen, clause, voice, instruct);
        return res?.accepted !== false;
      });
    activeSpeechSchedulers.add(this);
  }

  hasPendingWork(): boolean {
    if (this.cancelled || this.disposed) return false;
    if (this.pending.length > 0 || this.dispatching) return true;
    // Bridge the brief IPC window right after dispatching the final clause until
    // `voiceStreamPoll` observes `ttsInFlight` / `speaking` / `bufferedMs` from Rust.
    if (!this.sawSynthActiveSinceDispatch && Date.now() < this.inFlightHoldUntilMs) {
      return true;
    }
    return false;
  }

  getPendingCount(): number {
    return this.pending.length;
  }

  getDispatchCount(): number {
    return this.dispatchCount;
  }

  hasQueuedWorkBeforeBeat(beatId: number): boolean {
    if (this.cancelled || this.disposed) return false;
    return this.pending.some((item) => item.beatId < beatId);
  }

  getActiveBeatId(): number {
    return this.activeBeatId;
  }

  enqueue(input: Omit<ScheduledSpeechItem, "id">): number {
    if (this.cancelled || this.disposed || !input.clause.trim()) return 0;
    const id = ++this.seq;
    this.activeBeatId = Math.max(this.activeBeatId, input.beatId);
    this.pending.push({
      ...input,
      id,
      clause: input.clause.trim(),
    });
    if (this.enableStandalonePolling && !realtimeLiveActive()) {
      this.ensureStandalonePollTimer();
    }
    void this.pump();
    return id;
  }

  /**
   * Natural self-cancellation on beat advance:
   * Leaves the currently playing / synthesizing short clause (Slot A) untouched so it lands smoothly,
   * while silently dropping un-dispatched `droppable` clauses from older beats (`beatId < newBeatId`).
   */
  supersedeOlderBeats(newBeatId: number, reason = "beat_advance"): {
    droppedCount: number;
    droppedClauses: string[];
  } {
    if (this.cancelled || this.disposed) {
      return { droppedCount: 0, droppedClauses: [] };
    }
    this.activeBeatId = Math.max(this.activeBeatId, newBeatId);
    const kept: ScheduledSpeechItem[] = [];
    const dropped: ScheduledSpeechItem[] = [];
    for (const item of this.pending) {
      if (item.beatId < newBeatId && item.droppable) {
        dropped.push(item);
      } else {
        kept.push(item);
      }
    }
    this.pending = kept;
    const droppedClauses: string[] = [];
    for (const item of dropped) {
      droppedClauses.push(item.clause);
      try {
        item.onSuperseded?.();
      } catch {
        // Never break scheduler state from observer callback
      }
    }
    if (dropped.length > 0) {
      this.hadRecentSupersede = true;
      logEvent({
        level: "debug",
        module: "tts",
        event: "tts.soft_supersede",
        ok: true,
        msg: `Naturally dropped ${dropped.length} stale queued clause(s) on beat ${newBeatId} (${reason})`,
        data: {
          turnGen: this.turnGen,
          newBeatId,
          reason,
          droppedCount: dropped.length,
          remainingPending: this.pending.length,
        },
      });
    }
    if (this.pending.length > 0) {
      void this.pump();
    }
    return { droppedCount: dropped.length, droppedClauses };
  }

  /**
   * Drops all un-dispatched clauses belonging to a specific beat (e.g. when a step is aborted).
   */
  dropBeat(beatId: number): number {
    if (this.pending.length === 0) return 0;
    const kept: ScheduledSpeechItem[] = [];
    let droppedCount = 0;
    for (const item of this.pending) {
      if (item.beatId === beatId) {
        droppedCount += 1;
        try {
          item.onSuperseded?.();
        } catch {
          // Ignore observer errors
        }
      } else {
        kept.push(item);
      }
    }
    this.pending = kept;
    return droppedCount;
  }

  /**
   * Upgrades all queued clauses of `beatId` to `must_deliver` (non-droppable) once we confirm
   * the step is a final wrap-up or pure Q&A reply with zero pending tool calls.
   */
  promoteBeatToMustDeliver(beatId: number): void {
    let changed = false;
    for (const item of this.pending) {
      if (item.beatId === beatId && item.droppable) {
        item.droppable = false;
        changed = true;
      }
    }
    if (changed && this.pending.length > 0) {
      void this.pump();
    }
  }

  /** Reactive telemetry push from 30ms `voiceStreamPoll` (or unit tests). */
  onAudioTelemetry(snapshot: LocalAudioTelemetrySnapshot): void {
    if (this.cancelled || this.disposed) return;
    if (snapshot.ttsInFlight || snapshot.speaking || snapshot.bufferedMs > 0) {
      this.sawSynthActiveSinceDispatch = true;
    }
    if (this.pending.length > 0) {
      void this.pump(snapshot);
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetry(delayMs = 35): void {
    if (this.cancelled || this.disposed || this.retryTimer || this.pending.length === 0) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.pump();
    }, Math.max(15, delayMs));
  }

  private stopStandalonePollTimer(): void {
    if (this.standalonePollTimer) {
      clearInterval(this.standalonePollTimer);
      this.standalonePollTimer = null;
    }
  }

  private resetStandaloneLiveCtx(): void {
    if (this.enableStandalonePolling && !realtimeLiveActive()) {
      liveCtx.latestSpeakerActive = false;
      liveCtx.latestTtsInFlight = false;
      liveCtx.latestBufferedMs = 0;
    }
  }

  private setStandaloneReportedSpeaking(next: boolean): void {
    if (this.standaloneReportedSpeaking === next) return;
    this.standaloneReportedSpeaking = next;
    if (!next) {
      this.standaloneHoldUntilMs = 0;
    }
    try {
      this.onStandaloneSpeakingChange?.(next);
    } catch {
      // Ignore observer errors
    }
  }

  /**
   * Processes one standalone `voiceStreamPoll` telemetry snapshot with a 750ms inter-clause
   * speaking hold so cursor/UI status does not flicker across brief synthesis/IPC handoffs.
   * Returns true when playback has completely drained and the standalone poll timer can stop.
   */
  applyStandaloneAudioSnapshot(snap: LocalAudioTelemetrySnapshot, nowMs = Date.now()): boolean {
    this.standaloneLastAudio = snap;
    if (!realtimeLiveActive()) {
      liveCtx.latestSpeakerActive = snap.speaking;
      liveCtx.latestTtsInFlight = snap.ttsInFlight;
      liveCtx.latestBufferedMs = snap.bufferedMs;
    }
    if (snap.speaking || snap.ttsInFlight || snap.bufferedMs > 0) {
      this.standaloneObservedBusy = true;
    }
    this.onAudioTelemetry(snap);
    if (snap.speaking) {
      this.standaloneHoldUntilMs = nowMs + 750;
    }
    const bridgingClause =
      !snap.speaking &&
      this.standaloneReportedSpeaking &&
      nowMs < this.standaloneHoldUntilMs &&
      (snap.ttsInFlight || this.hasPendingWork());
    const effectiveSpeaking = snap.speaking || bridgingClause;
    this.setStandaloneReportedSpeaking(effectiveSpeaking);
    if (
      this.pending.length === 0 &&
      !this.dispatching &&
      this.standaloneObservedBusy &&
      !snap.speaking &&
      !snap.ttsInFlight &&
      snap.bufferedMs === 0
    ) {
      this.setStandaloneReportedSpeaking(false);
      this.resetStandaloneLiveCtx();
      return true;
    }
    return false;
  }

  private ensureStandalonePollTimer(): void {
    if (this.standalonePollTimer || this.cancelled || this.disposed) return;
    this.standaloneObservedBusy = false;
    this.standalonePollTimer = setInterval(() => {
      if (this.cancelled || realtimeLiveActive()) {
        if (this.standaloneReportedSpeaking) {
          this.setStandaloneReportedSpeaking(false);
        }
        this.resetStandaloneLiveCtx();
        this.stopStandalonePollTimer();
        if (this.autoDisposeWhenIdle) {
          this.disposed = true;
        }
        return;
      }
      void Native.voiceStreamPoll()
        .then((poll) => {
          if (this.cancelled || realtimeLiveActive()) {
            if (this.standaloneReportedSpeaking) {
              this.setStandaloneReportedSpeaking(false);
            }
            this.resetStandaloneLiveCtx();
            this.stopStandalonePollTimer();
            if (this.autoDisposeWhenIdle) {
              this.disposed = true;
            }
            return;
          }
          const snap: LocalAudioTelemetrySnapshot = {
            speaking: Boolean(poll?.speaking),
            ttsInFlight: Boolean(poll?.ttsInFlight),
            bufferedMs: typeof poll?.bufferedMs === "number" ? Math.max(0, poll.bufferedMs) : 0,
          };
          const drained = this.applyStandaloneAudioSnapshot(snap);
          if (drained) {
            this.stopStandalonePollTimer();
            if (this.autoDisposeWhenIdle) {
              this.disposed = true;
            }
          }
        })
        .catch(() => undefined);
    }, 45);
  }

  /**
   * Attempts to feed the next single clause (or coalesced `must_deliver` phrase) into TTS
   * whenever GPU synthesis is free and CoreAudio buffer is within the predictive lookahead window.
   */
  async pump(overrideSnap?: LocalAudioTelemetrySnapshot): Promise<void> {
    if (this.cancelled || this.disposed || this.dispatching || this.pending.length === 0) {
      return;
    }
    const snap = overrideSnap ?? this.telemetryProbe();
    if (snap.ttsInFlight) {
      this.sawSynthActiveSinceDispatch = true;
      this.scheduleRetry(35);
      return;
    }

    const now = Date.now();
    if (now < this.inFlightHoldUntilMs) {
      const synthCompletedQuickly =
        this.sawSynthActiveSinceDispatch || snap.bufferedMs > this.bufferedMsAtDispatch + 120;
      if (!synthCompletedQuickly) {
        this.scheduleRetry(Math.min(45, this.inFlightHoldUntilMs - now + 8));
        return;
      }
    }

    const head = this.pending[0];
    if (!head) return;
    const lookaheadMs = head.droppable ? this.ephemeralLookaheadMs : this.mustDeliverLookaheadMs;
    if ((snap.speaking || snap.bufferedMs > 0) && snap.bufferedMs > lookaheadMs) {
      const waitHint = Math.max(30, Math.min(120, Math.round((snap.bufferedMs - lookaheadMs) * 0.5)));
      this.scheduleRetry(waitHint);
      return;
    }

    this.clearRetryTimer();
    this.dispatching = true;
    const primary = this.pending.shift()!;
    const batchItems: ScheduledSpeechItem[] = [primary];
    let mergedClause = primary.clause;

    // For `must_deliver` replies (final summary / pure Q&A), coalesce adjacent short clauses
    // sharing identical `(turnGen, beatId, voice, instruct)` for richer multi-clause prosody.
    if (!primary.droppable) {
      while (this.pending.length > 0) {
        const nxt = this.pending[0];
        if (
          !nxt ||
          nxt.droppable ||
          nxt.turnGen !== primary.turnGen ||
          nxt.beatId !== primary.beatId ||
          nxt.voice !== primary.voice ||
          nxt.instruct !== primary.instruct
        ) {
          break;
        }
        if (mergedClause.length + nxt.clause.length > this.mustDeliverCoalesceMaxChars) {
          break;
        }
        this.pending.shift();
        batchItems.push(nxt);
        const needsSpace =
          /[A-Za-z0-9]$/.test(mergedClause) && /^[A-Za-z0-9]/.test(nxt.clause);
        mergedClause = needsSpace ? `${mergedClause} ${nxt.clause}` : `${mergedClause}${nxt.clause}`;
      }
    }

    let finalInstruct = primary.instruct;
    if (this.hadRecentSupersede) {
      if (primary.allowContinuityBridge !== false && !hasStrongMoodShift(mergedClause)) {
        finalInstruct = buildContinuityVoiceInstruct(primary.instruct);
      }
      this.hadRecentSupersede = false;
    }

    this.sawSynthActiveSinceDispatch = false;
    this.bufferedMsAtDispatch = snap.bufferedMs;

    try {
      const res = await this.dispatchSink(
        primary.turnGen,
        mergedClause,
        primary.voice,
        finalInstruct,
      );
      const accepted = res !== false && !this.cancelled && !this.disposed;
      if (accepted) {
        this.dispatchCount += 1;
        if (this.inFlightHoldMs > 0) {
          this.inFlightHoldUntilMs = Date.now() + this.inFlightHoldMs;
        }
      }
      for (const item of batchItems) {
        try {
          item.onDispatched?.(accepted);
        } catch {
          // Ignore observer errors
        }
      }
    } catch {
      for (const item of batchItems) {
        try {
          item.onDispatched?.(false);
        } catch {
          // Ignore observer errors
        }
      }
    } finally {
      this.dispatching = false;
      if (!this.cancelled && !this.disposed) {
        if (this.pending.length > 0) {
          this.scheduleRetry(this.inFlightHoldMs > 0 ? 35 : 15);
        } else if (this.autoDisposeWhenIdle) {
          this.disposeWhenIdle();
        }
      }
    }
  }

  /** Hard-cancels all pending clauses (used on real user barge-in or session stop). */
  cancelAll(): void {
    this.cancelled = true;
    this.clearRetryTimer();
    this.stopStandalonePollTimer();
    if (this.standaloneReportedSpeaking) {
      this.setStandaloneReportedSpeaking(false);
    }
    this.resetStandaloneLiveCtx();
    const dropped = this.pending.splice(0, this.pending.length);
    for (const item of dropped) {
      try {
        item.onSuperseded?.();
      } catch {
        // Ignore observer errors
      }
    }
    activeSpeechSchedulers.delete(this);
  }

  /** Cleanly releases the scheduler once its turn has finished draining (without interrupting audio). */
  disposeWhenIdle(): void {
    this.autoDisposeWhenIdle = true;
    if (this.pending.length === 0 && !this.dispatching) {
      this.clearRetryTimer();
      activeSpeechSchedulers.delete(this);
      if (!this.standalonePollTimer) {
        this.disposed = true;
        if (this.standaloneReportedSpeaking) {
          this.setStandaloneReportedSpeaking(false);
        }
        this.resetStandaloneLiveCtx();
      } else if (!this.standaloneObservedBusy && !this.standaloneReportedSpeaking) {
        this.disposed = true;
        this.stopStandalonePollTimer();
        this.resetStandaloneLiveCtx();
      }
    }
  }
}
