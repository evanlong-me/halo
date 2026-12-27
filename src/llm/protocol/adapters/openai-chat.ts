import { logEvent } from "../../../agent/system/logger";
import { withOAuth401Retry } from "../../auth/runtime-auth";
import { formatOpenAIMessages } from "../formatters/openai";
import { extractOpenAIText, parseToolArgs, tryParseCompleteToolArgsObject } from "../parsers";
import {
  buildThinkingPatch,
  downgradeMinimalThinkingCache,
  isUnsupportedThinkingError,
  stripThinkingFields,
  thinkingCacheKey,
  unsupportedPromptCacheKeyCache,
  unsupportedStreamOptionsCache,
  unsupportedThinkingCache,
} from "../thinking";
import { extractApiErrorMessage, formatFriendlyHttpError, formatFriendlyError, hasEmbeddedApiError } from "../errors";
import { resolveAdaptiveFirstByteTimeoutMs } from "../sse";
import { fetchSseOrJsonWithRetry } from "../transport";
import type { ModelResponse, ProtocolCallParams, TokenUsage, ToolCall } from "../types";
import { estimateFallbackUsage, extractOpenAITokenUsage, mergeStreamTokenUsage } from "../usage";

export async function callOpenAI(params: ProtocolCallParams): Promise<ModelResponse> {
  const { target } = params;
  const apiMessages = formatOpenAIMessages(
    params.systemPrompt,
    params.messages,
    params.systemPromptDynamic,
    { allowImages: params.allowImages },
  );
  const fullSystemPrompt = params.systemPromptDynamic?.trim()
    ? `${params.systemPrompt}\n\n${params.systemPromptDynamic.trim()}`
    : params.systemPrompt;
  const cacheKey = thinkingCacheKey(target.providerId, target.baseUrl, params.model);
  const wantStream = Boolean(
    params.onTextDelta || params.onToolCallReady || params.onToolCallDelta,
  );

  const canUsePromptCacheKey = Boolean(
    params.promptCacheKey &&
      target.providerId === "openai" &&
      !unsupportedPromptCacheKeyCache.has(cacheKey),
  );

  const buildBaseBody = (): Record<string, unknown> => {
    const b: Record<string, unknown> = {
      model: params.model,
      messages: apiMessages,
      ...(canUsePromptCacheKey && !unsupportedPromptCacheKeyCache.has(cacheKey)
        ? { prompt_cache_key: params.promptCacheKey }
        : {}),
      ...(wantStream
        ? unsupportedStreamOptionsCache.has(cacheKey)
          ? { stream: true }
          : { stream: true, stream_options: { include_usage: true } }
        : {}),
    };
    if (params.tools.length > 0) {
      b.tools = params.tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      b.tool_choice = "auto";
    }
    return b;
  };
  let baseBody = buildBaseBody();

  const applyPatch = (downgrade = false): Record<string, unknown> => {
    if (unsupportedThinkingCache.has(cacheKey)) return baseBody;
    return {
      ...baseBody,
      ...buildThinkingPatch({
        protocol: "openai",
        providerId: target.providerId,
        model: params.model,
        level: params.thinkingLevel,
        downgradeMinimalToLow: downgrade || downgradeMinimalThinkingCache.has(cacheKey),
      }),
    };
  };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...target.headers,
  };
  if (target.apiKey) {
    headers.Authorization = `Bearer ${target.apiKey}`;
  }

  let streamText = "";
  const streamToolMap = new Map<number, { id: string; name: string; argsBuf: string }>();
  const emittedToolIndices = new Set<number>();
  let lastToolIdx = -1;
  let streamUsage: TokenUsage | undefined;
  let streamError: string | null = null;
  let streamFinishReason = "";
  let hadReasoningContent = false;
  let sseEventCount = 0;
  let notifiedToolStart = false;
  const streamBatchTs = Date.now();

  const resetStreamState = () => {
    streamText = "";
    streamToolMap.clear();
    emittedToolIndices.clear();
    lastToolIdx = -1;
    streamUsage = undefined;
    streamError = null;
    streamFinishReason = "";
    hadReasoningContent = false;
    sseEventCount = 0;
    notifiedToolStart = false;
  };

  const emitOpenAIToolIfReady = (idx: number, force = false) => {
    if (!params.onToolCallReady || emittedToolIndices.has(idx)) return;
    const cur = streamToolMap.get(idx);
    if (!cur) return;
    const cleanName = cur.name.trim();
    if (!cleanName) return;
    if (!force) {
      const completeArgs = tryParseCompleteToolArgsObject(cur.argsBuf);
      if (!completeArgs) return;
      const stableId = cur.id || `call_${streamBatchTs}_${idx}`;
      cur.id = stableId;
      emittedToolIndices.add(idx);
      params.onToolCallReady({ id: stableId, name: cleanName, arguments: completeArgs }, idx);
      return;
    }
    const parsed = parseToolArgs(cur.argsBuf);
    const stableId = cur.id || `call_${streamBatchTs}_${idx}`;
    cur.id = stableId;
    emittedToolIndices.add(idx);
    params.onToolCallReady(
      {
        id: stableId,
        name: cleanName,
        arguments: parsed.args,
        parseError: parsed.parseError,
      },
      idx,
    );
  };

  const resolveToolDeltaIndex = (tc: Record<string, unknown>): number => {
    if (typeof tc.index === "number" && Number.isFinite(tc.index)) {
      return tc.index;
    }
    if (typeof tc.id === "string" && tc.id) {
      for (const [existingIdx, existing] of streamToolMap.entries()) {
        if (existing.id === tc.id) return existingIdx;
      }
      return streamToolMap.size;
    }
    return lastToolIdx >= 0 ? lastToolIdx : 0;
  };

  const onOpenAISse = wantStream
    ? (_ev: string | null, chunk: Record<string, unknown>) => {
        sseEventCount += 1;
        if (hasEmbeddedApiError(chunk)) {
          streamError = extractApiErrorMessage(chunk, 200);
          return;
        }
        const u = extractOpenAITokenUsage(chunk);
        if (u) streamUsage = mergeStreamTokenUsage(streamUsage, u);
        const choices = chunk.choices as Array<Record<string, unknown>> | undefined;
        const firstChoice = choices?.[0];
        const delta = firstChoice?.delta as Record<string, unknown> | undefined;
        if (delta) {
          if (
            (typeof delta.reasoning_content === "string" && delta.reasoning_content) ||
            (typeof delta.reasoning === "string" && delta.reasoning)
          ) {
            hadReasoningContent = true;
          }
          const tcDeltas = delta.tool_calls as Array<Record<string, unknown>> | undefined;
          if (Array.isArray(tcDeltas)) {
            for (const tc of tcDeltas) {
              const idx = resolveToolDeltaIndex(tc);
              lastToolIdx = idx;
              for (const prevIdx of streamToolMap.keys()) {
                if (prevIdx < idx && !emittedToolIndices.has(prevIdx)) {
                  emitOpenAIToolIfReady(prevIdx, true);
                }
              }
              const cur = streamToolMap.get(idx) ?? {
                id: "",
                name: "",
                argsBuf: "",
              };
              if (typeof tc.id === "string" && tc.id) cur.id = tc.id;
              const fn = tc.function as Record<string, unknown> | undefined;
              if (fn) {
                if (typeof fn.name === "string" && fn.name) cur.name += fn.name;
                if (typeof fn.arguments === "string" && fn.arguments) cur.argsBuf += fn.arguments;
              }
              streamToolMap.set(idx, cur);
              if (!notifiedToolStart) {
                notifiedToolStart = true;
                params.onToolCallStart?.(cur.name.trim() || "tool");
              }
              if (cur.argsBuf.length >= 2) {
                if (cur.name.trim()) {
                  params.onToolCallDelta?.(cur.name.trim(), cur.argsBuf, idx);
                }
                emitOpenAIToolIfReady(idx, false);
              }
            }
          }
          const contentPart = extractOpenAIText(delta.content ?? delta.text);
          if (contentPart) {
            streamText += contentPart;
            params.onTextDelta?.(contentPart);
          }
        }
        if (typeof firstChoice?.finish_reason === "string" && firstChoice.finish_reason) {
          streamFinishReason = firstChoice.finish_reason;
          const sortedKeys = [...streamToolMap.keys()].sort((a, b) => a - b);
          for (const k of sortedKeys) {
            emitOpenAIToolIfReady(k, true);
          }
        }
      }
    : undefined;

  let body = applyPatch(false);
  const runRequest = () =>
    fetchSseOrJsonWithRetry({
      url: `${target.baseUrl}/chat/completions`,
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
      firstByteTimeoutMs: params.firstByteTimeoutMs,
      onFirstByteRetry: params.onFirstByteRetry,
      onSseEvent: onOpenAISse,
    });

  let res = await runRequest();

  for (let compatRetry = 0; compatRetry < 3 && !res.ok; compatRetry += 1) {
    const errMsg = extractApiErrorMessage(res.data, res.status);
    if (
      (res.status === 400 || res.status === 422) &&
      !unsupportedPromptCacheKeyCache.has(cacheKey) &&
      /prompt_cache_key/i.test(errMsg)
    ) {
      unsupportedPromptCacheKeyCache.add(cacheKey);
      baseBody = buildBaseBody();
      body = applyPatch(false);
      resetStreamState();
      res = await runRequest();
      continue;
    }
    if (
      wantStream &&
      (res.status === 400 || res.status === 422) &&
      !unsupportedStreamOptionsCache.has(cacheKey) &&
      /stream_options|include_usage/i.test(errMsg)
    ) {
      unsupportedStreamOptionsCache.add(cacheKey);
      baseBody = buildBaseBody();
      body = applyPatch(false);
      resetStreamState();
      res = await runRequest();
      continue;
    }

    if (!unsupportedThinkingCache.has(cacheKey) && isUnsupportedThinkingError(res.status, errMsg)) {
      if (
        params.thinkingLevel === "minimal" &&
        body.reasoning_effort === "minimal" &&
        !downgradeMinimalThinkingCache.has(cacheKey)
      ) {
        body = applyPatch(true);
        resetStreamState();
        res = await runRequest();
        if (res.ok) {
          downgradeMinimalThinkingCache.add(cacheKey);
          break;
        }
        continue;
      }
      unsupportedThinkingCache.add(cacheKey);
      body = stripThinkingFields(baseBody);
      resetStreamState();
      res = await runRequest();
      continue;
    }

    if (
      wantStream &&
      (res.status === 400 || res.status === 422) &&
      !unsupportedStreamOptionsCache.has(cacheKey) &&
      /unknown parameter|unrecognized/i.test(errMsg)
    ) {
      unsupportedStreamOptionsCache.add(cacheKey);
      baseBody = buildBaseBody();
      body = applyPatch(false);
      resetStreamState();
      res = await runRequest();
      continue;
    }
    break;
  }

  const { ok, status, data, streamed } = res;
  if (!ok) {
    const msg = extractApiErrorMessage(data, status);
    throw new Error(formatFriendlyHttpError(status, msg));
  }

  if (streamed) {
    if (streamError && !streamText.trim() && streamToolMap.size === 0) {
      throw new Error(formatFriendlyError(streamError));
    }
    const sortedEntries = [...streamToolMap.entries()].sort((a, b) => a[0] - b[0]);
    const toolCalls: ToolCall[] = sortedEntries.map(([idx, tc]) => {
      const parsed = parseToolArgs(tc.argsBuf);
      return {
        id: tc.id || `call_${streamBatchTs}_${idx}`,
        name: tc.name.trim(),
        arguments: parsed.args,
        parseError: parsed.parseError,
      };
    });
    if (!streamText.trim() && toolCalls.length === 0) {
      logEvent({
        level: "warn",
        module: "llm",
        event: "llm.empty_response",
        ok: false,
        msg: `Empty streamed response from ${target.providerId}/${params.model}`,
        data: {
          provider: target.providerId,
          model: params.model,
          protocol: "openai",
          streamed: true,
          sseEventCount,
          finishReason: streamFinishReason || undefined,
          hadReasoningContent,
          contentType: res.contentType,
          rawPreview: res.rawPreview,
        },
      });
      throw new Error("模型返回了空响应，请检查当前模型是否被该订阅/网关支持或稍后重试");
    }
    const usage =
      streamUsage ??
      estimateFallbackUsage(fullSystemPrompt, params.messages, params.tools, streamText, toolCalls);
    return { text: streamText, toolCalls, usage };
  }

  if (hasEmbeddedApiError(data)) {
    const msg = extractApiErrorMessage(data, status);
    throw new Error(formatFriendlyHttpError(status, msg));
  }

  const choices = data.choices as Array<Record<string, unknown>> | undefined;
  const first = choices?.[0]?.message as Record<string, unknown> | undefined;
  const rawCalls = first?.tool_calls as Array<Record<string, unknown>> | undefined;

  const toolCalls: ToolCall[] = (rawCalls ?? []).map((tc, idx) => {
    const fn = tc.function as Record<string, unknown> | undefined;
    const parsed = parseToolArgs(fn?.arguments);
    return {
      id: typeof tc.id === "string" && tc.id ? tc.id : `call_${Date.now()}_${idx}`,
      name: typeof fn?.name === "string" ? fn.name.trim() : "",
      arguments: parsed.args,
      parseError: parsed.parseError,
    };
  });

  if (wantStream && toolCalls.length > 0 && !notifiedToolStart) {
    notifiedToolStart = true;
    params.onToolCallStart?.(toolCalls[0].name || "tool");
  }
  const text = extractOpenAIText(first?.content);
  if (text && wantStream) {
    params.onTextDelta?.(text);
  }
  if (!text.trim() && toolCalls.length === 0) {
    logEvent({
      level: "warn",
      module: "llm",
      event: "llm.empty_response",
      ok: false,
      msg: `Empty JSON response from ${target.providerId}/${params.model}`,
      data: {
        provider: target.providerId,
        model: params.model,
        protocol: "openai",
        streamed: false,
        contentType: res.contentType,
        rawPreview: res.rawPreview,
      },
    });
    throw new Error("模型返回了空响应，请检查当前模型是否被该订阅/网关支持或稍后重试");
  }

  const usage =
    extractOpenAITokenUsage(data) ??
    estimateFallbackUsage(params.systemPrompt, params.messages, params.tools, text, toolCalls);

  return { text, toolCalls, usage };
}

/**
 * Calls OpenAI Responses API (`chatgpt.com/backend-api/codex/responses` or `/v1/responses`),
 * supporting ChatGPT OAuth subscriptions, vision inputs, parallel tool calling, and full SSE streaming.
 */
