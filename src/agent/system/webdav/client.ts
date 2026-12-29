import { isAvailable as desktopAvailable } from "nsh/desktop";
import { haloFetch } from "../../../llm/auth/network";
import { DEFAULT_NETWORK_CONFIG, settings, type WebDavSyncConfig } from "../../../llm/providers";
import { Native } from "../../../native";
import type { WebDavHttpRequest, WebDavHttpResponse, WebDavTestResult, WebDavTransport } from "./types";

const DEFAULT_REMOTE_DIR = "/Halo";
const DEFAULT_REMOTE_FILENAME = "halo-config.json";
const DEFAULT_TIMEOUT_MS = 20_000;

export interface ResolvedWebDavPaths {
  serverRootUrl: string;
  dirPath: string;
  filePath: string;
  dirSegments: string[];
  dirUrls: string[];
  fileUrl: string;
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
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function encodeSegment(segment: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(segment));
  } catch {
    return encodeURIComponent(segment);
  }
}

export function encodeBasicAuthHeader(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  return `Basic ${encodeBytesToBase64(bytes)}`;
}

export function validateWebDavConfig(
  cfg: Pick<WebDavSyncConfig, "serverUrl" | "username" | "remotePath">,
  password: string,
): { ok: boolean; error?: string } {
  const rawUrl = cfg.serverUrl.trim();
  if (!rawUrl) {
    return { ok: false, error: "请填写 WebDAV 服务器地址" };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "WebDAV 地址格式无效，需以 http:// 或 https:// 开头" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "WebDAV 仅支持 http:// 或 https:// 协议" };
  }
  if (!cfg.username.trim()) {
    return { ok: false, error: "请填写 WebDAV 用户名" };
  }
  if (!password) {
    return { ok: false, error: "请填写 WebDAV 密码（坚果云请使用应用密码）" };
  }
  return { ok: true };
}

export function resolveWebDavPaths(serverUrl: string, remotePath: string): ResolvedWebDavPaths {
  const serverRootUrl = serverUrl.trim().replace(/\/+$/, "");
  const rawPath = (remotePath || DEFAULT_REMOTE_DIR).trim();
  const normalized = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  const clean = normalized.replace(/\/+/g, "/").replace(/\/+$/, "") || DEFAULT_REMOTE_DIR;

  let dirPath: string;
  let filePath: string;
  if (clean.toLowerCase().endsWith(".json")) {
    filePath = clean;
    const slashIdx = clean.lastIndexOf("/");
    dirPath = slashIdx > 0 ? clean.slice(0, slashIdx) : "";
  } else {
    dirPath = clean;
    filePath = `${clean}/${DEFAULT_REMOTE_FILENAME}`;
  }

  const dirSegments = dirPath.split("/").filter(Boolean);
  const fileSegments = filePath.split("/").filter(Boolean);

  const dirUrls: string[] = [];
  let accum = serverRootUrl;
  for (const seg of dirSegments) {
    accum = `${accum}/${encodeSegment(seg)}`;
    dirUrls.push(`${accum}/`);
  }

  const fileUrl = `${serverRootUrl}/${fileSegments.map(encodeSegment).join("/")}`;
  return {
    serverRootUrl: `${serverRootUrl}/`,
    dirPath: dirPath || "/",
    filePath,
    dirSegments,
    dirUrls,
    fileUrl,
  };
}

function normalizeHeaders(headers?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = v;
  }
  return out;
}

