/**
 * Canonical Halo virtual cursor & hand-drawn circle renderer for the web app.
 * Mirrors the native macOS daemon in `ext/halo-native/helper/halo_cursor.m` 1:1:
 *  - Flat white smooth-rounded pointer (scale 11.5, dark rim 1.35px @ 0.90)
 *  - Tactile click press-rebound (0.24s) & monochrome concentric ripple (0.44s)
 *  - Minimalist 3-dot sequential glow ellipsis (zero bounce, zero width jump)
 *  - Organic 1.07-turn hand-drawn vermilion-coral circle & floating hint pill
 */

export const HALO_CURSOR_SCALE = 11.5;
export const HALO_CLICK_PRESS_DURATION = 0.24;
export const HALO_RIPPLE_DURATION = 0.44;
export const HALO_CIRCLE_DRAW_DURATION = 0.56;
export const HALO_SPRING_OMEGA = 18.5;
export const HALO_MAX_TILT_DEG = 6.5;

export const HALO_CURSOR_FONT =
  '500 12px "Maple Mono NF CN", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
export const HALO_CIRCLE_HINT_FONT =
  '500 12.5px "Maple Mono NF CN", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

export type HaloCursorPolarity = "light" | "dark";

export interface ParsedHaloStatus {
  baseText: string;
  hasEllipsis: boolean;
}

/**
 * Splits trailing `...` or `…` just like `HaloCursorView` in `halo_cursor.m`.
 */
export function parseHaloStatusLabel(raw: string): ParsedHaloStatus {
  if (!raw) return { baseText: "", hasEllipsis: false };
  if (raw.endsWith("…")) {
    return { baseText: raw.slice(0, -1), hasEllipsis: true };
  }
  if (raw.endsWith("...")) {
    return { baseText: raw.slice(0, -3), hasEllipsis: true };
  }
  return { baseText: raw, hasEllipsis: false };
}

/**
 * Minimalist 3-dot sequential glow opacities from `halo_cursor.m` lines 496-504:
 * 3 steady dots on the exact baseline that smoothly illuminate in cycle with zero bounce.
 */
export function computeHaloEllipsisOpacities(nowSec: number): [number, number, number] {
  const cycle = ((nowSec * 2.6) % 3.0 + 3.0) % 3.0;
  const ops: [number, number, number] = [0.24, 0.24, 0.24];
  for (let d = 0; d < 3; d += 1) {
    const dist = cycle - d * 0.48;
    const glow = dist >= 0 && dist < 1.15 ? Math.sin((dist / 1.15) * Math.PI) : 0;
    ops[d] = 0.24 + 0.76 * glow;
  }
  return ops;
}

/**
 * Click tactile press-down & elastic rebound curve from `halo_cursor.m` lines 1120-1130.
 */
export function computeHaloClickScale(elapsed: number): number {
  if (elapsed < 0 || elapsed >= HALO_CLICK_PRESS_DURATION) return 1.0;
  const t = elapsed / HALO_CLICK_PRESS_DURATION;
  if (t < 0.32) {
    const u = t / 0.32;
    return 1.0 - 0.22 * Math.sin(u * Math.PI * 0.5);
  }
  const u = (t - 0.32) / 0.68;
  return 0.78 + 0.22 * (1.0 - (1.0 - u) * (1.0 - u)) + 0.06 * Math.sin(u * Math.PI);
}

/**
 * Organic hand-drawn closed ellipse parametric point from `halo_cursor.m` lines 71-84.
 * `t` in [0, 1] sweeps 1.07 full turns with natural hand-drawn pen overlap at closure.
 */
export function haloHandDrawnPoint(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  t: number,
): { x: number; y: number } {
  const theta = -0.72 + t * (Math.PI * 2.0 * 1.07);
  const wobble =
    1.0 +
    0.036 * Math.sin(2.0 * theta + 0.65) +
    0.024 * Math.cos(3.0 * theta - 0.45) +
    0.014 * Math.sin(5.0 * theta + 1.1);
  const tailTuck = t > 0.9 ? 1.0 - 0.045 * ((t - 0.9) / 0.1) : 1.0;
  const rScale = wobble * tailTuck;
  return {
    x: cx + Math.cos(theta) * rx * rScale,
    y: cy + Math.sin(theta) * ry * rScale,
  };
}

function inkRgbForPolarity(polarity: HaloCursorPolarity): string {
  // Matches halo_cursor.m: light = (0.07, 0.07, 0.09), dark = (0.97, 0.97, 0.98)
  return polarity === "dark" ? "247, 247, 250" : "18, 18, 23";
}

/**
 * Traces the exact symmetric smooth-rounded pointer path from `createPointerPathWithOrigin`
 * in `halo_cursor.m` lines 307-349.
 */
