/**
 * Unified Multi-Protocol Cloud Decision Client.
 *
 * Exposes a single low-latency `callDecisionModel` API that automatically dispatches to:
 *  - `protocol: "jev"`       -> TypeSafe AI Jev native non-autoregressive Choice endpoint
 *  - `protocol: "openai"`    -> Single-token `A/B/C...` + `logprobs` restricted softmax
 *                               (compatible with OpenAI, DeepSeek, OpenRouter, SiliconFlow,
 *                                Volcengine, DashScope, MiniMax, and custom proxies)
 *  - `protocol: "gemini"`    -> `thinkingBudget: 0` minimal-latency compact enum choice
 *  - `protocol: "anthropic"` -> `max_tokens: 8`, `temperature: 0` compact letter choice
 *
 * Strictly enforces hard wall-clock timeouts and never throws unhandled errors into the
 * live execution loop: callers always receive a typed `DecisionResult` with `fallbackUsed`.
 */

import type {
  DecisionChoice,
  DecisionRequest,
  DecisionResult,
} from "./decision-types";
import {
  DEFAULT_DECISION_TIMEOUT_MS,
  normalizeDecisionTimeoutMs,
} from "./decision-types";
import type { ProviderCredentials, ProviderPreset } from "./providers";

const OPTION_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export interface DecisionProviderTarget {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  timeoutMs?: number;
}

function normalizeUrl(raw: string | undefined, fallback: string): string {
  const clean = (raw ?? "").trim() || fallback.trim();
  return clean.replace(/\/+$/, "");
}

function choiceLetters(choices: ReadonlyArray<DecisionChoice>): string[] {
  return choices.map((_, i) => OPTION_LETTERS[i] ?? String(i + 1));
}

function uniformFallbackResult(params: {
  choices: ReadonlyArray<DecisionChoice>;
  fallbackChoiceId?: string;
  latencyMs: number;
  target: DecisionProviderTarget;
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
    protocol: params.target.preset.protocol,
    fallbackUsed: true,
    fallbackReason: params.reason,
  };
}

/**
 * Computes a restricted softmax distribution exclusively over the valid choice letters
 * from an OpenAI-compatible `top_logprobs` list (`{ token, logprob }`).
 */
export function computeRestrictedSoftmaxFromLogprobs(
  choices: ReadonlyArray<DecisionChoice>,
  topLogprobs: ReadonlyArray<{ token?: string; logprob?: number }>,
): { choiceId: string; confidence: number; probabilities: Record<string, number> } | null {
  if (choices.length === 0 || topLogprobs.length === 0) return null;
  const letters = choiceLetters(choices);
  const letterToChoiceId = new Map<string, string>();
  for (let i = 0; i < choices.length; i += 1) {
    letterToChoiceId.set(letters[i].toUpperCase(), choices[i].id);
  }

  const bestLogprob = new Map<string, number>();
  for (const entry of topLogprobs) {
    if (typeof entry.token !== "string" || typeof entry.logprob !== "number") continue;
    if (!Number.isFinite(entry.logprob)) continue;
    const norm = entry.token.trim().replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").toUpperCase();
    const matchedId = letterToChoiceId.get(norm);
    if (!matchedId) continue;
    const prev = bestLogprob.get(matchedId);
    if (prev === undefined || entry.logprob > prev) {
      bestLogprob.set(matchedId, entry.logprob);
    }
  }

  if (bestLogprob.size === 0) return null;

  let maxLp = -Infinity;
  for (const lp of bestLogprob.values()) {
    if (lp > maxLp) maxLp = lp;
  }

  const weights = new Map<string, number>();
  let totalWeight = 0;
  for (const c of choices) {
    const lp = bestLogprob.get(c.id);
    // Assign negligible mass to unseen options while keeping sum == 1.
    const w = lp === undefined ? 0 : Math.exp(lp - maxLp);
    weights.set(c.id, w);
    totalWeight += w;
  }
  if (totalWeight <= 0) return null;

  const probabilities: Record<string, number> = {};
  let winnerId = choices[0].id;
  let winnerProb = -1;
  for (const c of choices) {
    const p = (weights.get(c.id) ?? 0) / totalWeight;
    probabilities[c.id] = Number(p.toFixed(4));
    if (p > winnerProb) {
      winnerProb = p;
      winnerId = c.id;
    }
  }
  return {
    choiceId: winnerId,
    confidence: Number(winnerProb.toFixed(4)),
    probabilities,
  };
}