function mergeBytes(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

export async function defaultWebDavTransport(req: WebDavHttpRequest): Promise<WebDavHttpResponse> {
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const netCfg = settings().network ?? DEFAULT_NETWORK_CONFIG;

  if (desktopAvailable && typeof Native.httpRequestStart === "function") {
    const bodyBase64 =
      req.body !== undefined ? encodeBytesToBase64(new TextEncoder().encode(req.body)) : "";
    const startRes = await Native.httpRequestStart({
      url: req.url,
      method: req.method,
      headers: req.headers ?? {},
      bodyBase64,
      timeoutMs,
      proxyMode: netCfg.mode,
      proxyUrl: netCfg.proxyUrl,
      noProxy: netCfg.noProxy,
    });
    if (!startRes.ok || typeof startRes.requestId !== "number") {
      throw new Error(startRes.error || "网络请求启动失败");
    }

    const reqId = startRes.requestId;
    const deadline = Date.now() + timeoutMs;
    const chunks: Uint8Array[] = [];
    let status = 0;
    let headers: Record<string, string> = {};
    let ready = false;

    try {
      while (true) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error("请求超时，请检查服务器地址或网络代理");
        }
        const poll = await Native.httpRequestPoll(reqId, Math.min(350, remaining));
        if (poll.error && !poll.ready) {
          throw new Error(`网络错误：${poll.error}`);
        }
        if (typeof poll.status === "number" && poll.status > 0) {
          status = poll.status;
        }
        if (poll.headers) {
          headers = normalizeHeaders(poll.headers);
        }
        if (poll.ready) {
          ready = true;
        }
        if (poll.chunkBase64) {
          const decoded = decodeBase64ToBytes(poll.chunkBase64);
          if (decoded.byteLength > 0) chunks.push(decoded);
        }
        if (poll.done) {
          if (poll.error && !ready) {
            throw new Error(`网络错误：${poll.error}`);
          }
          break;
        }
      }
    } catch (err) {
      void Native.httpRequestAbort(reqId).catch(() => undefined);
      throw err;
    }

    const bodyText = new TextDecoder().decode(mergeBytes(chunks));
    return { status, headers, body: bodyText };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort("timeout"), timeoutMs);
  try {
    const resp = await haloFetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: ctrl.signal,
    });
    const body = req.method === "HEAD" ? "" : await resp.text();
    const hdrs: Record<string, string> = {};
    resp.headers.forEach((v, k) => {
      hdrs[k.toLowerCase()] = v;
    });
    return { status: resp.status, headers: hdrs, body };
  } finally {
    clearTimeout(timer);
  }
}

function buildAuthHeaders(username: string, password: string, extra?: Record<string, string>) {
  return {
    Authorization: encodeBasicAuthHeader(username, password),
    "User-Agent": "Halo-WebDAV/1.0",
    ...extra,
  };
}

function describeHttpError(status: number, context: string): string {
  if (status === 401 || status === 403) {
    return "认证失败：请检查用户名与密码（坚果云请使用应用密码）";
  }
  if (status === 404) {
    return `${context}：远端路径不存在 (HTTP 404)`;
  }
  if (status === 409) {
    return `${context}：远端目录层级不存在或冲突 (HTTP 409)`;
  }
  if (status === 423) {
    return `${context}：远端文件已被锁定 (HTTP 423)`;
  }
  return `${context}失败 (HTTP ${status})`;
}

export async function ensureWebDavDirectory(
  cfg: WebDavSyncConfig,
  password: string,
  transport: WebDavTransport = defaultWebDavTransport,
): Promise<ResolvedWebDavPaths> {
  const paths = resolveWebDavPaths(cfg.serverUrl, cfg.remotePath);
  for (const dirUrl of paths.dirUrls) {
    const res = await transport({
      url: dirUrl,
      method: "MKCOL",
      headers: buildAuthHeaders(cfg.username, password),
    });
    // 201 Created, 405 Method Not Allowed (already exists), 301/302 redirect, 200/204 OK
    if (
      res.status === 200 ||
      res.status === 201 ||
      res.status === 204 ||
      res.status === 301 ||
      res.status === 302 ||
      res.status === 405
    ) {
      continue;
    }
    throw new Error(describeHttpError(res.status, "创建远端目录"));
  }
  return paths;
}

