import type { ActiveFrame, DomAnchorSample } from "./types";

export function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const cr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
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

export function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  traceRoundedRect(ctx, x, y, w, h, r);
}

export function drawFocusFrameCanvas(
  ctx: CanvasRenderingContext2D,
  frame: ActiveFrame,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const sx0 = Math.round(x0) + 0.5;
  const sy0 = Math.round(y0) + 0.5;
  const sx1 = Math.round(x1) - 0.5;
  const sy1 = Math.round(y1) - 0.5;
  const w = sx1 - sx0;
  const h = sy1 - sy0;
  if (w < 4 || h < 4 || frame.alpha <= 0.01) return;

  const a = frame.alpha;
  // Exact macOS Finder desktop drag-selection marquee:
  // subtle translucent mist fill + single razor-sharp 1px hairline border (2px micro-corner, zero extra borders)
  const r = Math.min(2, w * 0.25, h * 0.25);

  ctx.save();
  drawRoundedRect(ctx, sx0, sy0, w, h, r);
  ctx.fillStyle = `rgba(18, 24, 21, ${0.055 * a})`;
  ctx.fill();
  ctx.strokeStyle = `rgba(18, 24, 21, ${0.22 * a})`;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

export function getLogoAnchor() {
  const anchor = document.querySelector<HTMLElement>("[data-halo-logo-anchor]");
  if (!anchor) {
    return { el: null as HTMLElement | null, x: 40, y: 26, dockedScale: 7.1 };
  }
  const r = anchor.getBoundingClientRect();
  return {
    el: anchor,
    x: r.left + r.width * 0.277,
    y: r.top + r.height * 0.259,
    dockedScale: Math.max(5.5, r.height * 0.296),
  };
}

export function sampleDomAnchoredCurve(
  scrollTop: number,
  maxScroll: number,
  viewW: number,
  viewH: number,
  isEn: boolean,
) {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>("[data-halo-anchor]"));
  if (nodes.length === 0) {
    return {
      x: viewW * 0.68,
      y: viewH * 0.24,
      id: "fallback",
      label: "",
    };
  }

  const anchors: DomAnchorSample[] = nodes.map((el, idx) => {
    const r = el.getBoundingClientRect();
    const absScroll = scrollTop + r.top - viewH * 0.32;
    const scrollP = Math.max(0.02, Math.min(0.98, absScroll / Math.max(1, maxScroll)));
    const align = el.dataset.haloAnchorAlign || "right-top";

    let ax = r.right + 18;
    let ay = r.top + Math.min(24, Math.max(12, r.height * 0.45));
    if (align === "bottom-right") {
      ax = r.right + 12;
      ay = r.bottom - 12;
    } else if (align === "top-center") {
      ax = r.left + r.width * 0.5 + 16;
      ay = r.top - 12;
    } else if (align === "left-top") {
      ax = r.left - 16;
      ay = r.top + 14;
    }

    // Keep cursor precisely aligned yet safely inside readable viewport bounds
    ax = Math.max(44, Math.min(viewW - 56, ax));
    ay = Math.max(82, Math.min(viewH - 72, ay));

    const label =
      (isEn ? el.dataset.haloWhisperEn : el.dataset.haloWhisperZh) ||
      el.dataset.haloWhisperZh ||
      "";

    return {
      id: el.dataset.haloAnchor || `anchor-${idx}`,
      el,
      scrollP,
      x: ax,
      y: ay,
      label,
    };
  });

  // Sort by scrollP just in case DOM order differs
  anchors.sort((a, b) => a.scrollP - b.scrollP);

  const p = Math.max(0, Math.min(1, scrollTop / Math.max(1, maxScroll)));
  let idx = 0;
  for (let i = 0; i < anchors.length - 1; i += 1) {
    if (p >= anchors[i]!.scrollP) idx = i;
  }

  const a = anchors[idx]!;
  const b = anchors[Math.min(anchors.length - 1, idx + 1)]!;

  // If currently closely aligned with an anchor in the reading band, snap right to it!
  if (a.id === b.id) {
    return { x: a.x, y: a.y, id: a.id, label: a.label };
  }

  const span = Math.max(0.001, b.scrollP - a.scrollP);
  const rawT = Math.max(0, Math.min(1, (p - a.scrollP) / span));
  // Smooth dwell plateau near each anchor (0..0.16 stays docked on A, 0.84..1.0 stays docked on B)
  const remapped = Math.max(0, Math.min(1, (rawT - 0.14) / 0.72));
  const t = remapped * remapped * (3 - 2 * remapped);

  const bendDir = idx % 2 === 0 ? 1 : -1;
  const arcX = Math.sin(remapped * Math.PI) * 28 * bendDir;
  const arcY = Math.sin(remapped * Math.PI) * 10;

  const x = Math.max(44, Math.min(viewW - 56, a.x + (b.x - a.x) * t + arcX));
  const y = Math.max(82, Math.min(viewH - 72, a.y + (b.y - a.y) * t + arcY));
  const active = remapped > 0.52 ? b : a;

  return {
    x,
    y,
    id: active.id,
    label: active.label,
  };
}

export function pickAutoFrameCandidate(viewH: number): { el: HTMLElement; score: number } | null {
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>("[data-halo-frame][data-halo-auto-frame='true']"),
  );
  let bestEl: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.height < 40 || r.width < 120) continue;
    const visTop = Math.max(72, r.top);
    const visBot = Math.min(viewH - 24, r.bottom);
    const visH = Math.max(0, visBot - visTop);
    const visRatio = visH / r.height;
    if (visRatio < 0.6) continue;
    const centerDist = Math.abs(r.top + r.height * 0.5 - viewH * 0.48);
    if (centerDist < bestScore) {
      bestScore = centerDist;
      bestEl = el;
    }
  }
  return bestEl ? { el: bestEl, score: bestScore } : null;
}
