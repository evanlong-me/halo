/**
 * Provider-specific HTTP transport adapters for Halo's unified Decision Client.
 *
 * Uses `resolveRuntimeTarget` and `withOAuth401Retry` from `runtime-auth.ts` and
 * `readResponseStreamOrText` from `transport.ts` so every subscription/plan/gateway
 * automatically inherits OAuth 401 refresh, plan headers, Copilot vision/OpenCode headers,
 * and stream-safe SSE parsing with zero duplicated logic.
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
import { haloFetch } from "./network";
import type { ProviderCredentials, ProviderPreset } from "./providers";
import { resolveRuntimeTarget, withOAuth401Retry } from "./runtime-auth";
import { readResponseStreamOrText } from "./transport";

export interface DecisionAdapterTarget {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  timeoutMs?: number;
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
  const runtime = await resolveRuntimeTarget(target.preset, target.creds, { model: target.model });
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

  const resp = await haloFetch(`${runtime.baseUrl}/decisions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": runtime.apiKey,
      ...runtime.headers,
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
 * uses native `text/x.enum` + `responseSchema` + `responseLogprobs`, falling back cleanly
 * without `thinkingConfig`/`responseSchema` if a model rejects them with HTTP 400/422.
 */
export async function callGeminiEnumAdapter(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<ParsedDecisionAnswer | null> {
  const runtime = await resolveRuntimeTarget(target.preset, target.creds, { model: target.model });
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

  const cleanModel = target.model.replace(/^models\//i, "").trim();
  const lowModel = cleanModel.toLowerCase();
  const thinkingConfig = lowModel.includes("2.5")
    ? { thinkingBudget: 0 }
    : { thinkingLevel: "MINIMAL" };

  const url = `${runtime.baseUrl}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(runtime.apiKey)}`;
  const doPost = async (useEnumAndLogprobs: boolean, includeThinking: boolean) => {
    const generationConfig: Record<string, unknown> = useEnumAndLogprobs
      ? {
          temperature: 0,
          maxOutputTokens: 16,
          ...(includeThinking ? { thinkingConfig } : {}),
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
        };

    return haloFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...runtime.headers },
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

  let resp = await doPost(true, true);
  if (!resp.ok && (resp.status === 400 || resp.status === 422)) {
    resp = await doPost(false, false);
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
  const runtime = await resolveRuntimeTarget(target.preset, target.creds, { model: target.model });
  const headers: Record<string, string> = { "Content-Type": "application/json", ...runtime.headers };
  if (runtime.apiKey) headers.Authorization = `Bearer ${runtime.apiKey}`;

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

  const resp = await haloFetch(`${runtime.baseUrl}/decisions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });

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
 * Works across OpenAI, Copilot (with automatic OAuth 401 refresh), OpenCode, gateways,
 * DeepSeek, Qwen, Zhipu, Kimi, Doubao, MiniMax, and custom gateways.
 */
export async function callOpenAiLogprobsAdapter(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<ParsedDecisionAnswer | null> {
  const hasImages = Boolean(req.frameBase64?.trim());
  const promptText = buildCompactDecisionPrompt(req);

  const userContent = hasImages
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

  const baseMessages = [
    {
      role: "system",
      content:
        "You are a fast, calibrated classifier. Output ONLY a single uppercase option letter (A, B, C, ...). Never explain.",
    },
    { role: "user", content: userContent },
  ];

  return withOAuth401Retry(
    target.preset,
    target.creds,
    { model: target.model, hasImages, requestPrefix: "req_halo_dec", signal },
    async (runtime) => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...runtime.headers,
      };
      if (runtime.apiKey) headers.Authorization = `Bearer ${runtime.apiKey}`;

      const doPost = async (variant: "full" | "no_logprobs" | "minimal") => {
        const payload: Record<string, unknown> =
          variant === "full"
            ? {
                model: target.model,
                messages: baseMessages,
                max_tokens: 2,
                temperature: 0,
                stream: false,
                logprobs: true,
                top_logprobs: Math.min(8, Math.max(4, req.choices.length)),
              }
            : variant === "no_logprobs"
              ? {
                  model: target.model,
                  messages: baseMessages,
                  max_tokens: 4,
                  temperature: 0,
                  stream: false,
                }
              : {
                  model: target.model,
                  messages: baseMessages,
                  max_completion_tokens: 8,
                  stream: false,
                };
        return haloFetch(`${runtime.baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal,
        });
      };

      let resp = await doPost("full");
      if (!resp.ok && (resp.status === 400 || resp.status === 422)) {
        resp = await doPost("no_logprobs");
      }
      if (!resp.ok && (resp.status === 400 || resp.status === 422)) {
        resp = await doPost("minimal");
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
    },
  );
}

/**
 * OpenAI Responses API (`chatgpt.com/backend-api/codex/responses` or `/v1/responses`)
 * compact single-letter decision adapter with automatic OAuth 401 refresh and stream-safe SSE parsing.
 */
export async function callOpenAiResponsesDecisionAdapter(
  target: DecisionAdapterTarget,
  req: DecisionRequest,
  signal: AbortSignal,
): Promise<ParsedDecisionAnswer | null> {
  const hasImages = Boolean(req.frameBase64?.trim());
  const promptText = buildCompactDecisionPrompt(req);
  const parts: Record<string, unknown>[] = [{ type: "input_text", text: promptText }];
  if (hasImages) {
    parts.push({
      type: "input_image",
      image_url: `data:${req.frameMimeType || "image/jpeg"};base64,${req.frameBase64}`,
    });
  }

  return withOAuth401Retry(
    target.preset,
    target.creds,
    { model: target.model, hasImages, requestPrefix: "req_halo_dec", signal },
    async (runtime) => {
      const endpoint = runtime.baseUrl.endsWith("/responses")
        ? runtime.baseUrl
        : `${runtime.baseUrl}/responses`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...runtime.headers,
      };
      if (runtime.apiKey) headers.Authorization = `Bearer ${runtime.apiKey}`;

      const resp = await haloFetch(endpoint, {
        method: "POST",
        headers,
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

      let text = "";
      let usageObj: Record<string, unknown> | undefined;
      const bodyRes = await readResponseStreamOrText({
        resp,
        signal,
        onSseEvent: (_ev, obj) => {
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
            (obj.type === "response.completed" || obj.type === "response.done" || obj.type === "response.incomplete") &&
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
        },
      });

      if (!bodyRes.streamed) {
        usageObj = bodyRes.data;
        if (typeof bodyRes.data.output_text === "string") {
          text = bodyRes.data.output_text;
        } else if (Array.isArray(bodyRes.data.output)) {
          for (const item of bodyRes.data.output as Record<string, unknown>[]) {
            if (item?.type === "message" && Array.isArray(item.content)) {
              for (const part of item.content as Record<string, unknown>[]) {
                if (typeof part?.text === "string") text += part.text;
              }
            }
          }
        }
      }

      const usage = usageObj ? extractDecisionUsage(usageObj, req) : undefined;
      const resolved = resolveChoiceFromLetterOrText(req.choices, text);
      return resolved ? { ...resolved, usage } : null;
    },
  );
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
  const runtime = await resolveRuntimeTarget(target.preset, target.creds, { model: target.model });
  const endpoint = runtime.baseUrl.endsWith("/systemone")
    ? runtime.baseUrl
    : `${runtime.baseUrl}/systemone`;
  const hasImage = Boolean(req.frameBase64?.trim());

  const headers: Record<string, string> = { "Content-Type": "application/json", ...runtime.headers };
  if (runtime.apiKey) headers.Authorization = `Bearer ${runtime.apiKey}`;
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
  const runtime = await resolveRuntimeTarget(target.preset, target.creds, { model: target.model });
  const headers: Record<string, string> = { "Content-Type": "application/json", ...runtime.headers };
  if (runtime.apiKey) headers.Authorization = `Bearer ${runtime.apiKey}`;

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

  const resp = await haloFetch(`${runtime.baseUrl}/decisions`, {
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
  const runtime = await resolveRuntimeTarget(target.preset, target.creds, { model: target.model });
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

  const resp = await haloFetch(`${runtime.baseUrl}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": runtime.apiKey,
      "anthropic-version": "2023-06-01",
      ...runtime.headers,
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