export function traceHaloPointerPath(
  ctx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  scale: number,
  extraDeg = 0,
  useAbsoluteAngle = false,
): void {
  const raw: ReadonlyArray<[number, number]> = [
    [0.0, -0.96],
    [0.84, 0.74],
    [0.0, 0.32],
    [-0.84, 0.74],
  ];
  const deg = useAbsoluteAngle ? extraDeg : -42.0 + extraDeg;
  const angle = (deg * Math.PI) / 180.0;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);

  const rotated = raw.map(
    ([rx, ry]) => [rx * ca - ry * sa, rx * sa + ry * ca] as const,
  );

  const [apexX, apexY] = rotated[0]!;
  const pts = rotated.map(
    ([rx, ry]) => [originX + (rx - apexX) * scale, originY + (ry - apexY) * scale] as const,
  );

  const radii = [scale * 0.14, scale * 0.14, scale * 0.11, scale * 0.14];

  ctx.beginPath();
  ctx.moveTo((pts[3]![0] + pts[0]![0]) * 0.5, (pts[3]![1] + pts[0]![1]) * 0.5);
  for (let i = 0; i < 4; i += 1) {
    const [cx, cy] = pts[i]!;
    const [nx, ny] = pts[(i + 1) % 4]!;
    ctx.arcTo(cx, cy, nx, ny, radii[i]!);
  }
  ctx.closePath();
}

/**
 * Renders the flat shadowless Halo virtual cursor matching `halo_cursor.m` lines 408-431.
 */
