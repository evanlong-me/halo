import { Window } from "nsh/desktop";
import { isVoiceInteractionMode, settings } from "../../../llm/providers";
import { Native } from "../../../native";
import { clearCursorActivity, CURSOR_PRIORITY, dispatchCursorCommand, retainSpatialCursorDwell, setCursorActivity, setCursorCircleHoldActive } from "../../cursor/status";
import { circleVirtualCursorAt, clearVirtualCursorAll, clearVirtualCursorCircleOnly, hideVirtualCursor, parseSketchStrokesDetailedArg, refreshVirtualCursorCircleHold, resolveScreenAnnotationStyle, resolveTargetCoords, scaleScreenPointToGlobal, setCursorStatus } from "../../cursor/coords";
import { realtimeLiveActive, realtimeLiveStatus } from "../../live/state";
import { isLocalSpeechBusy, waitForLocalSpeechIdle } from "../../live/audio-telemetry";
import { readKnowledgeNote, saveKnowledgeNote, searchKnowledge } from "../../memory/knowledge";
import { forgetMemory, saveMemory, searchMemories, updateMemoryProfile, type MemoryCategory } from "../../memory";
import { loadSkillByName } from "../../tools/skills";
import { executeMcpTool, isMcpToolName } from "../../tools/mcp";
import { webFetch, webSearch } from "../../tools/web";
import { logEvent, queryLogs, summarizeToolArgsForLog, type LogLevel, type LogModule } from "../../system/logger";
import { outcomeSpeaking, speakTextIfReady, waitForStandaloneSpeechIdle } from "../../voice";
import { playSfx } from "../../voice/sfx";
import { assessToolRisk, requestActionConfirmation } from "../action-guard";
import { cursorHintForTool, normalizePlanSteps, recordGuiTraceAsync, resolveEffectiveActionSpeed, type GuiActionTraceMeta } from "../prompt-builder";
import { unlockExecutionToolGroups } from "../tool-policy";
import { agentStatusText, controlInputGuard, HUMAN_TAKEOVER_GUARDED_TOOLS, HUMAN_TAKEOVER_THRESHOLD_PX, liveTaskPlan, runtimeState, sleepAbortable, type ToolExecOutcome } from "../state";
import { executeAgentTool } from "./agent";
import { executeAnnotateTool } from "./annotate";
import { executeDesktopTool } from "./desktop";
import { executeSystemTool } from "./system";

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
  opts?: { skipCursorHint?: boolean },
): Promise<ToolExecOutcome> {
  const startedAt = Date.now();
  try {
    const outcome = await executeToolBody(name, args, signalRef, opts);
    if (name !== "logs_query") {
      logEvent({
        level: outcome.ok ? "info" : "warn",
        module: "tool",
        event: "tool.exec",
        ok: outcome.ok,
        durationMs: Date.now() - startedAt,
        msg: `${name}: ${outcome.summary}`,
        data: {
          tool: name,
          isMcp: isMcpToolName(name),
          argsSummary: summarizeToolArgsForLog(name, args),
          resultSummary: outcome.summary.slice(0, 160),
          ...(outcome.ok ? {} : { errorPreview: outcome.content.slice(0, 240) }),
        },
      });
    }
    return outcome;
  } catch (err) {
    const isHumanTakeover = err instanceof Error && err.message === "__HUMAN_TAKEOVER__";
    logEvent({
      level: isHumanTakeover ? "warn" : "error",
      module: "tool",
      event: isHumanTakeover ? "tool.human_takeover" : "tool.error",
      ok: false,
      durationMs: Date.now() - startedAt,
      msg: isHumanTakeover ? `${name}: paused by human mouse takeover` : `${name} threw an error`,
      data: {
        tool: name,
        isMcp: isMcpToolName(name),
        argsSummary: summarizeToolArgsForLog(name, args),
      },
      ...(isHumanTakeover ? {} : { error: err }),
    });
    throw err;
  }
}


