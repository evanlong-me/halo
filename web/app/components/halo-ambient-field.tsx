"use client";

import { useEffect, useRef } from "react";
import { usePageScroll } from "./scroll";

interface ClickEcho {
  x: number;
  y: number;
  startTime: number;
}

/**
 * Airy Daylight Sky Atmosphere:
 * - Soft luminous porcelain-sky canvas wash that blends seamlessly with sunlit nature photography
 * - Gentle sunlit breeze motes floating lazily upward with subtle pointer reaction
 * - Delicate translucent click ripple echoes matching halo_cursor.m
 */
export function HaloAmbientField() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { viewportRef } = usePageScroll();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const darkMql = window.matchMedia("(prefers-color-scheme: dark)");
    let targetDark = darkMql.matches ? 1 : 0;
    let darkMix = targetDark;
    const onSchemeChange = (e: MediaQueryListEvent) => {
      targetDark = e.matches ? 1 : 0;
      if (reducedMotion) {
        darkMix = targetDark;
        draw(performance.now());
      }
    };
    darkMql.addEventListener("change", onSchemeChange);

    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = window.innerWidth;
    let h = window.innerHeight;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    };
    resize();
    window.addEventListener("resize", resize);

    const motes = Array.from({ length: 24 }, (_, i) => {
      const seed = (i + 1) * 7919 + 104729;
      return {
        rx: ((seed * 13) % 1000) / 1000,
        ry: ((seed * 29) % 1000) / 1000,
        r: 1.1 + ((i * 5) % 8) * 0.22,
        speed: 0.08 + ((i * 11) % 9) * 0.015,
        phase: i * 0.85,
      };
    });

    let mx = w * 0.5;
    let my = h * 0.4;
    let curMx = mx;
    let curMy = my;
    let active = 0;
    let smoothActive = 0;
    let smoothProgress = 0;

    const echoes: ClickEcho[] = [];

    const onPointerMove = (e: PointerEvent) => {
      mx = e.clientX;
      my = e.clientY;
      active = 1;
    };
    const onPointerLeave = () => {
      active = 0;
    };
    const onPointerDown = (e: PointerEvent) => {
      if (reducedMotion) return;
      echoes.push({ x: e.clientX, y: e.clientY, startTime: performance.now() / 1000 });
      if (echoes.length > 4) echoes.shift();
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });

    let rafId = 0;

    const draw = (nowMs: number) => {
      const nowSec = nowMs * 0.001;
      const t = reducedMotion ? 0 : nowSec * 0.4;

      const vp = viewportRef.current;
      const scrollTop = vp ? vp.scrollTop : window.scrollY;
      const maxScroll = vp ? Math.max(1, vp.scrollHeight - vp.clientHeight) : 1;
      const rawProgress = Math.max(0, Math.min(1, scrollTop / maxScroll));

      smoothProgress += (rawProgress - smoothProgress) * (reducedMotion ? 1 : 0.08);
      curMx += (mx - curMx) * (reducedMotion ? 1 : 0.06);
      curMy += (my - curMy) * (reducedMotion ? 1 : 0.06);
      smoothActive += (active - smoothActive) * 0.05;
      darkMix += (targetDark - darkMix) * (reducedMotion ? 1 : 0.08);

      const lerp = (a: number, b: number) => a + (b - a) * darkMix;
      const rgb = (r0: number, g0: number, b0: number, r1: number, g1: number, b1: number) =>
        `rgb(${Math.round(lerp(r0, r1))}, ${Math.round(lerp(g0, g1))}, ${Math.round(lerp(b0, b1))})`;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Soft airy sunlit porcelain sky base (Day) <-> Alpine twilight sky (Night)
      const baseGrad = ctx.createLinearGradient(0, 0, 0, h);
      baseGrad.addColorStop(0, rgb(245, 248, 252, 10, 16, 26));
      baseGrad.addColorStop(0.5, rgb(248, 250, 252, 12, 19, 30));
      baseGrad.addColorStop(1, rgb(242, 246, 251, 9, 14, 24));
      ctx.fillStyle = baseGrad;
      ctx.fillRect(0, 0, w, h);

      // Whisper-soft azure cloud tint (Day) <-> moonlit azure aura (Night)
      const cloudX = w * (0.28 + Math.sin(smoothProgress * Math.PI * 1.8 + t * 0.35) * 0.22);
      const cloudY = h * (0.24 + Math.cos(t * 0.28) * 0.08);
      const g1 = ctx.createRadialGradient(cloudX, cloudY, 0, cloudX, cloudY, Math.max(w, h) * 0.55);
      g1.addColorStop(
        0,
        `rgba(${Math.round(lerp(135, 72))}, ${Math.round(lerp(189, 138))}, ${Math.round(lerp(240, 214))}, ${lerp(0.14, 0.16)})`,
      );
      g1.addColorStop(
        0.5,
        `rgba(${Math.round(lerp(186, 48))}, ${Math.round(lerp(218, 96))}, ${Math.round(lerp(248, 164))}, ${lerp(0.06, 0.07)})`,
      );
      g1.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, w, h);

      // Warm meadow-sunlight hint (Day) <-> serene night-meadow sage glow (Night)
      const sunX = w * (0.76 - Math.sin(smoothProgress * Math.PI * 1.6 + t * 0.3) * 0.2);
      const sunY = h * 0.78;
      const g2 = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, Math.max(w, h) * 0.48);
      g2.addColorStop(
        0,
        `rgba(${Math.round(lerp(242, 46))}, ${Math.round(lerp(232, 132))}, ${Math.round(lerp(198, 108))}, ${lerp(0.18, 0.12)})`,
      );
      g2.addColorStop(
        0.55,
        `rgba(${Math.round(lerp(218, 34))}, ${Math.round(lerp(232, 92))}, ${Math.round(lerp(206, 86))}, ${lerp(0.07, 0.05)})`,
      );
      g2.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, w, h);

      // Subtle floating breeze motes (Day) <-> moonlit firefly/starlight motes (Night)
      for (const m of motes) {
        const px = ((m.rx * w + Math.sin(t * m.speed * 5 + m.phase) * 32) + w) % w;
        const py =
          ((m.ry * h - t * m.speed * 44 - smoothProgress * h * 0.35) % h + h) % h;
        const dist = Math.hypot(px - curMx, py - curMy);
        const boost = Math.max(0, 1 - dist / 200) * smoothActive;
        ctx.beginPath();
        ctx.arc(px, py, m.r + boost * 0.8, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${Math.round(lerp(92, 160))}, ${Math.round(lerp(142, 212))}, ${Math.round(lerp(198, 255))}, ${lerp(0.08, 0.14) + boost * 0.16})`;
        ctx.fill();
      }

      // Soft click ripple echoes
      for (let i = echoes.length - 1; i >= 0; i -= 1) {
        const echo = echoes[i]!;
        const elapsed = nowSec - echo.startTime;
        if (elapsed >= 0.65) {
          echoes.splice(i, 1);
          continue;
        }
        const p = Math.max(0, elapsed / 0.65);
        const ease = 1 - Math.pow(1 - p, 3);
        const fade = Math.pow(1 - p, 1.5);
        ctx.save();
        ctx.beginPath();
        ctx.arc(echo.x, echo.y, 8 + 72 * ease, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${Math.round(lerp(56, 138))}, ${Math.round(lerp(114, 198))}, ${Math.round(lerp(184, 255))}, ${lerp(0.18, 0.24) * fade})`;
        ctx.lineWidth = Math.max(0.6, 1.3 - 0.7 * ease);
        ctx.stroke();
        ctx.restore();
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    rafId = window.requestAnimationFrame(draw);

    return () => {
      window.cancelAnimationFrame(rafId);
      darkMql.removeEventListener("change", onSchemeChange);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [viewportRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 select-none"
    />
  );
}
