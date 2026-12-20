/**
 * Low-latency Streaming ActionQueue (async command queue + 3-stage timing telemetry).
 *
 * Overlaps LLM token decoding with local desktop/tool execution:
 *  - As soon as `callModel` emits a fully-formed tool call via `onToolCallReady` during SSE
 *    streaming, eligible actions enqueue immediately instead of idling until `[DONE]`.
 *  - Executes actions sequentially in strict arrival order (keeping desktop focus & mouse
 *    state deterministic), while gating every item against `InputGuard` epoch freshness,
 *    Fast/Slow Dual-Loop GUI chaining rules, and abort/human-takeover signals.
 *  - Captures exact per-command timings (`receivedAtMs`, `readyToStartMs`, `executionMs`) so
 *    adjacent actions transition in <1ms with zero inter-action cloud wait.
 */

import type { ToolCall } from "../llm/client";
import type { InputGuard } from "./input-guard";

export const MAX_ACTION_QUEUE_DEPTH = 256;

export interface ActionTiming {
  commandId: string;
  toolName: string;
  receivedAtMs: number;
  startedAtMs: number;
  finishedAtMs: number;
  readyToStartMs: number;
  executionMs: number;
}

export interface QueuedActionResult<T> {
  status: "executed" | "deferred" | "stale" | "cancelled" | "error";
  value?: T;
  error?: unknown;
  staleReason?: string;
  timing: ActionTiming;
}

export interface ActionQueueOptions<T> {
  guard: InputGuard;
  signal?: AbortSignal;
  /** Called right before executing each queued item; return `true` to defer (slow-loop barrier). */
  shouldDefer?: (tc: ToolCall) => boolean;
  /** Predicate deciding whether a streamed tool call is allowed to start speculatively before SSE ends. */
  canStreamExecute?: (tc: ToolCall) => boolean;
  /** Actual tool executor callback. */
  executor: (tc: ToolCall) => Promise<T>;
  /** Optional observer invoked whenever a queued item finishes executing. */
  onActionSettled?: (tc: ToolCall, result: QueuedActionResult<T>) => void;
}

interface QueueEntry<T> {
  tc: ToolCall;
  epoch: number;
  receivedAtMs: number;
  resolve: (res: QueuedActionResult<T>) => void;
}

export class StreamingActionQueue<T> {
  private readonly guard: InputGuard;
  private readonly signal?: AbortSignal;
  private readonly shouldDefer?: (tc: ToolCall) => boolean;
  private readonly canStreamExecute?: (tc: ToolCall) => boolean;
  private readonly executor: (tc: ToolCall) => Promise<T>;
  private readonly onActionSettled?: (tc: ToolCall, result: QueuedActionResult<T>) => void;

  private readonly pending: Array<QueueEntry<T>> = [];
  private readonly promises = new Map<string, Promise<QueuedActionResult<T>>>();
  private readonly settled = new Map<string, QueuedActionResult<T>>();
  private draining = false;
  private halted = false;
  private haltReason: "cancelled" | "deferred" | "stale" | null = null;
  private haltDetail: string | undefined;

  constructor(opts: ActionQueueOptions<T>) {
    this.guard = opts.guard;
    this.signal = opts.signal;
    this.shouldDefer = opts.shouldDefer;
    this.canStreamExecute = opts.canStreamExecute;
    this.executor = opts.executor;
    this.onActionSettled = opts.onActionSettled;
  }

  get size(): number {
    return this.pending.length;
  }

  get hasStreamedActions(): boolean {
    return this.promises.size > 0;
  }

  has(toolCallId: string): boolean {
    return this.promises.has(toolCallId);
  }

  getPromise(toolCallId: string): Promise<QueuedActionResult<T>> | undefined {
    return this.promises.get(toolCallId);
  }

  getSettled(toolCallId: string): QueuedActionResult<T> | undefined {
    return this.settled.get(toolCallId);
  }

