import { logEvent } from "../../../agent/system/logger";
import { formatOpenAIResponsesInput } from "../formatters/openai";
import { parseToolArgs } from "../parsers";
import {
  buildThinkingPatch,
  isUnsupportedThinkingError,
  stripThinkingFields,
  thinkingCacheKey,
  unsupportedPromptCacheKeyCache,
  unsupportedThinkingCache,
} from "../thinking";
import { extractApiErrorMessage, formatFriendlyHttpError, formatFriendlyError, hasEmbeddedApiError } from "../errors";
import { fetchSseOrJsonWithRetry } from "../transport";
import type { ModelResponse, ProtocolCallParams, ToolCall } from "../types";
import { estimateFallbackUsage, extractOpenAITokenUsage } from "../usage";
import {
  createResponsesStreamTracker,
  extractResponsePartText,
  hasNonStreamResponseJsonOutput,
} from "./openai-responses-stream";

export async function callOpenAIResponses(params: ProtocolCallParams): Promise<ModelResponse> {
  const { target } = params;
  const input = formatOpenAIResponsesInput(params.messages, params.systemPromptDynamic, {
    allowImages: params.allowImages,
  });
  const fullSystemPrompt = params.systemPromptDynamic?.trim()
    ? `${params.systemPrompt}\n\n${params.systemPromptDynamic.trim()}`
    : params.systemPrompt;
  const cacheKey = thinkingCacheKey(`${target.providerId}:responses`, target.baseUrl, params.model);
  const endpoint = target.baseUrl.endsWith("/responses")
    ? target.baseUrl
    : `${target.baseUrl}/responses`;

  const buildBaseBody = (): Record<string, unknown> => {
    const b: Record<string, unknown> = {
      model: params.model,
      instructions: params.systemPrompt.trim() || "You are Halo, a helpful macOS desktop AI assistant.",
      input,
      store: false,
      stream: true,
      ...(params.promptCacheKey &&
      target.providerId === "openai" &&
      !unsupportedPromptCacheKeyCache.has(cacheKey)
        ? { prompt_cache_key: params.promptCacheKey }
        : {}),
    };
    if (params.tools.length > 0) {
      b.tools = params.tools.map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }));
      b.tool_choice = "auto";
      b.parallel_tool_calls = true;
    }
    return b;
  };
  let baseBody = buildBaseBody();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    ...target.headers,
  };
  if (target.apiKey) {
    headers.Authorization = `Bearer ${target.apiKey}`;
  }

  const tracker = createResponsesStreamTracker(params);

  let body: Record<string, unknown> = unsupportedThinkingCache.has(cacheKey)
    ? baseBody
    : {
        ...baseBody,
        ...buildThinkingPatch({
          protocol: "openai-responses",
          providerId: target.providerId,
          model: params.model,
          level: params.thinkingLevel,
        }),
      };

  const runResponsesRequest = () =>
    fetchSseOrJsonWithRetry({
      url: endpoint,
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
      firstByteTimeoutMs: params.firstByteTimeoutMs,
      onFirstByteRetry: params.onFirstByteRetry,
      onSseEvent: tracker.onSse,
    });

  let res = await runResponsesRequest();

  if (
    !res.ok &&
    (res.status === 400 || res.status === 422) &&
    !unsupportedPromptCacheKeyCache.has(cacheKey)
  ) {
    const msg = extractApiErrorMessage(res.data, res.status);
    if (/prompt_cache_key/i.test(msg)) {
      unsupportedPromptCacheKeyCache.add(cacheKey);
      baseBody = buildBaseBody();
      body = unsupportedThinkingCache.has(cacheKey)
        ? baseBody
        : {
            ...baseBody,
            ...buildThinkingPatch({
              protocol: "openai-responses",
              providerId: target.providerId,
              model: params.model,
              level: params.thinkingLevel,
            }),
          };
      tracker.reset();
      res = await runResponsesRequest();
    }
  }

  if (!res.ok && !unsupportedThinkingCache.has(cacheKey)) {
    const msg = extractApiErrorMessage(res.data, res.status);
    if (isUnsupportedThinkingError(res.status, msg)) {
      unsupportedThinkingCache.add(cacheKey);
      body = stripThinkingFields(baseBody);
      tracker.reset();
      res = await runResponsesRequest();
    }
  }

  const isEmptyAfterFirstTry =
    res.ok &&
    !tracker.streamError &&
    !hasEmbeddedApiError(res.data) &&
    (res.streamed
      ? !tracker.streamText.trim() && tracker.streamToolMap.size === 0
      : !hasNonStreamResponseJsonOutput(res.data));

  // Some Codex/Responses models return HTTP 200 with response.incomplete or empty output under
  // reasoning effort; retry once cleanly without `reasoning` before surfacing an error.
  if (isEmptyAfterFirstTry && Boolean(body.reasoning) && !params.signal?.aborted) {
    body = stripThinkingFields(baseBody);
    tracker.reset();
    res = await runResponsesRequest();
    if (
      res.ok &&
      (res.streamed
        ? Boolean(tracker.streamText.trim() || tracker.streamToolMap.size > 0)
        : hasNonStreamResponseJsonOutput(res.data))
    ) {
      unsupportedThinkingCache.add(cacheKey);
    }
  }

  const { ok, status, data, streamed } = res;
  if (!ok) {
    const msg = extractApiErrorMessage(data, status);
    throw new Error(formatFriendlyHttpError(status, msg));
  }

  if (streamed) {
    if (tracker.streamError && !tracker.streamText.trim() && tracker.streamToolMap.size === 0) {
      throw new Error(formatFriendlyError(tracker.streamError));
    }
    const sortedEntries = [...tracker.streamToolMap.entries()].sort((a, b) => a[0] - b[0]);
    const toolCalls: ToolCall[] = sortedEntries.map(([idx, tc]) => {
      const parsed = parseToolArgs(tc.argsBuf);
      return {
        id: tc.callId || tc.itemId || `call_${tracker.streamBatchTs}_${idx}`,
        name: tc.name.trim(),
        arguments: parsed.args,
        parseError: parsed.parseError,
      };
    });
    if (!tracker.streamText.trim() && toolCalls.length === 0) {
      logEvent({
        level: "warn",
        module: "llm",
        event: "llm.empty_response",
        ok: false,
        msg: `Empty Responses SSE from ${target.providerId}/${params.model}${tracker.incompleteReason ? ` (${tracker.incompleteReason})` : ""}`,
        data: {
          provider: target.providerId,
          model: params.model,
          protocol: "openai-responses",
          streamed: true,
          sseEventCount: tracker.sseEventCount,
          seenEventTypes: tracker.seenEventTypes,
          incompleteReason: tracker.incompleteReason,
          contentType: res.contentType,
          rawPreview: res.rawPreview,
        },
      });
      throw new Error(
        tracker.incompleteReason
          ? `模型响应未完成（${tracker.incompleteReason}），请调低思考等级或更换模型后重试`
          : "模型返回了空响应，请检查当前模型是否被该订阅支持或稍后重试",
      );
    }
    const usage =
      tracker.streamUsage ??
      estimateFallbackUsage(fullSystemPrompt, params.messages, params.tools, tracker.streamText, toolCalls);
    return { text: tracker.streamText, toolCalls, usage };
  }

  if (hasEmbeddedApiError(data) || (typeof data.detail === "string" && data.detail.trim())) {
    const msg = extractApiErrorMessage(data, status);
    throw new Error(formatFriendlyHttpError(status, msg));
  }

  const outputItems = Array.isArray(data.output) ? (data.output as Record<string, unknown>[]) : [];
  let text = typeof data.output_text === "string" ? data.output_text : "";
  const toolCalls: ToolCall[] = [];
  for (let i = 0; i < outputItems.length; i += 1) {
    const item = outputItems[i];
    if (item.type === "message" && Array.isArray(item.content)) {
      for (const part of item.content as Record<string, unknown>[]) {
        const txt = extractResponsePartText(part);
        if (txt) text += txt;
      }
    } else if (item.type === "function_call") {
      const parsed = parseToolArgs(item.arguments);
      toolCalls.push({
        id: String(item.call_id || item.id || `call_${Date.now()}_${i}`),
        name: String(item.name || "").trim(),
        arguments: parsed.args,
        parseError: parsed.parseError,
      });
    }
  }
  if (!text.trim() && toolCalls.length === 0) {
    logEvent({
      level: "warn",
      module: "llm",
      event: "llm.empty_response",
      ok: false,
      msg: `Empty Responses JSON from ${target.providerId}/${params.model}`,
      data: {
        provider: target.providerId,
        model: params.model,
        protocol: "openai-responses",
        streamed: false,
        contentType: res.contentType,
        rawPreview: res.rawPreview,
      },
    });
    throw new Error("模型返回了空响应，请检查当前模型是否被该订阅支持或稍后重试");
  }
  if (text && params.onTextDelta) params.onTextDelta(text);
  const usage =
    extractOpenAITokenUsage(data) ??
    estimateFallbackUsage(fullSystemPrompt, params.messages, params.tools, text, toolCalls);
  return { text, toolCalls, usage };
}
