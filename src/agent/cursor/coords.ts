import { settings } from "../../llm/providers";
import { Native, type CapturedScreen, type CompositeDisplayLayout } from "../../native";
import { realtimeLiveActive } from "../live/state";
import { parsePointTag, type ParsedPointTag } from "../voice";
import { appendRecordedStep, runtimeState, type CaptureMeta } from "../runtime/state";
import { beginSpatialCursorAction, clearAllCursorActivities, clearCursorActivitiesByPrefix, clearCursorActivity, CURSOR_PRIORITY, dispatchCursorCommand, endSpatialCursorAction, invalidateCursorSyncCache, setCursorActivity, setCursorCircleHoldActive } from "./status";
import type { BrushWeight } from "./hand-bus";

export function setCursorStatus(
  label: string,
  coords?: { x: number; y: number },
  mode?: "pointer" | "waveform" | "spinner" | "live",
  follow?: boolean,
  extra?: {
    forceFollow?: boolean;
    resumeFromLast?: boolean;
    slotId?: string;
    priority?: number;
    keepDetached?: boolean;
  },
): void {
  if (coords) {
    invalidateCursorSyncCache();
    dispatchCursorCommand({
      cmd: mode ? "mode" : "status",
      label,
      x: coords.x,
      y: coords.y,
      mode,
      follow,
      forceFollow: extra?.forceFollow,
      resumeFromLast: extra?.resumeFromLast,
    });
    return;
  }
  const slotId = extra?.slotId ?? "fg_task";
  const keepDetached =
    extra?.keepDetached !== undefined
      ? extra.keepDetached
      : extra?.forceFollow === true
        ? false
        : follow === true
          ? false
          : true;
  setCursorActivity({
    id: slotId,
    label,
    mode: mode ?? "spinner",
    priority: extra?.priority ?? CURSOR_PRIORITY.FOREGROUND_TASK,
    keepDetached,
    isWork: true,
    resumeFromLast: extra?.resumeFromLast,
  });
}

export type ScreenAnnotationStyle =
  | "auto"
  | "circle"
  | "underline"
  | "box"
  | "arrow"
  | "bracket"
  | "line"
  | "highlight"
  | "check"
  | "cross"
  | "star"
  | "freehand"
  | "text"
  | "clear";

const VALID_SCREEN_ANNOTATION_STYLES = new Set<ScreenAnnotationStyle>([
  "auto",
  "circle",
  "underline",
  "box",
  "arrow",
  "bracket",
  "line",
  "highlight",
  "check",
  "cross",
  "star",
  "freehand",
  "text",
  "clear",
]);

/**
 * Picks a natural hand-drawn annotation trajectory for the target's shape and semantics
 * instead of hardcoding every screen highlight to a static circle.
 */
export function resolveScreenAnnotationStyle(
  requested: unknown,
  boxW: number,
  boxH: number,
  label = "",
): Exclude<ScreenAnnotationStyle, "auto"> {
  const norm = typeof requested === "string" ? requested.trim().toLowerCase() : "";
  if (norm && norm !== "auto" && VALID_SCREEN_ANNOTATION_STYLES.has(norm as ScreenAnnotationStyle)) {
    return norm as Exclude<ScreenAnnotationStyle, "auto">;
  }
  const safeW = Math.max(1, boxW);
  const safeH = Math.max(1, boxH);
  const aspect = safeW / safeH;
  const invAspect = safeH / safeW;
  const cleanLabel = label.trim().toLowerCase();

  // Wide horizontal targets (titles, search bars, tabs, links, text lines) -> hand-drawn underline
  if (
    (aspect >= 3.2 && safeW >= 150 && safeH <= 88) ||
    (aspect >= 2.35 && safeW >= 200 && safeH <= 88) ||
    (/(?:标题|搜索框|地址栏|输入框|链接|文字|句子|title|heading|search|input|link|url|tab)/i.test(
      cleanLabel,
    ) &&
      aspect >= 1.75 &&
      safeH <= 96)
  ) {
    return "underline";
  }
  // Tall vertical sections (sidebars, lists, vertical menus) -> embracing side brackets
  if (
    (invAspect >= 2.05 && safeH >= 140) ||
    (/(?:侧边栏|目录|列表|菜单栏|推荐栏|sidebar|list|menu|column)/i.test(cleanLabel) &&
      invAspect >= 1.35 &&
      safeH >= 110)
  ) {
    return "bracket";
  }
  // Large rectangular regions (cards, panels, videos, charts) -> hand-drawn rounded frame
  if (
    (safeW >= 200 && safeH >= 120) ||
    (/(?:区域|面板|卡片|窗口|画面|视频|图表|代码块|panel|card|window|region|area|chart|video|block)/i.test(
      cleanLabel,
    ) &&
      safeW >= 140 &&
      safeH >= 84)
  ) {
    return "box";
  }
  // Compact icons or directional targets -> curved pointer arrow
  if (
    (safeW <= 56 && safeH <= 48) ||
    (/(?:图标|开关|箭头|入口|角落|返回|关闭|icon|toggle|badge|dot|corner)/i.test(cleanLabel) &&
      safeW <= 90 &&
      safeH <= 64)
  ) {
    return "arrow";
  }
  return "circle";
}

