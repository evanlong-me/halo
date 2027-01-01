import { Notifications, openUrl, signal, Storage } from "nsh";
import { checkForPackage, checkForUpdate, downloadPackage, downloadUpdate, installAndRestart, installOnQuit, restartToPackage, runningPackage, shellInfo, type AppUpdate, type PackageUpdate } from "nsh/updater";
import { L } from "../../../i18n";
import { connect as connectWebSocket, type WebSocketConnection } from "websocket";
import {
  DEFAULT_PUSH_URL,
  MAX_SILENT_DOWNLOAD_RETRIES,
  PREFS_STORAGE_KEY,
  SILENT_RETRY_BACKOFF_MS,
  UPDATE_NOTIFICATION_ID,
  type PersistedUpdaterPrefs,
  type PushReleaseEvent,
  type UpdateBannerState,
  type UpdaterAdapters,
  type UpdaterSocketLike,
  type VersionSummary,
} from "./types";

export const defaultAdapters: UpdaterAdapters = {
  checkForUpdate: (opts) => checkForUpdate(opts),
  checkForPackage: (opts) => checkForPackage(opts),
  downloadUpdate: (onProgress, opts) => downloadUpdate(onProgress, opts),
  downloadPackage: (onProgress) => downloadPackage(onProgress),
  installAndRestart: () => installAndRestart(),
  installOnQuit: () => installOnQuit(),
  restartToPackage: () => restartToPackage(),
  runningPackage: () => runningPackage(),
  shellInfo: () => shellInfo(),
  openUrl: (url) => openUrl(url),
  connectWebSocket: (url) => connectWebSocket(url) as Promise<WebSocketConnection>,
  showNotification: async ({ id, title, body }) => {
    try {
      const perm = await Notifications.permission();
      if (perm === "granted") {
        await Notifications.show({ id, title, body });
      }
    } catch {
      // Notifications are optional; never break update flow.
    }
  },
  storageGet: (key) => Storage.getItem(key),
  storageSet: (key, value) => Storage.setItem(key, value),
  now: () => Date.now(),
  stallTimeoutMs: 90_000,
  restartTimeoutMs: 15_000,
  beforeRestartTimeoutMs: 1_500,
  startupDelayMs: 3_500,
  eventCooldownMs: 15_000,
  pushPingIntervalMs: 45_000,
  pushPongTimeoutMs: 12_000,
  pushSyncIdleMs: 120_000,
  pushManifestRetryDelayMs: 1_500,
  pushBaseReconnectMs: 5_000,
  pushMaxReconnectMs: 5 * 60_000,
  wakeReconnectDebounceMs: 15_000,
};


export const updaterCtx = {
  adapters: { ...defaultAdapters } as UpdaterAdapters,
  pendingPackage: null as PackageUpdate | null,
  pendingShellUpdate: null as AppUpdate | null,
  readyReleaseKey: null as string | null,
  skippedReleaseKey: null as string | null,
  dismissedReleaseKey: null as string | null,
  deferredPromptReleaseKey: null as string | null,
  lastHandledPushKey: null as string | null,
  lastEventCheckAt: 0,
  inFlightCheck: null as Promise<boolean> | null,
  inFlightDownload: null as Promise<boolean> | null,
  inFlightInstall: false,
  activeDownloadAbort: null as AbortController | null,
  activeDownloadCancelReject: null as ((err: Error) => void) | null,
  failureStateByKey: new Map<string, { count: number; nextRetryAt: number }>(),
  engineStarted: false,
  engineIsBusy: (() => false) as () => boolean,
  engineBeforeRestart: (() => undefined) as () => Promise<void> | void,
  enginePushUrl: DEFAULT_PUSH_URL,
  startupTimer: null as ReturnType<typeof setTimeout> | null,
  notificationUnsub: null as (() => void) | null,
  pushGeneration: 0,
  activeSocket: null as UpdaterSocketLike | null,
  pushReconnectTimer: null as ReturnType<typeof setTimeout> | null,
  pushPingTimer: null as ReturnType<typeof setInterval> | null,
  pushPongTimeoutTimer: null as ReturnType<typeof setTimeout> | null,
  lastServerActivityAt: 0,
  pushReconnectAttempt: 0,
  lastWakeReconnectAt: 0,
  prefsLoaded: false,
};

