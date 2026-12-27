import { haloFetch } from "../../auth/network";
import { resolveRuntimeTarget, withOAuth401Retry } from "../../auth/runtime-auth";
import { readResponseStreamOrText } from "../../protocol/sse";
import {
  buildCompactDecisionPrompt,
  choiceLetters,
  computeRestrictedSoftmaxFromLogprobs,
  extractDecisionUsage,
  parseNativeDecisionResponse,
  resolveChoiceFromLetterOrText,
  type ParsedDecisionAnswer,
} from "../parsers";
import type { DecisionRequest } from "../types";
import type { DecisionAdapterTarget } from "./types";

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
