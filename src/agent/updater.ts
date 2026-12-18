/**
 * Event-Driven Dual-Track Auto-Updater for Halo (`nsh/updater` + real-time WebSocket push).
 *
 * Complete closed loop:
 *   1. Event-driven detection (startup once, real-time server WebSocket push, or manual click — NO blind polling loop)
 *   2. Silent background download for BOTH Track A (`.nshpkg` hot code) and Track B (full native shell `.tar.gz`)
 *   3. Dedicated non-intrusive install prompt window (`UpdatePromptWindow`) deferred politely if user is mid-task/call
 *   4. Clean, timeout-guarded restart (`restartToPackage` / `installAndRestart`) with graceful voice/task teardown
 */

import { Notifications, openUrl, signal, Storage } from "nsh";
import {
  checkForPackage,
  checkForUpdate,
  downloadPackage,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  restartToPackage,
  runningPackage,
  shellInfo,
  type AppUpdate,
  type DownloadUpdateOptions,
  type PackageUpdate,
  type RunningPackage,
  type ShellInfo,
  type UpdateProgress,
} from "nsh/updater";
import { connect as connectWebSocket, type WebSocketConnection } from "websocket";
import { saveSettings, settings } from "../llm/providers";

export type UpdateStateKind =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

export type UpdateTrack = "package" | "shell" | null;
export type UpdatePushStatus = "disconnected" | "connecting" | "connected";
export type UpdateTriggerSource = "startup" | "push" | "manual";

export interface PushReleaseEvent {
  type: "release";
  releaseKey: string;
  track: "shell" | "package";
  version: string;
  build: number | null;
  notes?: string;
  publishedAt?: string;
  source?: string;
  manifestUrl?: string;
  etag?: string | null;
}

export type PushServerMessage =
  | {
      type: "hello";
      connectedAt?: string;
      latest?: PushReleaseEvent | null;
    }
  | {
      type: "release";
      event?: PushReleaseEvent | null;
    };

export interface VersionSummary {
  shellVersion: string;
  shellBuild: number | null;
  packageVersion: string | null;
  packageBuild: number | null;
  nshVersion: string;
  packagesSupported: boolean;
  displayVersion: string;
}

export interface UpdateBannerState {
  status: UpdateStateKind;
  track: UpdateTrack;
  releaseKey?: string;
  version?: string;
  build?: number;
  notes?: string;
  downloadUrl?: string;
  progress: number; // 0..1
  receivedBytes: number;
  totalBytes: number;
  canInstall: boolean;
  installOnQuitArmed: boolean;
  message: string;
  detail?: string;
  lastCheckedAt?: number;
  lastTrigger?: UpdateTriggerSource;
  pushStatus: UpdatePushStatus;
}

export interface CheckUpdateOptions {
  quiet?: boolean;
  reason?: UpdateTriggerSource;
  expectedReleaseKey?: string;
  bypassCooldown?: boolean;
}

export interface DownloadUpdateFlowOptions {
  restartImmediately?: boolean;
  openPromptWhenReady?: boolean;
  silent?: boolean;
}

export interface UpdateEngineOptions {
  isBusy?: () => boolean;
  beforeRestart?: () => Promise<void> | void;
  pushUrl?: string;
}

export interface UpdaterSocketLike {
  read(): Promise<string | Uint8Array | null>;
  write(data: string | Uint8Array): Promise<void>;
  close(code?: number | null, reason?: string | null): Promise<void>;
}

export interface UpdaterAdapters {
  checkForUpdate: (options?: { locale?: string | null } | null) => Promise<AppUpdate | null>;
  checkForPackage: (options?: { locale?: string | null } | null) => Promise<PackageUpdate | null>;
  downloadUpdate: (
    onProgress?: ((progress: UpdateProgress) => void) | null,
    options?: DownloadUpdateOptions | null,
  ) => Promise<void>;
  downloadPackage: (onProgress?: ((progress: UpdateProgress) => void) | null) => Promise<void>;
  installAndRestart: () => Promise<void>;
  installOnQuit: () => Promise<void>;
  restartToPackage: () => Promise<void>;
  runningPackage: () => RunningPackage | null;
  shellInfo: () => ShellInfo;
  openUrl: (url: string) => Promise<{ opened: boolean }>;
  connectWebSocket: (url: string) => Promise<UpdaterSocketLike>;
  showNotification: (opts: { id: string; title: string; body: string }) => Promise<void>;
  storageGet: (key: string) => Promise<string | null>;
  storageSet: (key: string, value: string) => Promise<void>;
  now: () => number;
  stallTimeoutMs: number;
  restartTimeoutMs: number;
  beforeRestartTimeoutMs: number;
  startupDelayMs: number;
  eventCooldownMs: number;
  pushPingIntervalMs: number;
  pushPongTimeoutMs: number;
  pushSyncIdleMs: number;
  pushManifestRetryDelayMs: number;
  pushBaseReconnectMs: number;
  pushMaxReconnectMs: number;
  wakeReconnectDebounceMs: number;
}

const DEFAULT_PUSH_URL = "wss://halo.evanlong.me/updates/events";
const PREFS_STORAGE_KEY = "halo.updater.prefs.v1";
const UPDATE_NOTIFICATION_ID = "halo-update-ready";
const MAX_SILENT_DOWNLOAD_RETRIES = 3;
const SILENT_RETRY_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;

interface PersistedUpdaterPrefs {
  skippedReleaseKey: string | null;
}

