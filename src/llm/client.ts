import {
  hasProviderAuth,
  inferModelCapabilities,
  isLocalModelEndpoint,
  LOCAL_MLX_PROVIDER_ID,
  normalizeThinkingLevel,
  setFetchedProviderModels,
  type ModelCatalogEntry,
  type ProviderCredentials,
  type ProviderPreset,
  type ThinkingLevel,
} from "./providers";
import { Native } from "../native";

export interface ToolSpec {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Populated when the provider returned malformed JSON for tool arguments. */
  parseError?: string;
  /** Original Gemini functionCall.id when provided by newer Gemini models. */
  geminiCallId?: string;
  thoughtSignature?: string;
}

export interface ImageAttachment {
  base64: string;
  mimeType: string;
  label?: string;
}

/** Detects actual image MIME from base64 magic prefix so APIs never reject mismatched headers. */
export function detectImageMimeType(base64: string, fallback = "image/jpeg"): string {
  const head = base64.trim().slice(0, 12);
  if (head.startsWith("iVBORw0KGgo")) return "image/png";
  if (head.startsWith("/9j/")) return "image/jpeg";
  if (head.startsWith("R0lGOD")) return "image/gif";
  if (head.startsWith("UklGR")) return "image/webp";
  return fallback || "image/jpeg";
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
    void fetch(`${origin}/`, { method: "HEAD", signal: ctrl.signal })
      .catch(() => undefined)
      .finally(() => clearTimeout(timer));
  } catch {
    // Ignore invalid URL during typing
  }
}

let localMlxEnsureInFlight: Promise<void> | null = null;
let localMlxLastReadyAt = 0;
const LOCAL_MLX_READY_TTL_MS = 15_000;

let localMlxForegroundCount = 0;
let localMlxInFlightCount = 0;
let localMlxSerialTail: Promise<void> = Promise.resolve();

/** Returns true when a foreground local MLX inference call is currently active or queued. */
export function isLocalMlxForegroundBusy(): boolean {
  return localMlxForegroundCount > 0;
}

/**
 * Serializes local MLX (`vllm-mlx` SimpleEngine) requests on the client side so concurrent
 * turns or background tasks never collide with `SimpleEngine serialized route is busy`.
 * Background tasks (`backgroundPriority: true`) immediately yield when a foreground voice/control
 * call is active or another local inference is already running.
 */
async function withLocalMlxGate<T>(
  opts: { backgroundPriority?: boolean; signal?: AbortSignal },
  fn: () => Promise<T>,
): Promise<T> {
  if (opts.signal?.aborted) {
    throw new Error("Aborted");
  }
  if (opts.backgroundPriority && (localMlxForegroundCount > 0 || localMlxInFlightCount > 0)) {
    throw new Error("local_mlx_busy_background_yield");
  }

  if (!opts.backgroundPriority) {
    localMlxForegroundCount += 1;
  }
  localMlxInFlightCount += 1;

  const prevTail = localMlxSerialTail;
  let releaseGate!: () => void;
  const gateDone = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  localMlxSerialTail = prevTail.catch(() => undefined).then(() => gateDone);

  try {
    // Wait cleanly for any previous local MLX request to finish (or unwind after abort),
    // bounded by signal cancellation so preempted turns never hang.
    await new Promise<void>((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new Error("Aborted"));
        return;
      }
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        reject(new Error("Aborted"));
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      void prevTail
        .catch(() => undefined)
        .finally(() => {
          opts.signal?.removeEventListener("abort", onAbort);
          if (!settled) {
            settled = true;
            resolve();
          }
        });
    });

    if (opts.backgroundPriority && localMlxForegroundCount > 0) {
      throw new Error("local_mlx_busy_background_yield");
    }
    return await fn();
  } finally {
    localMlxInFlightCount = Math.max(0, localMlxInFlightCount - 1);
    if (!opts.backgroundPriority) {
      localMlxForegroundCount = Math.max(0, localMlxForegroundCount - 1);
    }
    releaseGate();
  }
}

class SseStreamError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable = false) {
    super(message);
    this.name = "SseStreamError";
    this.retryable = retryable;
  }
}

function isRetryableStreamErrorMessage(msg: string): boolean {
  return /serialized route is busy|enginebusy|retry later|overloaded|rate limit|temporarily unavailable|too many requests|server busy/i.test(
    msg,
  );
}

function extractSseChunkErrorMessage(chunk: Record<string, unknown>): string | null {
  const err = chunk.error;
  if (!err) return null;
  if (typeof err === "string" && err.trim()) return err.trim();
  if (typeof err === "object" && !Array.isArray(err)) {
    const obj = err as Record<string, unknown>;
    const msg = obj.message ?? obj.detail ?? obj.error ?? obj.code;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
    try {
      return JSON.stringify(obj).slice(0, 200);
    } catch {
      return "模型流式响应异常";
    }
  }
  return String(err);
}

/**
 * Incremental streaming filter that strips leaked `<think>...</think>` blocks from
 * OpenAI-compatible local models so chain-of-thought tags are never spoken aloud or rendered.
 */
export class StreamingThinkTagFilter {
  private inThink = false;
  private carry = "";

  push(delta: string): string {
    if (!delta) return "";
    let buf = this.carry + delta;
    this.carry = "";
    let out = "";

    while (buf.length > 0) {
      if (this.inThink) {
        const closeIdx = buf.search(/<\/think>/i);
        if (closeIdx !== -1) {
          buf = buf.slice(closeIdx + 8);
          this.inThink = false;
          // Trim leading blank lines immediately following `</think>`
          buf = buf.replace(/^\s+/, "");
          continue;
        }
        // Keep trailing partial `</think>` prefix across chunk boundaries
        const tailLen = Math.min(buf.length, 7);
        const tail = buf.slice(-tailLen);
        const partialStart = tail.lastIndexOf("<");
        this.carry = partialStart >= 0 ? tail.slice(partialStart) : "";
        return out;
      }

      const openIdx = buf.search(/<think>/i);
      if (openIdx !== -1) {
        out += buf.slice(0, openIdx);
        buf = buf.slice(openIdx + 7);
        this.inThink = true;
        continue;
      }

      // Hold a trailing partial `<think` prefix (at most 6 chars) in case the tag splits across chunks
      const tailLen = Math.min(buf.length, 6);
      const tail = buf.slice(-tailLen);
      const lt = tail.lastIndexOf("<");
      if (lt >= 0) {
        const maybe = tail.slice(lt).toLowerCase();
        if ("<think>".startsWith(maybe)) {
          const cut = buf.length - (tailLen - lt);
          out += buf.slice(0, cut);
          this.carry = buf.slice(cut);
          return out;
        }
      }

      out += buf;
      buf = "";
    }

    return out;
  }

  flush(): string {
    if (this.inThink) {
      this.carry = "";
      return "";
    }
    const rest = this.carry;
    this.carry = "";
    return rest;
  }
}

export function stripThinkTags(text: string): string {
  if (!text || !text.includes("<")) return text;
  const f = new StreamingThinkTagFilter();
  return (f.push(text) + f.flush()).trim();
}

/**
 * Ensures Halo's unified Apple Silicon MLX local brain (`vllm-mlx` on 127.0.0.1:18357) is
 * running and ready before issuing an OpenAI-compatible request. Deduplicates concurrent
 * callers and safely no-ops in unit-test environments without the native bridge.
 */
export async function ensureLocalMlxBrainReady(): Promise<void> {
  if (Date.now() - localMlxLastReadyAt < LOCAL_MLX_READY_TTL_MS) {
    return;
  }
  if (localMlxEnsureInFlight) {
    return localMlxEnsureInFlight;
  }
  localMlxEnsureInFlight = (async () => {
    try {
      const status = await Native.localBrainStart(90_000);
      if (status?.ready) {
        localMlxLastReadyAt = Date.now();
        return;
      }
      if (status && status.error) {
        throw new Error(status.error);
      }
      if (status && !status.modelReady) {
        throw new Error("本地 MLX 模型权重尚未就绪（models/qwen3.5-4b-mlx-4bit）");
      }
      if (status && !status.runtimeReady) {
        throw new Error("本地 MLX 推理运行时尚未安装（mlx-venv/bin/vllm-mlx）");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? "");
      // Allow unit tests (where MacBridge is not mounted) to fall through to mocked fetch
      if (/not available|not initialized|cannot read|undefined is not/i.test(msg)) {
        return;
      }
      throw err;
    }
  })().finally(() => {
    localMlxEnsureInFlight = null;
  });
  return localMlxEnsureInFlight;
}

/** Pre-warms TLS session tickets for HTTP API connections (or warms local MLX daemon). */
export function warmUpProviderTls(
  preset: ProviderPreset,
  creds: ProviderCredentials,
): void {
  if (preset.id === LOCAL_MLX_PROVIDER_ID) {
    void Native.localBrainPrewarm().catch(() => undefined);
    return;
  }
  warmUpOrigin(normalizeBaseUrl(creds.baseUrl, preset.defaultBaseUrl));
}

const GEMINI_ALLOWED_TYPES = new Set([
  "string",
  "number",
  "integer",
  "boolean",
  "array",
  "object",
]);

