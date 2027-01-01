import { connectPushClient, stopPushClientOnly } from "./push";
import { L, resolvedLanguage } from "../../../i18n";
import { settings } from "../../../llm/providers";
import { DEFAULT_PUSH_URL, MAX_SILENT_DOWNLOAD_RETRIES, SILENT_RETRY_BACKOFF_MS, UPDATE_NOTIFICATION_ID, type AppUpdate, type CheckUpdateOptions, type DownloadUpdateFlowOptions, type PackageUpdate, type PushReleaseEvent, type UpdateProgress, type UpdateTrack, type UpdateTriggerSource } from "./types";
import {
  buildReleaseKey,
  canAttemptSilentDownload,
  createInitialState,
  formatUpdateVersionLabel,
  clearDownloadFailure,
  ensurePrefsLoaded,
  formatFriendlyUpdateError,
  getCurrentVersionSummary,
  isRemoteReleaseNewer,
  persistPrefs,
  presentUpdatePromptIfAllowed,
  recordSilentDownloadFailure,
  shouldOpenPromptForRelease,
  updatePromptOpen,
  updaterCtx,
  updateState,
} from "./state";


export function flushDeferredUpdatePrompt(): void {
  if (!updaterCtx.deferredPromptReleaseKey) return;
  if (updaterCtx.engineIsBusy()) return;
  const st = updateState();
  if (
    (st.status === "ready" || (st.status === "available" && !st.canInstall)) &&
    st.releaseKey === updaterCtx.deferredPromptReleaseKey
  ) {
    presentUpdatePromptIfAllowed({ force: false, sendSystemNotification: st.status === "ready" });
  } else {
    updaterCtx.deferredPromptReleaseKey = null;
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
    updaterCtx.deferredPromptReleaseKey = null;
    updatePromptOpen.set(true);
  }
}

export function dismissUpdatePromptLater(): void {
  const st = updateState();
  if (st.releaseKey && (st.status === "ready" || st.status === "available")) {
    updaterCtx.dismissedReleaseKey = st.releaseKey;
  }
  updaterCtx.deferredPromptReleaseKey = null;
  updatePromptOpen.set(false);
}

export async function skipCurrentUpdateVersion(): Promise<void> {
  const st = updateState();
  if (st.releaseKey) {
    updaterCtx.skippedReleaseKey = st.releaseKey;
    updaterCtx.dismissedReleaseKey = st.releaseKey;
    await persistPrefs();
  }
  updaterCtx.deferredPromptReleaseKey = null;
  updatePromptOpen.set(false);
  if (st.status === "available" || st.status === "ready") {
    updaterCtx.readyReleaseKey = null;
    updaterCtx.pendingPackage = null;
    updaterCtx.pendingShellUpdate = null;
    updateState.set({
      ...createInitialState(),
      status: "up_to_date",
      message: L(
        "已跳过该版本，有更新版本时会再提醒",
        "Version skipped — you will be notified for newer releases",
      ),
      lastCheckedAt: st.lastCheckedAt,
      pushStatus: st.pushStatus,
    });
  }
}

export async function openManualDownloadPage(): Promise<void> {
  const url = updateState().downloadUrl || "https://halo.evanlong.me";
  await updaterCtx.adapters.openUrl(url).catch(() => undefined);
}

export function cancelActiveDownload(): void {
  if (updateState().status !== "downloading") return;
  if (updaterCtx.activeDownloadAbort) {
    updaterCtx.activeDownloadAbort.abort();
    updaterCtx.activeDownloadAbort = null;
  }
  if (updaterCtx.activeDownloadCancelReject) {
    updaterCtx.activeDownloadCancelReject(new Error("download_cancelled"));
    updaterCtx.activeDownloadCancelReject = null;
  }
}

