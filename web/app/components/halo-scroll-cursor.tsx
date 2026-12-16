"use client";

import { useEffect, useRef } from "react";
import { useI18n } from "./i18n-context";
import { usePageScroll } from "./scroll";

/**
 * Halo Interactive Simulated Cursor:
 * 1. Exact Logo <-> Cursor Liftoff & Magnetic Docking (zero double-cursor overlap).
 * 2. Live DOM-Anchored Trajectory: tracks real `[data-halo-anchor]` headings/modules in
 *    viewport coordinates so the pointer always aligns precisely with modules & copy.
 * 3. Hover-to-Click Tab Assist: when the user hovers a tab, the simulated cursor glides
 *    straight to that tab, presses with a crisp click ripple, and switches it for you.
 * 4. Spotlight Focus-Framing (画框聚焦): smoothly drags a precision botanical focus box
 *    from top-left to bottom-right around key modules on scroll-settle, tab change, or hover.
 */

interface Ripple {
  startTime: number;
  x: number;
  y: number;
  subtle?: boolean;
  sage?: boolean;
}

interface TrailPoint {
  x: number;
  y: number;
  time: number;
}

export interface HaloCursorCueDetail {
  x?: number;
  y?: number;
  label?: string;
  click?: boolean;
}

export interface HaloCursorClickAssistDetail {
  el: HTMLElement;
  label?: string;
  token: string;
  onClick?: () => void;
}

export interface HaloCursorFrameDetail {
  el: HTMLElement;
  id?: string;
  label?: string;
  pad?: number;
  radius?: number;
  holdSec?: number;
  spotlight?: boolean;
}

interface ActiveAssist {
  el: HTMLElement;
  token: string;
  label: string;
  startTime: number;
  clicked: boolean;
  clickedAt: number;
  onClick?: () => void;
}

interface ActiveFrame {
  el: HTMLElement;
  id: string;
  label: string;
  pad: number;
  radius: number;
  holdSec: number;
  spotlight: boolean;
  phase: "approach" | "drawing" | "holding" | "fading";
  phaseStart: number;
  alpha: number;
  lockPulseAt: number;
  fromHover: boolean;
}

export function dispatchHaloCursorCue(detail: HaloCursorCueDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("halo-cursor-cue", { detail }));
}

export function dispatchHaloClickAssist(detail: HaloCursorClickAssistDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("halo-cursor-click-assist", { detail }));
}

export function dispatchHaloCancelAssist(token: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("halo-cursor-cancel-assist", { detail: { token } }));
}

export function dispatchHaloFocusFrame(detail: HaloCursorFrameDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("halo-cursor-focus-frame", { detail }));
}

// Exact symmetric smooth-rounded pointer path matching HaloPointerMark SVG & halo_cursor.m
function drawHaloPointer(
  ctx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  scale: number,
  extraDeg: number,
) {
  const raw: ReadonlyArray<[number, number]> = [
    [0.0, -0.96],
    [0.84, 0.74],
    [0.0, 0.32],
    [-0.84, 0.74],
  ];
  const angle = ((-42.0 + extraDeg) * Math.PI) / 180.0;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);

  const rotated = raw.map(([rx, ry]) => [
    rx * ca - ry * sa,
    rx * sa + ry * ca,
  ] as const);

  const [apexX, apexY] = rotated[0]!;
  const pts = rotated.map(([rx, ry]) => [
    originX + (rx - apexX) * scale,
    originY + (ry - apexY) * scale,
  ] as const);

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

