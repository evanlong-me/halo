import { haloFetch } from "../../auth/network";
import { resolveRuntimeTarget, withOAuth401Retry } from "../../auth/runtime-auth";
import { readResponseStreamOrText } from "../../protocol/sse";
import {
  buildCompactDecisionPrompt,
  computeRestrictedSoftmaxFromLogprobs,
  extractDecisionUsage,
  parseNativeDecisionResponse,
  resolveChoiceFromLetterOrText,
  type ParsedDecisionAnswer,
} from "../parsers";
import type { DecisionRequest } from "../types";
import type { DecisionAdapterTarget } from "./types";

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
