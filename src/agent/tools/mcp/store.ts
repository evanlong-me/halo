import { signal, Storage } from "nsh";
import { settings } from "../../../llm/providers";
import { Native, type ImportedMcpSource } from "../../../native";
import { mcpConfigFingerprint, parseExternalServerEntry, serializeToStandardMcpJson } from "./schema";
import { syncMcpServer } from "./client";
import { HALO_MCP_JSON_PATH, STORAGE_KEY, type McpServerConfig, type McpServerRuntimeState } from "./types";

export let lastSelfWrittenMcpJson = "";
export let lastSelfWriteMcpAt = 0;
export const mcpServers = signal<McpServerConfig[]>([]);
export const mcpRuntimeStates = signal<Record<string, McpServerRuntimeState>>({});
export const mcpLoaded = signal(false);
export const mcpExternalSources = signal<ImportedMcpSource[]>([]);

export const httpSessionIds = new Map<string, string>();
const mcpPersistedListeners = new Set<(list: McpServerConfig[]) => void>();

export function onMcpServersPersisted(fn: (list: McpServerConfig[]) => void): () => void {
  mcpPersistedListeners.add(fn);
  return () => {
    mcpPersistedListeners.delete(fn);
  };
}

function notifyMcpPersisted(list: McpServerConfig[]): void {
  for (const fn of mcpPersistedListeners) {
    try {
      fn(list);
    } catch {
      // Non-fatal listener failure
    }
  }
}

export async function persistMcpServers(list: McpServerConfig[]): Promise<void> {
  mcpServers.set(list);
  notifyMcpPersisted(list);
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

export function setRuntimeState(id: string, patch: Partial<McpServerRuntimeState>): void {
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
