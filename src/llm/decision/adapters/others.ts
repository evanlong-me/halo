import { haloFetch } from "../../auth/network";
import { resolveRuntimeTarget, withOAuth401Retry } from "../../auth/runtime-auth";
import { readResponseStreamOrText } from "../../protocol/sse";
import {
  buildCompactDecisionPrompt,
  choiceLetters,
  extractDecisionUsage,
  parseNativeDecisionResponse,
  resolveChoiceFromLetterOrText,
  type ParsedDecisionAnswer,
} from "../parsers";
import type { DecisionRequest } from "../types";
import { callOpenAiLogprobsAdapter } from "./openai";
import type { DecisionAdapterTarget } from "./types";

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
