/**
 * Event-Driven Real-Time Sync for Skills, MCP, and Agent State (Zero Polling).
 *
 * Push chain:
 *   macOS kernel FSEvents -> GCD serial queue -> Rust Condvar (`workspace_watch_next`)
 *   -> async push loop -> domain-targeted reactive reload (`skills` / `mcp` / `agent`)
 *   -> reactive NSH signals immediately update UI and Agent context without restart or refresh.
 */

import { effect, signal } from "nsh";
import { settings } from "../../llm/providers";
import {
  Native,
  type WorkspaceWatchDomain,
  type WorkspaceWatchEvent,
} from "../../native";
import { reloadKnowledgeFromDisk, scanExternalKnowledgeDirs, knowledgeNotes, externalKnowledgeNotes } from "./knowledge";
import { logEvent } from "../system/logger";
import { mcpRuntimeStates, mcpServers, reloadMcpServersFromDisk, scanExternalMcpConfigs } from "../tools/mcp";
import { memories, memoryProfile, reloadMemoryFromDisk, soulContent } from "./index";
import { discoveredSkills, refreshSkills } from "../tools/skills";

export interface LiveSyncStatus {
  active: boolean;
  watchedRootsCount: number;
  lastEventAt: number;
  lastDomains: WorkspaceWatchDomain[];
  eventCount: number;
}

export interface WorkspaceSyncNotification {
  domains: WorkspaceWatchDomain[];
  paths: string[];
  timestamp: number;
}

type SyncListener = (evt: WorkspaceSyncNotification) => void;

export const liveSyncStatus = signal<LiveSyncStatus>({
  active: false,
  watchedRootsCount: 0,
  lastEventAt: 0,
  lastDomains: [],
  eventCount: 0,
});

/**
 * Monotonic reactive generation counter bumped via event/signal subscriptions whenever
 * Skills, MCP tools/states, or Agent context (Memory / SOUL / Knowledge / settings) change.
 * Allows active Agent loops to hot-refresh tools & system prompts with zero polling.
 */
export const workspaceContextVersion = signal(0);
let contextVersionCounter = 0;

// Reactive push subscriber for in-process Skills / MCP / Agent state mutations
effect(() => {
  const s = settings();
  void s.skillsEnabled;
  void s.disabledSkillIds;
  void s.mcpEnabled;
  void s.memoryEnabled;
  void s.knowledgeEnabled;
  void discoveredSkills();
  void mcpServers();
  void mcpRuntimeStates();
  void soulContent();
  void memories();
  void memoryProfile();
  void knowledgeNotes();
  void externalKnowledgeNotes();
  contextVersionCounter += 1;
  workspaceContextVersion.set(contextVersionCounter);
});

const syncListeners = new Set<SyncListener>();

export function onWorkspaceSyncEvent(listener: SyncListener): () => void {
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
  };
}

function emitWorkspaceSyncEvent(notification: WorkspaceSyncNotification): void {
  for (const listener of syncListeners) {
    try {
      listener(notification);
    } catch {
      // Never let one subscriber break others
    }
  }
}

export interface LiveSyncDispatchDeps {
  refreshSkills: () => Promise<unknown>;
  reloadMcpFromDisk: (opts?: { autoSync?: boolean }) => Promise<unknown>;
  scanExternalMcp: () => Promise<unknown>;
  reloadMemoryFromDisk: () => Promise<unknown>;
  reloadKnowledgeFromDisk: (opts?: { includeExternal?: boolean }) => Promise<unknown>;
}

const defaultDispatchDeps: LiveSyncDispatchDeps = {
  refreshSkills: () => refreshSkills(),
  reloadMcpFromDisk: (opts) => reloadMcpServersFromDisk(opts),
  scanExternalMcp: () => scanExternalMcpConfigs(),
  reloadMemoryFromDisk: () => reloadMemoryFromDisk(),
  reloadKnowledgeFromDisk: (opts) => reloadKnowledgeFromDisk(opts),
};

/**
 * Applies one pushed FSEvents batch strictly to the affected domains (Skills / MCP / Agent).
 */
export async function handleWorkspaceWatchEvent(
  evt: WorkspaceWatchEvent,
  deps: LiveSyncDispatchDeps = defaultDispatchDeps,
): Promise<WorkspaceWatchDomain[]> {
  if (evt.stopped || !Array.isArray(evt.domains) || evt.domains.length === 0) {
    return [];
  }

  const domains = new Set<WorkspaceWatchDomain>(evt.domains);
  const sources = new Set(evt.sources ?? []);
  const tasks: Promise<unknown>[] = [];
  const handled: WorkspaceWatchDomain[] = [];

  if (domains.has("skills")) {
    handled.push("skills");
    tasks.push(deps.refreshSkills());
  }

  if (domains.has("mcp")) {
    handled.push("mcp");
    if (sources.size === 0 || sources.has("mcp_halo")) {
      tasks.push(deps.reloadMcpFromDisk({ autoSync: true }));
    }
    if (sources.has("mcp_external")) {
      tasks.push(deps.scanExternalMcp());
    }
  }

  if (domains.has("agent")) {
    handled.push("agent");
    if (sources.size === 0 || sources.has("agent_memory")) {
      tasks.push(deps.reloadMemoryFromDisk());
    }
    if (
      sources.size === 0 ||
      sources.has("agent_knowledge") ||
      sources.has("agent_knowledge_external")
    ) {
      tasks.push(
        deps.reloadKnowledgeFromDisk({
          includeExternal: sources.size === 0 || sources.has("agent_knowledge_external"),
        }),
      );
    }
  }

  if (tasks.length === 0) {
    return [];
  }

  await Promise.allSettled(tasks);

  const now = Date.now();
  const prev = liveSyncStatus();
  liveSyncStatus.set({
    ...prev,
    lastEventAt: now,
    lastDomains: handled,
    eventCount: prev.eventCount + 1,
  });

  emitWorkspaceSyncEvent({
    domains: handled,
    paths: evt.paths ?? [],
    timestamp: now,
  });

  logEvent({
    level: "info",
    module: "system",
    event: "workspace.live_sync",
    msg: `Event-driven reload: ${handled.join(", ")}`,
    data: {
      domains: handled,
      sources: Array.from(sources),
      pathCount: (evt.paths ?? []).length,
    },
  });

  return handled;
}