export function circleVirtualCursorAt(
  x: number,
  y: number,
  label: string,
  width?: number,
  height?: number,
  holdSeconds = 4.4,
  style: ScreenAnnotationStyle = "auto",
): void {
  invalidateCursorSyncCache();
  dispatchCursorCommand({
    cmd: "circle",
    x,
    y,
    width,
    height,
    label,
    holdSeconds,
    style,
  });
}

export interface ResolvedCoordTarget {
  coordinateSpace: "image" | "logical" | "normalized";
  logicalX: number;
  logicalY: number;
  logicalX2?: number;
  logicalY2?: number;
  logicalW?: number;
  logicalH?: number;
  screenMeta?: CaptureMeta;
}

/**
 * Resolves tool coordinates consistently across:
 *  - `coordinate_space === "logical"`: direct macOS global logical points (e.g. from `get_ui_tree`,
 *    supporting secondary monitors with negative or >main logical coordinates without clamping)
 *  - `coordinate_space === "normalized"`: resolution-independent `0..1000` grid (0 = left/top,
 *    1000 = right/bottom of the target screen — 100% immune to Retina & Gemini Live video resizing!)
 *  - `coordinate_space === "image"`: raw screenshot pixel coordinates on 1-based `screen`,
 *    mapped to that display's macOS logical origin & dimensions.
 */
