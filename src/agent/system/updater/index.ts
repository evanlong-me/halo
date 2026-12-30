import { Notifications } from "nsh";
import { saveSettings, settings } from "../../../llm/providers";
import { DEFAULT_PUSH_URL, UPDATE_NOTIFICATION_ID, type UpdateEngineOptions, type UpdaterAdapters } from "./types";
import { createInitialState, defaultAdapters, ensurePrefsLoaded, updatePromptOpen, updaterCtx, updateState } from "./state";
import { checkForHaloUpdates, openUpdatePrompt, runEventDrivenUpdateFlow } from "./download";
import { connectPushClient, nudgeUpdatePushConnection, stopPushClientOnly } from "./push";

export * from "./types";
export { updateState, updatePromptOpen, buildReleaseKey, compareSemver, formatUpdateVersionLabel, getCurrentVersionSummary, isRemoteReleaseNewer } from "./state";

export { handlePushReleaseEvent } from "./push";
export { flushDeferredUpdatePrompt, openUpdatePrompt, dismissUpdatePromptLater, skipCurrentUpdateVersion, openManualDownloadPage, cancelActiveDownload, checkForHaloUpdates, downloadAndPrepareUpdate, applyPreparedUpdateNow } from "./download";
export { nudgeUpdatePushConnection } from "./push";

export function syncAutoUpdatePushState(enabled: boolean): void {
  if (!updaterCtx.engineStarted) return;
  if (enabled) {
    updaterCtx.pushReconnectAttempt = 0;
    connectPushClient();
  } else {
    stopPushClientOnly();
  }
}

export function setAutoUpdateEnabled(enabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, autoUpdateEnabled: enabled });
  syncAutoUpdatePushState(enabled);
}

/**
 * Starts the event-driven auto-update engine:
 *  - Loads persisted skipped-version preference
 *  - Connects the real-time WebSocket push channel (zero polling!)
 *  - Runs ONE quiet startup check (skipped if WebSocket hello already caught a newer version)
 *  - Wires notification press -> focus update prompt window
 */
export function startBackgroundUpdateChecks(opts?: UpdateEngineOptions): void {
  if (updaterCtx.engineStarted) return;
  updaterCtx.engineStarted = true;
  if (opts?.isBusy) updaterCtx.engineIsBusy = opts.isBusy;
  if (opts?.beforeRestart) updaterCtx.engineBeforeRestart = opts.beforeRestart;
  if (opts?.pushUrl) updaterCtx.enginePushUrl = opts.pushUrl;

  void ensurePrefsLoaded();

  try {
    updaterCtx.notificationUnsub = Notifications.on("press", (ev) => {
      if (ev.id === UPDATE_NOTIFICATION_ID) {
        openUpdatePrompt();
      }
    });
  } catch {
    updaterCtx.notificationUnsub = null;
  }

  if (settings().autoUpdateEnabled) {
    connectPushClient();
    updaterCtx.startupTimer = setTimeout(() => {
      updaterCtx.startupTimer = null;
      if (!updaterCtx.engineStarted || !settings().autoUpdateEnabled) return;
      // If WebSocket `hello` already detected & started downloading/readied an update, skip redundant startup check!
      const st = updateState();
      if (st.status === "downloading" || st.status === "ready" || st.status === "installing") {
        return;
      }
      void runEventDrivenUpdateFlow({ reason: "startup" });
    }, updaterCtx.adapters.startupDelayMs);
  }
}

export function stopBackgroundUpdateChecks(): void {
  updaterCtx.engineStarted = false;
  if (updaterCtx.startupTimer) {
    clearTimeout(updaterCtx.startupTimer);
    updaterCtx.startupTimer = null;
  }
  if (updaterCtx.notificationUnsub) {
    updaterCtx.notificationUnsub();
    updaterCtx.notificationUnsub = null;
  }
  stopPushClientOnly();
}

export function setUpdaterAdaptersForTests(overrides: Partial<UpdaterAdapters>): void {
  updaterCtx.adapters = { ...updaterCtx.adapters, ...overrides };
}

export function resetUpdaterStateForTests(): void {
  stopBackgroundUpdateChecks();
  updaterCtx.adapters = { ...defaultAdapters };
  updaterCtx.pendingPackage = null;
  updaterCtx.pendingShellUpdate = null;
  updaterCtx.readyReleaseKey = null;
  updaterCtx.skippedReleaseKey = null;
  updaterCtx.dismissedReleaseKey = null;
  updaterCtx.deferredPromptReleaseKey = null;
  updaterCtx.lastHandledPushKey = null;
  updaterCtx.lastEventCheckAt = 0;
  updaterCtx.inFlightCheck = null;
  updaterCtx.inFlightDownload = null;
  updaterCtx.inFlightInstall = false;
  updaterCtx.activeDownloadAbort = null;
  updaterCtx.activeDownloadCancelReject = null;
  updaterCtx.failureStateByKey.clear();
  updaterCtx.engineIsBusy = () => false;
  updaterCtx.engineBeforeRestart = () => undefined;
  updaterCtx.enginePushUrl = DEFAULT_PUSH_URL;
  updaterCtx.pushReconnectAttempt = 0;
  updaterCtx.lastWakeReconnectAt = 0;
  updaterCtx.lastServerActivityAt = 0;
  updaterCtx.prefsLoaded = false;
  updatePromptOpen.set(false);
  updateState.set(createInitialState());
}
