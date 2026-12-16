"use client";

import { useEffect, useRef } from "react";
import { useI18n } from "./i18n-context";
import { usePageScroll } from "./scroll";

/**
 * S-Curve Docent Halo Virtual Cursor (1:1 physics from `ext/halo-native/helper/halo_cursor.m`):
 * - Rests seamlessly in the navbar Logo (`[data-halo-logo-anchor]`) at scroll = 0
 * - On scroll, lifts off with underdamped pop-in spring and sweeps along a graceful
 *   continuous S-curve across BOTH left & right sides of the viewport like a live tour guide
 * - Leaves a delicate fading lunar-white S-curve optical trail behind the apex
 * - Fires real tactile press-rebound + expanding concentric white click ripples at each chapter
 * - Whispers conversational tour-guide introductions beside the pointer (+24px, +4px, ZERO box)
 * - Politely steps aside a touch when the visitor's real cursor approaches, and yields on Esc
 */

interface Ripple {
  startTime: number;
  x: number;
  y: number;
}

interface TrailPoint {
  x: number;
  y: number;
  time: number;
}

interface TourStop {
  id: string;
  waypoint: string;
  xFrac: number; // viewport horizontal fraction creating a sweeping S-curve across left & right margins
  yFrac: number; // viewport vertical fraction kept in upper-band breathing room
  labelZh: string;
  labelEn: string;
}

const TOUR_STOPS: readonly TourStop[] = [
  {
    id: "hud",
    waypoint: "hud",
    xFrac: 0.54,
    yFrac: 0.105,
    labelZh: "这是悬浮窗预览，直接点进去试试",
    labelEn: "Interactive preview, click inside to try",
  },
  {
    id: "modes",
    waypoint: "modes",
    xFrac: 0.56,
    yFrac: 0.11,
    labelZh: "让我直接代办，或只画圈指路",
    labelEn: "Let me handle it, or just point the way",
  },
  {
    id: "architecture",
    waypoint: "architecture",
    xFrac: 0.74,
    yFrac: 0.11,
    labelZh: "轻巧顺手，动一下鼠标立刻停手",
    labelEn: "Light and native, move mouse to pause",
  },
  {
    id: "models",
    waypoint: "models",
    xFrac: 0.54,
    yFrac: 0.11,
    labelZh: "接入你常用的海外、国内与本地模型",
    labelEn: "Connect your favorite cloud or local models",
  },
  {
    id: "closing",
    waypoint: "closing",
    xFrac: 0.78,
    yFrac: 0.22,
    labelZh: "前 100 位种子席位，享首次 50% 优惠",
    labelEn: "First 100 seed spots lock 50% off",
  },
];

// Measure live DOM section tops to map scroll progress continuously along a true S-curve
function sampleSCurveFromDom(
  scrollTop: number,
  maxScroll: number,
  viewW: number,
  viewH: number,
) {
  const stopsWithP = TOUR_STOPS.map((stop, idx) => {
    const el = document.querySelector<HTMLElement>(`[data-halo-waypoint="${stop.waypoint}"]`);
    if (el) {
      const absTop = scrollTop + el.getBoundingClientRect().top - viewH * 0.28;
      const sp = Math.max(0.02, Math.min(0.98, absTop / Math.max(1, maxScroll)));
      return { ...stop, scrollP: sp };
    }
    return { ...stop, scrollP: 0.08 + idx * 0.22 };
  });

  const p = Math.max(0, Math.min(1, scrollTop / Math.max(1, maxScroll)));
  let idx = 0;
  for (let i = 0; i < stopsWithP.length - 1; i += 1) {
    if (p >= stopsWithP[i]!.scrollP) idx = i;
  }
  const a = stopsWithP[idx]!;
  const b = stopsWithP[Math.min(stopsWithP.length - 1, idx + 1)]!;
  const span = Math.max(0.001, b.scrollP - a.scrollP);
  const rawT = Math.max(0, Math.min(1, (p - a.scrollP) / span));
  const t = rawT * rawT * (3 - 2 * rawT);

  // Gentle S-bend sweep kept cleanly in upper breathing corridor (zero text overlap)
  const bendDir = idx % 2 === 0 ? 1 : -1;
  const arcX = Math.sin(rawT * Math.PI) * 0.055 * bendDir;
  const arcY = Math.sin(rawT * Math.PI) * 0.025;

  const xFrac = a.xFrac + (b.xFrac - a.xFrac) * t + arcX;
  const yFrac = a.yFrac + (b.yFrac - a.yFrac) * t + arcY;

  const activeStop = rawT > 0.55 ? b : a;
  return {
    x: Math.max(44, Math.min(viewW - 44, xFrac * viewW)),
    y: Math.max(82, Math.min(viewH - 80, yFrac * viewH)),
    stop: activeStop,
  };
}

