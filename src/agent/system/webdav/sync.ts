import { signal } from "nsh";
import { L } from "../../../i18n";
import {
  DEFAULT_WEBDAV_CONFIG,
  onSettingsPersisted,
  setWebDavConfig,
  settings,
  type HaloSettings,
} from "../../../llm/providers";
import { onMemoryPersisted } from "../../memory";
import { onMcpServersPersisted } from "../../tools/mcp";
import { logEvent } from "../logger";
import {
  defaultWebDavTransport,
  testWebDavConnection,
  validateWebDavConfig,
  webdavGetJson,
  webdavPutJson,
} from "./client";
import {
  applyWebDavSnapshot,
  buildWebDavSnapshot,
  parseWebDavPayload,
  stripWebDavFromSettings,
} from "./snapshot";
import type {
  WebDavRuntimeState,
  WebDavSyncResult,
  WebDavTestResult,
  WebDavTransport,
} from "./types";
import { webdavPassword } from "./vault";

export const webdavSyncState = signal<WebDavRuntimeState>({
  status: "idle",
  notice: null,
});

const AUTO_PUSH_DEBOUNCE_MS = 10_000;

let applyingRemoteSnapshot = false;
let activeOp: Promise<unknown> | null = null;
let autoPushTimer: ReturnType<typeof setTimeout> | null = null;
let unsubSettings: (() => void) | null = null;
let unsubMcp: (() => void) | null = null;
let unsubMemory: (() => void) | null = null;

function setState(status: WebDavRuntimeState["status"], notice: WebDavRuntimeState["notice"]): void {
  webdavSyncState.set({ status, notice });
}

function getEffectiveConfig() {
  return settings().webdav ?? DEFAULT_WEBDAV_CONFIG;
}

export async function runWebDavConnectionTest(opts?: {
  password?: string;
  transport?: WebDavTransport;
}): Promise<WebDavTestResult> {
  const cfg = getEffectiveConfig();
  const password = opts?.password ?? webdavPassword();
  setState("testing", { ok: true, text: L("正在测试 WebDAV 连接…", "Testing WebDAV connection…") });
  try {
    const res = await testWebDavConnection(cfg, password, opts?.transport ?? defaultWebDavTransport);
    setState("idle", { ok: res.ok, text: res.message });
    logEvent({
      level: res.ok ? "info" : "warn",
      module: "system",
      event: "webdav.test",
      ok: res.ok,
      msg: res.ok ? "WebDAV connection test succeeded" : "WebDAV connection test failed",
      data: {
        serverUrl: cfg.serverUrl,
        latencyMs: res.latencyMs,
        remoteExists: res.remoteExists,
        ...(res.ok ? {} : { error: res.message }),
      },
    });
    return res;
  } finally {
    if (webdavSyncState().status === "testing") {
      setState("idle", webdavSyncState().notice);
    }
  }
}

export async function pushConfigToWebDav(opts?: {
  password?: string;
  transport?: WebDavTransport;
  action?: "push" | "auto";
  silent?: boolean;
}): Promise<WebDavSyncResult> {
  if (activeOp) {
    return { ok: false, action: "noop", message: L("正在执行同步操作，请稍候", "Sync already in progress — please wait") };
  }
  const cfg = getEffectiveConfig();
  const password = opts?.password ?? webdavPassword();
  const action = opts?.action ?? "push";
  const validation = validateWebDavConfig(cfg, password);
  if (!validation.ok) {
    const message = validation.error || L("WebDAV 配置不完整", "WebDAV configuration incomplete");
    if (!opts?.silent) setState("idle", { ok: false, text: message });
    return { ok: false, action: "noop", message };
  }

  const run = (async (): Promise<WebDavSyncResult> => {
    if (!opts?.silent) {
      setState("pushing", { ok: true, text: L("正在上传配置到 WebDAV…", "Uploading config to WebDAV…") });
    } else {
      setState("syncing", webdavSyncState().notice);
    }
    try {
      const snapshot = buildWebDavSnapshot({
        includeSecrets: cfg.includeSecrets,
        syncMcp: cfg.syncMcp,
        syncMemory: cfg.syncMemory,
      });
      const jsonText = JSON.stringify(snapshot, null, 2);
      await webdavPutJson(cfg, password, jsonText, opts?.transport ?? defaultWebDavTransport);

      setWebDavConfig({
        lastSyncAt: Date.now(),
        lastSyncAction: action,
        lastSyncRevision: snapshot.revision,
        lastSyncError: "",
      });
      const message = cfg.includeSecrets
        ? L("已上传配置到云端（含密钥）", "Uploaded config to cloud (with keys)")
        : L("已上传配置到云端（已脱敏）", "Uploaded config to cloud (secrets redacted)");
      if (!opts?.silent) {
        setState("idle", { ok: true, text: message });
      } else {
        setState("idle", { ok: true, text: L("已自动同步到云端", "Auto-synced to cloud") });
      }
      logEvent({
        level: "info",
        module: "system",
        event: "webdav.sync",
        ok: true,
        msg: `WebDAV ${action} push succeeded`,
        data: { action, revision: snapshot.revision, includeSecrets: cfg.includeSecrets },
      });
      return { ok: true, action: "push", revision: snapshot.revision, message };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const message = L(`上传失败：${reason}`, `Upload failed: ${reason}`);
      setWebDavConfig({ lastSyncError: reason });
      setState("idle", { ok: false, text: message });
      logEvent({
        level: "warn",
        module: "system",
        event: "webdav.sync",
        ok: false,
        msg: `WebDAV ${action} push failed`,
        data: { action, error: reason },
      });
      return { ok: false, action: "noop", message };
    }
  })();

  activeOp = run;
  try {
    return await run;
  } finally {
    if (activeOp === run) activeOp = null;
  }
}

