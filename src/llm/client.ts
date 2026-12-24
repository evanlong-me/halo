/**
 * Unified Multi-Protocol LLM Client for Halo.
 *
 * Delegates HTTP/SSE transport to `transport.ts`, runtime target/OAuth/header resolution to
 * `runtime-auth.ts`, and cross-protocol history sanitization to `message-formatters.ts`.
 * All provider/plan capabilities (thinking dialect, public `/models`, protocol header profiles,
 * authoritative catalogs) are driven declaratively from `provider-registry.ts`.
 */

import { logEvent } from "../agent/logger";
import { testDecisionConnection } from "./decision-client";
import { haloFetch } from "./network";
import {
  formatAnthropicMessages,
  formatGeminiContents,
  formatGeminiFunctionDeclarations,
  formatOpenAIMessages,
  formatOpenAIResponsesInput,
  type ChatMessage,
  type ImageAttachment,
  type ToolCall,
  type ToolSpec,
} from "./message-formatters";
import {
  OPENAI_CODEX_CLIENT_VERSION,
  OPENAI_CODEX_MODELS_URL,
} from "./oauth";
import {
  hasCredentialsAuth,
  hasPublicModelsEndpoint,
  inferModelCapabilities,
  isDecisionOnlyModel,
  isProviderUsingOAuth,
  normalizeThinkingLevel,
  resolveEffectiveBaseUrl,
  resolveEffectivePlanHeaders,
  resolveEffectiveProtocol,
  resolveThinkingDialect,
  setFetchedProviderModels,
  syncOpenRouterCatalog,
  type ModelCatalogEntry,
  type ProviderCredentials,
  type ProviderPreset,
  type ThinkingLevel,
} from "./providers";
import {
  resolveRuntimeTarget,
  withOAuth401Retry,
  type ResolvedRuntimeTarget,
} from "./runtime-auth";
import {
  extractApiErrorMessage,
  fetchSseOrJsonWithRetry,
  formatFriendlyError,
  formatFriendlyHttpError,
  hasEmbeddedApiError,
  resolveAdaptiveFirstByteTimeoutMs,
} from "./transport";

// Re-export modular helpers so existing imports from `src/llm/client` remain 100% compatible.
export {
  detectImageMimeType,
  formatAnthropicMessages,
  formatGeminiContents,
  formatGeminiFunctionDeclarations,
  formatOpenAIMessages,
  formatOpenAIResponsesInput,
  sanitizeChatHistory,
  sanitizeGeminiSchema,
  type ChatMessage,
  type ImageAttachment,
  type ToolCall,
  type ToolSpec,
} from "./message-formatters";
export {
  applyProviderProtocolHeaders,
  resolveRuntimeTarget,
  withOAuth401Retry,
  type ResolvedRuntimeTarget,
} from "./runtime-auth";
export {
  extractApiErrorMessage,
  formatFriendlyError,
  formatFriendlyHttpError,
  hasEmbeddedApiError,
  isNonRetryableQuotaError,
  readResponseStreamOrText,
  resolveAdaptiveFirstByteTimeoutMs,
  SseLineParser,
} from "./transport";

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens?: number;
  estimated?: boolean;
  /** True when the call targeted a local / on-device model (excluded from cloud token totals). */
  local?: boolean;
}

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  usage?: TokenUsage;
}

const warmedOrigins = new Set<string>();

