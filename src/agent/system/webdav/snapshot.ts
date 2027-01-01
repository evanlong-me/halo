import { isAvailable as desktopAvailable } from "nsh/desktop";
import { L } from "../../../i18n";
import {
  buildDefaultSettings,
  DEFAULT_WEBDAV_CONFIG,
  saveSettings,
  settings,
  type HaloSettings,
} from "../../../llm/providers";
import { Native } from "../../../native";
import { scanExternalKnowledgeDirs } from "../../memory/knowledge";
import {
  getSoulContent,
  memories,
  memoryProfile,
  persistMemories,
  persistProfile,
  saveSoulContent,
} from "../../memory/storage";
import type { MemoryItem, MemoryProfile } from "../../memory/types";
import {
  mcpServers,
  persistMcpServers,
  syncAllEnabledMcpServers,
  type McpServerConfig,
} from "../../tools/mcp";
import { refreshSkills } from "../../tools/skills";
import { syncPttConfig } from "../../voice/ptt";
import { syncSfxEnabled } from "../../voice/sfx";
import { getCurrentVersionSummary, syncAutoUpdatePushState } from "../updater";
import type { WebDavSyncPayload } from "./types";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        sorted[key] = canonicalize(v);
      }
    }
    return sorted;
  }
  return value;
}

export function computeCanonicalRevision(payloadBody: unknown): string {
  const json = JSON.stringify(canonicalize(payloadBody));
  // 64-bit FNV-1a hex hash (deterministic across JS engines, zero dependencies)
  let h1 = 0xcbf29ce4n;
  let h2 = 0x84222325n;
  let hash = (h1 << 32n) | h2;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const bytes = new TextEncoder().encode(json);
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

function stripRecordValues(record?: Record<string, string>): Record<string, string> | undefined {
  if (!record || typeof record !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const key of Object.keys(record)) {
    out[key] = "";
  }
  return out;
}

function mergeSecretRecord(
  remote?: Record<string, string>,
  local?: Record<string, string>,
): Record<string, string> | undefined {
  if (!remote && !local) return undefined;
  const out: Record<string, string> = { ...(local ?? {}) };
  if (remote) {
    for (const [k, v] of Object.entries(remote)) {
      if (typeof v === "string" && v !== "") {
        out[k] = v;
      } else if (!(k in out)) {
        out[k] = "";
      }
    }
  }
  return out;
}

export function stripWebDavFromSettings(s: HaloSettings): Omit<HaloSettings, "webdav"> {
  const { webdav: _omit, ...rest } = s;
  return rest;
}

export function buildWebDavSnapshot(opts?: {
  includeSecrets?: boolean;
  syncMcp?: boolean;
  syncMemory?: boolean;
  appVersion?: string;
}): WebDavSyncPayload {
  const cur = settings();
  const wd = cur.webdav ?? DEFAULT_WEBDAV_CONFIG;
  const includeSecrets = opts?.includeSecrets ?? wd.includeSecrets;
  const syncMcp = opts?.syncMcp ?? wd.syncMcp;
  const syncMemory = opts?.syncMemory ?? wd.syncMemory;

  const baseSettings = JSON.parse(JSON.stringify(stripWebDavFromSettings(cur))) as Omit<
    HaloSettings,
    "webdav"
  >;
  if (!includeSecrets) {
    if (baseSettings.providers) {
      for (const id of Object.keys(baseSettings.providers)) {
        if (baseSettings.providers[id]) {
          baseSettings.providers[id].apiKey = "";
        }
      }
    }
    baseSettings.webSearchApiKey = "";
  }

  let mcpList: McpServerConfig[] | undefined;
  if (syncMcp) {
    mcpList = mcpServers().map((srv) => {
      const cloned: McpServerConfig = JSON.parse(JSON.stringify(srv));
      if (!includeSecrets) {
        if (cloned.headers) cloned.headers = stripRecordValues(cloned.headers);
        if (cloned.env) cloned.env = stripRecordValues(cloned.env);
      }
      return cloned;
    });
  }

  const memorySnap = syncMemory
    ? {
        soul: getSoulContent(),
        profile: JSON.parse(JSON.stringify(memoryProfile())) as MemoryProfile,
        items: JSON.parse(JSON.stringify(memories())) as MemoryItem[],
      }
    : undefined;

  const revisionBody = {
    settings: baseSettings,
    ...(mcpList !== undefined ? { mcpServers: mcpList } : {}),
    ...(memorySnap !== undefined ? { memory: memorySnap } : {}),
  };

  return {
    schemaVersion: 1,
    appVersion: opts?.appVersion ?? (getCurrentVersionSummary().packageVersion || getCurrentVersionSummary().shellVersion),
    exportedAt: Date.now(),
    revision: computeCanonicalRevision(revisionBody),
    includesSecrets: includeSecrets,
    settings: baseSettings,
    ...(mcpList !== undefined ? { mcpServers: mcpList } : {}),
    ...(memorySnap !== undefined ? { memory: memorySnap } : {}),
  };
}

export function parseWebDavPayload(rawText: string): WebDavSyncPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(L("云端备份文件不是有效的 JSON", "Remote backup file is not valid JSON"));
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error(L("云端备份格式无效", "Invalid remote backup format"));
  }
  const obj = parsed as Partial<WebDavSyncPayload>;
  if (obj.schemaVersion !== 1 || !obj.settings || typeof obj.settings !== "object") {
    throw new Error(
      L(
        "云端备份版本不兼容或缺少 settings 字段",
        "Incompatible remote backup version or missing settings",
      ),
    );
  }
  return {
    schemaVersion: 1,
    appVersion: typeof obj.appVersion === "string" ? obj.appVersion : "",
    exportedAt: typeof obj.exportedAt === "number" ? obj.exportedAt : 0,
    revision: typeof obj.revision === "string" ? obj.revision : "",
    includesSecrets: obj.includesSecrets !== false,
    settings: obj.settings,
    ...(Array.isArray(obj.mcpServers) ? { mcpServers: obj.mcpServers } : {}),
    ...(obj.memory && typeof obj.memory === "object" ? { memory: obj.memory } : {}),
  };
}

