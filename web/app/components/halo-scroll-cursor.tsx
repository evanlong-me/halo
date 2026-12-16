"use client";

import { useEffect, useRef } from "react";
import { useI18n } from "./i18n-context";
import { usePageScroll } from "./scroll";

/**
 * Seamless Single-Object Halo Logo <-> S-Curve Docent Cursor:
 * - At rest (scrollTop < 18): static vector SVG Logo sits cleanly in the navbar (`opacity: 1`).
 * - Exact liftoff handoff: captures live `[data-halo-logo-anchor]` coordinates & exact 1:1 pixel
 *   scale, hides the static SVG (`opacity: 0`, zero ghosting!), and launches along an organic arc
 *   while smoothly scaling from docked logo size (~7.1) to crisp macOS pointer size (~10.2).
 * - In flight: glides along a silky S-curve between page chapters with velocity banking,
 *   gossamer trail, tactile click ripples, and readable containerless docent whispers.
 * - Magnetic return docking: continuously tracks the live widening navbar Logo anchor, smoothly
 *   shrinks back to exact 1:1 logo scale while fading its outline to 0, locks back into the SVG
 *   slot with zero double-pointer overlap, and fires a delicate docking micro-ripple.
 */

interface Ripple {
  startTime: number;
  x: number;
  y: number;
  subtle?: boolean;
}

interface TrailPoint {
  x: number;
  y: number;
  time: number;
}

interface TourStop {
  id: string;
  waypoint: string;
  xFrac: number;
  yFrac: number;
  labelZh: string;
  labelEn: string;
}