export function drawHaloCursorPointer(
  ctx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  scale: number,
  tiltDeg = 0,
  options?: {
    borderAlpha?: number;
    useAbsoluteAngle?: boolean;
  },
): void {
  const borderAlpha = options?.borderAlpha ?? 0.9;
  ctx.save();
  traceHaloPointerPath(
    ctx,
    originX,
    originY,
    scale,
    tiltDeg,
    options?.useAbsoluteAngle ?? false,
  );
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  if (borderAlpha > 0.01) {
    ctx.strokeStyle = `rgba(18, 18, 23, ${borderAlpha})`;
    ctx.lineWidth = 1.35;
    ctx.lineJoin = "round";
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Renders the expanding concentric click ripple from `halo_cursor.m` lines 368-391.
 */
export function drawHaloClickRipple(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  elapsed: number,
  options?: {
    polarity?: HaloCursorPolarity;
    subtle?: boolean;
  },
): boolean {
  const subtle = options?.subtle ?? false;
  const dur = subtle ? 0.34 : HALO_RIPPLE_DURATION;
  if (elapsed < 0 || elapsed >= dur) return false;

  const t = elapsed / dur;
  const ease = 1.0 - Math.pow(1.0 - t, 3.0);
  const fade = Math.pow(1.0 - t, 1.45);
  const rgb = inkRgbForPolarity(options?.polarity ?? "light");

  if (subtle) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 4.0 + 14.0 * ease, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(${rgb}, ${0.42 * fade})`;
    ctx.lineWidth = Math.max(0.65, 1.4 - 0.75 * ease);
    ctx.stroke();
    ctx.restore();
    return true;
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 3.0 + 13.0 * ease, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${rgb}, ${0.2 * fade})`;
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 4.0 + 24.0 * ease, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(${rgb}, ${0.85 * fade})`;
  ctx.lineWidth = Math.max(0.7, 1.85 - 1.15 * ease);
  ctx.stroke();
  ctx.restore();

  return true;
}

/**
 * Renders the containerless monospace status label + calm 3-dot sequential glow ellipsis
 * matching `halo_cursor.m` lines 400-513.
 */
export function drawHaloStatusLabel(
  ctx: CanvasRenderingContext2D,
  rawLabel: string,
  cursorX: number,
  cursorY: number,
  scale: number,
  nowSec: number,
  options: {
    alpha: number;
    maxWidth: number;
    maxHeight: number;
    polarity?: HaloCursorPolarity;
    margin?: number;
  },
): void {
  const { alpha, maxWidth, maxHeight, polarity = "light", margin = 16 } = options;
  if (!rawLabel || alpha <= 0.01) return;

  const { baseText, hasEllipsis } = parseHaloStatusLabel(rawLabel);
  if (!baseText && !hasEllipsis) return;

  const rgb = inkRgbForPolarity(polarity);
  const combinedScale = scale / HALO_CURSOR_SCALE;
  const anchorY = Math.min(maxHeight - 14, Math.max(14, cursorY + 9.5 * combinedScale));

  ctx.save();
  ctx.font = HALO_CURSOR_FONT;
  ctx.textBaseline = "middle";

  const baseW = ctx.measureText(baseText).width;
  const dotW = hasEllipsis ? ctx.measureText(".").width : 0;
  const totalW = hasEllipsis ? baseW + 2.0 + 10.0 + dotW : baseW;

  const rightX = cursorX + 22.0;
  const textX =
    rightX + totalW > maxWidth - margin
      ? Math.max(margin, cursorX - totalW - 14.0)
      : rightX;

  if (baseText) {
    ctx.fillStyle = `rgba(${rgb}, ${0.96 * alpha})`;
    ctx.fillText(baseText, textX, anchorY);
  }

  if (hasEllipsis) {
    const dotStartX = textX + baseW + 2.0;
    const ops = computeHaloEllipsisOpacities(nowSec);
    for (let d = 0; d < 3; d += 1) {
      ctx.fillStyle = `rgba(${rgb}, ${ops[d]! * alpha})`;
      ctx.fillText(".", dotStartX + d * 5.0, anchorY);
    }
  }

  ctx.restore();
}

function drawPillRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const cr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + w - cr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + cr);
  ctx.lineTo(x + w, y + h - cr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - cr, y + h);
  ctx.lineTo(x + cr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - cr);
  ctx.lineTo(x, y + cr);
  ctx.quadraticCurveTo(x, y, x + cr, y);
  ctx.closePath();
}

/**
 * Renders the 3-layer Apple Pencil vermilion-coral hand-drawn circle + anchored hint pill
 * matching `HaloCircleOverlayView` in `halo_cursor.m` lines 108-220.
 */
export function drawHaloHandDrawnCircle(
  ctx: CanvasRenderingContext2D,
  params: {
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    drawProgress: number;
    strokeAlpha: number;
    breathPhase: number;
    hintLabel?: string;
    hintAlpha?: number;
    hintOffsetY?: number;
    stageWidth: number;
    stageHeight: number;
  },
): void {
  const {
    cx,
    cy,
    rx,
    ry,
    drawProgress,
    strokeAlpha,
    breathPhase,
    hintLabel = "",
    hintAlpha = 0,
    hintOffsetY = 0,
    stageWidth,
    stageHeight,
  } = params;

  if (drawProgress <= 0.005 || strokeAlpha <= 0.005) return;

  const totalSteps = 128;
  const maxStep = Math.ceil(drawProgress * totalSteps);
  if (maxStep < 2) return;

  const traceStroke = () => {
    ctx.beginPath();
    const p0 = haloHandDrawnPoint(cx, cy, rx, ry, 0);
    ctx.moveTo(p0.x, p0.y);
    for (let i = 1; i <= maxStep; i += 1) {
      const t = Math.min(drawProgress, i / totalSteps);
      const p = haloHandDrawnPoint(cx, cy, rx, ry, t);
      ctx.lineTo(p.x, p.y);
    }
  };

  const breath = 0.9 + 0.1 * Math.sin(breathPhase);

  // Layer 1: Soft outer glow halo
  ctx.save();
  traceStroke();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 6.2;
  ctx.strokeStyle = `rgba(255, 102, 56, ${0.2 * strokeAlpha * breath})`;
  ctx.stroke();
  ctx.restore();

  // Layer 2: Crisp outer contrast rim
  ctx.save();
  traceStroke();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3.8;
  ctx.strokeStyle = `rgba(255, 250, 245, ${0.34 * strokeAlpha})`;
  ctx.stroke();
  ctx.restore();

  // Layer 3: Primary crisp vermilion-coral ink stroke
  ctx.save();
  traceStroke();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 2.75;
  ctx.strokeStyle = `rgba(255, 97, 51, ${0.96 * strokeAlpha * breath})`;
  ctx.stroke();
  ctx.restore();

  // Independent floating vermilion-coral hint pill anchored beside (or cleanly above on narrow viewports)
  if (hintLabel && hintAlpha > 0.01) {
    ctx.save();
    ctx.font = HALO_CIRCLE_HINT_FONT;
    ctx.textBaseline = "middle";
    const padX = 11.0;
    const textW = ctx.measureText(hintLabel).width;
    const pillW = Math.min(textW + padX * 2.0, Math.min(280.0, stageWidth - 24.0));
    const pillH = 26.0;

    let pillX = cx + rx + 14.0;
    let pillY = cy - pillH * 0.5 + hintOffsetY;

    if (pillX + pillW + 12.0 > stageWidth) {
      const leftX = cx - rx - 14.0 - pillW;
      if (leftX >= 12.0) {
        pillX = leftX;
      } else {
        // Narrow viewport fallback: center cleanly above (or below) the circle without overlapping button
        pillX = Math.max(12.0, Math.min(stageWidth - pillW - 12.0, cx - pillW * 0.5));
        const aboveY = cy - ry - pillH - 10.0 + hintOffsetY;
        pillY = aboveY >= 12.0 ? aboveY : cy + ry + 10.0 + hintOffsetY;
      }
    }

    pillX = Math.max(12.0, Math.min(stageWidth - pillW - 12.0, pillX));
    pillY = Math.max(12.0, Math.min(stageHeight - pillH - 12.0, pillY));

    drawPillRectPath(ctx, pillX, pillY, pillW, pillH, 8.0);
    ctx.fillStyle = `rgba(255, 97, 51, ${0.94 * hintAlpha})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.24 * hintAlpha})`;
    ctx.lineWidth = 0.9;
    ctx.stroke();

    ctx.fillStyle = `rgba(255, 255, 255, ${0.98 * hintAlpha})`;
    ctx.fillText(hintLabel, pillX + padX, pillY + pillH * 0.5, pillW - padX * 2.0);
    ctx.restore();
  }
}
