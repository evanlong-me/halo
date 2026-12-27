/**
 * Non-Blocking Async Slow-Brain Coordinator (`AsyncPlanBoard`).
 *
 * Implements dual-speed "异步思考" (asynchronous thinking) without blocking foreground
 * execution or violating Halo's single-voice eye-hand-mouth unity:
 *  - Foreground loop acts immediately (e.g. `thinkingLevel: "minimal"` or realtime stream).
 *  - Background slow brain runs the user's configured `control` model asynchronously to
 *    synthesize a compact `PlanDirective` (<= 220 chars + optional staged content/guardrails).
 *  - Foreground reads `formatDirectiveForPrompt()` in O(1) on subsequent steps with zero wait.
 *  - Tracks consecutive visual stalls (`driftRatio` near 0 or decision escalation) so the
 *    main loop knows exactly when to shift back to full foreground reasoning.
 */

import { callModel, type ChatMessage } from "../../llm/protocol";
import {
  resolveEffectiveBaseUrl,
  type ProviderCredentials,
  type ProviderPreset,
  type ThinkingLevel,
} from "../../llm/providers";
import { logEvent } from "../system/logger";
import { recordSessionTokenUsage } from "../memory/sessions";

export interface AsyncPlanDirective {
  /** Concise multi-step guidance (<= 240 chars) injected into foreground steps. */
  summary: string;
  /** Optional prepared text/content snippet ready to type or paste. */
  stagedText?: string;
  /** Revision counter incremented on each background refresh. */
  revision: number;
  createdAtMs: number;
  latencyMs: number;
}

export interface AsyncBrainTriggerInput {
  sessionId?: string | null;
  preset: ProviderPreset;
  creds: ProviderCredentials;
  thinkingLevel: ThinkingLevel;
  goal: string;
  frontmostApp?: string;
  frameBase64?: string;
  frameMimeType?: string;
  signal?: AbortSignal;
}

const ASYNC_PLANNER_SYSTEM_PROMPT = [
  "You are Halo's asynchronous background planner (异步慢脑). The foreground executor is ALREADY moving on the screen.",
  "Your job is to output ONLY a compact JSON object with two fields:",
  '{"summary":"<=180 chars actionable next-step roadmap and pitfall warnings in the user language","staged_text":"optional ready-to-type text if the task needs written content, otherwise empty string"}',
  "Do NOT narrate to the user, do NOT call tools, do NOT output markdown fences.",
].join("\n");

export function parseAsyncPlanJson(raw: string): { summary: string; stagedText?: string } | null {
  const clean = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (!clean) return null;
  try {
    const obj = JSON.parse(clean) as Record<string, unknown>;
    const summary = String(obj.summary ?? "").trim().slice(0, 260);
    const stagedText = String(obj.staged_text ?? obj.stagedText ?? "").trim().slice(0, 1200);
    if (!summary && !stagedText) return null;
    return {
      summary: summary || "按已准备的文本内容继续执行。",
      stagedText: stagedText || undefined,
    };
  } catch {
    // Graceful plain-text fallback if a model didn't wrap JSON cleanly
    const plain = clean.replace(/\s+/g, " ").slice(0, 220);
    return plain ? { summary: plain } : null;
  }
}

export class AsyncSlowBrainCoordinator {
  private directive: AsyncPlanDirective | null = null;
  private revision = 0;
  private inFlightAbort: AbortController | null = null;
  private visualStallStreak = 0;
  private escalated = false;

  get currentDirective(): AsyncPlanDirective | null {
    return this.directive;
  }

  get isEscalated(): boolean {
    return this.escalated;
  }

  get stallStreak(): number {
    return this.visualStallStreak;
  }