function warmUpOrigin(rawUrl: string): void {
  try {
    const httpUrl = rawUrl.replace(/^wss:\/\//i, "https://").replace(/^ws:\/\//i, "http://");
    const origin = new URL(httpUrl).origin;
    if (warmedOrigins.has(origin)) return;
    warmedOrigins.add(origin);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    void haloFetch(`${origin}/`, { method: "HEAD", signal: ctrl.signal })
      .catch(() => undefined)
      .finally(() => clearTimeout(timer));
  } catch {
    // Ignore invalid URL during typing
  }
}

/** Pre-warms TLS session tickets for HTTP API connections. */
export function warmUpProviderTls(
  preset: ProviderPreset,
  creds: ProviderCredentials,
): void {
  warmUpOrigin(resolveEffectiveBaseUrl(preset, creds));
}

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

function parseToolArgs(raw: unknown): { args: Record<string, unknown>; parseError?: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { args: {} };
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return { args: raw as Record<string, unknown> };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return { args: {} };
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { args: parsed as Record<string, unknown> };
      }
      return {
        args: {},
        parseError: `Expected JSON object for tool arguments, got ${Array.isArray(parsed) ? "array" : typeof parsed}`,
      };
    } catch (err) {
      return {
        args: {},
        parseError: `Malformed JSON arguments: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return { args: {}, parseError: `Unsupported arguments payload type: ${typeof raw}` };
}

function extractOpenAIText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === "string") {
          parts.push(obj.text);
        }
      }
    }
    return parts.join("\n");
  }
  return "";
}

const unsupportedThinkingCache = new Set<string>();
const downgradeMinimalThinkingCache = new Set<string>();
const unsupportedIncludeThoughtsCache = new Set<string>();
const unsupportedStreamOptionsCache = new Set<string>();
const unsupportedPromptCacheKeyCache = new Set<string>();
const unsupportedAnthropicCacheControl = new Set<string>();

export function resetThinkingCompatibilityCachesForTest(): void {
  unsupportedThinkingCache.clear();
  downgradeMinimalThinkingCache.clear();
  unsupportedIncludeThoughtsCache.clear();
  unsupportedStreamOptionsCache.clear();
  unsupportedPromptCacheKeyCache.clear();
  unsupportedAnthropicCacheControl.clear();
}

function thinkingCacheKey(providerId: string, baseUrl: string, model: string): string {
  return `${providerId}|${baseUrl}|${model.trim().toLowerCase()}`;
}

function isUnsupportedThinkingError(status: number, message: string): boolean {
  if (status !== 400 && status !== 422) return false;
  const low = message.toLowerCase();
  return (
    low.includes("reasoning_effort") ||
    low.includes("reasoning") ||
    low.includes("effort") ||
    low.includes("'minimal'") ||
    low.includes('"minimal"') ||
    low.includes("thinking") ||
    low.includes("thinking_budget") ||
    low.includes("enable_thinking") ||
    low.includes("budget_tokens") ||
    low.includes("thinkingconfig") ||
    low.includes("thinkinglevel") ||
    low.includes("thinkingbudget") ||
    low.includes("unknown field") ||
    low.includes("unrecognized") ||
    low.includes("extra_forbidden") ||
    low.includes("unsupported parameter") ||
    low.includes("unsupported_value") ||
    low.includes("invalid parameter") ||
    low.includes("不支持思考") ||
    low.includes("不支持推理") ||
    low.includes("不支持的参数") ||
    low.includes("不支持该参数") ||
    low.includes("无效参数")
  );
}

/**
 * Applies provider-specific thinking / reasoning effort parameters driven declaratively
 * by `resolveThinkingDialect(providerId, protocol)` from `provider-registry.ts`.
 */
export function buildThinkingPatch(params: {
  protocol: ProviderPreset["protocol"];
  providerId: string;
  model: string;
  level: ThinkingLevel;
  downgradeMinimalToLow?: boolean;
  includeThoughts?: boolean;
}): Record<string, unknown> {
  const level = normalizeThinkingLevel(params.level);
  const effective: ThinkingLevel =
    level === "minimal" && params.downgradeMinimalToLow ? "low" : level;
  const lowModel = params.model.trim().toLowerCase();
  const dialect = resolveThinkingDialect(params.providerId, params.protocol);

  if (dialect === "gemini") {
    const streamThoughts = Boolean(params.includeThoughts && effective !== "minimal");
    if (lowModel.includes("2.5")) {
      const isPro = lowModel.includes("pro");
      const budget =
        effective === "minimal"
          ? isPro
            ? 1024
            : 0
          : effective === "low"
            ? 1024
            : effective === "medium"
              ? 8192
              : 24576;
      return {
        generationConfig: {
          thinkingConfig: {
            thinkingBudget: budget,
            ...(streamThoughts && budget > 0 ? { includeThoughts: true } : {}),
          },
        },
      };
    }
    const thinkingLevel =
      effective === "minimal"
        ? "MINIMAL"
        : effective === "low"
          ? "LOW"
          : effective === "medium"
            ? "MEDIUM"
            : "HIGH";
    return {
      generationConfig: {
        thinkingConfig: {
          thinkingLevel,
          ...(streamThoughts ? { includeThoughts: true } : {}),
        },
      },
    };
  }

  if (dialect === "anthropic") {
    if (effective === "minimal") {
      return { max_tokens: 4096 };
    }
    const budget = effective === "low" ? 1024 : effective === "medium" ? 4096 : 12000;
    return {
      max_tokens: budget + 4096,
      thinking: { type: "enabled", budget_tokens: budget },
    };
  }

  if (dialect === "openai-responses") {
    return {
      reasoning: {
        effort: effective === "minimal" ? "low" : effective,
      },
    };
  }

  if (dialect === "qwen") {
    if (effective === "minimal") {
      return { enable_thinking: false };
    }
    const budget = effective === "low" ? 1024 : effective === "medium" ? 4096 : 12000;
    return { enable_thinking: true, thinking_budget: budget };
  }

  if (dialect === "deepseek") {
    if (effective === "minimal") {
      return { thinking: { type: "disabled" } };
    }
    return {
      thinking: { type: "enabled" },
      reasoning_effort: effective,
    };
  }

  if (dialect === "kimi") {
    if (effective === "minimal") {
      return lowModel.includes("k3")
        ? { reasoning_effort: "low" }
        : { thinking: { type: "disabled" } };
    }
    return { reasoning_effort: effective === "medium" ? "medium" : effective };
  }

  if (dialect === "custom" && effective === "minimal") {
    return {
      reasoning_effort: effective,
      enable_thinking: false,
    };
  }

  if (dialect === "gateway" && effective === "minimal") {
    const isOpenAiReasoningModel = /(?:^|\/)(?:o1|o3|o4|gpt-5|gpt-6)/i.test(lowModel);
    if (!isOpenAiReasoningModel) {
      return {};
    }
  }

  return {
    reasoning_effort: effective,
  };
}

function stripThinkingFields(body: Record<string, unknown>): Record<string, unknown> {
  const next = { ...body };
  delete next.reasoning_effort;
  delete next.reasoning;
  delete next.thinking;
  delete next.enable_thinking;
  delete next.thinking_budget;
  delete next.generationConfig;
  return next;
}

/**
 * Checks whether a streaming OpenAI tool-call arguments buffer contains a complete top-level JSON
 * object (`{...}`).
 */
export function tryParseCompleteToolArgsObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Still streaming incomplete JSON
  }
  return null;
}

/**
 * Builds Anthropic `system` blocks and `tools` with explicit `cache_control: { type: "ephemeral" }`
 * on the stable static prefix and the final tool declaration.
 */
export function buildAnthropicCachedPayloadParts(params: {
  staticSystem: string;
  dynamicSystem?: string;
  tools: ToolSpec[];
  enableCacheControl: boolean;
}): {
  system: string | Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
} {
  const staticTrim = params.staticSystem.trim();
  const dynTrim = params.dynamicSystem?.trim() ?? "";
  let system: string | Array<Record<string, unknown>>;
  if (!params.enableCacheControl) {
    system = dynTrim ? `${staticTrim}\n\n${dynTrim}` : params.staticSystem;
  } else {
    const blocks: Array<Record<string, unknown>> = [
      {
        type: "text",
        text: staticTrim || params.staticSystem,
        cache_control: { type: "ephemeral" },
      },
    ];
    if (dynTrim) {
      blocks.push({ type: "text", text: dynTrim });
    }
    system = blocks;
  }

  let tools: Array<Record<string, unknown>> | undefined;
  if (params.tools.length > 0) {
    tools = params.tools.map((t, i) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
      ...(params.enableCacheControl && i === params.tools.length - 1
        ? { cache_control: { type: "ephemeral" } }
        : {}),
    }));
  }
  return { system, tools };
}

interface ProtocolCallParams {
  target: ResolvedRuntimeTarget;
  model: string;
  allowImages: boolean;
  systemPrompt: string;
  systemPromptDynamic?: string;
  promptCacheKey?: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  thinkingLevel: ThinkingLevel;
  signal?: AbortSignal;
  firstByteTimeoutMs?: number;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onTextDelta?: (delta: string) => void;
  onToolCallStart?: (toolName: string) => void;
  onToolCallDelta?: (toolName: string, partialArgsJson: string, index: number) => void;
  onToolCallReady?: (toolCall: ToolCall, index: number) => void;
}

async function callOpenAI(params: ProtocolCallParams): Promise<ModelResponse> {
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
async function callOpenAIResponses(params: ProtocolCallParams): Promise<ModelResponse> {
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

async function callAnthropic(params: ProtocolCallParams): Promise<ModelResponse> {
  const { target } = params;
  const apiMessages = formatAnthropicMessages(params.messages, { allowImages: params.allowImages });
  const cacheKey = thinkingCacheKey(target.providerId, target.baseUrl, params.model);
  const wantStream = Boolean(
    params.onTextDelta || params.onToolCallReady || params.onToolCallDelta,
  );
  const fullSystemPrompt = params.systemPromptDynamic?.trim()
    ? `${params.systemPrompt}\n\n${params.systemPromptDynamic.trim()}`
    : params.systemPrompt;

  const buildBaseBody = (enableCacheControl: boolean): Record<string, unknown> => {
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

async function callGemini(params: ProtocolCallParams): Promise<ModelResponse> {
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

export async function callModel(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  systemPrompt: string;
  /** Optional dynamic tail kept separate from the stable KV-cached prefix (Anthropic cache_control + OpenAI/Gemini prefix reuse). */
  systemPromptDynamic?: string;
  /** Optional stable session routing key for OpenAI / Responses API Prefix KV-Cache affinity. */
  promptCacheKey?: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  signal?: AbortSignal;
  thinkingLevelOverride?: ThinkingLevel;
  /** Optional first-byte stall timeout (ms); automatically triggers fast re-dial on hung cloud connections. */
  firstByteTimeoutMs?: number;
  /** Hints adaptive TTFT watchdog tightening for real-time voice/PTT interaction. */
  liveVoiceMode?: boolean;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onTextDelta?: (delta: string) => void;
  onToolCallStart?: (toolName: string) => void;
  onToolCallDelta?: (toolName: string, partialArgsJson: string, index: number) => void;
  onToolCallReady?: (toolCall: ToolCall, index: number) => void;
}): Promise<ModelResponse> {
  const model = (params.creds.model || params.preset.defaultModel).trim();
  if (params.preset.protocol === "jev" || isDecisionOnlyModel(params.preset.id, model)) {
    throw new Error("该模型属于专用快速决策模型，请将其配置到「快速决策」槽位而非主力对话槽位");
  }
  const useOAuth = isProviderUsingOAuth(params.preset, params.creds);
  const thinkingLevel = normalizeThinkingLevel(
    params.thinkingLevelOverride ?? params.creds.thinkingLevel,
  );
  if (!model) {
    throw new Error("请先填写模型名称");
  }
  if (!hasCredentialsAuth(params.preset, params.creds)) {
    throw new Error(
      useOAuth
        ? `请先在 Agent 设置中登录 ${params.preset.shortName} 订阅账号`
        : `请先配置 ${params.preset.shortName} 的 API Key`,
    );
  }

  const allowImages = params.creds.visionEnabled !== false;
  const hasImages =
    allowImages &&
    params.messages.some(
      (m) => (m.role === "user" || m.role === "tool") && Boolean(m.images && m.images.length > 0),
    );
  const lastMsg = params.messages[params.messages.length - 1];
  const isContinuation = Boolean(lastMsg && lastMsg.role === "tool");

  let wasLocal = false;
  let res = await withOAuth401Retry(
    params.preset,
    params.creds,
    {
      model,
      hasImages,
      isContinuation,
      signal: params.signal,
    },
    async (target) => {
      wasLocal = target.isLocal;
      const effectiveFirstByteTimeoutMs =
        params.firstByteTimeoutMs ??
        resolveAdaptiveFirstByteTimeoutMs({
          liveVoiceMode: params.liveVoiceMode,
          thinkingLevel,
          isLocal: target.isLocal,
        });

      const callArgs: ProtocolCallParams = {
        target,
        model,
        allowImages,
        systemPrompt: params.systemPrompt,
        systemPromptDynamic: params.systemPromptDynamic,
        promptCacheKey: params.promptCacheKey,
        messages: params.messages,
        tools: params.tools,
        thinkingLevel,
        signal: params.signal,
        firstByteTimeoutMs: effectiveFirstByteTimeoutMs,
        onFirstByteRetry: params.onFirstByteRetry,
        onTextDelta: params.onTextDelta,
        onToolCallStart: params.onToolCallStart,
        onToolCallDelta: params.onToolCallDelta,
        onToolCallReady: params.onToolCallReady,
      };

      if (target.effectiveProtocol === "anthropic") return callAnthropic(callArgs);
      if (target.effectiveProtocol === "gemini") return callGemini(callArgs);
      if (target.effectiveProtocol === "openai-responses") return callOpenAIResponses(callArgs);
      return callOpenAI(callArgs);
    },
  );

  if (wasLocal && res.usage) {
    res = {
      ...res,
      usage: { ...res.usage, local: true },
    };
  }
  return res;
}

const NON_CHAT_MODEL_RE =
  /(?:embedding|whisper|tts(?:[-_.]|$)|dall-e|moderation|imagen|veo(?:[-_.]|$)|babbage|davinci|\baqa\b|text-embedding|audio-preview|transcribe|nano-banana|image-gen|image-preview|(?:^|[-_/])image(?:[-_.]|$)|lyria|chirp|seedream|seedance|wanx|cogview|cogvideo|flux|midjourney|rerank)/i;

function isExcludedCatalogModel(modelId: string): boolean {
  return NON_CHAT_MODEL_RE.test(modelId);
}

/**
 * Fetches available models for a provider/plan and stores them under a plan-scoped catalog key
 * so switching plans (e.g. OpenAI API vs ChatGPT subscription, OpenCode Go vs Zen, Qwen PayG vs Coding)
 * never leaks stale or incompatible model lists across plans.
 */
export async function fetchProviderModels(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  signal?: AbortSignal,
  opts?: { forceOpenRouter?: boolean },
): Promise<ModelCatalogEntry[]> {
  const useOAuth = isProviderUsingOAuth(preset, creds);
  const authed = hasCredentialsAuth(preset, creds);
  const planId = creds.planId;
  const effectiveProtocol = resolveEffectiveProtocol(preset, creds);

  // ChatGPT OAuth (`openai-responses`): query live Codex subscription models endpoint first
  // via unified OAuth 401 retry, falling back cleanly to OpenRouter + built-in catalog.
  if (useOAuth && preset.id === "openai") {
    try {
      const raw = await withOAuth401Retry(
        preset,
        creds,
        { signal },
        async (target) => {
          const resp = await haloFetch(
            `${OPENAI_CODEX_MODELS_URL}?client_version=${encodeURIComponent(OPENAI_CODEX_CLIENT_VERSION)}`,
            {
              method: "GET",
              headers: {
                Accept: "application/json",
                Authorization: `Bearer ${target.apiKey}`,
                ...target.headers,
              },
              signal,
            },
          );
          if (resp.status === 401) {
            throw new Error("HTTP 401: Unauthorized");
          }
          if (!resp.ok) {
            return null;
          }
          return (await resp.json().catch(() => ({}))) as {
            models?: Array<{
              slug?: string;
              id?: string;
              display_name?: string;
              visibility?: string;
              supported_in_api?: boolean;
              input_modalities?: string[];
            }>;
          };
        },
      );
      if (raw?.models && raw.models.length > 0) {
        const parseCodexItems = (requireApiFlag: boolean): ModelCatalogEntry[] => {
          const list: ModelCatalogEntry[] = [];
          for (const item of raw.models ?? []) {
            const id = String(item?.slug ?? item?.id ?? "").trim();
            if (!id || isExcludedCatalogModel(id)) continue;
            if (item.visibility === "hide") continue;
            if (requireApiFlag && item.supported_in_api === false) continue;
            const entry = inferModelCapabilities(preset.id, id);
            if (
              typeof item.display_name === "string" &&
              item.display_name.trim() &&
              item.display_name.trim() !== id
            ) {
              entry.label = item.display_name.trim();
            }
            if (Array.isArray(item.input_modalities) && item.input_modalities.length > 0) {
              entry.capabilities.vision = item.input_modalities.includes("image");
            }
            list.push(entry);
          }
          return list;
        };
        let codexList = parseCodexItems(true);
        if (codexList.length === 0) {
          codexList = parseCodexItems(false);
        }
        if (codexList.length > 0) {
          setFetchedProviderModels(preset.id, codexList, planId);
          return codexList;
        }
      }
    } catch {
      // Fall through cleanly to OpenRouter / built-in OpenAI catalog
    }
    const synced = await syncOpenRouterCatalog({
      force: opts?.forceOpenRouter ?? true,
      signal,
    });
    return synced.byProvider.openai ?? preset.catalogModels;
  }

  const publicModels = hasPublicModelsEndpoint(preset, planId);

  // OpenRouter itself OR any built-in provider without auth yet (and without a public `/models` endpoint):
  if (
    preset.id === "openrouter" ||
    (!authed && !publicModels && preset.id !== "custom" && effectiveProtocol !== "jev")
  ) {
    const synced = await syncOpenRouterCatalog({
      force: opts?.forceOpenRouter ?? true,
      signal,
    });
    const list = synced.byProvider[preset.id] ?? preset.catalogModels;
    if (preset.id === "openrouter" && list.length > 0) {
      setFetchedProviderModels(preset.id, list, planId);
    }
    return list;
  }

  // Warm OpenRouter metadata in parallel (best-effort, non-blocking) so direct `/models` entries
  // immediately receive real vision/tools/timestamp metadata.
  void syncOpenRouterCatalog({ force: Boolean(opts?.forceOpenRouter) }).catch(() => undefined);

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), 15_000);

  try {
    let baseUrl = resolveEffectiveBaseUrl(preset, creds);
    let apiKey = creds.apiKey.trim();
    let extraHeaders = resolveEffectivePlanHeaders(preset, creds);

    if (useOAuth) {
      const target = await resolveRuntimeTarget(preset, creds, { forceRefreshOAuth: false });
      baseUrl = target.baseUrl;
      apiKey = target.apiKey;
      extraHeaders = target.headers;
    }

    if (effectiveProtocol === "jev") {
      try {
        const resp = await haloFetch(`${baseUrl}/models`, {
          method: "GET",
          headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
          signal: ctrl.signal,
        });
        if (resp.ok) {
          const data = (await resp.json().catch(() => ({}))) as {
            data?: Array<{ id?: string; created?: number; created_at?: string }>;
          };
          const list: ModelCatalogEntry[] = [];
          for (const item of data.data ?? []) {
            const id = String(item.id ?? "").trim();
            if (!id) continue;
            list.push(
              inferModelCapabilities(preset.id, id, undefined, item.created ?? item.created_at),
            );
          }
          if (list.length > 0) {
            setFetchedProviderModels(preset.id, list, planId);
            return list;
          }
        }
      } catch {
        // Fall through to built-in Jev catalog when remote `/models` listing is unavailable.
      }
      return preset.catalogModels;
    }

    if (effectiveProtocol === "gemini") {
      const url = `${baseUrl}/models?key=${encodeURIComponent(apiKey)}&pageSize=200`;
      const resp = await haloFetch(url, { method: "GET", headers: extraHeaders, signal: ctrl.signal });
      const data = (await resp.json().catch(() => ({}))) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
        }>;
        error?: { message?: string };
      };
      if (!resp.ok) {
        throw new Error(extractApiErrorMessage(data as Record<string, unknown>, resp.status));
      }
      const list: ModelCatalogEntry[] = [];
      for (const item of data.models ?? []) {
        const rawName = String(item.name ?? "").replace(/^models\//i, "").trim();
        if (!rawName || isExcludedCatalogModel(rawName)) continue;
        const entry = inferModelCapabilities(
          preset.id,
          rawName,
          item.supportedGenerationMethods,
        );
        if (item.displayName && item.displayName.trim() && item.displayName !== rawName) {
          entry.label = item.displayName.trim();
        }
        list.push(entry);
      }
      setFetchedProviderModels(preset.id, list, planId);
      return list;
    }

    if (effectiveProtocol === "anthropic") {
      const resp = await fetch(`${baseUrl}/models`, {
        method: "GET",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          ...extraHeaders,
        },
        signal: ctrl.signal,
      });
      const data = (await resp.json().catch(() => ({}))) as {
        data?: Array<{ id?: string; display_name?: string; created_at?: string }>;
        error?: { message?: string };
      };
      if (!resp.ok) {
        throw new Error(extractApiErrorMessage(data as Record<string, unknown>, resp.status));
      }
      const list: ModelCatalogEntry[] = [];
      for (const item of data.data ?? []) {
        const id = String(item.id ?? "").trim();
        if (!id || isExcludedCatalogModel(id)) continue;
        const entry = inferModelCapabilities(preset.id, id, undefined, item.created_at);
        list.push(entry);
      }
      setFetchedProviderModels(preset.id, list, planId);
      return list;
    }

    // OpenAI & OpenAI-compatible (including Copilot, OpenCode, Gateways, Coding/Token Plans)
    const doFetchOpenAiModels = async (token: string, urlBase: string, hdrs: Record<string, string>) => {
      const reqHeaders: Record<string, string> = { Accept: "application/json", ...hdrs };
      if (token) reqHeaders.Authorization = `Bearer ${token}`;
      return haloFetch(`${urlBase}/models`, {
        method: "GET",
        headers: reqHeaders,
        signal: ctrl.signal,
      });
    };

    let resp = await doFetchOpenAiModels(apiKey, baseUrl, extraHeaders);
    if (resp.status === 401 && useOAuth) {
      const refreshed = await resolveRuntimeTarget(preset, creds, { forceRefreshOAuth: true });
      baseUrl = refreshed.baseUrl;
      apiKey = refreshed.apiKey;
      extraHeaders = refreshed.headers;
      resp = await doFetchOpenAiModels(apiKey, baseUrl, extraHeaders);
    }
    const rawJson = (await resp.json().catch(() => ({}))) as unknown;
    const dataObj =
      rawJson && typeof rawJson === "object" && !Array.isArray(rawJson)
        ? (rawJson as {
            data?: Array<{
              id?: string;
              name?: string;
              display_name?: string;
              created?: number;
              created_at?: string;
              capabilities?: { supports?: { vision?: boolean; tool_calls?: boolean } };
            }>;
            models?: Array<{
              id?: string;
              name?: string;
              display_name?: string;
              created?: number;
              created_at?: string;
              capabilities?: { supports?: { vision?: boolean; tool_calls?: boolean } };
            }>;
            error?: { message?: string } | string;
            message?: string;
          })
        : {};
    if (!resp.ok) {
      throw new Error(extractApiErrorMessage(dataObj as Record<string, unknown>, resp.status));
    }
    const rawItems = Array.isArray(rawJson)
      ? (rawJson as Array<{
          id?: string;
          name?: string;
          display_name?: string;
          created?: number;
          created_at?: string;
          capabilities?: { supports?: { vision?: boolean; tool_calls?: boolean } };
        }>)
      : (dataObj.data ?? dataObj.models ?? []);
    const list: ModelCatalogEntry[] = [];
    for (const item of rawItems) {
      const id = String(item?.id ?? item?.name ?? "").trim();
      if (!id || isExcludedCatalogModel(id)) continue;
      const entry = inferModelCapabilities(preset.id, id, undefined, item.created ?? item.created_at);
      if (
        typeof item.display_name === "string" &&
        item.display_name.trim() &&
        item.display_name.trim() !== id
      ) {
        entry.label = item.display_name.trim();
      }
      if (typeof item.capabilities?.supports?.vision === "boolean") {
        entry.capabilities.vision = item.capabilities.supports.vision;
      }
      if (typeof item.capabilities?.supports?.tool_calls === "boolean") {
        entry.capabilities.tools = item.capabilities.supports.tool_calls;
      }
      list.push(entry);
    }
    setFetchedProviderModels(preset.id, list, planId);
    return list;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function testConnection(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  modelOverride?: string,
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const effectiveModel =
    modelOverride?.trim() ||
    creds.model.trim() ||
    preset.defaultModel ||
    preset.catalogModels[0]?.id ||
    "";
  if (preset.protocol === "jev" || isDecisionOnlyModel(preset.id, effectiveModel)) {
    return testDecisionConnection(preset, creds, effectiveModel);
  }
  const start = Date.now();
  try {
    const res = await callModel({
      preset,
      creds: { ...creds, model: effectiveModel },
      systemPrompt: "Reply with OK only.",
      messages: [{ role: "user", text: "ping" }],
      tools: [],
      thinkingLevelOverride: "minimal",
    });
    const latencyMs = Date.now() - start;
    // Silently refresh provider model catalog on successful connection test
    void fetchProviderModels(preset, creds).catch(() => undefined);
    return {
      ok: true,
      latencyMs,
      message: res.text.trim().slice(0, 60) || "OK",
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: formatFriendlyError(err),
    };
  }
}
