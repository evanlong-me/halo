import { logEvent } from "../../../agent/system/logger";
import { withOAuth401Retry } from "../../auth/runtime-auth";
import { formatGeminiContents, formatGeminiFunctionDeclarations } from "../formatters/gemini";
import { parseToolArgs } from "../parsers";
import {
  buildThinkingPatch,
  downgradeMinimalThinkingCache,
  isUnsupportedThinkingError,
  stripThinkingFields,
  thinkingCacheKey,
  unsupportedIncludeThoughtsCache,
  unsupportedThinkingCache,
} from "../thinking";
import { extractApiErrorMessage, formatFriendlyHttpError, formatFriendlyError, hasEmbeddedApiError } from "../errors";
import { resolveAdaptiveFirstByteTimeoutMs } from "../sse";
import { fetchSseOrJsonWithRetry } from "../transport";
import type { ModelResponse, ProtocolCallParams, TokenUsage, ToolCall } from "../types";
import { estimateFallbackUsage, extractGeminiTokenUsage, mergeStreamTokenUsage } from "../usage";

export async function callGemini(params: ProtocolCallParams): Promise<ModelResponse> {
  const { target } = params;
  const contents = formatGeminiContents(params.messages, params.systemPromptDynamic, {
    allowImages: params.allowImages,
  });
  const cacheKey = thinkingCacheKey(target.providerId, target.baseUrl, params.model);
  const wantStream = Boolean(params.onTextDelta || params.onToolCallReady);

  const baseBody: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: params.systemPrompt }] },
    contents,
  };
  if (params.tools.length > 0) {
    baseBody.tools = [
      {
        functionDeclarations: formatGeminiFunctionDeclarations(params.tools),
      },
    ];
  }

  const cleanModel = params.model.replace(/^models\//i, "").trim();
  const url = wantStream
    ? `${target.baseUrl}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(
        target.apiKey,
      )}`
    : `${target.baseUrl}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(
        target.apiKey,
      )}`;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...target.headers,
  };

  const wantThoughtHeartbeat =
    wantStream &&
    params.thinkingLevel !== "minimal" &&
    !unsupportedIncludeThoughtsCache.has(cacheKey);

  const applyPatch = (downgrade = false, includeThoughts = wantThoughtHeartbeat): Record<string, unknown> => {
    if (unsupportedThinkingCache.has(cacheKey)) return baseBody;
    return {
      ...baseBody,
      ...buildThinkingPatch({
        protocol: "gemini",
        providerId: target.providerId,
        model: cleanModel,
        level: params.thinkingLevel,
        downgradeMinimalToLow: downgrade || downgradeMinimalThinkingCache.has(cacheKey),
        includeThoughts,
      }),
    };
  };

  let streamText = "";
  const streamToolCalls: ToolCall[] = [];
  let streamUsage: TokenUsage | undefined;
  let streamError: string | null = null;
  let streamFinishReason = "";
  let streamBlockReason = "";
  let sseEventCount = 0;
  let notifiedToolStart = false;

  const resetStreamState = () => {
    streamText = "";
    streamToolCalls.length = 0;
    streamUsage = undefined;
    streamError = null;
    streamFinishReason = "";
    streamBlockReason = "";
    sseEventCount = 0;
    notifiedToolStart = false;
  };

  const onGeminiSse = wantStream
    ? (_ev: string | null, chunk: Record<string, unknown>) => {
        sseEventCount += 1;
        if (hasEmbeddedApiError(chunk)) {
          streamError = extractApiErrorMessage(chunk, 200);
          return;
        }
        const u = extractGeminiTokenUsage(chunk);
        if (u) streamUsage = mergeStreamTokenUsage(streamUsage, u);
        const feedbackBlock = String(
          (chunk.promptFeedback as Record<string, unknown> | undefined)?.blockReason ?? "",
        );
        if (feedbackBlock) streamBlockReason = feedbackBlock;
        const candidates = (chunk.candidates as Array<Record<string, unknown>> | undefined) ?? [];
        const firstCand = candidates[0];
        if (typeof firstCand?.finishReason === "string" && firstCand.finishReason) {
          streamFinishReason = firstCand.finishReason;
        }
        const content = firstCand?.content as Record<string, unknown> | undefined;
        const parts = (content?.parts as Array<Record<string, unknown>> | undefined) ?? [];
        for (const part of parts) {
          if (part.functionCall && typeof part.functionCall === "object") {
            const fc = part.functionCall as Record<string, unknown>;
            const parsed = parseToolArgs(fc.args);
            const rawId = typeof fc.id === "string" && fc.id.trim() ? fc.id.trim() : undefined;
            const fnName = typeof fc.name === "string" ? fc.name.trim() : "";
            const callIdx = streamToolCalls.length;
            const readyCall: ToolCall = {
              id: rawId ?? `gem_${Date.now()}_${callIdx}`,
              name: fnName,
              arguments: parsed.args,
              parseError: parsed.parseError,
              geminiCallId: rawId,
              thoughtSignature:
                typeof part.thoughtSignature === "string" ? part.thoughtSignature : undefined,
            };
            streamToolCalls.push(readyCall);
            if (!notifiedToolStart) {
              notifiedToolStart = true;
              params.onToolCallStart?.(fnName || "tool");
            }
            params.onToolCallReady?.(readyCall, callIdx);
          }
          if (typeof part.text === "string" && !part.thought) {
            streamText += part.text;
            params.onTextDelta?.(part.text);
          }
        }
      }
    : undefined;

  let body = applyPatch(false, wantThoughtHeartbeat);
  const runGeminiRequest = () =>
    fetchSseOrJsonWithRetry({
      url,
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
      firstByteTimeoutMs: params.firstByteTimeoutMs,
      onFirstByteRetry: params.onFirstByteRetry,
      onSseEvent: onGeminiSse,
    });

  let res = await runGeminiRequest();

  if (!res.ok && !unsupportedThinkingCache.has(cacheKey)) {
    const msg = extractApiErrorMessage(res.data, res.status);
    if (isUnsupportedThinkingError(res.status, msg)) {
      if (wantThoughtHeartbeat) {
        body = applyPatch(false, false);
        resetStreamState();
        res = await runGeminiRequest();
        if (res.ok) {
          unsupportedIncludeThoughtsCache.add(cacheKey);
        }
      }
      if (!res.ok && params.thinkingLevel === "minimal") {
        body = applyPatch(true, false);
        resetStreamState();
        res = await runGeminiRequest();
        if (res.ok) {
          downgradeMinimalThinkingCache.add(cacheKey);
        }
      }
      if (!res.ok) {
        const msg2 = extractApiErrorMessage(res.data, res.status);
        if (isUnsupportedThinkingError(res.status, msg2)) {
          unsupportedThinkingCache.add(cacheKey);
          body = stripThinkingFields(baseBody);
          resetStreamState();
          res = await runGeminiRequest();
        }
      }
    }
  }

  const { ok, status, data, streamed } = res;
  if (!ok) {
    const msg = extractApiErrorMessage(data, status);
    throw new Error(formatFriendlyHttpError(status, msg));
  }

  if (streamed) {
    if (streamError && !streamText.trim() && streamToolCalls.length === 0) {
      throw new Error(formatFriendlyError(streamError));
    }
    if (!streamText.trim() && streamToolCalls.length === 0) {
      if (streamBlockReason) {
        throw new Error(`Gemini 拒绝处理该请求 (${streamBlockReason})`);
      }
      if (streamFinishReason && streamFinishReason !== "STOP") {
        throw new Error(`Gemini 未返回有效内容 (${streamFinishReason})`);
      }
      logEvent({
        level: "warn",
        module: "llm",
        event: "llm.empty_response",
        ok: false,
        msg: `Empty Gemini stream from ${target.providerId}/${params.model}`,
        data: {
          provider: target.providerId,
          model: params.model,
          protocol: "gemini",
          streamed: true,
          sseEventCount,
          contentType: res.contentType,
          rawPreview: res.rawPreview,
        },
      });
    }
    const usage =
      streamUsage ??
      estimateFallbackUsage(
        params.systemPrompt,
        params.messages,
        params.tools,
        streamText,
        streamToolCalls,
      );
    return { text: streamText, toolCalls: streamToolCalls, usage };
  }

  if (hasEmbeddedApiError(data)) {
    const msg = extractApiErrorMessage(data, status);
    throw new Error(formatFriendlyHttpError(status, msg));
  }

  const candidates = (data.candidates as Array<Record<string, unknown>> | undefined) ?? [];
  const firstCandidate = candidates[0];
  const content = firstCandidate?.content as Record<string, unknown> | undefined;
  const parts = (content?.parts as Array<Record<string, unknown>> | undefined) ?? [];

  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (typeof part.text === "string" && !part.thought) {
      texts.push(part.text);
    }
    if (part.functionCall && typeof part.functionCall === "object") {
      const fc = part.functionCall as Record<string, unknown>;
      const parsed = parseToolArgs(fc.args);
      const rawId = typeof fc.id === "string" && fc.id.trim() ? fc.id.trim() : undefined;
      toolCalls.push({
        id: rawId ?? `gem_${Date.now()}_${i}`,
        name: typeof fc.name === "string" ? fc.name.trim() : "",
        arguments: parsed.args,
        parseError: parsed.parseError,
        geminiCallId: rawId,
        thoughtSignature:
          typeof part.thoughtSignature === "string" ? part.thoughtSignature : undefined,
      });
    }
  }

  if (texts.length === 0 && toolCalls.length === 0) {
    const finishReason = String(firstCandidate?.finishReason ?? "");
    const blockReason = String(
      (data.promptFeedback as Record<string, unknown> | undefined)?.blockReason ?? "",
    );
    if (blockReason) {
      throw new Error(`Gemini 拒绝处理该请求 (${blockReason})`);
    }
    if (finishReason && finishReason !== "STOP") {
      throw new Error(`Gemini 未返回有效内容 (${finishReason})`);
    }
  }

  const text = texts.join("\n");
  if (wantStream && toolCalls.length > 0 && !notifiedToolStart) {
    notifiedToolStart = true;
    params.onToolCallStart?.(toolCalls[0].name || "tool");
  }
  if (text && wantStream) {
    params.onTextDelta?.(text);
  }
  const usage =
    extractGeminiTokenUsage(data) ??
    estimateFallbackUsage(params.systemPrompt, params.messages, params.tools, text, toolCalls);

  return { text, toolCalls, usage };
}