let liveSyncActive = false;
let liveSyncToken = 0;
let rootsEffectRegistered = false;
let lastSkillDirsSig = "";
let lastKnowledgeDirsSig = "";
let lastArmedSig = "";

async function runPushConsumerLoop(token: number, initialSeq: number): Promise<void> {
  let lastSeq = initialSeq;
  while (liveSyncActive && liveSyncToken === token) {
    let evt: WorkspaceWatchEvent;
    try {
      evt = await Native.workspaceWatchNext(lastSeq);
    } catch {
      // Bridge unavailable or shut down: exit cleanly without polling
      break;
    }
    if (!liveSyncActive || liveSyncToken !== token || evt.stopped) {
      break;
    }
    lastSeq = Math.max(lastSeq, evt.seq);
    if (evt.domains.length > 0) {
      await handleWorkspaceWatchEvent(evt);
    }
  }

  if (liveSyncToken === token) {
    liveSyncActive = false;
    liveSyncStatus.set({ ...liveSyncStatus(), active: false });
  }
}

function armOrRefreshWatchRoots(token: number, allowSideEffectScans: boolean): void {
  if (!liveSyncActive || liveSyncToken !== token) return;
  const s = settings();
  const skillSig = JSON.stringify(s.extraSkillDirs);
  const kbSig = JSON.stringify(s.knowledgeExternalDirs);
  const combinedSig = `${skillSig}|${kbSig}`;

  const skillDirsChanged = allowSideEffectScans && skillSig !== lastSkillDirsSig;
  const kbDirsChanged = allowSideEffectScans && kbSig !== lastKnowledgeDirsSig;
  lastSkillDirsSig = skillSig;
  lastKnowledgeDirsSig = kbSig;

  if (combinedSig !== lastArmedSig) {
    const isInitialArm = lastArmedSig === "";
    lastArmedSig = combinedSig;

    void Native.workspaceWatchStart({
      extraSkillDirs: s.extraSkillDirs,
      knowledgeExternalDirs: s.knowledgeExternalDirs,
    })
      .then((res) => {
        if (!liveSyncActive || liveSyncToken !== token) return;
        liveSyncStatus.set({
          ...liveSyncStatus(),
          active: Boolean(res.ok),
          watchedRootsCount: Array.isArray(res.watchedRoots) ? res.watchedRoots.length : 0,
        });
        if (isInitialArm && res.ok) {
          void runPushConsumerLoop(token, res.seq ?? 0);
        }
      })
      .catch(() => {
        if (liveSyncToken === token) {
          liveSyncActive = false;
          liveSyncStatus.set({ ...liveSyncStatus(), active: false });
        }
      });
  }

  if (skillDirsChanged) {
    void refreshSkills();
  }
  if (kbDirsChanged) {
    void scanExternalKnowledgeDirs(s.knowledgeExternalDirs);
  }
}

/**
 * Starts the macOS FSEvents push watcher and subscribes reactively to custom directory settings.
 * Safe to call once on desktop startup; uses zero `setInterval` / polling loops.
 */
export function startWorkspaceLiveSync(): void {
  if (liveSyncActive) return;
  liveSyncActive = true;
  const token = ++liveSyncToken;

  const initialSettings = settings();
  lastSkillDirsSig = JSON.stringify(initialSettings.extraSkillDirs);
  lastKnowledgeDirsSig = JSON.stringify(initialSettings.knowledgeExternalDirs);
  lastArmedSig = "";

  armOrRefreshWatchRoots(token, false);

  // Re-arm FSEvents watch roots immediately whenever user updates custom skill/knowledge directories
  if (!rootsEffectRegistered) {
    rootsEffectRegistered = true;
    effect(() => {
      const s = settings();
      void s.extraSkillDirs;
      void s.knowledgeExternalDirs;
      if (!liveSyncActive) return;
      armOrRefreshWatchRoots(liveSyncToken, true);
    });
  }
}

/**
 * Stops the macOS FSEvents watcher and wakes any blocked native wait immediately.
 */
export function stopWorkspaceLiveSync(): void {
  liveSyncActive = false;
  liveSyncToken += 1;
  lastArmedSig = "";
  liveSyncStatus.set({ ...liveSyncStatus(), active: false });
  void Native.workspaceWatchStop().catch(() => undefined);
}