export function resolveTargetCoords(
  args: {
    x: number;
    y: number;
    x2?: number;
    y2?: number;
    w?: number;
    h?: number;
    coordinateSpace?: unknown;
    screen?: unknown;
  },
  screens: CapturedScreen[] = runtimeState.lastCaptureScreens,
  fallbackMeta: CaptureMeta | null = runtimeState.lastCaptureMeta,
  compositeLayout: CompositeDisplayLayout | null = runtimeState.lastCompositeLayout,
): ResolvedCoordTarget {
  const requestedSpace =
    typeof args.coordinateSpace === "string" ? args.coordinateSpace.trim().toLowerCase() : "";

  const screenNum =
    typeof args.screen === "number" && Number.isFinite(args.screen)
      ? Math.round(args.screen)
      : null;

  // Multi-display single-frame composite coordinate mapping:
  // When the latest frame is a stitched multi-display composite image and `coordinate_space` is
  // `normalized` (0..1000 on the composite frame), map points inside `activeRect` to Screen 1's
  // exact logical space and points inside any secondary `thumbnail` to that monitor's logical space!
  if (
    requestedSpace === "normalized" &&
    compositeLayout &&
    compositeLayout.activeRect &&
    compositeLayout.activeRect.normW > 0 &&
    compositeLayout.activeRect.normH > 0
  ) {
    const mapInRect = (
      nx: number,
      ny: number,
      rect: CompositeDisplayLayout["activeRect"],
    ): { lx: number; ly: number } => {
      const rx = Math.max(0, Math.min(1, (nx - rect.normX) / rect.normW));
      const ry = Math.max(0, Math.min(1, (ny - rect.normY) / rect.normH));
      return {
        lx: Math.round(rect.logicalOriginX + rx * rect.logicalWidth),
        ly: Math.round(rect.logicalOriginY + ry * rect.logicalHeight),
      };
    };

    const pickRectForPoint = (nx: number, ny: number) => {
      if (screenNum && screenNum >= 2) {
        const explicitThumb = compositeLayout.thumbnails.find((t) => t.screenIndex === screenNum);
        if (explicitThumb) {
          // Explicit `screen >= 2` uses 0..1000 within that display directly
          const clampNorm = (v: number) => Math.max(0, Math.min(v, 1000));
          return {
            lx: Math.round(explicitThumb.logicalOriginX + (clampNorm(nx) / 1000) * explicitThumb.logicalWidth),
            ly: Math.round(explicitThumb.logicalOriginY + (clampNorm(ny) / 1000) * explicitThumb.logicalHeight),
            rect: explicitThumb,
          };
        }
      }
      for (const thumb of compositeLayout.thumbnails) {
        if (
          nx >= thumb.normX &&
          nx <= thumb.normX + thumb.normW &&
          ny >= thumb.normY &&
          ny <= thumb.normY + thumb.normH
        ) {
          const pt = mapInRect(nx, ny, thumb);
          return { ...pt, rect: thumb };
        }
      }
      const pt = mapInRect(nx, ny, compositeLayout.activeRect);
      return { ...pt, rect: compositeLayout.activeRect };
    };

    const p1 = pickRectForPoint(args.x, args.y);
    const p2 =
      typeof args.x2 === "number" && typeof args.y2 === "number"
        ? pickRectForPoint(args.x2, args.y2)
        : undefined;
    return {
      coordinateSpace: "normalized",
      logicalX: p1.lx,
      logicalY: p1.ly,
      logicalX2: p2?.lx,
      logicalY2: p2?.ly,
      logicalW:
        typeof args.w === "number"
          ? Math.round((args.w / Math.max(1, p1.rect.normW)) * p1.rect.logicalWidth)
          : undefined,
      logicalH:
        typeof args.h === "number"
          ? Math.round((args.h / Math.max(1, p1.rect.normH)) * p1.rect.logicalHeight)
          : undefined,
      screenMeta: {
        imageWidth: compositeLayout.compositeWidth,
        imageHeight: compositeLayout.compositeHeight,
        logicalOriginX: p1.rect.logicalOriginX,
        logicalOriginY: p1.rect.logicalOriginY,
        logicalWidth: p1.rect.logicalWidth,
        logicalHeight: p1.rect.logicalHeight,
      },
    };
  }

  const pickedScreen: CaptureMeta | null =
    screenNum && screenNum >= 1 && screenNum <= screens.length
      ? screens[screenNum - 1]
      : screens[0] ?? fallbackMeta;

  if (requestedSpace === "normalized" && pickedScreen && pickedScreen.logicalWidth > 0 && pickedScreen.logicalHeight > 0) {
    const clampNorm = (v: number) => Math.max(0, Math.min(v, 1000));
    return {
      coordinateSpace: "normalized",
      logicalX: Math.round(pickedScreen.logicalOriginX + (clampNorm(args.x) / 1000) * pickedScreen.logicalWidth),
      logicalY: Math.round(pickedScreen.logicalOriginY + (clampNorm(args.y) / 1000) * pickedScreen.logicalHeight),
      logicalX2:
        typeof args.x2 === "number"
          ? Math.round(pickedScreen.logicalOriginX + (clampNorm(args.x2) / 1000) * pickedScreen.logicalWidth)
          : undefined,
      logicalY2:
        typeof args.y2 === "number"
          ? Math.round(pickedScreen.logicalOriginY + (clampNorm(args.y2) / 1000) * pickedScreen.logicalHeight)
          : undefined,
      logicalW: typeof args.w === "number" ? Math.round((args.w / 1000) * pickedScreen.logicalWidth) : undefined,
      logicalH: typeof args.h === "number" ? Math.round((args.h / 1000) * pickedScreen.logicalHeight) : undefined,
      screenMeta: pickedScreen,
    };
  }

  if (requestedSpace === "logical" || !pickedScreen || pickedScreen.imageWidth <= 0 || pickedScreen.imageHeight <= 0) {
    return {
      coordinateSpace: "logical",
      logicalX: Math.round(args.x),
      logicalY: Math.round(args.y),
      logicalX2: typeof args.x2 === "number" ? Math.round(args.x2) : undefined,
      logicalY2: typeof args.y2 === "number" ? Math.round(args.y2) : undefined,
      logicalW: typeof args.w === "number" ? Math.round(args.w) : undefined,
      logicalH: typeof args.h === "number" ? Math.round(args.h) : undefined,
    };
  }

  const rx = pickedScreen.logicalWidth / pickedScreen.imageWidth;
  const ry = pickedScreen.logicalHeight / pickedScreen.imageHeight;
  const clampX = (v: number) => Math.max(0, Math.min(v, pickedScreen.imageWidth));
  const clampY = (v: number) => Math.max(0, Math.min(v, pickedScreen.imageHeight));

  return {
    coordinateSpace: "image",
    logicalX: Math.round(pickedScreen.logicalOriginX + clampX(args.x) * rx),
    logicalY: Math.round(pickedScreen.logicalOriginY + clampY(args.y) * ry),
    logicalX2:
      typeof args.x2 === "number"
        ? Math.round(pickedScreen.logicalOriginX + clampX(args.x2) * rx)
        : undefined,
    logicalY2:
      typeof args.y2 === "number"
        ? Math.round(pickedScreen.logicalOriginY + clampY(args.y2) * ry)
        : undefined,
    logicalW: typeof args.w === "number" ? Math.round(args.w * rx) : undefined,
    logicalH: typeof args.h === "number" ? Math.round(args.h * ry) : undefined,
    screenMeta: pickedScreen,
  };
}

