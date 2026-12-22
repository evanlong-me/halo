/**
 * Strict eligibility and priority-tier classification for Halo's unified `decision` slot.
 *
 * Ensures ONLY genuine dedicated decision models (Tier 2) and ultra-fast lightweight
 * cloud models (Tier 1) are selectable in `快速决策`, while filtering out:
 *  - Image/video/audio/embedding generators (e.g. `nano-banana-pro-preview`, `imagen`, `veo`, `tts`)
 *  - Heavy/slow flagship or deep-reasoning models (e.g. `gemini-4-helium`, `claude-opus`,
 *    `gpt-6.3-astra`, `deepseek-reasoner`, `deep-research`) whose latency defeats fast decisions.
 */

import {
  isGeminiNativeDecisionModel,
  isJevDecisionModel,
  isOpenAiNativeDecisionModel,
} from "./decision-types";

export type DecisionEligibilityTier = 0 | 1 | 2;

export interface DecisionEligibilityResult {
  supported: boolean;
  /** 2 = native dedicated decision model, 1 = fast lightweight classifier, 0 = disallowed. */
  tier: DecisionEligibilityTier;
  reason?: string;
}

/**
 * Matches non-text / media-generation / embedding / audio models that should NEVER be used
 * as chat or decision models (e.g. `nano-banana-pro-preview`, `imagen-4`, `veo`, `tts`).
 */
export const MEDIA_OR_NON_DECISION_MODEL_RE =
  /(?:nano-banana|imagen|image-gen|image-preview|(?:^|[-_/])image(?:[-_.]|$)|veo(?:[-_.]|$)|sora|lyria|chirp|whisper|tts(?:[-_.]|$)|asr(?:[-_.]|$)|audio|realtime|transcribe|embedding|moderation|rerank|babbage|davinci|\baqa\b|seedream|seedance|wanx|cogview|cogvideo|flux|midjourney|dall-e|robotics|computer-use)/i;

const DEDICATED_GATEWAY_DECISION_RE =
  /(?:^|\/)(?:gemini-decision(?:-[\w.-]+)?|jev(?:-[\w.-]+)?|gpt-6-luna(?:-[\w.-]+)?|d1(?:-[\w.-]+)?|mammoth(?:-[\w.-]+)?|glide(?:-[\w.-]+)?)$/i;

const HEAVY_OR_SLOW_MODEL_RE =
  /(?:deep-research|reasoner|thinking|(?:^|[-_/])r1(?:[-_.]|$)|qwq|qvq|(?:^|[-_/])o[134](?:[-_.]|$)|codex|cyber|mythos|prime|deepseek-v4-pro|(?:^|[-_/])opus(?:[-_.]|$)|(?:^|[-_/])sonnet(?:[-_.]|$)|(?:^|[-_/])pro(?:[-_.]|$)|(?:^|[-_/])max(?:[-_.]|$)|(?:^|[-_/])ultra(?:[-_.]|$)|(?:^|[-_/])carbon(?:[-_.]|$)|(?:^|[-_/])neon(?:[-_.]|$)|(?:^|[-_/])helium(?:[-_.]|$)|(?:^|[-_/])astra(?:[-_.]|$)|(?:^|[-_/])sol(?:[-_.]|$)|(?:^|[-_/])terra(?:[-_.]|$)|(?:^|[-_/])fable(?:[-_.]|$)|ui-tars|vl-max)/i;

const FAST_LIGHTWEIGHT_MODEL_RE =
  /(?:flash-lite|flashx|flash|nano|mini|haiku|turbo|lite|fast|air|instant|micro|small|scout|deepseek-chat|minimax-text-01|glm-4-flash|qwen-turbo|gemini-4-hydrogen)/i;

export function isDedicatedDecisionModel(providerId: string, modelId: string): boolean {
  const clean = modelId.trim();
  if (!clean) return false;
  return (
    providerId === "typesafe" ||
    isGeminiNativeDecisionModel(clean) ||
    isOpenAiNativeDecisionModel(clean) ||
    isJevDecisionModel(clean) ||
    DEDICATED_GATEWAY_DECISION_RE.test(clean)
  );
}

/**
 * Evaluates whether a model is eligible for the `快速决策` slot and computes its sort tier.
 */
export function evaluateDecisionModelEligibility(params: {
  providerId: string;
  protocol: "jev" | "openai" | "openai-responses" | "gemini" | "anthropic";
  modelId: string;
}): DecisionEligibilityResult {
  const clean = params.modelId.trim();
  if (!clean) {
    return { supported: false, tier: 0, reason: "无效模型" };
  }

  // 1. Always reject image/video/audio/embedding models (e.g. `nano-banana-pro-preview`)
  if (MEDIA_OR_NON_DECISION_MODEL_RE.test(clean)) {
    return { supported: false, tier: 0, reason: "生图/媒体模型" };
  }

  // 2. Native single-pass Decision Models always rank highest (Tier 2)
  if (params.protocol === "jev" || isDedicatedDecisionModel(params.providerId, clean)) {
    return { supported: true, tier: 2 };
  }

  // 3. Reject heavy flagship / deep-reasoning models that defeat sub-second decisions
  if (HEAVY_OR_SLOW_MODEL_RE.test(clean)) {
    return { supported: false, tier: 0, reason: "重型模型，延迟过高" };
  }

  // 4. Custom OpenAI-compatible gateways allow arbitrary user-specified lightweight models
  if (params.providerId === "custom") {
    return { supported: true, tier: 1 };
  }

  // 5. Fast lightweight cloud models (Flash / Flash-Lite / Mini / Nano / Haiku / Turbo / Lite)
  if (FAST_LIGHTWEIGHT_MODEL_RE.test(clean)) {
    return { supported: true, tier: 1 };
  }

  return { supported: false, tier: 0, reason: "非快决策模型" };
}
