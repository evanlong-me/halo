/**
 * Unified outbound HTTP transport for Halo supporting macOS System Proxy, Direct, and Custom
 * HTTP/HTTPS/SOCKS5 proxies with zero-buffering real-time SSE streaming via native `NSURLSession`.
 */

import { Native, type NetworkProxyConfig, type SystemProxyInfo } from "../../native";
import { DEFAULT_NETWORK_CONFIG, settings } from "../providers";

export interface ParsedProxyInfo {
  ok: boolean;
  normalized?: string;
  scheme?: "http" | "https" | "socks5";
  host?: string;
  port?: number;
  error?: string;
}

export function validateProxyUrl(raw: string): ParsedProxyInfo {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请填写代理地址（例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891）" };
  }
  const withScheme = trimmed.includes("://") ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: "代理地址格式有误，请使用 协议://主机:端口 格式" };
  }
  const proto = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (proto !== "http" && proto !== "https" && proto !== "socks5" && proto !== "socks5h" && proto !== "socks") {
    return { ok: false, error: "仅支持 http://、https:// 或 socks5:// 代理协议" };
  }
  if (!parsed.hostname) {
    return { ok: false, error: "代理地址缺少主机名或 IP" };
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: "代理地址缺少有效端口号（1-65535）" };
  }
  const scheme: "http" | "https" | "socks5" =
    proto === "https" ? "https" : proto.startsWith("socks") ? "socks5" : "http";
  return {
    ok: true,
    normalized: withScheme,
    scheme,
    host: parsed.hostname,
    port,
  };
}

export function shouldBypassProxy(targetUrl: string, noProxyRaw: string): boolean {
  let host = "";
  try {
    host = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!host) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
    return true;
  }
  const entries = noProxyRaw
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const rule of entries) {
    if (rule === "*") return true;
    const clean = rule.replace(/^\*\./, ".");
    if (clean.startsWith(".")) {
      const bare = clean.slice(1);
      if (host === bare || host.endsWith(clean)) return true;
    } else if (host === clean || host.endsWith(`.${clean}`)) {
      return true;
    }
  }
  return false;
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function normalizeBodyToBase64(body: RequestInit["body"]): Promise<string> {
  if (body == null) return "";
  if (typeof body === "string") {
    return encodeBytesToBase64(new TextEncoder().encode(body));
  }
  if (body instanceof Uint8Array) {
    return encodeBytesToBase64(body);
  }
  if (body instanceof ArrayBuffer) {
    return encodeBytesToBase64(new Uint8Array(body));
  }
  if (ArrayBuffer.isView(body)) {
    return encodeBytesToBase64(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
  }
  if (body instanceof URLSearchParams) {
    return encodeBytesToBase64(new TextEncoder().encode(body.toString()));
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    const ab = await body.arrayBuffer();
    return encodeBytesToBase64(new Uint8Array(ab));
  }
  return encodeBytesToBase64(new TextEncoder().encode(String(body)));
}

function normalizeHeadersToRecord(headers?: RequestInit["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      out[k] = v;
    }
    return out;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

async function fetchViaNativeBridge(
  url: string,
  init: RequestInit | undefined,
  netCfg: NetworkProxyConfig,
): Promise<Response> {
  const signal = init?.signal;
  if (signal?.aborted) {
    const err = new Error(typeof signal.reason === "string" ? signal.reason : "Aborted");
    err.name = "AbortError";
    throw err;
  }

  const headersObj = normalizeHeadersToRecord(init?.headers);
  const bodyBase64 = await normalizeBodyToBase64(init?.body);
  if (init?.body instanceof URLSearchParams && !headersObj["Content-Type"] && !headersObj["content-type"]) {
    headersObj["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8";
  }

  const startRes = await Native.httpRequestStart({
    url,
    method: init?.method || "GET",
    headers: headersObj,
    bodyBase64,
    timeoutMs: 180_000,
    proxyMode: netCfg.mode,
    proxyUrl: netCfg.proxyUrl,
    noProxy: netCfg.noProxy,
  });
  if (!startRes.ok || typeof startRes.requestId !== "number") {
    throw new TypeError(startRes.error || "Network request failed");
  }
  const reqId = startRes.requestId;

  let aborted = false;
  const onAbort = () => {
    aborted = true;
    void Native.httpRequestAbort(reqId).catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  let status = 200;
  let respHeaders: Record<string, string> = {};
  let initialChunk: Uint8Array | null = null;
  let alreadyDone = false;

  // Phase 1: Wait until HTTP response headers arrive (or connection fails/aborts)
  try {
    while (true) {
      if (aborted || signal?.aborted) {
        const err = new Error(typeof signal?.reason === "string" ? signal.reason : "Aborted");
        err.name = "AbortError";
        throw err;
      }
      const poll = await Native.httpRequestPoll(reqId, 350);
      if (poll.error && !poll.ready) {
        if (aborted || signal?.aborted || poll.error === "Aborted") {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        throw new TypeError(`Network request failed: ${poll.error}`);
      }
      if (poll.chunkBase64) {
        const decoded = decodeBase64ToBytes(poll.chunkBase64);
        if (decoded.byteLength > 0) {
          if (!initialChunk) {
            initialChunk = decoded;
          } else {
            const prevChunk: Uint8Array = initialChunk;
            const merged = new Uint8Array(prevChunk.byteLength + decoded.byteLength);
            merged.set(prevChunk, 0);
            merged.set(decoded, prevChunk.byteLength);
            initialChunk = merged;
          }
        }
      }
      if (poll.ready || poll.done) {
        status = typeof poll.status === "number" && poll.status > 0 ? poll.status : 200;
        respHeaders = poll.headers ?? {};
        alreadyDone = Boolean(poll.done);
        if (poll.done && poll.error && !poll.ready) {
          throw new TypeError(`Network request failed: ${poll.error}`);
        }
        break;
      }
    }
  } catch (err) {
    signal?.removeEventListener("abort", onAbort);
    void Native.httpRequestAbort(reqId).catch(() => undefined);
    throw err;
  }

  // Phase 2: Stream body chunks in real time (supports SSE `body.getReader()`, `.text()`, `.json()`)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (initialChunk && initialChunk.byteLength > 0) {
        controller.enqueue(initialChunk);
        initialChunk = null;
      }
      if (alreadyDone) {
        signal?.removeEventListener("abort", onAbort);
        controller.close();
      }
    },
    async pull(controller) {
      if (alreadyDone) {
        signal?.removeEventListener("abort", onAbort);
        controller.close();
        return;
      }
      while (true) {
        if (aborted || signal?.aborted) {
          signal?.removeEventListener("abort", onAbort);
          const err = new Error("Aborted");
          err.name = "AbortError";
          controller.error(err);
          return;
        }
        try {
          const poll = await Native.httpRequestPoll(reqId, 350);
          if (poll.chunkBase64) {
            const decoded = decodeBase64ToBytes(poll.chunkBase64);
            if (decoded.byteLength > 0) {
              controller.enqueue(decoded);
              if (poll.done) {
                alreadyDone = true;
                signal?.removeEventListener("abort", onAbort);
                controller.close();
              }
              return;
            }
          }
          if (poll.done) {
            alreadyDone = true;
            signal?.removeEventListener("abort", onAbort);
            if (poll.error && poll.error !== "Aborted") {
              controller.error(new TypeError(`Network request failed: ${poll.error}`));
            } else {
              controller.close();
            }
            return;
          }
        } catch (err) {
          alreadyDone = true;
          signal?.removeEventListener("abort", onAbort);
          controller.error(err);
          return;
        }
      }
    },
    cancel() {
      alreadyDone = true;
      signal?.removeEventListener("abort", onAbort);
      void Native.httpRequestAbort(reqId).catch(() => undefined);
    },
  });

  // Status 204/304 cannot carry a body in standard Response constructor
  const body = status === 204 || status === 205 || status === 304 ? null : stream;
  return new Response(body, { status, headers: respHeaders });
}

/**
 * Halo's unified proxy-aware `fetch`.
 * - `mode === "system"`: delegates directly to runtime `fetch` (zero overhead, uses macOS System Proxy).
 * - `mode === "direct"` or `mode === "custom"`: routes through native `NSURLSession` with explicit
 *   `connectionProxyDictionary` and zero-buffering real-time chunk streaming, while bypassing local hosts.
 */
export async function haloFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;

  const netCfg = settings().network ?? DEFAULT_NETWORK_CONFIG;
  if (netCfg.mode === "system") {
    return fetch(input, init);
  }
  if (!/^https?:\/\//i.test(url)) {
    return fetch(input, init);
  }
  if (shouldBypassProxy(url, netCfg.noProxy)) {
    return fetch(input, init);
  }
  if (netCfg.mode === "custom") {
    const check = validateProxyUrl(netCfg.proxyUrl);
    if (!check.ok) {
      throw new Error(check.error || "自定义代理配置无效");
    }
  }
  return fetchViaNativeBridge(url, init, netCfg);
}