// Exact symmetric smooth-rounded pointer path ported from halo_cursor.m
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

export function dispatchHaloCursorCue(detail: {
  x?: number;
  y?: number;
  label?: string;
  click?: boolean;
}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("halo-cursor-cue", { detail }));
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
    if (reducedMotion) return;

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

    const getLogoAnchorPos = () => {
      const anchor = document.querySelector<HTMLElement>("[data-halo-logo-anchor]");
      if (!anchor) return { x: 40, y: 26 };
      const r = anchor.getBoundingClientRect();
      return { x: r.left + r.width * 0.28, y: r.top + r.height * 0.24 };
    };

    const initPos = getLogoAnchorPos();

    let curX = initPos.x;
    let curY = initPos.y;
    let velX = 0;
    let velY = 0;
    let targetX = initPos.x;
    let targetY = initPos.y;
    let tiltDeg = 0;
    let detached = false;
    let popScale = 1.0;
    let popVel = 0;
    let labelAlpha = 0;
    let statusLabel = "";
    let clickStartTime = 0;
    let lastStopId = "top";
    let overrideUntil = 0;
    let escPausedUntil = 0;
    let realMouseX = -999;
    let realMouseY = -999;

    const ripples: Ripple[] = [];
    const trail: TrailPoint[] = [];

    const triggerClick = (nowSec: number, x = curX, y = curY) => {
      clickStartTime = nowSec;
      ripples.push({ startTime: nowSec, x, y });
      if (ripples.length > 5) ripples.shift();
    };

    const onPointerMove = (e: PointerEvent) => {
      realMouseX = e.clientX;
      realMouseY = e.clientY;
    };

    const onCue = (event: Event) => {
      const detail = (event as CustomEvent<{
        x?: number;
        y?: number;
        label?: string;
        click?: boolean;
      }>).detail;
      if (!detail) return;
      const nowSec = performance.now() / 1000;
      if (typeof detail.x === "number" && typeof detail.y === "number") {
        detached = true;
        targetX = detail.x;
        targetY = detail.y;
        overrideUntil = nowSec + 1.6;
      }
      if (typeof detail.label === "string") {
        statusLabel = viewW < 768 ? "" : detail.label;
      }
      if (detail.click) {
        triggerClick(nowSec);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && detached) {
        const nowSec = performance.now() / 1000;
        escPausedUntil = nowSec + 2.4;
        statusLabel =
          viewW < 768
            ? ""
            : localeRef.current === "en"
              ? "Esc · Control yielded to you"
              : "Esc · 已停手并交还控制权";
        triggerClick(nowSec);
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("halo-cursor-cue", onCue);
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
      const progress = Math.max(0, Math.min(1, scrollTop / maxScroll));
      const isMobile = viewW < 768;

      if (scrollTop < 20) {
        const home = getLogoAnchorPos();
        targetX = home.x;
        targetY = home.y;
        if (detached) {
          detached = false;
          statusLabel = "";
          lastStopId = "top";
        }
      } else {
        if (!detached) {
          detached = true;
          popScale = 0.7;
          popVel = 4.0;
        }

        if (now >= overrideUntil) {
          if (isMobile) {
            // Subtle S-wave tucked near the right edge on narrow mobile so text stays 100% unobstructed
            targetX = viewW - 26 - Math.sin(progress * Math.PI * 3) * 8;
            targetY = 92 + progress * (viewH - 176);
            statusLabel = "";
          } else {
            const sample = sampleSCurveFromDom(scrollTop, maxScroll, viewW, viewH);
            let tx = sample.x;
            let ty = sample.y;

            // Gentle courtesy dodge if visitor's real cursor gets within 86px
            const mdx = tx - realMouseX;
            const mdy = ty - realMouseY;
            const mdist = Math.hypot(mdx, mdy);
            if (mdist > 1 && mdist < 86) {
              const push = (86 - mdist) * 0.42;
              tx += (mdx / mdist) * push;
              ty += (mdy / mdist) * push;
            }

            targetX = Math.max(40, Math.min(viewW - 40, tx));
            targetY = Math.max(82, Math.min(viewH - 72, ty));

            if (now > escPausedUntil) {
              statusLabel =
                localeRef.current === "en" ? sample.stop.labelEn : sample.stop.labelZh;
            }
            if (lastStopId !== sample.stop.id) {
              lastStopId = sample.stop.id;
              triggerClick(now, targetX, targetY);
            }
          }
        }
      }

      // 1. Critically-damped 2D spring glide (silky S-curve follow, omega = 13.5 for graceful sweep)
      const dx = targetX - curX;
      const dy = targetY - curY;
      const omega = detached ? 13.5 : 16.5;
      velX += (omega * omega * dx - 2.0 * omega * velX) * dt;
      velY += (omega * omega * dy - 2.0 * omega * velY) * dt;
      curX += velX * dt;
      curY += velY * dt;

      // 2. Expressive velocity-driven banking (up to ±9.5 deg into S-curve turns)
      const targetTilt = detached
        ? Math.max(-9.5, Math.min(9.5, velX * 0.0065))
        : 0;
      tiltDeg += (targetTilt - tiltDeg) * Math.min(1, dt * 14.0);

      // 3. Underdamped spring pop scale
      const aScale = 440.0 * (1.0 - popScale) - 23.0 * popVel;
      popVel += aScale * dt;
      popScale += popVel * dt;
      if (Math.abs(1.0 - popScale) < 0.001 && Math.abs(popVel) < 0.01) {
        popScale = 1.0;
        popVel = 0;
      }

      // 4. Click press-rebound (0.24s)
      let clickScale = 1.0;
      if (clickStartTime > 0) {
        const elapsed = now - clickStartTime;
        if (elapsed < 0.24) {
          const t = elapsed / 0.24;
          if (t < 0.32) {
            clickScale = 1.0 - 0.22 * Math.sin((t / 0.32) * Math.PI * 0.5);
          } else {
            const u = (t - 0.32) / 0.68;
            clickScale =
              0.78 + 0.22 * (1.0 - (1.0 - u) * (1.0 - u)) + 0.06 * Math.sin(u * Math.PI);
          }
        } else {
          clickStartTime = 0;
        }
      }

      // 5. Record fading gossamer S-curve trail while moving
      const speed = Math.hypot(velX, velY);
      if (detached && speed > 18) {
        trail.push({ x: curX, y: curY, time: now });
        if (trail.length > 22) trail.shift();
      }
      while (trail.length > 0 && now - trail[0]!.time > 0.38) {
        trail.shift();
      }

      const desiredLabelAlpha = detached && statusLabel ? 1.0 : 0.0;
      labelAlpha += (desiredLabelAlpha - labelAlpha) * Math.min(1, dt * 8.5);

      // Render canvas
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, viewW, viewH);

      const home = getLogoAnchorPos();
      const distHome = Math.hypot(curX - home.x, curY - home.y);
      const isFlying = detached || distHome > 1.2 || ripples.length > 0;

      if (isFlying) {
        // A. Gossamer fading lunar-white S-curve ribbon trail
        if (trail.length > 2) {
          for (let i = 1; i < trail.length; i += 1) {
            const p0 = trail[i - 1]!;
            const p1 = trail[i]!;
            const age = (now - p1.time) / 0.38;
            const frac = i / trail.length;
            const alpha = Math.max(0, (1 - age) * frac * 0.26);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.strokeStyle = `rgba(226, 236, 255, ${alpha})`;
            ctx.lineWidth = Math.max(0.5, frac * 2.0);
            ctx.lineCap = "round";
            ctx.stroke();
          }
        }

        // B. Concentric monochrome click ripples (exact halo_cursor.m 0.44s curve)
        for (let i = ripples.length - 1; i >= 0; i -= 1) {
          const r = ripples[i]!;
          const elapsed = now - r.startTime;
          if (elapsed >= 0.44) {
            ripples.splice(i, 1);
            continue;
          }
          const t = Math.max(0, elapsed / 0.44);
          const ease = 1.0 - Math.pow(1.0 - t, 3.0);
          const fade = Math.pow(1.0 - t, 1.45);

          ctx.save();
          ctx.beginPath();
          ctx.arc(r.x, r.y, 3.0 + 13.0 * ease, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(255, 255, 255, ${0.26 * fade})`;
          ctx.fill();
          ctx.restore();

          ctx.save();
          ctx.beginPath();
          ctx.arc(r.x, r.y, 4.0 + 25.0 * ease, 0, Math.PI * 2);
          ctx.shadowColor = `rgba(0, 0, 0, ${0.42 * fade})`;
          ctx.shadowBlur = 3;
          ctx.strokeStyle = `rgba(255, 255, 255, ${0.9 * fade})`;
          ctx.lineWidth = Math.max(0.75, 2.0 - 1.25 * ease);
          ctx.stroke();
          ctx.restore();
        }

        // C. Soft subtle halo glow right under the live pointer
        if (detached) {
          const glow = ctx.createRadialGradient(curX, curY, 0, curX, curY, 34);
          glow.addColorStop(0, "rgba(220, 234, 255, 0.16)");
          glow.addColorStop(1, "rgba(220, 234, 255, 0)");
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(curX, curY, 34, 0, Math.PI * 2);
          ctx.fill();
        }

        // D. Pure white smooth-rounded pointer
        const baseScale = detached ? 11.5 : 10.0;
        const s = Math.max(0.5, baseScale * popScale * clickScale);

        ctx.save();
        drawHaloPointer(ctx, curX, curY, s, tiltDeg);
        ctx.shadowColor = "rgba(0, 0, 0, 0.62)";
        ctx.shadowBlur = 7;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
        ctx.restore();

        ctx.save();
        drawHaloPointer(ctx, curX, curY, s, tiltDeg);
        ctx.strokeStyle = "rgba(10, 12, 18, 0.38)";
        ctx.lineWidth = 0.75;
        ctx.stroke();
        ctx.restore();

        // E. Containerless floating monospace docent whisper (auto-flips left if near right viewport edge!)
        if (statusLabel && labelAlpha > 0.02) {
          ctx.save();
          ctx.font =
            '500 12px "JetBrains Mono", "Maple Mono NF CN", ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textBaseline = "top";
          const slideX = (1.0 - Math.min(1.0, popScale)) * -6.0;
          const textW = ctx.measureText(statusLabel).width;
          const placeLeft = curX + 24 + textW > viewW - 56;
          const tx = placeLeft ? Math.max(16, curX - textW - 14) : curX + 24 + slideX;
          const ty = curY + 5;

          ctx.shadowColor = `rgba(0, 0, 0, ${0.92 * labelAlpha})`;
          ctx.shadowBlur = 7;
          ctx.shadowOffsetY = 1;
          ctx.fillStyle = `rgba(247, 248, 252, ${0.95 * labelAlpha})`;
          ctx.fillText(statusLabel, tx, ty);
          ctx.restore();
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("halo-cursor-cue", onCue);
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