function resolveLocalRef(
  ref: string,
  defs: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!defs || typeof ref !== "string") return undefined;
  const match = ref.match(/^#\/(?:\$defs|definitions)\/(.+)$/);
  if (!match) return undefined;
  const key = decodeURIComponent(match[1]);
  const target = defs[key];
  return target && typeof target === "object" && !Array.isArray(target)
    ? (target as Record<string, unknown>)
    : undefined;
}

/**
 * Recursively converts arbitrary JSON Schema (e.g. from third-party MCP servers) into the strict
 * OpenAPI 3.0 `Schema` subset accepted by Gemini REST (`generateContent`) and Gemini Live
 * (`BidiGenerateContent`). Strips unsupported keywords such as `$schema`, `additionalProperties`,
 * `exclusiveMinimum`, `default`, `title`, `$defs`, `const`, and unknown string `format`s.
 */
export function sanitizeGeminiSchema(
  raw: unknown,
  defs?: Record<string, unknown>,
  depth = 0,
): Record<string, unknown> {
  if (depth > 10 || !raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { type: "string" };
  }
  const src = raw as Record<string, unknown>;
  const localDefs =
    (src.$defs as Record<string, unknown> | undefined) ??
    (src.definitions as Record<string, unknown> | undefined) ??
    defs;

  if (typeof src.$ref === "string") {
    const resolved = resolveLocalRef(src.$ref, localDefs);
    if (resolved) {
      const merged: Record<string, unknown> = { ...resolved };
      if (typeof src.description === "string" && !merged.description) {
        merged.description = src.description;
      }
      return sanitizeGeminiSchema(merged, localDefs, depth + 1);
    }
  }

  let nullable = src.nullable === true;
  let working: Record<string, unknown> = src;

  // Collapse anyOf / oneOf into the first non-null branch
  const union = Array.isArray(src.anyOf)
    ? src.anyOf
    : Array.isArray(src.oneOf)
      ? src.oneOf
      : null;
  if (union && union.length > 0 && !src.type) {
    let picked: Record<string, unknown> | null = null;
    for (const branch of union) {
      if (!branch || typeof branch !== "object" || Array.isArray(branch)) continue;
      const b = branch as Record<string, unknown>;
      if (b.type === "null") {
        nullable = true;
      } else if (!picked) {
        picked = b;
      }
    }
    if (picked) {
      working = {
        ...picked,
        ...(typeof src.description === "string" && !picked.description
          ? { description: src.description }
          : {}),
      };
    }
  }

  // Merge simple allOf objects
  if (Array.isArray(working.allOf) && working.allOf.length > 0 && !working.type) {
    const mergedProps: Record<string, unknown> = {};
    const mergedReq: string[] = [];
    let firstDesc = typeof working.description === "string" ? working.description : undefined;
    for (const item of working.allOf) {
      const s = sanitizeGeminiSchema(item, localDefs, depth + 1);
      if (!firstDesc && typeof s.description === "string") firstDesc = s.description;
      if (s.properties && typeof s.properties === "object") {
        Object.assign(mergedProps, s.properties);
      }
      if (Array.isArray(s.required)) {
        for (const r of s.required) {
          if (typeof r === "string" && !mergedReq.includes(r)) mergedReq.push(r);
        }
      }
    }
    if (Object.keys(mergedProps).length > 0) {
      return {
        type: "object",
        ...(firstDesc ? { description: firstDesc.slice(0, 512) } : {}),
        ...(nullable ? { nullable: true } : {}),
        properties: mergedProps,
        ...(mergedReq.length > 0 ? { required: mergedReq } : {}),
      };
    }
  }

  let schemaType: string | undefined;
  if (typeof working.type === "string") {
    const lower = working.type.toLowerCase();
    if (GEMINI_ALLOWED_TYPES.has(lower)) schemaType = lower;
  } else if (Array.isArray(working.type)) {
    for (const t of working.type) {
      if (t === "null") {
        nullable = true;
      } else if (typeof t === "string" && !schemaType && GEMINI_ALLOWED_TYPES.has(t.toLowerCase())) {
        schemaType = t.toLowerCase();
      }
    }
  }

  if (!schemaType) {
    if (working.properties && typeof working.properties === "object") schemaType = "object";
    else if (working.items !== undefined) schemaType = "array";
    else schemaType = "string";
  }

  const out: Record<string, unknown> = { type: schemaType };

  if (typeof working.description === "string" && working.description.trim()) {
    out.description = working.description.trim().slice(0, 512);
  }
  if (nullable) {
    out.nullable = true;
  }

  if (working.const !== undefined) {
    out.type = "string";
    out.enum = [String(working.const)];
  } else if (Array.isArray(working.enum) && working.enum.length > 0) {
    // Gemini only allows string enums cleanly
    out.type = "string";
    out.enum = working.enum.filter((v) => v !== null && v !== undefined).map(String);
    if ((out.enum as string[]).length === 0) delete out.enum;
  }

  if (out.type === "string") {
    if (typeof working.format === "string" && (working.format === "date-time" || working.format === "enum")) {
      out.format = working.format;
    }
    if (typeof working.minLength === "number" && Number.isFinite(working.minLength)) {
      out.minLength = Math.max(0, Math.round(working.minLength));
    }
    if (typeof working.maxLength === "number" && Number.isFinite(working.maxLength)) {
      out.maxLength = Math.max(0, Math.round(working.maxLength));
    }
    if (typeof working.pattern === "string" && working.pattern) {
      out.pattern = working.pattern;
    }
  } else if (out.type === "number" || out.type === "integer") {
    const minVal =
      typeof working.minimum === "number"
        ? working.minimum
        : typeof working.exclusiveMinimum === "number"
          ? working.exclusiveMinimum
          : undefined;
    const maxVal =
      typeof working.maximum === "number"
        ? working.maximum
        : typeof working.exclusiveMaximum === "number"
          ? working.exclusiveMaximum
          : undefined;
    if (minVal !== undefined && Number.isFinite(minVal)) out.minimum = minVal;
    if (maxVal !== undefined && Number.isFinite(maxVal)) out.maximum = maxVal;
  } else if (out.type === "array") {
    const itemRaw = Array.isArray(working.items) ? working.items[0] : working.items;
    out.items = sanitizeGeminiSchema(itemRaw, localDefs, depth + 1);
    if (typeof working.minItems === "number" && Number.isFinite(working.minItems)) {
      out.minItems = Math.max(0, Math.round(working.minItems));
    }
    if (typeof working.maxItems === "number" && Number.isFinite(working.maxItems)) {
      out.maxItems = Math.max(0, Math.round(working.maxItems));
    }
  } else if (out.type === "object") {
    const rawProps =
      working.properties && typeof working.properties === "object" && !Array.isArray(working.properties)
        ? (working.properties as Record<string, unknown>)
        : {};
    const cleanProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawProps)) {
      cleanProps[k] = sanitizeGeminiSchema(v, localDefs, depth + 1);
    }
    if (Object.keys(cleanProps).length > 0) {
      out.properties = cleanProps;
      if (Array.isArray(working.required)) {
        const cleanReq = working.required.filter(
          (r): r is string => typeof r === "string" && r in cleanProps,
        );
        if (cleanReq.length > 0) out.required = cleanReq;
      }
    }
  }

  return out;
}

/**
 * Converts ToolSpec[] into Gemini-compatible `functionDeclarations`.
 * Google Gemini REST (`generateContent`) and Live (`BidiGenerateContent`) APIs strictly reject
 * `parameters: { type: "object", properties: {} }` with HTTP 400 and unsupported JSON Schema
 * keywords such as `exclusiveMinimum` / `additionalProperties` / `$schema`.
 */
export function formatGeminiFunctionDeclarations(
  tools: ToolSpec[],
): Array<Record<string, unknown>> {
  return tools.map((t) => {
    const sanitized = sanitizeGeminiSchema(t.parameters);
    const props = (sanitized.properties as Record<string, unknown> | undefined) ?? {};
    const hasProps = Object.keys(props).length > 0;
    const desc = (t.description || t.name).trim().slice(0, 512);
    if (!hasProps) {
      return {
        name: t.name,
        description: desc,
      };
    }
    return {
      name: t.name,
      description: desc,
      parameters: sanitized,
    };
  });
}