  /**
   * Fires a non-blocking background planning request using the user's configured cloud model.
   * Never throws or awaits in the caller's critical path.
   */
  triggerBackgroundPlan(input: AsyncBrainTriggerInput): void {
    this.cancelInFlight();
    const ctrl = new AbortController();
    this.inFlightAbort = ctrl;
    const onParentAbort = () => ctrl.abort("parent_aborted");
    if (input.signal?.aborted) return;
    input.signal?.addEventListener("abort", onParentAbort, { once: true });

    const startedAt = Date.now();
    const userMsg: ChatMessage = input.frameBase64
      ? {
          role: "user",
          text: `当前前台应用：${input.frontmostApp || "未知"}\n用户目标：${input.goal}`,
          images: [
            {
              base64: input.frameBase64,
              mimeType: input.frameMimeType || "image/jpeg",
            },
          ],
        }
      : {
          role: "user",
          text: `当前前台应用：${input.frontmostApp || "未知"}\n用户目标：${input.goal}`,
        };

    void callModel({
      preset: input.preset,
      creds: input.creds,
      systemPrompt: ASYNC_PLANNER_SYSTEM_PROMPT,
      messages: [userMsg],
      tools: [],
      thinkingLevelOverride: input.thinkingLevel,
      signal: ctrl.signal,
    })
      .then((res) => {
        if (input.sessionId && res.usage) {
          recordSessionTokenUsage(input.sessionId, res.usage, input.creds.model || input.preset.defaultModel, {
            baseUrl: resolveEffectiveBaseUrl(input.preset, input.creds),
            defaultBaseUrl: input.preset.defaultBaseUrl,
            providerId: input.preset.id,
            isBackground: true,
          });
        }
        if (ctrl.signal.aborted || this.inFlightAbort !== ctrl) return;
        const parsed = parseAsyncPlanJson(res.text);
        if (!parsed) return;
        this.revision += 1;
        const latencyMs = Math.max(0, Date.now() - startedAt);
        this.directive = {
          summary: parsed.summary,
          stagedText: parsed.stagedText,
          revision: this.revision,
          createdAtMs: Date.now(),
          latencyMs,
        };
        logEvent({
          level: "debug",
          module: "llm",
          event: "async_brain.directive_ready",
          durationMs: latencyMs,
          ok: true,
          msg: `Async slow-brain directive rev#${this.revision} ready (${latencyMs}ms)`,
          data: {
            revision: this.revision,
            summaryLen: parsed.summary.length,
            hasStagedText: Boolean(parsed.stagedText),
          },
        });
      })
      .catch(() => undefined)
      .finally(() => {
        input.signal?.removeEventListener("abort", onParentAbort);
        if (this.inFlightAbort === ctrl) {
          this.inFlightAbort = null;
        }
      });
  }

  /**
   * Formats the latest asynchronous slow-brain directive as a compact context block
   * ready to inject into the foreground step without waiting.
   */
  formatDirectiveForPrompt(): string {
    if (!this.directive) return "";
    const lines = [
      `[异步慢脑规划指令 #${this.directive.revision}] ${this.directive.summary}`,
    ];
    if (this.directive.stagedText) {
      lines.push(`[已备好可直接输入的文本]\n${this.directive.stagedText}`);
    }
    return lines.join("\n");
  }

  /**
   * Records whether a foreground visual action produced meaningful screen progress.
   * Escalates automatically after 2 consecutive stalls or explicit decision escalation.
   */
  recordVisualStepOutcome(outcome: "progress" | "stalled" | "escalate"): boolean {
    if (outcome === "progress") {
      this.visualStallStreak = 0;
      return false;
    }
    if (outcome === "escalate") {
      this.escalated = true;
      return true;
    }
    this.visualStallStreak += 1;
    if (this.visualStallStreak >= 2) {
      this.escalated = true;
    }
    return this.escalated;
  }

  /** Resolves the effective thinking level for the next foreground step. */
  resolveForegroundThinkingLevel(
    baseThinkingLevel: ThinkingLevel,
    stepIndex: number,
    fastLaneActive: boolean,
  ): ThinkingLevel {
    if (!fastLaneActive || this.escalated) {
      return baseThinkingLevel;
    }
    // Keep foreground steps snappy on `minimal` while the async slow brain handles planning.
    return stepIndex >= 0 ? "minimal" : baseThinkingLevel;
  }

  cancelInFlight(): void {
    if (this.inFlightAbort) {
      this.inFlightAbort.abort("superseded");
      this.inFlightAbort = null;
    }
  }

  reset(): void {
    this.cancelInFlight();
    this.directive = null;
    this.visualStallStreak = 0;
    this.escalated = false;
  }
}