const defaultAdapters: UpdaterAdapters = {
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

let adapters: UpdaterAdapters = { ...defaultAdapters };

function createInitialState(): UpdateBannerState {
  return {
    status: "idle",
    track: null,
    progress: 0,
    receivedBytes: 0,
    totalBytes: 0,
    canInstall: true,
    installOnQuitArmed: false,
    message: "已是最新版本",
    pushStatus: "disconnected",
  };
}

export const updateState = signal<UpdateBannerState>(createInitialState());
export const updatePromptOpen = signal<boolean>(false);

let pendingPackage: PackageUpdate | null = null;
let pendingShellUpdate: AppUpdate | null = null;
let readyReleaseKey: string | null = null;
let skippedReleaseKey: string | null = null;
let dismissedReleaseKey: string | null = null;
let deferredPromptReleaseKey: string | null = null;
let lastHandledPushKey: string | null = null;
let lastEventCheckAt = 0;

let inFlightCheck: Promise<boolean> | null = null;
let inFlightDownload: Promise<boolean> | null = null;
let inFlightInstall = false;
let activeDownloadAbort: AbortController | null = null;
let activeDownloadCancelReject: ((err: Error) => void) | null = null;

const failureStateByKey = new Map<string, { count: number; nextRetryAt: number }>();

let engineStarted = false;
let engineIsBusy: () => boolean = () => false;
let engineBeforeRestart: () => Promise<void> | void = () => undefined;
let enginePushUrl = DEFAULT_PUSH_URL;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let notificationUnsub: (() => void) | null = null;

// WebSocket push connection state
let pushGeneration = 0;
let activeSocket: UpdaterSocketLike | null = null;
let pushReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pushPingTimer: ReturnType<typeof setInterval> | null = null;
let pushPongTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
let lastServerActivityAt = 0;
let pushReconnectAttempt = 0;
let lastWakeReconnectAt = 0;
let prefsLoaded = false;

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
    const shell = adapters.shellInfo();
    const pkg = adapters.runningPackage();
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

async function ensurePrefsLoaded(): Promise<void> {
  if (prefsLoaded) return;
  prefsLoaded = true;
  try {
    const raw = await adapters.storageGet(PREFS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<PersistedUpdaterPrefs>;
    if (typeof parsed.skippedReleaseKey === "string" && parsed.skippedReleaseKey.trim()) {
      skippedReleaseKey = parsed.skippedReleaseKey.trim();
    }
  } catch {
    // Ignore corrupt preference data.
  }
}

async function persistPrefs(): Promise<void> {
  try {
    const payload: PersistedUpdaterPrefs = { skippedReleaseKey };
    await adapters.storageSet(PREFS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage write errors.
  }
}

function formatFriendlyUpdateError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const low = raw.toLowerCase();
  if (low.includes("abort") || low.includes("cancel")) {
    return "已取消更新下载";
  }
  if (low.includes("stall") || low.includes("timed out") || low.includes("timeout")) {
    return "网络连接超时，请检查网络后重试";
  }
  if (low.includes("signature") || low.includes("verify") || low.includes("sha256")) {
    return "安装包校验失败，为安全起见已中止";
  }
  if (low.includes("permission") || low.includes("access") || low.includes("read-only")) {
    return "当前安装目录不可写入，请前往官网下载安装包";
  }
  if (low.includes("network") || low.includes("dns") || low.includes("connect") || low.includes("fetch")) {
    return "暂时无法连接更新服务器，请稍后重试";
  }
  return fallback;
}

function canAttemptSilentDownload(releaseKey: string): boolean {
  const rec = failureStateByKey.get(releaseKey);
  if (!rec) return true;
  if (rec.count >= MAX_SILENT_DOWNLOAD_RETRIES) return false;
  return adapters.now() >= rec.nextRetryAt;
}

function recordSilentDownloadFailure(releaseKey: string): void {
  const prev = failureStateByKey.get(releaseKey);
  const count = (prev?.count ?? 0) + 1;
  const backoffIdx = Math.min(count - 1, SILENT_RETRY_BACKOFF_MS.length - 1);
  const nextRetryAt = adapters.now() + SILENT_RETRY_BACKOFF_MS[backoffIdx];
  failureStateByKey.set(releaseKey, { count, nextRetryAt });
}

function clearDownloadFailure(releaseKey?: string): void {
  if (releaseKey) {
    failureStateByKey.delete(releaseKey);
  }
}

function shouldOpenPromptForRelease(releaseKey: string | undefined, force = false): boolean {
  if (!releaseKey) return false;
  if (force) return true;
  if (skippedReleaseKey && skippedReleaseKey === releaseKey) return false;
  if (dismissedReleaseKey && dismissedReleaseKey === releaseKey) return false;
  return true;
}

function presentUpdatePromptIfAllowed(opts?: { force?: boolean; sendSystemNotification?: boolean }): void {
  const st = updateState();
  const force = Boolean(opts?.force);
  if (!shouldOpenPromptForRelease(st.releaseKey, force)) {
    return;
  }

  if (!force && engineIsBusy()) {
    deferredPromptReleaseKey = st.releaseKey ?? null;
    return;
  }

  deferredPromptReleaseKey = null;
  updatePromptOpen.set(true);

  if (opts?.sendSystemNotification && st.status === "ready") {
    const label = formatUpdateVersionLabel(st.version, st.build) || "新版本";
    const body = st.notes?.trim()
      ? `${label} 已下载完成：${st.notes.trim().slice(0, 80)}`
      : `${label} 已在后台准备就绪，点击重启即可生效。`;
    void adapters.showNotification({
      id: UPDATE_NOTIFICATION_ID,
      title: "Halo 新版本已就绪",
      body,
    });
  }
}

/**
 * Called reactively when Halo transitions from busy -> idle (e.g. task finished or voice call ended).
 * If a downloaded update was politely waiting to notify the user, opens the install prompt once.
 */
export function flushDeferredUpdatePrompt(): void {
  if (!deferredPromptReleaseKey) return;
  if (engineIsBusy()) return;
  const st = updateState();
  if (
    (st.status === "ready" || (st.status === "available" && !st.canInstall)) &&
    st.releaseKey === deferredPromptReleaseKey
  ) {
    presentUpdatePromptIfAllowed({ force: false, sendSystemNotification: st.status === "ready" });
  } else {
    deferredPromptReleaseKey = null;
  }
}

export function openUpdatePrompt(): void {
  const st = updateState();
  if (
    st.status === "available" ||
    st.status === "downloading" ||
    st.status === "ready" ||
    st.status === "installing" ||
    st.status === "error"
  ) {
    deferredPromptReleaseKey = null;
    updatePromptOpen.set(true);
  }
}

export function dismissUpdatePromptLater(): void {
  const st = updateState();
  if (st.releaseKey && (st.status === "ready" || st.status === "available")) {
    dismissedReleaseKey = st.releaseKey;
  }
  deferredPromptReleaseKey = null;
  updatePromptOpen.set(false);
}

export async function skipCurrentUpdateVersion(): Promise<void> {
  const st = updateState();
  if (st.releaseKey) {
    skippedReleaseKey = st.releaseKey;
    dismissedReleaseKey = st.releaseKey;
    await persistPrefs();
  }
  deferredPromptReleaseKey = null;
  updatePromptOpen.set(false);
  if (st.status === "available" || st.status === "ready") {
    readyReleaseKey = null;
    pendingPackage = null;
    pendingShellUpdate = null;
    updateState.set({
      ...createInitialState(),
      status: "up_to_date",
      message: "已跳过该版本，有更新版本时会再提醒",
      lastCheckedAt: st.lastCheckedAt,
      pushStatus: st.pushStatus,
    });
  }
}

export async function openManualDownloadPage(): Promise<void> {
  const url = updateState().downloadUrl || "https://halo.evanlong.me";
  await adapters.openUrl(url).catch(() => undefined);
}

export function cancelActiveDownload(): void {
  if (updateState().status !== "downloading") return;
  if (activeDownloadAbort) {
    activeDownloadAbort.abort();
    activeDownloadAbort = null;
  }
  if (activeDownloadCancelReject) {
    activeDownloadCancelReject(new Error("download_cancelled"));
    activeDownloadCancelReject = null;
  }
}

export async function checkForHaloUpdates(opts?: CheckUpdateOptions): Promise<boolean> {
  await ensurePrefsLoaded();

  const quiet = Boolean(opts?.quiet);
  const reason: UpdateTriggerSource = opts?.reason ?? (quiet ? "startup" : "manual");
  const now = adapters.now();
  const current = updateState();

  // Never interrupt an active download or restart.
  if (current.status === "downloading" || current.status === "installing") {
    if (!quiet) {
      updatePromptOpen.set(true);
    }
    return false;
  }

  // Strict single-flight deduplication: concurrent checks share the same promise.
  if (inFlightCheck) {
    return inFlightCheck;
  }

  // Anti-loop cooldown for background/event checks (manual checks and explicit push events bypass cooldown).
  const isBypassed = Boolean(
    opts?.bypassCooldown ||
      (reason === "push" && opts?.expectedReleaseKey && opts.expectedReleaseKey !== lastHandledPushKey),
  );
  if (quiet && !isBypassed && lastEventCheckAt > 0 && now - lastEventCheckAt < adapters.eventCooldownMs) {
    return false;
  }

  const runCheck = async (): Promise<boolean> => {
    const checkStartedAt = adapters.now();
    lastEventCheckAt = checkStartedAt;

    if (!quiet) {
      updateState.set({
        ...updateState(),
        status: "checking",
        detail: undefined,
        message: "正在检查新版本…",
        lastTrigger: reason,
      });
    }

    try {
      // Track B first: Full native shell update (`version` semver bump).
      let appUpdate: AppUpdate | null = null;
      try {
        appUpdate = await adapters.checkForUpdate({ locale: "zh-CN" });
      } catch (err) {
        const m = (err instanceof Error ? err.message : String(err)).toLowerCase();
        // Hot-only manifests leave `platforms: {}` — treat as no shell update.
        if (
          m.includes("platform") ||
          m.includes("target") ||
          m.includes("not found") ||
          m.includes("no update")
        ) {
          appUpdate = null;
        } else if (!quiet) {
          throw err;
        } else {
          return false;
        }
      }

      if (appUpdate) {
        const releaseKey = buildReleaseKey("shell", appUpdate.version, null);

        // Respect skipped version during background checks (manual check always surfaces it).
        if (quiet && skippedReleaseKey === releaseKey) {
          updateState.set({ ...updateState(), lastCheckedAt: checkStartedAt });
          return false;
        }

        // Preserve already-downloaded `ready` state for the exact same release!
        if (readyReleaseKey === releaseKey && updateState().status === "ready") {
          pendingShellUpdate = appUpdate;
          updateState.set({
            ...updateState(),
            notes: appUpdate.notes?.trim() || updateState().notes,
            lastCheckedAt: checkStartedAt,
            lastTrigger: reason,
          });
          if (!quiet) {
            presentUpdatePromptIfAllowed({ force: true });
          }
          return true;
        }

        pendingShellUpdate = appUpdate;
        pendingPackage = null;
        readyReleaseKey = null;
        if (!quiet && skippedReleaseKey === releaseKey) {
          skippedReleaseKey = null;
          void persistPrefs();
        }

        const versionLabel = formatUpdateVersionLabel(appUpdate.version, null);
        updateState.set({
          ...updateState(),
          status: "available",
          track: "shell",
          releaseKey,
          version: appUpdate.version,
          build: undefined,
          notes: appUpdate.notes?.trim() || undefined,
          downloadUrl: appUpdate.url,
          progress: 0,
          receivedBytes: 0,
          totalBytes: 0,
          canInstall: appUpdate.canInstall,
          installOnQuitArmed: false,
          message: `发现新版本 ${versionLabel}`,
          detail: appUpdate.canInstall ? "完整版本更新（支持后台下载）" : "需要手动下载安装包",
          lastCheckedAt: checkStartedAt,
          lastTrigger: reason,
        });

        if (!quiet || !appUpdate.canInstall) {
          presentUpdatePromptIfAllowed({ force: !quiet });
        }
        return true;
      }

      // Track A: Hot-code `.nshpkg` package update (keeps macOS TCC permissions 100% untouched).
      let pkgUpdate: PackageUpdate | null = null;
      try {
        pkgUpdate = await adapters.checkForPackage({ locale: "zh-CN" });
      } catch {
        pkgUpdate = null;
      }

      if (pkgUpdate) {
        const releaseKey = buildReleaseKey("package", pkgUpdate.version, pkgUpdate.build);

        if (quiet && skippedReleaseKey === releaseKey) {
          updateState.set({ ...updateState(), lastCheckedAt: checkStartedAt });
          return false;
        }

        if (readyReleaseKey === releaseKey && updateState().status === "ready") {
          pendingPackage = pkgUpdate;
          updateState.set({
            ...updateState(),
            notes: pkgUpdate.notes?.trim() || updateState().notes,
            lastCheckedAt: checkStartedAt,
            lastTrigger: reason,
          });
          if (!quiet) {
            presentUpdatePromptIfAllowed({ force: true });
          }
          return true;
        }

        pendingPackage = pkgUpdate;
        pendingShellUpdate = null;
        readyReleaseKey = null;
        if (!quiet && skippedReleaseKey === releaseKey) {
          skippedReleaseKey = null;
          void persistPrefs();
        }

        const versionLabel = formatUpdateVersionLabel(pkgUpdate.version, pkgUpdate.build);
        updateState.set({
          ...updateState(),
          status: "available",
          track: "package",
          releaseKey,
          version: pkgUpdate.version,
          build: pkgUpdate.build,
          notes: pkgUpdate.notes?.trim() || undefined,
          downloadUrl: undefined,
          progress: 0,
          receivedBytes: 0,
          totalBytes: pkgUpdate.size ?? 0,
          canInstall: true,
          installOnQuitArmed: false,
          message: `发现新版本 ${versionLabel}`,
          detail: "极速热更新（保留所有系统权限）",
          lastCheckedAt: checkStartedAt,
          lastTrigger: reason,
        });

        if (!quiet) {
          presentUpdatePromptIfAllowed({ force: true });
        }
        return true;
      }

      // Up to date — never wipe an already-ready state unless somehow neither exists.
      pendingPackage = null;
      pendingShellUpdate = null;
      readyReleaseKey = null;
      if (!quiet) {
        updateState.set({
          ...updateState(),
          status: "up_to_date",
          track: null,
          releaseKey: undefined,
          version: undefined,
          build: undefined,
          notes: undefined,
          downloadUrl: undefined,
          progress: 0,
          receivedBytes: 0,
          totalBytes: 0,
          canInstall: true,
          installOnQuitArmed: false,
          message: "已是最新版本",
          detail: undefined,
          lastCheckedAt: checkStartedAt,
          lastTrigger: reason,
        });
      } else {
        const prev = updateState();
        updateState.set({
          ...prev,
          status: prev.status === "available" ? "up_to_date" : prev.status,
          lastCheckedAt: checkStartedAt,
        });
      }
      return false;
    } catch (err) {
      if (!quiet) {
        updateState.set({
          ...updateState(),
          status: "error",
          message: formatFriendlyUpdateError(err, "暂时无法检查更新，请稍后重试"),
          detail: undefined,
          lastCheckedAt: checkStartedAt,
          lastTrigger: reason,
        });
      }
      return false;
    }
  };

  inFlightCheck = runCheck().finally(() => {
    inFlightCheck = null;
  });
  return inFlightCheck;
}

export async function downloadAndPrepareUpdate(
  arg?: boolean | DownloadUpdateFlowOptions,
): Promise<boolean> {
  const opts: DownloadUpdateFlowOptions =
    typeof arg === "boolean"
      ? { restartImmediately: arg, openPromptWhenReady: !arg, silent: false }
      : {
          restartImmediately: Boolean(arg?.restartImmediately),
          openPromptWhenReady: arg?.openPromptWhenReady ?? !arg?.restartImmediately,
          silent: Boolean(arg?.silent),
        };

  const st = updateState();
  if (st.status === "installing") {
    return false;
  }

  // Already downloaded & ready for this release — skip redundant download!
  if (st.status === "ready" && st.releaseKey && readyReleaseKey === st.releaseKey) {
    if (opts.restartImmediately) {
      await applyPreparedUpdateNow();
    } else if (opts.openPromptWhenReady) {
      presentUpdatePromptIfAllowed({ force: !opts.silent, sendSystemNotification: opts.silent });
    }
    return true;
  }

  if (inFlightDownload) {
    const ok = await inFlightDownload;
    if (ok && opts.restartImmediately) {
      await applyPreparedUpdateNow();
    }
    return ok;
  }

  const targetKey = st.releaseKey ?? "";
  if (!st.canInstall) {
    if (opts.openPromptWhenReady) {
      presentUpdatePromptIfAllowed({ force: !opts.silent });
    }
    return false;
  }

  if (opts.silent && targetKey && !canAttemptSilentDownload(targetKey)) {
    return false;
  }

  if (!opts.silent) {
    clearDownloadFailure(targetKey);
  }

  const runDownload = async (): Promise<boolean> => {
    const startSnap = updateState();
    const abortCtrl = new AbortController();
    activeDownloadAbort = abortCtrl;

    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    let lastEmitAt = 0;
    let lastEmitRatio = -1;
    let cancelledByUser = false;

    const clearStallTimer = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
    };

    const armStallTimer = (rejectFn: (err: Error) => void) => {
      clearStallTimer();
      stallTimer = setTimeout(() => {
        abortCtrl.abort();
        rejectFn(new Error("download_stalled_timeout"));
      }, adapters.stallTimeoutMs);
    };

    try {
      await new Promise<void>((resolve, reject) => {
        activeDownloadCancelReject = (err: Error) => {
          cancelledByUser = true;
          clearStallTimer();
          reject(err);
        };

        const onProgress = (p: UpdateProgress) => {
          armStallTimer(reject);
          const cur = updateState();
          const total = p.total ?? cur.totalBytes ?? 0;
          const progress = total > 0 ? Math.min(1, p.received / total) : 0;
          const nowMs = adapters.now();
          if (
            nowMs - lastEmitAt < 120 &&
            progress < 1 &&
            Math.abs(progress - lastEmitRatio) < 0.02
          ) {
            return;
          }
          lastEmitAt = nowMs;
          lastEmitRatio = progress;
          updateState.set({
            ...cur,
            status: "downloading",
            progress,
            receivedBytes: p.received,
            totalBytes: total,
            message:
              total > 0
                ? `正在后台下载更新… ${Math.round(progress * 100)}%`
                : `正在后台下载更新… ${Math.max(1, Math.round(p.received / 1024))} KB`,
          });
        };

        armStallTimer(reject);

        if (startSnap.track === "package" && pendingPackage) {
          updateState.set({
            ...startSnap,
            status: "downloading",
            progress: 0,
            detail: "正在后台静默下载热更新包",
            message: "正在后台下载更新…",
          });
          adapters
            .downloadPackage(onProgress)
            .then(() => {
              clearStallTimer();
              if (!cancelledByUser) resolve();
            })
            .catch((err) => {
              clearStallTimer();
              reject(err);
            });
          return;
        }

        if (startSnap.track === "shell" && pendingShellUpdate) {
          updateState.set({
            ...startSnap,
            status: "downloading",
            progress: 0,
            detail: "正在后台静默下载完整版本安装包",
            message: "正在后台下载更新…",
          });
          adapters
            .downloadUpdate(onProgress, { signal: abortCtrl.signal })
            .then(() => {
              clearStallTimer();
              if (!cancelledByUser) resolve();
            })
            .catch((err) => {
              clearStallTimer();
              reject(err);
            });
          return;
        }

        clearStallTimer();
        reject(new Error("no_pending_update"));
      });

      const finishedSnap = updateState();
      const versionLabel = formatUpdateVersionLabel(finishedSnap.version, finishedSnap.build);
      let armedOnQuit = false;
      if (finishedSnap.track === "shell") {
        // Stage shell update on quit as a safety net so even if user postpones, next launch upgrades cleanly.
        armedOnQuit = await adapters
          .installOnQuit()
          .then(() => true)
          .catch(() => false);
      }

      readyReleaseKey = finishedSnap.releaseKey ?? targetKey ?? null;
      clearDownloadFailure(readyReleaseKey ?? undefined);

      updateState.set({
        ...finishedSnap,
        status: "ready",
        progress: 1,
        installOnQuitArmed: armedOnQuit,
        message: `${versionLabel || "新版本"} 已准备就绪，重启后生效`,
        detail:
          finishedSnap.track === "package"
            ? "极速热更新已就绪 · 保留所有系统权限"
            : armedOnQuit
              ? "完整版本已下载完成 · 可立即重启或退出时自动安装"
              : "完整版本已下载完成 · 重启应用即可生效",
      });

      if (opts.restartImmediately) {
        await applyPreparedUpdateNow();
      } else if (opts.openPromptWhenReady) {
        presentUpdatePromptIfAllowed({
          force: !opts.silent,
          sendSystemNotification: Boolean(opts.silent),
        });
      }
      return true;
    } catch (err) {
      clearStallTimer();
      const cur = updateState();
      if (cancelledByUser) {
        updateState.set({
          ...cur,
          status: "available",
          progress: 0,
          receivedBytes: 0,
          message: `发现新版本 ${formatUpdateVersionLabel(cur.version, cur.build)}`,
          detail: "已取消下载，可随时再次更新",
        });
        return false;
      }

      if (opts.silent && targetKey) {
        recordSilentDownloadFailure(targetKey);
        // Silent failure: keep clean `available` state instead of alarming error banner unless manual.
        updateState.set({
          ...cur,
          status: "available",
          progress: 0,
          receivedBytes: 0,
          message: `发现新版本 ${formatUpdateVersionLabel(cur.version, cur.build)}`,
          detail: "后台下载暂未完成，可手动点击更新重试",
        });
        return false;
      }

      updateState.set({
        ...cur,
        status: "error",
        message: formatFriendlyUpdateError(err, "下载更新失败，请稍后重试"),
        detail: cur.version ? `目标版本：${formatUpdateVersionLabel(cur.version, cur.build)}` : undefined,
      });
      return false;
    } finally {
      clearStallTimer();
      activeDownloadAbort = null;
      activeDownloadCancelReject = null;
    }
  };

  inFlightDownload = runDownload().finally(() => {
    inFlightDownload = null;
  });
  return inFlightDownload;
}

export async function applyPreparedUpdateNow(): Promise<boolean> {
  const st = updateState();
  if (inFlightInstall || st.status === "installing") {
    return false;
  }
  if (st.status !== "ready" || !st.track) {
    return false;
  }

  inFlightInstall = true;
  let restartWatchdog: ReturnType<typeof setTimeout> | null = null;

  try {
    updateState.set({
      ...st,
      status: "installing",
      message: "正在应用更新并重启 Halo…",
      detail: "请稍候片刻，Halo 正在安全切换至新版本",
    });

    // Cleanly stop active live voice / background socket with a bounded timeout so restart never hangs.
    stopPushClientOnly();
    await Promise.race([
      Promise.resolve()
        .then(() => engineBeforeRestart())
        .catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, adapters.beforeRestartTimeoutMs)),
    ]);

    const restartPromise =
      st.track === "package" ? adapters.restartToPackage() : adapters.installAndRestart();

    await Promise.race([
      restartPromise,
      new Promise<never>((_, reject) => {
        restartWatchdog = setTimeout(() => {
          reject(new Error("restart_watchdog_timeout"));
        }, adapters.restartTimeoutMs);
      }),
    ]);

    if (restartWatchdog) {
      clearTimeout(restartWatchdog);
      restartWatchdog = null;
    }
    inFlightInstall = false;
    return true;
  } catch (err) {
    if (restartWatchdog) {
      clearTimeout(restartWatchdog);
      restartWatchdog = null;
    }
    inFlightInstall = false;
    const isTimeout = err instanceof Error && err.message === "restart_watchdog_timeout";
    updateState.set({
      ...st,
      status: "ready",
      message: isTimeout
        ? "自动重启等待超时，请重试或手动重启 Halo"
        : formatFriendlyUpdateError(err, "安装更新失败，请重试"),
      detail: "安装包已就绪，再次点击「立即重启并安装」即可重试",
    });
    updatePromptOpen.set(true);
    // Re-enable push client since restart did not terminate the process.
    if (engineStarted && settings().autoUpdateEnabled) {
      connectPushClient();
    }
    return false;
  }
}

