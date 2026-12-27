import { DEFAULT_PUSH_URL, type PushReleaseEvent, type PushServerMessage, type UpdatePushStatus, type UpdaterSocketLike } from "./types";
import { settings } from "../../../llm/providers";
import { canAttemptSilentDownload, ensurePrefsLoaded, getCurrentVersionSummary, isRemoteReleaseNewer, presentUpdatePromptIfAllowed, updaterCtx, updateState } from "./state";
import { runEventDrivenUpdateFlow } from "./download";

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
  if (updaterCtx.readyReleaseKey === event.releaseKey && updateState().status === "ready") {
    updaterCtx.lastHandledPushKey = event.releaseKey;
    presentUpdatePromptIfAllowed({ force: false, sendSystemNotification: false });
    return false;
  }
  if (updaterCtx.skippedReleaseKey === event.releaseKey) {
    updaterCtx.lastHandledPushKey = event.releaseKey;
    return false;
  }
  const isBrandNewPushKey = updaterCtx.lastHandledPushKey !== event.releaseKey;
  if (!isBrandNewPushKey && updateState().releaseKey === event.releaseKey) {
    const curStatus = updateState().status;
    if (curStatus === "downloading" || curStatus === "installing" || curStatus === "ready") {
      return false;
    }
    if (!canAttemptSilentDownload(event.releaseKey)) {
      return false;
    }
  }

  updaterCtx.lastHandledPushKey = event.releaseKey;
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
  if (updaterCtx.pushPongTimeoutTimer) {
    clearTimeout(updaterCtx.pushPongTimeoutTimer);
    updaterCtx.pushPongTimeoutTimer = null;
  }
}

function armPongWatchdog(gen: number, sock: UpdaterSocketLike): void {
  clearPongWatchdog();
  if (updaterCtx.adapters.pushPongTimeoutMs <= 0) return;
  updaterCtx.pushPongTimeoutTimer = setTimeout(() => {
    updaterCtx.pushPongTimeoutTimer = null;
    if (gen !== updaterCtx.pushGeneration || updaterCtx.activeSocket !== sock) return;
    // Zombie half-open TCP socket (e.g. after macOS sleep / Wi-Fi switch): force close & reconnect!
    void sock.close(4000, "pong_timeout").catch(() => undefined);
  }, updaterCtx.adapters.pushPongTimeoutMs);
}

export function stopPushClientOnly(): void {
  updaterCtx.pushGeneration += 1;
  clearPongWatchdog();
  if (updaterCtx.pushReconnectTimer) {
    clearTimeout(updaterCtx.pushReconnectTimer);
    updaterCtx.pushReconnectTimer = null;
  }
  if (updaterCtx.pushPingTimer) {
    clearInterval(updaterCtx.pushPingTimer);
    updaterCtx.pushPingTimer = null;
  }
  if (updaterCtx.activeSocket) {
    const sock = updaterCtx.activeSocket;
    updaterCtx.activeSocket = null;
    void sock.close(1000, "client_stop").catch(() => undefined);
  }
  setPushStatus("disconnected");
}

function schedulePushReconnect(gen: number): void {
  if (gen !== updaterCtx.pushGeneration) return;
  if (!updaterCtx.engineStarted || !settings().autoUpdateEnabled) return;
  if (updaterCtx.pushReconnectTimer) return;

  const base = updaterCtx.adapters.pushBaseReconnectMs * Math.pow(2, Math.min(updaterCtx.pushReconnectAttempt, 6));
  const capped = Math.min(updaterCtx.adapters.pushMaxReconnectMs, base);
  const jitter = Math.round(capped * (0.85 + Math.random() * 0.3));
  updaterCtx.pushReconnectAttempt += 1;

  updaterCtx.pushReconnectTimer = setTimeout(() => {
    updaterCtx.pushReconnectTimer = null;
    if (gen === updaterCtx.pushGeneration && updaterCtx.engineStarted && settings().autoUpdateEnabled) {
      connectPushClient();
    }
  }, jitter);
}

