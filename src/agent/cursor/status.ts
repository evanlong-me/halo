import { Native } from "../../native";

export type CursorVisualMode = "pointer" | "waveform" | "spinner" | "live";

export const CURSOR_PRIORITY = {
  PASSIVE_LIVE: 10,
  BACKGROUND_SILENT: 25,
  BACKGROUND_TASK: 45,
  TRANSIENT_FEEDBACK: 65,
  STANDALONE_SPEAK: 75,
  FOREGROUND_TASK: 85,
  FOREGROUND_VOICE: 92,
  SPATIAL_ACTION: 95,
  ACTION_GUARD: 98,
} as const;

export interface CursorActivityInput {
  id: string;
  label: string;
  mode?: CursorVisualMode;
  priority?: number;
  keepDetached?: boolean;
  level?: number;
  /** True for active tasks/work (counted toward concurrent `+N` badge); false for passive standby states like listening/muted. */
  isWork?: boolean;
  resumeFromLast?: boolean;
}

export interface CursorActivitySlot {
  id: string;
  label: string;
  mode: CursorVisualMode;
  priority: number;
  keepDetached: boolean;
  level?: number;
  isWork: boolean;
  resumeFromLast: boolean;
  updatedAt: number;
}

export interface CompactCursorSnapshot {
  visible: boolean;
  label: string;
  badge?: string;
  mode: CursorVisualMode;
  keepDetached: boolean;
  level?: number;
  resumeFromLast?: boolean;
  activeWorkCount: number;
}

const MAX_COMPACT_LABEL_CHARS = 24;

/** Normalizes any status text into a crisp, single-line compact label for the cursor right side. */
export function sanitizeSingleLineCursorLabel(raw: string): string {
  const clean = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!clean) return "";
  const chars = Array.from(clean);
  if (chars.length <= MAX_COMPACT_LABEL_CHARS) return clean;
  return `${chars.slice(0, MAX_COMPACT_LABEL_CHARS - 1).join("")}…`;
}

/**
 * Pure reducer that projects any set of concurrent foreground + background activity slots
 * onto ONE single-line compact cursor status + optional `+N` concurrency badge.
 */
export function formatCompactCursorSnapshot(
  slots: Iterable<CursorActivitySlot>,
): CompactCursorSnapshot {
  const list = Array.from(slots).filter((s) => s.label.trim().length > 0);
  if (list.length === 0) {
    return {
      visible: false,
      label: "",
      mode: "pointer",
      keepDetached: false,
      activeWorkCount: 0,
    };
  }

  list.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.updatedAt - a.updatedAt;
  });

  const primary = list[0];
  const activeWorkSlots = list.filter((s) => s.isWork);
  const activeWorkCount = activeWorkSlots.length;
  // Count other concurrent active work items alongside the primary display.
  // Passive states (listening/muted/transient flash) never inflate the badge count, and
  // an active `spatial_action` represents the foreground task rather than a second concurrent task.
  const otherWorkCount =
    primary.id === "spatial_action"
      ? activeWorkSlots.filter((s) => s.id !== "fg_task" && s.id !== "spatial_action").length
      : primary.isWork
        ? Math.max(0, activeWorkCount - 1)
        : activeWorkCount;
  const badge = otherWorkCount > 0 ? `+${otherWorkCount}` : undefined;
  const anyDetached = list.some((s) => s.keepDetached && s.priority >= CURSOR_PRIORITY.FOREGROUND_TASK);

  return {
    visible: true,
    label: sanitizeSingleLineCursorLabel(primary.label),
    badge,
    mode: primary.mode,
    keepDetached: primary.keepDetached || anyDetached,
    level: primary.level,
    resumeFromLast: primary.resumeFromLast,
    activeWorkCount,
  };
}

export type VirtualCursorCommandPayload = Parameters<typeof Native.virtualCursor>[0];

