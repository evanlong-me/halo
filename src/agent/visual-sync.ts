/**
 * Unified Eye-Hand-Mouth Live Visual Sync (眼-手-嘴合一实时视频流联动层).
 *
 * Built strictly on Halo's persistent 5fps macOS `SCStream` live video pipeline with ZERO
 * discrete screenshots and ZERO extra JPEG encoding during monitoring:
 * - Zero-encode Visual Pulse (`Native.screenStreamPulse`, <0.1ms): continuously senses
 *   `motionActive`, `quietMs`, `driftRatio`, and `frontmostChangedSinceBaseline`.
 * - Eyes -> Mouth (Visual-Triggered Soft Supersede): when an external scene shift happens
 *   while Halo is narrating (page navigated, window switched, popup appeared), the active
 *   short clause finishes landing naturally while stale un-spoken clauses about the old screen
 *   are silently dropped and stale `annotate_screen` marks are cleared.
 * - Eyes -> Hands (Pre-Action Visual Guard): right before coordinate- or focus-sensitive GUI
 *   mutations (`mouse_click`, `mouse_drag`, `keyboard_type`, `annotate_screen`), checks the
 *   live video pulse so Halo never blindly clicks or types onto a stale/switched screen.
 */

import { Native, type ScreenStreamPulse } from "../native";
import { logEvent } from "./logger";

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

