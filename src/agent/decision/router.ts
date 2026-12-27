/**
 * Pure-Vision Decision Router powered by Halo's unified cloud `decision` model slot.
 *
 * ZERO AX-tree dependency: operates exclusively on compact text state, Halo's `<0.1ms`
 * 5fps `SCStream` visual pulse telemetry, and optional low-res live video frames.
 *
 * Returns `null` immediately with zero network overhead when the `decision` slot is
 * disabled or unconfigured.
 */

import { callDecisionModel } from "../../llm/decision/client";
import type { DecisionResult } from "../../llm/decision/types";
import { getDecisionProvider, resolveEffectiveBaseUrl } from "../../llm/providers";
import type { ScreenStreamPulse } from "../../native";
import { logEvent } from "../system/logger";
import { recordSessionTokenUsage } from "../memory/sessions";

export type PostActionVisualVerdict =
  | "progress_ok"
  | "stalled_retry"
  | "unexpected_popup"
  | "escalate_to_brain";

export interface PostActionDecisionOutput {
  verdict: PostActionVisualVerdict;
  confidence: number;
  confident: boolean;
  latencyMs: number;
  raw: DecisionResult;
}

export type LiveInterruptDecisionKind =
  | "cancel"
  | "steer"
  | "pivot"
  | "guard_approve"
  | "guard_reject"
  | "side_chat"
  | "uncertain";

export interface LiveInterruptDecisionOutput {
  kind: LiveInterruptDecisionKind;
  confidence: number;
  confident: boolean;
  latencyMs: number;
  raw: DecisionResult;
}

export type ExecutionLaneVerdict = "fast_direct" | "async_dual" | "brain_only";

export interface ExecutionLaneDecisionOutput {
  lane: ExecutionLaneVerdict;
  confidence: number;
  confident: boolean;
  latencyMs: number;
  raw: DecisionResult;
}

function getReadyDecisionTarget() {
  const dec = getDecisionProvider();
  if (!dec.configured) return null;
  return dec;
}

function recordDecisionUsage(
  sessionId: string | null | undefined,
  dec: NonNullable<ReturnType<typeof getReadyDecisionTarget>>,
  res: DecisionResult,
): void {
  if (!sessionId || !res.usage || res.fallbackUsed) return;
  recordSessionTokenUsage(sessionId, res.usage, res.model, {
    baseUrl: resolveEffectiveBaseUrl(dec.preset, dec.creds),
    defaultBaseUrl: dec.preset.defaultBaseUrl,
    providerId: dec.preset.id,
    isDecision: true,
  });
}

/**
 * Judges the visual outcome right after a desktop action completes using the 5fps visual
 * pulse summary and optional fresh video frame.
 */
export async function judgePostActionVisualOutcome(params: {
  sessionId?: string | null;
  goal: string;
  toolName: string;
  toolSummary: string;
  pulse?: ScreenStreamPulse | null;
  frameBase64?: string;
  signal?: AbortSignal;
}): Promise<PostActionDecisionOutput | null> {
  const dec = getReadyDecisionTarget();
  if (!dec) return null;

  const pulseSummary = params.pulse
    ? `frontmost=${params.pulse.frontmostApp || "unknown"}, motion=${params.pulse.motionActive}, quietMs=${params.pulse.quietMs}, drift=${params.pulse.driftRatio.toFixed(3)}, appChanged=${params.pulse.frontmostChangedSinceBaseline}`
    : "pulse=unavailable";

  const res = await callDecisionModel(
    {
      preset: dec.preset,
      creds: dec.creds,
      model: dec.model,
      timeoutMs: dec.timeoutMs,
    },
    {
      stateText: [
        `GOAL: ${params.goal.slice(0, 220)}`,
        `LAST_ACTION: ${params.toolName} (${params.toolSummary.slice(0, 140)})`,
        `VISUAL_PULSE: ${pulseSummary}`,
      ].join("\n"),
      frameBase64: dec.supportsVision ? params.frameBase64 : undefined,
      question: "Based on the post-action screen state and visual pulse, what happened?",
      choices: [
        { id: "progress_ok", label: "Action visibly progressed as expected; safe to continue fast loop" },
        { id: "stalled_retry", label: "Target did not respond or missed; retry with refined aim" },
        { id: "unexpected_popup", label: "Unexpected dialog, login wall, permission prompt, or wrong app appeared" },
        { id: "escalate_to_brain", label: "Uncertain or complex state; escalate to full planning model" },
      ],
      timeoutMs: dec.timeoutMs,
      signal: params.signal,
    },
    "escalate_to_brain",
  );

  recordDecisionUsage(params.sessionId, dec, res);
  const verdict = (res.choiceId as PostActionVisualVerdict) || "escalate_to_brain";
  const confident = !res.fallbackUsed && res.confidence >= dec.minConfidence;

  logEvent({
    level: "debug",
    module: "llm",
    event: "decision.post_action",
    durationMs: res.latencyMs,
    ok: !res.fallbackUsed,
    msg: `Decision(${dec.preset.id}/${dec.model}) post-action=${verdict} conf=${res.confidence.toFixed(2)}`,
    data: {
      verdict,
      confidence: res.confidence,
      confident,
      providerId: res.providerId,
      model: res.model,
      protocol: res.protocol,
      fallbackUsed: res.fallbackUsed,
      fallbackReason: res.fallbackReason,
    },
  });

  return {
    verdict: confident ? verdict : "escalate_to_brain",
    confidence: res.confidence,
    confident,
    latencyMs: res.latencyMs,
    raw: res,
  };
}

