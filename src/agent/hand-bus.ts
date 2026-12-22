/**
 * Universal Dual-Slot Hand Motor Bus (`HandMotorBus`) — exact architectural mirror of
 * `LiveSpeechBeatScheduler`, governing ALL physical desktop hand actions (clicking, dragging,
 * curving/sketching, scrolling, typing, screen annotation) under one continuous, interruptible,
 * always-observed motor scheduling layer.
 *
 * Design principles:
 *  - Slot A (In-Flight): The single currently executing physical micro-action (e.g. a 125Hz curved
 *    brushstroke, click, or scroll), tracked with live proprioception (`beatId`, `toolName`,
 *    `weight`, `startedAtMs`).
 *  - Slot B (Pending Queue): Upcoming micro-actions queued for `<1ms` seamless chaining.
 *  - Soft Supersede (`supersedeOlderBeats`): Mirrors mouth soft-supersede — drops stale queued
 *    Slot B micro-actions silently and, when `softLiftActive` is enabled on a continuous stroke,
 *    invokes `softLiftSink()` (`Native.softFinishActiveStroke`) so the brush smoothly feathers
 *    pressure to 0 over ~64ms and lifts `MouseUp` cleanly instead of executing stale strokes blind.
 *  - Hard Abort (`hardAbort`): Instant release for user mouse takeover, Esc, or session stop.
 */

export type BrushWeight = "light" | "medium" | "heavy";

export interface HandMotorSlotItem<T = unknown> {
  id: string;
  beatId: number;
  toolName: string;
  label?: string;
  weight?: BrushWeight;
  /** True for continuous strokes/drags that support graceful ~64ms feather lift-off. */
  softLiftCapable: boolean;
  /** True when this queued item may be silently replaced if newer live vision/intent supersedes it. */
  interruptible: boolean;
  execute: () => Promise<T>;
}

export interface HandMotorOutcome<T = unknown> {
  status: "executed" | "superseded" | "aborted" | "error";
  value?: T;
  error?: unknown;
  softLifted?: boolean;
  durationMs: number;
}

export interface HandProprioceptionSnapshot {
  busy: boolean;
  activeTool: string | null;
  activeBeatId: number | null;
  activeWeight: BrushWeight | null;
  activeElapsedMs: number;
  pendingCount: number;
  lastSoftLiftReason: string | null;
}

export interface HandMotorBusOptions {
  /** Graceful ~64ms stroke lift hook (e.g. `Native.softFinishActiveStroke`). */
  softLiftSink?: () => Promise<unknown> | void;
  /** Immediate hard cancellation hook (e.g. `Native.cancelActiveExecution`). */
  hardAbortSink?: () => Promise<unknown> | void;
  /** Called whenever Slot A starts or finishes a physical action (couples to `LiveVisualSyncController`). */
  onSlotChange?: (snapshot: HandProprioceptionSnapshot) => void;
}

const SOFT_LIFT_CAPABLE_TOOLS = new Set(["mouse_sketch", "mouse_drag", "annotate_screen"]);

export function isSoftLiftCapableTool(toolName: string): boolean {
  return SOFT_LIFT_CAPABLE_TOOLS.has(toolName);
}

interface InternalQueueEntry<T> {
  item: HandMotorSlotItem<T>;
  resolve: (outcome: HandMotorOutcome<T>) => void;
}

export class HandMotorBus {
  private readonly softLiftSink?: () => Promise<unknown> | void;
  private readonly hardAbortSink?: () => Promise<unknown> | void;
  private readonly onSlotChange?: (snapshot: HandProprioceptionSnapshot) => void;

  /** Slot A: currently executing physical micro-action. */
  private inFlight: {
    item: HandMotorSlotItem<unknown>;
    startedAtMs: number;
    softLifted: boolean;
  } | null = null;

  /** Slot B: queued micro-actions awaiting Slot A completion. */
  private readonly pending: Array<InternalQueueEntry<unknown>> = [];
  private draining = false;
  private lastSoftLiftReason: string | null = null;

  constructor(opts: HandMotorBusOptions = {}) {
    this.softLiftSink = opts.softLiftSink;
    this.hardAbortSink = opts.hardAbortSink;
    this.onSlotChange = opts.onSlotChange;
  }

  /**
   * Enqueues a physical micro-action into the dual-slot motor bus and resolves when it finishes,
   * is superseded by a newer beat, or is hard-aborted.
   */
  enqueue<T>(item: HandMotorSlotItem<T>): Promise<HandMotorOutcome<T>> {
    return new Promise<HandMotorOutcome<T>>((resolve) => {
      this.pending.push({
        item: item as HandMotorSlotItem<unknown>,
        resolve: resolve as (outcome: HandMotorOutcome<unknown>) => void,
      });
      this.notifyState();
      if (!this.draining) {
        void this.drain();
      }
    });
  }

