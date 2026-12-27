import { Native, type ScreenStreamPulse } from "../../native";
import { logEvent } from "../system/logger";
import {
  evaluateExternalVisualDrift,
  evaluateMidActionVisualAnomaly,
  evaluatePreActionVisualGuard,
  FOCUS_SENSITIVE_TOOLS,
  isHaloSelfAppName,
  isTransientOverlayAppName,
  type PreActionVisualGuardDecision,
  type VisualDriftEvent,
} from "./visual-sync-rules";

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
