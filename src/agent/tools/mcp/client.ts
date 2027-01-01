import type { ToolSpec } from "../../../llm/protocol";
import { L } from "../../../i18n";
import { haloFetch } from "../../../llm/auth/network";
import { saveSettings, settings } from "../../../llm/providers";
import { Native, type ImportedMcpSource, type NativeMcpToolInfo } from "../../../native";
import { clearCursorActivity, CURSOR_PRIORITY, setCursorActivity } from "../../cursor/status";
import { buildMcpExposedToolName, mcpConfigFingerprint, sanitizeToolSegment } from "./schema";
import { httpSessionIds, loadMcpServers, mcpExternalSources, mcpLoaded, mcpRuntimeStates, mcpServers, persistMcpServers, setRuntimeState } from "./store";
import { parseExternalServerEntry } from "./schema";
import { isBuiltinMcpServer, MAX_EXPOSED_MCP_TOOLS, type McpServerConfig, type McpServerRuntimeState, type McpToolRoute } from "./types";
import {
  authorizeMcpServer,
  cancelMcpOAuthFlow,
  clearMcpOAuthToken,
  getValidMcpOAuthAccessToken,
  hasMcpOAuthToken,
  parseWwwAuthenticateHeader,
  type McpOAuthChallenge,
} from "./oauth";

export class McpAuthRequiredError extends Error {
  status: number;
  challenge?: McpOAuthChallenge;

  constructor(status: number, challenge?: McpOAuthChallenge, message?: string) {
    super(
      message ||
        (status === 403
          ? L(
              "授权范围不足，请重新点击「去授权」或编辑访问令牌",
              "Insufficient scope. Click Authorize again or edit the access token.",
            )
          : L(
              "该服务需要授权，点击右侧「去授权」或编辑填入令牌",
              "Authorization required. Click Authorize or edit to enter a token.",
            )),
    );
    this.name = "McpAuthRequiredError";
    this.status = status;
    this.challenge = challenge;
  }
}