/**
 * Runs the unified event-driven flow:
 *   detect (quiet) -> silent background download (both package & shell) -> prompt when idle.
 */
async function runEventDrivenUpdateFlow(opts: {
  reason: UpdateTriggerSource;
  expectedReleaseKey?: string;
  bypassCooldown?: boolean;
}): Promise<boolean> {
  if (!settings().autoUpdateEnabled) return false;
  let found = await checkForHaloUpdates({
    quiet: true,
    reason: opts.reason,
    expectedReleaseKey: opts.expectedReleaseKey,
    bypassCooldown: opts.bypassCooldown,
  });

  // If a real-time push arrived right as R2/CDN flipped `latest.json`, retry once briefly so we never miss it.
  if (!found && opts.reason === "push" && opts.expectedReleaseKey && adapters.pushManifestRetryDelayMs > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, adapters.pushManifestRetryDelayMs));
    if (!settings().autoUpdateEnabled) return false;
    found = await checkForHaloUpdates({
      quiet: true,
      reason: opts.reason,
      expectedReleaseKey: opts.expectedReleaseKey,
      bypassCooldown: true,
    });
  }
  if (!found) return false;

  const st = updateState();
  if (st.status === "ready") {
    presentUpdatePromptIfAllowed({ force: false, sendSystemNotification: false });
    return true;
  }
  if (st.status === "available") {
    if (st.canInstall) {
      const downloaded = await downloadAndPrepareUpdate({
        restartImmediately: false,
        openPromptWhenReady: true,
        silent: true,
      });
      // If background download couldn't complete right now, still surface the install prompt once
      // so a pushed update never silently vanishes behind the tray.
      if (!downloaded && updateState().status === "available") {
        presentUpdatePromptIfAllowed({ force: false, sendSystemNotification: false });
      }
      return downloaded;
    }
    presentUpdatePromptIfAllowed({ force: false, sendSystemNotification: false });
  }
  return true;
}