/** Translates raw model/network/API errors into concise, user-friendly Chinese messages. */
export function formatFriendlyError(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err ?? "")).trim();
  const lower = raw.toLowerCase();
  if (!raw) return "请求未能完成，请稍后重试。";
  if (lower.includes("accessibility permission")) {
    return "请先在系统权限中开启「辅助功能」。";
  }
  if (
    lower.includes("api key not valid") ||
    lower.includes("invalid api key") ||
    lower.includes("incorrect api key") ||
    lower.includes("authentication_error") ||
    lower.includes("http 401") ||
    lower.includes("unauthorized")
  ) {
    return "API 密钥无效或已过期，请在 Agent 设置中检查。";
  }
  if (
    lower.includes("http 403") ||
    lower.includes("permission_denied") ||
    lower.includes("forbidden")
  ) {
    return "当前账号无权访问该模型或接口，请检查密钥与模型设置。";
  }
  if (
    lower.includes("http 404") ||
    lower.includes("model_not_found") ||
    (lower.includes("not found") && lower.includes("model"))
  ) {
    return "未找到所选模型，请在 Agent 设置中更换模型名称。";
  }
  if (
    lower.includes("http 429") ||
    lower.includes("rate limit") ||
    lower.includes("quota") ||
    lower.includes("resource_exhausted") ||
    lower.includes("too many requests")
  ) {
    return "请求过于频繁或额度不足，请稍后再试。";
  }
  if (
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("超时")
  ) {
    return "模型响应超时，请检查网络或稍后重试。";
  }
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("econnrefused") ||
    lower.includes("enotfound") ||
    lower.includes("connection refused") ||
    lower.includes("dns")
  ) {
    return "网络连接失败，请检查网络或代理设置。";
  }
  if (lower.includes("http 500") || lower.includes("http 502") || lower.includes("http 503") || lower.includes("overloaded")) {
    return "模型服务暂时繁忙，请稍后重试。";
  }
  return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;
}

export type ChatMessage =
  | {
      role: "user";
      text: string;
      images?: ImageAttachment[];
    }
  | {
      role: "assistant";
      text: string;
      toolCalls?: ToolCall[];
    }
  | {
      role: "tool";
      toolCallId: string;
      toolName: string;
      content: string;
      images?: ImageAttachment[];
    };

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
  const inDetails = u.input_token_details as Record<string, unknown> | undefined;
  const rawCached = asNonNegInt(
    details?.cached_tokens ?? inDetails?.cached_tokens ?? u.prompt_cache_hit_tokens,
  );
  const reportedTotal = asNonNegInt(u.total_tokens);
  // Some OpenAI-compatible proxies report uncached prompt_tokens separately from cached_tokens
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

const DEFAULT_REQUEST_TIMEOUT_MS = 90_000;
const MAX_TRANSIENT_RETRIES = 2;
const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function normalizeBaseUrl(url: string, fallback: string): string {
  return (url || fallback).trim().replace(/\/+$/, "");
}

/**
 * Coerces stringified scalar tool arguments (e.g. `"850"` -> `850`, `"true"` -> `true`) to match
 * the declared JSON Schema types. Local XML-to-JSON tool parsers (such as `vllm-mlx` `qwen3.5`)
 * occasionally serialize numeric/boolean fields as JSON strings.
 */
export function coerceToolArgsBySchema(
  toolName: string,
  args: Record<string, unknown>,
  tools: ToolSpec[],
): Record<string, unknown> {
  const spec = tools.find((t) => t.name === toolName);
  const props = spec?.parameters?.properties;
  if (!props || typeof props !== "object") return args;
  let changed = false;
  const out: Record<string, unknown> = { ...args };
  for (const [k, rawVal] of Object.entries(args)) {
    if (typeof rawVal !== "string") continue;
    const propSchema = props[k] as Record<string, unknown> | undefined;
    const declaredType = typeof propSchema?.type === "string" ? propSchema.type.toLowerCase() : "";
    const trimmed = rawVal.trim();
    if (!trimmed) continue;
    if (declaredType === "number" || declaredType === "integer") {
      const n = Number(trimmed);
      if (Number.isFinite(n)) {
        out[k] = declaredType === "integer" ? Math.round(n) : n;
        changed = true;
      }
    } else if (declaredType === "boolean") {
      if (trimmed.toLowerCase() === "true") {
        out[k] = true;
        changed = true;
      } else if (trimmed.toLowerCase() === "false") {
        out[k] = false;
        changed = true;
      }
    }
  }
  return changed ? out : args;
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

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error("Aborted"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal.trim());
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(Math.max(Math.round(secs * 1000), 500), 10_000);
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(delta, 10_000);
  }
  return null;
}

async function fetchJsonWithRetry(params: {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const timeoutMs = params.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
    if (params.signal?.aborted) {
      throw new Error("Aborted");
    }

    const reqCtrl = new AbortController();
    let timedOut = false;
    let deliveredAnyEvent = false;
    const onExternalAbort = () => reqCtrl.abort();
    params.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      reqCtrl.abort();
    }, timeoutMs);

    try {
      const resp = await fetch(params.url, {
        method: "POST",
        headers: params.headers,
        body: params.body,
        signal: reqCtrl.signal,
      });
      const rawText = await resp.text().catch(() => "");
      let data: Record<string, unknown> = {};
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            data = parsed as Record<string, unknown>;
          }
        } catch {
          if (!resp.ok) {
            data = { message: rawText.trim().slice(0, 200) };
          }
        }
      }

      if (resp.ok) {
        return { ok: true, status: resp.status, data };
      }

      if (RETRYABLE_HTTP_STATUSES.has(resp.status) && attempt < MAX_TRANSIENT_RETRIES) {
        const retryAfter = parseRetryAfterMs(resp.headers.get("retry-after"));
        const backoffMs = retryAfter ?? (attempt === 0 ? 900 : 2_200);
        await sleepAbortable(backoffMs, params.signal);
        continue;
      }

      return { ok: false, status: resp.status, data };
    } catch (err) {
      if (params.signal?.aborted) {
        throw err;
      }
      lastError = timedOut
        ? new Error(`模型请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`)
        : err;
      if (!deliveredAnyEvent && attempt < MAX_TRANSIENT_RETRIES) {
        const backoffMs = attempt === 0 ? 900 : 2_200;
        await sleepAbortable(backoffMs, params.signal);
        continue;
      }
      throw lastError;
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "请求失败"));
}

/** Incremental Server-Sent Events (SSE) parser for streaming LLM responses. */
export class SseLineParser {
  private buf = "";
  private currentEvent: string | null = null;
  private dataLines: string[] = [];

  push(chunk: string): Array<{ event: string | null; data: Record<string, unknown> }> {
    const out: Array<{ event: string | null; data: Record<string, unknown> }> = [];
    this.buf += chunk;
    let nlIdx = this.buf.indexOf("\n");
    while (nlIdx !== -1) {
      const rawLine = this.buf.slice(0, nlIdx);
      this.buf = this.buf.slice(nlIdx + 1);
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      this.consumeLine(line, out);
      nlIdx = this.buf.indexOf("\n");
    }
    return out;
  }

  flush(): Array<{ event: string | null; data: Record<string, unknown> }> {
    const out: Array<{ event: string | null; data: Record<string, unknown> }> = [];
    if (this.buf.length > 0) {
      const line = this.buf.endsWith("\r") ? this.buf.slice(0, -1) : this.buf;
      this.buf = "";
      this.consumeLine(line, out);
    }
    this.emitCurrent(out);
    return out;
  }

  private consumeLine(
    line: string,
    out: Array<{ event: string | null; data: Record<string, unknown> }>,
  ): void {
    if (line === "") {
      this.emitCurrent(out);
      return;
    }
    if (line.startsWith(":")) return;
    if (line.startsWith("event:")) {
      this.currentEvent = line.slice(6).trim() || null;
      return;
    }
    if (line.startsWith("data:")) {
      this.dataLines.push(line.slice(5).trimStart());
    }
  }

  private emitCurrent(
    out: Array<{ event: string | null; data: Record<string, unknown> }>,
  ): void {
    const ev = this.currentEvent;
    this.currentEvent = null;
    if (this.dataLines.length === 0) return;
    const joined = this.dataLines.join("\n").trim();
    this.dataLines = [];
    if (!joined || joined === "[DONE]") return;
    try {
      const parsed = JSON.parse(joined);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out.push({ event: ev, data: parsed as Record<string, unknown> });
      }
    } catch {
      // ignore malformed SSE JSON frame
    }
  }
}

/**
 * Resolves the first-byte stall timeout (TTFT watchdog) so stuck upstream cloud TCP/SSE queues
 * (e.g. 45s tail stalls) abort and re-dial cleanly on a fresh connection instead of freezing Halo.
 */
export function resolveAdaptiveFirstByteTimeoutMs(params: {
  liveVoiceMode?: boolean;
  thinkingLevel: ThinkingLevel;
  isLocal?: boolean;
}): number | undefined {
  if (params.isLocal) return undefined;
  const lowLatencyThinking =
    params.thinkingLevel === "minimal" ||
    params.thinkingLevel === "low";
  if (params.liveVoiceMode) {
    return lowLatencyThinking ? 12_000 : 24_000;
  }
  return lowLatencyThinking ? 22_000 : 45_000;
}

