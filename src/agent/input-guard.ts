/**
 * Skydive-inspired InputGuard & Temporal Context Tracker.
 *
 * Guarantees that asynchronously queued or streamed desktop commands NEVER execute against a
 * stale screen/window context:
 *  - Tracks a monotonic `epoch` bumped whenever the user physically intervenes (mouse/keyboard
 *    takeover), sends a mid-flight steering edit, cancels, or the frontmost app switches
 *    unexpectedly mid-chain.
 *  - Maintains a bounded ring buffer of confirmed commands with Skydive-style 3-stage timings
 *    (`readyToStartMs`, `executionMs`, `screenChanged`) plus latest LLM RTT & monotonic clock so
 *    each dynamic observation frame gives the model real temporal & causal awareness without
 *    mutating the static KV-cached system prompt prefix.
 */

export interface ConfirmedCommandReceipt {
  id: string;
  tool: string;
  summary: string;
  ok: boolean;
  readyToStartMs: number;
  executionMs: number;
  screenChanged?: boolean;
  atMs: number;
}

export interface StaleCheckResult {
  fresh: boolean;
  reason?: string;
}

export interface TemporalContextInput {
  frontmostApp?: string;
  frontmostWindow?: string;
  cursorX?: number;
  cursorY?: number;
  frameAgeMs?: number;
  frameSource?: string;
  lastLlmRttMs?: number;
  runStartedAtMs?: number;
  heldModifiers?: string[];
  multiDisplaySummary?: string;
  appMemoryHint?: string;
}

const MAX_CONFIRMED_RECEIPTS = 8;

export class InputGuard {
  private epoch = 1;
  private lastInvalidationReason: string | null = null;
  private receipts: ConfirmedCommandReceipt[] = [];
  private lastLlmRttMs: number | null = null;
  private lastTurnStartedAtMs: number = Date.now();

  get currentEpoch(): number {
    return this.epoch;
  }

  get invalidationReason(): string | null {
    return this.lastInvalidationReason;
  }

  reset(runStartedAtMs = Date.now()): number {
    this.epoch += 1;
    this.lastInvalidationReason = null;
    this.receipts = [];
    this.lastLlmRttMs = null;
    this.lastTurnStartedAtMs = runStartedAtMs;
    return this.epoch;
  }

  /** Invalidates all queued actions bound to earlier epochs (user takeover, steering, focus jump). */
  invalidate(reason: string): number {
    this.epoch += 1;
    this.lastInvalidationReason = reason;
    return this.epoch;
  }

  /** Validates whether a queued action created at `actionEpoch` is still fresh to execute. */
  verifyFreshness(
    actionEpoch: number,
    opts?: { expectedFrontmostApp?: string; actualFrontmostApp?: string },
  ): StaleCheckResult {
    if (actionEpoch !== this.epoch) {
      return {
        fresh: false,
        reason: this.lastInvalidationReason || "stale_input_context",
      };
    }
    const exp = opts?.expectedFrontmostApp?.trim();
    const act = opts?.actualFrontmostApp?.trim();
    if (exp && act && exp !== act) {
      return {
        fresh: false,
        reason: `frontmost_changed:${exp}->${act}`,
      };
    }
    return { fresh: true };
  }

  recordLlmRtt(rttMs: number): void {
    if (Number.isFinite(rttMs) && rttMs >= 0) {
      this.lastLlmRttMs = Math.round(rttMs);
    }
  }

  getLastLlmRttMs(): number | null {
    return this.lastLlmRttMs;
  }

  recordConfirmedCommand(receipt: Omit<ConfirmedCommandReceipt, "atMs"> & { atMs?: number }): void {
    this.receipts.push({
      ...receipt,
      atMs: receipt.atMs ?? Date.now(),
    });
    if (this.receipts.length > MAX_CONFIRMED_RECEIPTS) {
      this.receipts.splice(0, this.receipts.length - MAX_CONFIRMED_RECEIPTS);
    }
  }

  /** Updates the latest confirmed command's post-action visual change flag once frame verification lands. */
  annotateLatestScreenChange(screenChanged: boolean): void {
    if (this.receipts.length === 0) return;
    const last = this.receipts[this.receipts.length - 1];
    last.screenChanged = screenChanged;
  }

  getRecentReceipts(limit = 6): ConfirmedCommandReceipt[] {
    if (limit <= 0) return [];
    return this.receipts.slice(-limit);
  }

  /**
   * Formats Skydive-style compact live runtime & confirmed-command telemetry for attachment to
   * dynamic observation / tool-result messages (keeping the system prompt prefix 100% cacheable).
   */
  formatTemporalContext(input: TemporalContextInput = {}, nowMs = Date.now()): string {
    const dt = new Date(nowMs);
    const pad2 = (n: number) => String(n).padStart(2, "0");
    const timeStr = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`;
    const monoSec = Math.max(
      0,
      (nowMs - (input.runStartedAtMs ?? this.lastTurnStartedAtMs)) / 1000,
    ).toFixed(1);

    const parts: string[] = [`Time: ${timeStr}`, `Monotonic: ${monoSec}s`];
    const rtt = input.lastLlmRttMs ?? this.lastLlmRttMs;
    if (typeof rtt === "number" && Number.isFinite(rtt) && rtt > 0) {
      parts.push(`RTT: ${Math.round(rtt)}ms`);
    }
    if (typeof input.frameAgeMs === "number" && input.frameAgeMs >= 0) {
      parts.push(`FrameAge: ${Math.round(input.frameAgeMs)}ms`);
    }
    if (input.frameSource) {
      parts.push(`Source: ${input.frameSource}`);
    }
    if (
      typeof input.cursorX === "number" &&
      typeof input.cursorY === "number" &&
      Number.isFinite(input.cursorX) &&
      Number.isFinite(input.cursorY)
    ) {
      parts.push(`Cursor: (${Math.round(input.cursorX)}, ${Math.round(input.cursorY)})`);
    }
    if (input.frontmostApp) {
      const win = input.frontmostWindow ? ` · ${input.frontmostWindow.slice(0, 48)}` : "";
      parts.push(`App: ${input.frontmostApp}${win}`);
    }
    if (input.heldModifiers && input.heldModifiers.length > 0) {
      parts.push(`Modifiers: ${input.heldModifiers.join("+")}`);
    }

    const lines: string[] = [`[Runtime] ${parts.join(" | ")}`];

    if (input.multiDisplaySummary) {
      lines.push(input.multiDisplaySummary);
    }

    const recent = this.getRecentReceipts(5);
    if (recent.length > 0) {
      lines.push("Confirmed commands:");
      for (const r of recent) {
        const chg =
          typeof r.screenChanged === "boolean" ? `, changed=${r.screenChanged}` : "";
        const status = r.ok ? "ok" : "err";
        lines.push(
          `- ${r.tool}: ${r.summary.slice(0, 64)} [${status}, queue=${Math.round(r.readyToStartMs)}ms, exec=${Math.round(r.executionMs)}ms${chg}]`,
        );
      }
    }

    if (input.appMemoryHint) {
      lines.push(input.appMemoryHint);
    }

    return lines.join("\n");
  }
}

export const STALE_INPUT_NACK_PAYLOAD = {
  nack: true,
  stale: true,
  reason: "stale_input_context",
  note: "Skipped queued desktop action because input context changed (human takeover, user steer, or focus shift). Inspect the latest screen before acting again.",
} as const;