/**
 * Handles an incoming push notification (from WebSocket `hello` or `release` frame).
 * Fast-filters locally BEFORE making any manifest HTTP request so already-up-to-date,
 * already-ready, skipped, or duplicate push notifications do ZERO redundant checks.
 */
export async function handlePushReleaseEvent(event: PushReleaseEvent | null | undefined): Promise<boolean> {
  if (!event || event.type !== "release" || !event.releaseKey || !event.version) {
    return false;
  }
  await ensurePrefsLoaded();
  if (!settings().autoUpdateEnabled) {
    return false;
  }

  // 1. Fast local version comparison — zero network traffic when already up to date!
  if (!isRemoteReleaseNewer(event)) {
    return false;
  }

  // 2. Deduplicate already-ready, already-skipped, or already-in-progress same release.
  if (readyReleaseKey === event.releaseKey && updateState().status === "ready") {
    lastHandledPushKey = event.releaseKey;
    presentUpdatePromptIfAllowed({ force: false, sendSystemNotification: false });
    return false;
  }
  if (skippedReleaseKey === event.releaseKey) {
    lastHandledPushKey = event.releaseKey;
    return false;
  }
  const isBrandNewPushKey = lastHandledPushKey !== event.releaseKey;
  if (!isBrandNewPushKey && updateState().releaseKey === event.releaseKey) {
    const curStatus = updateState().status;
    if (curStatus === "downloading" || curStatus === "installing" || curStatus === "ready") {
      return false;
    }
    if (!canAttemptSilentDownload(event.releaseKey)) {
      return false;
    }
  }

  lastHandledPushKey = event.releaseKey;
  return runEventDrivenUpdateFlow({
    reason: "push",
    expectedReleaseKey: event.releaseKey,
    bypassCooldown: isBrandNewPushKey,
  });
}