  /**
   * Enqueues a freshly-decoded tool call from SSE streaming.
   * Returns `false` if this tool call should wait for post-stream batch scheduling
   * (e.g. parallel read-only group, invalid JSON, or speech-gated visual tool).
   */
  enqueueFromStream(tc: ToolCall, nowMs = Date.now()): boolean {
    if (!tc.id || !tc.name || tc.parseError) return false;
    if (this.promises.has(tc.id)) return true;
    if (this.pending.length >= MAX_ACTION_QUEUE_DEPTH) return false;
    if (this.canStreamExecute && !this.canStreamExecute(tc)) return false;

    const epoch = this.guard.currentEpoch;
    const p = new Promise<QueuedActionResult<T>>((resolve) => {
      const wrappedResolve = (res: QueuedActionResult<T>) => {
        this.settled.set(tc.id, res);
        this.onActionSettled?.(tc, res);
        resolve(res);
      };

      if (this.signal?.aborted) {
        wrappedResolve({
          status: "cancelled",
          timing: makeZeroTiming(tc, nowMs),
        });
        return;
      }

      if (this.halted && this.haltReason) {
        wrappedResolve({
          status: this.haltReason,
          staleReason: this.haltDetail,
          timing: makeZeroTiming(tc, nowMs),
        });
        return;
      }

      this.pending.push({
        tc,
        epoch,
        receivedAtMs: nowMs,
        resolve: wrappedResolve,
      });
    });

    this.promises.set(tc.id, p);
    if (!this.draining) {
      void this.drain();
    }
    return true;
  }

  /** Halts all queued (not-yet-started) items immediately, e.g. on human takeover or steering. */
  haltPending(reason: "cancelled" | "deferred" | "stale", detail?: string): void {
    this.halted = true;
    this.haltReason = reason;
    this.haltDetail = detail;
    const now = Date.now();
    while (this.pending.length > 0) {
      const item = this.pending.shift()!;
      item.resolve({
        status: reason,
        staleReason: detail,
        timing: makeZeroTiming(item.tc, item.receivedAtMs, now),
      });
    }
  }

  /** Waits until every currently enqueued action has finished settling. */
  async waitAll(): Promise<void> {
    if (this.promises.size === 0) return;
    await Promise.all([...this.promises.values()]);
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.pending.length > 0) {
        const entry = this.pending.shift()!;
        const startedAtMs = Date.now();

        if (this.signal?.aborted) {
          entry.resolve({
            status: "cancelled",
            timing: makeZeroTiming(entry.tc, entry.receivedAtMs, startedAtMs),
          });
          this.haltPending("cancelled");
          break;
        }

        if (this.halted && this.haltReason) {
          entry.resolve({
            status: this.haltReason,
            staleReason: this.haltDetail,
            timing: makeZeroTiming(entry.tc, entry.receivedAtMs, startedAtMs),
          });
          continue;
        }

        const fresh = this.guard.verifyFreshness(entry.epoch);
        if (!fresh.fresh) {
          entry.resolve({
            status: "stale",
            staleReason: fresh.reason,
            timing: makeZeroTiming(entry.tc, entry.receivedAtMs, startedAtMs),
          });
          this.haltPending("stale", fresh.reason);
          break;
        }

        if (this.shouldDefer?.(entry.tc)) {
          entry.resolve({
            status: "deferred",
            timing: makeZeroTiming(entry.tc, entry.receivedAtMs, startedAtMs),
          });
          this.haltPending("deferred");
          break;
        }

        try {
          const value = await this.executor(entry.tc);
          const finishedAtMs = Date.now();
          entry.resolve({
            status: "executed",
            value,
            timing: {
              commandId: entry.tc.id,
              toolName: entry.tc.name,
              receivedAtMs: entry.receivedAtMs,
              startedAtMs,
              finishedAtMs,
              readyToStartMs: Math.max(0, startedAtMs - entry.receivedAtMs),
              executionMs: Math.max(0, finishedAtMs - startedAtMs),
            },
          });
        } catch (err) {
          const finishedAtMs = Date.now();
          entry.resolve({
            status: "error",
            error: err,
            timing: {
              commandId: entry.tc.id,
              toolName: entry.tc.name,
              receivedAtMs: entry.receivedAtMs,
              startedAtMs,
              finishedAtMs,
              readyToStartMs: Math.max(0, startedAtMs - entry.receivedAtMs),
              executionMs: Math.max(0, finishedAtMs - startedAtMs),
            },
          });
          // On human mouse takeover, immediately halt remaining queued actions!
          if (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") {
            this.guard.invalidate("human_takeover");
            this.haltPending("stale", "human_takeover");
            break;
          }
        }
      }
    } finally {
      this.draining = false;
      if (this.pending.length > 0) {
        void this.drain();
      }
    }
  }
}

function makeZeroTiming(tc: ToolCall, receivedAtMs: number, atMs = receivedAtMs): ActionTiming {
  return {
    commandId: tc.id,
    toolName: tc.name,
    receivedAtMs,
    startedAtMs: atMs,
    finishedAtMs: atMs,
    readyToStartMs: Math.max(0, atMs - receivedAtMs),
    executionMs: 0,
  };
}
