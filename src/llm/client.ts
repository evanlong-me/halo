import { logEvent } from "../agent/logger";
import { testDecisionConnection } from "./decision-client";
import {
  OPENAI_CODEX_CLIENT_VERSION,
  OPENAI_CODEX_MODELS_URL,
  resolveOAuthRequestAuth,
  type OAuthProviderId,
} from "./oauth";
import {
  hasCredentialsAuth,
  inferModelCapabilities,
  isDecisionOnlyModel,
  isLocalModelEndpoint,
  isProviderUsingOAuth,
  normalizeThinkingLevel,
  resolveEffectiveBaseUrl,
  resolveEffectivePlanHeaders,
  resolveEffectiveProtocol,
  setFetchedProviderModels,
  syncOpenRouterCatalog,
  type ModelCatalogEntry,
  type ProviderCredentials,
  type ProviderPreset,
  type ThinkingLevel,
} from "./providers";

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

/** Pre-warms TLS session tickets for HTTP API connections. */
export function warmUpProviderTls(
  preset: ProviderPreset,
  creds: ProviderCredentials,
): void {
  warmUpOrigin(resolveEffectiveBaseUrl(preset, creds));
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
    return "API 密钥或订阅登录已过期，请在 Agent 设置中检查或重新登录。";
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
  const inDetails = (u.input_tokens_details ?? u.input_token_details) as
    | Record<string, unknown>
    | undefined;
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

const NON_RETRYABLE_QUOTA_RE =
  /(?:monthly spending cap|spend cap|insufficient[_\s-]?quota|exceeded your current quota|billing[_\s-]?hard[_\s-]?limit|credit balance is too low|out of credits|account is not active|payment required)/i;

/**
 * Identifies HTTP 429/402/403 errors caused by hard billing/spending-cap/quota exhaustion
 * where transient retries only waste 10-15s and hit the same cap again.
 */
export function isNonRetryableQuotaError(
  status: number,
  data: Record<string, unknown>,
  rawText = "",
): boolean {
  if (status !== 429 && status !== 402 && status !== 403) return false;
  const rawErr = data.error;
  const errObj =
    rawErr && typeof rawErr === "object" && !Array.isArray(rawErr)
      ? (rawErr as Record<string, unknown>)
      : undefined;
  const combined = [
    typeof rawErr === "string" ? rawErr : "",
    typeof errObj?.message === "string" ? errObj.message : "",
    typeof errObj?.type === "string" ? errObj.type : "",
    typeof errObj?.code === "string" ? errObj.code : "",
    typeof data.message === "string" ? data.message : "",
    rawText.slice(0, 400),
  ].join(" ");
  return NON_RETRYABLE_QUOTA_RE.test(combined);
}

function extractApiErrorMessage(data: Record<string, unknown>, status: number): string {
  const rawErr = data.error;
  const errStr = typeof rawErr === "string" && rawErr.trim() ? rawErr.trim() : "";
  const errObj =
    rawErr && typeof rawErr === "object" && !Array.isArray(rawErr)
      ? (rawErr as Record<string, unknown>)
      : undefined;
  const detail = typeof data.detail === "string" && data.detail.trim() ? data.detail.trim() : "";
  const msg =
    (typeof errObj?.message === "string" && errObj.message.trim()) ||
    errStr ||
    (typeof data.message === "string" && data.message.trim()) ||
    detail ||
    (typeof errObj?.code === "string" && errObj.code.trim()) ||
    "";
  return msg || `HTTP ${status}`;
}

function hasEmbeddedApiError(data: Record<string, unknown>): boolean {
  if (typeof data.error === "string" && data.error.trim().length > 0) return true;
  if (data.error && typeof data.error === "object" && !Array.isArray(data.error)) {
    return Object.keys(data.error as Record<string, unknown>).length > 0;
  }
  return false;
}

const OPENCODE_SESSION_ID = `ses_halo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
let opencodeRequestSeq = 0;

function applyProviderProtocolHeaders(
  providerId: string,
  headers: Record<string, string>,
  hasImages: boolean,
): void {
  if (providerId === "github_copilot" && hasImages) {
    headers["Copilot-Vision-Request"] = "true";
  }
  if (providerId === "opencode") {
    headers["x-opencode-session"] = headers["x-opencode-session"] || OPENCODE_SESSION_ID;
    headers["x-opencode-request"] =
      headers["x-opencode-request"] || `req_halo_${Date.now().toString(36)}_${++opencodeRequestSeq}`;
    headers["x-opencode-client"] = headers["x-opencode-client"] || "cli";
  }
}

export function formatFriendlyHttpError(status: number, rawMessage: string): string {
  const clean = rawMessage.trim() || `HTTP ${status}`;
  if (NON_RETRYABLE_QUOTA_RE.test(clean)) {
    return `当前模型 API 已触发消费上限或额度限流，请前往服务商控制台调高限额或切换其他模型后重试（${clean}）`;
  }
  if (status === 401 && !/\b401\b|unauthorized/i.test(clean)) {
    return `HTTP 401: ${clean}`;
  }
  return clean;
}

async function fetchJsonWithRetry(params: {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
  contentType?: string;
  rawPreview?: string;
}> {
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
      const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
      const rawText = await resp.text().catch(() => "");
      const rawPreview = rawText.trim().slice(0, 240);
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
        return { ok: true, status: resp.status, data, contentType, rawPreview };
      }

      if (
        RETRYABLE_HTTP_STATUSES.has(resp.status) &&
        !isNonRetryableQuotaError(resp.status, data, rawText) &&
        attempt < MAX_TRANSIENT_RETRIES
      ) {
        const retryAfter = parseRetryAfterMs(resp.headers.get("retry-after"));
        const backoffMs = retryAfter ?? (attempt === 0 ? 900 : 2_200);
        await sleepAbortable(backoffMs, params.signal);
        continue;
      }

      return { ok: false, status: resp.status, data, contentType, rawPreview };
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
  if (params.thinkingLevel === "minimal" || params.thinkingLevel === "low") {
    return params.liveVoiceMode ? 12_000 : 22_000;
  }
  if (params.thinkingLevel === "medium") {
    return params.liveVoiceMode ? 45_000 : 60_000;
  }
  return params.liveVoiceMode ? 75_000 : 90_000;
}

async function fetchSseOrJsonWithRetry(params: {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  firstByteTimeoutMs?: number;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onSseEvent?: (event: string | null, data: Record<string, unknown>) => void;
}): Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
  streamed: boolean;
  contentType?: string;
  rawPreview?: string;
}> {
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
        headers: {
          Accept: "text/event-stream, application/json",
          ...params.headers,
        },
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
        if (
          RETRYABLE_HTTP_STATUSES.has(resp.status) &&
          !isNonRetryableQuotaError(resp.status, data, rawText) &&
          attempt < MAX_TRANSIENT_RETRIES
        ) {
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
        deliveredAnyEvent = true;
        clearFirstByteTimer();
        params.onSseEvent?.(ev.event, ev.data);
      };

      if (contentType.includes("text/event-stream") && reader) {
        const decoder = new TextDecoder();
        const parser = new SseLineParser();
        let rawPreviewBuf = "";
        while (true) {
          if (params.signal?.aborted) {
            void reader.cancel().catch(() => undefined);
            throw new Error("Aborted");
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            const textChunk = decoder.decode(value, { stream: true });
            if (!deliveredAnyEvent && rawPreviewBuf.length < 240) {
              rawPreviewBuf += textChunk.slice(0, 240 - rawPreviewBuf.length);
            }
            for (const ev of parser.push(textChunk)) {
              emitSse(ev);
            }
          }
        }
        const tail = decoder.decode(new Uint8Array(), { stream: false });
        if (tail) {
          if (!deliveredAnyEvent && rawPreviewBuf.length < 240) {
            rawPreviewBuf += tail.slice(0, 240 - rawPreviewBuf.length);
          }
          for (const ev of parser.push(tail)) {
            emitSse(ev);
          }
        }
        for (const ev of parser.flush()) {
          emitSse(ev);
        }
        clearFirstByteTimer();
        return {
          ok: true,
          status: resp.status,
          data: {},
          streamed: true,
          contentType,
          rawPreview: deliveredAnyEvent ? undefined : rawPreviewBuf.trim().slice(0, 240),
        };
      }

      const rawText = await resp.text().catch(() => "");
      const rawPreview = rawText.trim().slice(0, 240);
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
        return {
          ok: true,
          status: resp.status,
          data: {},
          streamed: true,
          contentType,
          rawPreview: deliveredAnyEvent ? undefined : rawPreview,
        };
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
      return { ok: true, status: resp.status, data, streamed: false, contentType, rawPreview };
    } catch (err) {
      if (params.signal?.aborted) {
        throw err;
      }
      lastError = firstByteTimedOut
        ? new Error(`模型首字响应超时（超过 ${Math.round((firstByteTimeoutMs ?? timeoutMs) / 1000)} 秒）`)
        : timedOut
          ? new Error(`模型请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`)
          : err;
      if (!deliveredAnyEvent && attempt < MAX_TRANSIENT_RETRIES) {
        if (firstByteTimedOut && firstByteTimeoutMs) {
          params.onFirstByteRetry?.(attempt + 1, firstByteTimeoutMs);
        }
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
 * Formats internal messages into OpenAI Responses API `input` items (`chatgpt.com/backend-api/codex/responses`
 * and `/v1/responses`), preserving multi-tool calls, screenshots (`input_image`), and dynamic runtime context.
 */
export function formatOpenAIResponsesInput(
  messages: ChatMessage[],
  systemPromptDynamic?: string,
): Record<string, unknown>[] {
  const inputItems: Record<string, unknown>[] = [];
  let pendingToolImages: Array<{ toolName: string; img: ImageAttachment }> = [];

  const pushUserParts = (parts: Record<string, unknown>[]) => {
    if (parts.length === 0) return;
    const prev = inputItems[inputItems.length - 1];
    if (prev && prev.type === "message" && prev.role === "user" && Array.isArray(prev.content)) {
      prev.content = [...(prev.content as Record<string, unknown>[]), ...parts];
      return;
    }
    inputItems.push({
      type: "message",
      role: "user",
      content: parts,
    });
  };

  const flushPendingToolImages = () => {
    if (pendingToolImages.length === 0) return;
    const parts: Record<string, unknown>[] = [];
    for (const entry of pendingToolImages) {
      const mime = detectImageMimeType(entry.img.base64, entry.img.mimeType);
      parts.push({
        type: "input_text",
        text: entry.img.label
          ? `[Tool ${entry.toolName}] ${entry.img.label}`
          : `[Tool ${entry.toolName} screenshot]`,
      });
      parts.push({
        type: "input_image",
        image_url: `data:${mime};base64,${entry.img.base64}`,
      });
    }
    pushUserParts(parts);
    pendingToolImages = [];
  };

  for (const m of messages) {
    if (m.role !== "tool") {
      flushPendingToolImages();
    }
    if (m.role === "user") {
      const parts: Record<string, unknown>[] = [];
      if (m.text.trim() || !m.images || m.images.length === 0) {
        parts.push({ type: "input_text", text: m.text || " " });
      }
      if (m.images && m.images.length > 0) {
        for (const img of m.images) {
          const mime = detectImageMimeType(img.base64, img.mimeType);
          if (img.label) {
            parts.push({ type: "input_text", text: img.label });
          }
          parts.push({
            type: "input_image",
            image_url: `data:${mime};base64,${img.base64}`,
          });
        }
      }
      pushUserParts(parts);
    } else if (m.role === "assistant") {
      const hasTools = Boolean(m.toolCalls && m.toolCalls.length > 0);
      if (!m.text.trim() && !hasTools) continue;
      if (m.text.trim()) {
        inputItems.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: m.text }],
        });
      }
      if (hasTools && m.toolCalls) {
        for (const tc of m.toolCalls) {
          inputItems.push({
            type: "function_call",
            call_id: tc.id,
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          });
        }
      }
    } else if (m.role === "tool") {
      inputItems.push({
        type: "function_call_output",
        call_id: m.toolCallId,
        output: m.content || "",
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
    pushUserParts([{ type: "input_text", text: `[Runtime Context]\n${dynTail}` }]);
  }

  return inputItems;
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
const unsupportedIncludeThoughtsCache = new Set<string>();

export function resetThinkingCompatibilityCachesForTest(): void {
  unsupportedThinkingCache.clear();
  downgradeMinimalThinkingCache.clear();
  unsupportedIncludeThoughtsCache.clear();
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
    low.includes("invalid parameter")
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
  includeThoughts?: boolean;
}): Record<string, unknown> {
  const level = normalizeThinkingLevel(params.level);
  const effective: ThinkingLevel =
    level === "minimal" && params.downgradeMinimalToLow ? "low" : level;
  const lowModel = params.model.trim().toLowerCase();

  if (params.protocol === "gemini") {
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

  if (params.protocol === "openai-responses") {
    return {
      reasoning: {
        effort: effective === "minimal" ? "low" : effective,
      },
    };
  }

  // OpenAI-compatible protocol (OpenAI, Copilot, OpenCode, Qwen, DeepSeek, Zhipu, Doubao, Kimi, MiniMax, Custom)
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

  // OpenAI, Copilot, Gateways, MiniMax, Custom OpenAI-compatible (local vLLM / Ollama / LM Studio / MLX)
  if (params.providerId === "custom" && effective === "minimal") {
    return {
      reasoning_effort: effective,
      enable_thinking: false,
    };
  }
  const isMultiVendorGateway =
    params.providerId === "github_copilot" ||
    params.providerId === "opencode" ||
    params.providerId === "kilo" ||
    params.providerId === "synthetic" ||
    params.providerId === "nanogpt" ||
    params.providerId === "chutes" ||
    params.providerId === "ollama_cloud" ||
    params.providerId === "requesty" ||
    params.providerId === "vercel_ai" ||
    params.providerId === "siliconflow" ||
    params.providerId === "openrouter" ||
    params.providerId === "minimax";
  if (isMultiVendorGateway && effective === "minimal") {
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
  extraHeaders?: Record<string, string>;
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
  onToolCallDelta?: (toolName: string, partialArgsJson: string, index: number) => void;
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
  const wantStream = Boolean(
    params.onTextDelta || params.onToolCallReady || params.onToolCallDelta,
  );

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
      }),
    };
  };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(params.extraHeaders ?? {}),
  };
  if (params.apiKey.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }
  const hasImages = params.messages.some(
    (m) => (m.role === "user" || m.role === "tool") && Boolean(m.images && m.images.length > 0),
  );
  applyProviderProtocolHeaders(params.providerId, headers, hasImages);

  let streamText = "";
  const streamToolMap = new Map<number, { id: string; name: string; argsBuf: string }>();
  const emittedToolIndices = new Set<number>();
  let streamUsage: TokenUsage | undefined;
  let streamError: string | null = null;
  let sseEventCount = 0;
  let notifiedToolStart = false;
  const streamBatchTs = Date.now();

  const resetStreamState = () => {
    streamText = "";
    streamToolMap.clear();
    emittedToolIndices.clear();
    streamUsage = undefined;
    streamError = null;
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
                if (cur.name.trim()) {
                  params.onToolCallDelta?.(cur.name.trim(), cur.argsBuf, idx);
                }
                emitOpenAIToolIfReady(idx, false);
              }
            }
          }
          const contentPart = extractOpenAIText(delta.content);
          if (contentPart) {
            streamText += contentPart;
            params.onTextDelta?.(contentPart);
          }
        }
        if (typeof firstChoice?.finish_reason === "string" && firstChoice.finish_reason) {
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
      url: `${params.baseUrl}/chat/completions`,
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
      firstByteTimeoutMs: params.firstByteTimeoutMs,
      onFirstByteRetry: params.onFirstByteRetry,
      onSseEvent: onOpenAISse,
    });

  let res = await runRequest();

  // Handle gateway parameter incompatibilities in any order (stream_options <-> reasoning_effort/thinking)
  for (let compatRetry = 0; compatRetry < 3 && !res.ok; compatRetry += 1) {
    const errMsg = extractApiErrorMessage(res.data, res.status);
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
        msg: `Empty streamed response from ${params.providerId}/${params.model}`,
        data: {
          provider: params.providerId,
          model: params.model,
          protocol: "openai",
          streamed: true,
          sseEventCount,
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
      msg: `Empty JSON response from ${params.providerId}/${params.model}`,
      data: {
        provider: params.providerId,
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
async function callOpenAIResponses(params: {
  providerId: string;
  baseUrl: string;
  apiKey: string;
  extraHeaders?: Record<string, string>;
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
  onToolCallDelta?: (toolName: string, partialArgsJson: string, index: number) => void;
  onToolCallReady?: (toolCall: ToolCall, index: number) => void;
}): Promise<ModelResponse> {
  const input = formatOpenAIResponsesInput(params.messages, params.systemPromptDynamic);
  const fullSystemPrompt = params.systemPromptDynamic?.trim()
    ? `${params.systemPrompt}\n\n${params.systemPromptDynamic.trim()}`
    : params.systemPrompt;
  const cacheKey = thinkingCacheKey(`${params.providerId}:responses`, params.baseUrl, params.model);
  const endpoint = params.baseUrl.endsWith("/responses")
    ? params.baseUrl
    : `${params.baseUrl}/responses`;

  const baseBody: Record<string, unknown> = {
    model: params.model,
    instructions: params.systemPrompt.trim() || "You are Halo, a helpful macOS desktop AI assistant.",
    input,
    store: false,
    stream: true,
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
    ...(params.extraHeaders ?? {}),
  };
  if (params.apiKey.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  let streamText = "";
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
              const txt = typeof part?.text === "string" ? part.text : "";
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
    if (type === "response.output_text.delta") {
      const delta = typeof chunk.delta === "string" ? chunk.delta : "";
      if (delta) {
        streamText += delta;
        params.onTextDelta?.(delta);
      }
      return;
    }
    if (type === "response.output_text.done") {
      const finalText = typeof chunk.text === "string" ? chunk.text : "";
      if (finalText && !streamText) {
        streamText = finalText;
        params.onTextDelta?.(finalText);
      }
      return;
    }
    if (type === "response.content_part.done") {
      const part = chunk.part as Record<string, unknown> | undefined;
      const partText = typeof part?.text === "string" ? part.text : "";
      if (partText && !streamText) {
        streamText = partText;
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
        if (typeof chunk.arguments === "string" && chunk.arguments && !cur.argsBuf) {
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
      } else if (item?.type === "message" && !streamText) {
        const content = Array.isArray(item.content) ? item.content : [];
        for (const part of content) {
          if (part && typeof part === "object") {
            const txt = (part as Record<string, unknown>).text;
            if (typeof txt === "string" && txt) {
              streamText += txt;
              params.onTextDelta?.(txt);
            }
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
      const errSource =
        respObj && hasEmbeddedApiError(respObj)
          ? respObj
          : chunk;
      streamError = extractApiErrorMessage(errSource, 200);
    }
  };

  let body: Record<string, unknown> = unsupportedThinkingCache.has(cacheKey)
    ? baseBody
    : {
        ...baseBody,
        ...buildThinkingPatch({
          protocol: "openai-responses",
          providerId: params.providerId,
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

  // Some Codex/Responses models return HTTP 200 with response.incomplete or empty output under
  // reasoning effort; retry once cleanly without `reasoning` before surfacing an error.
  if (
    res.ok &&
    res.streamed &&
    !streamText.trim() &&
    streamToolMap.size === 0 &&
    !streamError &&
    Boolean(body.reasoning) &&
    !params.signal?.aborted
  ) {
    body = stripThinkingFields(baseBody);
    resetStreamState();
    res = await runResponsesRequest();
    if (res.ok && (streamText.trim() || streamToolMap.size > 0)) {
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
        msg: `Empty Responses SSE from ${params.providerId}/${params.model}${incompleteReason ? ` (${incompleteReason})` : ""}`,
        data: {
          provider: params.providerId,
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
        if (typeof part?.text === "string") text += part.text;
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
      msg: `Empty Responses JSON from ${params.providerId}/${params.model}`,
      data: {
        provider: params.providerId,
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
  onToolCallDelta?: (toolName: string, partialArgsJson: string, index: number) => void;
  onToolCallReady?: (toolCall: ToolCall, index: number) => void;
}): Promise<ModelResponse> {
  const apiMessages = formatAnthropicMessages(params.messages);
  const cacheKey = thinkingCacheKey(params.providerId, params.baseUrl, params.model);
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
  let streamError: string | null = null;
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
      streamError = null;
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
      streamError = null;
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
    const msg = String(errObj?.message || `HTTP ${status}`);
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
        providerId: params.providerId,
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

  let body = applyPatch(false, wantThoughtHeartbeat);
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
      if (wantThoughtHeartbeat) {
        body = applyPatch(false, false);
        streamText = "";
        streamToolCalls.length = 0;
        streamUsage = undefined;
        notifiedToolStart = false;
        res = await fetchSseOrJsonWithRetry({
          url,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: params.signal,
          firstByteTimeoutMs: params.firstByteTimeoutMs,
          onFirstByteRetry: params.onFirstByteRetry,
          onSseEvent: onGeminiSse,
        });
        if (res.ok) {
          unsupportedIncludeThoughtsCache.add(cacheKey);
        }
      }
      if (!res.ok && params.thinkingLevel === "minimal") {
        body = applyPatch(true, false);
        streamText = "";
        streamToolCalls.length = 0;
        streamUsage = undefined;
        notifiedToolStart = false;
        res = await fetchSseOrJsonWithRetry({
          url,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: params.signal,
          firstByteTimeoutMs: params.firstByteTimeoutMs,
          onFirstByteRetry: params.onFirstByteRetry,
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
            firstByteTimeoutMs: params.firstByteTimeoutMs,
            onFirstByteRetry: params.onFirstByteRetry,
            onSseEvent: onGeminiSse,
          });
        }
      }
    }
  }

  const { ok, status, data, streamed } = res;
  if (!ok) {
    const errObj = data.error as Record<string, unknown> | undefined;
    const msg = String(errObj?.message || `HTTP ${status}`);
    throw new Error(formatFriendlyHttpError(status, msg));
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
  const effectiveProtocol = resolveEffectiveProtocol(params.preset, params.creds);
  const useOAuth = isProviderUsingOAuth(params.preset, params.creds);
  const baseUrl = resolveEffectiveBaseUrl(params.preset, params.creds);
  const planHeaders = resolveEffectivePlanHeaders(params.preset, params.creds);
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

  const isLocal = !useOAuth && isLocalModelEndpoint({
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

  const executeOnce = async (forceRefreshOAuth: boolean): Promise<ModelResponse> => {
    let runtimeBaseUrl = baseUrl;
    let runtimeApiKey = params.creds.apiKey;
    let runtimeHeaders: Record<string, string> = { ...planHeaders };

    if (useOAuth) {
      const oauth = await resolveOAuthRequestAuth(params.preset.id as OAuthProviderId, {
        forceRefresh: forceRefreshOAuth,
      });
      runtimeBaseUrl = oauth.baseUrl;
      runtimeApiKey = oauth.bearerToken;
      runtimeHeaders = { ...runtimeHeaders, ...oauth.extraHeaders };
    }

    if (effectiveProtocol === "anthropic") {
      return callAnthropic({
        providerId: params.preset.id,
        baseUrl: runtimeBaseUrl,
        apiKey: runtimeApiKey,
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
        onToolCallDelta: params.onToolCallDelta,
        onToolCallReady: params.onToolCallReady,
      });
    }
    if (effectiveProtocol === "gemini") {
      return callGemini({
        providerId: params.preset.id,
        baseUrl: runtimeBaseUrl,
        apiKey: runtimeApiKey,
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
    }
    if (effectiveProtocol === "openai-responses") {
      return callOpenAIResponses({
        providerId: params.preset.id,
        baseUrl: runtimeBaseUrl,
        apiKey: runtimeApiKey,
        extraHeaders: runtimeHeaders,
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
        onToolCallDelta: params.onToolCallDelta,
        onToolCallReady: params.onToolCallReady,
      });
    }
    return callOpenAI({
      providerId: params.preset.id,
      baseUrl: runtimeBaseUrl,
      apiKey: runtimeApiKey,
      extraHeaders: runtimeHeaders,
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
      onToolCallDelta: params.onToolCallDelta,
      onToolCallReady: params.onToolCallReady,
    });
  };

  let res: ModelResponse;
  try {
    res = await executeOnce(false);
  } catch (err) {
    const rawMsg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
    const isAuthErr =
      rawMsg.includes("401") ||
      rawMsg.includes("unauthorized") ||
      rawMsg.includes("token expired") ||
      rawMsg.includes("invalid_token") ||
      rawMsg.includes("凭据无效") ||
      rawMsg.includes("登录已过期");
    if (useOAuth && isAuthErr && !params.signal?.aborted) {
      res = await executeOnce(true);
    } else {
      throw err;
    }
  }

  if (isLocal && res.usage) {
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
 * Fetches available models for a provider:
 *  - For `openrouter`, or any non-custom provider without an API key yet, syncs from OpenRouter's
 *    public real-time `/api/v1/models` registry (zero auth required, real vision/tools/timestamps).
 *  - When an API key IS configured on a direct provider (`openai`, `anthropic`, `gemini`, `deepseek`,
 *    etc.), fetches that provider's official `/models` endpoint AND enriches entries with live
 *    OpenRouter capability metadata so direct API compatibility and vision accuracy are both 100%.
 */
export async function fetchProviderModels(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  signal?: AbortSignal,
  opts?: { forceOpenRouter?: boolean },
): Promise<ModelCatalogEntry[]> {
  let baseUrl = resolveEffectiveBaseUrl(preset, creds);
  let apiKey = creds.apiKey.trim();
  let extraHeaders: Record<string, string> = resolveEffectivePlanHeaders(preset, creds);
  const useOAuth = isProviderUsingOAuth(preset, creds);
  const authed = hasCredentialsAuth(preset, creds);

  // ChatGPT OAuth (`openai-responses`): query live Codex subscription models endpoint first,
  // retrying once on 401 refresh, and falling back cleanly to OpenRouter + built-in catalog.
  if (useOAuth && preset.id === "openai") {
    try {
      const fetchCodexModels = async (forceRefresh: boolean) => {
        const oauth = await resolveOAuthRequestAuth("openai", { forceRefresh });
        return fetch(
          `${OPENAI_CODEX_MODELS_URL}?client_version=${encodeURIComponent(OPENAI_CODEX_CLIENT_VERSION)}`,
          {
            method: "GET",
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${oauth.bearerToken}`,
              ...oauth.extraHeaders,
            },
            signal,
          },
        );
      };
      let codexResp = await fetchCodexModels(false);
      if (codexResp.status === 401) {
        codexResp = await fetchCodexModels(true);
      }
      if (codexResp.ok) {
        const raw = (await codexResp.json().catch(() => ({}))) as {
          models?: Array<{
            slug?: string;
            id?: string;
            display_name?: string;
            visibility?: string;
            supported_in_api?: boolean;
            input_modalities?: string[];
          }>;
        };
        const codexList: ModelCatalogEntry[] = [];
        for (const item of raw.models ?? []) {
          const id = String(item?.slug ?? item?.id ?? "").trim();
          if (!id || isExcludedCatalogModel(id)) continue;
          if (item.visibility === "hide" || item.supported_in_api === false) continue;
          const entry = inferModelCapabilities(preset.id, id);
          if (typeof item.display_name === "string" && item.display_name.trim() && item.display_name.trim() !== id) {
            entry.label = item.display_name.trim();
          }
          if (Array.isArray(item.input_modalities) && item.input_modalities.length > 0) {
            entry.capabilities.vision = item.input_modalities.includes("image");
          }
          codexList.push(entry);
        }
        if (codexList.length > 0) {
          setFetchedProviderModels(preset.id, codexList);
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

  // Gateways & Coding plans that publish a public unauthenticated `/models` catalog can fetch
  // their exact real plan models even before an API key is pasted.
  const hasPublicModelsEndpoint =
    preset.id === "opencode" ||
    preset.id === "kilo" ||
    preset.id === "synthetic" ||
    preset.id === "nanogpt" ||
    preset.id === "chutes" ||
    preset.id === "ollama_cloud" ||
    preset.id === "requesty" ||
    preset.id === "vercel_ai" ||
    (preset.id === "qwen" && (creds.planId === "coding_cn" || creds.planId === "coding_intl"));

  // OpenRouter itself OR any built-in provider without auth yet (and without a public `/models` endpoint):
  // sync directly from OpenRouter's public live registry.
  if (
    preset.id === "openrouter" ||
    (!authed && !hasPublicModelsEndpoint && preset.id !== "custom" && preset.protocol !== "jev")
  ) {
    const synced = await syncOpenRouterCatalog({
      force: opts?.forceOpenRouter ?? true,
      signal,
    });
    const list = synced.byProvider[preset.id] ?? preset.catalogModels;
    if (preset.id === "openrouter" && list.length > 0) {
      setFetchedProviderModels(preset.id, list);
    }
    return list;
  }

  if (useOAuth) {
    const oauth = await resolveOAuthRequestAuth(preset.id as OAuthProviderId);
    baseUrl = oauth.baseUrl;
    apiKey = oauth.bearerToken;
    extraHeaders = { ...extraHeaders, ...oauth.extraHeaders };
  }

  // Warm OpenRouter metadata in parallel (best-effort, non-blocking) so direct `/models` entries
  // immediately receive real vision/tools/timestamp metadata.
  void syncOpenRouterCatalog({ force: Boolean(opts?.forceOpenRouter) }).catch(() => undefined);

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), 15_000);

  try {
    if (preset.protocol === "jev") {
      try {
        const resp = await fetch(`${baseUrl}/models`, {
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
            setFetchedProviderModels(preset.id, list);
            return list;
          }
        }
      } catch {
        // Fall through to built-in Jev catalog when remote `/models` listing is unavailable.
      }
      return preset.catalogModels;
    }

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
        if (!id || isExcludedCatalogModel(id)) continue;
        const entry = inferModelCapabilities(preset.id, id, undefined, item.created_at);
        list.push(entry);
      }
      setFetchedProviderModels(preset.id, list);
      return list;
    }

    // OpenAI & OpenAI-compatible (including Copilot, OpenCode, Coding/Token Plans)
    const doFetchOpenAiModels = async (token: string, urlBase: string, hdrs: Record<string, string>) => {
      const reqHeaders: Record<string, string> = { ...hdrs };
      if (token) reqHeaders.Authorization = `Bearer ${token}`;
      return fetch(`${urlBase}/models`, {
        method: "GET",
        headers: reqHeaders,
        signal: ctrl.signal,
      });
    };
    let resp = await doFetchOpenAiModels(apiKey, baseUrl, extraHeaders);
    if (resp.status === 401 && useOAuth) {
      const refreshed = await resolveOAuthRequestAuth(preset.id as OAuthProviderId, {
        forceRefresh: true,
      });
      baseUrl = refreshed.baseUrl;
      apiKey = refreshed.bearerToken;
      extraHeaders = { ...extraHeaders, ...refreshed.extraHeaders };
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
      if (typeof item.display_name === "string" && item.display_name.trim() && item.display_name.trim() !== id) {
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
