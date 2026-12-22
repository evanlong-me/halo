/**
 * Shared types and defaults for Halo's unified cloud Decision Model slot (`decision`).
 *
 * Supports both native non-autoregressive decision models (TypeSafe AI Jev) and
 * ultra-fast constrained cloud models (OpenAI / DeepSeek / Gemini / Anthropic / OpenRouter /
 * custom OpenAI-compatible endpoints) through one uniform probabilistic choice contract.
 */

export interface DecisionChoice {
  /** Stable machine-readable identifier returned in `DecisionResult.choiceId`. */
  id: string;
  /** Concise human/semantic label evaluated by the decision model. */
  label: string;
}

export interface DecisionRequest {
  /** Compact structured text context (current goal, recent action, visual pulse summary). */
  stateText: string;
  /** Optional low-resolution base64 frame (pure visual stream, zero AX-tree dependency). */
  frameBase64?: string;
  /** MIME type of `frameBase64` (defaults to `image/jpeg`). */
  frameMimeType?: string;
  /** Single crisp question to decide against `stateText` (and optional `frameBase64`). */
  question: string;
  /** Discrete candidate options. Callers should include a fallback/escalation option. */
  choices: ReadonlyArray<DecisionChoice>;
  /** Hard wall-clock deadline in ms; defaults to the configured slot timeout. */
  timeoutMs?: number;
  /** Optional abort signal from the active agent turn or live session. */
  signal?: AbortSignal;
}

export interface DecisionResult {
  /** Selected choice ID (falls back to `fallbackChoiceId` or first choice on timeout/error). */
  choiceId: string;
  /** Calibrated or restricted-softmax confidence in `[0, 1]`. */
  confidence: number;
  /** Normalized probability distribution over `choices` keyed by `choice.id`. */
  probabilities: Record<string, number>;
  /** Wall-clock round-trip latency in ms. */
  latencyMs: number;
  providerId: string;
  model: string;
  protocol: "jev" | "openai" | "gemini" | "anthropic";
  /** True if the request exceeded `timeoutMs`, aborted, or failed and fell back safely. */
  fallbackUsed: boolean;
  /** Diagnostic reason when `fallbackUsed` is true. */
  fallbackReason?: string;
}

export interface DecisionSlotConfig {
  enabled: boolean;
  providerId: string;
  model: string;
  /** Minimum calibrated confidence in `[0.5, 0.99]` required to act without escalating. */
  minConfidence: number;
  /** Hard per-decision timeout in ms (`[250, 3000]`) so slow networks never stall execution. */
  timeoutMs: number;
}

export const DEFAULT_DECISION_PROVIDER_ID = "typesafe";
export const DEFAULT_DECISION_MODEL_ID = "jev-1.14";
export const DEFAULT_DECISION_MIN_CONFIDENCE = 0.78;
export const DEFAULT_DECISION_TIMEOUT_MS = 650;

export function normalizeDecisionConfidence(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_DECISION_MIN_CONFIDENCE;
  return Math.round(Math.min(0.99, Math.max(0.5, n)) * 100) / 100;
}

export function normalizeDecisionTimeoutMs(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_DECISION_TIMEOUT_MS;
  return Math.round(Math.min(3000, Math.max(250, n)));
}