export async function pullConfigFromWebDav(opts?: {
  password?: string;
  transport?: WebDavTransport;
  action?: "pull" | "auto";
  silent?: boolean;
}): Promise<WebDavSyncResult> {
  if (activeOp) {
    return { ok: false, action: "noop", message: L("正在执行同步操作，请稍候", "Sync already in progress — please wait") };
  }
  const cfg = getEffectiveConfig();
  const password = opts?.password ?? webdavPassword();
  const action = opts?.action ?? "pull";
  const validation = validateWebDavConfig(cfg, password);
  if (!validation.ok) {
    const message = validation.error || L("WebDAV 配置不完整", "WebDAV configuration incomplete");
    if (!opts?.silent) setState("idle", { ok: false, text: message });
    return { ok: false, action: "noop", message };
  }

  const run = (async (): Promise<WebDavSyncResult> => {
    if (!opts?.silent) {
      setState("pulling", { ok: true, text: L("正在从 WebDAV 拉取配置…", "Pulling config from WebDAV…") });
    } else {
      setState("syncing", webdavSyncState().notice);
    }
    try {
      const remote = await webdavGetJson(cfg, password, opts?.transport ?? defaultWebDavTransport);
      if (!remote.found) {
        const message = L(
          "云端尚无配置备份，请先上传本地配置",
          "No remote backup found yet — push local config first",
        );
        setState("idle", { ok: false, text: message });
        return { ok: false, action: "noop", message };
      }

      const payload = parseWebDavPayload(remote.text);
      let appliedSections: string[] = [];
      applyingRemoteSnapshot = true;
      try {
        const applied = await applyWebDavSnapshot(payload, {
          syncMcp: cfg.syncMcp,
          syncMemory: cfg.syncMemory,
        });
        appliedSections = applied.appliedSections;
      } finally {
        applyingRemoteSnapshot = false;
      }

      const effectiveRevision =
        payload.revision ||
        buildWebDavSnapshot({
          includeSecrets: cfg.includeSecrets,
          syncMcp: cfg.syncMcp,
          syncMemory: cfg.syncMemory,
        }).revision;

      setWebDavConfig({
        lastSyncAt: Date.now(),
        lastSyncAction: action,
        lastSyncRevision: effectiveRevision,
        lastSyncError: "",
      });
      const secretNote = payload.includesSecrets
        ? ""
        : L("（云端未含密钥，已保留本机密钥）", " (local keys preserved)");
      const message = L(
        `已拉取并应用：${appliedSections.join("、")}${secretNote}`,
        `Pulled and applied: ${appliedSections.join(", ")}${secretNote}`,
      );
      setState("idle", { ok: true, text: message });
      logEvent({
        level: "info",
        module: "system",
        event: "webdav.sync",
        ok: true,
        msg: `WebDAV ${action} pull succeeded`,
        data: { action, revision: effectiveRevision, sections: appliedSections },
      });
      return { ok: true, action: "pull", revision: effectiveRevision, appliedSections, message };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const message = L(`拉取失败：${reason}`, `Pull failed: ${reason}`);
      setWebDavConfig({ lastSyncError: reason });
      setState("idle", { ok: false, text: message });
      logEvent({
        level: "warn",
        module: "system",
        event: "webdav.sync",
        ok: false,
        msg: `WebDAV ${action} pull failed`,
        data: { action, error: reason },
      });
      return { ok: false, action: "noop", message };
    }
  })();

  activeOp = run;
  try {
    return await run;
  } finally {
    if (activeOp === run) activeOp = null;
  }
}

