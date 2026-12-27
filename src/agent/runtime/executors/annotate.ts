import { Window } from "nsh/desktop";
import type { ImageAttachment } from "../../../llm/protocol";
import { settings } from "../../../llm/providers";
import { computeAdaptiveNoteHoldSeconds, splitScreenNoteCards } from "../../cursor/fallback-note";
import type { ScreenAnnotationStyle } from "../../cursor/coords";
import { Native } from "../../../native";
import { beginSpatialCursorAction, endSpatialCursorAction, clearCursorActivity, CURSOR_PRIORITY, dispatchCursorCommand, retainSpatialCursorDwell, setCursorActivity, setCursorCircleHoldActive } from "../../cursor/status";
import { circleVirtualCursorAt, clearVirtualCursorAll, clearVirtualCursorCircleOnly, hideVirtualCursor, parseSketchStrokesDetailedArg, refreshVirtualCursorCircleHold, resolveScreenAnnotationStyle, resolveTargetCoords, scaleScreenPointToGlobal, setCursorStatus } from "../../cursor/coords";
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

export async function executeAnnotateTool(
  name: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
  opts?: { skipCursorHint?: boolean },
): Promise<ToolExecOutcome | null> {
  const s = settings();
  switch (name) {
    case "screen_sweep_sample": {
      const mode: "scrub" | "scroll" | "probe" =
        args.mode === "scroll" ? "scroll" : args.mode === "probe" ? "probe" : "scrub";
      const fx = Number(args.from_x ?? 0);
      const fy = Number(args.from_y ?? 0);
      const tx = args.to_x !== undefined ? Number(args.to_x) : fx;
      const ty = args.to_y !== undefined ? Number(args.to_y) : fy;
      const dx = args.dx !== undefined ? Number(args.dx) : 0;
      const dy = args.dy !== undefined ? Number(args.dy) : -420;
      const samples = args.samples !== undefined ? Number(args.samples) : mode === "scroll" ? 5 : 6;
      const holdButton = args.hold_button !== undefined ? Boolean(args.hold_button) : true;
      const wakeHover = args.wake_hover !== undefined ? Boolean(args.wake_hover) : holdButton;
      const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
      const sweepLabel =
        rawLabel || (mode === "scroll" ? "连滚浏览" : mode === "probe" ? "连贯试探" : "扫描进度条");
      const target = resolveTargetCoords({
        x: fx,
        y: fy,
        x2: tx,
        y2: ty,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const useLogical = target.coordinateSpace !== "image";
      const rawPoints = Array.isArray(args.points) ? args.points : [];
      const resolvedPoints =
        mode === "probe"
          ? rawPoints.slice(0, 6).map((rawPt) => {
              const obj = (rawPt && typeof rawPt === "object" ? rawPt : {}) as Record<string, unknown>;
              const px = Number(obj.x ?? fx);
              const py = Number(obj.y ?? fy);
              const ptResolved = resolveTargetCoords({
                x: px,
                y: py,
                coordinateSpace: args.coordinate_space,
                screen: args.screen,
              });
              const action: "hover" | "click" =
                typeof obj.action === "string" && obj.action.trim().toLowerCase() === "click"
                  ? "click"
                  : "hover";
              const label = typeof obj.label === "string" ? obj.label.trim() : undefined;
              return {
                x: ptResolved.coordinateSpace === "image" ? px : ptResolved.logicalX,
                y: ptResolved.coordinateSpace === "image" ? py : ptResolved.logicalY,
                action,
                ...(label ? { label } : {}),
              };
            })
          : undefined;
      const spatialToken = beginSpatialCursorAction(sweepLabel);
      let res: Awaited<ReturnType<typeof Native.screenSweepSample>>;
      try {
        res = await Native.screenSweepSample({
          mode,
          fromX: target.coordinateSpace === "image" ? fx : target.logicalX,
          fromY: target.coordinateSpace === "image" ? fy : target.logicalY,
          toX: mode === "scrub" ? (target.coordinateSpace === "image" ? tx : (target.logicalX2 ?? tx)) : undefined,
          toY: mode === "scrub" ? (target.coordinateSpace === "image" ? ty : (target.logicalY2 ?? ty)) : undefined,
          points: resolvedPoints && resolvedPoints.length > 0 ? resolvedPoints : undefined,
          dx: mode === "scroll" ? dx : undefined,
          dy: mode === "scroll" ? dy : undefined,
          samples,
          holdButton,
          wakeHover,
          coordinateSpace: useLogical ? "logical" : "image",
          imageWidth: !useLogical ? target.screenMeta?.imageWidth : undefined,
          imageHeight: !useLogical ? target.screenMeta?.imageHeight : undefined,
          logicalOriginX: !useLogical ? target.screenMeta?.logicalOriginX : undefined,
          logicalOriginY: !useLogical ? target.screenMeta?.logicalOriginY : undefined,
          logicalWidth: !useLogical ? target.screenMeta?.logicalWidth : undefined,
          logicalHeight: !useLogical ? target.screenMeta?.logicalHeight : undefined,
          label: sweepLabel,
        });
      } finally {
        endSpatialCursorAction(spatialToken);
      }
      const images: ImageAttachment[] | undefined = res.base64
        ? [{ base64: res.base64, mimeType: res.mimeType || "image/jpeg" }]
        : undefined;
      const sampleSummary = res.samples
        .map((e) =>
          mode === "scroll"
            ? `${e.tag} (changed=${e.changed})`
            : `${e.tag} norm=(${e.normX},${e.normY})`,
        )
        .join(" | ");
      return {
        ok: res.ok,
        summary: res.ok
          ? `${sweepLabel} (${res.samples.length}帧, ${res.elapsedMs}ms)`
          : `已取消${sweepLabel}`,
        content: JSON.stringify({
          ok: res.ok,
          mode: res.mode,
          grid: `${res.cols}x${res.rows}`,
          sampleCount: res.samples.length,
          stoppedEarlyReason: res.stoppedEarlyReason,
          elapsedMs: res.elapsedMs,
          samples: res.samples,
          note: `Contact sheet attached (${res.cols}x${res.rows}): ${sampleSummary}. Pick the matching tile's normalized (normX, normY) to refine with a narrower sweep or drag/click directly.`,
        }),
        images,
      };
    }

    case "annotate_screen": {
      const requestedStyleRaw =
        typeof args.style === "string" ? args.style.trim().toLowerCase() : "";
      const coordSpace = args.coordinate_space ?? "normalized";
      const colorRaw = typeof args.color === "string" ? args.color.trim().toLowerCase() : "";
      const validColors = new Set(["coral", "amber", "emerald", "sky", "rose", "violet", "ink"]);
      const color = validColors.has(colorRaw)
        ? (colorRaw as "coral" | "amber" | "emerald" | "sky" | "rose" | "violet" | "ink")
        : undefined;
      const keepExisting =
        typeof args.keep_existing === "boolean"
          ? args.keep_existing
          : runtimeState.lastAnnotateScreenAt > 0 && Date.now() - runtimeState.lastAnnotateScreenAt < 4500;
      const fontSize =
        typeof args.font_size === "number" && Number.isFinite(args.font_size)
          ? Math.max(13, Math.min(34, args.font_size))
          : undefined;
      const text = typeof args.text === "string" ? args.text.trim() : "";
      const explicitHoldSeconds =
        typeof args.hold_seconds === "number" && Number.isFinite(args.hold_seconds)
          ? Math.max(1.2, Math.min(60, args.hold_seconds))
          : undefined;
      const holdSeconds =
        explicitHoldSeconds ??
        (text ? computeAdaptiveNoteHoldSeconds(text, splitScreenNoteCards(text).length) : 5.5);
      const spokenText = typeof args.spoken_text === "string" ? args.spoken_text.trim() : "";

      // Fast path: clear all drawings & written notes on screen
      if (requestedStyleRaw === "clear" || requestedStyleRaw === "erase") {
        runtimeState.lastAnnotateScreenAt = 0;
        await Native.annotateScreen({ x: 0, y: 0, style: "clear" });
        setCursorCircleHoldActive(false);
        return {
          ok: true,
          summary: "已清空屏幕标注与板书",
          content: JSON.stringify({ ok: true, style: "clear" }),
          spokenText: spokenText || undefined,
        };
      }

      const rawPoints = Array.isArray(args.points)
        ? (args.points as Array<{ x?: unknown; y?: unknown }>)
            .filter((pt) => pt && typeof pt.x === "number" && typeof pt.y === "number")
            .map((pt) => {
              const resolved = resolveTargetCoords({
                x: Number(pt.x),
                y: Number(pt.y),
                coordinateSpace: coordSpace,
                screen: args.screen,
              });
              return [resolved.logicalX, resolved.logicalY] as [number, number];
            })
        : [];

      const rawX =
        typeof args.x === "number" && Number.isFinite(args.x)
          ? args.x
          : rawPoints.length > 0
            ? Number((args.points as Array<{ x: number }>)[0].x)
            : 500;
      const rawY =
        typeof args.y === "number" && Number.isFinite(args.y)
          ? args.y
          : rawPoints.length > 0
            ? Number((args.points as Array<{ y: number }>)[0].y)
            : 400;
      const hasExplicitW =
        typeof args.width === "number" && Number.isFinite(args.width) && args.width > 0;
      const hasExplicitH =
        typeof args.height === "number" && Number.isFinite(args.height) && args.height > 0;
      const target = resolveTargetCoords({
        x: rawX,
        y: rawY,
        w: hasExplicitW ? (args.width as number) : undefined,
        h: hasExplicitH ? (args.height as number) : undefined,
        coordinateSpace: coordSpace,
        screen: args.screen,
      });

      const hasTo =
        typeof args.to_x === "number" &&
        Number.isFinite(args.to_x) &&
        typeof args.to_y === "number" &&
        Number.isFinite(args.to_y);
      const toTarget = hasTo
        ? resolveTargetCoords({
            x: args.to_x as number,
            y: args.to_y as number,
            coordinateSpace: coordSpace,
            screen: args.screen,
          })
        : null;

      const label = typeof args.label === "string" ? args.label.trim() : "";
      const boxW = Math.max(36, target.logicalW ?? (text ? 380 : 88));
      const boxH = Math.max(26, target.logicalH ?? 44);
      const finalX = target.logicalX;
      const finalY = target.logicalY;
      const style: Exclude<ScreenAnnotationStyle, "auto"> =
        !requestedStyleRaw || requestedStyleRaw === "auto"
          ? rawPoints.length >= 2
            ? "freehand"
            : text && !hasTo && !hasExplicitW && !hasExplicitH
              ? "text"
              : resolveScreenAnnotationStyle(args.style, boxW, boxH, label)
          : resolveScreenAnnotationStyle(requestedStyleRaw, boxW, boxH, label);

      const screenMeta = target.screenMeta ?? runtimeState.lastCaptureScreens[0] ?? runtimeState.lastCaptureMeta;
      const spatialHint =
        style === "text"
          ? "屏幕写字…"
          : label || (style === "freehand" ? "自由绘图…" : "屏幕标注…");
      // Smoothly glide the real macOS cursor along every stroke / written line at 120Hz
      const spatialToken = beginSpatialCursorAction(spatialHint);
      runtimeState.activeAnnotateScreenDepth += 1;
      let drawRes: Awaited<ReturnType<typeof Native.annotateScreen>>;
      try {
        drawRes = await Native.annotateScreen({
          x: finalX,
          y: finalY,
          toX: toTarget?.logicalX,
          toY: toTarget?.logicalY,
          points: rawPoints.length >= 2 ? rawPoints : undefined,
          width: boxW,
          height: boxH,
          style,
          text: text || undefined,
          label: label || undefined,
          color,
          keepExisting,
          fontSize,
          holdSeconds,
          speed: s.mouseSpeed,
          logicalOriginX: screenMeta?.logicalOriginX,
          logicalOriginY: screenMeta?.logicalOriginY,
          logicalWidth: screenMeta?.logicalWidth,
          logicalHeight: screenMeta?.logicalHeight,
        });
      } finally {
        runtimeState.activeAnnotateScreenDepth = Math.max(0, runtimeState.activeAnnotateScreenDepth - 1);
        endSpatialCursorAction(spatialToken);
      }
      if (!drawRes.ok || drawRes.cancelled) {
        return {
          ok: false,
          summary: `已取消屏幕${style === "text" ? "写字" : "标注"}`,
          content: JSON.stringify({
            ok: false,
            cancelled: true,
            x: finalX,
            y: finalY,
            style,
          }),
        };
      }
      runtimeState.lastAnnotateScreenAt = Date.now();
      setCursorCircleHoldActive(true);
      const summaryText =
        style === "text"
          ? `屏幕写字 "${(text || label).slice(0, 18)}"`
          : `屏幕标注${label ? ` "${label}"` : ""} (${style})`;
      return {
        ok: true,
        summary: summaryText,
        content: JSON.stringify({
          ok: true,
          x: finalX,
          y: finalY,
          width: boxW,
          height: boxH,
          style,
          keepExisting,
          drawnMs: drawRes.drawnMs,
          spokeAfterDraw: Boolean(spokenText),
        }),
        annotatedTarget: { x: finalX, y: finalY, width: boxW, height: boxH, label: label || text.slice(0, 16), style },
        spokenText: spokenText || undefined,
        recordedStep: {
          kind: "annotate",
          label: summaryText,
          tool: "annotate_screen",
          args: { label: label || undefined, text: text || undefined, style },
          logicalX: Math.round(finalX),
          logicalY: Math.round(finalY),
          app: runtimeState.lastFrontmostApp || undefined,
        },
      };
    }

    default:
      return null;
  }
}
