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


export async function executeMouseTool(
  name: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
  opts?: { skipCursorHint?: boolean },
): Promise<ToolExecOutcome | null> {
  const s = settings();
  switch (name) {
    case "mouse_move": {
      const x = Number(args.x ?? 0);
      const y = Number(args.y ?? 0);
      const target = resolveTargetCoords({
        x,
        y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
      const cursorLabel = rawLabel || "移动中…";
      const useLogical = target.coordinateSpace !== "image";
      const spatialToken = beginSpatialCursorAction(cursorLabel);
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action: "move",
          x: target.coordinateSpace === "image" ? x : target.logicalX,
          y: target.coordinateSpace === "image" ? y : target.logicalY,
          coordinateSpace: useLogical ? "logical" : "image",
          imageWidth: !useLogical ? target.screenMeta?.imageWidth : undefined,
          imageHeight: !useLogical ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: !useLogical ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: !useLogical ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: !useLogical ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: !useLogical ? target.screenMeta?.logicalHeight : undefined,
          label: cursorLabel,
          speed: resolveEffectiveActionSpeed(),
          skipAxProbe: true,
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      const stepLabel = rawLabel
        ? `${rawLabel} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`
        : `移动至 (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`;
      return {
        ok: res.ok,
        summary: res.ok ? stepLabel : "已取消移动",
        content: JSON.stringify(res),
        recordedStep: res.ok
          ? {
              kind: "move",
              label: rawLabel || "移动鼠标",
              tool: "mouse_move",
              args: { label: rawLabel || undefined },
              logicalX: Math.round(res.logicalX),
              logicalY: Math.round(res.logicalY),
              app: runtimeState.lastFrontmostApp || undefined,
            }
          : undefined,
      };
    }

    case "mouse_click": {
      const x = Number(args.x ?? 0);
      const y = Number(args.y ?? 0);
      const target = resolveTargetCoords({
        x,
        y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const button = args.button === "right" ? "right" : args.button === "middle" ? "middle" : "left";
      const clicks = Number(args.clicks ?? 1);
      const modifiers = Array.isArray(args.modifiers)
        ? args.modifiers.map((m) => String(m).trim().toLowerCase()).filter(Boolean)
        : undefined;
      const action =
        button === "right"
          ? "right_click"
          : button === "middle"
            ? "middle_click"
            : clicks >= 3
              ? "triple_click"
              : clicks === 2
                ? "double_click"
                : "click";
      const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
      const modPrefix = modifiers && modifiers.length > 0 ? `${modifiers.join("+")}+` : "";
      const cursorLabel =
        rawLabel ||
        (button === "right"
          ? "右键"
          : button === "middle"
            ? "中键"
            : clicks === 2
              ? "双击"
              : `${modPrefix}点击`);

      const useLogical = target.coordinateSpace !== "image";
      const spatialToken = beginSpatialCursorAction(cursorLabel);
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action,
          x: target.coordinateSpace === "image" ? x : target.logicalX,
          y: target.coordinateSpace === "image" ? y : target.logicalY,
          coordinateSpace: useLogical ? "logical" : "image",
          imageWidth: !useLogical ? target.screenMeta?.imageWidth : undefined,
          imageHeight: !useLogical ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: !useLogical ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: !useLogical ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: !useLogical ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: !useLogical ? target.screenMeta?.logicalHeight : undefined,
          label: cursorLabel,
          modifiers: modifiers && modifiers.length > 0 ? modifiers : undefined,
          speed: resolveEffectiveActionSpeed(),
          skipAxProbe: true,
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      const stepLabel = rawLabel
        ? `${rawLabel} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`
        : `${action} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`;
      return {
        ok: res.ok,
        summary: res.ok ? stepLabel : "已取消点击",
        content: JSON.stringify(res),
        guiTrace: {
          tool: "mouse_click",
          label: rawLabel || undefined,
          requestedSpace:
            typeof args.coordinate_space === "string" ? args.coordinate_space : "(default)",
          rawCoords: [x, y],
          resolvedCoords: [Math.round(res.logicalX), Math.round(res.logicalY)],
          windowApp: res.windowApp,
          actionMs: res.actionMs,
        },
        recordedStep: res.ok
          ? {
              kind: "click",
              label:
                rawLabel ||
                (button === "right"
                  ? "右键点击"
                  : button === "middle"
                    ? "中键点击"
                    : clicks === 2
                      ? "双击"
                      : clicks >= 3
                        ? "三击"
                        : `${modPrefix}点击`),
              tool: "mouse_click",
              args: { button, clicks, modifiers, label: rawLabel || undefined },
              logicalX: Math.round(res.logicalX),
              logicalY: Math.round(res.logicalY),
              app: res.windowApp || runtimeState.lastFrontmostApp || undefined,
            }
          : undefined,
      };
    }

    case "mouse_drag": {
      const fx = Number(args.from_x ?? 0);
      const fy = Number(args.from_y ?? 0);
      const tx = Number(args.to_x ?? 0);
      const ty = Number(args.to_y ?? 0);
      const dragButton = args.button === "right" ? "right" : "left";
      const modifiers = Array.isArray(args.modifiers)
        ? args.modifiers.map((m) => String(m).trim().toLowerCase()).filter(Boolean)
        : undefined;
      const target = resolveTargetCoords({
        x: fx,
        y: fy,
        x2: tx,
        y2: ty,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      // If caller provided curved intermediate waypoints on `mouse_drag`, route smoothly through curved path engine
      const rawDragWaypoints = parseSketchPointsList(args.points);
      let curvedStrokes: Array<Array<{ x: number; y: number; pauseMs?: number }>> | undefined;
      if (rawDragWaypoints.length > 0) {
        const merged = [
          { x: fx, y: fy },
          ...rawDragWaypoints,
          { x: tx, y: ty },
        ];
        curvedStrokes = [
          merged.map((pt) => {
            const resolvedPt = resolveTargetCoords({
              x: pt.x,
              y: pt.y,
              coordinateSpace: args.coordinate_space,
              screen: args.screen,
            });
            return {
              x: resolvedPt.coordinateSpace === "image" ? pt.x : resolvedPt.logicalX,
              y: resolvedPt.coordinateSpace === "image" ? pt.y : resolvedPt.logicalY,
              ...(pt.pauseMs ? { pauseMs: pt.pauseMs } : {}),
            };
          }),
        ];
      }
      const dragLabel = dragButton === "right" ? "右键拖拽" : "拖拽";
      const spatialToken = beginSpatialCursorAction(dragLabel);
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action: dragButton === "right" ? "right_drag" : "drag",
          x: target.coordinateSpace === "image" ? fx : target.logicalX,
          y: target.coordinateSpace === "image" ? fy : target.logicalY,
          x2: target.coordinateSpace === "image" ? tx : (target.logicalX2 ?? tx),
          y2: target.coordinateSpace === "image" ? ty : (target.logicalY2 ?? ty),
          strokes: curvedStrokes,
          sketchStyle: curvedStrokes ? "precise" : undefined,
          sketchPace: curvedStrokes ? "thoughtful" : undefined,
          coordinateSpace: target.coordinateSpace === "image" ? "image" : "logical",
          imageWidth: target.coordinateSpace === "image" ? target.screenMeta?.imageWidth : undefined,
          imageHeight: target.coordinateSpace === "image" ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: target.coordinateSpace === "image" ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: target.coordinateSpace === "image" ? target.screenMeta?.logicalHeight : undefined,
          label: dragLabel,
          modifiers: modifiers && modifiers.length > 0 ? modifiers : undefined,
          speed: resolveEffectiveActionSpeed(),
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      return {
        ok: res.ok,
        summary: res.ok
          ? `拖拽至 (${Math.round(target.logicalX2 ?? tx)}, ${Math.round(target.logicalY2 ?? ty)})`
          : "已取消拖拽",
        content: JSON.stringify(res),
        recordedStep: res.ok
          ? {
              kind: "drag",
              label: dragButton === "right" ? "右键拖拽界面元素" : "拖拽界面元素",
              tool: "mouse_drag",
              args: { button: dragButton, modifiers },
              logicalX: Math.round(target.logicalX),
              logicalY: Math.round(target.logicalY),
              logicalX2: Math.round(target.logicalX2 ?? tx),
              logicalY2: Math.round(target.logicalY2 ?? ty),
              app: runtimeState.lastFrontmostApp || undefined,
            }
          : undefined,
      };
    }

    case "mouse_sketch": {
      const detailedStrokes = parseSketchStrokesDetailedArg(args.strokes);
      if (detailedStrokes.length === 0) {
        return {
          ok: false,
          summary: "画板勾勒参数为空",
          content: JSON.stringify({
            ok: false,
            error: "strokes must contain at least one stroke with points [{x, y}]",
          }),
        };
      }
      const rawStyle = typeof args.style === "string" ? args.style.trim().toLowerCase() : "sketch";
      const sketchStyle: "sketch" | "fluid" | "precise" =
        rawStyle === "fluid" ? "fluid" : rawStyle === "precise" ? "precise" : "sketch";
      const rawPace = typeof args.pace === "string" ? args.pace.trim().toLowerCase() : "thoughtful";
      const sketchPace: "delicate" | "thoughtful" | "expressive" =
        rawPace === "delicate"
          ? "delicate"
          : rawPace === "expressive"
            ? "expressive"
            : "thoughtful";
      const sketchWeight: BrushWeight = normalizeBrushWeight(args.weight) ?? "medium";
      const strokeWeights = detailedStrokes.map((st) => st.weight ?? null);
      const sketchLabel =
        typeof args.label === "string" && args.label.trim()
          ? args.label.trim().slice(0, 12)
          : sketchWeight === "light"
            ? "轻笔勾勒"
            : sketchWeight === "heavy"
              ? "重笔勾勒"
              : "勾勒笔触";

      const firstRaw = detailedStrokes[0].points[0];
      const lastRawStroke = detailedStrokes[detailedStrokes.length - 1].points;
      const lastRaw = lastRawStroke[lastRawStroke.length - 1];
      const anchorTarget = resolveTargetCoords({
        x: firstRaw.x,
        y: firstRaw.y,
        x2: lastRaw.x,
        y2: lastRaw.y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });

      const resolvedStrokes = detailedStrokes.map((stroke) =>
        stroke.points.map((pt) => {
          const r = resolveTargetCoords({
            x: pt.x,
            y: pt.y,
            coordinateSpace: args.coordinate_space,
            screen: args.screen,
          });
          return {
            x: r.coordinateSpace === "image" ? pt.x : r.logicalX,
            y: r.coordinateSpace === "image" ? pt.y : r.logicalY,
            ...(pt.pauseMs ? { pauseMs: pt.pauseMs } : {}),
            ...(pt.pressure !== undefined ? { pressure: pt.pressure } : {}),
          };
        }),
      );

      const spatialToken = beginSpatialCursorAction(sketchLabel);
      runtimeState.activeAnnotateScreenDepth += 1;
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action: "sketch",
          x: anchorTarget.coordinateSpace === "image" ? firstRaw.x : anchorTarget.logicalX,
          y: anchorTarget.coordinateSpace === "image" ? firstRaw.y : anchorTarget.logicalY,
          x2:
            anchorTarget.coordinateSpace === "image"
              ? lastRaw.x
              : (anchorTarget.logicalX2 ?? anchorTarget.logicalX),
          y2:
            anchorTarget.coordinateSpace === "image"
              ? lastRaw.y
              : (anchorTarget.logicalY2 ?? anchorTarget.logicalY),
          strokes: resolvedStrokes,
          sketchStyle,
          sketchPace,
          sketchWeight,
          strokeWeights: strokeWeights.some((w) => w !== null) ? strokeWeights : undefined,
          coordinateSpace: anchorTarget.coordinateSpace === "image" ? "image" : "logical",
          imageWidth:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.imageWidth
              : undefined,
          imageHeight:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.imageHeight
              : undefined,
          logicalOriginX:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.logicalOriginX
              : undefined,
          logicalOriginY:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.logicalOriginY
              : undefined,
          logicalWidth:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.logicalWidth
              : undefined,
          logicalHeight:
            anchorTarget.coordinateSpace === "image"
              ? anchorTarget.screenMeta?.logicalHeight
              : undefined,
          label: sketchLabel,
          speed: s.mouseSpeed,
        });
      } finally {
        runtimeState.activeAnnotateScreenDepth = Math.max(0, runtimeState.activeAnnotateScreenDepth - 1);
        endSpatialCursorAction(spatialToken);
      }

      const strokeCount = resolvedStrokes.length;
      const pointCount = resolvedStrokes.reduce((acc, st) => acc + st.length, 0);
      return {
        ok: res.ok,
        summary: res.ok
          ? `${sketchLabel}（${strokeCount} 笔曲线，${pointCount} 节点）`
          : "已取消画板勾勒",
        content: JSON.stringify({
          ...res,
          strokeCount,
          pointCount,
          style: sketchStyle,
          pace: sketchPace,
          weight: sketchWeight,
        }),
        recordedStep: res.ok
          ? {
              kind: "drag",
              label: sketchLabel,
              tool: "mouse_sketch",
              args: { style: sketchStyle, pace: sketchPace, weight: sketchWeight, strokeCount },
              logicalX: Math.round(anchorTarget.logicalX),
              logicalY: Math.round(anchorTarget.logicalY),
              logicalX2: Math.round(anchorTarget.logicalX2 ?? anchorTarget.logicalX),
              logicalY2: Math.round(anchorTarget.logicalY2 ?? anchorTarget.logicalY),
              app: runtimeState.lastFrontmostApp || undefined,
            }
          : undefined,
      };
    }

    case "mouse_scroll": {
      const x = Number(args.x ?? 400);
      const y = Number(args.y ?? 400);
      const dy = Number(args.dy ?? -240);
      const dx = Number(args.dx ?? 0);
      const target = resolveTargetCoords({
        x,
        y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const scrollDirLabel =
        Math.abs(dy) >= Math.abs(dx)
          ? dy <= 0
            ? "向下滚动"
            : "向上滚动"
          : dx >= 0
            ? "向左滚动"
            : "向右滚动";
      const spatialToken = beginSpatialCursorAction(scrollDirLabel);
      let res: Awaited<ReturnType<typeof Native.mouseAction>>;
      try {
        res = await Native.mouseAction({
          action: "scroll",
          x: target.coordinateSpace === "image" ? x : target.logicalX,
          y: target.coordinateSpace === "image" ? y : target.logicalY,
          dx,
          dy,
          coordinateSpace: target.coordinateSpace === "image" ? "image" : "logical",
          imageWidth: target.coordinateSpace === "image" ? target.screenMeta?.imageWidth : undefined,
          imageHeight: target.coordinateSpace === "image" ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: target.coordinateSpace === "image" ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: target.coordinateSpace === "image" ? target.screenMeta?.logicalHeight : undefined,
          label: scrollDirLabel,
          speed: resolveEffectiveActionSpeed(),
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      return {
        ok: res.ok,
        summary: res.ok ? `滚动 dy=${dy}` : "已取消滚动",
        content: JSON.stringify(res),
        recordedStep: res.ok
          ? {
              kind: "scroll",
              label: dy < 0 ? "向下滚动" : "向上滚动",
              tool: "mouse_scroll",
              args: { dx, dy },
              logicalX: Math.round(res.logicalX),
              logicalY: Math.round(res.logicalY),
              app: runtimeState.lastFrontmostApp || undefined,
            }
          : undefined,
      };
    }

    default:
      return null;
  }
}
