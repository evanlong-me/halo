/**
 * Unified Multi-Provider Cloud Decision Client.
 *
 * Orchestrates timeout/abort guards and routes any configured cloud provider to its
 * fastest supported adapter in `decision-adapters.ts`:
 *  - Google Gemini (`gemini-decision-2/1` native `/decisions`, or Flash `text/x.enum` + logprobs)
 *  - OpenAI (`gpt-6-luna` native `/decisions` with proxy fallback, or single-token logprobs)
 *  - TypeSafe AI (`jev-1.14/1.13` native `/decisions`)
 *  - OpenRouter, DeepSeek, Qwen, Zhipu, Kimi, Doubao, MiniMax, Custom (`logprobs` restricted softmax)
 *  - Anthropic Claude (`claude-haiku-5-5` compact single-letter enum)
 */

import {
  callAnthropicEnumAdapter,
  callGeminiDecisionsNative,
  callGeminiEnumAdapter,
  callJevDecisionsNative,
  callOpenAiDecisionsNative,
  callOpenAiLogprobsAdapter,
  callOpenAiResponsesDecisionAdapter,
  callOpenRouterDecisionsNative,
  type DecisionAdapterTarget,
} from "./decision-adapters";
import type { ParsedDecisionAnswer } from "./decision-parsers";
import {
  DEFAULT_DECISION_TIMEOUT_MS,
  normalizeDecisionTimeoutMs,
  resolveDecisionAdapterMode,
  type DecisionAdapterMode,
  type DecisionChoice,
  type DecisionRequest,
  type DecisionResult,
} from "./decision-types";
import {
  hasCredentialsAuth,
  isProviderUsingOAuth,
  resolveEffectiveProtocol,
  type ProviderCredentials,
  type ProviderPreset,
} from "./providers";

export {
  buildCompactDecisionPrompt,
  computeRestrictedSoftmaxFromLogprobs,
  parseNativeDecisionResponse,
  resolveChoiceFromLetterOrText,
} from "./decision-parsers";
export type { DecisionAdapterTarget as DecisionProviderTarget } from "./decision-adapters";

function uniformFallbackResult(params: {
  choices: ReadonlyArray<DecisionChoice>;
  fallbackChoiceId?: string;
  latencyMs: number;
  target: DecisionAdapterTarget;
  effectiveProtocol: DecisionResult["protocol"];
  adapterMode: DecisionAdapterMode;
  reason: string;
}): DecisionResult {
  const fallbackId =
    params.fallbackChoiceId && params.choices.some((c) => c.id === params.fallbackChoiceId)
      ? params.fallbackChoiceId
      : (params.choices[params.choices.length - 1]?.id ?? params.choices[0]?.id ?? "");
  const probs: Record<string, number> = {};
  const share = params.choices.length > 0 ? 1 / params.choices.length : 0;
  for (const c of params.choices) {
    probs[c.id] = Number(share.toFixed(4));
  }
  return {
    choiceId: fallbackId,
    confidence: 0,
    probabilities: probs,
    latencyMs: params.latencyMs,
    providerId: params.target.preset.id,
    model: params.target.model,
    protocol: params.effectiveProtocol,
    adapterMode: params.adapterMode,
    fallbackUsed: true,
    fallbackReason: params.reason,
  };
}

/**
 * Executes a fast, bounded probabilistic decision against any configured cloud provider.
 * Always resolves within `timeoutMs` (falling back safely on timeout or network error).
 */
