/**
 * Dual-Track Auto-Updater for Halo (`nsh/updater`, hosted on `https://halo.evanlong.me/updates/`).
 *
 * Track A — Hot Code Package (`.nshpkg`):
 *   Updates all TS/TSX code (Agent, UI, Skills, MCP, Memory, Search, Prompts) WITHOUT touching
 *   `/Applications/Halo.app`, so macOS Accessibility / Screen Recording / Microphone / Automation
 *   permissions stay 100% intact forever!
 *
 * Track B — Full / Delta App Shell Update (`AppUpdate`):
 *   Updates the native binary shell when `ext/halo-native` or the NSH runtime changes.
 */

import { signal } from "nsh";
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
  type PackageUpdate,
  type UpdateProgress,
} from "nsh/updater";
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

export interface UpdateBannerState {
  status: UpdateStateKind;
  track: UpdateTrack;
  version?: string;
  build?: number;
  notes?: string;
  progress: number; // 0..1
  receivedBytes: number;
  totalBytes: number;
  canInstall: boolean;
  message: string;
  lastCheckedAt?: number;
}

export const updateState = signal<UpdateBannerState>({
  status: "idle",
  track: null,
  progress: 0,
  receivedBytes: 0,
  totalBytes: 0,
  canInstall: true,
  message: "已是最新版本",
});

let pendingPackage: PackageUpdate | null = null;
let pendingShellUpdate: AppUpdate | null = null;
let startupCheckScheduled = false;

