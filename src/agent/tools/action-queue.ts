/**
 * Low-latency Streaming ActionQueue (async command queue + 3-stage timing telemetry).
 *
 * Overlaps LLM token decoding with local desktop/tool execution:
 *  - As soon as `callModel` emits a fully-formed tool call via `onToolCallReady` during SSE
 *    streaming, eligible actions enqueue immediately instead of idling until `[DONE]`.
 *  - Executes actions sequentially in strict arrival order with zero artificial deferral barriers
 *    or conflict-blocking; only stops if the user explicitly cancels/steers via `signal` or `haltPending`.
 *  - Captures exact per-command timings (`receivedAtMs`, `readyToStartMs`, `executionMs`) so
 *    adjacent actions transition in <1ms with zero inter-action cloud wait.
 */

import type { ToolCall } from "../../llm/protocol";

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
  status: "executed" | "cancelled" | "error";
  value?: T;
  error?: unknown;
  timing: ActionTiming;
}

export interface ActionQueueOptions<T> {
  signal?: AbortSignal;
  /** Predicate deciding whether a streamed tool call is allowed to start speculatively before SSE ends. */
  canStreamExecute?: (tc: ToolCall) => boolean;
  /** Actual tool executor callback. */
  executor: (tc: ToolCall) => Promise<T>;
  /** Optional observer invoked whenever a queued item finishes executing. */
  onActionSettled?: (tc: ToolCall, result: QueuedActionResult<T>) => void;
}

interface QueueEntry<T> {
  tc: ToolCall;
  receivedAtMs: number;
  resolve: (res: QueuedActionResult<T>) => void;
}

export class StreamingActionQueue<T> {
  private readonly signal?: AbortSignal;
  private readonly canStreamExecute?: (tc: ToolCall) => boolean;
  private readonly executor: (tc: ToolCall) => Promise<T>;
  private readonly onActionSettled?: (tc: ToolCall, result: QueuedActionResult<T>) => void;

  private readonly pending: Array<QueueEntry<T>> = [];
  private readonly promises = new Map<string, Promise<QueuedActionResult<T>>>();
  private readonly settled = new Map<string, QueuedActionResult<T>>();
  private draining = false;
  private halted = false;

  constructor(opts: ActionQueueOptions<T>) {
    this.signal = opts.signal;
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

  enqueueFromStream(tc: ToolCall, nowMs = Date.now()): boolean {
    if (!tc.id || !tc.name || tc.parseError) return false;
    if (this.promises.has(tc.id)) return true;
    if (this.pending.length >= MAX_ACTION_QUEUE_DEPTH) return false;
    if (this.canStreamExecute && !this.canStreamExecute(tc)) return false;

    const p = new Promise<QueuedActionResult<T>>((resolve) => {
      const wrappedResolve = (res: QueuedActionResult<T>) => {
        this.settled.set(tc.id, res);
        this.onActionSettled?.(tc, res);
        resolve(res);
      };

      if (this.signal?.aborted || this.halted) {
        wrappedResolve({
          status: "cancelled",
          timing: makeZeroTiming(tc, nowMs),
        });
        return;
      }

      this.pending.push({
        tc,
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

  /** Cancels all queued (not-yet-started) items immediately on explicit user stop or steer. */
  haltPending(): void {
    this.halted = true;
    const now = Date.now();
    while (this.pending.length > 0) {
      const item = this.pending.shift()!;
      item.resolve({
        status: "cancelled",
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

        if (this.signal?.aborted || this.halted) {
          entry.resolve({
            status: "cancelled",
            timing: makeZeroTiming(entry.tc, entry.receivedAtMs, startedAtMs),
          });
          this.haltPending();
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
