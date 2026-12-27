import type { BrushWeight } from "./hand-bus";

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