export function createInitialState(): UpdateBannerState {
  return {
    status: "idle",
    track: null,
    progress: 0,
    receivedBytes: 0,
    totalBytes: 0,
    canInstall: true,
    installOnQuitArmed: false,
    message: L("已是最新版本", "Up to date"),
    pushStatus: "disconnected",
  };
}

export const updateState = signal<UpdateBannerState>(createInitialState());
export const updatePromptOpen = signal<boolean>(false);

export function buildReleaseKey(
  track: "package" | "shell",
  version: string,
  build?: number | null,
): string {
  const clean = version.trim().replace(/^v/i, "");
  if (track === "package" && typeof build === "number" && Number.isFinite(build) && build > 0) {
    return `package:${clean}:${Math.trunc(build)}`;
  }
  return `shell:${clean}`;
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((part) => {
        const n = Number.parseInt(part, 10);
        return Number.isFinite(n) ? n : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function formatUpdateVersionLabel(version?: string, build?: number | null): string {
  const clean = (version ?? "").trim().replace(/^v/i, "");
  if (!clean) return "";
  if (typeof build === "number" && Number.isFinite(build) && build > 1) {
    return `v${clean} (${Math.trunc(build)})`;
  }
  return `v${clean}`;
}

export function getCurrentVersionSummary(): VersionSummary {
  try {
    const shell = updaterCtx.adapters.shellInfo();
    const pkg = updaterCtx.adapters.runningPackage();
    const activeVer = pkg?.version ?? shell.version ?? "0.1.0";
    const activeBuild = pkg?.build ?? shell.build ?? 1;
    return {
      shellVersion: shell.version ?? "0.1.0",
      shellBuild: shell.build ?? null,
      packageVersion: pkg?.version ?? null,
      packageBuild: pkg?.build ?? null,
      nshVersion: shell.nshVersion,
      packagesSupported: shell.packages,
      displayVersion: activeBuild > 1 ? `v${activeVer} (${activeBuild})` : `v${activeVer}`,
    };
  } catch {
    return {
      shellVersion: "0.1.0",
      shellBuild: 1,
      packageVersion: null,
      packageBuild: null,
      nshVersion: "dev",
      packagesSupported: false,
      displayVersion: "v0.1.0",
    };
  }
}

export function isRemoteReleaseNewer(
  remote: Pick<PushReleaseEvent, "track" | "version" | "build">,
  current: VersionSummary = getCurrentVersionSummary(),
): boolean {
  if (!remote.version || !remote.version.trim()) return false;
  if (remote.track === "shell") {
    return compareSemver(remote.version, current.shellVersion) > 0;
  }
  if (!current.packagesSupported) {
    return false;
  }
  const activeBuild = current.packageBuild ?? current.shellBuild ?? 1;
  const activeVersion = current.packageVersion ?? current.shellVersion;
  if (typeof remote.build === "number" && Number.isFinite(remote.build)) {
    if (Math.trunc(remote.build) > activeBuild) return true;
    if (Math.trunc(remote.build) < activeBuild) return false;
  }
  return compareSemver(remote.version, activeVersion) > 0;
}

export async function ensurePrefsLoaded(): Promise<void> {
  if (updaterCtx.prefsLoaded) return;
  updaterCtx.prefsLoaded = true;
  try {
    const raw = await updaterCtx.adapters.storageGet(PREFS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<PersistedUpdaterPrefs>;
    if (typeof parsed.skippedReleaseKey === "string" && parsed.skippedReleaseKey.trim()) {
      updaterCtx.skippedReleaseKey = parsed.skippedReleaseKey.trim();
    }
  } catch {
    // Ignore corrupt preference data.
  }
}

export async function persistPrefs(): Promise<void> {
  try {
    const payload: PersistedUpdaterPrefs = { skippedReleaseKey: updaterCtx.skippedReleaseKey };
    await updaterCtx.adapters.storageSet(PREFS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage write errors.
  }
}

export function formatFriendlyUpdateError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const low = raw.toLowerCase();
  if (low.includes("abort") || low.includes("cancel")) {
    return L("已取消更新下载", "Update download cancelled");
  }
  if (low.includes("stall") || low.includes("timed out") || low.includes("timeout")) {
    return L("网络连接超时，请检查网络后重试", "Network timed out — please check your connection");
  }
  if (low.includes("signature") || low.includes("verify") || low.includes("sha256")) {
    return L(
      "安装包校验失败，为安全起见已中止",
      "Update package verification failed and was aborted",
    );
  }
  if (low.includes("permission") || low.includes("access") || low.includes("read-only")) {
    return L(
      "当前安装目录不可写入，请前往官网下载安装包",
      "Install directory is not writable — download from the website",
    );
  }
  if (low.includes("network") || low.includes("dns") || low.includes("connect") || low.includes("fetch")) {
    return L("暂时无法连接更新服务器，请稍后重试", "Cannot reach the update server right now");
  }
  return fallback;
}

export function canAttemptSilentDownload(releaseKey: string): boolean {
  const rec = updaterCtx.failureStateByKey.get(releaseKey);
  if (!rec) return true;
  if (rec.count >= MAX_SILENT_DOWNLOAD_RETRIES) return false;
  return updaterCtx.adapters.now() >= rec.nextRetryAt;
}

export function recordSilentDownloadFailure(releaseKey: string): void {
  const prev = updaterCtx.failureStateByKey.get(releaseKey);
  const count = (prev?.count ?? 0) + 1;
  const backoffIdx = Math.min(count - 1, SILENT_RETRY_BACKOFF_MS.length - 1);
  const nextRetryAt = updaterCtx.adapters.now() + SILENT_RETRY_BACKOFF_MS[backoffIdx];
  updaterCtx.failureStateByKey.set(releaseKey, { count, nextRetryAt });
}

export function clearDownloadFailure(releaseKey?: string): void {
  if (releaseKey) {
    updaterCtx.failureStateByKey.delete(releaseKey);
  }
}

export function shouldOpenPromptForRelease(releaseKey: string | undefined, force = false): boolean {
  if (!releaseKey) return false;
  if (force) return true;
  if (updaterCtx.skippedReleaseKey && updaterCtx.skippedReleaseKey === releaseKey) return false;
  if (updaterCtx.dismissedReleaseKey && updaterCtx.dismissedReleaseKey === releaseKey) return false;
  return true;
}

export function presentUpdatePromptIfAllowed(opts?: { force?: boolean; sendSystemNotification?: boolean }): void {
  const st = updateState();
  const force = Boolean(opts?.force);
  if (!shouldOpenPromptForRelease(st.releaseKey, force)) {
    return;
  }

  if (!force && updaterCtx.engineIsBusy()) {
    updaterCtx.deferredPromptReleaseKey = st.releaseKey ?? null;
    return;
  }

  updaterCtx.deferredPromptReleaseKey = null;
  updatePromptOpen.set(true);

  if (opts?.sendSystemNotification && st.status === "ready") {
    const label = formatUpdateVersionLabel(st.version, st.build) || L("新版本", "New version");
    const body = st.notes?.trim()
      ? L(
          `${label} 已下载完成：${st.notes.trim().slice(0, 80)}`,
          `${label} downloaded: ${st.notes.trim().slice(0, 80)}`,
        )
      : L(
          `${label} 已在后台准备就绪，点击重启即可生效。`,
          `${label} is ready in the background — restart to apply.`,
        );
    void updaterCtx.adapters.showNotification({
      id: UPDATE_NOTIFICATION_ID,
      title: L("Halo 新版本已就绪", "Halo Update Ready"),
      body,
    });
  }
}

/**
 * Called reactively when Halo transitions from busy -> idle (e.g. task finished or voice call ended).
 * If a downloaded update was politely waiting to notify the user, opens the install prompt once.
 */