function buildPushSocketUrl(): string {
  const ver = getCurrentVersionSummary();
  const build = ver.packageBuild ?? ver.shellBuild ?? 1;
  const sep = updaterCtx.enginePushUrl.includes("?") ? "&" : "?";
  return `${updaterCtx.enginePushUrl}${sep}v=${encodeURIComponent(ver.shellVersion)}&b=${encodeURIComponent(String(build))}&platform=macos`;
}

export function connectPushClient(): void {
  if (!updaterCtx.engineStarted || !settings().autoUpdateEnabled) return;
  if (updaterCtx.activeSocket || updateState().pushStatus === "connecting") return;

  if (updaterCtx.pushReconnectTimer) {
    clearTimeout(updaterCtx.pushReconnectTimer);
    updaterCtx.pushReconnectTimer = null;
  }

  const gen = ++updaterCtx.pushGeneration;
  setPushStatus("connecting");

  void (async () => {
    let sock: UpdaterSocketLike | null = null;
    try {
      sock = await updaterCtx.adapters.connectWebSocket(buildPushSocketUrl());
      if (gen !== updaterCtx.pushGeneration || !updaterCtx.engineStarted || !settings().autoUpdateEnabled) {
        await sock.close(1000, "superseded").catch(() => undefined);
        return;
      }

      updaterCtx.activeSocket = sock;
      updaterCtx.pushReconnectAttempt = 0;
      updaterCtx.lastServerActivityAt = updaterCtx.adapters.now();
      setPushStatus("connected");

      updaterCtx.pushPingTimer = setInterval(() => {
        if (gen !== updaterCtx.pushGeneration || !updaterCtx.activeSocket) return;
        armPongWatchdog(gen, updaterCtx.activeSocket);
        void updaterCtx.activeSocket.write("ping").catch(() => {
          clearPongWatchdog();
        });
      }, updaterCtx.adapters.pushPingIntervalMs);

      while (gen === updaterCtx.pushGeneration) {
        const frame = await sock.read();
        if (frame === null) break;
        if (gen !== updaterCtx.pushGeneration) break;

        updaterCtx.lastServerActivityAt = updaterCtx.adapters.now();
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
      if (updaterCtx.pushPingTimer && gen === updaterCtx.pushGeneration) {
        clearInterval(updaterCtx.pushPingTimer);
        updaterCtx.pushPingTimer = null;
      }
      if (updaterCtx.activeSocket === sock) {
        updaterCtx.activeSocket = null;
      }
      if (gen === updaterCtx.pushGeneration) {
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
  if (!updaterCtx.engineStarted || !settings().autoUpdateEnabled) return;
  const now = updaterCtx.adapters.now();
  if (now - updaterCtx.lastWakeReconnectAt < updaterCtx.adapters.wakeReconnectDebounceMs) return;

  if (updateState().pushStatus === "disconnected") {
    updaterCtx.lastWakeReconnectAt = now;
    updaterCtx.pushReconnectAttempt = 0;
    connectPushClient();
    return;
  }

  // If supposedly connected but quiet for a while (e.g. after sleep), send a zero-cost `sync`
  // frame with pong watchdog armed so a half-open socket is detected and recycled within seconds.
  if (
    updateState().pushStatus === "connected" &&
    updaterCtx.activeSocket &&
    now - updaterCtx.lastServerActivityAt >= updaterCtx.adapters.pushSyncIdleMs
  ) {
    updaterCtx.lastWakeReconnectAt = now;
    const sock = updaterCtx.activeSocket;
    armPongWatchdog(updaterCtx.pushGeneration, sock);
    void sock.write("sync").catch(() => {
      clearPongWatchdog();
      void sock.close(4000, "sync_write_failed").catch(() => undefined);
    });
  }
}