export async function executeToolBody(
  name: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
  opts?: { skipCursorHint?: boolean },
): Promise<ToolExecOutcome> {
  const s = settings();

  if (s.mouseTakeoverGuard && HUMAN_TAKEOVER_GUARDED_TOOLS.has(name)) {
    const takeover = await Native.checkHumanTakeover(HUMAN_TAKEOVER_THRESHOLD_PX).catch(() => null);
    if (takeover?.moved) {
      logEvent({
        level: "debug",
        module: "tool",
        event: "tool.human_takeover_probe",
        ok: false,
        msg: `Pre-tool mouse takeover detected before ${name}`,
        data: {
          tool: name,
          thresholdPx: HUMAN_TAKEOVER_THRESHOLD_PX,
          distance: Math.round(takeover.distance ?? 0),
          cursorX: Math.round(takeover.cursorX ?? 0),
          cursorY: Math.round(takeover.cursorY ?? 0),
          physicalEventVerified: Boolean(takeover.physicalEventVerified),
          physicalMoveEvents: takeover.physicalMoveEvents ?? 0,
          physicalDragOrClick: Boolean(takeover.physicalDragOrClick),
        },
      });
      controlInputGuard.invalidate("human_takeover");
      void Native.cancelActiveExecution().catch(() => undefined);
      throw new Error("__HUMAN_TAKEOVER__");
    }
  }

  // Explicit wait_for_speech pacing gate when requested by any interactive/visual tool call
  if (
    args.wait_for_speech === true &&
    (name.startsWith("mouse_") ||
      name === "screen_sweep_sample" ||
      name === "annotate_screen" ||
      name === "open_app" ||
      name === "keyboard_hotkey")
  ) {
    if (realtimeLiveActive()) {
      await waitForLocalSpeechIdle(180_000, signalRef, { minGraceMs: 120, settleQuietMs: 240 });
    } else if (outcomeSpeaking() || isLocalSpeechBusy()) {
      await waitForStandaloneSpeechIdle(180_000, signalRef);
    }
    if (signalRef?.aborted) {
      throw new Error("Aborted");
    }
  }

  const cursorHint = cursorHintForTool(name, args);
  if (cursorHint && !opts?.skipCursorHint) {
    setCursorStatus(cursorHint);
    if (realtimeLiveActive()) {
      realtimeLiveStatus.set(cursorHint);
    }
  }
  const handled =
    (await executeAgentTool(name, args, signalRef, opts)) ??
    (await executeDesktopTool(name, args, signalRef, opts)) ??
    (await executeAnnotateTool(name, args, signalRef, opts)) ??
    (await executeSystemTool(name, args, signalRef, opts));
  if (handled) return handled;
      if (isMcpToolName(name)) {
        const risk = assessToolRisk(name, args);
        if (risk.requiresConfirmation) {
          if (realtimeLiveActive() && settings().autoSpeakOutcome) {
            const promptText = `这步涉及敏感外部操作，我已经弹出确认窗了。同意的话直接跟我说一声，或者点弹窗允许。`;
            if (runtimeState.activeLiveTurnSpeakHook) {
              runtimeState.activeLiveTurnSpeakHook(promptText);
            } else {
              void speakTextIfReady(promptText, false);
            }
          }
          const approved = await requestActionConfirmation(name, risk.title, risk.detail, signalRef);
          if (!approved) {
            return {
              ok: false,
              summary: `用户已取消 ${name}`,
              content: JSON.stringify({
                cancelled: true,
                note: "User declined confirmation for this sensitive external MCP action.",
              }),
            };
          }
          if (!opts?.skipCursorHint) {
            const hint = cursorHintForTool(name, args);
            if (hint) setCursorStatus(hint);
          }
        }
        const mcpRes = await executeMcpTool(name, args, signalRef);
        return {
          ok: mcpRes.ok,
          summary: mcpRes.summary,
          content: mcpRes.content,
        };
      }
      return {
        ok: false,
        summary: `未知工具 ${name}`,
        content: JSON.stringify({ error: `Unknown tool: ${name}` }),
      };
}
