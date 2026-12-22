/**
 * Provider-specific HTTP transport adapters for Halo's unified Decision Client.
 *
 * Each adapter is small, isolated, and returns a normalized `ParsedDecisionAnswer`:
 *  1. `callGeminiDecisionsNative`  -> Google `POST /v1beta/decisions` (`gemini-decision-2/1`)
 *  2. `callGeminiEnumAdapter`      -> Google `generateContent` (`text/x.enum` + `responseLogprobs`)
 *  3. `callOpenAiDecisionsNative`  -> OpenAI `POST /v1/decisions` (`gpt-6-luna`)
 *  4. `callOpenAiLogprobsAdapter`  -> OpenAI / DeepSeek / OpenRouter / Qwen / Doubao / Custom
 *  5. `callJevDecisionsNative`     -> TypeSafe AI `POST /v1/decisions` (`jev-1.14/1.13`)
 *  6. `callAnthropicEnumAdapter`   -> Anthropic `POST /v1/messages` compact single-letter choice
 */

import {
  buildCompactDecisionPrompt,
  computeRestrictedSoftmaxFromLogprobs,
  extractDecisionUsage,
  parseNativeDecisionResponse,
  resolveChoiceFromLetterOrText,
  type ParsedDecisionAnswer,
} from "./decision-parsers";
import type { DecisionRequest } from "./decision-types";
import { resolveOAuthRequestAuth, type OAuthProviderId } from "./oauth";
import {
  isProviderUsingOAuth,
  resolveEffectiveBaseUrl,
  resolveEffectivePlanHeaders,
  type ProviderCredentials,
  type ProviderPreset,
} from "./providers";

export interface DecisionAdapterTarget {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  timeoutMs?: number;
}

function normalizeUrl(raw: string | undefined, fallback: string): string {
  const clean = (raw ?? "").trim() || fallback.trim();
  return clean.replace(/\/+$/, "");
}

/**
 * Google Gemini Decisions API (`gemini-decision-2`, `gemini-decision-1`):
 * single-pass multimodal evaluation with zero output tokens.
 */