async function fetchSseOrJsonWithRetry(params: {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  firstByteTimeoutMs?: number;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onRetryReset?: () => void;
  onSseEvent?: (event: string | null, data: Record<string, unknown>) => void;
}): Promise<{ ok: boolean; status: number; data: Record<string, unknown>; streamed: boolean }> {
  if (!params.onSseEvent) {
    const res = await fetchJsonWithRetry(params);
    return { ...res, streamed: false };
  }

  const timeoutMs = params.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const firstByteTimeoutMs =
    typeof params.firstByteTimeoutMs === "number" &&
    Number.isFinite(params.firstByteTimeoutMs) &&
    params.firstByteTimeoutMs >= 1_500 &&
    params.firstByteTimeoutMs < timeoutMs
      ? Math.round(params.firstByteTimeoutMs)
      : undefined;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
    if (params.signal?.aborted) {
      throw new Error("Aborted");
    }

    const reqCtrl = new AbortController();
    let timedOut = false;
    let firstByteTimedOut = false;
    let deliveredAnyEvent = false;
    const onExternalAbort = () => reqCtrl.abort();
    params.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      reqCtrl.abort();
    }, timeoutMs);
    let firstByteTimer: ReturnType<typeof setTimeout> | null = firstByteTimeoutMs
      ? setTimeout(() => {
          if (!deliveredAnyEvent) {
            firstByteTimedOut = true;
            reqCtrl.abort();
          }
        }, firstByteTimeoutMs)
      : null;
    const clearFirstByteTimer = () => {
      if (firstByteTimer) {
        clearTimeout(firstByteTimer);
        firstByteTimer = null;
      }
    };

    try {
      const resp = await fetch(params.url, {
        method: "POST",
        headers: { ...params.headers, Accept: "text/event-stream, application/json" },
        body: params.body,
        signal: reqCtrl.signal,
      });

      if (!resp.ok) {
        clearFirstByteTimer();
        const rawText = await resp.text().catch(() => "");
        let data: Record<string, unknown> = {};
        if (rawText) {
          try {
            const parsed = JSON.parse(rawText);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              data = parsed as Record<string, unknown>;
            }
          } catch {
            data = { message: rawText.trim().slice(0, 200) };
          }
        }
        if (RETRYABLE_HTTP_STATUSES.has(resp.status) && attempt < MAX_TRANSIENT_RETRIES) {
          const retryAfter = parseRetryAfterMs(resp.headers.get("retry-after"));
          const backoffMs = retryAfter ?? (attempt === 0 ? 900 : 2_200);
          await sleepAbortable(backoffMs, params.signal);
          continue;
        }
        return { ok: false, status: resp.status, data, streamed: false };
      }

      const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
      const reader = resp.body?.getReader?.();
      const emitSse = (ev: { event: string | null; data: Record<string, unknown> }) => {
        clearFirstByteTimer();
        params.onSseEvent?.(ev.event, ev.data);
        deliveredAnyEvent = true;
      };

      if (contentType.includes("text/event-stream") && reader) {
        const decoder = new TextDecoder();
        const parser = new SseLineParser();
        while (true) {
          if (params.signal?.aborted) {
            void reader.cancel().catch(() => undefined);
            throw new Error("Aborted");
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            const textChunk = decoder.decode(value, { stream: true });
            for (const ev of parser.push(textChunk)) {
              emitSse(ev);
            }
          }
        }
        const tail = decoder.decode(new Uint8Array(), { stream: false });
        if (tail) {
          for (const ev of parser.push(tail)) {
            emitSse(ev);
          }
        }
        for (const ev of parser.flush()) {
          emitSse(ev);
        }
        clearFirstByteTimer();
        return { ok: true, status: resp.status, data: {}, streamed: true };
      }

      const rawText = await resp.text().catch(() => "");
      clearFirstByteTimer();
      const looksLikeSse =
        contentType.includes("text/event-stream") ||
        /^(?:event:|data:)/m.test(rawText.trimStart());
      if (looksLikeSse && rawText.trim().length > 0) {
        const parser = new SseLineParser();
        for (const ev of parser.push(rawText)) {
          emitSse(ev);
        }
        for (const ev of parser.flush()) {
          emitSse(ev);
        }
        return { ok: true, status: resp.status, data: {}, streamed: true };
      }

      let data: Record<string, unknown> = {};
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            data = parsed as Record<string, unknown>;
          }
        } catch {
          // ignore
        }
      }
      return { ok: true, status: resp.status, data, streamed: false };
    } catch (err) {
      if (params.signal?.aborted) {
        throw err;
      }
      lastError = firstByteTimedOut
        ? new Error(`模型首字响应超时（超过 ${Math.round((firstByteTimeoutMs ?? timeoutMs) / 1000)} 秒）`)
        : timedOut
          ? new Error(`模型请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`)
          : err;
      if (
        ((err instanceof SseStreamError && err.retryable) || !deliveredAnyEvent) &&
        attempt < MAX_TRANSIENT_RETRIES
      ) {
        if (firstByteTimedOut && firstByteTimeoutMs) {
          params.onFirstByteRetry?.(attempt + 1, firstByteTimeoutMs);
        }
        params.onRetryReset?.();
        // Fast re-dial (150ms) on stuck first-byte connections instead of waiting 900-2200ms
        const backoffMs = firstByteTimedOut ? 150 : attempt === 0 ? 900 : 2_200;
        await sleepAbortable(backoffMs, params.signal);
        continue;
      }
      throw lastError;
    } finally {
      clearTimeout(timer);
      clearFirstByteTimer();
      params.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "请求失败"));
}

/**
 * Formats internal messages for OpenAI-compatible Chat Completions API.
 * Strictly preserves contiguous `role: "tool"` blocks after an assistant `tool_calls` message
 * and flushes any tool screenshots as a single follow-up `user` message AFTER all tool outputs.
 */
export function formatOpenAIMessages(
  systemPrompt: string,
  messages: ChatMessage[],
  systemPromptDynamic?: string,
): Record<string, unknown>[] {
  const apiMessages: Record<string, unknown>[] = [
    { role: "system", content: systemPrompt },
  ];

  const pushUserMessage = (content: string | Record<string, unknown>[]) => {
    const prev = apiMessages[apiMessages.length - 1];
    if (prev && prev.role === "user") {
      const prevContent = prev.content;
      if (typeof prevContent === "string" && typeof content === "string") {
        prev.content = prevContent && content ? `${prevContent}\n\n${content}` : prevContent || content;
        return;
      }
      const prevParts: Record<string, unknown>[] =
        typeof prevContent === "string"
          ? prevContent
            ? [{ type: "text", text: prevContent }]
            : []
          : Array.isArray(prevContent)
            ? [...(prevContent as Record<string, unknown>[])]
            : [];
      const nextParts: Record<string, unknown>[] =
        typeof content === "string"
          ? content
            ? [{ type: "text", text: content }]
            : []
          : content;
      prev.content = [...prevParts, ...nextParts];
      return;
    }
    apiMessages.push({ role: "user", content });
  };

  let pendingToolImages: Array<{ toolName: string; img: ImageAttachment }> = [];
  const flushPendingToolImages = () => {
    if (pendingToolImages.length === 0) return;
    const parts: Record<string, unknown>[] = [];
    for (const entry of pendingToolImages) {
      const mime = detectImageMimeType(entry.img.base64, entry.img.mimeType);
      parts.push({
        type: "text",
        text: entry.img.label
          ? `[Tool ${entry.toolName}] ${entry.img.label}`
          : `[Tool ${entry.toolName} screenshot]`,
      });
      parts.push({
        type: "image_url",
        image_url: { url: `data:${mime};base64,${entry.img.base64}`, detail: "high" },
      });
    }
    pushUserMessage(parts);
    pendingToolImages = [];
  };

  for (const m of messages) {
    if (m.role !== "tool") {
      flushPendingToolImages();
    }

    if (m.role === "user") {
      if (m.images && m.images.length > 0) {
        const parts: Record<string, unknown>[] = [{ type: "text", text: m.text }];
        for (const img of m.images) {
          const mime = detectImageMimeType(img.base64, img.mimeType);
          if (img.label) {
            parts.push({ type: "text", text: img.label });
          }
          parts.push({
            type: "image_url",
            image_url: { url: `data:${mime};base64,${img.base64}`, detail: "high" },
          });
        }
        pushUserMessage(parts);
      } else {
        pushUserMessage(m.text);
      }
    } else if (m.role === "assistant") {
      const hasTools = Boolean(m.toolCalls && m.toolCalls.length > 0);
      if (!m.text.trim() && !hasTools) {
        continue;
      }
      const msg: Record<string, unknown> = {
        role: "assistant",
        content: m.text || null,
      };
      if (hasTools && m.toolCalls) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        }));
      }
      apiMessages.push(msg);
    } else if (m.role === "tool") {
      apiMessages.push({
        role: "tool",
        tool_call_id: m.toolCallId,
        content: m.content,
      });
      if (m.images && m.images.length > 0) {
        for (const img of m.images) {
          pendingToolImages.push({ toolName: m.toolName, img });
        }
      }
    }
  }

  flushPendingToolImages();

  const dynTail = systemPromptDynamic?.trim() ?? "";
  if (dynTail) {
    pushUserMessage(`[Runtime Context]\n${dynTail}`);
  }

  return apiMessages;
}

/**
 * Formats internal messages for Anthropic Messages API:
 * - Merges all contiguous `tool` results (and adjacent `user` turns) into ONE `role: "user"` message
 * - Ensures strict alternating `user`/`assistant` roles starting with `user`
 */