function setPushStatus(next: UpdatePushStatus): void {
  const cur = updateState();
  if (cur.pushStatus !== next) {
    updateState.set({ ...cur, pushStatus: next });
  }
}

function clearPongWatchdog(): void {
  if (pushPongTimeoutTimer) {
    clearTimeout(pushPongTimeoutTimer);
    pushPongTimeoutTimer = null;
  }
}

function armPongWatchdog(gen: number, sock: UpdaterSocketLike): void {
  clearPongWatchdog();
  if (adapters.pushPongTimeoutMs <= 0) return;
  pushPongTimeoutTimer = setTimeout(() => {
    pushPongTimeoutTimer = null;
    if (gen !== pushGeneration || activeSocket !== sock) return;
    // Zombie half-open TCP socket (e.g. after macOS sleep / Wi-Fi switch): force close & reconnect!
    void sock.close(4000, "pong_timeout").catch(() => undefined);
  }, adapters.pushPongTimeoutMs);
}

function stopPushClientOnly(): void {
  pushGeneration += 1;
  clearPongWatchdog();
  if (pushReconnectTimer) {
    clearTimeout(pushReconnectTimer);
    pushReconnectTimer = null;
  }
  if (pushPingTimer) {
    clearInterval(pushPingTimer);
    pushPingTimer = null;
  }
  if (activeSocket) {
    const sock = activeSocket;
    activeSocket = null;
    void sock.close(1000, "client_stop").catch(() => undefined);
  }
  setPushStatus("disconnected");
}

