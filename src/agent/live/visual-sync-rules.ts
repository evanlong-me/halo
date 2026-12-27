import type { FrontmostInfo, ScreenStreamPulse } from "../../native";

export type VisualDriftKind =
  | "app_switched"
  | "scene_shifted"
  | "mid_action_focus_steal"
  | "mid_action_scene_jump";

export interface VisualDriftEvent {
  kind: VisualDriftKind;
  seq: number;
  driftRatio: number;
  prevApp: string;
  currentApp: string;
  summary: string;
}

export interface PreActionVisualGuardDecision {
  allow: boolean;
  kind?: VisualDriftKind;
  reason?: string;
  pulse?: ScreenStreamPulse;
}

const COORDINATE_SENSITIVE_TOOLS = new Set([
  "mouse_click",
  "mouse_drag",
  "mouse_sketch",
  "annotate_screen",
]);

export const FOCUS_SENSITIVE_TOOLS = new Set([
  "keyboard_type",
  "keyboard_hotkey",
  "mouse_click",
  "mouse_drag",
  "mouse_sketch",
  "annotate_screen",
]);

/**
 * Floating screen-recorder HUDs, Halo's own overlay, and transient macOS system chrome that can
 * momentarily steal `NSWorkspace.frontmostApplication` without actually switching the user's
 * active workspace. Ignored as an `app_switched` trigger when visual pixel drift is negligible.
 */
const TRANSIENT_OVERLAY_APP_RE =
  /^(?:cleanshot\s*x|cleanshot|halo|halo-cursor|control\s*center|controlcenter|notification\s*center|notificationcenter|screencapture|screencaptureui|screenshot|screen\s*shot|screen\s*studio|loom|spotlight|window\s*server|systemuiserver|kap)$/i;

const HALO_SELF_APP_RE = /^(?:halo|halo-cursor)$/i;

export function isHaloSelfAppName(appName: string | undefined | null): boolean {
  const clean = (appName ?? "").trim();
  if (!clean) return false;
  return HALO_SELF_APP_RE.test(clean);
}

export function isTransientOverlayAppName(appName: string | undefined | null): boolean {
  const clean = (appName ?? "").trim();
  if (!clean) return false;
  return TRANSIENT_OVERLAY_APP_RE.test(clean);
}

/**
 * Pure deterministic detector for external scene shifts (non-self-caused changes in the 5fps
 * live SCStream while Halo is speaking or thinking).
 */
export function evaluateExternalVisualDrift(params: {
  pulse: ScreenStreamPulse;
  expectedApp?: string;
  selfActionInFlight: boolean;
  msSinceSelfActionEnded: number;
  selfActionGraceMs?: number;
  sceneShiftThreshold?: number;
}): VisualDriftEvent | null {
  const { pulse } = params;
  if (!pulse.running || pulse.seq <= 0) return null;
  const graceMs = params.selfActionGraceMs ?? 1200;
  if (params.selfActionInFlight || params.msSinceSelfActionEnded < graceMs) {
    return null;
  }
  const prevApp = (params.expectedApp ?? "").trim();
  const currentApp = (pulse.frontmostApp ?? "").trim();
  // When both `prevApp` and `currentApp` are known, rely on actual app-name change rather than
  // ObjC's sticky `frontmostChangedSinceBaseline` flag (which stays true until the next frame
  // anchor and would otherwise spam `app_switched` on every 140ms tick even when prevApp === currentApp).
  const rawAppSwitched =
    Boolean(prevApp) && Boolean(currentApp)
      ? prevApp !== currentApp
      : Boolean(pulse.frontmostChangedSinceBaseline);
  // Focusing Halo's own panel/overlay or transient system/recorder HUDs (e.g. CleanShot X,
  // Control Center) is NEVER an external workspace switch even when background content animates.
  const haloSelfFocus = isHaloSelfAppName(currentApp);
  const overlayFlickerOnly =
    haloSelfFocus ||
    isTransientOverlayAppName(currentApp) ||
    (isTransientOverlayAppName(prevApp) && pulse.driftRatio < 0.08);
  const appSwitched = rawAppSwitched && !overlayFlickerOnly;

  if (appSwitched) {
    const summary =
      prevApp && currentApp && prevApp !== currentApp
        ? `画面已从「${prevApp}」切换到「${currentApp}」`
        : currentApp
          ? `前台窗口已切换到「${currentApp}」`
          : "前台窗口已切换";
    return {
      kind: "app_switched",
      seq: pulse.seq,
      driftRatio: pulse.driftRatio,
      prevApp,
      currentApp,
      summary,
    };
  }

  const threshold = params.sceneShiftThreshold ?? 0.26;
  if (pulse.driftRatio >= threshold) {
    return {
      kind: "scene_shifted",
      seq: pulse.seq,
      driftRatio: pulse.driftRatio,
      prevApp,
      currentApp,
      summary: `当前画面已发生较明显变化（变化幅度约 ${Math.round(pulse.driftRatio * 100)}%）`,
    };
  }

  return null;
}