export async function callGeminiDecisionsNative(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<ParsedDecisionAnswer | null> {
  const baseUrl = normalizeUrl(target.creds.baseUrl, target.preset.defaultBaseUrl);
  const apiKey = target.creds.apiKey.trim();

  const inputBlocks: Array<Record<string, unknown>> = [
    { type: "text", text: req.stateText.trim() },
  ];
  if (req.frameBase64?.trim()) {
    inputBlocks.push({
      type: "image",
      mime_type: req.frameMimeType || "image/jpeg",
      data: req.frameBase64,
      resolution: "low",
    });
  }

  const criteria: Record<string, string> = {};
  for (const c of req.choices) {
    criteria[c.id] = c.label;
  }

  const body = {
    model: target.model,
    input: inputBlocks.length === 1 ? req.stateText.trim() : inputBlocks,
    questions: {
      decision: {
        type: "choice",
        instructions: req.question.trim(),
        criteria,
      },
    },
  };

  const resp = await fetch(`${baseUrl}/decisions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Gemini Decisions HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }
  const data = (await resp.json()) as Record<string, unknown>;
  const parsed = parseNativeDecisionResponse(req.choices, data);
  return parsed ? { ...parsed, usage: extractDecisionUsage(data, req) } : null;
}

/**
 * Standard Google Gemini models (`gemini-3.8-flash`, `gemini-2.5-flash-lite`, etc.):
 * uses native `text/x.enum` + `responseSchema` + `responseLogprobs` with `thinkingBudget: 0`.
 */
export async function callGeminiEnumAdapter(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<ParsedDecisionAnswer | null> {
  const baseUrl = normalizeUrl(target.creds.baseUrl, target.preset.defaultBaseUrl);
  const apiKey = target.creds.apiKey.trim();
  const promptText = [
    `STATE:\n${req.stateText.trim()}`,
    `QUESTION:\n${req.question.trim()}`,
    `OPTIONS:\n${req.choices.map((c) => `- ${c.id}: ${c.label}`).join("\n")}`,
    "Select the single best option ID.",
  ].join("\n\n");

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
  const doPost = async (useEnumAndLogprobs: boolean) => {
    const generationConfig: Record<string, unknown> = useEnumAndLogprobs
      ? {
          temperature: 0,
          maxOutputTokens: 16,
          thinkingConfig: { thinkingBudget: 0 },
          responseMimeType: "text/x.enum",
          responseSchema: {
            type: "STRING",
            enum: req.choices.map((c) => c.id),
          },
          responseLogprobs: true,
          logprobs: Math.min(8, Math.max(4, req.choices.length)),
        }
      : {
          temperature: 0,
          maxOutputTokens: 16,
          thinkingConfig: { thinkingBudget: 0 },
        };

    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: "Return ONLY the exact matching option ID. No explanation." }],
        },
        contents: [{ role: "user", parts }],
        generationConfig,
      }),
      signal,
    });
  };

  let resp = await doPost(true);
  if (!resp.ok && (resp.status === 400 || resp.status === 422)) {
    resp = await doPost(false);
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Decision Gemini HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }

  const data = (await resp.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      logprobsResult?: {
        topCandidates?: Array<{
          candidates?: Array<{ token?: string; logProbability?: number }>;
        }>;
      };
    }>;
  };
  const cand = data.candidates?.[0];
  const usage = extractDecisionUsage(data as unknown as Record<string, unknown>, req);
  const topCands = cand?.logprobsResult?.topCandidates?.[0]?.candidates;
  if (Array.isArray(topCands) && topCands.length > 0) {
    const mapped = topCands.map((c) => ({ token: c.token, logprob: c.logProbability }));
    const fromLp = computeRestrictedSoftmaxFromLogprobs(req.choices, mapped);
    if (fromLp) return { ...fromLp, usage };
  }
  const text = (cand?.content?.parts ?? []).map((p) => p.text ?? "").join("");
  const resolved = resolveChoiceFromLetterOrText(req.choices, text);
  return resolved ? { ...resolved, usage } : null;
}

/**
 * OpenAI native Decisions API (`POST /v1/decisions`, e.g. `gpt-6-luna`).
 * Falls back cleanly to `callOpenAiLogprobsAdapter` if a custom proxy does not expose `/decisions`.
 */
export async function callOpenAiDecisionsNative(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<{ parsed: ParsedDecisionAnswer | null; fellBackToChat: boolean }> {
  const baseUrl = normalizeUrl(target.creds.baseUrl, target.preset.defaultBaseUrl);
  const apiKey = target.creds.apiKey.trim();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const inputPayload = req.frameBase64?.trim()
    ? [
        {
          role: "user",
          content: [
            { type: "input_text", text: req.stateText.trim() },
            {
              type: "input_image",
              image_url: `data:${req.frameMimeType || "image/jpeg"};base64,${req.frameBase64}`,
            },
          ],
        },
      ]
    : req.stateText.trim();

  const body = {
    model: target.model,
    input: inputPayload,
    questions: [
      {
        type: "choice",
        name: "decision",
        instructions: req.question.trim(),
        choices: req.choices.map((c) => ({ value: c.id, description: c.label })),
      },
    ],
  };

  const resp = await fetch(`${baseUrl}/decisions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });

  // Third-party OpenAI-compatible proxies may only implement `/chat/completions`
  if (resp.status === 404 || resp.status === 405 || resp.status === 501) {
    const fallback = await callOpenAiLogprobsAdapter(target, req, signal);
    return { parsed: fallback, fellBackToChat: true };
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`OpenAI Decisions HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }

  const data = (await resp.json()) as Record<string, unknown>;
  const parsed = parseNativeDecisionResponse(req.choices, data);
  return {
    parsed: parsed ? { ...parsed, usage: extractDecisionUsage(data, req) } : null,
    fellBackToChat: false,
  };
}

/**
 * Universal OpenAI-compatible constrained single-token `logprobs` classifier.
 * Works across OpenAI, DeepSeek, OpenRouter, Qwen, Zhipu, Kimi, Doubao, MiniMax, and custom gateways.
 */
export async function callOpenAiLogprobsAdapter(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<ParsedDecisionAnswer | null> {
  let baseUrl = resolveEffectiveBaseUrl(target.preset, target.creds);
  let apiKey = target.creds.apiKey.trim();
  let extraHeaders = resolveEffectivePlanHeaders(target.preset, target.creds);
  if (isProviderUsingOAuth(target.preset, target.creds)) {
    const oauth = await resolveOAuthRequestAuth(target.preset.id as OAuthProviderId);
    baseUrl = oauth.baseUrl;
    apiKey = oauth.bearerToken;
    extraHeaders = { ...extraHeaders, ...oauth.extraHeaders };
  }
  const promptText = buildCompactDecisionPrompt(req);
  const headers: Record<string, string> = { "Content-Type": "application/json", ...extraHeaders };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (target.preset.id === "github_copilot" && req.frameBase64?.trim()) {
    headers["Copilot-Vision-Request"] = "true";
  }
  if (target.preset.id === "opencode") {
    headers["x-opencode-session"] = headers["x-opencode-session"] || "ses_halo_decision";
    headers["x-opencode-request"] =
      headers["x-opencode-request"] || `req_halo_dec_${Date.now().toString(36)}`;
    headers["x-opencode-client"] = headers["x-opencode-client"] || "cli";
  }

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
      ? {
          ...basePayload,
          logprobs: true,
          top_logprobs: Math.min(8, Math.max(4, req.choices.length)),
        }
      : basePayload;
    return fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
    });
  };

  let resp = await doPost(true);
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
  const usage = extractDecisionUsage(data as unknown as Record<string, unknown>, req);
  const topLogprobs = first?.logprobs?.content?.[0]?.top_logprobs;
  if (Array.isArray(topLogprobs) && topLogprobs.length > 0) {
    const fromLp = computeRestrictedSoftmaxFromLogprobs(req.choices, topLogprobs);
    if (fromLp) return { ...fromLp, usage };
  }
  const text = String(first?.message?.content ?? "");
  const resolved = resolveChoiceFromLetterOrText(req.choices, text);
  return resolved ? { ...resolved, usage } : null;
}

/**
 * OpenAI Responses API (`chatgpt.com/backend-api/codex/responses`) compact single-letter
 * decision adapter for ChatGPT OAuth subscriptions.
 */
export async function callOpenAiResponsesDecisionAdapter(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<ParsedDecisionAnswer | null> {
  const oauth = await resolveOAuthRequestAuth(target.preset.id as OAuthProviderId);
  const endpoint = oauth.baseUrl.endsWith("/responses")
    ? oauth.baseUrl
    : `${oauth.baseUrl}/responses`;
  const promptText = buildCompactDecisionPrompt(req);
  const parts: Record<string, unknown>[] = [{ type: "input_text", text: promptText }];
  if (req.frameBase64?.trim()) {
    parts.push({
      type: "input_image",
      image_url: `data:${req.frameMimeType || "image/jpeg"};base64,${req.frameBase64}`,
    });
  }
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      Authorization: `Bearer ${oauth.bearerToken}`,
      ...oauth.extraHeaders,
    },
    body: JSON.stringify({
      model: target.model,
      instructions:
        "You are a fast, calibrated classifier. Output ONLY a single uppercase option letter (A, B, C, ...). Never explain.",
      input: [{ type: "message", role: "user", content: parts }],
      store: false,
      stream: true,
    }),
    signal,
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Decision Responses HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }
  const raw = await resp.text();
  let text = "";
  let usageObj: Record<string, unknown> | undefined;
  const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/event-stream") || raw.includes("data:")) {
    for (const line of raw.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const obj = JSON.parse(payload) as Record<string, unknown>;
        if (obj.type === "response.output_text.delta" && typeof obj.delta === "string") {
          text += obj.delta;
        } else if (obj.type === "response.output_text.done" && !text && typeof obj.text === "string") {
          text = obj.text;
        } else if (
          obj.type === "response.content_part.done" &&
          !text &&
          obj.part &&
          typeof obj.part === "object" &&
          typeof (obj.part as Record<string, unknown>).text === "string"
        ) {
          text = String((obj.part as Record<string, unknown>).text);
        } else if (
          (obj.type === "response.completed" || obj.type === "response.done") &&
          obj.response &&
          typeof obj.response === "object"
        ) {
          usageObj = obj.response as Record<string, unknown>;
          if (!text && Array.isArray(usageObj.output)) {
            for (const item of usageObj.output as Record<string, unknown>[]) {
              if (item?.type === "message" && Array.isArray(item.content)) {
                for (const part of item.content as Record<string, unknown>[]) {
                  if (typeof part?.text === "string") text += part.text;
                }
              }
            }
          }
        }
      } catch {
        // Ignore partial SSE chunk
      }
    }
  } else {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      usageObj = obj;
      if (typeof obj.output_text === "string") text = obj.output_text;
    } catch {
      text = raw;
    }
  }
  const usage = usageObj ? extractDecisionUsage(usageObj, req) : undefined;
  const resolved = resolveChoiceFromLetterOrText(req.choices, text);
  return resolved ? { ...resolved, usage } : null;
}

/**
 * TypeSafe AI Jev native System One API (`POST /v1/systemone`).
 * Uses official `instructions` + `criteria` map for Choice primitives.
 */
export async function callJevDecisionsNative(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<ParsedDecisionAnswer | null> {
  const baseUrl = normalizeUrl(target.creds.baseUrl, target.preset.defaultBaseUrl);
  const endpoint = baseUrl.endsWith("/systemone") ? baseUrl : `${baseUrl}/systemone`;
  const apiKey = target.creds.apiKey.trim();
  const hasImage = Boolean(req.frameBase64?.trim());

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (hasImage) headers["TypeSafe-Danger-Zone-Images"] = "true";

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

  const criteria: Record<string, string> = {};
  for (const c of req.choices) {
    criteria[c.id] = c.label;
  }

  const resp = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: target.model,
      state: statePayload,
      questions: {
        decision: {
          type: "choice",
          instructions: req.question.trim(),
          criteria,
        },
      },
    }),
    signal,
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Jev HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }
  const data = (await resp.json()) as Record<string, unknown>;
  const parsed = parseNativeDecisionResponse(req.choices, data);
  return parsed ? { ...parsed, usage: extractDecisionUsage(data, req) } : null;
}

/**
 * OpenRouter unified Decisions endpoint (`POST /api/v1/decisions`) for routed decision models
 * (`typesafe/jev-latest`, `google/gemini-decision-2`, `openai/gpt-6-luna`), with graceful
 * fallback to `/chat/completions` logprobs if a route does not support `/decisions`.
 */
export async function callOpenRouterDecisionsNative(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<{ parsed: ParsedDecisionAnswer | null; fellBackToChat: boolean }> {
  const baseUrl = normalizeUrl(target.creds.baseUrl, target.preset.defaultBaseUrl);
  const apiKey = target.creds.apiKey.trim();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const criteria: Record<string, string> = {};
  for (const c of req.choices) {
    criteria[c.id] = c.label;
  }

  const statePayload = req.frameBase64?.trim()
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

  const resp = await fetch(`${baseUrl}/decisions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: target.model,
      state: statePayload,
      input: statePayload,
      questions: {
        decision: {
          type: "choice",
          instructions: req.question.trim(),
          criteria,
        },
      },
    }),
    signal,
  });

  if (resp.status === 404 || resp.status === 405 || resp.status === 501) {
    const fallback = await callOpenAiLogprobsAdapter(target, req, signal);
    return { parsed: fallback, fellBackToChat: true };
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`OpenRouter Decisions HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }
  const data = (await resp.json()) as Record<string, unknown>;
  const parsed = parseNativeDecisionResponse(req.choices, data);
  return {
    parsed: parsed ? { ...parsed, usage: extractDecisionUsage(data, req) } : null,
    fellBackToChat: false,
  };
}

/**
 * Anthropic compact single-letter classifier (`POST /v1/messages`).
 */
export async function callAnthropicEnumAdapter(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<ParsedDecisionAnswer | null> {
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
  const resolved = resolveChoiceFromLetterOrText(req.choices, text);
  return resolved
    ? { ...resolved, usage: extractDecisionUsage(data as unknown as Record<string, unknown>, req) }
    : null;
}
