/**
 * Shared types, defaults, and adapter-mode resolution for Halo's unified cloud Decision Model slot.
 *
 * Supports native single-pass, zero-output-token Decisions APIs across mainstream providers:
 *  - Google Gemini Decisions API (`gemini-decision-2`, `gemini-decision-1`)
 *  - OpenAI Decisions API (`gpt-6-luna`)
 *  - TypeSafe AI Jev API (`jev-1.14`, `jev-1.13`)
 * Plus ultra-fast constrained-choice adapters for every other cloud provider
 * (Gemini Flash `text/x.enum` + logprobs, OpenAI/DeepSeek/OpenRouter/Qwen/Doubao/Zhipu/Kimi/MiniMax
 * single-token `logprobs`, Anthropic compact enum, and custom OpenAI-compatible gateways).
 */

import type { TokenUsage } from "./client";

export type DecisionAdapterMode =
  | "gemini_decisions"
  | "openai_decisions"
  | "jev_decisions"
  | "openrouter_decisions"
  | "gemini_enum"
  | "openai_logprobs"
  | "openai_responses_enum"
  | "anthropic_enum";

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
  protocol: "jev" | "openai" | "openai-responses" | "gemini" | "anthropic";
  /** Exact adapter mode actually executed (native Decisions API vs constrained fallback). */
  adapterMode: DecisionAdapterMode;
  /** Cloud token usage reported by (or estimated for) this decision call. */
  usage?: TokenUsage;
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

export const DEFAULT_DECISION_PROVIDER_ID = "gemini";
export const DEFAULT_DECISION_MODEL_ID = "gemini-decision-2";
export const DEFAULT_DECISION_MIN_CONFIDENCE = 0.78;
export const DEFAULT_DECISION_TIMEOUT_MS = 650;

export function isGeminiNativeDecisionModel(modelId: string): boolean {
  return /(?:^|\/)gemini-decision(?:-[\w.-]+)?$/i.test(modelId.trim());
}

export function isOpenAiNativeDecisionModel(modelId: string): boolean {
  return /(?:^|\/)gpt-6-luna(?:-[\w.-]+)?$/i.test(modelId.trim());
}

export function isJevDecisionModel(modelId: string): boolean {
  return /(?:^|\/)jev(?:-[\w.-]+)?$/i.test(modelId.trim());
}

/**
 * Returns true for dedicated non-generative decision models that cannot be used as
 * free-form chat/tool-calling control models (`gemini-decision-*`, `jev-*`).
 */
export function isDecisionOnlyModel(providerId: string, modelId: string): boolean {
  return (
    providerId === "typesafe" ||
    isJevDecisionModel(modelId) ||
    isGeminiNativeDecisionModel(modelId)
  );
}

/**
 * Resolves the optimal decision wire protocol for any `(providerId, protocol, model)` tuple.
 */
export function resolveDecisionAdapterMode(params: {
  providerId: string;
  protocol: "jev" | "openai" | "openai-responses" | "gemini" | "anthropic";
  model: string;
}): DecisionAdapterMode {
  const cleanModel = params.model.trim();
  if (params.protocol === "jev" || params.providerId === "typesafe") {
    return "jev_decisions";
  }
  if (params.protocol === "gemini") {
    return isGeminiNativeDecisionModel(cleanModel) ? "gemini_decisions" : "gemini_enum";
  }
  if (params.protocol === "anthropic") {
    return "anthropic_enum";
  }
  if (params.protocol === "openai-responses") {
    return "openai_responses_enum";
  }
  if (params.providerId === "openai" && isOpenAiNativeDecisionModel(cleanModel)) {
    return "openai_decisions";
  }
  if (
    params.providerId === "openrouter" &&
    (isJevDecisionModel(cleanModel) ||
      isGeminiNativeDecisionModel(cleanModel) ||
      isOpenAiNativeDecisionModel(cleanModel))
  ) {
    return "openrouter_decisions";
  }
  return "openai_logprobs";
}

export function describeDecisionAdapterMode(mode: DecisionAdapterMode): string {
  switch (mode) {
    case "gemini_decisions":
      return "Gemini Decisions 原生多模态 · 0 输出 Token";
    case "openai_decisions":
      return "OpenAI Decisions 原生决策 · 0 输出 Token";
    case "jev_decisions":
      return "TypeSafe Jev (/v1/systemone) · 0 输出 Token";
    case "openrouter_decisions":
      return "OpenRouter Decisions 原生决策 · 0 输出 Token";
    case "gemini_enum":
      return "Gemini 枚举概率决策 · 极速无思考";
    case "anthropic_enum":
      return "Anthropic 极速枚举决策";
    case "openai_responses_enum":
      return "ChatGPT 订阅极速枚举决策";
    case "openai_logprobs":
    default:
      return "单 Token Logprobs 决策 · 全云端通用";
  }
}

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