const APP_SWITCHING_TOOLS = new Set([
  "open_app",
  "open_url",
  "open_path",
  "keyboard_hotkey",
]);

const LOCAL_CANVAS_OR_POINTER_TOOLS = new Set([
  "mouse_sketch",
  "mouse_drag",
  "mouse_click",
  "annotate_screen",
]);

/**
 * Always-On Sight (`Look-While-Acting`) detector evaluated WHILE Halo's hand is actively moving,
 * drawing, clicking, or typing (`selfActionInFlight === true`).
 *
 * Normal local screen evolution caused by Halo's own strokes or typing inside the target app is
 * recognized as expected progress (`null`), whereas an unexpected app/popup stealing focus OR a
 * massive whole-screen jump (`driftRatio >= 0.54`) during a local pointer/sketch stroke surfaces
 * immediately so `HandMotorBus` can gracefully soft-lift and let the brain re-observe in real time.
 */
export function evaluateMidActionVisualAnomaly(params: {
  pulse: ScreenStreamPulse;
  expectedApp?: string;
  activeToolName?: string | null;
  sceneJumpThreshold?: number;
}): VisualDriftEvent | null {
  const { pulse } = params;
  if (!pulse.running || pulse.seq <= 0) return null;
  const tool = (params.activeToolName ?? "").trim();
  if (!tool || APP_SWITCHING_TOOLS.has(tool)) return null;

  const prevApp = (params.expectedApp ?? "").trim();
  const currentApp = (pulse.frontmostApp ?? "").trim();
  const overlayFlickerOnly =
    isHaloSelfAppName(currentApp) ||
    isTransientOverlayAppName(currentApp) ||
    (isTransientOverlayAppName(prevApp) && pulse.driftRatio < 0.08);

  const rawAppSwitched =
    Boolean(prevApp) && Boolean(currentApp)
      ? prevApp !== currentApp
      : Boolean(pulse.frontmostChangedSinceBaseline);
  const focusStolen = rawAppSwitched && !overlayFlickerOnly;

  if (focusStolen) {
    return {
      kind: "mid_action_focus_steal",
      seq: pulse.seq,
      driftRatio: pulse.driftRatio,
      prevApp,
      currentApp,
      summary: `执行 ${tool} 途中前台窗口意外切换为「${currentApp || "新窗口"}」（原为「${prevApp || "原窗口"}」）`,
    };
  }

  const jumpThreshold = params.sceneJumpThreshold ?? 0.54;
  if (LOCAL_CANVAS_OR_POINTER_TOOLS.has(tool) && pulse.driftRatio >= jumpThreshold) {
    return {
      kind: "mid_action_scene_jump",
      seq: pulse.seq,
      driftRatio: pulse.driftRatio,
      prevApp,
      currentApp,
      summary: `执行 ${tool} 途中画面发生剧烈跳转（变化幅度约 ${Math.round(pulse.driftRatio * 100)}%）`,
    };
  }

  return null;
}

/**
 * Pure deterministic Pre-Action Visual Guard evaluated in <0.1ms right before executing a
 * coordinate- or focus-sensitive GUI tool, preventing blind clicks/typing onto a screen that
 * shifted while the LLM was thinking or mid-batch.
 */