/**
 * Fast semantic interrupt classifier invoked when a user speaks mid-task and deterministic
 * regexes didn't immediately lock an intent.
 */
export async function judgeLiveInterruptIntent(params: {
  sessionId?: string | null;
  utterance: string;
  activeGoal: string;
  hasPendingActionGuard?: boolean;
  signal?: AbortSignal;
}): Promise<LiveInterruptDecisionOutput | null> {
  const dec = getReadyDecisionTarget();
  if (!dec) return null;

  const choices = params.hasPendingActionGuard
    ? [
        { id: "guard_approve", label: "User approves / confirms the pending high-risk action" },
        { id: "guard_reject", label: "User rejects / cancels the pending high-risk action" },
        { id: "steer", label: "User modifies parameters or gives a correction instead" },
        { id: "side_chat", label: "Unrelated side question or chitchat" },
        { id: "uncertain", label: "Ambiguous; defer to full model" },
      ]
    : [
        { id: "cancel", label: "Stop / abort the current task without starting a new one" },
        { id: "steer", label: "Adjust, refine, or correct the current ongoing task" },
        { id: "pivot", label: "Abandon current task and switch to a brand-new task" },
        { id: "side_chat", label: "Side question or casual comment while background task keeps running" },
        { id: "uncertain", label: "Ambiguous; defer to full model" },
      ];

  const res = await callDecisionModel(
    {
      preset: dec.preset,
      creds: dec.creds,
      model: dec.model,
      timeoutMs: dec.timeoutMs,
    },
    {
      stateText: [
        `ACTIVE_TASK: ${params.activeGoal.slice(0, 200)}`,
        `PENDING_HIGH_RISK_CONFIRM: ${Boolean(params.hasPendingActionGuard)}`,
        `USER_INTERRUPTION: "${params.utterance.slice(0, 240)}"`,
      ].join("\n"),
      question: "How should Halo route this mid-task user interruption?",
      choices,
      timeoutMs: dec.timeoutMs,
      signal: params.signal,
    },
    "uncertain",
  );

  recordDecisionUsage(params.sessionId, dec, res);
  const kind = (res.choiceId as LiveInterruptDecisionKind) || "uncertain";
  const confident = !res.fallbackUsed && res.confidence >= dec.minConfidence;

  logEvent({
    level: "debug",
    module: "llm",
    event: "decision.live_interrupt",
    durationMs: res.latencyMs,
    ok: !res.fallbackUsed,
    msg: `Decision(${dec.preset.id}/${dec.model}) interrupt=${kind} conf=${res.confidence.toFixed(2)}`,
    data: {
      kind,
      confidence: res.confidence,
      confident,
      fallbackUsed: res.fallbackUsed,
      fallbackReason: res.fallbackReason,
    },
  });

  return {
    kind: confident ? kind : "uncertain",
    confidence: res.confidence,
    confident,
    latencyMs: res.latencyMs,
    raw: res,
  };
}

/**
 * Classifies a newly arrived user request into the optimal execution lane:
 *  - `fast_direct`: single-step or trivial command -> minimal thinking, immediate execution
 *  - `async_dual`: multi-step GUI workflow -> start immediately + async background slow brain
 *  - `brain_only`: deep reasoning / long writing / complex multi-file synthesis -> full control model
 */
export async function judgeTurnExecutionLane(params: {
  sessionId?: string | null;
  goal: string;
  frontmostApp?: string;
  signal?: AbortSignal;
}): Promise<ExecutionLaneDecisionOutput | null> {
  const dec = getReadyDecisionTarget();
  if (!dec) return null;

  const res = await callDecisionModel(
    {
      preset: dec.preset,
      creds: dec.creds,
      model: dec.model,
      timeoutMs: dec.timeoutMs,
    },
    {
      stateText: [
        `FRONTMOST_APP: ${params.frontmostApp || "unknown"}`,
        `USER_GOAL: "${params.goal.slice(0, 260)}"`,
      ].join("\n"),
      question: "Which execution lane gives the fastest accurate completion?",
      choices: [
        { id: "fast_direct", label: "Simple 1-step UI action, media/app control, or direct question (minimal thinking)" },
        { id: "async_dual", label: "Multi-step desktop workflow where foreground acts immediately while slow brain plans asynchronously" },
        { id: "brain_only", label: "Complex reasoning, long writing, coding, or ambiguous planning requiring full model upfront" },
      ],
      timeoutMs: dec.timeoutMs,
      signal: params.signal,
    },
    "brain_only",
  );

  recordDecisionUsage(params.sessionId, dec, res);
  const lane = (res.choiceId as ExecutionLaneVerdict) || "brain_only";
  const confident = !res.fallbackUsed && res.confidence >= dec.minConfidence;

  return {
    lane: confident ? lane : "brain_only",
    confidence: res.confidence,
    confident,
    latencyMs: res.latencyMs,
    raw: res,
  };
}
