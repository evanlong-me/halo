/**
 * Unified HTTP / SSE transport layer and API error translator for Halo's LLM clients.
 *
 * Key invariants:
 *  - NEVER calls both `resp.body.getReader()` and `resp.text()` on the same Response
 *    (in NSH/Web Fetch, calling `getReader()` immediately locks & consumes the body stream).
 *  - Dynamically sniffs the first non-whitespace chunk when reading a stream: if `Content-Type`
 *    is `text/event-stream` OR the payload begins with SSE framing (`event:` / `data:` / `:` /
 *    `id:` / `retry:`), streams SSE events live in real time even when a proxy or subscription
 *    endpoint (such as ChatGPT Codex Responses) omits or strips the `Content-Type` header.
 *  - Enforces adaptive first-byte TTFT watchdogs and bounded transient retries while never
 *    retrying hard billing/spending-cap exhaustion (`isNonRetryableQuotaError`).
 */

import { haloFetch } from "./network";
import type { ThinkingLevel } from "./providers";

export const DEFAULT_REQUEST_TIMEOUT_MS = 90_000;
export const MAX_TRANSIENT_RETRIES = 2;
export const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

const NON_RETRYABLE_QUOTA_RE =
  /(?:monthly spending cap|spend cap|insufficient[_\s-]?quota|exceeded your current quota|billing[_\s-]?hard[_\s-]?limit|credit balance is too low|out of credits|account is not active|payment required)/i;

const HTML_RESPONSE_RE = /^\s*<(?:!doctype\s+html|html|head|body)\b/i;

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

export function extractApiErrorMessage(data: Record<string, unknown>, status: number): string {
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
  if (msg && HTML_RESPONSE_RE.test(msg)) {
    return `HTTP ${status} (上游返回 HTML 错误页，可能是网关/代理拦截或服务暂不可用)`;
  }
  return msg || `HTTP ${status}`;
}

export function hasEmbeddedApiError(data: Record<string, unknown>): boolean {
  if (typeof data.error === "string" && data.error.trim().length > 0) return true;
  if (data.error && typeof data.error === "object" && !Array.isArray(data.error)) {
    return Object.keys(data.error as Record<string, unknown>).length > 0;
  }
  return false;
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
    lower.includes("unauthorized") ||
    lower.includes("invalid_token")
  ) {
    return "API 密钥或订阅登录已过期，请在 Agent 设置中检查或重新登录。";
  }
  if (
    lower.includes("not supported when using codex") ||
    (lower.includes("not supported") && lower.includes("chatgpt account")) ||
    (lower.includes("model") && lower.includes("not supported") && lower.includes("subscription"))
  ) {
    return "当前所选模型不被该订阅支持，请在 Agent 设置中刷新并切换可用模型。";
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
    lower.includes("tls") ||
    lower.includes("ssl") ||
    lower.includes("certificate") ||
    lower.includes("secure connection")
  ) {
    return "安全连接（TLS）失败，请检查网络或代理设置后重试。";
  }
  if (
    lower.includes("network request failed") ||
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("econnrefused") ||
    lower.includes("econnreset") ||
    lower.includes("enotfound") ||
    lower.includes("connection refused") ||
    lower.includes("socket") ||
    lower.includes("dns")
  ) {
    return "网络连接失败，请检查网络或代理设置。";
  }
  if (
    lower.includes("http 500") ||
    lower.includes("http 502") ||
    lower.includes("http 503") ||
    lower.includes("http 504") ||
    lower.includes("overloaded")
  ) {
    return "模型服务暂时繁忙，请稍后重试。";
  }
  return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;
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

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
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

export interface TransportResponse {
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
  streamed: boolean;
  contentType?: string;
  rawPreview?: string;
}

function parseJsonObjectSafe(rawText: string): Record<string, unknown> {
  if (!rawText) return {};
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Non-JSON payload
  }
  return {};
}

function looksLikeSseLead(sample: string): boolean {
  const trimmed = sample.replace(/^\uFEFF/, "").trimStart();
  if (!trimmed) return false;
  return /^(?:event:|data:|id:|retry:|:)/m.test(trimmed);
}