export function scaleScreenPointToGlobal(
  x: number,
  y: number,
  screenNumber?: number | null,
  explicitScreen?: CapturedScreen | null,
  coordMode: "image" | "normalized" = "image",
): { x: number; y: number } {
  const screens = explicitScreen ? [explicitScreen] : runtimeState.lastCaptureScreens;
  const resolved = resolveTargetCoords(
    { x, y, screen: explicitScreen ? 1 : screenNumber ?? 1, coordinateSpace: coordMode },
    screens,
    explicitScreen ?? runtimeState.lastCaptureMeta,
  );
  return { x: resolved.logicalX, y: resolved.logicalY };
}

export function refreshVirtualCursorCircleHold(holdSeconds = 5.6): void {
  dispatchCursorCommand({
    cmd: "refresh_circle_hold",
    holdSeconds,
  });
}

export function triggerCursorPointFromTag(
  parsed: ParsedPointTag,
  explicitScreen?: CapturedScreen | null,
  sessionId?: string | null,
  coordMode: "image" | "normalized" = "image",
): boolean {
  if (parsed.x === null || parsed.y === null) return false;
  const globalPt = scaleScreenPointToGlobal(
    parsed.x,
    parsed.y,
    parsed.screenNumber,
    explicitScreen,
    coordMode,
  );
  const label = parsed.label || "这里";
  const screenMeta = explicitScreen ?? runtimeState.lastCaptureScreens[0] ?? runtimeState.lastCaptureMeta;
  // Trace the hand-drawn arrow/annotation frame-by-frame with the real macOS mouse cursor
  setCursorCircleHoldActive(true);
  const pointToken = beginSpatialCursorAction("屏幕标注…");
  void Native.annotateScreen({
    x: globalPt.x,
    y: globalPt.y,
    width: 76,
    height: 44,
    style: "arrow",
    label,
    holdSeconds: 5.2,
    speed: settings().mouseSpeed,
    logicalOriginX: screenMeta?.logicalOriginX,
    logicalOriginY: screenMeta?.logicalOriginY,
    logicalWidth: screenMeta?.logicalWidth,
    logicalHeight: screenMeta?.logicalHeight,
  })
    .catch(() => {
      circleVirtualCursorAt(globalPt.x, globalPt.y, label, 76, 44, 5.2, "arrow");
    })
    .finally(() => {
      endSpatialCursorAction(pointToken);
    });
  if (sessionId) {
    appendRecordedStep(sessionId, {
      kind: "annotate",
      label: `画圈引导 "${label}"`,
      tool: "annotate_screen",
      args: { label },
      logicalX: Math.round(globalPt.x),
      logicalY: Math.round(globalPt.y),
      app: runtimeState.lastFrontmostApp || undefined,
    });
  }
  return true;
}

