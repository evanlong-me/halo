import type { McpServerConfig } from "./types";

export function sanitizeToolSegment(raw: string): string {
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

export function parseExternalServerEntry(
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

export function serializeToStandardMcpJson(list: McpServerConfig[]): string {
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

export function mcpConfigFingerprint(srv: McpServerConfig): string {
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
