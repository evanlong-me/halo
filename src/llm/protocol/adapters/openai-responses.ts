import { logEvent } from "../../../agent/system/logger";
import { withOAuth401Retry } from "../../auth/runtime-auth";
import { OPENAI_CODEX_CLIENT_VERSION } from "../../auth/oauth";
import { formatOpenAIResponsesInput } from "../formatters/openai";
import { parseToolArgs, tryParseCompleteToolArgsObject } from "../parsers";
import {
  buildThinkingPatch,
  downgradeMinimalThinkingCache,
  isUnsupportedThinkingError,
  stripThinkingFields,
  thinkingCacheKey,
  unsupportedPromptCacheKeyCache,
  unsupportedThinkingCache,
} from "../thinking";
import { extractApiErrorMessage, formatFriendlyHttpError, formatFriendlyError, hasEmbeddedApiError } from "../errors";
import { resolveAdaptiveFirstByteTimeoutMs } from "../sse";
import { fetchSseOrJsonWithRetry } from "../transport";
import type { ModelResponse, ProtocolCallParams, TokenUsage, ToolCall } from "../types";
import { estimateFallbackUsage, extractOpenAITokenUsage, mergeStreamTokenUsage } from "../usage";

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

  const baseBody: Record<string, unknown> = {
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
    baseBody.tools = params.tools.map((t) => ({
      type: "function",
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));
    baseBody.tool_choice = "auto";
    baseBody.parallel_tool_calls = true;
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    ...target.headers,
  };
  if (target.apiKey) {
    headers.Authorization = `Bearer ${target.apiKey}`;
  }

  let streamText = "";
  const emittedDeltaParts = new Set<string>();
  const streamToolMap = new Map<number, { callId: string; itemId: string; name: string; argsBuf: string }>();
  const itemIdToIndex = new Map<string, number>();
  const emittedToolIndices = new Set<number>();
  let streamUsage: TokenUsage | undefined;
  let streamError: string | null = null;
  let incompleteReason: string | null = null;
  let sseEventCount = 0;
  const seenEventTypes: string[] = [];
  let notifiedToolStart = false;
  const streamBatchTs = Date.now();

  const partKeyOf = (chunk: Record<string, unknown>, fallbackItemId?: string, fallbackContentIdx?: number) => {
    const itemId =
      (typeof chunk.item_id === "string" && chunk.item_id) ||
      fallbackItemId ||
      (typeof chunk.output_index === "number" ? `out_${chunk.output_index}` : "out_0");
    const contentIdx =
      typeof chunk.content_index === "number"
        ? chunk.content_index
        : (fallbackContentIdx ?? 0);
    return `${itemId}:${contentIdx}`;
  };

  const emitToolIfReady = (idx: number, force = false) => {
    if (!params.onToolCallReady || emittedToolIndices.has(idx)) return;
    const cur = streamToolMap.get(idx);
    if (!cur) return;
    const cleanName = cur.name.trim();
    if (!cleanName) return;
    if (!force) {
      const completeArgs = tryParseCompleteToolArgsObject(cur.argsBuf);
      if (!completeArgs) return;
      const stableId = cur.callId || cur.itemId || `call_${streamBatchTs}_${idx}`;
      cur.callId = stableId;
      emittedToolIndices.add(idx);
      params.onToolCallReady({ id: stableId, name: cleanName, arguments: completeArgs }, idx);
      return;
    }
    const parsed = parseToolArgs(cur.argsBuf);
    const stableId = cur.callId || cur.itemId || `call_${streamBatchTs}_${idx}`;
    cur.callId = stableId;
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

  const resetStreamState = () => {
    streamText = "";
    emittedDeltaParts.clear();
    streamToolMap.clear();
    itemIdToIndex.clear();
    emittedToolIndices.clear();
    streamUsage = undefined;
    streamError = null;
    incompleteReason = null;
    sseEventCount = 0;
    seenEventTypes.length = 0;
    notifiedToolStart = false;
  };

  const extractPartText = (part: Record<string, unknown> | undefined): string => {
    if (!part) return "";
    if (typeof part.text === "string" && part.text) return part.text;
    if (typeof part.refusal === "string" && part.refusal) return part.refusal;
    return "";
  };

  const extractResponsesOutputIntoState = (responseObj: Record<string, unknown> | undefined) => {
    if (!responseObj) return;
    const outItems = Array.isArray(responseObj.output)
      ? (responseObj.output as Array<Record<string, unknown>>)
      : [];
    if (!streamText) {
      let recovered = "";
      if (typeof responseObj.output_text === "string" && responseObj.output_text) {
        recovered = responseObj.output_text;
      } else {
        for (const item of outItems) {
          if (item?.type === "message" && Array.isArray(item.content)) {
            for (const part of item.content as Array<Record<string, unknown>>) {
              const txt = extractPartText(part);
              if (txt) recovered += txt;
            }
          }
        }
      }
      if (recovered) {
        streamText = recovered;
        params.onTextDelta?.(recovered);
      }
    }
    if (streamToolMap.size === 0) {
      for (let i = 0; i < outItems.length; i += 1) {
        const item = outItems[i];
        if (item?.type === "function_call") {
          const itemId = typeof item.id === "string" ? item.id : "";
          const callId = typeof item.call_id === "string" && item.call_id ? item.call_id : itemId;
          const name = typeof item.name === "string" ? item.name : "";
          const argsBuf = typeof item.arguments === "string" ? item.arguments : "";
          streamToolMap.set(i, { callId, itemId, name, argsBuf });
          if (itemId) itemIdToIndex.set(itemId, i);
          if (!notifiedToolStart) {
            notifiedToolStart = true;
            params.onToolCallStart?.(name.trim() || "tool");
          }
        }
      }
    }
  };

  const onResponsesSse = (ev: string | null, chunk: Record<string, unknown>) => {
    sseEventCount += 1;
    const type = String(chunk.type ?? ev ?? "");
    if (type && seenEventTypes.length < 16 && !seenEventTypes.includes(type)) {
      seenEventTypes.push(type);
    }
    if (type === "response.output_text.delta" || type === "response.refusal.delta") {
      const delta = typeof chunk.delta === "string" ? chunk.delta : "";
      if (delta) {
        emittedDeltaParts.add(partKeyOf(chunk));
        streamText += delta;
        params.onTextDelta?.(delta);
      }
      return;
    }
    if (type === "response.output_text.done" || type === "response.refusal.done") {
      const pKey = partKeyOf(chunk);
      const finalText =
        typeof chunk.text === "string"
          ? chunk.text
          : typeof chunk.refusal === "string"
            ? chunk.refusal
            : "";
      if (finalText && !emittedDeltaParts.has(pKey)) {
        emittedDeltaParts.add(pKey);
        streamText += finalText;
        params.onTextDelta?.(finalText);
      }
      return;
    }
    if (type === "response.content_part.done") {
      const pKey = partKeyOf(chunk);
      const partText = extractPartText(chunk.part as Record<string, unknown> | undefined);
      if (partText && !emittedDeltaParts.has(pKey)) {
        emittedDeltaParts.add(pKey);
        streamText += partText;
        params.onTextDelta?.(partText);
      }
      return;
    }
    if (type === "response.output_item.added") {
      const item = chunk.item as Record<string, unknown> | undefined;
      if (item?.type === "function_call") {
        const idx =
          typeof chunk.output_index === "number" ? chunk.output_index : streamToolMap.size;
        const itemId = typeof item.id === "string" ? item.id : "";
        const callId = typeof item.call_id === "string" && item.call_id ? item.call_id : itemId;
        const name = typeof item.name === "string" ? item.name : "";
        const argsBuf = typeof item.arguments === "string" ? item.arguments : "";
        streamToolMap.set(idx, { callId, itemId, name, argsBuf });
        if (itemId) itemIdToIndex.set(itemId, idx);
        if (!notifiedToolStart) {
          notifiedToolStart = true;
          params.onToolCallStart?.(name.trim() || "tool");
        }
      }
      return;
    }
    if (type === "response.function_call_arguments.delta") {
      const itemId = typeof chunk.item_id === "string" ? chunk.item_id : "";
      const idx =
        typeof chunk.output_index === "number"
          ? chunk.output_index
          : (itemIdToIndex.get(itemId) ?? 0);
      const cur = streamToolMap.get(idx) ?? {
        callId: itemId,
        itemId,
        name: "",
        argsBuf: "",
      };
      const delta = typeof chunk.delta === "string" ? chunk.delta : "";
      if (delta) cur.argsBuf += delta;
      streamToolMap.set(idx, cur);
      if (itemId) itemIdToIndex.set(itemId, idx);
      if (cur.argsBuf.length >= 2) {
        if (cur.name.trim()) {
          params.onToolCallDelta?.(cur.name.trim(), cur.argsBuf, idx);
        }
        emitToolIfReady(idx, false);
      }
      return;
    }
    if (type === "response.function_call_arguments.done") {
      const itemId = typeof chunk.item_id === "string" ? chunk.item_id : "";
      const idx =
        typeof chunk.output_index === "number"
          ? chunk.output_index
          : (itemIdToIndex.get(itemId) ?? 0);
      const cur = streamToolMap.get(idx);
      if (cur) {
        if (
          typeof chunk.arguments === "string" &&
          chunk.arguments &&
          (!cur.argsBuf || !tryParseCompleteToolArgsObject(cur.argsBuf))
        ) {
          cur.argsBuf = chunk.arguments;
        }
        if (typeof chunk.name === "string" && chunk.name && !cur.name) {
          cur.name = chunk.name;
        }
        emitToolIfReady(idx, true);
      }
      return;
    }
    if (type === "response.output_item.done") {
      const item = chunk.item as Record<string, unknown> | undefined;
      if (item?.type === "function_call") {
        const itemId = typeof item.id === "string" ? item.id : "";
        const idx =
          typeof chunk.output_index === "number"
            ? chunk.output_index
            : (itemIdToIndex.get(itemId) ?? streamToolMap.size);
        const cur = streamToolMap.get(idx) ?? {
          callId: typeof item.call_id === "string" ? item.call_id : itemId,
          itemId,
          name: typeof item.name === "string" ? item.name : "",
          argsBuf: "",
        };
        if (typeof item.call_id === "string" && item.call_id) cur.callId = item.call_id;
        if (typeof item.name === "string" && item.name) cur.name = item.name;
        if (typeof item.arguments === "string" && item.arguments) cur.argsBuf = item.arguments;
        streamToolMap.set(idx, cur);
        if (itemId) itemIdToIndex.set(itemId, idx);
        emitToolIfReady(idx, true);
      } else if (item?.type === "message") {
        const itemId = typeof item.id === "string" ? item.id : undefined;
        const content = Array.isArray(item.content) ? item.content : [];
        for (let ci = 0; ci < content.length; ci += 1) {
          const part = content[ci];
          if (!part || typeof part !== "object") continue;
          const pKey = partKeyOf(chunk, itemId, ci);
          if (emittedDeltaParts.has(pKey)) continue;
          const txt = extractPartText(part as Record<string, unknown>);
          if (txt) {
            emittedDeltaParts.add(pKey);
            streamText += txt;
            params.onTextDelta?.(txt);
          }
        }
      }
      return;
    }
    if (type === "response.completed" || type === "response.done") {
      const responseObj = chunk.response as Record<string, unknown> | undefined;
      const u = extractOpenAITokenUsage(responseObj ?? chunk);
      if (u) streamUsage = mergeStreamTokenUsage(streamUsage, u);
      if (!streamText && streamToolMap.size === 0) {
        extractResponsesOutputIntoState(responseObj);
      }
      const sortedKeys = [...streamToolMap.keys()].sort((a, b) => a - b);
      for (const k of sortedKeys) {
        emitToolIfReady(k, true);
      }
      return;
    }
    if (type === "response.incomplete") {
      const responseObj = chunk.response as Record<string, unknown> | undefined;
      const u = extractOpenAITokenUsage(responseObj ?? chunk);
      if (u) streamUsage = mergeStreamTokenUsage(streamUsage, u);
      const incDetails = (responseObj?.incomplete_details ?? chunk.incomplete_details) as
        | Record<string, unknown>
        | undefined;
      incompleteReason =
        typeof incDetails?.reason === "string" && incDetails.reason.trim()
          ? incDetails.reason.trim()
          : "incomplete";
      if (!streamText && streamToolMap.size === 0) {
        extractResponsesOutputIntoState(responseObj);
      }
      const sortedKeys = [...streamToolMap.keys()].sort((a, b) => a - b);
      for (const k of sortedKeys) {
        emitToolIfReady(k, true);
      }
      return;
    }
    if (type === "response.failed" || type === "error" || hasEmbeddedApiError(chunk)) {
      const respObj = chunk.response as Record<string, unknown> | undefined;
      const errSource = respObj && hasEmbeddedApiError(respObj) ? respObj : chunk;
      streamError = extractApiErrorMessage(errSource, 200);
    }
  };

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
      onSseEvent: onResponsesSse,
    });

  let res = await runResponsesRequest();

  if (!res.ok && !unsupportedThinkingCache.has(cacheKey)) {
    const msg = extractApiErrorMessage(res.data, res.status);
    if (isUnsupportedThinkingError(res.status, msg)) {
      unsupportedThinkingCache.add(cacheKey);
      body = stripThinkingFields(baseBody);
      resetStreamState();
      res = await runResponsesRequest();
    }
  }

  const hasNonStreamJsonOutput = (dataObj: Record<string, unknown>): boolean => {
    if (typeof dataObj.output_text === "string" && dataObj.output_text.trim()) return true;
    const items = Array.isArray(dataObj.output) ? (dataObj.output as Record<string, unknown>[]) : [];
    for (const item of items) {
      if (item.type === "function_call") return true;
      if (item.type === "message" && Array.isArray(item.content)) {
        for (const p of item.content as Record<string, unknown>[]) {
          if (extractPartText(p).trim()) return true;
        }
      }
    }
    return false;
  };

  const isEmptyAfterFirstTry =
    res.ok &&
    !streamError &&
    !hasEmbeddedApiError(res.data) &&
    (res.streamed
      ? !streamText.trim() && streamToolMap.size === 0
      : !hasNonStreamJsonOutput(res.data));

  // Some Codex/Responses models return HTTP 200 with response.incomplete or empty output under
  // reasoning effort; retry once cleanly without `reasoning` before surfacing an error.
  if (isEmptyAfterFirstTry && Boolean(body.reasoning) && !params.signal?.aborted) {
    body = stripThinkingFields(baseBody);
    resetStreamState();
    res = await runResponsesRequest();
    if (
      res.ok &&
      (res.streamed
        ? Boolean(streamText.trim() || streamToolMap.size > 0)
        : hasNonStreamJsonOutput(res.data))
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
    if (streamError && !streamText.trim() && streamToolMap.size === 0) {
      throw new Error(formatFriendlyError(streamError));
    }
    const sortedEntries = [...streamToolMap.entries()].sort((a, b) => a[0] - b[0]);
    const toolCalls: ToolCall[] = sortedEntries.map(([idx, tc]) => {
      const parsed = parseToolArgs(tc.argsBuf);
      return {
        id: tc.callId || tc.itemId || `call_${streamBatchTs}_${idx}`,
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
        msg: `Empty Responses SSE from ${target.providerId}/${params.model}${incompleteReason ? ` (${incompleteReason})` : ""}`,
        data: {
          provider: target.providerId,
          model: params.model,
          protocol: "openai-responses",
          streamed: true,
          sseEventCount,
          seenEventTypes,
          incompleteReason,
          contentType: res.contentType,
          rawPreview: res.rawPreview,
        },
      });
      throw new Error(
        incompleteReason
          ? `模型响应未完成（${incompleteReason}），请调低思考等级或更换模型后重试`
          : "模型返回了空响应，请检查当前模型是否被该订阅支持或稍后重试",
      );
    }
    const usage =
      streamUsage ??
      estimateFallbackUsage(fullSystemPrompt, params.messages, params.tools, streamText, toolCalls);
    return { text: streamText, toolCalls, usage };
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
        const txt = extractPartText(part);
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
