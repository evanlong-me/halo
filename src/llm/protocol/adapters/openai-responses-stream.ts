import { extractApiErrorMessage, hasEmbeddedApiError } from "../errors";
import { parseToolArgs, tryParseCompleteToolArgsObject } from "../parsers";
import type { ProtocolCallParams, TokenUsage } from "../types";
import { extractOpenAITokenUsage, mergeStreamTokenUsage } from "../usage";

export interface ResponsesStreamTool {
  callId: string;
  itemId: string;
  name: string;
  argsBuf: string;
}

export interface ResponsesStreamTracker {
  streamText: string;
  streamToolMap: Map<number, ResponsesStreamTool>;
  streamUsage: TokenUsage | undefined;
  streamError: string | null;
  incompleteReason: string | null;
  sseEventCount: number;
  seenEventTypes: string[];
  streamBatchTs: number;
  reset(): void;
  onSse(ev: string | null, chunk: Record<string, unknown>): void;
}

export function extractResponsePartText(part: Record<string, unknown> | undefined): string {
  if (!part) return "";
  if (typeof part.text === "string" && part.text) return part.text;
  if (typeof part.refusal === "string" && part.refusal) return part.refusal;
  return "";
}

export function hasNonStreamResponseJsonOutput(dataObj: Record<string, unknown>): boolean {
  if (typeof dataObj.output_text === "string" && dataObj.output_text.trim()) return true;
  const items = Array.isArray(dataObj.output) ? (dataObj.output as Record<string, unknown>[]) : [];
  for (const item of items) {
    if (item.type === "function_call") return true;
    if (item.type === "message" && Array.isArray(item.content)) {
      for (const p of item.content as Record<string, unknown>[]) {
        if (extractResponsePartText(p).trim()) return true;
      }
    }
  }
  return false;
}