export async function testWebDavConnection(
  cfg: WebDavSyncConfig,
  password: string,
  transport: WebDavTransport = defaultWebDavTransport,
): Promise<WebDavTestResult> {
  const validation = validateWebDavConfig(cfg, password);
  if (!validation.ok) {
    return {
      ok: false,
      latencyMs: 0,
      remoteExists: false,
      message: validation.error || "WebDAV 配置不完整",
    };
  }

  const paths = resolveWebDavPaths(cfg.serverUrl, cfg.remotePath);
  const startedAt = Date.now();
  try {
    let res = await transport({
      url: paths.serverRootUrl,
      method: "PROPFIND",
      headers: buildAuthHeaders(cfg.username, password, { Depth: "0" }),
    });
    if (res.status === 405 || res.status === 501) {
      res = await transport({
        url: paths.serverRootUrl,
        method: "OPTIONS",
        headers: buildAuthHeaders(cfg.username, password),
      });
    }
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        latencyMs,
        remoteExists: false,
        message: "认证失败：请检查用户名与密码（坚果云请使用应用密码）",
      };
    }
    if (!(res.status >= 200 && res.status < 300) && res.status !== 207) {
      return {
        ok: false,
        latencyMs,
        remoteExists: false,
        message: describeHttpError(res.status, "连接 WebDAV"),
      };
    }

    let remoteExists = false;
    let remoteLastModified: string | undefined;
    try {
      const probe = await transport({
        url: paths.fileUrl,
        method: "HEAD",
        headers: buildAuthHeaders(cfg.username, password),
      });
      if (probe.status === 200 || probe.status === 204 || probe.status === 207) {
        remoteExists = true;
        remoteLastModified = probe.headers["last-modified"] || undefined;
      }
    } catch {
      // Non-fatal: root connection already succeeded
    }

    return {
      ok: true,
      latencyMs,
      remoteExists,
      remoteLastModified,
      message: remoteExists
        ? `连接成功 · ${latencyMs}ms（已检测到云端配置）`
        : `连接成功 · ${latencyMs}ms（云端暂无备份）`,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      latencyMs,
      remoteExists: false,
      message: `连接失败：${msg.slice(0, 120)}`,
    };
  }
}

export async function webdavPutJson(
  cfg: WebDavSyncConfig,
  password: string,
  jsonText: string,
  transport: WebDavTransport = defaultWebDavTransport,
): Promise<{ fileUrl: string; etag?: string }> {
  const paths = await ensureWebDavDirectory(cfg, password, transport);
  const res = await transport({
    url: paths.fileUrl,
    method: "PUT",
    headers: buildAuthHeaders(cfg.username, password, {
      "Content-Type": "application/json; charset=utf-8",
    }),
    body: jsonText,
  });
  if (res.status !== 200 && res.status !== 201 && res.status !== 204) {
    throw new Error(describeHttpError(res.status, "上传配置"));
  }
  return { fileUrl: paths.fileUrl, etag: res.headers["etag"] || undefined };
}

export async function webdavGetJson(
  cfg: WebDavSyncConfig,
  password: string,
  transport: WebDavTransport = defaultWebDavTransport,
): Promise<{ found: false } | { found: true; text: string; etag?: string; lastModified?: string }> {
  const paths = resolveWebDavPaths(cfg.serverUrl, cfg.remotePath);
  const res = await transport({
    url: paths.fileUrl,
    method: "GET",
    headers: buildAuthHeaders(cfg.username, password, {
      "Cache-Control": "no-cache",
      Accept: "application/json, text/plain;q=0.9, */*;q=0.8",
    }),
  });
  if (res.status === 404) {
    return { found: false };
  }
  if (res.status !== 200) {
    throw new Error(describeHttpError(res.status, "下载配置"));
  }
  return {
    found: true,
    text: res.body,
    etag: res.headers["etag"] || undefined,
    lastModified: res.headers["last-modified"] || undefined,
  };
}