function hasExplicitAuthHeader(headers?: Record<string, string>): boolean {
  if (!headers) return false;
  return Object.entries(headers).some(
    ([k, v]) => k.toLowerCase() === "authorization" && typeof v === "string" && v.trim().length > 0,
  );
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
  retriedAuth = false,
): Promise<Record<string, unknown>> {
  const url = (server.url ?? "").trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(L("MCP HTTP 地址无效", "Invalid MCP HTTP URL"));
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
    const explicitAuth = hasExplicitAuthHeader(server.headers);
    const oauthToken = explicitAuth ? null : await getValidMcpOAuthAccessToken(server.id);
    if (oauthToken) {
      headers.Authorization = `Bearer ${oauthToken}`;
    }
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

    if (
      resp.status === 401 ||
      (resp.status === 403 &&
        (resp.headers.get("www-authenticate") ?? "").toLowerCase().includes("insufficient_scope"))
    ) {
      if (!retriedAuth && oauthToken && !explicitAuth) {
        const refreshed = await getValidMcpOAuthAccessToken(server.id, { forceRefresh: true });
        if (refreshed) {
          return httpMcpRequest(server, method, params, timeoutMs, true);
        }
      }
      httpSessionIds.delete(server.id);
      const challenge = parseWwwAuthenticateHeader(resp.headers.get("www-authenticate"));
      throw new McpAuthRequiredError(resp.status, challenge);
    }

    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${text.slice(0, 180)}`);
    }
    const rpc = extractRpcFromHttpText(text);
    if (!rpc) {
      throw new Error(
        L("MCP 服务器未返回有效的 JSON-RPC 响应", "MCP server did not return a valid JSON-RPC response"),
      );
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
    label: L(`连接 ${server.name || "扩展"}…`, `Connecting ${server.name || "extension"}…`),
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
      } catch (initErr) {
        if (initErr instanceof McpAuthRequiredError) {
          throw initErr;
        }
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
        authChallenge: undefined,
        oauthConnected: !hasExplicitAuthHeader(server.headers) && hasMcpOAuthToken(server.id),
        lastSyncedAt: Date.now(),
      });
      return mcpRuntimeStates()[server.id];
    }

    // stdio transport via Rust persistent process pool (allow generous timeout for cold npx/uvx)
    const res = await Native.mcpStdioListTools({
      id: server.id,
      command: server.command ?? "",
      args: server.args ?? [],
      env: server.env ?? {},
      cwd: server.cwd,
      timeoutMs: 45_000,
    });
    if (!res.ok) {
      throw new Error(res.error || L("连接 stdio MCP 服务失败", "Failed to connect to stdio MCP server"));
    }
    setRuntimeState(server.id, {
      status: "connected",
      tools: res.tools,
      serverName: res.serverName ?? undefined,
      serverVersion: res.serverVersion ?? undefined,
      error: undefined,
      authChallenge: undefined,
      oauthConnected: false,
      lastSyncedAt: Date.now(),
    });
    return mcpRuntimeStates()[server.id];
  } catch (err) {
    if (err instanceof McpAuthRequiredError) {
      setRuntimeState(server.id, {
        status: "auth_required",
        tools: [],
        error: err.message,
        authChallenge: err.challenge,
        oauthConnected: false,
      });
      return mcpRuntimeStates()[server.id];
    }
    const msg = err instanceof Error ? err.message : String(err);
    setRuntimeState(server.id, {
      status: "error",
      tools: [],
      error: msg,
      authChallenge: undefined,
    });
    return mcpRuntimeStates()[server.id];
  } finally {
    clearCursorActivity(cursorSlotId);
  }
}

export async function authorizeAndSyncMcpServer(
  serverId: string,
): Promise<{ ok: boolean; message: string }> {
  const server = mcpServers().find((s) => s.id === serverId);
  if (!server || server.transport !== "http") {
    return { ok: false, message: L("未找到对应的 HTTP MCP 服务", "HTTP MCP server not found") };
  }
  const prevChallenge = mcpRuntimeStates()[server.id]?.authChallenge;
  setRuntimeState(server.id, { status: "authorizing", error: undefined });
  const res = await authorizeMcpServer(server, prevChallenge);
  if (!res.ok) {
    const cancelled =
      res.message.includes("取消") || res.message.toLowerCase().includes("cancel");
    setRuntimeState(server.id, {
      status: "auth_required",
      tools: [],
      error: cancelled
        ? L("已取消授权，可随时重试", "Authorization cancelled. You can retry anytime.")
        : res.message,
      oauthConnected: false,
    });
    return res;
  }
  const synced = await syncMcpServer(server);
  if (synced.status === "connected") {
    return { ok: true, message: L(`已授权并连接 ${server.name}`, `Authorized and connected ${server.name}`) };
  }
  return { ok: false, message: synced.error || L("授权完成但连接失败", "Authorized, but connection failed") };
}

export function cancelMcpServerAuth(serverId: string): void {
  cancelMcpOAuthFlow(serverId);
  const rt = mcpRuntimeStates()[serverId];
  if (rt?.status === "authorizing") {
    setRuntimeState(serverId, {
      status: "auth_required",
      error: L("已取消授权，可随时重试", "Authorization cancelled. You can retry anytime."),
    });
  }
}

export async function signOutMcpServerAuth(serverId: string): Promise<void> {
  await clearMcpOAuthToken(serverId);
  httpSessionIds.delete(serverId);
  const server = mcpServers().find((s) => s.id === serverId);
  if (server && server.enabled) {
    await syncMcpServer(server);
  } else {
    setRuntimeState(serverId, {
      status: "idle",
      tools: [],
      oauthConnected: false,
      error: undefined,
    });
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
      summary: L(`MCP 工具已中止: ${exposedName}`, `MCP tool aborted: ${exposedName}`),
      content: JSON.stringify({ cancelled: true }),
    };
  }
  const route = getActiveMcpToolRoutes().find((r) => r.exposedName === exposedName);
  if (!route) {
    return {
      ok: false,
      summary: L(`MCP 工具不可用: ${exposedName}`, `MCP tool unavailable: ${exposedName}`),
      content: JSON.stringify({ error: `MCP tool not connected: ${exposedName}` }),
    };
  }
  const server = mcpServers().find((s) => s.id === route.serverId);
  if (!server || !server.enabled) {
    return {
      ok: false,
      summary: L(`MCP 服务未启用: ${route.serverName}`, `MCP server disabled: ${route.serverName}`),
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
      summary: L(`MCP ${route.toolName} 失败`, `MCP ${route.toolName} failed`),
      content: JSON.stringify({ error: msg }),
    };
  }
}

export async function upsertMcpServer(config: McpServerConfig, autoSync = true): Promise<void> {
  const cleanId = sanitizeToolSegment(config.id || config.name);
  const nextItem: McpServerConfig = {
    ...config,
    id: cleanId,
    ...(isBuiltinMcpServer(cleanId) ? { builtin: true } : {}),
  };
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
  if (isBuiltinMcpServer(id)) return;
  const target = mcpServers().find((s) => s.id === id);
  if (target?.transport === "stdio") {
    void Native.mcpStdioStop(id).catch(() => undefined);
  }
  cancelMcpOAuthFlow(id);
  httpSessionIds.delete(id);
  await clearMcpOAuthToken(id);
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
    added.push({ ...parsed, description: L(`导入自 ${source.source}`, `Imported from ${source.source}`) });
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
      return {
        ok: false,
        count: 0,
        error: L(
          "未在 JSON 中找到有效的 mcpServers 条目",
          "No valid mcpServers entries found in JSON",
        ),
      };
    }
    for (const item of added) {
      await upsertMcpServer(item, true);
    }
    return { ok: true, count: added.length };
  } catch (err) {
    return {
      ok: false,
      count: 0,
      error: L(
        `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
        `Failed to parse JSON: ${err instanceof Error ? err.message : String(err)}`,
      ),
    };
  }
}