export function formatAnthropicMessages(messages: ChatMessage[]): Record<string, unknown>[] {
  const apiMessages: Array<{ role: "user" | "assistant"; content: Record<string, unknown>[] }> = [];

  const pushBlocks = (role: "user" | "assistant", blocks: Record<string, unknown>[]) => {
    if (blocks.length === 0) return;
    const prev = apiMessages[apiMessages.length - 1];
    if (prev && prev.role === role) {
      prev.content.push(...blocks);
    } else {
      apiMessages.push({ role, content: [...blocks] });
    }
  };

  for (const m of messages) {
    if (m.role === "user") {
      const content: Record<string, unknown>[] = [];
      for (const img of m.images ?? []) {
        const mime = detectImageMimeType(img.base64, img.mimeType);
        content.push({
          type: "image",
          source: {
            type: "base64",
            media_type: mime,
            data: img.base64,
          },
        });
        if (img.label) {
          content.push({ type: "text", text: img.label });
        }
      }
      content.push({ type: "text", text: m.text || "继续。" });
      pushBlocks("user", content);
    } else if (m.role === "assistant") {
      const content: Record<string, unknown>[] = [];
      if (m.text) {
        content.push({ type: "text", text: m.text });
      }
      for (const tc of m.toolCalls ?? []) {
        content.push({
          type: "tool_use",
          id: tc.id,
          name: tc.name,
          input: tc.arguments,
        });
      }
      pushBlocks("assistant", content);
    } else if (m.role === "tool") {
      const resultContent: Record<string, unknown>[] = [{ type: "text", text: m.content }];
      for (const img of m.images ?? []) {
        const mime = detectImageMimeType(img.base64, img.mimeType);
        resultContent.push({
          type: "image",
          source: {
            type: "base64",
            media_type: mime,
            data: img.base64,
          },
        });
        if (img.label) {
          resultContent.push({ type: "text", text: img.label });
        }
      }
      pushBlocks("user", [
        {
          type: "tool_result",
          tool_use_id: m.toolCallId,
          content: resultContent,
        },
      ]);
    }
  }

  if (apiMessages.length === 0 || apiMessages[0].role !== "user") {
    apiMessages.unshift({
      role: "user",
      content: [{ type: "text", text: "请基于已有上下文继续完成任务。" }],
    });
  }

  return apiMessages;
}

/**
 * Formats internal messages for Google Gemini `generateContent` API:
 * - Groups all contiguous `tool` responses into a single `role: "user"` turn so the count of
 *   `functionResponse` parts strictly equals the preceding model's `functionCall` parts
 * - Merges consecutive same-role turns and guarantees conversation starts with `role: "user"`
 */
export function formatGeminiContents(
  messages: ChatMessage[],
  systemPromptDynamic?: string,
): Record<string, unknown>[] {
  const contents: Array<{ role: "user" | "model"; parts: Record<string, unknown>[] }> = [];
  const callIdToGeminiId = new Map<string, string>();
  for (const m of messages) {
    if (m.role === "assistant") {
      for (const tc of m.toolCalls ?? []) {
        if (tc.geminiCallId) {
          callIdToGeminiId.set(tc.id, tc.geminiCallId);
        }
      }
    }
  }

  const pushParts = (role: "user" | "model", parts: Record<string, unknown>[]) => {
    if (parts.length === 0) return;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...parts);
    } else {
      contents.push({ role, parts: [...parts] });
    }
  };

  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (m.role === "user") {
      const parts: Record<string, unknown>[] = [{ text: m.text || "继续。" }];
      for (const img of m.images ?? []) {
        const mime = detectImageMimeType(img.base64, img.mimeType);
        parts.push({
          inlineData: {
            mimeType: mime,
            data: img.base64,
          },
        });
        if (img.label) {
          parts.push({ text: img.label });
        }
      }
      pushParts("user", parts);
      i += 1;
    } else if (m.role === "assistant") {
      const parts: Record<string, unknown>[] = [];
      if (m.text) {
        parts.push({ text: m.text });
      }
      for (const tc of m.toolCalls ?? []) {
        const fcObj: Record<string, unknown> = {
          name: tc.name,
          args: tc.arguments,
        };
        if (tc.geminiCallId) {
          fcObj.id = tc.geminiCallId;
        }
        const part: Record<string, unknown> = {
          functionCall: fcObj,
        };
        if (tc.thoughtSignature) {
          part.thoughtSignature = tc.thoughtSignature;
        }
        parts.push(part);
      }
      pushParts("model", parts);
      i += 1;
    } else if (m.role === "tool") {
      // Batch all contiguous tool responses into ONE user turn: functionResponses first, then media
      const fnParts: Record<string, unknown>[] = [];
      const mediaParts: Record<string, unknown>[] = [];
      while (i < messages.length && messages[i].role === "tool") {
        const tm = messages[i] as Extract<ChatMessage, { role: "tool" }>;
        const gemId = callIdToGeminiId.get(tm.toolCallId);
        const fnResp: Record<string, unknown> = {
          name: tm.toolName,
          response: { result: tm.content },
        };
        if (gemId) {
          fnResp.id = gemId;
        }
        fnParts.push({ functionResponse: fnResp });
        for (const img of tm.images ?? []) {
          const mime = detectImageMimeType(img.base64, img.mimeType);
          mediaParts.push({
            inlineData: {
              mimeType: mime,
              data: img.base64,
            },
          });
          if (img.label) {
            mediaParts.push({ text: img.label });
          }
        }
        i += 1;
      }
      pushParts("user", [...fnParts, ...mediaParts]);
    }
  }

  if (contents.length === 0 || contents[0].role !== "user") {
    contents.unshift({
      role: "user",
      parts: [{ text: "请基于已有上下文继续完成任务。" }],
    });
  }

  const dynTail = systemPromptDynamic?.trim() ?? "";
  if (dynTail) {
    pushParts("user", [{ text: `[Runtime Context]\n${dynTail}` }]);
  }

  return contents;
}

const unsupportedThinkingCache = new Set<string>();
const downgradeMinimalThinkingCache = new Set<string>();

export function resetThinkingCompatibilityCachesForTest(): void {
  unsupportedThinkingCache.clear();
  downgradeMinimalThinkingCache.clear();
}

function thinkingCacheKey(providerId: string, baseUrl: string, model: string): string {
  return `${providerId}|${baseUrl}|${model.trim().toLowerCase()}`;
}

function isUnsupportedThinkingError(status: number, message: string): boolean {
  if (status !== 400 && status !== 422) return false;
  const low = message.toLowerCase();
  return (
    low.includes("reasoning_effort") ||
    low.includes("thinking") ||
    low.includes("thinking_budget") ||
    low.includes("enable_thinking") ||
    low.includes("chat_template_kwargs") ||
    low.includes("budget_tokens") ||
    low.includes("thinkingconfig") ||
    low.includes("thinkinglevel") ||
    low.includes("thinkingbudget") ||
    low.includes("unknown field") ||
    low.includes("unrecognized") ||
    low.includes("extra_forbidden")
  );
}

/**
 * Applies provider-specific thinking / reasoning effort parameters to an outbound LLM request body.
 * Defaults to `"minimal"` so multi-step desktop mouse control runs with minimal latency and cost.
 */
export function buildThinkingPatch(params: {
  protocol: ProviderPreset["protocol"];
  providerId: string;
  model: string;
  level: ThinkingLevel;
  downgradeMinimalToLow?: boolean;
  liveVoiceMode?: boolean;
}): Record<string, unknown> {
  const level = normalizeThinkingLevel(params.level);
  const effective: ThinkingLevel =
    level === "minimal" && params.downgradeMinimalToLow ? "low" : level;
  const lowModel = params.model.trim().toLowerCase();

  if (params.protocol === "gemini") {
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
          thinkingConfig: { thinkingBudget: budget },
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
        thinkingConfig: { thinkingLevel },
      },
    };
  }

  if (params.protocol === "anthropic") {
    if (effective === "minimal") {
      // Omit extended thinking on minimal so Claude answers immediately with lowest latency
      return { max_tokens: 4096 };
    }
    const budget = effective === "low" ? 1024 : effective === "medium" ? 4096 : 12000;
    return {
      max_tokens: budget + 4096,
      thinking: { type: "enabled", budget_tokens: budget },
    };
  }

  // OpenAI-compatible protocol (OpenAI, Qwen, DeepSeek, Zhipu, Doubao, Kimi, MiniMax, Custom)
  if (params.providerId === "qwen") {
    if (effective === "minimal") {
      return { enable_thinking: false };
    }
    const budget = effective === "low" ? 1024 : effective === "medium" ? 4096 : 12000;
    return { enable_thinking: true, thinking_budget: budget };
  }

  if (
    params.providerId === "deepseek" ||
    params.providerId === "zhipu" ||
    params.providerId === "doubao"
  ) {
    if (effective === "minimal") {
      return { thinking: { type: "disabled" } };
    }
    return {
      thinking: { type: "enabled" },
      reasoning_effort: effective,
    };
  }

  if (params.providerId === "kimi") {
    if (effective === "minimal") {
      return lowModel.includes("k3")
        ? { reasoning_effort: "low" }
        : { thinking: { type: "disabled" } };
    }
    return { reasoning_effort: effective === "medium" ? "medium" : effective };
  }

  // Halo unified Apple Silicon MLX local brain (`vllm-mlx` + `Qwen3.5-4B-MLX-4bit`)
  if (params.providerId === LOCAL_MLX_PROVIDER_ID) {
    // In real-time voice mode, keep thinking off unless the user explicitly requested "high"
    // so the 4B local brain replies aloud quickly instead of spending 10-30s inside <think>.
    const enableThinking = params.liveVoiceMode
      ? effective === "high"
      : effective === "medium" || effective === "high";
    return {
      enable_thinking: enableThinking,
      chat_template_kwargs: { enable_thinking: enableThinking },
      ...(enableThinking
        ? { thinking_token_budget: effective === "high" ? 512 : 256 }
        : {}),
    };
  }

  // OpenAI, MiniMax, Custom OpenAI-compatible (local vLLM / Ollama / LM Studio / MLX)
  if (params.providerId === "custom" && effective === "minimal") {
    return {
      reasoning_effort: effective,
      enable_thinking: false,
    };
  }
  return {
    reasoning_effort: effective,
  };
}