function schedulePushReconnect(gen: number): void {
  if (gen !== pushGeneration) return;
  if (!engineStarted || !settings().autoUpdateEnabled) return;
  if (pushReconnectTimer) return;

  const base = adapters.pushBaseReconnectMs * Math.pow(2, Math.min(pushReconnectAttempt, 6));
  const capped = Math.min(adapters.pushMaxReconnectMs, base);
  const jitter = Math.round(capped * (0.85 + Math.random() * 0.3));
  pushReconnectAttempt += 1;

  pushReconnectTimer = setTimeout(() => {
    pushReconnectTimer = null;
    if (gen === pushGeneration && engineStarted && settings().autoUpdateEnabled) {
      connectPushClient();
    }
  }, jitter);
}

function buildPushSocketUrl(): string {
  const ver = getCurrentVersionSummary();
  const build = ver.packageBuild ?? ver.shellBuild ?? 1;
  const sep = enginePushUrl.includes("?") ? "&" : "?";
  return `${enginePushUrl}${sep}v=${encodeURIComponent(ver.shellVersion)}&b=${encodeURIComponent(String(build))}&platform=macos`;
}

function connectPushClient(): void {
  if (!engineStarted || !settings().autoUpdateEnabled) return;
  if (activeSocket || updateState().pushStatus === "connecting") return;

  if (pushReconnectTimer) {
    clearTimeout(pushReconnectTimer);
    pushReconnectTimer = null;
  }

  const gen = ++pushGeneration;
  setPushStatus("connecting");

  void (async () => {
    let sock: UpdaterSocketLike | null = null;
    try {
      sock = await adapters.connectWebSocket(buildPushSocketUrl());
      if (gen !== pushGeneration || !engineStarted || !settings().autoUpdateEnabled) {
        await sock.close(1000, "superseded").catch(() => undefined);
        return;
      }

      activeSocket = sock;
      pushReconnectAttempt = 0;
      lastServerActivityAt = adapters.now();
      setPushStatus("connected");

      pushPingTimer = setInterval(() => {
        if (gen !== pushGeneration || !activeSocket) return;
        armPongWatchdog(gen, activeSocket);
        void activeSocket.write("ping").catch(() => {
          clearPongWatchdog();
        });
      }, adapters.pushPingIntervalMs);

      while (gen === pushGeneration) {
        const frame = await sock.read();
        if (frame === null) break;
        if (gen !== pushGeneration) break;

        lastServerActivityAt = adapters.now();
        clearPongWatchdog();

        const text =
          typeof frame === "string"
            ? frame.trim()
            : new TextDecoder().decode(frame).trim();
        if (!text || text === "pong") continue;

        let msg: PushServerMessage | null = null;
        try {
          msg = JSON.parse(text) as PushServerMessage;
        } catch {
          continue;
        }

        if (msg?.type === "hello" && msg.latest) {
          void handlePushReleaseEvent(msg.latest);
        } else if (msg?.type === "release" && msg.event) {
          void handlePushReleaseEvent(msg.event);
        }
      }
    } catch {
      // Network offline / sleep / transient drop -> handled cleanly by exponential backoff below.
    } finally {
      clearPongWatchdog();
      if (pushPingTimer && gen === pushGeneration) {
        clearInterval(pushPingTimer);
        pushPingTimer = null;
      }
      if (activeSocket === sock) {
        activeSocket = null;
      }
      if (gen === pushGeneration) {
        setPushStatus("disconnected");
        schedulePushReconnect(gen);
      }
    }
  })();
}

