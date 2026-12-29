import type { HaloSettings } from "../../../llm/providers";
import type { MemoryItem, MemoryProfile } from "../../memory";
import type { McpServerConfig } from "../../tools/mcp";

export interface WebDavHttpRequest {
  url: string;
  method: "OPTIONS" | "HEAD" | "GET" | "PUT" | "MKCOL" | "PROPFIND";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface WebDavHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export type WebDavTransport = (req: WebDavHttpRequest) => Promise<WebDavHttpResponse>;

export interface WebDavMemorySnapshot {
  soul: string;
  profile: MemoryProfile;
  items: MemoryItem[];
}

export interface WebDavSyncPayload {
  schemaVersion: 1;
  appVersion: string;
  exportedAt: number;
  revision: string;
  includesSecrets: boolean;
  settings: Omit<HaloSettings, "webdav">;
  mcpServers?: McpServerConfig[];
  memory?: WebDavMemorySnapshot;
}

export type WebDavSyncStatus = "idle" | "testing" | "pushing" | "pulling" | "syncing";

export interface WebDavRuntimeState {
  status: WebDavSyncStatus;
  notice: { ok: boolean; text: string } | null;
}

export interface WebDavTestResult {
  ok: boolean;
  latencyMs: number;
  remoteExists: boolean;
  remoteLastModified?: string;
  message: string;
}

export interface WebDavSyncResult {
  ok: boolean;
  action: "push" | "pull" | "noop";
  revision?: string;
  appliedSections?: string[];
  message: string;
}