const activitySlots = new Map<string, CursorActivitySlot>();
let transientTimer: ReturnType<typeof setTimeout> | null = null;
let spatialDwellTimer: ReturnType<typeof setTimeout> | null = null;
let spatialTakeoverTimer: ReturnType<typeof setInterval> | null = null;
let spatialDwellActive = false;
let lastDispatchedKey = "";
let cursorSuspendedForCircle = false;
let activeSpatialActionToken = 0;
let batchDepth = 0;
let batchDirty = false;
let batchForce = false;

// Strictly serializes native `virtual_cursor` bridge calls so Rust's multi-threaded blocking
// pool can NEVER reorder an older `mode`/`status` command after a newer `hide` command.
let nativeCursorTransport: (payload: VirtualCursorCommandPayload) => Promise<unknown> = (payload) =>
  Native.virtualCursor(payload);
const pendingNativePayloads: VirtualCursorCommandPayload[] = [];
let nativeDispatchDraining = false;

function isCoalescableCursorSnapshotCmd(cmd: string): boolean {
  return cmd === "mode" || cmd === "status";
}

function enqueueNativeVirtualCursor(payload: VirtualCursorCommandPayload): void {
  const last = pendingNativePayloads[pendingNativePayloads.length - 1];
  if (
    last &&
    isCoalescableCursorSnapshotCmd(last.cmd) &&
    (isCoalescableCursorSnapshotCmd(payload.cmd) || payload.cmd === "hide")
  ) {
    pendingNativePayloads[pendingNativePayloads.length - 1] = payload;
  } else {
    pendingNativePayloads.push(payload);
  }
  if (nativeDispatchDraining) return;
  nativeDispatchDraining = true;
  void (async () => {
    try {
      while (pendingNativePayloads.length > 0) {
        const next = pendingNativePayloads.shift()!;
        await nativeCursorTransport(next).catch(() => undefined);
      }
    } finally {
      nativeDispatchDraining = false;
    }
  })();
}

function clearSpatialDwellTimers(): void {
  if (spatialDwellTimer) {
    clearTimeout(spatialDwellTimer);
    spatialDwellTimer = null;
  }
  if (spatialTakeoverTimer) {
    clearInterval(spatialTakeoverTimer);
    spatialTakeoverTimer = null;
  }
}

let dispatchSink: (payload: VirtualCursorCommandPayload) => void = (payload) => {
  enqueueNativeVirtualCursor(payload);
};

export function dispatchCursorCommand(payload: VirtualCursorCommandPayload): void {
  dispatchSink(payload);
}

export function setCursorDispatchSinkForTests(
  sink: ((payload: VirtualCursorCommandPayload) => void) | null,
): void {
  dispatchSink =
    sink ??
    ((payload) => {
      enqueueNativeVirtualCursor(payload);
    });
}

export function setNativeCursorTransportForTests(
  transport: ((payload: VirtualCursorCommandPayload) => Promise<unknown>) | null,
): void {
  nativeCursorTransport = transport ?? ((payload) => Native.virtualCursor(payload));
}

export function resetCursorCoordinatorForTests(): void {
  if (transientTimer) {
    clearTimeout(transientTimer);
    transientTimer = null;
  }
  clearSpatialDwellTimers();
  spatialDwellActive = false;
  activitySlots.clear();
  lastDispatchedKey = "";
  cursorSuspendedForCircle = false;
  activeSpatialActionToken = 0;
  batchDepth = 0;
  batchDirty = false;
  batchForce = false;
  pendingNativePayloads.length = 0;
  nativeDispatchDraining = false;
}

/**
 * Batches multiple cursor slot mutations (e.g. session teardown clearing `live_voice`, `fg_task`,
 * `tool:*`, and spatial dwell) into a single atomic flush so intermediate stale states are never
 * emitted before `hide`.
 */
export function batchCursorUpdates(fn: () => void, opts?: { force?: boolean }): void {
  batchDepth += 1;
  try {
    fn();
  } finally {
    batchDepth = Math.max(0, batchDepth - 1);
    if (batchDepth === 0) {
      const shouldFlush = batchDirty || Boolean(opts?.force);
      const shouldForce = batchForce || Boolean(opts?.force);
      batchDirty = false;
      batchForce = false;
      if (shouldFlush) {
        flushCursorStatus({ force: shouldForce });
      }
    }
  }
}