const TOUR_STOPS: readonly TourStop[] = [
  {
    id: "scenarios",
    waypoint: "scenarios",
    xFrac: 0.62,
    yFrac: 0.11,
    labelZh: "键鼠一套，浏览器与本地应用都能帮做",
    labelEn: "Keyboard & mouse across browser and Mac apps",
  },
  {
    id: "modes",
    waypoint: "modes",
    xFrac: 0.56,
    yFrac: 0.11,
    labelZh: "无感视频帧流 × 严格零像素，极速又省 Token",
    labelEn: "1 FPS stream × strictly zero-pixel, ultra-fast",
  },
  {
    id: "architecture",
    waypoint: "architecture",
    xFrac: 0.74,
    yFrac: 0.11,
    labelZh: "按住右 Option 直接说话，动鼠标立刻停手",
    labelEn: "Hold Right Option to talk, move mouse to pause",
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
    labelZh: "前 100 位内测席位，享首次 50% 优惠",
    labelEn: "First 100 early-bird spots lock 50% off",
  },
];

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
        // Exact apex coordinates inside HaloPointerMark's 24x24 viewBox (6.65/24, 6.22/24)
        x: r.left + r.width * 0.277,
        y: r.top + r.height * 0.259,
        // Exact 1:1 visual scale matching HaloPointerMark SVG inside r.height
        dockedScale: Math.max(5.5, r.height * 0.296),
      };
    };

    const initHome = getLogoAnchor();

    const darkMql = window.matchMedia("(prefers-color-scheme: dark)");
    let targetDark = darkMql.matches ? 1 : 0;
    let darkMix = targetDark;
    const onSchemeChange = (e: MediaQueryListEvent) => {
      targetDark = e.matches ? 1 : 0;
    };
    darkMql.addEventListener("change", onSchemeChange);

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

    const ripples: Ripple[] = [];
    const trail: TrailPoint[] = [];

    const setAnchorHidden = (el: HTMLElement | null, hidden: boolean) => {
      if (!el) return;
      const desired = hidden ? "0" : "1";
      if (el.style.opacity !== desired) {
        el.style.opacity = desired;
      }
    };

    const triggerClick = (nowSec: number, x = curX, y = curY, subtle = false) => {
      if (!subtle) clickStartTime = nowSec;
      ripples.push({ startTime: nowSec, x, y, subtle });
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
        airborne = true;
        targetX = detail.x;
        targetY = detail.y;
        overrideUntil = nowSec + 1.6;
      }
      if (typeof detail.label === "string") {
        statusLabel = viewW < 768 ? "" : detail.label;
      }
      if (detail.click && airborne) {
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

      const home = getLogoAnchor();
      const flyingScale = isMobile ? 8.8 : 10.2;

      if (scrollTop < 18) {
        targetX = home.x;
        targetY = home.y;
        if (detached) {
          detached = false;
          statusLabel = "";
          lastStopId = "top";
        }
      } else {
        if (!detached) {
          // Exact 1:1 liftoff directly from the live navbar SVG logo slot
          detached = true;
          if (!airborne) {
            curX = home.x;
            curY = home.y;
            curScale = home.dockedScale;
            scaleVel = 0;
            tiltDeg = 0;
            // Graceful peeling launch arc into the page
            velX = isMobile ? 160 : 240;
            velY = isMobile ? 120 : 150;
          }
          airborne = true;
        }

        if (now >= overrideUntil) {
          if (isMobile) {
            targetX = viewW - 24 - Math.sin(progress * Math.PI * 3) * 7;
            targetY = 92 + progress * (viewH - 176);
            statusLabel = "";
          } else {
            const sample = sampleSCurveFromDom(scrollTop, maxScroll, viewW, viewH);
            let tx = sample.x;
            let ty = sample.y;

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

      // 1. Critically-damped 2D position spring (graceful S-curve in flight, crisp magnetic lock on return)
      const dx = targetX - curX;
      const dy = targetY - curY;
      const omega = detached ? 12.5 : 15.5;
      velX += (omega * omega * dx - 2.0 * omega * velX) * dt;
      velY += (omega * omega * dy - 2.0 * omega * velY) * dt;
      curX += velX * dt;
      curY += velY * dt;

      // 2. Smooth spring scale morph between exact 1:1 docked logo scale and flying cursor scale
      const desiredScale = detached ? flyingScale : home.dockedScale;
      const scaleOmega = detached ? 11.0 : 14.5;
      scaleVel += (scaleOmega * scaleOmega * (desiredScale - curScale) - 2.0 * scaleOmega * scaleVel) * dt;
      curScale += scaleVel * dt;

      // 3. Expressive velocity-driven banking (smoothly levels out to 0 deg before docking!)
      const distHome = Math.hypot(curX - home.x, curY - home.y);
      const bankFactor = detached ? 1.0 : Math.min(1, distHome / 90);
      const targetTilt = Math.max(-9.5, Math.min(9.5, velX * 0.006)) * bankFactor;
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

      // 5. Check exact magnetic docking completion (zero double-cursor overlap!)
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
        // Subtle tactile docking micro-ripple around the logo slot
        triggerClick(now, home.x + 5, home.y + 5, true);
      }

      // Own static SVG logo visibility directly so there is NEVER a ghost or duplicate cursor
      setAnchorHidden(home.el, airborne);

      // 6. Gossamer S-curve trail while moving
      if (airborne && speed > 22 && distHome > 18) {
        trail.push({ x: curX, y: curY, time: now });
        if (trail.length > 22) trail.shift();
      }
      while (trail.length > 0 && now - trail[0]!.time > 0.36) {
        trail.shift();
      }

      const desiredLabelAlpha = detached && statusLabel ? 1.0 : 0.0;
      labelAlpha += (desiredLabelAlpha - labelAlpha) * Math.min(1, dt * 8.5);
      darkMix += (targetDark - darkMix) * (1 - Math.exp(-dt * 8.5));
      const mix = (a: number, b: number) => a + (b - a) * darkMix;

      // Render canvas
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, viewW, viewH);

      if (airborne || ripples.length > 0) {
        // A. Gossamer fading S-curve ribbon trail
        if (airborne && trail.length > 2) {
          for (let i = 1; i < trail.length; i += 1) {
            const p0 = trail[i - 1]!;
            const p1 = trail[i]!;
            const age = (now - p1.time) / 0.36;
            const frac = i / trail.length;
            const alpha = Math.max(0, (1 - age) * frac * mix(0.22, 0.28));
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.strokeStyle = `rgba(${Math.round(mix(42, 138))}, ${Math.round(mix(92, 198))}, ${Math.round(mix(158, 255))}, ${alpha})`;
            ctx.lineWidth = Math.max(0.6, frac * 1.9);
            ctx.lineCap = "round";
            ctx.stroke();
          }
        }

        // B. Concentric click ripples (day: dark monochrome; night: crisp light)
        const rippleR = Math.round(mix(17, 245));
        const rippleG = Math.round(mix(19, 248));
        const rippleB = Math.round(mix(24, 255));
        for (let i = ripples.length - 1; i >= 0; i -= 1) {
          const r = ripples[i]!;
          const dur = r.subtle ? 0.36 : 0.44;
          const elapsed = now - r.startTime;
          if (elapsed >= dur) {
            ripples.splice(i, 1);
            continue;
          }
          const t = Math.max(0, elapsed / dur);
          const ease = 1.0 - Math.pow(1.0 - t, 3.0);
          const fade = Math.pow(1.0 - t, 1.5);

          if (r.subtle) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(r.x, r.y, 6.0 + 16.0 * ease, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(255, 255, 255, ${0.55 * fade})`;
            ctx.lineWidth = Math.max(0.6, 1.4 - 0.8 * ease);
            ctx.stroke();
            ctx.restore();
          } else {
            ctx.save();
            ctx.beginPath();
            ctx.arc(r.x, r.y, 3.0 + 13.0 * ease, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(${rippleR}, ${rippleG}, ${rippleB}, ${mix(0.09, 0.14) * fade})`;
            ctx.fill();
            ctx.restore();

            ctx.save();
            ctx.beginPath();
            ctx.arc(r.x, r.y, 4.0 + 24.0 * ease, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${rippleR}, ${rippleG}, ${rippleB}, ${mix(0.32, 0.42) * fade})`;
            ctx.lineWidth = Math.max(0.75, 1.75 - 1.0 * ease);
            ctx.stroke();
            ctx.restore();
          }
        }

        // C. Shadowless flat adaptive pointer (Day: white + crisp dark rim; Night: pure white)
        if (airborne) {
          const s = Math.max(0.5, curScale * clickScale);
          const flightBlend = detached ? 1.0 : Math.min(1, distHome / 56);
          const borderAlpha = (1 - darkMix) * 0.88 * flightBlend;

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

          // D. Containerless floating monospace docent whisper (Day: dark ink; Night: crisp white)
          if (statusLabel && labelAlpha > 0.02) {
            ctx.save();
            ctx.font =
              '500 12px "JetBrains Mono", "Maple Mono NF CN", ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textBaseline = "top";
            const textW = ctx.measureText(statusLabel).width;
            const placeLeft = curX + 24 + textW > viewW - 56;
            const tx = placeLeft ? Math.max(16, curX - textW - 14) : curX + 24;
            const ty = curY + 5;

            const tr = Math.round(mix(18, 245));
            const tg = Math.round(mix(20, 247));
            const tb = Math.round(mix(26, 252));
            ctx.fillStyle = `rgba(${tr}, ${tg}, ${tb}, ${mix(0.88, 0.94) * labelAlpha})`;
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
      darkMql.removeEventListener("change", onSchemeChange);
      setAnchorHidden(document.querySelector<HTMLElement>("[data-halo-logo-anchor]"), false);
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