function stripThinkingFields(body: Record<string, unknown>): Record<string, unknown> {
  const next = { ...body };
  delete next.reasoning_effort;
  delete next.thinking;
  delete next.enable_thinking;
  delete next.thinking_budget;
  delete next.thinking_token_budget;
  delete next.chat_template_kwargs;
  delete next.generationConfig;
  return next;
}

const unsupportedStreamOptionsCache = new Set<string>();
const unsupportedAnthropicCacheControl = new Set<string>();

/**
 * Checks whether a streaming OpenAI tool-call arguments buffer contains a complete top-level JSON
 * object (`{...}`). Because OpenAI streams `function.name` before `function.arguments`, a valid
 * parsed object guarantees this tool call can be dispatched immediately while subsequent tool
 * calls or trailing narration are still streaming.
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
 * on the stable static prefix and the final tool declaration so repeated multi-turn GUI steps
 * reuse KV-cached prompt prefixes instead of re-prefilling thousands of tokens every turn.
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

async function callOpenAI(params: {
  providerId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  systemPromptDynamic?: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  thinkingLevel: ThinkingLevel;
  liveVoiceMode?: boolean;
  signal?: AbortSignal;
  firstByteTimeoutMs?: number;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onTextDelta?: (delta: string) => void;
  onToolCallStart?: (toolName: string) => void;
  onToolCallReady?: (toolCall: ToolCall, index: number) => void;
}): Promise<ModelResponse> {
  const apiMessages = formatOpenAIMessages(
    params.systemPrompt,
    params.messages,
    params.systemPromptDynamic,
  );
  const fullSystemPrompt = params.systemPromptDynamic?.trim()
    ? `${params.systemPrompt}\n\n${params.systemPromptDynamic.trim()}`
    : params.systemPrompt;
  const cacheKey = thinkingCacheKey(params.providerId, params.baseUrl, params.model);
  const wantStream = Boolean(params.onTextDelta || params.onToolCallReady);

  const buildBaseBody = (): Record<string, unknown> => {
    const b: Record<string, unknown> = {
      model: params.model,
      messages: apiMessages,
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
    if (params.providerId === LOCAL_MLX_PROVIDER_ID) {
      // Crisp deterministic temperature for local GUI tool JSON + coordinates; warm natural tone for pure chat.
      // Cap max_tokens explicitly so the 4B local model never runs away on degenerate loops.
      b.temperature = params.tools.length > 0 ? 0.15 : 0.6;
      b.top_p = params.tools.length > 0 ? 0.85 : 0.9;
      b.max_tokens = params.liveVoiceMode ? 1024 : 2048;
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
        providerId: params.providerId,
        model: params.model,
        level: params.thinkingLevel,
        downgradeMinimalToLow: downgrade || downgradeMinimalThinkingCache.has(cacheKey),
        liveVoiceMode: params.liveVoiceMode,
      }),
    };
  };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (params.apiKey.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  let streamText = "";
  const streamToolMap = new Map<number, { id: string; name: string; argsBuf: string }>();
  const emittedToolIndices = new Set<number>();
  let streamUsage: TokenUsage | undefined;
  let notifiedToolStart = false;
  let thinkFilter = new StreamingThinkTagFilter();
  const streamBatchTs = Date.now();

  const resetStreamAccumulators = () => {
    streamText = "";
    streamToolMap.clear();
    emittedToolIndices.clear();
    streamUsage = undefined;
    notifiedToolStart = false;
    thinkFilter = new StreamingThinkTagFilter();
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
      params.onToolCallReady(
        {
          id: stableId,
          name: cleanName,
          arguments: coerceToolArgsBySchema(cleanName, completeArgs, params.tools),
        },
        idx,
      );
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
        arguments: coerceToolArgsBySchema(cleanName, parsed.args, params.tools),
        parseError: parsed.parseError,
      },
      idx,
    );
  };

  const onOpenAISse = wantStream
    ? (_ev: string | null, chunk: Record<string, unknown>) => {
        const sseErr = extractSseChunkErrorMessage(chunk);
        if (sseErr) {
          throw new SseStreamError(sseErr, isRetryableStreamErrorMessage(sseErr));
        }
        const u = extractOpenAITokenUsage(chunk);
        if (u) streamUsage = mergeStreamTokenUsage(streamUsage, u);
        const choices = chunk.choices as Array<Record<string, unknown>> | undefined;
        const firstChoice = choices?.[0];
        if (firstChoice?.finish_reason === "error" && !streamText && streamToolMap.size === 0) {
          throw new SseStreamError("模型流式生成异常中断", true);
        }
        const delta = firstChoice?.delta as Record<string, unknown> | undefined;
        if (delta) {
          const tcDeltas = delta.tool_calls as Array<Record<string, unknown>> | undefined;
          if (Array.isArray(tcDeltas)) {
            for (const tc of tcDeltas) {
              const idx = typeof tc.index === "number" ? tc.index : 0;
              // When a newer tool index starts streaming, all earlier indices are finished.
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
                emitOpenAIToolIfReady(idx, false);
              }
            }
          }
          const rawContentPart = extractOpenAIText(delta.content);
          if (rawContentPart) {
            const contentPart = thinkFilter.push(rawContentPart);
            if (contentPart) {
              streamText += contentPart;
              params.onTextDelta?.(contentPart);
            }
          }
        }
        if (typeof firstChoice?.finish_reason === "string" && firstChoice.finish_reason) {
          const tail = thinkFilter.flush();
          if (tail) {
            streamText += tail;
            params.onTextDelta?.(tail);
          }
          const sortedKeys = [...streamToolMap.keys()].sort((a, b) => a - b);
          for (const k of sortedKeys) {
            emitOpenAIToolIfReady(k, true);
          }
        }
      }
    : undefined;

  let body = applyPatch(false);
  let res = await fetchSseOrJsonWithRetry({
    url: `${params.baseUrl}/chat/completions`,
    headers,
    body: JSON.stringify(body),
    signal: params.signal,
    firstByteTimeoutMs: params.firstByteTimeoutMs,
    onFirstByteRetry: params.onFirstByteRetry,
    onRetryReset: resetStreamAccumulators,
    onSseEvent: onOpenAISse,
  });

  if (
    wantStream &&
    !res.ok &&
    res.status === 400 &&
    !unsupportedStreamOptionsCache.has(cacheKey) &&
    /stream_options|include_usage|unknown parameter|unrecognized/i.test(
      String((res.data.error as Record<string, unknown> | undefined)?.message || res.data.message || ""),
    )
  ) {
    unsupportedStreamOptionsCache.add(cacheKey);
    baseBody = buildBaseBody();
    body = applyPatch(false);
    resetStreamAccumulators();
    res = await fetchSseOrJsonWithRetry({
      url: `${params.baseUrl}/chat/completions`,
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
      onSseEvent: onOpenAISse,
    });
  }

  if (!res.ok && !unsupportedThinkingCache.has(cacheKey)) {
    const errObj = res.data.error as Record<string, unknown> | undefined;
    const msg = String(errObj?.message || res.data.message || `HTTP ${res.status}`);
    if (isUnsupportedThinkingError(res.status, msg)) {
      if (params.thinkingLevel === "minimal" && body.reasoning_effort === "minimal") {
        body = applyPatch(true);
        resetStreamAccumulators();
        res = await fetchSseOrJsonWithRetry({
          url: `${params.baseUrl}/chat/completions`,
          headers,
          body: JSON.stringify(body),
          signal: params.signal,
          onSseEvent: onOpenAISse,
        });
        if (res.ok) {
          downgradeMinimalThinkingCache.add(cacheKey);
        }
      }
      if (!res.ok) {
        const err2 = res.data.error as Record<string, unknown> | undefined;
        const msg2 = String(err2?.message || res.data.message || `HTTP ${res.status}`);
        if (isUnsupportedThinkingError(res.status, msg2)) {
          unsupportedThinkingCache.add(cacheKey);
          body = stripThinkingFields(baseBody);
          resetStreamAccumulators();
          res = await fetchSseOrJsonWithRetry({
            url: `${params.baseUrl}/chat/completions`,
            headers,
            body: JSON.stringify(body),
            signal: params.signal,
            onSseEvent: onOpenAISse,
          });
        }
      }
    }
  }

  const { ok, status, data, streamed } = res;
  if (!ok) {
    const errObj = data.error as Record<string, unknown> | undefined;
    const msg = errObj?.message || data.message || `HTTP ${status}`;
    throw new Error(String(msg));
  }

  if (streamed) {
    const tail = thinkFilter.flush();
    if (tail) {
      streamText += tail;
      params.onTextDelta?.(tail);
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
    const usage =
      streamUsage ??
      estimateFallbackUsage(fullSystemPrompt, params.messages, params.tools, streamText, toolCalls);
    return { text: streamText, toolCalls, usage };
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
  const text = stripThinkTags(extractOpenAIText(first?.content));
  if (text && wantStream) {
    params.onTextDelta?.(text);
  }

  const usage =
    extractOpenAITokenUsage(data) ??
    estimateFallbackUsage(params.systemPrompt, params.messages, params.tools, text, toolCalls);

  return { text, toolCalls, usage };
}

async function callAnthropic(params: {
  providerId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  systemPromptDynamic?: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  thinkingLevel: ThinkingLevel;
  signal?: AbortSignal;
  firstByteTimeoutMs?: number;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onTextDelta?: (delta: string) => void;
  onToolCallStart?: (toolName: string) => void;
  onToolCallReady?: (toolCall: ToolCall, index: number) => void;
}): Promise<ModelResponse> {
  const apiMessages = formatAnthropicMessages(params.messages);
  const cacheKey = thinkingCacheKey(params.providerId, params.baseUrl, params.model);
  const wantStream = Boolean(params.onTextDelta || params.onToolCallReady);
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

  const headers = {
    "Content-Type": "application/json",
    "x-api-key": params.apiKey.trim(),
    "anthropic-version": "2023-06-01",
  };

  let body: Record<string, unknown> = unsupportedThinkingCache.has(cacheKey)
    ? baseBody
    : {
        ...baseBody,
        ...buildThinkingPatch({
          protocol: "anthropic",
          providerId: params.providerId,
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
  let notifiedToolStart = false;

  const mergeAnthropicUsageFields = (u: Record<string, unknown> | undefined) => {
    if (!u || typeof u !== "object") return;
    streamBaseInput = Math.max(streamBaseInput, asNonNegInt(u.input_tokens));
    streamCacheCreate = Math.max(streamCacheCreate, asNonNegInt(u.cache_creation_input_tokens));
    streamCacheRead = Math.max(streamCacheRead, asNonNegInt(u.cache_read_input_tokens));
    streamOutputTokens = Math.max(streamOutputTokens, asNonNegInt(u.output_tokens));
  };

  const onAnthropicSse = wantStream
    ? (_ev: string | null, chunk: Record<string, unknown>) => {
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
            if (cur) cur.inputBuf += delta.partial_json;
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
        }
      }
    : undefined;

  let res = await fetchSseOrJsonWithRetry({
    url: `${params.baseUrl}/messages`,
    headers,
    body: JSON.stringify(body),
    signal: params.signal,
    firstByteTimeoutMs: params.firstByteTimeoutMs,
    onFirstByteRetry: params.onFirstByteRetry,
    onSseEvent: onAnthropicSse,
  });

  if (!res.ok && res.status === 400 && !unsupportedAnthropicCacheControl.has(cacheKey)) {
    const errObj = res.data.error as Record<string, unknown> | undefined;
    const msg = String(errObj?.message || "");
    if (/cache_control|ephemeral|system.*string/i.test(msg)) {
      unsupportedAnthropicCacheControl.add(cacheKey);
      baseBody = buildBaseBody(false);
      body = unsupportedThinkingCache.has(cacheKey)
        ? baseBody
        : {
            ...baseBody,
            ...buildThinkingPatch({
              protocol: "anthropic",
              providerId: params.providerId,
              model: params.model,
              level: params.thinkingLevel,
            }),
          };
      streamText = "";
      streamToolBlocks.clear();
      emittedBlockIndices.clear();
      streamBaseInput = 0;
      streamCacheCreate = 0;
      streamCacheRead = 0;
      streamOutputTokens = 0;
      notifiedToolStart = false;
      res = await fetchSseOrJsonWithRetry({
        url: `${params.baseUrl}/messages`,
        headers,
        body: JSON.stringify(body),
        signal: params.signal,
        onSseEvent: onAnthropicSse,
      });
    }
  }

  if (!res.ok && body.thinking && !unsupportedThinkingCache.has(cacheKey)) {
    const errObj = res.data.error as Record<string, unknown> | undefined;
    const msg = String(errObj?.message || `HTTP ${res.status}`);
    if (isUnsupportedThinkingError(res.status, msg)) {
      unsupportedThinkingCache.add(cacheKey);
      body = baseBody;
      streamText = "";
      streamToolBlocks.clear();
      emittedBlockIndices.clear();
      streamBaseInput = 0;
      streamCacheCreate = 0;
      streamCacheRead = 0;
      streamOutputTokens = 0;
      notifiedToolStart = false;
      res = await fetchSseOrJsonWithRetry({
        url: `${params.baseUrl}/messages`,
        headers,
        body: JSON.stringify(body),
        signal: params.signal,
        onSseEvent: onAnthropicSse,
      });
    }
  }

  const { ok, status, data, streamed } = res;
  if (!ok) {
    const errObj = data.error as Record<string, unknown> | undefined;
    const msg = errObj?.message || `HTTP ${status}`;
    throw new Error(String(msg));
  }

  if (streamed) {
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
    const streamInputTokens = streamBaseInput + streamCacheCreate + streamCacheRead;
    const usage =
      streamInputTokens + streamOutputTokens > 0
        ? {
            inputTokens: streamInputTokens,
            outputTokens: streamOutputTokens,
            totalTokens: streamInputTokens + streamOutputTokens,
            cachedTokens: streamCacheRead,
          }
        : estimateFallbackUsage(params.systemPrompt, params.messages, params.tools, streamText, toolCalls);
    return { text: streamText, toolCalls, usage };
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
  const usage =
    extractAnthropicTokenUsage(data) ??
    estimateFallbackUsage(params.systemPrompt, params.messages, params.tools, text, toolCalls);

  return { text, toolCalls, usage };
}

async function callGemini(params: {
  providerId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  systemPromptDynamic?: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  thinkingLevel: ThinkingLevel;
  signal?: AbortSignal;
  firstByteTimeoutMs?: number;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onTextDelta?: (delta: string) => void;
  onToolCallStart?: (toolName: string) => void;
  onToolCallReady?: (toolCall: ToolCall, index: number) => void;
}): Promise<ModelResponse> {
  const contents = formatGeminiContents(params.messages, params.systemPromptDynamic);
  const cacheKey = thinkingCacheKey(params.providerId, params.baseUrl, params.model);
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
    ? `${params.baseUrl}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(
        params.apiKey.trim(),
      )}`
    : `${params.baseUrl}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(
        params.apiKey.trim(),
      )}`;

  const applyPatch = (downgrade = false): Record<string, unknown> => {
    if (unsupportedThinkingCache.has(cacheKey)) return baseBody;
    return {
      ...baseBody,
      ...buildThinkingPatch({
        protocol: "gemini",
        providerId: params.providerId,
        model: cleanModel,
        level: params.thinkingLevel,
        downgradeMinimalToLow: downgrade || downgradeMinimalThinkingCache.has(cacheKey),
      }),
    };
  };

  let streamText = "";
  const streamToolCalls: ToolCall[] = [];
  let streamUsage: TokenUsage | undefined;
  let notifiedToolStart = false;

  const onGeminiSse = wantStream
    ? (_ev: string | null, chunk: Record<string, unknown>) => {
        const u = extractGeminiTokenUsage(chunk);
        if (u) streamUsage = mergeStreamTokenUsage(streamUsage, u);
        const candidates = (chunk.candidates as Array<Record<string, unknown>> | undefined) ?? [];
        const content = candidates[0]?.content as Record<string, unknown> | undefined;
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

  let body = applyPatch(false);
  let res = await fetchSseOrJsonWithRetry({
    url,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: params.signal,
    firstByteTimeoutMs: params.firstByteTimeoutMs,
    onFirstByteRetry: params.onFirstByteRetry,
    onSseEvent: onGeminiSse,
  });

  if (!res.ok && !unsupportedThinkingCache.has(cacheKey)) {
    const errObj = res.data.error as Record<string, unknown> | undefined;
    const msg = String(errObj?.message || `HTTP ${res.status}`);
    if (isUnsupportedThinkingError(res.status, msg)) {
      if (params.thinkingLevel === "minimal") {
        body = applyPatch(true);
        streamText = "";
        streamToolCalls.length = 0;
        streamUsage = undefined;
        notifiedToolStart = false;
        res = await fetchSseOrJsonWithRetry({
          url,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: params.signal,
          onSseEvent: onGeminiSse,
        });
        if (res.ok) {
          downgradeMinimalThinkingCache.add(cacheKey);
        }
      }
      if (!res.ok) {
        const err2 = res.data.error as Record<string, unknown> | undefined;
        const msg2 = String(err2?.message || `HTTP ${res.status}`);
        if (isUnsupportedThinkingError(res.status, msg2)) {
          unsupportedThinkingCache.add(cacheKey);
          body = stripThinkingFields(baseBody);
          streamText = "";
          streamToolCalls.length = 0;
          streamUsage = undefined;
          notifiedToolStart = false;
          res = await fetchSseOrJsonWithRetry({
            url,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: params.signal,
            onSseEvent: onGeminiSse,
          });
        }
      }
    }
  }

  const { ok, status, data, streamed } = res;
  if (!ok) {
    const errObj = data.error as Record<string, unknown> | undefined;
    const msg = errObj?.message || `HTTP ${status}`;
    throw new Error(String(msg));
  }

  if (streamed) {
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
  messages: ChatMessage[];
  tools: ToolSpec[];
  signal?: AbortSignal;
  thinkingLevelOverride?: ThinkingLevel;
  /** Optional first-byte stall timeout (ms); automatically triggers fast re-dial on hung cloud connections. */
  firstByteTimeoutMs?: number;
  /** Hints adaptive TTFT watchdog tightening for real-time voice/PTT interaction. */
  liveVoiceMode?: boolean;
  /** Marks low-priority background work (proactive/memory/evolution) so local MLX yields cleanly to foreground turns. */
  backgroundPriority?: boolean;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onTextDelta?: (delta: string) => void;
  onToolCallStart?: (toolName: string) => void;
  onToolCallReady?: (toolCall: ToolCall, index: number) => void;
}): Promise<ModelResponse> {
  const baseUrl = normalizeBaseUrl(params.creds.baseUrl, params.preset.defaultBaseUrl);
  const model = (params.creds.model || params.preset.defaultModel).trim();
  const thinkingLevel = normalizeThinkingLevel(
    params.thinkingLevelOverride ?? params.creds.thinkingLevel,
  );
  if (!model) {
    throw new Error("请先填写模型名称");
  }
  if (!hasProviderAuth(params.preset.id, params.creds)) {
    throw new Error(`请先配置 ${params.preset.shortName} 的 API Key`);
  }

  const isLocalMlx = params.preset.id === LOCAL_MLX_PROVIDER_ID;

  const executeRequest = async (): Promise<ModelResponse> => {
    // Ensure Halo's unified local MLX daemon is warm and listening before issuing the HTTP call.
    if (isLocalMlx) {
      await ensureLocalMlxBrainReady();
    }

    const isLocal = isLocalModelEndpoint({
      baseUrl,
      defaultBaseUrl: params.preset.defaultBaseUrl,
      providerId: params.preset.id,
      model,
    });

    const effectiveFirstByteTimeoutMs =
      params.firstByteTimeoutMs ??
      resolveAdaptiveFirstByteTimeoutMs({
        liveVoiceMode: params.liveVoiceMode,
        thinkingLevel,
        isLocal,
      });

    let res: ModelResponse;
    if (params.preset.protocol === "anthropic") {
      res = await callAnthropic({
        providerId: params.preset.id,
        baseUrl,
        apiKey: params.creds.apiKey,
        model,
        systemPrompt: params.systemPrompt,
        systemPromptDynamic: params.systemPromptDynamic,
        messages: params.messages,
        tools: params.tools,
        thinkingLevel,
        signal: params.signal,
        firstByteTimeoutMs: effectiveFirstByteTimeoutMs,
        onFirstByteRetry: params.onFirstByteRetry,
        onTextDelta: params.onTextDelta,
        onToolCallStart: params.onToolCallStart,
        onToolCallReady: params.onToolCallReady,
      });
    } else if (params.preset.protocol === "gemini") {
      res = await callGemini({
        providerId: params.preset.id,
        baseUrl,
        apiKey: params.creds.apiKey,
        model,
        systemPrompt: params.systemPrompt,
        systemPromptDynamic: params.systemPromptDynamic,
        messages: params.messages,
        tools: params.tools,
        thinkingLevel,
        signal: params.signal,
        firstByteTimeoutMs: effectiveFirstByteTimeoutMs,
        onFirstByteRetry: params.onFirstByteRetry,
        onTextDelta: params.onTextDelta,
        onToolCallStart: params.onToolCallStart,
        onToolCallReady: params.onToolCallReady,
      });
    } else {
      res = await callOpenAI({
        providerId: params.preset.id,
        baseUrl,
        apiKey: params.creds.apiKey,
        model,
        systemPrompt: params.systemPrompt,
        systemPromptDynamic: params.systemPromptDynamic,
        messages: params.messages,
        tools: params.tools,
        thinkingLevel,
        liveVoiceMode: params.liveVoiceMode,
        signal: params.signal,
        firstByteTimeoutMs: effectiveFirstByteTimeoutMs,
        onFirstByteRetry: params.onFirstByteRetry,
        onTextDelta: params.onTextDelta,
        onToolCallStart: params.onToolCallStart,
        onToolCallReady: params.onToolCallReady,
      });
    }

    if (res.toolCalls.length > 0 && params.tools.length > 0) {
      res = {
        ...res,
        toolCalls: res.toolCalls.map((tc) => ({
          ...tc,
          arguments: coerceToolArgsBySchema(tc.name, tc.arguments, params.tools),
        })),
      };
    }

    if (isLocal && res.usage) {
      res = {
        ...res,
        usage: { ...res.usage, local: true },
      };
    }
    return res;
  };

  if (isLocalMlx) {
    return withLocalMlxGate(
      { backgroundPriority: params.backgroundPriority, signal: params.signal },
      executeRequest,
    );
  }
  return executeRequest();
}