function traceRoundedRect(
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

function drawRoundedRect(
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

function drawFocusFrameCanvas(
  ctx: CanvasRenderingContext2D,
  frame: ActiveFrame,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  drawProgress: number,
  viewW: number,
  viewH: number,
  now: number,
) {
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 6 || h < 6 || frame.alpha <= 0.01) return;

  const a = frame.alpha;
  const r = Math.min(frame.radius, w * 0.35, h * 0.35);

  // 1. Subtle outside spotlight veil with clean rounded cutout around the focused module
  if (frame.spotlight && w > 36 && h > 36) {
    const spotAlpha = 0.052 * a * Math.min(1, drawProgress * 1.15);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, viewW, viewH);
    traceRoundedRect(ctx, x0, y0, w, h, r);
    ctx.fillStyle = `rgba(18, 28, 23, ${spotAlpha})`;
    ctx.fill("evenodd");
    ctx.restore();
  }

  // 2. Whisper-soft sunlit sage tint inside the drawn region
  ctx.save();
  drawRoundedRect(ctx, x0, y0, w, h, r);
  ctx.fillStyle = `rgba(35, 108, 78, ${0.032 * a})`;
  ctx.fill();
  ctx.restore();

  // 3. Lock-in harmonic halo pulse right when the drag completes
  if (frame.lockPulseAt > 0) {
    const pe = now - frame.lockPulseAt;
    if (pe >= 0 && pe < 0.52) {
      const pt = pe / 0.52;
      const expand = pt * 10;
      const pFade = (1 - pt) * (1 - pt);
      ctx.save();
      drawRoundedRect(
        ctx,
        x0 - expand,
        y0 - expand,
        w + expand * 2,
        h + expand * 2,
        r + expand * 0.5,
      );
      ctx.strokeStyle = `rgba(35, 108, 78, ${0.32 * pFade * a})`;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 4. Precision hairline rounded frame border
  ctx.save();
  drawRoundedRect(ctx, x0, y0, w, h, r);
  if (frame.phase === "drawing") {
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = `rgba(35, 108, 78, ${0.58 * a})`;
  } else {
    ctx.strokeStyle = `rgba(35, 108, 78, ${0.42 * a})`;
  }
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();

  // 5. Four precision botanical corner brackets hugging the exact rounded-rect radius (zero double-corner gap)
  const cr = Math.min(r, w * 0.35, h * 0.35);
  const arm = Math.max(6, Math.min(12, Math.min(w, h) * 0.1));
  const tick = cr + arm;
  ctx.save();
  ctx.strokeStyle = `rgba(35, 108, 78, ${0.92 * a})`;
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Top-left
  ctx.beginPath();
  ctx.moveTo(x0, y0 + tick);
  ctx.lineTo(x0, y0 + cr);
  ctx.quadraticCurveTo(x0, y0, x0 + cr, y0);
  ctx.lineTo(x0 + tick, y0);
  ctx.stroke();

  // Top-right
  ctx.beginPath();
  ctx.moveTo(x1 - tick, y0);
  ctx.lineTo(x1 - cr, y0);
  ctx.quadraticCurveTo(x1, y0, x1, y0 + cr);
  ctx.lineTo(x1, y0 + tick);
  ctx.stroke();

  // Bottom-right
  ctx.beginPath();
  ctx.moveTo(x1, y1 - tick);
  ctx.lineTo(x1, y1 - cr);
  ctx.quadraticCurveTo(x1, y1, x1 - cr, y1);
  ctx.lineTo(x1 - tick, y1);
  ctx.stroke();

  // Bottom-left
  ctx.beginPath();
  ctx.moveTo(x0 + tick, y1);
  ctx.lineTo(x0 + cr, y1);
  ctx.quadraticCurveTo(x0, y1, x0, y1 - cr);
  ctx.lineTo(x0, y1 - tick);
  ctx.stroke();
  ctx.restore();

  // 6. Architectural floating frame tag straddling the top-left border cleanly (never crowds tabs/copy above)
  if (frame.label && w > 120 && drawProgress > 0.35) {
    const badgeAlpha = a * Math.min(1, (drawProgress - 0.35) / 0.42);
    ctx.save();
    ctx.font =
      '500 11px "JetBrains Mono", "Maple Mono NF CN", ui-monospace, SFMono-Regular, Menlo, monospace';
    const textW = ctx.measureText(frame.label).width;
    const pillW = textW + 24;
    const pillH = 20;
    const bx = Math.max(12, Math.min(viewW - pillW - 12, x0 + Math.max(22, tick + 6)));
    const by = Math.max(74, y0 - pillH * 0.5);

    drawRoundedRect(ctx, bx, by, pillW, pillH, 999);
    ctx.fillStyle = `rgba(250, 250, 247, ${0.97 * badgeAlpha})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(35, 108, 78, ${0.3 * badgeAlpha})`;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Small sage indicator dot
    ctx.beginPath();
    ctx.arc(bx + 10, by + pillH * 0.5, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(35, 108, 78, ${0.95 * badgeAlpha})`;
    ctx.fill();

    ctx.textBaseline = "middle";
    ctx.fillStyle = `rgba(22, 51, 39, ${0.94 * badgeAlpha})`;
    ctx.fillText(frame.label, bx + 17, by + pillH * 0.5 + 0.5);
    ctx.restore();
  }
}

interface DomAnchorSample {
  id: string;
  el: HTMLElement;
  scrollP: number;
  x: number;
  y: number;
  label: string;
}

function sampleDomAnchoredCurve(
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

export function HaloScrollCursor() {
  const { locale } = useI18n();
  const { viewportRef } = usePageScroll();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const localeRef = useRef(locale);

  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isNarrowOrTouch =
      window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 768;
    if (reducedMotion || isNarrowOrTouch) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let viewW = window.innerWidth;
    let viewH = window.innerHeight;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      viewW = window.innerWidth;
      viewH = window.innerHeight;
      canvas.width = Math.round(viewW * dpr);
      canvas.height = Math.round(viewH * dpr);
      canvas.style.width = `${viewW}px`;
      canvas.style.height = `${viewH}px`;
    };
    resize();
    window.addEventListener("resize", resize);

    const getLogoAnchor = () => {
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
    };

    const initHome = getLogoAnchor();

    let curX = initHome.x;
    let curY = initHome.y;
    let velX = 0;
    let velY = 0;
    let targetX = initHome.x;
    let targetY = initHome.y;
    let curScale = initHome.dockedScale;
    let scaleVel = 0;
    let tiltDeg = 0;
    let detached = false;
    let airborne = false;
    let labelAlpha = 0;
    let statusLabel = "";
    let clickStartTime = 0;
    let lastStopId = "top";
    let overrideUntil = 0;
    let escPausedUntil = 0;
    let realMouseX = -999;
    let realMouseY = -999;

    // Scroll settle tracking for automatic section focus-framing
    let prevScrollTop = viewportRef.current ? viewportRef.current.scrollTop : window.scrollY;
    let scrollIdleFor = 0;
    let lastAutoFramedId = "";
    let lastAutoFramedScroll = -9999;

    // Interactive hover-click assist & focus-frame states
    let activeAssist: ActiveAssist | null = null;
    let activeFrame: ActiveFrame | null = null;
    let hoveredFrameEl: HTMLElement | null = null;
    let hoverFrameTimer: number | null = null;

    const ripples: Ripple[] = [];
    const trail: TrailPoint[] = [];

    const setAnchorHidden = (el: HTMLElement | null, hidden: boolean) => {
      if (!el) return;
      const desired = hidden ? "0" : "1";
      if (el.style.opacity !== desired) {
        el.style.opacity = desired;
      }
    };

    const triggerClick = (
      nowSec: number,
      x = curX,
      y = curY,
      subtle = false,
      sage = false,
    ) => {
      if (!subtle) clickStartTime = nowSec;
      ripples.push({ startTime: nowSec, x, y, subtle, sage });
      if (ripples.length > 6) ripples.shift();
    };

    const ensureAirborne = () => {
      const home = getLogoAnchor();
      detached = true;
      if (!airborne) {
        curX = home.x;
        curY = home.y;
        curScale = home.dockedScale;
        scaleVel = 0;
        tiltDeg = 0;
        airborne = true;
      }
    };

    const startFocusFrame = (
      detail: HaloCursorFrameDetail,
      nowSec: number,
      fromHover = false,
    ) => {
      if (!detail.el || !detail.el.isConnected) return;
      const r = detail.el.getBoundingClientRect();
      if (r.width < 24 || r.height < 18) return;
      ensureAirborne();
      activeFrame = {
        el: detail.el,
        id: detail.id || detail.el.dataset.haloFrame || "frame",
        label:
          detail.label ||
          (localeRef.current === "en"
            ? detail.el.dataset.haloFrameLabelEn
            : detail.el.dataset.haloFrameLabelZh) ||
          "",
        pad: detail.pad ?? Number(detail.el.dataset.haloFramePad || 10),
        radius: detail.radius ?? Number(detail.el.dataset.haloFrameRadius || 16),
        holdSec: detail.holdSec ?? 3.1,
        spotlight: detail.spotlight ?? true,
        phase: "approach",
        phaseStart: nowSec,
        alpha: 0,
        lockPulseAt: 0,
        fromHover,
      };
    };

    const onPointerMove = (e: PointerEvent) => {
      realMouseX = e.clientX;
      realMouseY = e.clientY;
    };

    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const target = e.target as HTMLElement | null;
      const frameEl = target?.closest<HTMLElement>("[data-halo-hover-frame='true']") ?? null;
      if (frameEl === hoveredFrameEl) return;

      if (hoverFrameTimer !== null) {
        window.clearTimeout(hoverFrameTimer);
        hoverFrameTimer = null;
      }
      hoveredFrameEl = frameEl;

      if (!frameEl) return;
      hoverFrameTimer = window.setTimeout(() => {
        hoverFrameTimer = null;
        if (hoveredFrameEl !== frameEl || !frameEl.isConnected) return;
        const nowSec = performance.now() / 1000;
        if (nowSec < escPausedUntil) return;
        if (activeAssist && !activeAssist.clicked) return;
        if (
          activeFrame &&
          activeFrame.el === frameEl &&
          (activeFrame.phase === "drawing" || activeFrame.phase === "holding")
        ) {
          activeFrame.phaseStart = nowSec;
          return;
        }
        startFocusFrame(
          {
            el: frameEl,
            id: frameEl.dataset.haloFrame || "hover-frame",
            holdSec: 3.6,
          },
          nowSec,
          true,
        );
      }, 210);
    };

    const onPointerOut = (e: PointerEvent) => {
      if (!hoveredFrameEl) return;
      const related = e.relatedTarget as HTMLElement | null;
      if (related && hoveredFrameEl.contains(related)) return;
      if (hoverFrameTimer !== null) {
        window.clearTimeout(hoverFrameTimer);
        hoverFrameTimer = null;
      }
      const leftEl = hoveredFrameEl;
      hoveredFrameEl = null;
      // Gently let hover-triggered frames release shortly after pointer leaves
      if (
        activeFrame &&
        activeFrame.fromHover &&
        activeFrame.el === leftEl &&
        activeFrame.phase === "holding"
      ) {
        const nowSec = performance.now() / 1000;
        activeFrame.holdSec = Math.min(activeFrame.holdSec, nowSec - activeFrame.phaseStart + 0.45);
      }
    };

    const onCue = (event: Event) => {
      const detail = (event as CustomEvent<HaloCursorCueDetail>).detail;
      if (!detail) return;
      const nowSec = performance.now() / 1000;
      if (typeof detail.x === "number" && typeof detail.y === "number") {
        ensureAirborne();
        targetX = detail.x;
        targetY = detail.y;
        overrideUntil = nowSec + 1.1;
      }
      if (typeof detail.label === "string") {
        statusLabel = detail.label;
      }
      if (detail.click && airborne) {
        triggerClick(nowSec, targetX, targetY, false, true);
      }
    };

    const onClickAssist = (event: Event) => {
      const detail = (event as CustomEvent<HaloCursorClickAssistDetail>).detail;
      if (!detail || !detail.el || !detail.el.isConnected) return;
      const nowSec = performance.now() / 1000;
      ensureAirborne();
      // Gracefully release any current focus frame so the cursor immediately helps click the tab
      if (activeFrame && activeFrame.phase !== "fading") {
        activeFrame.phase = "fading";
        activeFrame.phaseStart = nowSec;
      }
      activeAssist = {
        el: detail.el,
        token: detail.token,
        label:
          detail.label ||
          (localeRef.current === "en" ? "Clicking for you" : "正在为你点击"),
        startTime: nowSec,
        clicked: false,
        clickedAt: 0,
        onClick: detail.onClick,
      };
      statusLabel = activeAssist.label;
      overrideUntil = nowSec + 0.9;
    };

    const onCancelAssist = (event: Event) => {
      const detail = (event as CustomEvent<{ token?: string }>).detail;
      if (!detail?.token || !activeAssist) return;
      if (activeAssist.token === detail.token && !activeAssist.clicked) {
        activeAssist = null;
      }
    };

    const onFocusFrame = (event: Event) => {
      const detail = (event as CustomEvent<HaloCursorFrameDetail>).detail;
      if (!detail?.el) return;
      const nowSec = performance.now() / 1000;
      if (nowSec < escPausedUntil) return;
      startFocusFrame(detail, nowSec, false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (detached || activeFrame || activeAssist)) {
        const nowSec = performance.now() / 1000;
        escPausedUntil = nowSec + 2.6;
        activeAssist = null;
        if (activeFrame && activeFrame.phase !== "fading") {
          activeFrame.phase = "fading";
          activeFrame.phaseStart = nowSec;
        }
        statusLabel =
          localeRef.current === "en"
            ? "Esc · Control yielded to you"
            : "Esc · 已停手并交还控制权";
        triggerClick(nowSec);
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerover", onPointerOver, { passive: true });
    window.addEventListener("pointerout", onPointerOut, { passive: true });
    window.addEventListener("halo-cursor-cue", onCue);
    window.addEventListener("halo-cursor-click-assist", onClickAssist);
    window.addEventListener("halo-cursor-cancel-assist", onCancelAssist);
    window.addEventListener("halo-cursor-focus-frame", onFocusFrame);
    window.addEventListener("keydown", onKeyDown);

    let rafId = 0;
    let lastTime = performance.now() / 1000;

    const tick = () => {
      const now = performance.now() / 1000;
      let dt = now - lastTime;
      lastTime = now;
      if (dt < 0.001) dt = 0.001;
      if (dt > 0.033) dt = 0.033;

      const vp = viewportRef.current;
      const scrollTop = vp ? vp.scrollTop : window.scrollY;
      const maxScroll = vp ? Math.max(1, vp.scrollHeight - vp.clientHeight) : 1;
      const scrollDelta = Math.abs(scrollTop - prevScrollTop);
      prevScrollTop = scrollTop;

      if (scrollDelta > 1.5) {
        scrollIdleFor = 0;
      } else {
        scrollIdleFor += dt;
      }

      if (Math.abs(scrollTop - lastAutoFramedScroll) > 260) {
        lastAutoFramedId = "";
      }

      const home = getLogoAnchor();
      const flyingScale = 10.2;
      const isEn = localeRef.current === "en";

      let springOmega = detached ? 13.5 : 16.0;
      let directDrag = false;
      let frameBox: {
        x0: number;
        y0: number;
        x1: number;
        y1: number;
        drawProgress: number;
      } | null = null;

      // Priority 1: Hover-to-click tab assist
      if (activeAssist) {
        if (!activeAssist.el.isConnected) {
          activeAssist = null;
        } else {
          const r = activeAssist.el.getBoundingClientRect();
          targetX = r.left + r.width * 0.52;
          targetY = r.top + r.height * 0.55;
          springOmega = 25.0;
          statusLabel = activeAssist.label;

          if (!activeAssist.clicked) {
            const dist = Math.hypot(curX - targetX, curY - targetY);
            if (dist < 7 || now - activeAssist.startTime >= 0.24) {
              activeAssist.clicked = true;
              activeAssist.clickedAt = now;
              triggerClick(now, targetX, targetY, false, true);
              const cb = activeAssist.onClick;
              activeAssist.onClick = undefined;
              cb?.();
            }
          } else if (now - activeAssist.clickedAt >= 0.42) {
            activeAssist = null;
          }
        }
      }

      // Priority 2: Spotlight Focus Frame (only when no active unclicked tab assist)
      if (!activeAssist && activeFrame) {
        if (!activeFrame.el.isConnected) {
          activeFrame = null;
        } else {
          const r = activeFrame.el.getBoundingClientRect();
          const offscreen = r.bottom < 30 || r.top > viewH - 30;
          if (offscreen && activeFrame.phase !== "fading") {
            activeFrame.phase = "fading";
            activeFrame.phaseStart = now;
          }

          const x0 = Math.max(10, r.left - activeFrame.pad);
          const y0 = Math.max(72, r.top - activeFrame.pad);
          const x1 = Math.min(viewW - 10, r.right + activeFrame.pad);
          const y1 = Math.min(viewH - 12, r.bottom + activeFrame.pad);

          if (activeFrame.phase === "approach") {
            targetX = x0;
            targetY = y0;
            springOmega = 21.5;
            activeFrame.alpha = Math.min(0.45, activeFrame.alpha + dt * 3.5);
            if (now > escPausedUntil) {
              statusLabel = isEn ? "Framing key area…" : "正在画框聚焦…";
            }
            const dist = Math.hypot(curX - x0, curY - y0);
            if (dist < 9 || now - activeFrame.phaseStart >= 0.28) {
              activeFrame.phase = "drawing";
              activeFrame.phaseStart = now;
              triggerClick(now, x0, y0, true, true);
            }
          } else if (activeFrame.phase === "drawing") {
            const drawDur = 0.56;
            const rawT = Math.max(0, Math.min(1, (now - activeFrame.phaseStart) / drawDur));
            const ease = 1 - Math.pow(1 - rawT, 3);
            // Graceful organic diagonal drag from top-left -> bottom-right
            const bow = Math.sin(rawT * Math.PI) * 10;
            const dragX = x0 + (x1 - x0) * ease + bow * 0.4;
            const dragY = y0 + (y1 - y0) * ease - bow * 0.35;

            directDrag = true;
            const prevX = curX;
            const prevY = curY;
            curX = dragX;
            curY = dragY;
            velX = (curX - prevX) / dt;
            velY = (curY - prevY) / dt;
            targetX = dragX;
            targetY = dragY;

            activeFrame.alpha = Math.min(1, 0.45 + rawT * 0.55);
            frameBox = {
              x0,
              y0,
              x1: Math.max(x0 + 8, Math.min(x1, dragX)),
              y1: Math.max(y0 + 8, Math.min(y1, dragY)),
              drawProgress: ease,
            };
            if (now > escPausedUntil) {
              statusLabel = isEn ? "Framing…" : "画框聚焦中…";
            }
            if (rawT >= 1) {
              activeFrame.phase = "holding";
              activeFrame.phaseStart = now;
              activeFrame.lockPulseAt = now;
              triggerClick(now, x1, y1, false, true);
            }
          } else if (activeFrame.phase === "holding") {
            activeFrame.alpha = 1;
            frameBox = { x0, y0, x1, y1, drawProgress: 1 };
            // Park neatly at the bottom-right corner of the drawn focus frame
            targetX = Math.min(viewW - 44, x1 + 4);
            targetY = Math.min(viewH - 44, y1 + 4);
            springOmega = 18.0;
            // Frame's top-left tag already displays the focus label — avoid duplicate whisper text
            if (now > escPausedUntil) {
              statusLabel = "";
            }
            const holdElapsed = now - activeFrame.phaseStart;
            const isHoveringThis =
              activeFrame.fromHover && hoveredFrameEl === activeFrame.el;
            if (!isHoveringThis && holdElapsed >= activeFrame.holdSec) {
              activeFrame.phase = "fading";
              activeFrame.phaseStart = now;
            }
          } else if (activeFrame.phase === "fading") {
            const fadeElapsed = now - activeFrame.phaseStart;
            const fadeDur = 0.4;
            activeFrame.alpha = Math.max(0, 1 - fadeElapsed / fadeDur);
            frameBox = { x0, y0, x1, y1, drawProgress: 1 };
            if (fadeElapsed >= fadeDur) {
              activeFrame = null;
              frameBox = null;
            }
          }
        }
      }

      // Priority 3: Normal DOM-anchored scroll tour & docking
      if (!activeAssist && (!activeFrame || activeFrame.phase === "fading")) {
        if (scrollTop < 18 && !activeFrame) {
          targetX = home.x;
          targetY = home.y;
          if (detached) {
            detached = false;
            statusLabel = "";
            lastStopId = "top";
          }
        } else if (scrollTop >= 18) {
          if (!detached) {
            detached = true;
            if (!airborne) {
              curX = home.x;
              curY = home.y;
              curScale = home.dockedScale;
              scaleVel = 0;
              tiltDeg = 0;
              velX = 220;
              velY = 130;
            }
            airborne = true;
          }

          if (now >= overrideUntil) {
            const sample = sampleDomAnchoredCurve(scrollTop, maxScroll, viewW, viewH, isEn);
            let tx = sample.x;
            let ty = sample.y;

            // Gentle courtesy dodge around the user's real pointer only during idle scroll tour
            const mdx = tx - realMouseX;
            const mdy = ty - realMouseY;
            const mdist = Math.hypot(mdx, mdy);
            if (mdist > 1 && mdist < 76) {
              const push = (76 - mdist) * 0.36;
              tx += (mdx / mdist) * push;
              ty += (mdy / mdist) * push;
            }

            targetX = Math.max(44, Math.min(viewW - 48, tx));
            targetY = Math.max(82, Math.min(viewH - 72, ty));

            if (now > escPausedUntil) {
              statusLabel = sample.label;
            }
            if (lastStopId !== sample.id) {
              lastStopId = sample.id;
              triggerClick(now, targetX, targetY, true, true);
            }

            // Auto-frame key showcase area once user settles comfortably in a section
            if (
              !activeFrame &&
              scrollIdleFor >= 0.24 &&
              scrollTop > 120 &&
              now > escPausedUntil
            ) {
              const candidates = Array.from(
                document.querySelectorAll<HTMLElement>(
                  "[data-halo-frame][data-halo-auto-frame='true']",
                ),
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
              if (bestEl) {
                const fid = bestEl.dataset.haloFrame || "auto";
                if (fid !== lastAutoFramedId && bestScore < viewH * 0.28) {
                  lastAutoFramedId = fid;
                  lastAutoFramedScroll = scrollTop;
                  startFocusFrame({ el: bestEl, id: fid, holdSec: 2.9 }, now, false);
                }
              }
            }
          }
        }
      }

      // 1. Critically-damped 2D position spring (skipped during direct 1:1 drag drawing)
      if (!directDrag) {
        const dx = targetX - curX;
        const dy = targetY - curY;
        velX += (springOmega * springOmega * dx - 2.0 * springOmega * velX) * dt;
        velY += (springOmega * springOmega * dy - 2.0 * springOmega * velY) * dt;
        curX += velX * dt;
        curY += velY * dt;
      }

      // 2. Smooth spring scale morph between exact 1:1 docked logo scale and flying cursor scale
      const desiredScale = detached ? flyingScale : home.dockedScale;
      const scaleOmega = detached ? 12.0 : 15.0;
      scaleVel +=
        (scaleOmega * scaleOmega * (desiredScale - curScale) - 2.0 * scaleOmega * scaleVel) * dt;
      curScale += scaleVel * dt;

      // 3. Expressive velocity-driven banking
      const distHome = Math.hypot(curX - home.x, curY - home.y);
      const bankFactor = detached ? 1.0 : Math.min(1, distHome / 90);
      const targetTilt = Math.max(-8.5, Math.min(8.5, velX * 0.0055)) * bankFactor;
      tiltDeg += (targetTilt - tiltDeg) * Math.min(1, dt * 15.0);

      // 4. Tactile click press-rebound (0.24s)
      let clickScale = 1.0;
      if (clickStartTime > 0) {
        const elapsed = now - clickStartTime;
        if (elapsed < 0.24) {
          const t = elapsed / 0.24;
          if (t < 0.32) {
            clickScale = 1.0 - 0.2 * Math.sin((t / 0.32) * Math.PI * 0.5);
          } else {
            const u = (t - 0.32) / 0.68;
            clickScale =
              0.8 + 0.2 * (1.0 - (1.0 - u) * (1.0 - u)) + 0.05 * Math.sin(u * Math.PI);
          }
        } else {
          clickStartTime = 0;
        }
      }

      // 5. Magnetic docking completion
      const speed = Math.hypot(velX, velY);
      if (
        !detached &&
        airborne &&
        distHome < 1.35 &&
        speed < 18 &&
        Math.abs(curScale - home.dockedScale) < 0.28
      ) {
        airborne = false;
        curX = home.x;
        curY = home.y;
        curScale = home.dockedScale;
        velX = 0;
        velY = 0;
        scaleVel = 0;
        tiltDeg = 0;
        trail.length = 0;
        triggerClick(now, home.x + 5, home.y + 5, true);
      }

      setAnchorHidden(home.el, airborne);

      // 6. Gossamer trail while gliding
      if (airborne && speed > 28 && distHome > 18) {
        trail.push({ x: curX, y: curY, time: now });
        if (trail.length > 20) trail.shift();
      }
      while (trail.length > 0 && now - trail[0]!.time > 0.32) {
        trail.shift();
      }

      const desiredLabelAlpha = detached && statusLabel ? 1.0 : 0.0;
      labelAlpha += (desiredLabelAlpha - labelAlpha) * Math.min(1, dt * 9.0);

      // Render canvas
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, viewW, viewH);

      // Render spotlight focus frame underneath trail & pointer
      if (activeFrame && frameBox) {
        drawFocusFrameCanvas(
          ctx,
          activeFrame,
          frameBox.x0,
          frameBox.y0,
          frameBox.x1,
          frameBox.y1,
          frameBox.drawProgress,
          viewW,
          viewH,
          now,
        );
      }

      if (airborne || ripples.length > 0) {
        // A. Gossamer fading ribbon trail (botanical sage tint)
        if (airborne && trail.length > 2) {
          for (let i = 1; i < trail.length; i += 1) {
            const p0 = trail[i - 1]!;
            const p1 = trail[i]!;
            const age = (now - p1.time) / 0.32;
            const frac = i / trail.length;
            const alpha = Math.max(0, (1 - age) * frac * 0.24);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.strokeStyle = `rgba(35, 108, 78, ${alpha})`;
            ctx.lineWidth = Math.max(0.6, frac * 1.85);
            ctx.lineCap = "round";
            ctx.stroke();
          }
        }

        // B. Concentric click ripples
        for (let i = ripples.length - 1; i >= 0; i -= 1) {
          const r = ripples[i]!;
          const dur = r.subtle ? 0.34 : 0.44;
          const elapsed = now - r.startTime;
          if (elapsed >= dur) {
            ripples.splice(i, 1);
            continue;
          }
          const t = Math.max(0, elapsed / dur);
          const ease = 1.0 - Math.pow(1.0 - t, 3.0);
          const fade = Math.pow(1.0 - t, 1.5);
          const rgb = r.sage ? "35, 108, 78" : "17, 19, 24";

          if (r.subtle) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(r.x, r.y, 4.0 + 14.0 * ease, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${rgb}, ${0.42 * fade})`;
            ctx.lineWidth = Math.max(0.6, 1.35 - 0.7 * ease);
            ctx.stroke();
            ctx.restore();
          } else {
            ctx.save();
            ctx.beginPath();
            ctx.arc(r.x, r.y, 3.0 + 12.0 * ease, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(${rgb}, ${0.12 * fade})`;
            ctx.fill();
            ctx.restore();

            ctx.save();
            ctx.beginPath();
            ctx.arc(r.x, r.y, 4.0 + 23.0 * ease, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${rgb}, ${0.45 * fade})`;
            ctx.lineWidth = Math.max(0.75, 1.75 - 1.0 * ease);
            ctx.stroke();
            ctx.restore();
          }
        }

        // C. Shadowless flat daylight pointer (white fill + crisp dark rim)
        if (airborne) {
          const s = Math.max(0.5, curScale * clickScale);
          const flightBlend = detached ? 1.0 : Math.min(1, distHome / 56);
          const borderAlpha = 0.88 * flightBlend;

          ctx.save();
          drawHaloPointer(ctx, curX, curY, s, tiltDeg);
          ctx.fillStyle = "#FFFFFF";
          ctx.fill();
          if (borderAlpha > 0.01) {
            ctx.strokeStyle = `rgba(18, 18, 22, ${borderAlpha})`;
            ctx.lineWidth = 1.25;
            ctx.lineJoin = "round";
            ctx.stroke();
          }
          ctx.restore();

          // D. Containerless floating monospace docent whisper
          if (statusLabel && labelAlpha > 0.02) {
            ctx.save();
            ctx.font =
              '500 12px "JetBrains Mono", "Maple Mono NF CN", ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textBaseline = "top";
            const textW = ctx.measureText(statusLabel).width;
            const placeLeft = curX + 24 + textW > viewW - 44;
            const tx = placeLeft ? Math.max(16, curX - textW - 14) : curX + 24;
            const ty = Math.min(viewH - 22, curY + 5);

            // Soft sunlit halo behind text so it remains legible over any wildflower or copy
            ctx.lineWidth = 3.2;
            ctx.lineJoin = "round";
            ctx.strokeStyle = `rgba(250, 250, 247, ${0.86 * labelAlpha})`;
            ctx.strokeText(statusLabel, tx, ty);

            ctx.fillStyle = `rgba(18, 24, 21, ${0.9 * labelAlpha})`;
            ctx.fillText(statusLabel, tx, ty);
            ctx.restore();
          }
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (hoverFrameTimer !== null) window.clearTimeout(hoverFrameTimer);
      setAnchorHidden(document.querySelector<HTMLElement>("[data-halo-logo-anchor]"), false);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerover", onPointerOver);
      window.removeEventListener("pointerout", onPointerOut);
      window.removeEventListener("halo-cursor-cue", onCue);
      window.removeEventListener("halo-cursor-click-assist", onClickAssist);
      window.removeEventListener("halo-cursor-cancel-assist", onCancelAssist);
      window.removeEventListener("halo-cursor-focus-frame", onFocusFrame);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [viewportRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50"
    />
  );
}
