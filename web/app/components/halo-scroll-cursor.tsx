"use client";

import { useEffect, useRef } from "react";
import { useI18n } from "./i18n-context";
import { usePageScroll } from "./scroll";

/**
 * 1:1 Web port of Halo's native macOS virtual cursor daemon (`ext/halo-native/helper/halo_cursor.m`):
 * - Critically-damped 2D spring glide (omega = 16.5)
 * - Velocity-driven banking (up to ±6.5 deg)
 * - Underdamped pop-in spring & tactile press-rebound (1.0 -> 0.78 -> 1.05 -> 1.0)
 * - Expanding concentric monochrome click ripple rings centered on the exact apex hotspot
 * - Containerless floating monospace status whisper right beside the pointer (+24px, +4px)
 *
 * At scroll = 0 the pointer rests cleanly in the navbar Logo (`[data-halo-logo-anchor]`).
 * As the visitor scrolls, the Logo pointer smoothly lifts off and glides down the page,
 * arriving at each chapter's `[data-halo-waypoint]` with a crisp ripple click & live status whisper.
 */

interface Ripple {
  startTime: number;
}

interface CursorWaypoint {
  id: string;
  labelZh: string;
  labelEn: string;
  offsetX: number;
  offsetY: number;
}

const WAYPOINTS: readonly CursorWaypoint[] = [
  {
    id: "hud",
    labelZh: "⌃Space · 呼出悬浮指令栏",
    labelEn: "⌃Space · Summon HUD",
    offsetX: -28,
    offsetY: 18,
  },
  {
    id: "modes",
    labelZh: "CGEvent · 接管或穿透引导",
    labelEn: "CGEvent · Control or Guide",
    offsetX: -14,
    offsetY: 16,
  },
  {
    id: "architecture",
    labelZh: "cursor_daemon · 动鼠标即停手",
    labelEn: "cursor_daemon · Move to yield",
    offsetX: -18,
    offsetY: 14,
  },
  {
    id: "models",
    labelZh: "BYOK · 本地密钥直连模型",
    labelEn: "BYOK · Direct local key",
    offsetX: -16,
    offsetY: 14,
  },
  {
    id: "closing",
    labelZh: "前 100 名 · 锁定首次 50% 优惠",
    labelEn: "First 100 · Lock 50% off",
    offsetX: -12,
    offsetY: 18,
  },
];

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

  const outerR = scale * 0.14;
  const innerR = scale * 0.11;
  const radii = [outerR, outerR, innerR, outerR];

  ctx.beginPath();
  const startMidX = (pts[3]![0] + pts[0]![0]) * 0.5;
  const startMidY = (pts[3]![1] + pts[0]![1]) * 0.5;
  ctx.moveTo(startMidX, startMidY);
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
      // Align pointer apex precisely with the icon slot's top-left tip
      return { x: r.left + r.width * 0.28, y: r.top + r.height * 0.24 };
    };

    const initPos = getLogoAnchorPos();

    // Physics state mirrored from halo_cursor.m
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
    let lastWaypointId = "top";
    let overrideUntil = 0;
    let escPausedUntil = 0;
    const ripples: Ripple[] = [];

    const triggerClick = (nowSec: number) => {
      clickStartTime = nowSec;
      ripples.push({ startTime: nowSec });
      if (ripples.length > 4) ripples.shift();
    };

    const resolveScrollTarget = (nowSec: number) => {
      const vp = viewportRef.current;
      const scrollTop = vp ? vp.scrollTop : window.scrollY;

      if (scrollTop < 22) {
        const home = getLogoAnchorPos();
        targetX = home.x;
        targetY = home.y;
        if (detached) {
          detached = false;
          statusLabel = "";
          lastWaypointId = "top";
        }
        return;
      }

      if (!detached) {
        detached = true;
        // Playful spring pop-in ("蹦出") as Logo pointer lifts off to follow scroll
        popScale = 0.72;
        popVel = 3.8;
      }

      if (nowSec < overrideUntil) {
        return;
      }

      const isEn = localeRef.current === "en";
      const isMobile = viewW < 768;

      // Find the waypoint closest to the upper-middle focal band (~34% viewport height)
      const focalY = viewH * 0.34;
      let best: {
        wp: CursorWaypoint;
        rect: DOMRect;
        dist: number;
      } | null = null;

      for (const wp of WAYPOINTS) {
        const el = document.querySelector<HTMLElement>(`[data-halo-waypoint="${wp.id}"]`);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.bottom < 72 || rect.top > viewH - 40) continue;
        const centerY = rect.top + Math.min(rect.height * 0.35, 180);
        const dist = Math.abs(centerY - focalY);
        if (!best || dist < best.dist) {
          best = { wp, rect, dist };
        }
      }

      if (best) {
        const { wp, rect } = best;
        // Keep pointer smoothly docked on the right side on narrow mobile so text stays 100% legible
        if (isMobile) {
          targetX = viewW - 34;
          targetY = Math.max(84, Math.min(viewH - 72, rect.top + 22));
        } else {
          const desiredX = Math.max(
            48,
            Math.min(viewW - 230, rect.left + wp.offsetX),
          );
          const desiredY = Math.max(
            84,
            Math.min(viewH - 86, rect.top + wp.offsetY),
          );
          targetX = desiredX;
          targetY = desiredY;
        }

        if (nowSec > escPausedUntil) {
          statusLabel = isMobile ? "" : isEn ? wp.labelEn : wp.labelZh;
        }

        if (lastWaypointId !== wp.id) {
          lastWaypointId = wp.id;
          triggerClick(nowSec);
        }
      } else {
        // Gentle scroll-linked vertical travel between waypoints
        const maxScroll = vp ? Math.max(1, vp.scrollHeight - vp.clientHeight) : 1;
        const progress = Math.max(0, Math.min(1, scrollTop / maxScroll));
        targetX = isMobile ? viewW - 34 : Math.max(48, Math.min(viewW - 230, viewW * 0.08));
        targetY = 92 + progress * (viewH - 184);
      }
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
        escPausedUntil = nowSec + 2.2;
        statusLabel =
          viewW < 768
            ? ""
            : localeRef.current === "en"
              ? "Esc · Control yielded"
              : "Esc · 已暂停并交还控制权";
        triggerClick(nowSec);
      }
    };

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

      resolveScrollTarget(now);

      // 1. Critically-damped 2D spring glide (exact halo_cursor.m omega = 16.5)
      const dx = targetX - curX;
      const dy = targetY - curY;
      if (
        Math.abs(dx) > 0.08 ||
        Math.abs(dy) > 0.08 ||
        Math.abs(velX) > 0.8 ||
        Math.abs(velY) > 0.8
      ) {
        const omega = 16.5;
        const ax = omega * omega * dx - 2.0 * omega * velX;
        const ay = omega * omega * dy - 2.0 * omega * velY;
        velX += ax * dt;
        velY += ay * dt;
        curX += velX * dt;
        curY += velY * dt;
      } else {
        curX = targetX;
        curY = targetY;
        velX = 0;
        velY = 0;
      }

      // 2. Velocity-driven banking (up to ±6.5 deg, exact halo_cursor.m math)
      const targetTilt = detached
        ? Math.max(-6.5, Math.min(6.5, velX * 0.0045))
        : 0;
      tiltDeg += (targetTilt - tiltDeg) * Math.min(1, dt * 16.0);

      // 3. Underdamped spring pop scale (k=440, c=23)
      const aScale = 440.0 * (1.0 - popScale) - 23.0 * popVel;
      popVel += aScale * dt;
      popScale += popVel * dt;
      if (Math.abs(1.0 - popScale) < 0.001 && Math.abs(popVel) < 0.01) {
        popScale = 1.0;
        popVel = 0;
      }

      // 4. Tactile click press-rebound (0.24s, 1.0 -> 0.78 -> 1.05 -> 1.0)
      let clickScale = 1.0;
      if (clickStartTime > 0) {
        const elapsed = now - clickStartTime;
        if (elapsed < 0.24) {
          const t = elapsed / 0.24;
          if (t < 0.32) {
            const u = t / 0.32;
            clickScale = 1.0 - 0.22 * Math.sin(u * Math.PI * 0.5);
          } else {
            const u = (t - 0.32) / 0.68;
            clickScale =
              0.78 + 0.22 * (1.0 - (1.0 - u) * (1.0 - u)) + 0.06 * Math.sin(u * Math.PI);
          }
        } else {
          clickStartTime = 0;
        }
      }

      // 5. Smooth floating status label alpha
      const desiredLabelAlpha = detached && statusLabel ? 1.0 : 0.0;
      labelAlpha += (desiredLabelAlpha - labelAlpha) * Math.min(1, dt * 9.0);

      // Draw frame on full-viewport pointer-events-none canvas
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, viewW, viewH);

      // Only draw on canvas once detached OR mid-glide back home (so crisp SVG sits cleanly at rest at y=0)
      const home = getLogoAnchorPos();
      const distHome = Math.hypot(curX - home.x, curY - home.y);
      const isFlying = detached || distHome > 1.2 || ripples.length > 0;

      if (isFlying) {
        // A. Concentric monochrome click ripples centered on exact apex hotspot (0.44s)
        for (let i = ripples.length - 1; i >= 0; i -= 1) {
          const elapsed = now - ripples[i]!.startTime;
          if (elapsed >= 0.44) {
            ripples.splice(i, 1);
            continue;
          }
          const t = Math.max(0, elapsed / 0.44);
          const ease = 1.0 - Math.pow(1.0 - t, 3.0);
          const fade = Math.pow(1.0 - t, 1.45);

          // Soft inner pulse glow
          const fillRadius = 3.0 + 13.0 * ease;
          ctx.save();
          ctx.beginPath();
          ctx.arc(curX, curY, fillRadius, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(255, 255, 255, ${0.26 * fade})`;
          ctx.fill();
          ctx.restore();

          // Crisp outer expanding white ring
          const ringRadius = 4.0 + 24.0 * ease;
          ctx.save();
          ctx.beginPath();
          ctx.arc(curX, curY, ringRadius, 0, Math.PI * 2);
          ctx.shadowColor = `rgba(0, 0, 0, ${0.42 * fade})`;
          ctx.shadowBlur = 3;
          ctx.strokeStyle = `rgba(255, 255, 255, ${0.9 * fade})`;
          ctx.lineWidth = Math.max(0.75, 2.0 - 1.25 * ease);
          ctx.stroke();
          ctx.restore();
        }

        // B. Pure white smooth-rounded pointer (scale 11.2 matches halo_cursor.m's 11.5pt)
        const baseScale = detached ? 11.2 : 10.0;
        const s = Math.max(0.5, baseScale * popScale * clickScale);

        ctx.save();
        drawHaloPointer(ctx, curX, curY, s, tiltDeg);
        ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
        ctx.shadowBlur = 6;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
        ctx.restore();

        ctx.save();
        drawHaloPointer(ctx, curX, curY, s, tiltDeg);
        ctx.strokeStyle = "rgba(13, 13, 18, 0.36)";
        ctx.lineWidth = 0.75;
        ctx.stroke();
        ctx.restore();

        // C. Containerless floating status whisper (+24px, +4px, ZERO box/background!)
        if (statusLabel && labelAlpha > 0.02) {
          ctx.save();
          ctx.font =
            '500 12px "JetBrains Mono", "Maple Mono NF CN", ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textBaseline = "top";
          const slideX = (1.0 - Math.min(1.0, popScale)) * -6.0;
          const tx = curX + 24 + slideX;
          const ty = curY + 4;

          ctx.shadowColor = `rgba(0, 0, 0, ${0.88 * labelAlpha})`;
          ctx.shadowBlur = 6;
          ctx.shadowOffsetY = 1;
          ctx.fillStyle = `rgba(247, 247, 249, ${0.96 * labelAlpha})`;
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