export function getCurrentVersionSummary(): {
  shellVersion: string;
  shellBuild: number | null;
  packageVersion: string | null;
  packageBuild: number | null;
  nshVersion: string;
  packagesSupported: boolean;
  displayVersion: string;
} {
  try {
    const shell = shellInfo();
    const pkg = runningPackage();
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

export async function checkForHaloUpdates(opts?: { quiet?: boolean }): Promise<boolean> {
  const quiet = Boolean(opts?.quiet);
  if (updateState().status === "downloading" || updateState().status === "installing") {
    return false;
  }

  if (!quiet) {
    updateState.set({
      ...updateState(),
      status: "checking",
      message: "正在检查新版本…",
    });
  }

  const now = Date.now();
  try {
    // Track B first: Full / Delta native shell update (`version` semver bump).
    // Always prioritize a newer native shell over a hot-code `.nshpkg` so clients
    // never skip Rust native (`ext/halo-native`) upgrades when a full release ships.
    let appUpdate: AppUpdate | null = null;
    try {
      appUpdate = await checkForUpdate({ locale: "zh-CN" });
    } catch (err) {
      const m = (err instanceof Error ? err.message : String(err)).toLowerCase();
      // Manifests publishing package-only updates leave `platforms: {}` — treat as no shell update.
      if (m.includes("platform") || m.includes("target") || m.includes("not found") || m.includes("no update")) {
        appUpdate = null;
      } else if (!quiet) {
        throw err;
      } else {
        return false;
      }
    }

    if (appUpdate) {
      pendingShellUpdate = appUpdate;
      pendingPackage = null;
      updateState.set({
        status: "available",
        track: "shell",
        version: appUpdate.version,
        notes: appUpdate.notes ?? undefined,
        progress: 0,
        receivedBytes: 0,
        totalBytes: 0,
        canInstall: appUpdate.canInstall,
        message: `发现新版本 v${appUpdate.version}`,
        lastCheckedAt: now,
      });
      return true;
    }

    // Track A: Hot-code `.nshpkg` package update (JS/TSX only, keeps macOS TCC permissions 100% untouched)
    let pkgUpdate: PackageUpdate | null = null;
    try {
      pkgUpdate = await checkForPackage({ locale: "zh-CN" });
    } catch {
      pkgUpdate = null;
    }

    if (pkgUpdate) {
      pendingPackage = pkgUpdate;
      pendingShellUpdate = null;
      updateState.set({
        status: "available",
        track: "package",
        version: pkgUpdate.version,
        build: pkgUpdate.build,
        notes: pkgUpdate.notes ?? undefined,
        progress: 0,
        receivedBytes: 0,
        totalBytes: pkgUpdate.size ?? 0,
        canInstall: true,
        message: `发现新版本 v${pkgUpdate.version}`,
        lastCheckedAt: now,
      });
      return true;
    }

    pendingPackage = null;
    pendingShellUpdate = null;
    if (!quiet) {
      updateState.set({
        status: "up_to_date",
        track: null,
        progress: 0,
        receivedBytes: 0,
        totalBytes: 0,
        canInstall: true,
        message: "已是最新版本",
        lastCheckedAt: now,
      });
    } else {
      updateState.set({
        ...updateState(),
        lastCheckedAt: now,
      });
    }
    return false;
  } catch {
    if (!quiet) {
      updateState.set({
        ...updateState(),
        status: "error",
        message: "暂时无法检查更新，请稍后重试",
        lastCheckedAt: now,
      });
    }
    return false;
  }
}

export async function downloadAndPrepareUpdate(restartImmediately = false): Promise<boolean> {
  const st = updateState();
  if (st.status === "downloading" || st.status === "installing") {
    return false;
  }
  const onProgress = (p: UpdateProgress) => {
    const total = p.total ?? st.totalBytes ?? 0;
    const progress = total > 0 ? Math.min(1, p.received / total) : 0;
    updateState.set({
      ...updateState(),
      status: "downloading",
      progress,
      receivedBytes: p.received,
      totalBytes: total,
      message:
        total > 0
          ? `正在下载更新… ${Math.round(progress * 100)}%`
          : `正在下载更新… ${Math.round(p.received / 1024)} KB`,
    });
  };

  try {
    if (st.track === "package" && pendingPackage) {
      updateState.set({ ...st, status: "downloading", progress: 0, message: "正在下载更新…" });
      await downloadPackage(onProgress);
      updateState.set({
        ...updateState(),
        status: "ready",
        progress: 1,
        message: `v${pendingPackage.version} 已准备就绪，重启后生效`,
      });
      if (restartImmediately) {
        await applyPreparedUpdateNow();
      }
      return true;
    }

    if (st.track === "shell" && pendingShellUpdate) {
      updateState.set({ ...st, status: "downloading", progress: 0, message: "正在下载更新…" });
      await downloadUpdate(onProgress);
      updateState.set({
        ...updateState(),
        status: "ready",
        progress: 1,
        message: `v${pendingShellUpdate.version} 已准备就绪，重启后生效`,
      });
      if (restartImmediately) {
        await applyPreparedUpdateNow();
      } else {
        await installOnQuit().catch(() => undefined);
      }
      return true;
    }

    return false;
  } catch {
    updateState.set({
      ...updateState(),
      status: "error",
      message: "下载更新失败，请稍后重试",
    });
    return false;
  }
}

export async function applyPreparedUpdateNow(): Promise<void> {
  const st = updateState();
  try {
    updateState.set({ ...st, status: "installing", message: "正在应用更新并重启 Halo…" });
    if (st.track === "package") {
      await restartToPackage();
      return;
    }
    if (st.track === "shell") {
      await installAndRestart();
      return;
    }
  } catch {
    updateState.set({
      ...updateState(),
      status: "error",
      message: "安装更新失败，请稍后重试",
    });
  }
}

export function setAutoUpdateEnabled(enabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, autoUpdateEnabled: enabled });
}

/**
 * Schedules a quiet startup update check (and every 4 hours thereafter).
 * When a hot-code `.nshpkg` package is available and `autoUpdateEnabled` is on, downloads it
 * quietly in the background so the user only needs a single click to restart!
 */
export function startBackgroundUpdateChecks(): void {
  if (startupCheckScheduled) return;
  startupCheckScheduled = true;

  const runQuietCheck = async () => {
    if (!settings().autoUpdateEnabled) return;
    const found = await checkForHaloUpdates({ quiet: true });
    if (found && updateState().track === "package") {
      // Quietly pre-download tiny hot-code package so restart is instant
      await downloadAndPrepareUpdate(false);
    }
  };

  setTimeout(() => {
    void runQuietCheck();
  }, 4_500);

  setInterval(() => {
    void runQuietCheck();
  }, 4 * 60 * 60 * 1000);
}