/**
 * Resolves a discrete choice from compact text output (letter `A`/`B`, choice ID, or JSON).
 */
export function resolveChoiceFromLetterOrText(
  choices: ReadonlyArray<DecisionChoice>,
  rawText: string,
): { choiceId: string; confidence: number; probabilities: Record<string, number> } | null {
  if (choices.length === 0) return null;
  const clean = rawText.trim();
  if (!clean) return null;

  const letters = choiceLetters(choices);
  let matchedId: string | null = null;

  // 1. JSON payload (e.g. {"choice":"A"} or {"choice":"PROGRESS_OK"})
  if (clean.startsWith("{")) {
    try {
      const parsed = JSON.parse(clean) as Record<string, unknown>;
      const rawVal = String(parsed.choice ?? parsed.id ?? parsed.answer ?? "").trim();
      if (rawVal) {
        const byId = choices.find((c) => c.id.toLowerCase() === rawVal.toLowerCase());
        if (byId) matchedId = byId.id;
        else {
          const idx = letters.indexOf(rawVal.toUpperCase());
          if (idx >= 0) matchedId = choices[idx].id;
        }
      }
    } catch {
      // fall through to token parsing
    }
  }

  // 2. Leading single option letter (`A`, `A)`, `B.`)
  if (!matchedId) {
    const m = /^\s*([A-Z])\b/.exec(clean.toUpperCase());
    if (m) {
      const idx = letters.indexOf(m[1]);
      if (idx >= 0) matchedId = choices[idx].id;
    }
  }

  // 3. Direct choice ID match inside response text
  if (!matchedId) {
    const low = clean.toLowerCase();
    for (const c of choices) {
      if (low.includes(c.id.toLowerCase())) {
        matchedId = c.id;
        break;
      }
    }
  }

  if (!matchedId) return null;

  const probabilities: Record<string, number> = {};
  const residual = choices.length > 1 ? 0.15 / (choices.length - 1) : 0;
  for (const c of choices) {
    probabilities[c.id] = Number((c.id === matchedId ? 0.85 : residual).toFixed(4));
  }
  return { choiceId: matchedId, confidence: 0.85, probabilities };
}

export function buildCompactDecisionPrompt(req: DecisionRequest): string {
  const letters = choiceLetters(req.choices);
  const optionLines = req.choices
    .map((c, i) => `${letters[i]}) [${c.id}] ${c.label}`)
    .join("\n");
  return [
    `STATE:\n${req.stateText.trim()}`,
    `QUESTION:\n${req.question.trim()}`,
    `OPTIONS:\n${optionLines}`,
    "Reply with ONLY the single option letter (e.g. A).",
  ].join("\n\n");
}

function parseJevResponse(
  choices: ReadonlyArray<DecisionChoice>,
  data: Record<string, unknown>,
): { choiceId: string; confidence: number; probabilities: Record<string, number> } | null {
  // Handle both `{ answers: { decision: { value, probabilities } } }` and flat `{ value, probabilities }`
  const answers = (data.answers ?? data.results ?? data.output) as
    | Record<string, unknown>
    | undefined;
  const node = (
    answers && typeof answers === "object" && "decision" in answers
      ? answers.decision
      : data
  ) as Record<string, unknown> | undefined;
  if (!node || typeof node !== "object") return null;

  const rawProbs = (node.probabilities ?? node.probs ?? node.distribution) as
    | Record<string, unknown>
    | undefined;
  const probabilities: Record<string, number> = {};

  if (rawProbs && typeof rawProbs === "object") {
    let sum = 0;
    for (const c of choices) {
      const v = Number(rawProbs[c.id] ?? rawProbs[c.label] ?? 0);
      const safe = Number.isFinite(v) && v > 0 ? v : 0;
      probabilities[c.id] = safe;
      sum += safe;
    }
    if (sum > 0) {
      let winnerId = choices[0].id;
      let winnerProb = -1;
      for (const c of choices) {
        const p = probabilities[c.id] / sum;
        probabilities[c.id] = Number(p.toFixed(4));
        if (p > winnerProb) {
          winnerProb = p;
          winnerId = c.id;
        }
      }
      return {
        choiceId: winnerId,
        confidence: Number(winnerProb.toFixed(4)),
        probabilities,
      };
    }
  }

  const rawValue = String(node.value ?? node.choice ?? node.selected ?? "").trim();
  if (!rawValue) return null;
  const matched = choices.find(
    (c) =>
      c.id.toLowerCase() === rawValue.toLowerCase() ||
      c.label.toLowerCase() === rawValue.toLowerCase(),
  );
  if (!matched) return null;
  const conf = Number(node.confidence ?? node.probability ?? 0.9);
  const clampedConf = Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0.9;
  const rest = choices.length > 1 ? (1 - clampedConf) / (choices.length - 1) : 0;
  for (const c of choices) {
    probabilities[c.id] = Number((c.id === matched.id ? clampedConf : rest).toFixed(4));
  }
  return {
    choiceId: matched.id,
    confidence: Number(clampedConf.toFixed(4)),
    probabilities,
  };
}

