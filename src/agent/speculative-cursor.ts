/**
 * Token-level Speculative Cursor Pre-Move ("Token 出就马上动").
 *
 * Parses partial streaming JSON tool-call argument chunks BEFORE the tool call finishes
 * closing, extracting complete `(x, y, coordinate_space, screen)` coordinates for
 * `mouse_click` / `mouse_move` so the macOS cursor can begin gliding smoothly toward the
 * target while the remaining tokens finish streaming.
 *
 * Safety guarantees:
 *  - Requires trailing JSON delimiter (`,`, `}`, or whitespace) after each numeric value so
 *    truncated digits (e.g. `5` from `520`) NEVER trigger a false pre-move.
 *  - Fires at most once per `(turn, toolIndex)` and yields immediately on abort or takeover.
 */

export interface SpeculativeCursorTarget {
  toolName: string;
  x: number;
  y: number;
  coordinateSpace: "normalized" | "logical" | "image";
  screen?: number;
}

const PRE_MOVE_ELIGIBLE_TOOLS = new Set(["mouse_click", "mouse_move"]);

function extractDelimitedNumber(rawJson: string, key: string): number | null {
  const re = new RegExp(`"${key}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)(?=\\s*[,}\\n\\r])`);
  const m = re.exec(rawJson);
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) ? val : null;
}

function extractCoordinateSpace(rawJson: string): "normalized" | "logical" | "image" | null {
  const m = /"coordinate_space"\s*:\s*"(normalized|logical|image)"/.exec(rawJson);
  if (!m) return null;
  return m[1] as "normalized" | "logical" | "image";
}

/**
 * Extracts a safe speculative cursor target from an incomplete streaming JSON buffer,
 * or returns `null` if coordinates are not yet safely delimited.
 */
export function extractSpeculativeTargetPoint(
  toolName: string,
  partialArgsJson: string,
): SpeculativeCursorTarget | null {
  const cleanName = toolName.trim();
  if (!PRE_MOVE_ELIGIBLE_TOOLS.has(cleanName)) return null;
  if (!partialArgsJson || partialArgsJson.length < 12) return null;

  const x = extractDelimitedNumber(partialArgsJson, "x");
  const y = extractDelimitedNumber(partialArgsJson, "y");
  if (x === null || y === null) return null;

  const explicitSpace = extractCoordinateSpace(partialArgsJson);
  // Wait for explicit `coordinate_space` unless the JSON is already nearly complete or
  // coordinates clearly fall outside normalized 0..1000 bounds; if `coordinate_space` key
  // isn't present yet and buffer doesn't end with `}`, wait until it arrives to avoid
  // misinterpreting logical/image coords as normalized.
  if (!explicitSpace) {
    const looksComplete = partialArgsJson.trimEnd().endsWith("}");
    if (!looksComplete) return null;
  }

  const coordinateSpace = explicitSpace ?? "normalized";
  if (coordinateSpace === "normalized" && (x < 0 || x > 1000 || y < 0 || y > 1000)) {
    return null;
  }
  const screen = extractDelimitedNumber(partialArgsJson, "screen") ?? undefined;
  return {
    toolName: cleanName,
    x,
    y,
    coordinateSpace,
    screen,
  };
}

export interface SpeculativeCursorControllerOptions {
  /** Guard returning false if pre-move must be suppressed (e.g. takeover, aborted, speaking). */
  canPreMove: () => boolean;
  /** Executes the non-clicking cursor glide toward the resolved target. */
  performPreMove: (target: SpeculativeCursorTarget) => Promise<void>;
}

/**
 * Stateful per-step controller that deduplicates token-level pre-moves across SSE deltas.
 */
export class SpeculativeCursorController {
  private readonly firedIndices = new Set<number>();
  private inFlight = false;
  private disposed = false;

  constructor(private readonly opts: SpeculativeCursorControllerOptions) {}

  onToolCallDelta(toolName: string, partialArgsJson: string, index: number): void {
    if (this.disposed || this.inFlight || this.firedIndices.has(index)) return;
    if (!this.opts.canPreMove()) return;

    const target = extractSpeculativeTargetPoint(toolName, partialArgsJson);
    if (!target) return;

    this.firedIndices.add(index);
    this.inFlight = true;
    void this.opts
      .performPreMove(target)
      .catch(() => undefined)
      .finally(() => {
        this.inFlight = false;
      });
  }

  dispose(): void {
    this.disposed = true;
  }
}