export async function checkForHaloUpdates(opts?: CheckUpdateOptions): Promise<boolean> {
  await ensurePrefsLoaded();

  const quiet = Boolean(opts?.quiet);
  const reason: UpdateTriggerSource = opts?.reason ?? (quiet ? "startup" : "manual");
  const now = updaterCtx.adapters.now();
  const current = updateState();

  // Never interrupt an active download or restart.
  if (current.status === "downloading" || current.status === "installing") {
    if (!quiet) {
      updatePromptOpen.set(true);
    }
    return false;
  }

  // Strict single-flight deduplication: concurrent checks share the same promise.
  if (updaterCtx.inFlightCheck) {
    return updaterCtx.inFlightCheck;
  }

  // Anti-loop cooldown for background/event checks (manual checks and explicit push events bypass cooldown).
  const isBypassed = Boolean(
    opts?.bypassCooldown ||
      (reason === "push" && opts?.expectedReleaseKey && opts.expectedReleaseKey !== updaterCtx.lastHandledPushKey),
  );
  if (quiet && !isBypassed && updaterCtx.lastEventCheckAt > 0 && now - updaterCtx.lastEventCheckAt < updaterCtx.adapters.eventCooldownMs) {
    return false;
  }

  const runCheck = async (): Promise<boolean> => {
    const checkStartedAt = updaterCtx.adapters.now();
    updaterCtx.lastEventCheckAt = checkStartedAt;

    if (!quiet) {
      updateState.set({
        ...updateState(),
        status: "checking",
        detail: undefined,
        message: L("正在检查新版本…", "Checking for updates…"),
        lastTrigger: reason,
      });
    }

    try {
      // Track B first: Full native shell update (`version` semver bump).
      let appUpdate: AppUpdate | null = null;
      try {
        appUpdate = await updaterCtx.adapters.checkForUpdate({ locale: resolvedLanguage() });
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
        if (quiet && updaterCtx.skippedReleaseKey === releaseKey) {
          updateState.set({ ...updateState(), lastCheckedAt: checkStartedAt });
          return false;
        }

        // Preserve already-downloaded `ready` state for the exact same release!
        if (updaterCtx.readyReleaseKey === releaseKey && updateState().status === "ready") {
          updaterCtx.pendingShellUpdate = appUpdate;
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

        updaterCtx.pendingShellUpdate = appUpdate;
        updaterCtx.pendingPackage = null;
        updaterCtx.readyReleaseKey = null;
        if (!quiet && updaterCtx.skippedReleaseKey === releaseKey) {
          updaterCtx.skippedReleaseKey = null;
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
          message: L(`发现新版本 ${versionLabel}`, `Update available ${versionLabel}`),
          detail: appUpdate.canInstall
            ? L("完整版本更新（支持后台下载）", "Full update (background download supported)")
            : L("需要手动下载安装包", "Manual download required"),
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
        pkgUpdate = await updaterCtx.adapters.checkForPackage({ locale: resolvedLanguage() });
      } catch {
        pkgUpdate = null;
      }

      if (pkgUpdate) {
        const releaseKey = buildReleaseKey("package", pkgUpdate.version, pkgUpdate.build);

        if (quiet && updaterCtx.skippedReleaseKey === releaseKey) {
          updateState.set({ ...updateState(), lastCheckedAt: checkStartedAt });
          return false;
        }

        if (updaterCtx.readyReleaseKey === releaseKey && updateState().status === "ready") {
          updaterCtx.pendingPackage = pkgUpdate;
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

        updaterCtx.pendingPackage = pkgUpdate;
        updaterCtx.pendingShellUpdate = null;
        updaterCtx.readyReleaseKey = null;
        if (!quiet && updaterCtx.skippedReleaseKey === releaseKey) {
          updaterCtx.skippedReleaseKey = null;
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
          message: L(`发现新版本 ${versionLabel}`, `Update available ${versionLabel}`),
          detail: L("极速热更新（保留所有系统权限）", "Fast hot update (keeps all macOS permissions)"),
          lastCheckedAt: checkStartedAt,
          lastTrigger: reason,
        });

        if (!quiet) {
          presentUpdatePromptIfAllowed({ force: true });
        }
        return true;
      }

      // Up to date — never wipe an already-ready state unless somehow neither exists.
      updaterCtx.pendingPackage = null;
      updaterCtx.pendingShellUpdate = null;
      updaterCtx.readyReleaseKey = null;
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
          message: L("已是最新版本", "Up to date"),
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
          message: formatFriendlyUpdateError(
            err,
            L("暂时无法检查更新，请稍后重试", "Unable to check for updates right now"),
          ),
          detail: undefined,
          lastCheckedAt: checkStartedAt,
          lastTrigger: reason,
        });
      }
      return false;
    }
  };

  updaterCtx.inFlightCheck = runCheck().finally(() => {
    updaterCtx.inFlightCheck = null;
  });
  return updaterCtx.inFlightCheck;
}