  /**
   * Mirrors `LiveSpeechBeatScheduler.supersedeOlderBeats`:
   *  - Drops every queued interruptible Slot B micro-action from beats `< minKeepBeatId`.
   *  - Optionally triggers a graceful ~64ms feather lift-off on Slot A when live vision detects
   *    an unexpected mid-action shift or the user steers mid-stroke.
   */
  supersedeOlderBeats(
    minKeepBeatId: number,
    opts?: { softLiftActive?: boolean; reason?: string },
  ): { droppedPending: number; softLiftedActive: boolean } {
    let droppedPending = 0;
    let i = 0;
    while (i < this.pending.length) {
      const entry = this.pending[i];
      if (entry.item.interruptible && entry.item.beatId < minKeepBeatId) {
        this.pending.splice(i, 1);
        droppedPending += 1;
        entry.resolve({ status: "superseded", durationMs: 0 });
      } else {
        i += 1;
      }
    }

    let softLiftedActive = false;
    if (
      opts?.softLiftActive &&
      this.inFlight &&
      this.inFlight.item.beatId < minKeepBeatId &&
      this.inFlight.item.softLiftCapable &&
      !this.inFlight.softLifted
    ) {
      this.inFlight.softLifted = true;
      softLiftedActive = true;
      this.lastSoftLiftReason = opts.reason?.trim() || "live_visual_or_voice_steer";
      try {
        void this.softLiftSink?.();
      } catch {
        // Ignore best-effort soft-lift sink failures
      }
    }

    if (droppedPending > 0 || softLiftedActive) {
      this.notifyState();
    }
    return { droppedPending, softLiftedActive };
  }

  /** Immediately clears Slot B and fires hard cancellation for user takeover / stop. */
  hardAbort(reason = "hard_abort"): number {
    let dropped = 0;
    while (this.pending.length > 0) {
      const entry = this.pending.shift()!;
      dropped += 1;
      entry.resolve({ status: "aborted", durationMs: 0 });
    }
    this.lastSoftLiftReason = reason;
    try {
      void this.hardAbortSink?.();
    } catch {
      // Ignore best-effort abort failures
    }
    this.notifyState();
    return dropped;
  }

  /** Returns live hand proprioception state for brain telemetry & visual-sync coordination. */
  getSnapshot(nowMs = Date.now()): HandProprioceptionSnapshot {
    return {
      busy: this.inFlight !== null,
      activeTool: this.inFlight?.item.toolName ?? null,
      activeBeatId: this.inFlight?.item.beatId ?? null,
      activeWeight: this.inFlight?.item.weight ?? null,
      activeElapsedMs: this.inFlight ? Math.max(0, nowMs - this.inFlight.startedAtMs) : 0,
      pendingCount: this.pending.length,
      lastSoftLiftReason: this.lastSoftLiftReason,
    };
  }

  consumeLastSoftLiftReason(): string | null {
    const r = this.lastSoftLiftReason;
    this.lastSoftLiftReason = null;
    return r;
  }

  formatTelemetry(nowMs = Date.now()): string {
    const snap = this.getSnapshot(nowMs);
    if (!snap.busy && snap.pendingCount === 0 && !snap.lastSoftLiftReason) {
      return "";
    }
    const parts: string[] = [];
    if (snap.busy && snap.activeTool) {
      const weightPart = snap.activeWeight ? `, weight=${snap.activeWeight}` : "";
      parts.push(
        `hand=active(${snap.activeTool}${weightPart}, elapsed=${snap.activeElapsedMs}ms, queued=${snap.pendingCount})`,
      );
    } else if (snap.pendingCount > 0) {
      parts.push(`hand=queued(${snap.pendingCount})`);
    }
    if (snap.lastSoftLiftReason) {
      parts.push(`hand_soft_lift="${snap.lastSoftLiftReason}"`);
    }
    return parts.length > 0 ? `[${parts.join(" · ")}]` : "";
  }

  private notifyState(): void {
    this.onSlotChange?.(this.getSnapshot());
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.pending.length > 0) {
        const entry = this.pending.shift()!;
        const startedAtMs = Date.now();
        this.inFlight = {
          item: entry.item,
          startedAtMs,
          softLifted: false,
        };
        this.notifyState();

        try {
          const value = await entry.item.execute();
          const durationMs = Math.max(0, Date.now() - startedAtMs);
          const wasSoftLifted = Boolean(this.inFlight?.softLifted);
          this.inFlight = null;
          this.notifyState();
          entry.resolve({
            status: "executed",
            value,
            softLifted: wasSoftLifted,
            durationMs,
          });
        } catch (err) {
          const durationMs = Math.max(0, Date.now() - startedAtMs);
          const wasSoftLifted = Boolean(this.inFlight?.softLifted);
          this.inFlight = null;
          this.notifyState();
          entry.resolve({
            status: "error",
            error: err,
            softLifted: wasSoftLifted,
            durationMs,
          });
        }
      }
    } finally {
      this.inFlight = null;
      this.draining = false;
      this.notifyState();
    }
  }
}
