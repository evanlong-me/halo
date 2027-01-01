import { connectPushClient, stopPushClientOnly } from "./push";
import { settings } from "../../../llm/providers";
import { L } from "../../../i18n";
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

export { flushDeferredUpdatePrompt, openUpdatePrompt, dismissUpdatePromptLater, skipCurrentUpdateVersion, openManualDownloadPage, cancelActiveDownload, checkForHaloUpdates } from "./check";
import { checkForHaloUpdates } from "./check";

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
  if (st.status === "ready" && st.releaseKey && updaterCtx.readyReleaseKey === st.releaseKey) {
    if (opts.restartImmediately) {
      await applyPreparedUpdateNow();
    } else if (opts.openPromptWhenReady) {
      presentUpdatePromptIfAllowed({ force: !opts.silent, sendSystemNotification: opts.silent });
    }
    return true;
  }

  if (updaterCtx.inFlightDownload) {
    const ok = await updaterCtx.inFlightDownload;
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
    updaterCtx.activeDownloadAbort = abortCtrl;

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
      }, updaterCtx.adapters.stallTimeoutMs);
    };

    try {
      await new Promise<void>((resolve, reject) => {
        updaterCtx.activeDownloadCancelReject = (err: Error) => {
          cancelledByUser = true;
          clearStallTimer();
          reject(err);
        };

        const onProgress = (p: UpdateProgress) => {
          armStallTimer(reject);
          const cur = updateState();
          const total = p.total ?? cur.totalBytes ?? 0;
          const progress = total > 0 ? Math.min(1, p.received / total) : 0;
          const nowMs = updaterCtx.adapters.now();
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
                ? L(
                    `正在后台下载更新… ${Math.round(progress * 100)}%`,
                    `Downloading update… ${Math.round(progress * 100)}%`,
                  )
                : L(
                    `正在后台下载更新… ${Math.max(1, Math.round(p.received / 1024))} KB`,
                    `Downloading update… ${Math.max(1, Math.round(p.received / 1024))} KB`,
                  ),
          });
        };

        armStallTimer(reject);

        if (startSnap.track === "package" && updaterCtx.pendingPackage) {
          updateState.set({
            ...startSnap,
            status: "downloading",
            progress: 0,
            detail: L("正在后台静默下载热更新包", "Silently downloading hot update package"),
            message: L("正在后台下载更新…", "Downloading update…"),
          });
          updaterCtx.adapters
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

        if (startSnap.track === "shell" && updaterCtx.pendingShellUpdate) {
          updateState.set({
            ...startSnap,
            status: "downloading",
            progress: 0,
            detail: L("正在后台静默下载完整版本安装包", "Silently downloading full update installer"),
            message: L("正在后台下载更新…", "Downloading update…"),
          });
          updaterCtx.adapters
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
        armedOnQuit = await updaterCtx.adapters
          .installOnQuit()
          .then(() => true)
          .catch(() => false);
      }

      updaterCtx.readyReleaseKey = finishedSnap.releaseKey ?? targetKey ?? null;
      clearDownloadFailure(updaterCtx.readyReleaseKey ?? undefined);

      updateState.set({
        ...finishedSnap,
        status: "ready",
        progress: 1,
        installOnQuitArmed: armedOnQuit,
        message: L(
          `${versionLabel || "新版本"} 已准备就绪，重启后生效`,
          `${versionLabel || "Update"} is ready — restart to apply`,
        ),
        detail:
          finishedSnap.track === "package"
            ? L("极速热更新已就绪 · 保留所有系统权限", "Hot update ready · keeps all macOS permissions")
            : armedOnQuit
              ? L(
                  "完整版本已下载完成 · 可立即重启或退出时自动安装",
                  "Full update ready · restart now or install on quit",
                )
              : L(
                  "完整版本已下载完成 · 重启应用即可生效",
                  "Full update downloaded · restart to apply",
                ),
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
          message: L(
            `发现新版本 ${formatUpdateVersionLabel(cur.version, cur.build)}`,
            `Update available ${formatUpdateVersionLabel(cur.version, cur.build)}`,
          ),
          detail: L("已取消下载，可随时再次更新", "Download cancelled — retry anytime"),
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
          message: L(
            `发现新版本 ${formatUpdateVersionLabel(cur.version, cur.build)}`,
            `Update available ${formatUpdateVersionLabel(cur.version, cur.build)}`,
          ),
          detail: L(
            "后台下载暂未完成，可手动点击更新重试",
            "Background download interrupted — click update to retry",
          ),
        });
        return false;
      }

      updateState.set({
        ...cur,
        status: "error",
        message: formatFriendlyUpdateError(
          err,
          L("下载更新失败，请稍后重试", "Failed to download update — please retry"),
        ),
        detail: cur.version
          ? L(
              `目标版本：${formatUpdateVersionLabel(cur.version, cur.build)}`,
              `Target version: ${formatUpdateVersionLabel(cur.version, cur.build)}`,
            )
          : undefined,
      });
      return false;
    } finally {
      clearStallTimer();
      updaterCtx.activeDownloadAbort = null;
      updaterCtx.activeDownloadCancelReject = null;
    }
  };

  updaterCtx.inFlightDownload = runDownload().finally(() => {
    updaterCtx.inFlightDownload = null;
  });
  return updaterCtx.inFlightDownload;
}