/**
 * Gently nudges WebSocket reconnection or lightweight `sync` probe after macOS sleep/wake or
 * window focus (debounced, never triggers blind HTTP polling).
 */
export function nudgeUpdatePushConnection(): void {
  if (!engineStarted || !settings().autoUpdateEnabled) return;
  const now = adapters.now();
  if (now - lastWakeReconnectAt < adapters.wakeReconnectDebounceMs) return;

  if (updateState().pushStatus === "disconnected") {
    lastWakeReconnectAt = now;
    pushReconnectAttempt = 0;
    connectPushClient();
    return;
  }

  // If supposedly connected but quiet for a while (e.g. after sleep), send a zero-cost `sync`
  // frame with pong watchdog armed so a half-open socket is detected and recycled within seconds.
  if (
    updateState().pushStatus === "connected" &&
    activeSocket &&
    now - lastServerActivityAt >= adapters.pushSyncIdleMs
  ) {
    lastWakeReconnectAt = now;
    const sock = activeSocket;
    armPongWatchdog(pushGeneration, sock);
    void sock.write("sync").catch(() => {
      clearPongWatchdog();
      void sock.close(4000, "sync_write_failed").catch(() => undefined);
    });
  }
}

export function setAutoUpdateEnabled(enabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, autoUpdateEnabled: enabled });
  if (!engineStarted) return;
  if (enabled) {
    pushReconnectAttempt = 0;
    connectPushClient();
  } else {
    stopPushClientOnly();
  }
}