export async function inspectSystemProxy(): Promise<SystemProxyInfo | null> {
  try {
    return await Native.getSystemProxy();
  } catch {
    return null;
  }
}

export async function testNetworkConnectivity(
  overrideCfg?: NetworkProxyConfig,
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const cfg = overrideCfg ?? settings().network ?? DEFAULT_NETWORK_CONFIG;
  if (cfg.mode === "custom") {
    const check = validateProxyUrl(cfg.proxyUrl);
    if (!check.ok) {
      return { ok: false, latencyMs: 0, message: check.error || "自定义代理地址无效" };
    }
  }
  const probeTargets = [
    "https://halo.evanlong.me/updates/latest.json",
    "https://api.openai.com",
    "https://openrouter.ai",
  ];
  const modeLabel =
    cfg.mode === "direct"
      ? "直连"
      : cfg.mode === "custom"
        ? `自定义代理 (${cfg.proxyUrl})`
        : "跟随系统";

  const startedAt = Date.now();
  let lastErr = "";
  for (const target of probeTargets) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort("timeout"), 8_000);
    try {
      const resp =
        cfg.mode === "system"
          ? await fetch(target, { method: "HEAD", signal: ctrl.signal })
          : await fetchViaNativeBridge(target, { method: "HEAD", signal: ctrl.signal }, cfg);
      clearTimeout(timer);
      const latencyMs = Math.max(1, Date.now() - startedAt);
      // Any HTTP response (including 401/403/404 from API gateway) proves full TCP+TLS+Proxy reachability
      return {
        ok: true,
        latencyMs,
        message: `${modeLabel}连接正常 · ${latencyMs}ms (HTTP ${resp.status})`,
      };
    } catch (err) {
      clearTimeout(timer);
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  const latencyMs = Math.max(1, Date.now() - startedAt);
  return {
    ok: false,
    latencyMs,
    message: `${modeLabel}连接失败：${lastErr.slice(0, 100) || "网络不可达"}`,
  };
}