const FOCUS_SENSITIVE_TOOLS = new Set([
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

export interface LiveVisualSyncControllerOptions {
  /** Poll interval for zero-encode SCStream Visual Pulse while active (default 140ms). */
  pollIntervalMs?: number;
  /** Grace window (ms) after Halo finishes its own GUI action before treating changes as external. */
  selfActionGraceMs?: number;
  /** Optional pulse probe override for deterministic unit testing. */
  pulseProbe?: () => Promise<ScreenStreamPulse>;
  /** Fires when an external scene shift occurs while Halo is speaking/thinking. */
  onExternalSceneShift?: (event: VisualDriftEvent) => void;
  /** Fires IMMEDIATELY if an unexpected focus steal or massive scene jump happens WHILE Halo's hand is acting (`Look-While-Acting`). */
  onMidActionAnomaly?: (event: VisualDriftEvent) => void;
  /** Optional clear hook invoked when an external scene shift invalidates active on-screen annotations. */
  onClearStaleAnnotation?: (event: VisualDriftEvent) => void;
}

/**
 * Turn/run-scoped controller keeping Halo's 5fps live video stream continuously coupled to
 * Halo's mouth (`LiveSpeechBeatScheduler`) and hands (`ActionQueue` / tool executor).
 */
export class LiveVisualSyncController {
  private readonly pollIntervalMs: number;
  private readonly selfActionGraceMs: number;
  private readonly pulseProbe: () => Promise<ScreenStreamPulse>;
  private readonly onExternalSceneShift?: (event: VisualDriftEvent) => void;
  private readonly onMidActionAnomaly?: (event: VisualDriftEvent) => void;
  private readonly onClearStaleAnnotation?: (event: VisualDriftEvent) => void;

  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private stopped = false;
  private selfActionDepth = 0;
  private activeSelfToolName: string | null = null;
  private lastSelfActionEndedAt = 0;
  private baselineApp = "";
  private baselineSeq = 0;
  private lastHandledShiftSeq = 0;
  private lastSceneShiftBaselineSeq = -1;
  private lastSceneShiftDriftRatio = 0;
  private hasActiveAnnotation = false;
  private pendingShiftNote: string | null = null;
  private latestPulse: ScreenStreamPulse | null = null;

  constructor(opts: LiveVisualSyncControllerOptions = {}) {
    this.pollIntervalMs = Math.max(60, opts.pollIntervalMs ?? 140);
    this.selfActionGraceMs = Math.max(150, opts.selfActionGraceMs ?? 1200);
    this.pulseProbe = opts.pulseProbe ?? (() => Native.screenStreamPulse());
    this.onExternalSceneShift = opts.onExternalSceneShift;
    this.onMidActionAnomaly = opts.onMidActionAnomaly;
    this.onClearStaleAnnotation = opts.onClearStaleAnnotation;
  }

  start(): void {
    if (this.stopped || this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Anchors the controller's baseline whenever a fresh live SCStream frame is handed to the LLM. */
  onFrameAnchored(frontmostApp?: string, streamSeq?: number): void {
    if (frontmostApp?.trim()) {
      this.baselineApp = frontmostApp.trim();
    }
    if (typeof streamSeq === "number" && streamSeq > 0) {
      this.baselineSeq = streamSeq;
      this.lastHandledShiftSeq = Math.max(this.lastHandledShiftSeq, streamSeq);
    }
    this.lastSceneShiftBaselineSeq = -1;
    this.lastSceneShiftDriftRatio = 0;
  }

  markAnnotationActive(active: boolean): void {
    this.hasActiveAnnotation = active;
  }

  beginSelfAction(toolName?: string): void {
    this.selfActionDepth += 1;
    if (toolName?.trim()) {
      this.activeSelfToolName = toolName.trim();
    }
  }

  endSelfAction(opts?: { updatedFrontmostApp?: string }): void {
    this.selfActionDepth = Math.max(0, this.selfActionDepth - 1);
    if (this.selfActionDepth === 0) {
      this.activeSelfToolName = null;
    }
    this.lastSelfActionEndedAt = Date.now();
    if (opts?.updatedFrontmostApp?.trim()) {
      this.baselineApp = opts.updatedFrontmostApp.trim();
    }
  }

  consumePendingShiftNote(): string | null {
    const note = this.pendingShiftNote;
    this.pendingShiftNote = null;
    return note;
  }

  getLatestPulse(): ScreenStreamPulse | null {
    return this.latestPulse;
  }

  async tick(): Promise<VisualDriftEvent | null> {
    if (this.stopped || this.polling) return null;
    this.polling = true;
    try {
      const pulse = await this.pulseProbe();
      this.latestPulse = pulse;
      if (this.stopped || !pulse.running || pulse.seq <= this.lastHandledShiftSeq) {
        return null;
      }
      // Always-On Sight (`Look-While-Acting`): even while Halo's hand is actively executing a tool,
      // keep watching the 5fps SCStream pulse so unexpected focus steals or massive screen jumps
      // trigger an immediate graceful hand soft-lift instead of blind continuation.
      if (this.selfActionDepth > 0) {
        const anomaly = evaluateMidActionVisualAnomaly({
          pulse,
          expectedApp: this.baselineApp,
          activeToolName: this.activeSelfToolName,
        });
        if (!anomaly) return null;
        this.lastHandledShiftSeq = anomaly.seq;
        this.pendingShiftNote = anomaly.summary;
        if (anomaly.currentApp && !isHaloSelfAppName(anomaly.currentApp)) {
          this.baselineApp = anomaly.currentApp;
        }
        logEvent({
          level: "debug",
          module: "screen",
          event: "screen.mid_action_anomaly",
          ok: true,
          msg: `Live SCStream detected mid-action anomaly: ${anomaly.summary}`,
          data: {
            kind: anomaly.kind,
            tool: this.activeSelfToolName,
            seq: anomaly.seq,
            driftRatio: anomaly.driftRatio,
            prevApp: anomaly.prevApp,
            currentApp: anomaly.currentApp,
          },
        });
        this.onMidActionAnomaly?.(anomaly);
        return anomaly;
      }

      const msSinceSelf =
        this.lastSelfActionEndedAt > 0 ? Date.now() - this.lastSelfActionEndedAt : 99_999;
      const drift = evaluateExternalVisualDrift({
        pulse,
        expectedApp: this.baselineApp,
        selfActionInFlight: this.selfActionDepth > 0,
        msSinceSelfActionEnded: msSinceSelf,
        selfActionGraceMs: this.selfActionGraceMs,
      });
      if (!drift) return null;

      // Deduplicate repeated `scene_shifted` notifications measured against the same stale
      // ObjC visual baseline while the LLM is still thinking (prevents 140ms supersede storms).
      const pulseBaseline = typeof pulse.baselineSeq === "number" ? pulse.baselineSeq : this.baselineSeq;
      if (
        drift.kind === "scene_shifted" &&
        this.lastSceneShiftBaselineSeq === pulseBaseline &&
        Math.abs(drift.driftRatio - this.lastSceneShiftDriftRatio) < 0.14
      ) {
        this.lastHandledShiftSeq = drift.seq;
        return null;
      }

      this.lastHandledShiftSeq = drift.seq;
      if (drift.kind === "scene_shifted") {
        this.lastSceneShiftBaselineSeq = pulseBaseline;
        this.lastSceneShiftDriftRatio = drift.driftRatio;
      }
      this.pendingShiftNote = drift.summary;
      if (drift.currentApp && !isHaloSelfAppName(drift.currentApp)) {
        this.baselineApp = drift.currentApp;
      }
      logEvent({
        level: "debug",
        module: "screen",
        event: "screen.external_scene_shift",
        ok: true,
        msg: `Live SCStream detected external scene shift: ${drift.summary}`,
        data: {
          kind: drift.kind,
          seq: drift.seq,
          baselineSeq: this.baselineSeq,
          driftRatio: drift.driftRatio,
          prevApp: drift.prevApp,
          currentApp: drift.currentApp,
          hadAnnotation: this.hasActiveAnnotation,
        },
      });
      if (this.hasActiveAnnotation) {
        this.hasActiveAnnotation = false;
        try {
          this.onClearStaleAnnotation?.(drift);
        } catch {
          // Ignore observer errors
        }
      }
      try {
        this.onExternalSceneShift?.(drift);
      } catch {
        // Ignore observer errors
      }
      return drift;
    } catch {
      return null;
    } finally {
      this.polling = false;
    }
  }

  /**
   * Zero-encode (<0.1ms) live video pulse check right before committing a coordinate- or
   * focus-sensitive desktop action.
   */
  async checkPreActionGuard(params: {
    toolName: string;
    stepAlreadyMutatedScreen: boolean;
    batchLaunchedApp?: boolean;
  }): Promise<PreActionVisualGuardDecision> {
    if (!FOCUS_SENSITIVE_TOOLS.has(params.toolName)) {
      return { allow: true };
    }
    try {
      const pulse = await this.pulseProbe();
      this.latestPulse = pulse;
      return evaluatePreActionVisualGuard({
        toolName: params.toolName,
        pulse,
        expectedApp: this.baselineApp,
        stepAlreadyMutatedScreen: params.stepAlreadyMutatedScreen,
        batchLaunchedApp: params.batchLaunchedApp,
      });
    } catch {
      return { allow: true };
    }
  }
}
