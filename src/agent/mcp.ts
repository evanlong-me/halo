/**
 * Universal MCP (Model Context Protocol) Client for Halo.
 *
 * Supports BOTH:
 *  - `http`: Streamable HTTP / SSE remote MCP servers (e.g. Exa, Context7, Notion, Cloudflare)
 *  - `stdio`: Local command MCP servers (`npx`, `uvx`, `node`, `python3`, etc.) managed via Rust `mcp_stdio`
 *
 * Persists configs in both `Storage` and `~/.halo/mcp.json` (100% compatible with Claude Desktop / Cursor
 * `{ "mcpServers": { ... } }` JSON format), and supports one-click discovery/import from external tools.
 */

import { Storage, signal } from "nsh";
import type { ToolSpec } from "../llm/client";
import { haloFetch } from "../llm/network";
import { saveSettings, settings } from "../llm/providers";
import { Native, type ImportedMcpSource, type NativeMcpToolInfo } from "../native";
import { clearCursorActivity, CURSOR_PRIORITY, setCursorActivity } from "./cursor-status";

export type McpTransport = "http" | "stdio";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  enabled: boolean;
  /** Streamable HTTP / SSE URL when transport === "http" */
  url?: string;
  headers?: Record<string, string>;
  /** Command & args when transport === "stdio" */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  description?: string;
}

export interface McpServerRuntimeState {
  id: string;
  status: "idle" | "connecting" | "connected" | "error";
  tools: NativeMcpToolInfo[];
  serverName?: string;
  serverVersion?: string;
  error?: string;
  lastSyncedAt?: number;
}

