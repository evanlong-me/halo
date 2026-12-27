import { haloFetch } from "../auth/network";
import { resolveEffectiveBaseUrl, type ProviderCredentials, type ProviderPreset, type ThinkingLevel } from "../providers";
import {
  extractApiErrorMessage,
  formatFriendlyError,
  formatFriendlyHttpError,
  hasEmbeddedApiError,
  isNonRetryableQuotaError,
  RETRYABLE_HTTP_STATUSES,
} from "./errors";
import { parseJsonObjectSafe, readResponseStreamOrText, sleepAbortable } from "./sse";

export const DEFAULT_REQUEST_TIMEOUT_MS = 90_000;
export const MAX_TRANSIENT_RETRIES = 2;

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

export interface TransportResponse {
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
  streamed: boolean;
  contentType?: string;
  rawPreview?: string;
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
