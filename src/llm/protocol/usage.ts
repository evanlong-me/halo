import type { ChatMessage, TokenUsage, ToolCall, ToolSpec } from "./types";

function asNonNegInt(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function extractOpenAITokenUsage(data: Record<string, unknown>): TokenUsage | undefined {
  const u = data.usage as Record<string, unknown> | undefined;
  if (!u || typeof u !== "object") return undefined;
  const rawInput = asNonNegInt(u.prompt_tokens ?? u.input_tokens);
  const outputTokens = asNonNegInt(u.completion_tokens ?? u.output_tokens);
  const details = u.prompt_tokens_details as Record<string, unknown> | undefined;
  const inDetails = (u.input_tokens_details ?? u.input_token_details) as
    | Record<string, unknown>
    | undefined;
  const rawCached = asNonNegInt(
    details?.cached_tokens ?? inDetails?.cached_tokens ?? u.prompt_cache_hit_tokens,
  );
  const reportedTotal = asNonNegInt(u.total_tokens);
  const inputTokens =
    rawCached > 0 && reportedTotal > 0 && reportedTotal === rawInput + rawCached + outputTokens
      ? rawInput + rawCached
      : rawInput;
  const cachedTokens = Math.min(rawCached, inputTokens);
  const totalTokens = Math.max(reportedTotal, inputTokens + outputTokens);
  if (totalTokens <= 0) return undefined;
  return { inputTokens, outputTokens, totalTokens, cachedTokens };
}

export function extractAnthropicTokenUsage(data: Record<string, unknown>): TokenUsage | undefined {
  const u = data.usage as Record<string, unknown> | undefined;
  if (!u || typeof u !== "object") return undefined;
  const baseIn = asNonNegInt(u.input_tokens);
  const cacheCreate = asNonNegInt(u.cache_creation_input_tokens);
  const cacheRead = asNonNegInt(u.cache_read_input_tokens);
  const inputTokens = baseIn + cacheCreate + cacheRead;
  const outputTokens = asNonNegInt(u.output_tokens);
  const totalTokens = inputTokens + outputTokens;
  if (totalTokens <= 0) return undefined;
  return { inputTokens, outputTokens, totalTokens, cachedTokens: cacheRead };
}

export function extractGeminiTokenUsage(data: Record<string, unknown>): TokenUsage | undefined {
  const m = data.usageMetadata as Record<string, unknown> | undefined;
  if (!m || typeof m !== "object") return undefined;
  const inputTokens = asNonNegInt(m.promptTokenCount) + asNonNegInt(m.toolUsePromptTokenCount);
  const cand = asNonNegInt(m.candidatesTokenCount ?? m.responseTokenCount);
  const thoughts = asNonNegInt(m.thoughtsTokenCount);
  const outputTokens = cand + thoughts;
  const reportedTotal = asNonNegInt(m.totalTokenCount);
  const totalTokens = Math.max(reportedTotal, inputTokens + outputTokens);
  if (totalTokens <= 0) return undefined;
  const cachedTokens = Math.min(asNonNegInt(m.cachedContentTokenCount), inputTokens);
  return { inputTokens, outputTokens, totalTokens, cachedTokens };
}

export function mergeStreamTokenUsage(
  prev: TokenUsage | undefined,
  next: TokenUsage | undefined,
): TokenUsage | undefined {
  if (!next) return prev;
  if (!prev) return next;
  const inputTokens = Math.max(prev.inputTokens, next.inputTokens);
  const outputTokens = Math.max(prev.outputTokens, next.outputTokens);
  const cachedTokens = Math.min(
    inputTokens,
    Math.max(prev.cachedTokens ?? 0, next.cachedTokens ?? 0),
  );
  const totalTokens = Math.max(prev.totalTokens, next.totalTokens, inputTokens + outputTokens);
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cachedTokens,
    ...(prev.estimated && next.estimated ? { estimated: true } : {}),
  };
}

function approxTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3000 && c <= 0x30ff)) cjk += 1;
  }
  return Math.ceil(cjk * 1.5 + (text.length - cjk) * 0.28);
}

function estimateFallbackUsage(
  systemPrompt: string,
  messages: ChatMessage[],
  tools: ToolSpec[],
  outText: string,
  outCalls: ToolCall[],
): TokenUsage {
  let inputTokens = approxTokens(systemPrompt) + 32;
  if (tools.length > 0) {
    inputTokens += approxTokens(JSON.stringify(tools));
  }
  for (const m of messages) {
    if (m.role === "user") {
      inputTokens += approxTokens(m.text) + (m.images?.length ?? 0) * 1100;
    } else if (m.role === "assistant") {
      inputTokens += approxTokens(m.text);
      if (m.toolCalls?.length) inputTokens += approxTokens(JSON.stringify(m.toolCalls));
    } else {
      inputTokens += approxTokens(m.content) + (m.images?.length ?? 0) * 1100;
    }
  }
  let outputTokens = approxTokens(outText);
  if (outCalls.length > 0) outputTokens += approxTokens(JSON.stringify(outCalls));
  outputTokens = Math.max(1, outputTokens);
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedTokens: 0,
    estimated: true,
  };
}


export { asNonNegInt, estimateFallbackUsage };
