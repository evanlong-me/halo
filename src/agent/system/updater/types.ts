import type { AppUpdate, DownloadUpdateOptions, PackageUpdate, RunningPackage, ShellInfo, UpdateProgress } from "nsh/updater";
import type { WebSocketConnection } from "websocket";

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

export const DEFAULT_PUSH_URL = "wss://halo.evanlong.me/updates/events";
export const PREFS_STORAGE_KEY = "halo.updater.prefs.v1";
export const UPDATE_NOTIFICATION_ID = "halo-update-ready";
export const MAX_SILENT_DOWNLOAD_RETRIES = 3;
export const SILENT_RETRY_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;

export interface PersistedUpdaterPrefs {
  skippedReleaseKey: string | null;
}


export type { AppUpdate, DownloadUpdateOptions, PackageUpdate, RunningPackage, ShellInfo, UpdateProgress, WebSocketConnection };