const NON_CHAT_MODEL_RE =
  /(embedding|whisper|tts-|dall-e|moderation|imagen|veo|babbage|davinci|\baqa\b|text-embedding|audio-preview|transcribe)/i;

/**
 * Fetches available models from the provider's official `/models` endpoint and normalizes
 * them into `ModelCatalogEntry` items with inferred capabilities.
 */
export async function fetchProviderModels(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  signal?: AbortSignal,
): Promise<ModelCatalogEntry[]> {
  const baseUrl = normalizeBaseUrl(creds.baseUrl, preset.defaultBaseUrl);
  const apiKey = creds.apiKey.trim();
  if (!hasProviderAuth(preset.id, creds)) {
    throw new Error(`请先填写 ${preset.shortName} 的 API 密钥`);
  }
  if (preset.id === LOCAL_MLX_PROVIDER_ID) {
    await ensureLocalMlxBrainReady();
  }

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), 15_000);

  try {
    if (preset.protocol === "gemini") {
      const url = `${baseUrl}/models?key=${encodeURIComponent(apiKey)}&pageSize=200`;
      const resp = await fetch(url, { method: "GET", signal: ctrl.signal });
      const data = (await resp.json().catch(() => ({}))) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
        }>;
        error?: { message?: string };
      };
      if (!resp.ok) {
        throw new Error(data.error?.message || `HTTP ${resp.status}`);
      }
      const list: ModelCatalogEntry[] = [];
      for (const item of data.models ?? []) {
        const rawName = String(item.name ?? "").replace(/^models\//i, "").trim();
        if (!rawName || NON_CHAT_MODEL_RE.test(rawName)) continue;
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
      setFetchedProviderModels(preset.id, list);
      return list;
    }

    if (preset.protocol === "anthropic") {
      const resp = await fetch(`${baseUrl}/models`, {
        method: "GET",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        signal: ctrl.signal,
      });
      const data = (await resp.json().catch(() => ({}))) as {
        data?: Array<{ id?: string; display_name?: string; created_at?: string }>;
        error?: { message?: string };
      };
      if (!resp.ok) {
        throw new Error(data.error?.message || `HTTP ${resp.status}`);
      }
      const list: ModelCatalogEntry[] = [];
      for (const item of data.data ?? []) {
        const id = String(item.id ?? "").trim();
        if (!id || NON_CHAT_MODEL_RE.test(id)) continue;
        const entry = inferModelCapabilities(preset.id, id, undefined, item.created_at);
        list.push(entry);
      }
      setFetchedProviderModels(preset.id, list);
      return list;
    }

    // OpenAI & OpenAI-compatible
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const resp = await fetch(`${baseUrl}/models`, {
      method: "GET",
      headers,
      signal: ctrl.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as {
      data?: Array<{ id?: string; created?: number; created_at?: string }>;
      error?: { message?: string };
      message?: string;
    };
    if (!resp.ok) {
      throw new Error(data.error?.message || data.message || `HTTP ${resp.status}`);
    }
    const list: ModelCatalogEntry[] = [];
    for (const item of data.data ?? []) {
      const id = String(item.id ?? "").trim();
      if (!id || NON_CHAT_MODEL_RE.test(id)) continue;
      list.push(inferModelCapabilities(preset.id, id, undefined, item.created ?? item.created_at));
    }
    setFetchedProviderModels(preset.id, list);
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
  const start = Date.now();
  const effectiveModel =
    modelOverride?.trim() ||
    creds.model.trim() ||
    preset.defaultModel ||
    preset.catalogModels[0]?.id ||
    "";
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
