"use client";

import { useEffect, useRef } from "react";
import { usePageScroll } from "./scroll";

/**
 * Living nocturnal atmospheric light field inspired by Scrolltide's dark luxury craft:
 * - Soft volumetric silver-pearl & deep glacial-slate light clouds that drift organically
 * - Reacts smoothly to BOTH real mouse movement (soft refractive spotlight) and scroll depth
 * - Sparse floating micro-motes that catch light gently near the visitor's cursor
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

    let dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    let w = window.innerWidth;
    let h = window.innerHeight;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    };
    resize();
    window.addEventListener("resize", resize);

    // Deterministic ambient optical motes (no Math.random SSR mismatch)
    const motes = Array.from({ length: 34 }, (_, i) => {
      const seed = (i + 1) * 9301 + 49297;
      const rx = ((seed * 17) % 1000) / 1000;
      const ry = ((seed * 31) % 1000) / 1000;
      const size = 0.8 + ((i * 7) % 10) * 0.14;
      const speed = 0.12 + ((i * 13) % 10) * 0.025;
      return { rx, ry, size, speed, phase: i * 0.7 };
    });

    let targetMouseX = w * 0.5;
    let targetMouseY = h * 0.34;
    let mouseX = targetMouseX;
    let mouseY = targetMouseY;
    let mouseActive = 0;

    const onPointerMove = (e: PointerEvent) => {
      targetMouseX = e.clientX;
      targetMouseY = e.clientY;
      mouseActive = 1;
    };

    const onPointerLeave = () => {
      mouseActive = 0;
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave, { passive: true });

    let rafId = 0;
    let smoothProgress = 0;
    let smoothActive = 0;

    const draw = (nowMs: number) => {
      const t = reducedMotion ? 0 : nowMs * 0.00035;
      const vp = viewportRef.current;
      const maxScroll = vp ? Math.max(1, vp.scrollHeight - vp.clientHeight) : 1;
      const rawProgress = vp ? Math.max(0, Math.min(1, vp.scrollTop / maxScroll)) : 0;

      smoothProgress += (rawProgress - smoothProgress) * 0.09;
      mouseX += (targetMouseX - mouseX) * 0.075;
      mouseY += (targetMouseY - mouseY) * 0.075;
      smoothActive += (mouseActive - smoothActive) * 0.05;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // 1. Deep nocturnal slate-obsidian base wash (never dead flat #000)
      const baseGrad = ctx.createLinearGradient(0, 0, 0, h);
      baseGrad.addColorStop(0, "#07080d");
      baseGrad.addColorStop(0.5, "#06070a");
      baseGrad.addColorStop(1, "#08090f");
      ctx.fillStyle = baseGrad;
      ctx.fillRect(0, 0, w, h);

      // 2. Scroll-choreographed volumetric light clouds sweeping gently in opposition to the S-curve
      const orb1X = w * (0.5 + Math.sin(smoothProgress * Math.PI * 2.2 + t * 0.7) * 0.28);
      const orb1Y = h * (0.16 + smoothProgress * 0.48 + Math.cos(t * 0.5) * 0.04);
      const orb1R = Math.max(w, h) * 0.56;
      const g1 = ctx.createRadialGradient(orb1X, orb1Y, 0, orb1X, orb1Y, orb1R);
      g1.addColorStop(0, "rgba(186, 206, 255, 0.115)");
      g1.addColorStop(0.36, "rgba(128, 152, 214, 0.052)");
      g1.addColorStop(0.7, "rgba(56, 68, 108, 0.018)");
      g1.addColorStop(1, "rgba(6, 7, 10, 0)");
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, w, h);

      // 3. Secondary pearl-silver counter-bloom for depth & dimensional balance
      const orb2X = w * (0.5 - Math.sin(smoothProgress * Math.PI * 2.0 + 0.8 + t * 0.5) * 0.34);
      const orb2Y = h * (0.76 - smoothProgress * 0.38);
      const orb2R = Math.max(w, h) * 0.46;
      const g2 = ctx.createRadialGradient(orb2X, orb2Y, 0, orb2X, orb2Y, orb2R);
      g2.addColorStop(0, "rgba(235, 240, 255, 0.075)");
      g2.addColorStop(0.45, "rgba(165, 178, 212, 0.028)");
      g2.addColorStop(1, "rgba(6, 7, 10, 0)");
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, w, h);

      // 4. Real mouse-following refractive silver spotlight
      if (smoothActive > 0.01) {
        const mr = Math.min(w, h) * 0.42;
        const gm = ctx.createRadialGradient(mouseX, mouseY, 0, mouseX, mouseY, mr);
        gm.addColorStop(0, `rgba(255, 255, 255, ${0.07 * smoothActive})`);
        gm.addColorStop(0.4, `rgba(188, 206, 248, ${0.03 * smoothActive})`);
        gm.addColorStop(1, "rgba(6, 7, 10, 0)");
        ctx.fillStyle = gm;
        ctx.fillRect(0, 0, w, h);
      }

      // 5. Delicate floating optical motes that brighten softly near the visitor's mouse
      for (const m of motes) {
        const px = ((m.rx * w + Math.sin(t * m.speed * 4 + m.phase) * 26) + w) % w;
        const py =
          ((m.ry * h - smoothProgress * h * 0.55 + Math.cos(t * m.speed * 3 + m.phase) * 18) %
            h +
            h) %
          h;
        const dist = Math.hypot(px - mouseX, py - mouseY);
        const proximity = Math.max(0, 1 - dist / 240) * smoothActive;
        const alpha = 0.09 + proximity * 0.34;
        ctx.beginPath();
        ctx.arc(px, py, m.size + proximity * 0.7, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(236, 242, 255, ${alpha})`;
        ctx.fill();
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    rafId = window.requestAnimationFrame(draw);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [viewportRef]);

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0"
      />
      {/* Ultra-subtle optical film grain so deep gradients stay velvety smooth */}
      <div aria-hidden="true" className="halo-film-grain pointer-events-none fixed inset-0 z-[1]" />
    </>
  );
}