async function callJevAdapter(
  target: DecisionProviderTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<{ choiceId: string; confidence: number; probabilities: Record<string, number> } | null> {
  const baseUrl = normalizeUrl(target.creds.baseUrl, target.preset.defaultBaseUrl);
  const apiKey = target.creds.apiKey.trim();
  const hasImage = Boolean(req.frameBase64?.trim());

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (hasImage) {
    headers["TypeSafe-Danger-Zone-Images"] = "true";
  }

  const statePayload = hasImage
    ? [
        { type: "text", text: req.stateText.trim() },
        {
          type: "image_url",
          image_url: {
            url: `data:${req.frameMimeType || "image/jpeg"};base64,${req.frameBase64}`,
          },
        },
      ]
    : req.stateText.trim();

  const body = {
    model: target.model,
    state: statePayload,
    questions: {
      decision: {
        type: "choice",
        question: req.question.trim(),
        choices: req.choices.map((c) => ({ value: c.id, label: c.label })),
      },
    },
  };

  const resp = await fetch(`${baseUrl}/decisions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Jev HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }
  const data = (await resp.json()) as Record<string, unknown>;
  return parseJevResponse(req.choices, data);
}

async function callOpenAiDecisionAdapter(
  target: DecisionProviderTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<{ choiceId: string; confidence: number; probabilities: Record<string, number> } | null> {
  const baseUrl = normalizeUrl(target.creds.baseUrl, target.preset.defaultBaseUrl);
  const apiKey = target.creds.apiKey.trim();
  const promptText = buildCompactDecisionPrompt(req);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const userContent = req.frameBase64?.trim()
    ? [
        { type: "text", text: promptText },
        {
          type: "image_url",
          image_url: {
            url: `data:${req.frameMimeType || "image/jpeg"};base64,${req.frameBase64}`,
            detail: "low",
          },
        },
      ]
    : promptText;

  const basePayload: Record<string, unknown> = {
    model: target.model,
    messages: [
      {
        role: "system",
        content:
          "You are a fast, calibrated classifier. Output ONLY a single uppercase option letter (A, B, C, ...). Never explain.",
      },
      { role: "user", content: userContent },
    ],
    max_tokens: 2,
    temperature: 0,
    stream: false,
  };

  const doPost = async (withLogprobs: boolean) => {
    const payload = withLogprobs
      ? { ...basePayload, logprobs: true, top_logprobs: Math.min(8, Math.max(4, req.choices.length)) }
      : basePayload;
    return fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
    });
  };

  let resp = await doPost(true);
  // Gracefully retry without `logprobs` if a third-party OpenAI-compatible proxy rejects it.
  if (!resp.ok && (resp.status === 400 || resp.status === 422)) {
    resp = await doPost(false);
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Decision OpenAI HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }

  const data = (await resp.json()) as {
    choices?: Array<{
      message?: { content?: string };
      logprobs?: {
        content?: Array<{ top_logprobs?: Array<{ token?: string; logprob?: number }> }>;
      };
    }>;
  };
  const first = data.choices?.[0];
  const topLogprobs = first?.logprobs?.content?.[0]?.top_logprobs;
  if (Array.isArray(topLogprobs) && topLogprobs.length > 0) {
    const fromLp = computeRestrictedSoftmaxFromLogprobs(req.choices, topLogprobs);
    if (fromLp) return fromLp;
  }
  const text = String(first?.message?.content ?? "");
  return resolveChoiceFromLetterOrText(req.choices, text);
}

async function callGeminiDecisionAdapter(
  target: DecisionProviderTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<{ choiceId: string; confidence: number; probabilities: Record<string, number> } | null> {
  const baseUrl = normalizeUrl(target.creds.baseUrl, target.preset.defaultBaseUrl);
  const apiKey = target.creds.apiKey.trim();
  const promptText = buildCompactDecisionPrompt(req);
  const parts: Array<Record<string, unknown>> = [{ text: promptText }];
  if (req.frameBase64?.trim()) {
    parts.push({
      inlineData: {
        mimeType: req.frameMimeType || "image/jpeg",
        data: req.frameBase64,
      },
    });
  }

  const url = `${baseUrl}/models/${encodeURIComponent(target.model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    systemInstruction: {
      parts: [{ text: "Output ONLY a single uppercase option letter (A, B, C, ...). No prose." }],
    },
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 8,
      thinkingConfig: { thinkingBudget: 0 },
    },
  };

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Decision Gemini HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }
  const data = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = (data.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("");
  return resolveChoiceFromLetterOrText(req.choices, text);
}

async function callAnthropicDecisionAdapter(
  target: DecisionProviderTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<{ choiceId: string; confidence: number; probabilities: Record<string, number> } | null> {
  const baseUrl = normalizeUrl(target.creds.baseUrl, target.preset.defaultBaseUrl);
  const apiKey = target.creds.apiKey.trim();
  const promptText = buildCompactDecisionPrompt(req);
  const content: Array<Record<string, unknown>> = [{ type: "text", text: promptText }];
  if (req.frameBase64?.trim()) {
    content.push({
      type: "image",
      source: {
        type: "base64",
        media_type: req.frameMimeType || "image/jpeg",
        data: req.frameBase64,
      },
    });
  }

  const resp = await fetch(`${baseUrl}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: target.model,
      system: "Output ONLY a single uppercase option letter (A, B, C, ...). No explanation.",
      messages: [{ role: "user", content }],
      max_tokens: 8,
      temperature: 0,
    }),
    signal,
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Decision Anthropic HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }
  const data = (await resp.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const text = (data.content ?? [])
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("");
  return resolveChoiceFromLetterOrText(req.choices, text);
}

/**
 * Executes a fast, bounded probabilistic decision against any configured cloud decision provider.
 * Always resolves within `timeoutMs` (falling back safely on timeout or network error).
 */
export async function callDecisionModel(
  target: DecisionProviderTarget,
  req: DecisionRequest,
  fallbackChoiceId?: string,
): Promise<DecisionResult> {
  const start = Date.now();
  if (req.choices.length === 0) {
    return uniformFallbackResult({
      choices: req.choices,
      fallbackChoiceId,
      latencyMs: 0,
      target,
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
      reason: "aborted",
    });
  }
  req.signal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort("decision_timeout");
  }, effectiveTimeoutMs);

  try {
    let parsed: {
      choiceId: string;
      confidence: number;
      probabilities: Record<string, number>;
    } | null = null;

    if (target.preset.protocol === "jev") {
      parsed = await callJevAdapter(target, req, ctrl.signal);
    } else if (target.preset.protocol === "gemini") {
      parsed = await callGeminiDecisionAdapter(target, req, ctrl.signal);
    } else if (target.preset.protocol === "anthropic") {
      parsed = await callAnthropicDecisionAdapter(target, req, ctrl.signal);
    } else {
      parsed = await callOpenAiDecisionAdapter(target, req, ctrl.signal);
    }

    const latencyMs = Math.max(0, Date.now() - start);
    if (!parsed) {
      return uniformFallbackResult({
        choices: req.choices,
        fallbackChoiceId,
        latencyMs,
        target,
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
      protocol: target.preset.protocol,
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
      reason,
    });
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Minimal 2-choice probe used by the Settings UI "测试连接" button for Jev and decision providers.
 */
export async function testDecisionConnection(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  modelOverride?: string,
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const effectiveModel =
    modelOverride?.trim() ||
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