export function isSpatialCursorDwellActive(): boolean {
  return spatialDwellActive;
}

/** Keeps the simulated pointer visibly parked in place across continuous multi-step operations. */
export function retainSpatialCursorDwell(): void {
  clearSpatialDwellTimers();
  spatialDwellActive = true;
}

/** Immediately releases spatial pointer dwell and returns to normal status/follow or calm fade-out. */
export function releaseSpatialCursorDwell(opts?: { force?: boolean }): void {
  clearSpatialDwellTimers();
  if (!spatialDwellActive) return;
  spatialDwellActive = false;
  lastDispatchedKey = "";
  flushCursorStatus({ force: opts?.force ?? true });
}

/**
 * Keeps the simulated pointer calmly parked at its last operated target for `dwellMs` after a
 * spatial task finishes so hover controls (e.g. video player progress bar) stay awake and rapid
 * follow-ups resume seamlessly without flicker. Releases immediately if the user moves their
 * physical mouse.
 */
export function scheduleSpatialCursorDwellRelease(
  dwellMs = 4000,
  opts?: { checkPhysicalTakeover?: () => Promise<boolean> },
): void {
  if (!spatialDwellActive) return;
  clearSpatialDwellTimers();
  const safeMs = Math.max(300, Math.round(dwellMs));
  spatialDwellTimer = setTimeout(() => {
    releaseSpatialCursorDwell({ force: true });
  }, safeMs);
  const probe =
    opts?.checkPhysicalTakeover ??
    (async () => {
      const res = await Native.checkHumanTakeover(20).catch(() => null);
      return Boolean(res?.moved);
    });
  let checking = false;
  spatialTakeoverTimer = setInterval(() => {
    if (!spatialDwellActive || checking) return;
    checking = true;
    void probe()
      .then((moved) => {
        if (moved && spatialDwellActive) {
          releaseSpatialCursorDwell({ force: true });
        }
      })
      .catch(() => undefined)
      .finally(() => {
        checking = false;
      });
  }, 260);
}

/**
 * Reserves `CURSOR_PRIORITY.SPATIAL_ACTION` while a native mouse/keyboard action drives the
 * virtual cursor directly at 120Hz. Prevents concurrent voice/background status updates from
 * firing `forceFollow: true` mid-gesture, retains persistent spatial dwell across continuous
 * multi-step actions, and guarantees a clean post-action status sync on end.
 */
export function beginSpatialCursorAction(label: string): number {
  const token = ++activeSpatialActionToken;
  const clean = sanitizeSingleLineCursorLabel(label) || "操作中";
  clearSpatialDwellTimers();
  spatialDwellActive = true;
  if (transientTimer) {
    clearTimeout(transientTimer);
    transientTimer = null;
    activitySlots.delete("transient_feedback");
  }
  cursorSuspendedForCircle = false;
  activitySlots.set("spatial_action", {
    id: "spatial_action",
    label: clean,
    mode: "pointer",
    priority: CURSOR_PRIORITY.SPATIAL_ACTION,
    keepDetached: true,
    isWork: false,
    resumeFromLast: false,
    updatedAt: Date.now(),
  });
  // Invalidate cache without firing a redundant pre-action `mode` IPC (native action drives the cursor).
  lastDispatchedKey = "";
  return token;
}

/** Releases the spatial action reservation and immediately synchronizes the next cursor state. */
export function endSpatialCursorAction(token: number): void {
  if (token !== activeSpatialActionToken) return;
  activitySlots.delete("spatial_action");
  lastDispatchedKey = "";
  flushCursorStatus({ force: true });
}

export function invalidateCursorSyncCache(): void {
  lastDispatchedKey = "";
}

export function setCursorCircleHoldActive(active: boolean): void {
  cursorSuspendedForCircle = active;
}

export function getActiveCursorSnapshot(): CompactCursorSnapshot {
  return formatCompactCursorSnapshot(activitySlots.values());
}

