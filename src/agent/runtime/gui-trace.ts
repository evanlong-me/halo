import { isVoiceInteractionMode, settings, type MouseSpeed } from "../../llm/providers";
import { realtimeLiveActive } from "../live/state";
import { isMcpToolName } from "../tools/mcp";
import { Native } from "../../native";
import { buildEffectiveSystemPrompt, buildSplitSystemPrompt, type PlanStepStatus, type TaskPlanStep } from "../memory/context";
import { buildWorkingMemoryEchoSection } from "../memory/flow";
import { buildKnowledgePromptSection } from "../memory/knowledge";
import { buildMemoryPromptSection } from "../memory/index";
import { activeAgent, buildTrajectoryHintForPrompt } from "../memory/sessions";
import { buildSkillsPromptSection } from "../tools/skills";
import { logEvent } from "../system/logger";
import { liveTaskPlan, runtimeState } from "./state";
import { formatTurnContextAnchor, getAppAwareMemoryHintForApp } from "./conversation-store";


export interface GuiActionTraceMeta {
  tool: string;
  label?: string;
  requestedSpace?: string;
  rawCoords?: [number, number];
  resolvedCoords?: [number, number];
  axSnapped?: boolean;
  axSnapDeltaPx?: number;
  axSnapTitle?: string;
  windowApp?: string;
  windowWasInactive?: boolean;
  activatedBeforeClick?: boolean;
  haloOccluded?: boolean;
  hitRole?: string;
  hitTitle?: string;
  hitValue?: string;
  hitSelected?: boolean;
  actionMs?: number;
}

export interface GuiTraceEntry extends GuiActionTraceMeta {
  ts: string;
  mode: "live" | "control";
  turnId: number;
  step: number;
  ok: boolean;
  frontmostBefore?: string;
  frontmostAfter?: string;
  frameSource?: string;
  frameAgeMs?: number;
  captureMs?: number;
  frameHash?: string;
  screenChanged?: boolean;
  roiChanged?: boolean;
}

export function buildGuiTraceEntry(input: Omit<GuiTraceEntry, "ts">): GuiTraceEntry {
  return {
    ts: new Date().toISOString(),
    ...input,
  };
}

export function recordGuiTraceAsync(
  entry: GuiTraceEntry,
  ctx?: { sessionId?: string; runId?: string; turnId?: string },
): void {
  try {
    const changed = Boolean(entry.screenChanged || entry.roiChanged);
    logEvent({
      level: !entry.ok ? "error" : entry.haloOccluded || !changed ? "warn" : "info",
      module: "gui",
      event: "gui.action",
      sessionId: ctx?.sessionId,
      runId: ctx?.runId,
      turnId: ctx?.turnId,
      step: entry.step,
      mode: entry.mode === "live" ? "realtime" : "control",
      ok: entry.ok,
      durationMs: entry.actionMs,
      msg: `${entry.tool}${entry.label ? ` (${entry.label})` : ""}${entry.windowApp ? ` @ ${entry.windowApp}` : ""} · screenChanged=${Boolean(entry.screenChanged)}`,
      data: {
        tool: entry.tool,
        ...(entry.label ? { label: entry.label } : {}),
        ...(entry.requestedSpace ? { requestedSpace: entry.requestedSpace } : {}),
        ...(entry.rawCoords ? { rawCoords: entry.rawCoords } : {}),
        ...(entry.resolvedCoords ? { resolvedCoords: entry.resolvedCoords } : {}),
        ...(entry.axSnapped ? { axSnapped: true, axSnapDeltaPx: entry.axSnapDeltaPx, axSnapTitle: entry.axSnapTitle } : {}),
        ...(entry.windowApp ? { windowApp: entry.windowApp } : {}),
        ...(entry.windowWasInactive ? { windowWasInactive: true } : {}),
        ...(entry.activatedBeforeClick ? { activatedBeforeClick: true } : {}),
        ...(entry.haloOccluded ? { haloOccluded: true } : {}),
        ...(entry.hitRole ? { hitRole: entry.hitRole } : {}),
        ...(entry.hitTitle ? { hitTitle: entry.hitTitle } : {}),
        ...(entry.hitValue ? { hitValue: entry.hitValue } : {}),
        ...(typeof entry.hitSelected === "boolean" ? { hitSelected: entry.hitSelected } : {}),
        ...(entry.frontmostBefore ? { frontmostBefore: entry.frontmostBefore } : {}),
        ...(entry.frontmostAfter ? { frontmostAfter: entry.frontmostAfter } : {}),
        ...(entry.frameSource ? { frameSource: entry.frameSource } : {}),
        ...(typeof entry.frameAgeMs === "number" ? { frameAgeMs: entry.frameAgeMs } : {}),
        ...(typeof entry.captureMs === "number" ? { captureMs: entry.captureMs } : {}),
        ...(entry.frameHash ? { frameHash: entry.frameHash } : {}),
        ...(typeof entry.screenChanged === "boolean" ? { screenChanged: entry.screenChanged } : {}),
        ...(typeof entry.roiChanged === "boolean" ? { roiChanged: entry.roiChanged } : {}),
      },
    });
  } catch {
    // Non-fatal in test/headless environments
  }
}
