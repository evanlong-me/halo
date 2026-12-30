import { logEvent } from "../../../agent/system/logger";
import { withOAuth401Retry } from "../../auth/runtime-auth";
import { buildAnthropicCachedPayloadParts, formatAnthropicMessages } from "../formatters/anthropic";
import { parseToolArgs } from "../parsers";
import {
  buildThinkingPatch,
  isUnsupportedThinkingError,
  stripThinkingFields,
  thinkingCacheKey,
  unsupportedAnthropicCacheControl,
  unsupportedThinkingCache,
} from "../thinking";
import { extractApiErrorMessage, formatFriendlyHttpError, formatFriendlyError, hasEmbeddedApiError } from "../errors";
import { resolveAdaptiveFirstByteTimeoutMs } from "../sse";
import { fetchSseOrJsonWithRetry } from "../transport";
import type { ModelResponse, ProtocolCallParams, TokenUsage, ToolCall } from "../types";
import { estimateFallbackUsage, asNonNegInt, extractAnthropicTokenUsage, mergeStreamTokenUsage } from "../usage";

export async function callAnthropic(params: ProtocolCallParams): Promise<ModelResponse> {
  const { target } = params;
  const cacheKey = thinkingCacheKey(target.providerId, target.baseUrl, params.model);
  const wantStream = Boolean(
    params.onTextDelta || params.onToolCallReady || params.onToolCallDelta,
  );
  const fullSystemPrompt = params.systemPromptDynamic?.trim()
    ? `${params.systemPrompt}\n\n${params.systemPromptDynamic.trim()}`
    : params.systemPrompt;

  const buildBaseBody = (enableCacheControl: boolean): Record<string, unknown> => {
    const apiMessages = formatAnthropicMessages(params.messages, {
      allowImages: params.allowImages,
      enableCacheControl,
    });
    const cachedParts = buildAnthropicCachedPayloadParts({
      staticSystem: params.systemPrompt,
      dynamicSystem: params.systemPromptDynamic,
      tools: params.tools,
      enableCacheControl,
    });
    const b: Record<string, unknown> = {
      model: params.model,
      max_tokens: 4096,
      system: cachedParts.system,
      messages: apiMessages,
      ...(wantStream ? { stream: true } : {}),
    };
    if (cachedParts.tools) {
      b.tools = cachedParts.tools;
    }
    return b;
  };

  let baseBody = buildBaseBody(!unsupportedAnthropicCacheControl.has(cacheKey));

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-api-key": target.apiKey,
    "anthropic-version": "2023-06-01",
    ...target.headers,
  };

  let body: Record<string, unknown> = unsupportedThinkingCache.has(cacheKey)
    ? baseBody
    : {
        ...baseBody,
        ...buildThinkingPatch({
          protocol: "anthropic",
          providerId: target.providerId,
          model: params.model,
          level: params.thinkingLevel,
        }),
      };

  let streamText = "";
  const streamToolBlocks = new Map<number, { id: string; name: string; inputBuf: string }>();
  const emittedBlockIndices = new Set<number>();
  let streamBaseInput = 0;
  let streamCacheCreate = 0;
  let streamCacheRead = 0;
  let streamOutputTokens = 0;
  let streamError: string | null = null;
  let sseEventCount = 0;
  let notifiedToolStart = false;

  const resetStreamState = () => {
    streamText = "";
    streamToolBlocks.clear();
    emittedBlockIndices.clear();
    streamBaseInput = 0;
    streamCacheCreate = 0;
    streamCacheRead = 0;
    streamOutputTokens = 0;
    streamError = null;
    sseEventCount = 0;
    notifiedToolStart = false;
  };

  const mergeAnthropicUsageFields = (u: Record<string, unknown> | undefined) => {
    if (!u || typeof u !== "object") return;
    streamBaseInput = Math.max(streamBaseInput, asNonNegInt(u.input_tokens));
    streamCacheCreate = Math.max(streamCacheCreate, asNonNegInt(u.cache_creation_input_tokens));
    streamCacheRead = Math.max(streamCacheRead, asNonNegInt(u.cache_read_input_tokens));
    streamOutputTokens = Math.max(streamOutputTokens, asNonNegInt(u.output_tokens));
  };

  const onAnthropicSse = wantStream
    ? (_ev: string | null, chunk: Record<string, unknown>) => {
        sseEventCount += 1;
        const typ = String(chunk.type ?? "");
        if (typ === "message_start") {
          const msgObj = chunk.message as Record<string, unknown> | undefined;
          mergeAnthropicUsageFields(msgObj?.usage as Record<string, unknown> | undefined);
        } else if (typ === "content_block_start") {
          const idx = typeof chunk.index === "number" ? chunk.index : 0;
          const block = chunk.content_block as Record<string, unknown> | undefined;
          if (block?.type === "tool_use") {
            const toolName = typeof block.name === "string" ? block.name : "";
            streamToolBlocks.set(idx, {
              id: typeof block.id === "string" ? block.id : `toolu_${Date.now()}_${idx}`,
              name: toolName,
              inputBuf: "",
            });
            if (!notifiedToolStart) {
              notifiedToolStart = true;
              params.onToolCallStart?.(toolName.trim() || "tool");
            }
          }
        } else if (typ === "content_block_delta") {
          const idx = typeof chunk.index === "number" ? chunk.index : 0;
          const delta = chunk.delta as Record<string, unknown> | undefined;
          if (delta?.type === "text_delta" && typeof delta.text === "string") {
            streamText += delta.text;
            params.onTextDelta?.(delta.text);
          } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
            const cur = streamToolBlocks.get(idx);
            if (cur) {
              cur.inputBuf += delta.partial_json;
              if (cur.name.trim() && cur.inputBuf.length >= 2) {
                params.onToolCallDelta?.(cur.name.trim(), cur.inputBuf, idx);
              }
            }
          }
        } else if (typ === "content_block_stop") {
          const idx = typeof chunk.index === "number" ? chunk.index : 0;
          const tb = streamToolBlocks.get(idx);
          if (tb && params.onToolCallReady && !emittedBlockIndices.has(idx)) {
            emittedBlockIndices.add(idx);
            const parsed = parseToolArgs(tb.inputBuf);
            params.onToolCallReady(
              {
                id: tb.id,
                name: tb.name.trim(),
                arguments: parsed.args,
                parseError: parsed.parseError,
              },
              idx,
            );
          }
        } else if (typ === "message_delta") {
          mergeAnthropicUsageFields(chunk.usage as Record<string, unknown> | undefined);
        } else if (typ === "error" || hasEmbeddedApiError(chunk)) {
          streamError = extractApiErrorMessage(chunk, 200);
        }
      }
    : undefined;

  const runAnthropicRequest = () =>
    fetchSseOrJsonWithRetry({
      url: `${target.baseUrl}/messages`,
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
      firstByteTimeoutMs: params.firstByteTimeoutMs,
      onFirstByteRetry: params.onFirstByteRetry,
      onSseEvent: onAnthropicSse,
    });

  let res = await runAnthropicRequest();

  if (!res.ok && res.status === 400 && !unsupportedAnthropicCacheControl.has(cacheKey)) {
    const msg = extractApiErrorMessage(res.data, res.status);
    if (/cache_control|ephemeral|system.*string/i.test(msg)) {
      unsupportedAnthropicCacheControl.add(cacheKey);
      baseBody = buildBaseBody(false);
      body = unsupportedThinkingCache.has(cacheKey)
        ? baseBody
        : {
            ...baseBody,
            ...buildThinkingPatch({
              protocol: "anthropic",
              providerId: target.providerId,
              model: params.model,
              level: params.thinkingLevel,
            }),
          };
      resetStreamState();
      res = await runAnthropicRequest();
    }
  }

  if (!res.ok && body.thinking && !unsupportedThinkingCache.has(cacheKey)) {
    const msg = extractApiErrorMessage(res.data, res.status);
    if (isUnsupportedThinkingError(res.status, msg)) {
      unsupportedThinkingCache.add(cacheKey);
      body = baseBody;
      resetStreamState();
      res = await runAnthropicRequest();
    }
  }

  const { ok, status, data, streamed } = res;
  if (!ok) {
    const msg = extractApiErrorMessage(data, status);
    throw new Error(formatFriendlyHttpError(status, msg));
  }

  if (streamed) {
    if (streamError && !streamText.trim() && streamToolBlocks.size === 0) {
      throw new Error(formatFriendlyError(streamError));
    }
    const sorted = [...streamToolBlocks.entries()].sort((a, b) => a[0] - b[0]);
    const toolCalls: ToolCall[] = sorted.map(([, tb]) => {
      const parsed = parseToolArgs(tb.inputBuf);
      return {
        id: tb.id,
        name: tb.name.trim(),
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
        msg: `Empty Anthropic stream from ${target.providerId}/${params.model}`,
        data: {
          provider: target.providerId,
          model: params.model,
          protocol: "anthropic",
          streamed: true,
          sseEventCount,
          contentType: res.contentType,
          rawPreview: res.rawPreview,
        },
      });
      throw new Error("模型返回了空响应，请检查当前模型设置或稍后重试");
    }
    const streamInputTokens = streamBaseInput + streamCacheCreate + streamCacheRead;
    const usage =
      streamInputTokens + streamOutputTokens > 0
        ? {
            inputTokens: streamInputTokens,
            outputTokens: streamOutputTokens,
            totalTokens: streamInputTokens + streamOutputTokens,
            cachedTokens: streamCacheRead,
          }
        : estimateFallbackUsage(fullSystemPrompt, params.messages, params.tools, streamText, toolCalls);
    return { text: streamText, toolCalls, usage };
  }

  if (hasEmbeddedApiError(data)) {
    const msg = extractApiErrorMessage(data, status);
    throw new Error(formatFriendlyHttpError(status, msg));
  }

  const blocks = (data.content as Array<Record<string, unknown>> | undefined) ?? [];
  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === "text" && typeof b.text === "string") {
      texts.push(b.text);
    } else if (b.type === "tool_use") {
      const parsed = parseToolArgs(b.input);
      toolCalls.push({
        id: typeof b.id === "string" && b.id ? b.id : `toolu_${Date.now()}_${i}`,
        name: typeof b.name === "string" ? b.name.trim() : "",
        arguments: parsed.args,
        parseError: parsed.parseError,
      });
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
  if (!text.trim() && toolCalls.length === 0) {
    logEvent({
      level: "warn",
      module: "llm",
      event: "llm.empty_response",
      ok: false,
      msg: `Empty Anthropic JSON from ${target.providerId}/${params.model}`,
      data: {
        provider: target.providerId,
        model: params.model,
        protocol: "anthropic",
        streamed: false,
        contentType: res.contentType,
        rawPreview: res.rawPreview,
      },
    });
    throw new Error("模型返回了空响应，请检查当前模型设置或稍后重试");
  }
  const usage =
    extractAnthropicTokenUsage(data) ??
    estimateFallbackUsage(fullSystemPrompt, params.messages, params.tools, text, toolCalls);

  return { text, toolCalls, usage };
}