export interface McpToolRoute {
  exposedName: string;
  serverId: string;
  serverName: string;
  toolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerPreset {
  id: string;
  name: string;
  badge: string;
  description: string;
  config: McpServerConfig;
}

export const MCP_SERVER_PRESETS: McpServerPreset[] = [
  {
    id: "exa",
    name: "Exa 搜索",
    badge: "免费",
    description: "联网搜索与网页正文读取。",
    config: {
      id: "exa",
      name: "Exa Search",
      transport: "http",
      enabled: true,
      url: "https://mcp.exa.ai/mcp",
      description: "联网搜索与网页正文读取",
    },
  },
  {
    id: "context7",
    name: "Context7 文档",
    badge: "免费",
    description: "查询常用工具与框架的最新文档。",
    config: {
      id: "context7",
      name: "Context7 Docs",
      transport: "http",
      enabled: true,
      url: "https://mcp.context7.com/mcp",
      description: "查询常用工具与框架的最新文档",
    },
  },
  {
    id: "filesystem",
    name: "本地文件",
    badge: "本机",
    description: "读取和整理桌面、文稿与下载目录中的文件。",
    config: {
      id: "filesystem",
      name: "Filesystem",
      transport: "stdio",
      enabled: true,
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Desktop", "~/Documents", "~/Downloads"],
      description: "读取和整理常用目录文件",
    },
  },
  {
    id: "fetch",
    name: "网页读取",
    badge: "本机",
    description: "提取网页正文内容便于总结。",
    config: {
      id: "fetch",
      name: "Fetch",
      transport: "stdio",
      enabled: true,
      command: "uvx",
      args: ["mcp-server-fetch"],
      description: "提取网页正文内容",
    },
  },
];

const STORAGE_KEY = "halo.mcp.servers.v1";
const HALO_MCP_JSON_PATH = "~/.halo/mcp.json";
const MAX_EXPOSED_MCP_TOOLS = 48;

export const mcpServers = signal<McpServerConfig[]>([]);
export const mcpRuntimeStates = signal<Record<string, McpServerRuntimeState>>({});
export const mcpLoaded = signal(false);
export const mcpExternalSources = signal<ImportedMcpSource[]>([]);

const httpSessionIds = new Map<string, string>();

function sanitizeToolSegment(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return clean || "tool";
}

export function buildMcpExposedToolName(serverId: string, toolName: string): string {
  return `mcp__${sanitizeToolSegment(serverId)}__${sanitizeToolSegment(toolName)}`.slice(0, 64);
}

function parseExternalServerEntry(
  id: string,
  raw: Record<string, unknown>,
): McpServerConfig | null {
  const cleanId = sanitizeToolSegment(id);
  const url =
    typeof raw.url === "string"
      ? raw.url.trim()
      : typeof raw.serverUrl === "string"
        ? raw.serverUrl.trim()
        : "";
  const command = typeof raw.command === "string" ? raw.command.trim() : "";

  if (url && /^https?:\/\//i.test(url)) {
    const headers: Record<string, string> = {};
    if (raw.headers && typeof raw.headers === "object") {
      for (const [k, v] of Object.entries(raw.headers as Record<string, unknown>)) {
        if (typeof v === "string") headers[k] = v;
      }
    }
    return {
      id: cleanId,
      name: id,
      transport: "http",
      enabled: raw.disabled !== true,
      url,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
    };
  }

  if (command) {
    const args = Array.isArray(raw.args) ? raw.args.map(String) : [];
    const env: Record<string, string> = {};
    if (raw.env && typeof raw.env === "object") {
      for (const [k, v] of Object.entries(raw.env as Record<string, unknown>)) {
        if (typeof v === "string") env[k] = v;
      }
    }
    return {
      id: cleanId,
      name: id,
      transport: "stdio",
      enabled: raw.disabled !== true,
      command,
      args,
      env: Object.keys(env).length > 0 ? env : undefined,
      cwd: typeof raw.cwd === "string" ? raw.cwd : undefined,
    };
  }

  return null;
}

function serializeToStandardMcpJson(list: McpServerConfig[]): string {
  const mcpServersObj: Record<string, Record<string, unknown>> = {};
  for (const srv of list) {
    if (srv.transport === "http" && srv.url) {
      mcpServersObj[srv.id] = {
        url: srv.url,
        ...(srv.headers && Object.keys(srv.headers).length > 0 ? { headers: srv.headers } : {}),
        ...(srv.enabled ? {} : { disabled: true }),
      };
    } else if (srv.transport === "stdio" && srv.command) {
      mcpServersObj[srv.id] = {
        command: srv.command,
        args: srv.args ?? [],
        ...(srv.env && Object.keys(srv.env).length > 0 ? { env: srv.env } : {}),
        ...(srv.cwd ? { cwd: srv.cwd } : {}),
        ...(srv.enabled ? {} : { disabled: true }),
      };
    }
  }
  return JSON.stringify({ mcpServers: mcpServersObj }, null, 2);
}

let lastSelfWrittenMcpJson = "";
let lastSelfWriteMcpAt = 0;

function mcpConfigFingerprint(srv: McpServerConfig): string {
  return JSON.stringify({
    id: srv.id,
    transport: srv.transport,
    enabled: srv.enabled,
    url: srv.url ?? "",
    headers: srv.headers ?? null,
    command: srv.command ?? "",
    args: srv.args ?? [],
    env: srv.env ?? null,
    cwd: srv.cwd ?? "",
  });
}

async function persistMcpServers(list: McpServerConfig[]): Promise<void> {
  mcpServers.set(list);
  try {
    await Storage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch (err) {
    console.warn("Failed to persist MCP servers to Storage:", err);
  }
  try {
    const serialized = serializeToStandardMcpJson(list);
    lastSelfWrittenMcpJson = serialized;
    lastSelfWriteMcpAt = Date.now();
    await Native.fsWriteText(HALO_MCP_JSON_PATH, serialized);
  } catch {
    // Non-fatal in headless test environments
  }
}

/**
 * Event-driven disk reconciler for `~/.halo/mcp.json`.
 * Triggered by macOS FSEvents when the file is edited externally; safely ignores Halo's own
 * recent writes and malformed/mid-edit JSON, and reconnects only changed enabled servers.
 */
export async function reloadMcpServersFromDisk(opts?: {
  autoSync?: boolean;
}): Promise<{ changed: boolean; added: number; updated: number; removed: number }> {
  try {
    const fileRes = await Native.fsReadText(HALO_MCP_JSON_PATH, 256 * 1024);
    if (!fileRes.ok || !fileRes.exists || !fileRes.content.trim()) {
      return { changed: false, added: 0, updated: 0, removed: 0 };
    }
    const rawText = fileRes.content.trim();
    if (
      lastSelfWrittenMcpJson &&
      rawText === lastSelfWrittenMcpJson.trim() &&
      Date.now() - lastSelfWriteMcpAt < 5_000
    ) {
      return { changed: false, added: 0, updated: 0, removed: 0 };
    }

    const parsedFile = JSON.parse(rawText) as {
      mcpServers?: Record<string, Record<string, unknown>>;
    };
    if (!parsedFile || typeof parsedFile !== "object" || !parsedFile.mcpServers || typeof parsedFile.mcpServers !== "object") {
      return { changed: false, added: 0, updated: 0, removed: 0 };
    }

    const prevList = mcpServers();
    const prevById = new Map(prevList.map((s) => [s.id, s]));
    const nextList: McpServerConfig[] = [];
    const seenIds = new Set<string>();
    const toSync: McpServerConfig[] = [];
    const toStopIds: string[] = [];

    let added = 0;
    let updated = 0;

    for (const [key, entry] of Object.entries(parsedFile.mcpServers)) {
      if (!entry || typeof entry !== "object") continue;
      const cfg = parseExternalServerEntry(key, entry);
      if (!cfg || seenIds.has(cfg.id)) continue;
      seenIds.add(cfg.id);

      const prev = prevById.get(cfg.id);
      const merged: McpServerConfig = prev
        ? {
            ...cfg,
            name: prev.name || cfg.name,
            description: prev.description,
          }
        : cfg;
      nextList.push(merged);

      if (!prev) {
        added += 1;
        if (merged.enabled) toSync.push(merged);
      } else if (mcpConfigFingerprint(prev) !== mcpConfigFingerprint(merged)) {
        updated += 1;
        if (prev.transport === "stdio") {
          toStopIds.push(prev.id);
        }
        if (merged.enabled) {
          toSync.push(merged);
        }
      }
    }

    let removed = 0;
    for (const prev of prevList) {
      if (!seenIds.has(prev.id)) {
        removed += 1;
        if (prev.transport === "stdio") {
          toStopIds.push(prev.id);
        }
      }
    }

    if (added === 0 && updated === 0 && removed === 0) {
      return { changed: false, added: 0, updated: 0, removed: 0 };
    }

    mcpServers.set(nextList);
    try {
      await Storage.setItem(STORAGE_KEY, JSON.stringify(nextList));
    } catch {
      // Non-fatal
    }

    // Stop stale stdio servers and clean up runtime states for removed/disabled entries
    for (const stopId of toStopIds) {
      void Native.mcpStdioStop(stopId).catch(() => undefined);
    }
    const nextRt = { ...mcpRuntimeStates() };
    for (const prev of prevList) {
      if (!seenIds.has(prev.id)) {
        delete nextRt[prev.id];
      }
    }
    for (const srv of nextList) {
      if (!srv.enabled && nextRt[srv.id]) {
        nextRt[srv.id] = { id: srv.id, status: "idle", tools: [], error: undefined };
      }
    }
    mcpRuntimeStates.set(nextRt);

    if (opts?.autoSync !== false && settings().mcpEnabled) {
      for (const srv of toSync) {
        void syncMcpServer(srv);
      }
    }

    return { changed: true, added, updated, removed };
  } catch {
    // Ignore malformed JSON while user is still editing `~/.halo/mcp.json`
    return { changed: false, added: 0, updated: 0, removed: 0 };
  }
}

export async function loadMcpServers(): Promise<void> {
  try {
    let loaded: McpServerConfig[] = [];
    const raw = await Storage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        loaded = parsed.filter(
          (s): s is McpServerConfig =>
            Boolean(s && typeof s === "object" && typeof s.id === "string" && typeof s.transport === "string"),
        );
      }
    }

    // Also merge any hand-edited `~/.halo/mcp.json` entries not yet in Storage
    try {
      const fileRes = await Native.fsReadText(HALO_MCP_JSON_PATH, 256 * 1024);
      if (fileRes.ok && fileRes.exists && fileRes.content.trim()) {
        const parsedFile = JSON.parse(fileRes.content) as {
          mcpServers?: Record<string, Record<string, unknown>>;
        };
        if (parsedFile.mcpServers && typeof parsedFile.mcpServers === "object") {
          const existingIds = new Set(loaded.map((s) => s.id));
          for (const [id, entry] of Object.entries(parsedFile.mcpServers)) {
            const cfg = parseExternalServerEntry(id, entry);
            if (cfg && !existingIds.has(cfg.id)) {
              loaded.push(cfg);
              existingIds.add(cfg.id);
            }
          }
        }
      }
    } catch {
      // Ignore malformed/missing local mcp.json
    }

    mcpServers.set(loaded);
  } catch (err) {
    console.warn("Failed to load MCP servers:", err);
  } finally {
    mcpLoaded.set(true);
  }
}