export async function runWebDavAutoSyncOnStartup(opts?: {
  password?: string;
  transport?: WebDavTransport;
}): Promise<WebDavSyncResult> {
  const cfg = getEffectiveConfig();
  if (!cfg.enabled || !cfg.autoSync) {
    return { ok: true, action: "noop", message: L("未启用自动同步", "Auto-sync disabled") };
  }
  const password = opts?.password ?? webdavPassword();
  const validation = validateWebDavConfig(cfg, password);
  if (!validation.ok) {
    return {
      ok: false,
      action: "noop",
      message: validation.error || L("WebDAV 配置不完整", "WebDAV configuration incomplete"),
    };
  }

  const transport = opts?.transport ?? defaultWebDavTransport;
  try {
    const remote = await webdavGetJson(cfg, password, transport);
    if (!remote.found) {
      return await pushConfigToWebDav({ password, transport, action: "auto", silent: true });
    }
    const remotePayload = parseWebDavPayload(remote.text);
    const localSnap = buildWebDavSnapshot({
      includeSecrets: cfg.includeSecrets,
      syncMcp: cfg.syncMcp,
      syncMemory: cfg.syncMemory,
    });

    if (remotePayload.revision && remotePayload.revision === localSnap.revision) {
      setWebDavConfig({
        lastSyncAt: Date.now(),
        lastSyncAction: "auto",
        lastSyncRevision: localSnap.revision,
        lastSyncError: "",
      });
      return {
        ok: true,
        action: "noop",
        revision: localSnap.revision,
        message: L("配置已与云端一致", "Already up to date with cloud"),
      };
    }

    const lastRev = cfg.lastSyncRevision;
    if (lastRev && localSnap.revision === lastRev && remotePayload.revision !== lastRev) {
      return await pullConfigFromWebDav({ password, transport, action: "auto", silent: true });
    }
    if (lastRev && remotePayload.revision === lastRev && localSnap.revision !== lastRev) {
      return await pushConfigToWebDav({ password, transport, action: "auto", silent: true });
    }
    // Diverged or first sync: prefer newer exported timestamp with a 5s buffer
    if (remotePayload.exportedAt > (cfg.lastSyncAt ?? 0) + 5_000) {
      return await pullConfigFromWebDav({ password, transport, action: "auto", silent: true });
    }
    return await pushConfigToWebDav({ password, transport, action: "auto", silent: true });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    setWebDavConfig({ lastSyncError: reason });
    logEvent({
      level: "warn",
      module: "system",
      event: "webdav.sync",
      ok: false,
      msg: "WebDAV startup auto-sync failed",
      data: { error: reason },
    });
    return { ok: false, action: "noop", message: L(`自动同步失败：${reason}`, `Auto-sync failed: ${reason}`) };
  }
}

function scheduleAutoPush(): void {
  if (applyingRemoteSnapshot) return;
  const cfg = getEffectiveConfig();
  if (!cfg.enabled || !cfg.autoSync) return;
  if (!validateWebDavConfig(cfg, webdavPassword()).ok) return;
  if (autoPushTimer) clearTimeout(autoPushTimer);
  autoPushTimer = setTimeout(() => {
    autoPushTimer = null;
    void pushConfigToWebDav({ action: "auto", silent: true });
  }, AUTO_PUSH_DEBOUNCE_MS);
}

function didNonWebDavSettingsChange(next: HaloSettings, prev: HaloSettings): boolean {
  return (
    JSON.stringify(stripWebDavFromSettings(next)) !== JSON.stringify(stripWebDavFromSettings(prev))
  );
}

export function initWebDavAutoSync(): void {
  if (unsubSettings || unsubMcp || unsubMemory) return;
  unsubSettings = onSettingsPersisted((next, prev) => {
    if (didNonWebDavSettingsChange(next, prev)) {
      scheduleAutoPush();
    }
  });
  unsubMcp = onMcpServersPersisted(() => {
    if (getEffectiveConfig().syncMcp) {
      scheduleAutoPush();
    }
  });
  unsubMemory = onMemoryPersisted(() => {
    if (getEffectiveConfig().syncMemory) {
      scheduleAutoPush();
    }
  });
}

export function stopWebDavAutoSync(): void {
  if (autoPushTimer) {
    clearTimeout(autoPushTimer);
    autoPushTimer = null;
  }
  unsubSettings?.();
  unsubSettings = null;
  unsubMcp?.();
  unsubMcp = null;
  unsubMemory?.();
  unsubMemory = null;
}