/**
 * Starts the event-driven auto-update engine:
 *  - Loads persisted skipped-version preference
 *  - Connects the real-time WebSocket push channel (zero polling!)
 *  - Runs ONE quiet startup check (skipped if WebSocket hello already caught a newer version)
 *  - Wires notification press -> focus update prompt window
 */
export function startBackgroundUpdateChecks(opts?: UpdateEngineOptions): void {
  if (engineStarted) return;
  engineStarted = true;
  if (opts?.isBusy) engineIsBusy = opts.isBusy;
  if (opts?.beforeRestart) engineBeforeRestart = opts.beforeRestart;
  if (opts?.pushUrl) enginePushUrl = opts.pushUrl;

  void ensurePrefsLoaded();

  try {
    notificationUnsub = Notifications.on("press", (ev) => {
      if (ev.id === UPDATE_NOTIFICATION_ID) {
        openUpdatePrompt();
      }
    });
  } catch {
    notificationUnsub = null;
  }

  if (settings().autoUpdateEnabled) {
    connectPushClient();
    startupTimer = setTimeout(() => {
      startupTimer = null;
      if (!engineStarted || !settings().autoUpdateEnabled) return;
      // If WebSocket `hello` already detected & started downloading/readied an update, skip redundant startup check!
      const st = updateState();
      if (st.status === "downloading" || st.status === "ready" || st.status === "installing") {
        return;
      }
      void runEventDrivenUpdateFlow({ reason: "startup" });
    }, adapters.startupDelayMs);
  }
}

export function stopBackgroundUpdateChecks(): void {
  engineStarted = false;
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (notificationUnsub) {
    notificationUnsub();
    notificationUnsub = null;
  }
  stopPushClientOnly();
}

export function setUpdaterAdaptersForTests(overrides: Partial<UpdaterAdapters>): void {
  adapters = { ...adapters, ...overrides };
}

export function resetUpdaterStateForTests(): void {
  stopBackgroundUpdateChecks();
  adapters = { ...defaultAdapters };
  pendingPackage = null;
  pendingShellUpdate = null;
  readyReleaseKey = null;
  skippedReleaseKey = null;
  dismissedReleaseKey = null;
  deferredPromptReleaseKey = null;
  lastHandledPushKey = null;
  lastEventCheckAt = 0;
  inFlightCheck = null;
  inFlightDownload = null;
  inFlightInstall = false;
  activeDownloadAbort = null;
  activeDownloadCancelReject = null;
  failureStateByKey.clear();
  engineIsBusy = () => false;
  engineBeforeRestart = () => undefined;
  enginePushUrl = DEFAULT_PUSH_URL;
  pushReconnectAttempt = 0;
  lastWakeReconnectAt = 0;
  lastServerActivityAt = 0;
  prefsLoaded = false;
  updatePromptOpen.set(false);
  updateState.set(createInitialState());
}