function setRuntimeState(id: string, patch: Partial<McpServerRuntimeState>): void {
  const prev = mcpRuntimeStates();
  const current: McpServerRuntimeState = prev[id] ?? {
    id,
    status: "idle",
    tools: [],
  };
  mcpRuntimeStates.set({
    ...prev,
    [id]: { ...current, ...patch },
  });
}

function extractRpcFromHttpText(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  const lines = trimmed.split(/\r?\n/);
  let last: Record<string, unknown> | null = null;
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    const body = line.slice(5).trim();
    if (!body || body === "[DONE]") continue;
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if ("result" in parsed || "error" in parsed) {
        last = parsed;
      }
    } catch {
      // Ignore non-JSON SSE lines
    }
  }
  return last;
}

async function httpMcpRequest(
  server: McpServerConfig,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  const url = (server.url ?? "").trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("MCP HTTP 地址无效");
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": "HaloDesktop/1.0 (macOS; +https://halo.evanlong.me)",
      ...(server.headers ?? {}),
    };
    const sid = httpSessionIds.get(server.id);
    if (sid) {
      headers["Mcp-Session-Id"] = sid;
    }

    const resp = await haloFetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now() % 1_000_000,
        method,
        params,
      }),
      signal: ctrl.signal,
    });

    const newSid = resp.headers.get("mcp-session-id") ?? resp.headers.get("Mcp-Session-Id");
    if (newSid) {
      httpSessionIds.set(server.id, newSid);
    }

    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${text.slice(0, 180)}`);
    }
    const rpc = extractRpcFromHttpText(text);
    if (!rpc) {
      throw new Error("MCP 服务器未返回有效的 JSON-RPC 响应");
    }
    if (rpc.error && typeof rpc.error === "object") {
      const errObj = rpc.error as { code?: number; message?: string };
      throw new Error(`MCP error (${errObj.code ?? -1}): ${errObj.message ?? "Unknown error"}`);
    }
    return (rpc.result as Record<string, unknown>) ?? {};
  } finally {
    clearTimeout(timer);
  }
}

function extractHttpMcpContent(result: Record<string, unknown>): string {
  const content = result.content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === "string") {
          parts.push(obj.text);
        } else if (obj.resource && typeof obj.resource === "object") {
          const r = obj.resource as Record<string, unknown>;
          parts.push(`[Resource: ${String(r.uri ?? "")}]\n${String(r.text ?? "")}`.trim());
        } else {
          parts.push(JSON.stringify(obj));
        }
      }
    }
    if (parts.length > 0) return parts.join("\n\n");
  }
  if (result.structuredContent !== undefined) {
    return JSON.stringify(result.structuredContent, null, 2);
  }
  return JSON.stringify(result, null, 2);
}

export async function syncMcpServer(server: McpServerConfig): Promise<McpServerRuntimeState> {
  if (!server.enabled || !settings().mcpEnabled) {
    setRuntimeState(server.id, { status: "idle", tools: [], error: undefined });
    return mcpRuntimeStates()[server.id];
  }

  setRuntimeState(server.id, { status: "connecting", error: undefined });
  const cursorSlotId = `bg_mcp:${server.id}`;
  setCursorActivity({
    id: cursorSlotId,
    label: `连接 ${server.name || "扩展"}…`,
    mode: "spinner",
    priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
    isWork: true,
  });

  try {
    if (server.transport === "http") {
      let serverName: string | undefined;
      let serverVersion: string | undefined;
      try {
        const initRes = await httpMcpRequest(
          server,
          "initialize",
          {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            clientInfo: { name: "Halo", version: "0.1.0" },
          },
          10_000,
        );
        const info = initRes.serverInfo as { name?: string; version?: string } | undefined;
        serverName = info?.name;
        serverVersion = info?.version;
      } catch {
        // Some stateless Streamable HTTP MCP endpoints accept direct tools/list without initialize
      }

      const listRes = await httpMcpRequest(server, "tools/list", {}, 12_000);
      const rawTools = Array.isArray(listRes.tools) ? listRes.tools : [];
      const tools: NativeMcpToolInfo[] = rawTools
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object" && typeof (t as { name?: unknown }).name === "string"))
        .map((t) => ({
          name: String(t.name).trim(),
          description: typeof t.description === "string" ? t.description : "",
          inputSchema:
            t.inputSchema && typeof t.inputSchema === "object"
              ? (t.inputSchema as Record<string, unknown>)
              : { type: "object", properties: {} },
        }));

      setRuntimeState(server.id, {
        status: "connected",
        tools,
        serverName,
        serverVersion,
        error: undefined,
        lastSyncedAt: Date.now(),
      });
      return mcpRuntimeStates()[server.id];
    }

    // stdio transport via Rust persistent process pool
    const res = await Native.mcpStdioListTools({
      id: server.id,
      command: server.command ?? "",
      args: server.args ?? [],
      env: server.env ?? {},
      cwd: server.cwd,
      timeoutMs: 20_000,
    });
    if (!res.ok) {
      throw new Error(res.error || "连接 stdio MCP 服务失败");
    }
    setRuntimeState(server.id, {
      status: "connected",
      tools: res.tools,
      serverName: res.serverName ?? undefined,
      serverVersion: res.serverVersion ?? undefined,
      error: undefined,
      lastSyncedAt: Date.now(),
    });
    return mcpRuntimeStates()[server.id];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setRuntimeState(server.id, {
      status: "error",
      tools: [],
      error: msg,
    });
    return mcpRuntimeStates()[server.id];
  } finally {
    clearCursorActivity(cursorSlotId);
  }
}

export async function syncAllEnabledMcpServers(): Promise<void> {
  if (!mcpLoaded()) {
    await loadMcpServers();
  }
  if (!settings().mcpEnabled) return;
  const enabled = mcpServers().filter((s) => s.enabled);
  await Promise.allSettled(enabled.map((s) => syncMcpServer(s)));
}

export function getActiveMcpToolRoutes(): McpToolRoute[] {
  if (!settings().mcpEnabled) return [];
  const states = mcpRuntimeStates();
  const routes: McpToolRoute[] = [];
  const usedNames = new Set<string>();

  for (const srv of mcpServers()) {
    if (!srv.enabled) continue;
    const rt = states[srv.id];
    if (!rt || rt.status !== "connected") continue;
    for (const t of rt.tools) {
      if (routes.length >= MAX_EXPOSED_MCP_TOOLS) break;
      const exposedName = buildMcpExposedToolName(srv.id, t.name);
      if (usedNames.has(exposedName)) continue;
      usedNames.add(exposedName);
      routes.push({
        exposedName,
        serverId: srv.id,
        serverName: srv.name,
        toolName: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      });
    }
  }
  return routes;
}

export function getActiveMcpToolSpecs(): ToolSpec[] {
  return getActiveMcpToolRoutes().map((r) => {
    const rawProps =
      r.inputSchema && typeof r.inputSchema.properties === "object" && r.inputSchema.properties
        ? (r.inputSchema.properties as Record<string, unknown>)
        : {};
    const rawRequired = Array.isArray(r.inputSchema?.required)
      ? r.inputSchema.required.map(String)
      : undefined;
    return {
      name: r.exposedName,
      description: `[MCP · ${r.serverName}] ${r.description || r.toolName}`.slice(0, 320),
      parameters: {
        type: "object" as const,
        properties: rawProps,
        ...(rawRequired && rawRequired.length > 0 ? { required: rawRequired } : {}),
      },
    };
  });
}

export function isMcpToolName(name: string): boolean {
  return name.startsWith("mcp__");
}

export async function executeMcpTool(
  exposedName: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
): Promise<{ ok: boolean; summary: string; content: string }> {
  if (signalRef?.aborted) {
    return {
      ok: false,
      summary: `MCP 工具已中止: ${exposedName}`,
      content: JSON.stringify({ cancelled: true }),
    };
  }
  const route = getActiveMcpToolRoutes().find((r) => r.exposedName === exposedName);
  if (!route) {
    return {
      ok: false,
      summary: `MCP 工具不可用: ${exposedName}`,
      content: JSON.stringify({ error: `MCP tool not connected: ${exposedName}` }),
    };
  }
  const server = mcpServers().find((s) => s.id === route.serverId);
  if (!server || !server.enabled) {
    return {
      ok: false,
      summary: `MCP 服务未启用: ${route.serverName}`,
      content: JSON.stringify({ error: `MCP server disabled: ${route.serverId}` }),
    };
  }

  const withAbort = <T>(work: Promise<T>): Promise<T> => {
    if (!signalRef) return work;
    return new Promise<T>((resolve, reject) => {
      if (signalRef.aborted) {
        reject(new Error("MCP call aborted"));
        return;
      }
      const onAbort = () => reject(new Error("MCP call aborted"));
      signalRef.addEventListener("abort", onAbort, { once: true });
      work.then(
        (v) => {
          signalRef.removeEventListener("abort", onAbort);
          resolve(v);
        },
        (e) => {
          signalRef.removeEventListener("abort", onAbort);
          reject(e);
        },
      );
    });
  };

  try {
    if (server.transport === "http") {
      const res = await withAbort(
        httpMcpRequest(
          server,
          "tools/call",
          { name: route.toolName, arguments: args },
          180_000,
        ),
      );
      const isErr = Boolean(res.isError);
      const text = extractHttpMcpContent(res).slice(0, 16_000);
      return {
        ok: !isErr,
        summary: `MCP · ${server.name}/${route.toolName}`,
        content: text || JSON.stringify(res),
      };
    }

    const res = await withAbort(
      Native.mcpStdioCallTool(
        {
          id: server.id,
          command: server.command ?? "",
          args: server.args ?? [],
          env: server.env ?? {},
          cwd: server.cwd,
          timeoutMs: 180_000,
        },
        route.toolName,
        args,
      ),
    );
    return {
      ok: res.ok && !res.isError,
      summary: `MCP · ${server.name}/${route.toolName}`,
      content: (res.content || res.error || "").slice(0, 16_000),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      summary: `MCP ${route.toolName} 失败`,
      content: JSON.stringify({ error: msg }),
    };
  }
}

export async function upsertMcpServer(config: McpServerConfig, autoSync = true): Promise<void> {
  const cleanId = sanitizeToolSegment(config.id || config.name);
  const nextItem: McpServerConfig = { ...config, id: cleanId };
  const list = mcpServers();
  const exists = list.some((s) => s.id === cleanId);
  const next = exists ? list.map((s) => (s.id === cleanId ? nextItem : s)) : [nextItem, ...list];
  await persistMcpServers(next);
  if (autoSync && nextItem.enabled) {
    void syncMcpServer(nextItem);
  }
}

export async function toggleMcpServerEnabled(id: string): Promise<void> {
  const list = mcpServers();
  const target = list.find((s) => s.id === id);
  if (!target) return;
  const updated: McpServerConfig = { ...target, enabled: !target.enabled };
  await persistMcpServers(list.map((s) => (s.id === id ? updated : s)));
  if (updated.enabled) {
    void syncMcpServer(updated);
  } else {
    if (updated.transport === "stdio") {
      void Native.mcpStdioStop(id).catch(() => undefined);
    }
    setRuntimeState(id, { status: "idle", tools: [], error: undefined });
  }
}

export async function removeMcpServer(id: string): Promise<void> {
  const target = mcpServers().find((s) => s.id === id);
  if (target?.transport === "stdio") {
    void Native.mcpStdioStop(id).catch(() => undefined);
  }
  await persistMcpServers(mcpServers().filter((s) => s.id !== id));
  const nextRt = { ...mcpRuntimeStates() };
  delete nextRt[id];
  mcpRuntimeStates.set(nextRt);
}

export function setMcpMasterEnabled(enabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, mcpEnabled: enabled });
  if (enabled) {
    void syncAllEnabledMcpServers();
  } else {
    void Native.mcpStdioStopAll().catch(() => undefined);
  }
}

export async function scanExternalMcpConfigs(): Promise<ImportedMcpSource[]> {
  try {
    const sources = await Native.mcpDiscoverExternal();
    mcpExternalSources.set(Array.isArray(sources) ? sources : []);
    return mcpExternalSources();
  } catch {
    return [];
  }
}

export async function importExternalMcpSource(source: ImportedMcpSource): Promise<number> {
  const existingIds = new Set(mcpServers().map((s) => s.id));
  const added: McpServerConfig[] = [];
  for (const [key, raw] of Object.entries(source.servers)) {
    const parsed = parseExternalServerEntry(key, raw);
    if (!parsed || existingIds.has(parsed.id)) continue;
    existingIds.add(parsed.id);
    added.push({ ...parsed, description: `导入自 ${source.source}` });
  }
  if (added.length === 0) return 0;
  const next = [...mcpServers(), ...added];
  await persistMcpServers(next);
  for (const item of added) {
    if (item.enabled) {
      void syncMcpServer(item);
    }
  }
  return added.length;
}

export async function importMcpJsonText(jsonText: string): Promise<{ ok: boolean; count: number; error?: string }> {
  try {
    const parsed = JSON.parse(jsonText) as {
      mcpServers?: Record<string, Record<string, unknown>>;
    };
    const rawServers =
      parsed.mcpServers && typeof parsed.mcpServers === "object"
        ? parsed.mcpServers
        : (parsed as unknown as Record<string, Record<string, unknown>>);

    const added: McpServerConfig[] = [];
    for (const [key, entry] of Object.entries(rawServers)) {
      if (!entry || typeof entry !== "object") continue;
      const cfg = parseExternalServerEntry(key, entry);
      if (cfg) added.push(cfg);
    }
    if (added.length === 0) {
      return { ok: false, count: 0, error: "未在 JSON 中找到有效的 mcpServers 条目" };
    }
    for (const item of added) {
      await upsertMcpServer(item, true);
    }
    return { ok: true, count: added.length };
  } catch (err) {
    return {
      ok: false,
      count: 0,
      error: `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