/**
 * Reads an HTTP 2xx `Response` body without EVER double-consuming the underlying `ReadableStream`.
 *
 * Strategy:
 *  - If `resp.body?.getReader` is present, reads strictly through the stream reader:
 *    - Immediately enters incremental SSE mode if `Content-Type` includes `text/event-stream`
 *      OR the first non-whitespace bytes match SSE framing (`event:`/`data:`/`:`).
 *    - Otherwise buffers as UTF-8 text and parses JSON (falling back to SSE if later framed).
 *  - Only calls `resp.text()` when `resp.body?.getReader` is absent (e.g. minimal mock Responses).
 */
export async function readResponseStreamOrText(params: {
  resp: Response;
  signal?: AbortSignal;
  onSseEvent?: (event: string | null, data: Record<string, unknown>) => void;
  onFirstEvent?: () => void;
}): Promise<{
  data: Record<string, unknown>;
  streamed: boolean;
  contentType: string;
  rawPreview?: string;
  deliveredAnyEvent: boolean;
}> {
  const { resp, signal, onSseEvent, onFirstEvent } = params;
  const contentType = (resp.headers?.get?.("content-type") ?? "").toLowerCase();
  let deliveredAnyEvent = false;

  const emitSse = (ev: { event: string | null; data: Record<string, unknown> }) => {
    if (!deliveredAnyEvent) {
      deliveredAnyEvent = true;
      onFirstEvent?.();
    }
    onSseEvent?.(ev.event, ev.data);
  };

  // Obtain reader ONLY when we intend to consume the response exclusively via reader.
  const reader = typeof resp.body?.getReader === "function" ? resp.body.getReader() : null;

  if (reader) {
    const decoder = new TextDecoder();
    const parser = new SseLineParser();
    let mode: "undecided" | "sse" | "text" =
      onSseEvent && contentType.includes("text/event-stream")
        ? "sse"
        : !onSseEvent || contentType.includes("application/json")
          ? "text"
          : "undecided";
    let bufferedText = "";
    let rawPreviewBuf = "";

    try {
      while (true) {
        if (signal?.aborted) {
          void reader.cancel().catch(() => undefined);
          throw new Error("Aborted");
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        const textChunk = decoder.decode(value, { stream: true });
        if (!deliveredAnyEvent && rawPreviewBuf.length < 240) {
          rawPreviewBuf += textChunk.slice(0, 240 - rawPreviewBuf.length);
        }

        if (mode === "undecided") {
          bufferedText += textChunk;
          const lead = bufferedText.replace(/^\uFEFF/, "").trimStart();
          if (!lead) continue;
          // Need enough characters to disambiguate SSE (`event:`/`data:`/`:`) vs JSON (`{`/`[`)
          if (looksLikeSseLead(lead)) {
            mode = "sse";
            for (const ev of parser.push(bufferedText)) {
              emitSse(ev);
            }
            bufferedText = "";
          } else if (lead[0] === "{" || lead[0] === "[" || lead.length >= 16) {
            mode = "text";
          }
          continue;
        }

        if (mode === "sse") {
          for (const ev of parser.push(textChunk)) {
            emitSse(ev);
          }
        } else {
          bufferedText += textChunk;
        }
      }

      const tail = decoder.decode(new Uint8Array(), { stream: false });
      if (tail) {
        if (!deliveredAnyEvent && rawPreviewBuf.length < 240) {
          rawPreviewBuf += tail.slice(0, 240 - rawPreviewBuf.length);
        }
        if (mode === "sse") {
          for (const ev of parser.push(tail)) {
            emitSse(ev);
          }
        } else {
          bufferedText += tail;
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore if already released/cancelled
      }
    }

    if (mode === "sse") {
      for (const ev of parser.flush()) {
        emitSse(ev);
      }
      return {
        data: {},
        streamed: true,
        contentType,
        rawPreview: deliveredAnyEvent ? undefined : rawPreviewBuf.trim().slice(0, 240),
        deliveredAnyEvent,
      };
    }

    // Mode stayed "undecided" (very short body) or "text": check if it's SSE before JSON fallback
    const fullText = bufferedText;
    const rawPreview = fullText.trim().slice(0, 240);
    if (onSseEvent && fullText.trim().length > 0 && looksLikeSseLead(fullText)) {
      for (const ev of parser.push(fullText)) {
        emitSse(ev);
      }
      for (const ev of parser.flush()) {
        emitSse(ev);
      }
      return {
        data: {},
        streamed: true,
        contentType,
        rawPreview: deliveredAnyEvent ? undefined : rawPreview,
        deliveredAnyEvent,
      };
    }

    return {
      data: parseJsonObjectSafe(fullText),
      streamed: false,
      contentType,
      rawPreview,
      deliveredAnyEvent,
    };
  }

  // Fallback path for mock Responses without `resp.body.getReader`
  const rawText = await resp.text().catch(() => "");
  const rawPreview = rawText.trim().slice(0, 240);
  const looksLikeSse =
    contentType.includes("text/event-stream") || looksLikeSseLead(rawText);
  if (onSseEvent && looksLikeSse && rawText.trim().length > 0) {
    const parser = new SseLineParser();
    for (const ev of parser.push(rawText)) {
      emitSse(ev);
    }
    for (const ev of parser.flush()) {
      emitSse(ev);
    }
    return {
      data: {},
      streamed: true,
      contentType,
      rawPreview: deliveredAnyEvent ? undefined : rawPreview,
      deliveredAnyEvent,
    };
  }

  return {
    data: parseJsonObjectSafe(rawText),
    streamed: false,
    contentType,
    rawPreview,
    deliveredAnyEvent,
  };
}

export async function fetchJsonWithRetry(params: {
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
    const onExternalAbort = () => reqCtrl.abort();
    params.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      reqCtrl.abort();
    }, timeoutMs);

    try {
      const resp = await haloFetch(params.url, {
        method: "POST",
        headers: params.headers,
        body: params.body,
        signal: reqCtrl.signal,
      });
      const contentType = (resp.headers?.get?.("content-type") ?? "").toLowerCase();
      const rawText = await resp.text().catch(() => "");
      const rawPreview = rawText.trim().slice(0, 240);
      let data = parseJsonObjectSafe(rawText);
      if (!resp.ok && Object.keys(data).length === 0 && rawText.trim()) {
        data = { message: rawText.trim().slice(0, 200) };
      }

      if (resp.ok) {
        return { ok: true, status: resp.status, data, contentType, rawPreview };
      }

      if (
        RETRYABLE_HTTP_STATUSES.has(resp.status) &&
        !isNonRetryableQuotaError(resp.status, data, rawText) &&
        attempt < MAX_TRANSIENT_RETRIES
      ) {
        const retryAfter = parseRetryAfterMs(resp.headers?.get?.("retry-after") ?? null);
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
      if (attempt < MAX_TRANSIENT_RETRIES) {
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

export async function fetchSseOrJsonWithRetry(params: {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  firstByteTimeoutMs?: number;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onSseEvent?: (event: string | null, data: Record<string, unknown>) => void;
}): Promise<TransportResponse> {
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
      const resp = await haloFetch(params.url, {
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
        const contentType = (resp.headers?.get?.("content-type") ?? "").toLowerCase();
        const rawText = await resp.text().catch(() => "");
        const rawPreview = rawText.trim().slice(0, 240);
        let data = parseJsonObjectSafe(rawText);
        if (Object.keys(data).length === 0 && rawText.trim()) {
          data = { message: rawText.trim().slice(0, 200) };
        }
        if (
          RETRYABLE_HTTP_STATUSES.has(resp.status) &&
          !isNonRetryableQuotaError(resp.status, data, rawText) &&
          attempt < MAX_TRANSIENT_RETRIES
        ) {
          const retryAfter = parseRetryAfterMs(resp.headers?.get?.("retry-after") ?? null);
          const backoffMs = retryAfter ?? (attempt === 0 ? 900 : 2_200);
          await sleepAbortable(backoffMs, params.signal);
          continue;
        }
        return {
          ok: false,
          status: resp.status,
          data,
          streamed: false,
          contentType,
          rawPreview,
        };
      }

      const bodyRes = await readResponseStreamOrText({
        resp,
        signal: params.signal,
        onSseEvent: params.onSseEvent,
        onFirstEvent: () => {
          deliveredAnyEvent = true;
          clearFirstByteTimer();
        },
      });
      clearFirstByteTimer();
      return {
        ok: true,
        status: resp.status,
        data: bodyRes.data,
        streamed: bodyRes.streamed,
        contentType: bodyRes.contentType,
        rawPreview: bodyRes.rawPreview,
      };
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
