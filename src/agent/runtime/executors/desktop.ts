import { Window } from "nsh/desktop";
import type { ImageAttachment } from "../../../llm/protocol";
import { getControlProvider, isVoiceInteractionMode, settings } from "../../../llm/providers";
import type { ScreenCaptureResult } from "../../../native";
import type { BrushWeight } from "../../cursor/hand-bus";
import { formatProtectedWindowsNotice } from "../capture";
import { getAppAwareMemoryHintForApp } from "../conversation-store";
import { Native } from "../../../native";
import { beginSpatialCursorAction, endSpatialCursorAction, clearCursorActivity, CURSOR_PRIORITY, dispatchCursorCommand, retainSpatialCursorDwell, setCursorActivity, setCursorCircleHoldActive } from "../../cursor/status";
import { circleVirtualCursorAt, clearVirtualCursorAll, clearVirtualCursorCircleOnly, hideVirtualCursor, normalizeBrushWeight, parseSketchPointsList, parseSketchStrokesDetailedArg, refreshVirtualCursorCircleHold, resolveScreenAnnotationStyle, resolveTargetCoords, scaleScreenPointToGlobal, setCursorStatus } from "../../cursor/coords";
import { realtimeLiveActive, realtimeLiveStatus } from "../../live/state";
import { isLocalSpeechBusy, waitForLocalSpeechIdle } from "../../live/audio-telemetry";
import { readKnowledgeNote, saveKnowledgeNote, searchKnowledge } from "../../memory/knowledge";
import { forgetMemory, saveMemory, searchMemories, updateMemoryProfile, type MemoryCategory } from "../../memory";
import { loadSkillByName } from "../../tools/skills";
import { executeMcpTool, isMcpToolName } from "../../tools/mcp";
import { webFetch, webSearch } from "../../tools/web";
import { logEvent, queryLogs, type LogLevel, type LogModule } from "../../system/logger";
import { outcomeSpeaking, speakTextIfReady, waitForStandaloneSpeechIdle } from "../../voice";
import { playSfx } from "../../voice/sfx";
import { assessToolRisk, requestActionConfirmation } from "../action-guard";
import { cursorHintForTool, normalizePlanSteps, recordGuiTraceAsync, resolveEffectiveActionSpeed, type GuiActionTraceMeta } from "../prompt-builder";
import { unlockExecutionToolGroups } from "../tool-policy";
import { agentStatusText, controlInputGuard, HUMAN_TAKEOVER_GUARDED_TOOLS, HUMAN_TAKEOVER_THRESHOLD_PX, liveTaskPlan, runtimeState, sleepAbortable, type ToolExecOutcome } from "../state";

import { executeMouseTool } from "./mouse";