export function createResponsesStreamTracker(params: ProtocolCallParams): ResponsesStreamTracker {
  const emittedDeltaParts = new Set<string>();
  const itemIdToIndex = new Map<string, number>();
  const emittedToolIndices = new Set<number>();
  let notifiedToolStart = false;

  const tracker: ResponsesStreamTracker = {
    streamText: "",
    streamToolMap: new Map<number, ResponsesStreamTool>(),
    streamUsage: undefined,
    streamError: null,
    incompleteReason: null,
    sseEventCount: 0,
    seenEventTypes: [],
    streamBatchTs: Date.now(),

    reset() {
      tracker.streamText = "";
      emittedDeltaParts.clear();
      tracker.streamToolMap.clear();
      itemIdToIndex.clear();
      emittedToolIndices.clear();
      tracker.streamUsage = undefined;
      tracker.streamError = null;
      tracker.incompleteReason = null;
      tracker.sseEventCount = 0;
      tracker.seenEventTypes.length = 0;
      notifiedToolStart = false;
    },

    onSse(ev, chunk) {
      tracker.sseEventCount += 1;
      const type = String(chunk.type ?? ev ?? "");
      if (type && tracker.seenEventTypes.length < 16 && !tracker.seenEventTypes.includes(type)) {
        tracker.seenEventTypes.push(type);
      }
      if (type === "response.output_text.delta" || type === "response.refusal.delta") {
        const delta = typeof chunk.delta === "string" ? chunk.delta : "";
        if (delta) {
          emittedDeltaParts.add(partKeyOf(chunk));
          tracker.streamText += delta;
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
          tracker.streamText += finalText;
          params.onTextDelta?.(finalText);
        }
        return;
      }
      if (type === "response.content_part.done") {
        const pKey = partKeyOf(chunk);
        const partText = extractResponsePartText(chunk.part as Record<string, unknown> | undefined);
        if (partText && !emittedDeltaParts.has(pKey)) {
          emittedDeltaParts.add(pKey);
          tracker.streamText += partText;
          params.onTextDelta?.(partText);
        }
        return;
      }
      if (type === "response.output_item.added") {
        const item = chunk.item as Record<string, unknown> | undefined;
        if (item?.type === "function_call") {
          const idx =
            typeof chunk.output_index === "number" ? chunk.output_index : tracker.streamToolMap.size;
          const itemId = typeof item.id === "string" ? item.id : "";
          const callId = typeof item.call_id === "string" && item.call_id ? item.call_id : itemId;
          const name = typeof item.name === "string" ? item.name : "";
          const argsBuf = typeof item.arguments === "string" ? item.arguments : "";
          tracker.streamToolMap.set(idx, { callId, itemId, name, argsBuf });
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
        const cur = tracker.streamToolMap.get(idx) ?? {
          callId: itemId,
          itemId,
          name: "",
          argsBuf: "",
        };
        const delta = typeof chunk.delta === "string" ? chunk.delta : "";
        if (delta) cur.argsBuf += delta;
        tracker.streamToolMap.set(idx, cur);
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
        const cur = tracker.streamToolMap.get(idx);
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
              : (itemIdToIndex.get(itemId) ?? tracker.streamToolMap.size);
          const cur = tracker.streamToolMap.get(idx) ?? {
            callId: typeof item.call_id === "string" ? item.call_id : itemId,
            itemId,
            name: typeof item.name === "string" ? item.name : "",
            argsBuf: "",
          };
          if (typeof item.call_id === "string" && item.call_id) cur.callId = item.call_id;
          if (typeof item.name === "string" && item.name) cur.name = item.name;
          if (typeof item.arguments === "string" && item.arguments) cur.argsBuf = item.arguments;
          tracker.streamToolMap.set(idx, cur);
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
            const txt = extractResponsePartText(part as Record<string, unknown>);
            if (txt) {
              emittedDeltaParts.add(pKey);
              tracker.streamText += txt;
              params.onTextDelta?.(txt);
            }
          }
        }
        return;
      }
      if (type === "response.completed" || type === "response.done") {
        const responseObj = chunk.response as Record<string, unknown> | undefined;
        const u = extractOpenAITokenUsage(responseObj ?? chunk);
        if (u) tracker.streamUsage = mergeStreamTokenUsage(tracker.streamUsage, u);
        if (!tracker.streamText && tracker.streamToolMap.size === 0) {
          extractResponsesOutputIntoState(responseObj);
        }
        const sortedKeys = [...tracker.streamToolMap.keys()].sort((a, b) => a - b);
        for (const k of sortedKeys) {
          emitToolIfReady(k, true);
        }
        return;
      }
      if (type === "response.incomplete") {
        const responseObj = chunk.response as Record<string, unknown> | undefined;
        const u = extractOpenAITokenUsage(responseObj ?? chunk);
        if (u) tracker.streamUsage = mergeStreamTokenUsage(tracker.streamUsage, u);
        const incDetails = (responseObj?.incomplete_details ?? chunk.incomplete_details) as
          | Record<string, unknown>
          | undefined;
        tracker.incompleteReason =
          typeof incDetails?.reason === "string" && incDetails.reason.trim()
            ? incDetails.reason.trim()
            : "incomplete";
        if (!tracker.streamText && tracker.streamToolMap.size === 0) {
          extractResponsesOutputIntoState(responseObj);
        }
        const sortedKeys = [...tracker.streamToolMap.keys()].sort((a, b) => a - b);
        for (const k of sortedKeys) {
          emitToolIfReady(k, true);
        }
        return;
      }
      if (type === "response.failed" || type === "error" || hasEmbeddedApiError(chunk)) {
        const respObj = chunk.response as Record<string, unknown> | undefined;
        const errSource = respObj && hasEmbeddedApiError(respObj) ? respObj : chunk;
        tracker.streamError = extractApiErrorMessage(errSource, 200);
      }
    },
  };

  function partKeyOf(chunk: Record<string, unknown>, fallbackItemId?: string, fallbackContentIdx?: number) {
    const itemId =
      (typeof chunk.item_id === "string" && chunk.item_id) ||
      fallbackItemId ||
      (typeof chunk.output_index === "number" ? `out_${chunk.output_index}` : "out_0");
    const contentIdx =
      typeof chunk.content_index === "number"
        ? chunk.content_index
        : (fallbackContentIdx ?? 0);
    return `${itemId}:${contentIdx}`;
  }

  function emitToolIfReady(idx: number, force = false) {
    if (!params.onToolCallReady || emittedToolIndices.has(idx)) return;
    const cur = tracker.streamToolMap.get(idx);
    if (!cur) return;
    const cleanName = cur.name.trim();
    if (!cleanName) return;
    if (!force) {
      const completeArgs = tryParseCompleteToolArgsObject(cur.argsBuf);
      if (!completeArgs) return;
      const stableId = cur.callId || cur.itemId || `call_${tracker.streamBatchTs}_${idx}`;
      cur.callId = stableId;
      emittedToolIndices.add(idx);
      params.onToolCallReady({ id: stableId, name: cleanName, arguments: completeArgs }, idx);
      return;
    }
    const parsed = parseToolArgs(cur.argsBuf);
    const stableId = cur.callId || cur.itemId || `call_${tracker.streamBatchTs}_${idx}`;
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
  }

  function extractResponsesOutputIntoState(responseObj: Record<string, unknown> | undefined) {
    if (!responseObj) return;
    const outItems = Array.isArray(responseObj.output)
      ? (responseObj.output as Array<Record<string, unknown>>)
      : [];
    if (!tracker.streamText) {
      let recovered = "";
      if (typeof responseObj.output_text === "string" && responseObj.output_text) {
        recovered = responseObj.output_text;
      } else {
        for (const item of outItems) {
          if (item?.type === "message" && Array.isArray(item.content)) {
            for (const part of item.content as Array<Record<string, unknown>>) {
              const txt = extractResponsePartText(part);
              if (txt) recovered += txt;
            }
          }
        }
      }
      if (recovered) {
        tracker.streamText = recovered;
        params.onTextDelta?.(recovered);
      }
    }
    if (tracker.streamToolMap.size === 0) {
      for (let i = 0; i < outItems.length; i += 1) {
        const item = outItems[i];
        if (item?.type === "function_call") {
          const itemId = typeof item.id === "string" ? item.id : "";
          const callId = typeof item.call_id === "string" && item.call_id ? item.call_id : itemId;
          const name = typeof item.name === "string" ? item.name : "";
          const argsBuf = typeof item.arguments === "string" ? item.arguments : "";
          tracker.streamToolMap.set(i, { callId, itemId, name, argsBuf });
          if (itemId) itemIdToIndex.set(itemId, i);
          if (!notifiedToolStart) {
            notifiedToolStart = true;
            params.onToolCallStart?.(name.trim() || "tool");
          }
        }
      }
    }
  }

  return tracker;
}