function mergeMemoryItems(localItems: MemoryItem[], remoteItems: MemoryItem[]): MemoryItem[] {
  const byId = new Map<string, MemoryItem>();
  for (const item of localItems) {
    if (item && typeof item.id === "string") {
      byId.set(item.id, item);
    }
  }
  for (const item of remoteItems) {
    if (!item || typeof item.id !== "string" || typeof item.content !== "string") continue;
    const prev = byId.get(item.id);
    if (!prev || (item.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) {
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values()).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

function mergeProfiles(local: MemoryProfile, remote: Partial<MemoryProfile>): MemoryProfile {
  const next: MemoryProfile = { ...local };
  for (const [k, v] of Object.entries(remote)) {
    if (typeof v === "string" && v.trim()) {
      (next as unknown as Record<string, unknown>)[k] = v;
    } else if (Array.isArray(v) && v.length > 0) {
      const prevArr = (local as unknown as Record<string, unknown>)[k];
      if (Array.isArray(prevArr)) {
        (next as unknown as Record<string, unknown>)[k] = Array.from(
          new Set([...prevArr, ...v].filter((x) => typeof x === "string" && x.trim())),
        );
      } else {
        (next as unknown as Record<string, unknown>)[k] = v;
      }
    } else if (typeof v === "number" && Number.isFinite(v)) {
      (next as unknown as Record<string, unknown>)[k] = v;
    }
  }
  return next;
}

export async function applyWebDavSnapshot(
  payload: WebDavSyncPayload,
  opts?: { syncMcp?: boolean; syncMemory?: boolean },
): Promise<{ appliedSections: string[] }> {
  const appliedSections: string[] = [];
  const defaults = buildDefaultSettings();
  const current = settings();
  const localWebDav = current.webdav ?? DEFAULT_WEBDAV_CONFIG;

  const remoteSettings = payload.settings as Partial<HaloSettings>;
  const mergedProviders = { ...defaults.providers, ...current.providers };
  if (remoteSettings.providers && typeof remoteSettings.providers === "object") {
    for (const [id, remoteCreds] of Object.entries(remoteSettings.providers)) {
      if (!mergedProviders[id] || !remoteCreds || typeof remoteCreds !== "object") continue;
      const localCreds = current.providers[id];
      const apiKey =
        !payload.includesSecrets && !remoteCreds.apiKey
          ? (localCreds?.apiKey ?? "")
          : (remoteCreds.apiKey ?? "");
      mergedProviders[id] = {
        ...mergedProviders[id],
        ...remoteCreds,
        apiKey,
      };
    }
  }

  const resolvedInteractionMode =
    remoteSettings.interactionMode === "voice" || remoteSettings.interactionMode === "execution"
      ? remoteSettings.interactionMode
      : current.interactionMode;

  const nextSettings: HaloSettings = {
    ...defaults,
    ...current,
    ...remoteSettings,
    interactionMode: resolvedInteractionMode,
    autoSpeakOutcome: resolvedInteractionMode === "voice",
    providers: mergedProviders,
    modelSlots: remoteSettings.modelSlots
      ? {
          control: {
            ...defaults.modelSlots.control,
            ...(current.modelSlots?.control ?? {}),
            ...(remoteSettings.modelSlots.control ?? {}),
          },
          decision:
            remoteSettings.modelSlots.decision ?? current.modelSlots?.decision ?? defaults.modelSlots.decision,
          background: {
            ...defaults.modelSlots.background,
            ...(current.modelSlots?.background ?? {}),
            ...(remoteSettings.modelSlots.background ?? {}),
          },
        }
      : current.modelSlots,
    network: remoteSettings.network
      ? { ...defaults.network, ...current.network, ...remoteSettings.network }
      : current.network,
    webSearchApiKey:
      !payload.includesSecrets && !remoteSettings.webSearchApiKey
        ? current.webSearchApiKey
        : (remoteSettings.webSearchApiKey ?? current.webSearchApiKey),
    // Always preserve local WebDAV connection settings
    webdav: { ...localWebDav },
  };

  await saveSettings(nextSettings);
  void Native.setNetworkConfig(nextSettings.network).catch(() => undefined);
  syncSfxEnabled(nextSettings.soundEffectsEnabled);
  syncAutoUpdatePushState(nextSettings.autoUpdateEnabled);
  void syncPttConfig();
  if (!nextSettings.mcpEnabled) {
    void Native.mcpStdioStopAll().catch(() => undefined);
  }
  if (desktopAvailable) {
    void refreshSkills().catch(() => undefined);
    void scanExternalKnowledgeDirs(nextSettings.knowledgeExternalDirs).catch(() => undefined);
  }
  appliedSections.push(L("基础与模型设置", "Settings & models"));

  const shouldSyncMcp = opts?.syncMcp ?? localWebDav.syncMcp;
  if (shouldSyncMcp && Array.isArray(payload.mcpServers)) {
    const localById = new Map(mcpServers().map((s) => [s.id, s]));
    const nextMcp = payload.mcpServers
      .filter(
        (srv): srv is McpServerConfig =>
          Boolean(srv && typeof srv === "object" && typeof srv.id === "string" && typeof srv.transport === "string"),
      )
      .map((srv) => {
        if (payload.includesSecrets) return srv;
        const localSrv = localById.get(srv.id);
        if (!localSrv) return srv;
        return {
          ...srv,
          ...(srv.headers || localSrv.headers
            ? { headers: mergeSecretRecord(srv.headers, localSrv.headers) }
            : {}),
          ...(srv.env || localSrv.env
            ? { env: mergeSecretRecord(srv.env, localSrv.env) }
            : {}),
        };
      });
    await persistMcpServers(nextMcp);
    void syncAllEnabledMcpServers();
    appliedSections.push(L("MCP 配置", "MCP servers"));
  }

  const shouldSyncMemory = opts?.syncMemory ?? localWebDav.syncMemory;
  if (shouldSyncMemory && payload.memory) {
    if (typeof payload.memory.soul === "string" && payload.memory.soul.trim()) {
      await saveSoulContent(payload.memory.soul, { archivePrevious: true });
    }
    if (payload.memory.profile && typeof payload.memory.profile === "object") {
      const mergedProfile = mergeProfiles(memoryProfile(), payload.memory.profile);
      await persistProfile(mergedProfile);
    }
    if (Array.isArray(payload.memory.items)) {
      const mergedItems = mergeMemoryItems(memories(), payload.memory.items);
      await persistMemories(mergedItems);
    }
    appliedSections.push(L("记忆与人格", "Memory & persona"));
  }

  return { appliedSections };
}