export async function executeDesktopTool(
  name: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
  opts?: { skipCursorHint?: boolean },
): Promise<ToolExecOutcome | null> {
  const s = settings();
  const mouseRes = await executeMouseTool(name, args, signalRef, opts);
  if (mouseRes) return mouseRes;
  switch (name) {
    case "capture_screen": {
      const { preset } = getControlProvider();
      const cap: ScreenCaptureResult = await Native.captureScreen(1920, true, {
        useStreamCache: true,
        quality: 0.84,
        aspectAlign: preset.protocol === "anthropic",
        maxFrameAgeMs: 600,
      });
      runtimeState.lastCaptureMeta = {
        imageWidth: cap.imageWidth,
        imageHeight: cap.imageHeight,
        logicalOriginX: cap.logicalOriginX ?? 0,
        logicalOriginY: cap.logicalOriginY ?? 0,
        logicalWidth: cap.logicalWidth,
        logicalHeight: cap.logicalHeight,
      };
      runtimeState.lastCaptureScreens = Array.isArray(cap.screens) ? cap.screens : [];
      runtimeState.lastCompositeLayout = null;
      if (cap.frontmostApp) runtimeState.lastFrontmostApp = cap.frontmostApp;
      if (Number.isFinite(cap.cursorX) && Number.isFinite(cap.cursorY)) {
        runtimeState.lastCursorPos = { x: cap.cursorX, y: cap.cursorY };
      }
      const multiImages: ImageAttachment[] =
        runtimeState.lastCaptureScreens.length > 0
          ? runtimeState.lastCaptureScreens.map((sc) => ({
              base64: sc.base64,
              mimeType: sc.mimeType,
              label: sc.label,
            }))
          : [{ base64: cap.base64, mimeType: cap.mimeType }];
      const totalDisplays = Math.max(1, runtimeState.lastCaptureScreens.length);
      const screenSuffix = totalDisplays > 1 ? ` · ${totalDisplays} 屏` : "";
      const label = `预览 ${cap.frontmostApp || "桌面"}${cap.frontmostWindow ? ` · ${cap.frontmostWindow.slice(0, 18)}` : ""}${screenSuffix}`;
      const appHint = getAppAwareMemoryHintForApp(cap.frontmostApp || runtimeState.lastFrontmostApp);
      const protectedNotice = formatProtectedWindowsNotice(cap.protectedWindows);
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({
          coordinateSpace: "normalized",
          imageWidth: cap.imageWidth,
          imageHeight: cap.imageHeight,
          logicalWidth: cap.logicalWidth,
          logicalHeight: cap.logicalHeight,
          frameSource: cap.frameSource || "scstream_live",
          frameAgeMs: cap.frameAgeMs ?? 0,
          screenCount: totalDisplays,
          ...(appHint ? { appExperience: appHint } : {}),
          ...(protectedNotice ? { protectedWindowNotice: protectedNotice } : {}),
          ...(Array.isArray(cap.protectedWindows) && cap.protectedWindows.length > 0
            ? { protectedWindows: cap.protectedWindows }
            : {}),
          screens: runtimeState.lastCaptureScreens.map((sc) => ({
            screen: sc.screenIndex,
            isCursorScreen: sc.isCursorScreen,
            imageWidth: sc.imageWidth,
            imageHeight: sc.imageHeight,
            logicalWidth: Math.round(sc.logicalWidth),
            logicalHeight: Math.round(sc.logicalHeight),
          })),
          cursorX: Math.round(cap.cursorX),
          cursorY: Math.round(cap.cursorY),
          frontmostApp: cap.frontmostApp,
          frontmostWindow: cap.frontmostWindow,
        }),
        images: multiImages,
      };
    }

    case "keyboard_type": {
      const text = String(args.text ?? "");
      const pressEnter = Boolean(args.press_enter);
      const label = `输入 "${text.slice(0, 24)}${text.length > 24 ? "…" : ""}"`;
      const spatialToken = beginSpatialCursorAction(label);
      let res: Awaited<ReturnType<typeof Native.keyboardType>>;
      try {
        res = await Native.keyboardType(text, pressEnter, {
          useActiveIme: true,
          speed: resolveEffectiveActionSpeed(),
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      return {
        ok: res.ok,
        summary: label,
        content: JSON.stringify({
          ok: res.ok,
          typedLength: text.length,
        }),
        guiTrace: {
          tool: "keyboard_type",
          label,
        },
        recordedStep: {
          kind: "type",
          label,
          tool: "keyboard_type",
          args: { text, press_enter: pressEnter },
          app: runtimeState.lastFrontmostApp || undefined,
        },
      };
    }

    case "keyboard_hotkey": {
      const keys = Array.isArray(args.keys) ? args.keys.map(String) : [];
      const label = `快捷键 ${keys.join("+")}`;
      const spatialToken = beginSpatialCursorAction(label);
      try {
        await Native.keyboardHotkey(keys);
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({ ok: true, keys }),
        recordedStep: {
          kind: "hotkey",
          label,
          tool: "keyboard_hotkey",
          args: { keys },
          app: runtimeState.lastFrontmostApp || undefined,
        },
      };
    }

    default:
      return null;
  }
}