export async function applyPreparedUpdateNow(): Promise<boolean> {
  const st = updateState();
  if (updaterCtx.inFlightInstall || st.status === "installing") {
    return false;
  }
  if (st.status !== "ready" || !st.track) {
    return false;
  }

  updaterCtx.inFlightInstall = true;
  let restartWatchdog: ReturnType<typeof setTimeout> | null = null;

  try {
    updateState.set({
      ...st,
      status: "installing",
      message: L("正在应用更新并重启 Halo…", "Applying update and restarting Halo…"),
      detail: L("请稍候片刻，Halo 正在安全切换至新版本", "Please wait while Halo switches to the new version"),
    });

    // Cleanly stop active live voice / background socket with a bounded timeout so restart never hangs.
    stopPushClientOnly();
    await Promise.race([
      Promise.resolve()
        .then(() => updaterCtx.engineBeforeRestart())
        .catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, updaterCtx.adapters.beforeRestartTimeoutMs)),
    ]);

    const restartPromise =
      st.track === "package" ? updaterCtx.adapters.restartToPackage() : updaterCtx.adapters.installAndRestart();

    await Promise.race([
      restartPromise,
      new Promise<never>((_, reject) => {
        restartWatchdog = setTimeout(() => {
          reject(new Error("restart_watchdog_timeout"));
        }, updaterCtx.adapters.restartTimeoutMs);
      }),
    ]);

    if (restartWatchdog) {
      clearTimeout(restartWatchdog);
      restartWatchdog = null;
    }
    updaterCtx.inFlightInstall = false;
    return true;
  } catch (err) {
    if (restartWatchdog) {
      clearTimeout(restartWatchdog);
      restartWatchdog = null;
    }
    updaterCtx.inFlightInstall = false;
    const isTimeout = err instanceof Error && err.message === "restart_watchdog_timeout";
    updateState.set({
      ...st,
      status: "ready",
      message: isTimeout
        ? L("自动重启等待超时，请重试或手动重启 Halo", "Auto-restart timed out — retry or restart Halo manually")
        : formatFriendlyUpdateError(err, L("安装更新失败，请重试", "Failed to install update — please retry")),
      detail: L(
        "安装包已就绪，再次点击「立即重启并安装」即可重试",
        'Update package is ready — click "Restart & Install" to retry',
      ),
    });
    updatePromptOpen.set(true);
    // Re-enable push client since restart did not terminate the process.
    if (updaterCtx.engineStarted && settings().autoUpdateEnabled) {
      connectPushClient();
    }
    return false;
  }
}

/**
 * Runs the unified event-driven flow:
 *   detect (quiet) -> silent background download (both package & shell) -> prompt when idle.
 */
export async function runEventDrivenUpdateFlow(opts: {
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
  if (!found && opts.reason === "push" && opts.expectedReleaseKey && updaterCtx.adapters.pushManifestRetryDelayMs > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, updaterCtx.adapters.pushManifestRetryDelayMs));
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