export function flushCursorStatus(opts?: { force?: boolean }): void {
  if (batchDepth > 0) {
    batchDirty = true;
    if (opts?.force) {
      batchForce = true;
    }
    return;
  }
  const snap = formatCompactCursorSnapshot(activitySlots.values());
  if (!snap.visible) {
    cursorSuspendedForCircle = false;
    const hideKey = "hide";
    if (!opts?.force && lastDispatchedKey === hideKey) return;
    lastDispatchedKey = hideKey;
    dispatchSink({ cmd: "hide" });
    return;
  }

  cursorSuspendedForCircle = false;
  // Real macOS system cursor mode: companion HUD always follows the real pointer cleanly
  // (no detached simulated cursor fighting for ownership).
  const payload: Parameters<typeof Native.virtualCursor>[0] = {
    cmd: "mode",
    mode: snap.mode,
    follow: true,
    forceFollow: true,
    level: snap.level,
    label: snap.label,
    badge: snap.badge ?? "",
  };

  const key = `${snap.mode}|${snap.label}|${snap.badge ?? ""}|f`;
  if (!opts?.force && key === lastDispatchedKey) return;
  lastDispatchedKey = key;
  dispatchSink(payload);
}

export function setCursorActivity(
  input: CursorActivityInput,
  opts?: { force?: boolean },
): void {
  const label = sanitizeSingleLineCursorLabel(input.label);
  if (!label) {
    clearCursorActivity(input.id, opts);
    return;
  }
  if (input.id !== "transient_feedback" && transientTimer) {
    clearTimeout(transientTimer);
    transientTimer = null;
    activitySlots.delete("transient_feedback");
  }
  activitySlots.set(input.id, {
    id: input.id,
    label,
    mode: input.mode ?? "spinner",
    priority: input.priority ?? CURSOR_PRIORITY.FOREGROUND_TASK,
    keepDetached: Boolean(input.keepDetached),
    level: input.level,
    isWork: input.isWork ?? true,
    resumeFromLast: Boolean(input.resumeFromLast),
    updatedAt: Date.now(),
  });
  flushCursorStatus(opts);
}

export function clearCursorActivity(id: string, opts?: { force?: boolean }): void {
  if (id === "transient_feedback" && transientTimer) {
    clearTimeout(transientTimer);
    transientTimer = null;
  }
  const existed = activitySlots.delete(id);
  if (existed || opts?.force) {
    flushCursorStatus(opts);
  }
}

export function clearCursorActivitiesByPrefix(prefix: string, opts?: { force?: boolean }): void {
  let removed = false;
  for (const key of Array.from(activitySlots.keys())) {
    if (key.startsWith(prefix)) {
      activitySlots.delete(key);
      removed = true;
    }
  }
  if (removed || opts?.force) {
    flushCursorStatus(opts);
  }
}

/** Shows a brief, single-line transient status confirmation (e.g. "已完成", "已停止") that auto-clears cleanly. */
export function flashCursorStatus(
  label: string,
  durationMs = 1100,
  mode: CursorVisualMode = "live",
): void {
  const clean = sanitizeSingleLineCursorLabel(label);
  if (!clean) return;
  if (transientTimer) {
    clearTimeout(transientTimer);
    transientTimer = null;
  }
  activitySlots.set("transient_feedback", {
    id: "transient_feedback",
    label: clean,
    mode,
    priority: CURSOR_PRIORITY.TRANSIENT_FEEDBACK,
    keepDetached: false,
    isWork: false,
    resumeFromLast: false,
    updatedAt: Date.now(),
  });
  flushCursorStatus({ force: true });
  transientTimer = setTimeout(() => {
    transientTimer = null;
    if (activitySlots.delete("transient_feedback")) {
      flushCursorStatus();
    }
  }, Math.max(250, durationMs));
}

export function clearAllCursorActivities(cmd: "hide" | "clear_all" = "clear_all"): void {
  if (transientTimer) {
    clearTimeout(transientTimer);
    transientTimer = null;
  }
  clearSpatialDwellTimers();
  spatialDwellActive = false;
  activitySlots.clear();
  cursorSuspendedForCircle = false;
  activeSpatialActionToken = 0;
  lastDispatchedKey = cmd;
  dispatchSink({ cmd });
}
