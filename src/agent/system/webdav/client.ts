import { L } from "../../../i18n";
import { haloFetch } from "../../../llm/auth/network";
import type { WebDavSyncConfig } from "../../../llm/providers";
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
    return { ok: false, error: L("请填写 WebDAV 服务器地址", "Enter a WebDAV server URL") };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      error: L(
        "WebDAV 地址格式无效，需以 http:// 或 https:// 开头",
        "Invalid WebDAV URL — must start with http:// or https://",
      ),
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: L(
        "WebDAV 仅支持 http:// 或 https:// 协议",
        "WebDAV only supports http:// or https:// URLs",
      ),
    };
  }
  if (!cfg.username.trim()) {
    return { ok: false, error: L("请填写 WebDAV 用户名", "Enter a WebDAV username") };
  }
  if (!password) {
    return {
      ok: false,
      error: L(
        "请填写 WebDAV 密码（坚果云请使用应用密码）",
        "Enter a WebDAV password (use an app password for Nutstore)",
      ),
    };
  }
  return { ok: true };
}

export function resolveWebDavPaths(serverUrl: string, remotePath: string): ResolvedWebDavPaths {
  const serverRootUrl = serverUrl.trim().replace(/\/+$/, "");
  const trimmed = (remotePath ?? "").trim();
  const rawPath = trimmed ? trimmed : DEFAULT_REMOTE_DIR;
  const normalized = (rawPath.startsWith("/") ? rawPath : `/${rawPath}`).replace(/\/+/g, "/");
  const isRoot = normalized === "/";
  const clean = isRoot ? "/" : normalized.replace(/\/+$/, "");

  let dirPath: string;
  let filePath: string;
  if (!isRoot && clean.toLowerCase().endsWith(".json")) {
    filePath = clean;
    const slashIdx = clean.lastIndexOf("/");
    dirPath = slashIdx > 0 ? clean.slice(0, slashIdx) : "/";
  } else if (isRoot) {
    dirPath = "/";
    filePath = `/${DEFAULT_REMOTE_FILENAME}`;
  } else {
    dirPath = clean;
    filePath = `${clean}/${DEFAULT_REMOTE_FILENAME}`;
  }

  const dirSegments = dirPath === "/" ? [] : dirPath.split("/").filter(Boolean);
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
    dirPath,
    filePath,
    dirSegments,
    dirUrls,
    fileUrl,
  };
}

export async function defaultWebDavTransport(req: WebDavHttpRequest): Promise<WebDavHttpResponse> {
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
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
    return L(
      "认证失败：请检查用户名与密码（坚果云请使用应用密码）",
      "Authentication failed — check username and password",
    );
  }
  if (status === 404) {
    return L(
      `${context}：远端路径不存在 (HTTP 404)`,
      `${context}: remote path not found (HTTP 404)`,
    );
  }
  if (status === 409) {
    return L(
      `${context}：远端目录层级不存在或冲突 (HTTP 409)`,
      `${context}: parent directory missing or conflict (HTTP 409)`,
    );
  }
  if (status === 423) {
    return L(
      `${context}：远端文件已被锁定 (HTTP 423)`,
      `${context}: remote file is locked (HTTP 423)`,
    );
  }
  return L(`${context}失败 (HTTP ${status})`, `${context} failed (HTTP ${status})`);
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
    throw new Error(describeHttpError(res.status, L("创建远端目录", "Create remote directory")));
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
      message: validation.error || L("WebDAV 配置不完整", "WebDAV configuration incomplete"),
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
        message: L(
          "认证失败：请检查用户名与密码（坚果云请使用应用密码）",
          "Authentication failed — check username and password",
        ),
      };
    }
    if (!(res.status >= 200 && res.status < 300) && res.status !== 207) {
      return {
        ok: false,
        latencyMs,
        remoteExists: false,
        message: describeHttpError(res.status, L("连接 WebDAV", "Connect WebDAV")),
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
        ? L(
            `连接成功 · ${latencyMs}ms（已检测到云端配置）`,
            `Connected · ${latencyMs}ms (remote backup found)`,
          )
        : L(
            `连接成功 · ${latencyMs}ms（云端暂无备份）`,
            `Connected · ${latencyMs}ms (no remote backup yet)`,
          ),
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      latencyMs,
      remoteExists: false,
      message: L(`连接失败：${msg.slice(0, 120)}`, `Connection failed: ${msg.slice(0, 120)}`),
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
    throw new Error(describeHttpError(res.status, L("上传配置", "Upload config")));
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
    throw new Error(describeHttpError(res.status, L("下载配置", "Download config")));
  }
  return {
    found: true,
    text: res.body,
    etag: res.headers["etag"] || undefined,
    lastModified: res.headers["last-modified"] || undefined,
  };
}