export function evaluatePreActionVisualGuard(params: {
  toolName: string;
  pulse: ScreenStreamPulse;
  expectedApp?: string;
  stepAlreadyMutatedScreen: boolean;
  batchLaunchedApp?: boolean;
}): PreActionVisualGuardDecision {
  const { toolName, pulse } = params;
  if (!pulse.running || pulse.seq <= 0) {
    return { allow: true, pulse };
  }
  if (!FOCUS_SENSITIVE_TOOLS.has(toolName)) {
    return { allow: true, pulse };
  }

  const prevApp = (params.expectedApp ?? "").trim();
  const currentApp = (pulse.frontmostApp ?? "").trim();
  const overlayFlickerOnly =
    isHaloSelfAppName(currentApp) ||
    isTransientOverlayAppName(currentApp) ||
    (isTransientOverlayAppName(prevApp) && pulse.driftRatio < 0.08);
  const appChangedFromBaseline =
    Boolean(prevApp) && Boolean(currentApp)
      ? prevApp !== currentApp
      : Boolean(pulse.frontmostChangedSinceBaseline && !params.stepAlreadyMutatedScreen);
  const appUnexpectedlyChanged =
    !params.batchLaunchedApp &&
    !overlayFlickerOnly &&
    appChangedFromBaseline;

  // Case 1: Before this step has mutated the screen itself, an unexpected external app switch
  // or major scene shift occurred while the LLM was thinking -> re-observe instead of acting blind!
  if (!params.stepAlreadyMutatedScreen) {
    if (appUnexpectedlyChanged) {
      return {
        allow: false,
        kind: "app_switched",
        reason: `执行 ${toolName} 前检测到前台窗口已从「${prevApp || "原窗口"}」切换为「${currentApp || "新窗口"}」，已暂停盲操作并同步最新实时画面。`,
        pulse,
      };
    }
    const driftThreshold = COORDINATE_SENSITIVE_TOOLS.has(toolName) ? 0.34 : 0.42;
    if (pulse.driftRatio >= driftThreshold) {
      return {
        allow: false,
        kind: "scene_shifted",
        reason: `执行 ${toolName} 前检测到实时画面已大幅变化（约 ${Math.round(pulse.driftRatio * 100)}%），已暂停按旧画面盲操作并同步最新实时画面。`,
        pulse,
      };
    }
    return { allow: true, pulse };
  }

  // Case 2: Mid-batch focus guard right before typing text — if an earlier click unexpectedly
  // popped open or switched into a completely different app, never dump keystrokes into it!
  if (toolName === "keyboard_type" && appUnexpectedlyChanged) {
    return {
      allow: false,
      kind: "app_switched",
      reason: `输入文字前检测到前台窗口意外变为「${currentApp}」（原为「${prevApp}」），已暂停输入并同步最新实时画面。`,
      pulse,
    };
  }

  return { allow: true, pulse };
}

/**
 * Formats compact, zero-extra-image live video stream motion/settling telemetry to attach
 * alongside the live SCStream frame handed to the brain.
 */
export function formatLiveVideoStreamTelemetry(params: {
  motionActive?: boolean;
  quietMs?: number;
  lastChangeRatio?: number;
  externalShiftNote?: string | null;
}): string {
  const parts: string[] = [];
  if (params.motionActive) {
    const pct = Math.round(Math.max(0, Math.min(1, params.lastChangeRatio ?? 0)) * 100);
    parts.push(`video_stream=animating(delta=${pct}%, quiet=${Math.max(0, params.quietMs ?? 0)}ms)`);
  } else if (typeof params.quietMs === "number" && params.quietMs >= 0 && params.quietMs < 9000) {
    parts.push(`video_stream=settled(quiet=${params.quietMs}ms)`);
  }
  if (params.externalShiftNote?.trim()) {
    parts.push(`external_scene_change="${params.externalShiftNote.trim()}"`);
  }
  return parts.length > 0 ? `[${parts.join(" · ")}]` : "";
}