export function hideVirtualCursor(): void {
  clearCursorActivity("fg_task");
  clearCursorActivitiesByPrefix("tool:");
}

export function clearVirtualCursorCircleOnly(): void {
  runtimeState.lastAnnotateScreenAt = 0;
  setCursorCircleHoldActive(false);
  dispatchCursorCommand({ cmd: "clear_circle" });
}

export function clearVirtualCursorAll(): void {
  clearAllCursorActivities("clear_all");
}


export interface ParsedSketchPoint {
  x: number;
  y: number;
  pauseMs?: number;
  pressure?: number;
}

export interface ParsedSketchStroke {
  points: ParsedSketchPoint[];
  weight?: BrushWeight;
}

export function normalizeBrushWeight(raw: unknown): BrushWeight | undefined {
  if (typeof raw !== "string") return undefined;
  const low = raw.trim().toLowerCase();
  if (low === "light" || low === "soft" || low === "thin") return "light";
  if (low === "heavy" || low === "bold" || low === "strong" || low === "thick") return "heavy";
  if (low === "medium" || low === "normal") return "medium";
  return undefined;
}

/**
 * Parses a single stroke's waypoint list from either structured objects (`[{x, y, pause_ms?, pressure?}]`)
 * or shorthand coordinate pairs (`[[x, y], ...]`).
 */
export function parseSketchPointsList(raw: unknown): ParsedSketchPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedSketchPoint[] = [];
  for (const item of raw) {
    if (out.length >= 48) break;
    if (Array.isArray(item) && item.length >= 2) {
      const x = Number(item[0]);
      const y = Number(item[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        const pauseRaw = item.length >= 3 ? Number(item[2]) : NaN;
        const pauseMs =
          Number.isFinite(pauseRaw) && pauseRaw > 0
            ? Math.min(600, Math.round(pauseRaw))
            : undefined;
        out.push(pauseMs ? { x, y, pauseMs } : { x, y });
      }
      continue;
    }
    if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const x = Number(obj.x);
      const y = Number(obj.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        const pauseRaw = Number(obj.pause_ms ?? obj.pauseMs);
        const pauseMs =
          Number.isFinite(pauseRaw) && pauseRaw > 0
            ? Math.min(600, Math.round(pauseRaw))
            : undefined;
        const pressureRaw = Number(obj.pressure ?? obj.force);
        const pressure =
          Number.isFinite(pressureRaw) && pressureRaw > 0
            ? Math.max(0.08, Math.min(1.0, pressureRaw))
            : undefined;
        out.push({
          x,
          y,
          ...(pauseMs ? { pauseMs } : {}),
          ...(pressure !== undefined ? { pressure } : {}),
        });
      }
    }
  }
  return out;
}

/**
 * Parses `mouse_sketch.strokes` supporting both `{ points: [{x, y, pause_ms?, pressure?}], weight? }`
 * objects and raw nested point arrays, returning per-stroke metadata.
 */
export function parseSketchStrokesDetailedArg(raw: unknown): ParsedSketchStroke[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedSketchStroke[] = [];
  for (const entry of raw) {
    if (out.length >= 12) break;
    let pts: ParsedSketchPoint[] = [];
    let weight: BrushWeight | undefined;
    if (Array.isArray(entry)) {
      pts = parseSketchPointsList(entry);
    } else if (entry && typeof entry === "object") {
      const obj = entry as Record<string, unknown>;
      pts = parseSketchPointsList(obj.points ?? obj.path ?? obj.waypoints);
      weight = normalizeBrushWeight(obj.weight ?? obj.brush_weight);
    }
    if (pts.length > 0) {
      out.push(weight ? { points: pts, weight } : { points: pts });
    }
  }
  return out;
}

/**
 * Backwards-compatible point-array view over `parseSketchStrokesDetailedArg`.
 */
export function parseSketchStrokesArg(raw: unknown): ParsedSketchPoint[][] {
  return parseSketchStrokesDetailedArg(raw).map((s) => s.points);
}

/** Ref-counter for active `annotate_screen` / `mouse_sketch` strokes so JS takeover pollers never falsely interrupt drawing. */