export async function callDecisionModel(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  fallbackChoiceId?: string,
): Promise<DecisionResult> {
  const start = Date.now();
  const effectiveProtocol = resolveEffectiveProtocol(target.preset, target.creds);
  let adapterMode = resolveDecisionAdapterMode({
    providerId: target.preset.id,
    protocol: effectiveProtocol,
    model: target.model,
  });

  if (req.choices.length === 0) {
    return uniformFallbackResult({
      choices: req.choices,
      fallbackChoiceId,
      latencyMs: 0,
      target,
      effectiveProtocol,
      adapterMode,
      reason: "empty_choices",
    });
  }

  const effectiveTimeoutMs = normalizeDecisionTimeoutMs(
    req.timeoutMs ?? target.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS,
  );
  const ctrl = new AbortController();
  let timedOut = false;
  const onParentAbort = () => ctrl.abort(req.signal?.reason ?? "aborted");
  if (req.signal?.aborted) {
    return uniformFallbackResult({
      choices: req.choices,
      fallbackChoiceId,
      latencyMs: 0,
      target,
      effectiveProtocol,
      adapterMode,
      reason: "aborted",
    });
  }
  req.signal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort("decision_timeout");
  }, effectiveTimeoutMs);

  try {
    let parsed: ParsedDecisionAnswer | null = null;

    if (adapterMode === "jev_decisions") {
      parsed = await callJevDecisionsNative(target, req, ctrl.signal);
    } else if (adapterMode === "gemini_decisions") {
      parsed = await callGeminiDecisionsNative(target, req, ctrl.signal);
    } else if (adapterMode === "gemini_enum") {
      parsed = await callGeminiEnumAdapter(target, req, ctrl.signal);
    } else if (adapterMode === "openai_decisions") {
      const nativeRes = await callOpenAiDecisionsNative(target, req, ctrl.signal);
      parsed = nativeRes.parsed;
      if (nativeRes.fellBackToChat) adapterMode = "openai_logprobs";
    } else if (adapterMode === "openrouter_decisions") {
      const nativeRes = await callOpenRouterDecisionsNative(target, req, ctrl.signal);
      parsed = nativeRes.parsed;
      if (nativeRes.fellBackToChat) adapterMode = "openai_logprobs";
    } else if (adapterMode === "anthropic_enum") {
      parsed = await callAnthropicEnumAdapter(target, req, ctrl.signal);
    } else if (adapterMode === "openai_responses_enum") {
      parsed = await callOpenAiResponsesDecisionAdapter(target, req, ctrl.signal);
    } else {
      parsed = await callOpenAiLogprobsAdapter(target, req, ctrl.signal);
    }

    const latencyMs = Math.max(0, Date.now() - start);
    if (!parsed) {
      return uniformFallbackResult({
        choices: req.choices,
        fallbackChoiceId,
        latencyMs,
        target,
        effectiveProtocol,
        adapterMode,
        reason: "unparseable_decision",
      });
    }

    return {
      choiceId: parsed.choiceId,
      confidence: parsed.confidence,
      probabilities: parsed.probabilities,
      latencyMs,
      providerId: target.preset.id,
      model: target.model,
      protocol: effectiveProtocol,
      adapterMode,
      usage: parsed.usage,
      fallbackUsed: false,
    };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - start);
    const reason = timedOut
      ? `timeout_${effectiveTimeoutMs}ms`
      : err instanceof Error
        ? err.message
        : String(err);
    return uniformFallbackResult({
      choices: req.choices,
      fallbackChoiceId,
      latencyMs,
      target,
      effectiveProtocol,
      adapterMode,
      reason,
    });
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Minimal 2-choice probe used by Settings UI "测试连接" for any native/cloud decision model.
 */
export async function testDecisionConnection(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  modelOverride?: string,
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  if (!hasCredentialsAuth(preset, creds)) {
    return {
      ok: false,
      latencyMs: 0,
      message: isProviderUsingOAuth(preset, creds)
        ? `请先在下方服务商配置中登录 ${preset.shortName} 订阅账号`
        : `请先在下方服务商配置中填写 ${preset.shortName} 的 API Key`,
    };
  }
  const effectiveModel =
    modelOverride?.trim() ||
    preset.defaultDecisionModel ||
    creds.model.trim() ||
    preset.defaultModel ||
    preset.catalogModels[0]?.id ||
    "";
  const res = await callDecisionModel(
    { preset, creds, model: effectiveModel, timeoutMs: 3000 },
    {
      stateText: "Connection health probe from Halo.",
      question: "Select OK to confirm service availability.",
      choices: [
        { id: "ok", label: "Service is reachable (OK)" },
        { id: "fail", label: "Unavailable" },
      ],
      timeoutMs: 3000,
    },
  );
  if (res.fallbackUsed) {
    return {
      ok: false,
      latencyMs: res.latencyMs,
      message: res.fallbackReason || "决策连接失败",
    };
  }
  return {
    ok: true,
    latencyMs: res.latencyMs,
    message: `${res.choiceId.toUpperCase()} · 置信度 ${Math.round(res.confidence * 100)}%`,
  };
}
