"use client";

import { useEffect, useRef } from "react";
import { usePageScroll } from "./scroll";

interface ClickEcho {
  x: number;
  y: number;
  startTime: number;
}

/**
 * Unified Monochrome Optical Halo Atmosphere:
 * Designed exclusively around Halo's pure-white pointer & concentric ripple DNA.
 * - Pure obsidian canvas (#06070a) with zero distracting blue sci-fi CGI or gridlines
 * - Living monochrome Halo eclipse ring in the Hero with liquid orbital rim-light sweep
 *   and whisper-thin concentric echo rings matching halo_cursor.m
 * - Smoothly morphs on scroll into subtle architectural silver arcs behind every section,
 *   then reconverges into a calm closing Halo eclipse
 * - Responds softly to real mouse movement (feathered lunar spotlight) and clicks (subtle ripple)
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

    let targetMouseX = w * 0.5;
    let targetMouseY = h * 0.42;
    let mouseX = targetMouseX;
    let mouseY = targetMouseY;
    let mouseActive = 0;
    let smoothActive = 0;
    let smoothProgress = 0;

    const echoes: ClickEcho[] = [];

    const onPointerMove = (e: PointerEvent) => {
      targetMouseX = e.clientX;
      targetMouseY = e.clientY;
      mouseActive = 1;
    };

    const onPointerLeave = () => {
      mouseActive = 0;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (reducedMotion) return;
      echoes.push({
        x: e.clientX,
        y: e.clientY,
        startTime: performance.now() / 1000,
      });
      if (echoes.length > 4) echoes.shift();
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });

    let rafId = 0;

    const draw = (nowMs: number) => {
      const nowSec = nowMs * 0.001;
      const time = reducedMotion ? 0 : nowSec;

      const vp = viewportRef.current;
      const scrollTop = vp ? vp.scrollTop : window.scrollY;
      const maxScroll = vp ? Math.max(1, vp.scrollHeight - vp.clientHeight) : 1;
      const rawProgress = Math.max(0, Math.min(1, scrollTop / maxScroll));

      smoothProgress += (rawProgress - smoothProgress) * (reducedMotion ? 1 : 0.08);
      mouseX += (targetMouseX - mouseX) * (reducedMotion ? 1 : 0.06);
      mouseY += (targetMouseY - mouseY) * (reducedMotion ? 1 : 0.06);
      smoothActive += (mouseActive - smoothActive) * 0.05;

      const nx = mouseX / Math.max(1, w) - 0.5;
      const ny = mouseY / Math.max(1, h) - 0.5;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // 1. Pure deep monochrome obsidian canvas (zero harsh color tint)
      const baseGrad = ctx.createLinearGradient(0, 0, 0, h);
      baseGrad.addColorStop(0, "#06070a");
      baseGrad.addColorStop(0.5, "#050608");
      baseGrad.addColorStop(1, "#06070a");
      ctx.fillStyle = baseGrad;
      ctx.fillRect(0, 0, w, h);

      // Presence weights across scroll narrative
      const heroPresence = Math.max(0, 1 - smoothProgress * 4.5);
      const closingPresence = Math.max(0, Math.min(1, (smoothProgress - 0.78) / 0.2));
      const midPresence = Math.max(0, 1 - Math.max(heroPresence, closingPresence * 0.9));

      const minDim = Math.min(w, h);
      const baseR = Math.max(190, Math.min(390, minDim * 0.39));
      const radius =
        baseR * (1 + midPresence * 0.62 - closingPresence * 0.08) +
        Math.sin(time * 0.52) * (reducedMotion ? 0 : 5);

      // Center choreography:
      // Hero -> poised right-of-center below headline for asymmetric editorial balance
      // Mid-sections -> broad, calm drifting arc illuminating frosted glass softly
      // Closing -> centered serene Halo eclipse behind final CTA
      const heroCx = w * (w < 640 ? 0.52 : 0.58) - nx * 22;
      const heroCy = h * (w < 640 ? 0.44 : 0.48) - ny * 16;

      const midCx = w * (0.5 + Math.sin(smoothProgress * Math.PI * 2.0) * 0.2) - nx * 18;
      const midCy = h * (0.48 + Math.cos(smoothProgress * Math.PI * 2.2) * 0.09) - ny * 14;

      const closeCx = w * 0.5 - nx * 14;
      const closeCy = h * 0.44 - ny * 10;

      const midWeight = (1 - heroPresence) * (1 - closingPresence);
      const cx = heroCx * heroPresence + midCx * midWeight + closeCx * closingPresence;
      const cy = heroCy * heroPresence + midCy * midWeight + closeCy * closingPresence;

      // 2. Soft monochrome volumetric corona bloom
      const bloomAlpha = 0.095 * heroPresence + 0.042 * midPresence + 0.08 * closingPresence;
      const corona = ctx.createRadialGradient(cx, cy, radius * 0.58, cx, cy, radius * 1.62);
      corona.addColorStop(0, "rgba(255, 255, 255, 0)");
      corona.addColorStop(0.56, `rgba(238, 240, 245, ${bloomAlpha * 0.65})`);
      corona.addColorStop(0.68, `rgba(255, 255, 255, ${bloomAlpha})`);
      corona.addColorStop(0.84, `rgba(220, 224, 232, ${bloomAlpha * 0.3})`);
      corona.addColorStop(1, "rgba(255, 255, 255, 0)");

      ctx.fillStyle = corona;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.62, 0, Math.PI * 2);
      ctx.fill();

      // 3. Sculpted obsidian eclipse core (deepens contrast on the Halo rim)
      const coreStrength = Math.max(heroPresence, closingPresence * 0.85);
      if (coreStrength > 0.02) {
        const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 0.995);
        coreGrad.addColorStop(0, `rgba(5, 6, 8, ${0.9 * coreStrength})`);
        coreGrad.addColorStop(0.85, `rgba(5, 6, 8, ${0.76 * coreStrength})`);
        coreGrad.addColorStop(1, "rgba(5, 6, 8, 0)");
        ctx.fillStyle = coreGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.995, 0, Math.PI * 2);
        ctx.fill();
      }

      // 4. Precision concentric Halo optical rings (monochrome platinum-white)
      const ringVis = 1.0 * heroPresence + 0.34 * midPresence + 0.82 * closingPresence;

      // Subtle outer echo ring
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.24, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.042 * ringVis})`;
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.restore();

      // Orbital directional rim-light gradient
      const sweepAngle = time * 0.24 - Math.PI * 0.26 + nx * 0.4;
      const rimGrad = ctx.createLinearGradient(
        cx + Math.cos(sweepAngle) * radius,
        cy + Math.sin(sweepAngle) * radius,
        cx - Math.cos(sweepAngle) * radius,
        cy - Math.sin(sweepAngle) * radius,
      );
      rimGrad.addColorStop(0, `rgba(255, 255, 255, ${0.56 * ringVis})`);
      rimGrad.addColorStop(0.3, `rgba(235, 237, 242, ${0.18 * ringVis})`);
      rimGrad.addColorStop(0.66, `rgba(255, 255, 255, ${0.03 * ringVis})`);
      rimGrad.addColorStop(1, `rgba(255, 255, 255, ${0.15 * ringVis})`);

      // Diffused Halo rim aura
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = 4.5;
      ctx.shadowColor = `rgba(255, 255, 255, ${0.36 * ringVis})`;
      ctx.shadowBlur = 22;
      ctx.stroke();
      ctx.restore();

      // Razor-crisp optical hairline
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.restore();

      // Gliding specular crescent arc along the Halo rim
      const arcSpan = Math.PI * 0.38;
      const gx = cx + Math.cos(sweepAngle) * radius;
      const gy = cy + Math.sin(sweepAngle) * radius;
      const glintGrad = ctx.createRadialGradient(gx, gy, 0, gx, gy, radius * 0.62);
      glintGrad.addColorStop(0, `rgba(255, 255, 255, ${0.78 * ringVis})`);
      glintGrad.addColorStop(0.35, `rgba(242, 244, 248, ${0.24 * ringVis})`);
      glintGrad.addColorStop(1, "rgba(255, 255, 255, 0)");

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, sweepAngle - arcSpan * 0.5, sweepAngle + arcSpan * 0.5);
      ctx.strokeStyle = glintGrad;
      ctx.lineWidth = 2.0;
      ctx.lineCap = "round";
      ctx.stroke();
      ctx.restore();

      // Delicate inner echo ring
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 0.78, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.032 * ringVis})`;
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.restore();

      // 5. Cursor-reactive feathered lunar spotlight
      if (smoothActive > 0.01) {
        const mr = Math.min(w, h) * 0.38;
        const gm = ctx.createRadialGradient(mouseX, mouseY, 0, mouseX, mouseY, mr);
        gm.addColorStop(0, `rgba(255, 255, 255, ${0.052 * smoothActive})`);
        gm.addColorStop(0.45, `rgba(235, 237, 242, ${0.018 * smoothActive})`);
        gm.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = gm;
        ctx.beginPath();
        ctx.arc(mouseX, mouseY, mr, 0, Math.PI * 2);
        ctx.fill();
      }

      // 6. Subtle concentric click ripple echoes matching halo_cursor.m
      for (let i = echoes.length - 1; i >= 0; i -= 1) {
        const echo = echoes[i]!;
        const elapsed = nowSec - echo.startTime;
        if (elapsed >= 0.68) {
          echoes.splice(i, 1);
          continue;
        }
        const p = Math.max(0, elapsed / 0.68);
        const ease = 1 - Math.pow(1 - p, 3);
        const fade = Math.pow(1 - p, 1.5);

        ctx.save();
        ctx.beginPath();
        ctx.arc(echo.x, echo.y, 8 + 84 * ease, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 255, 255, ${0.18 * fade})`;
        ctx.lineWidth = Math.max(0.6, 1.4 - 0.8 * ease);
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
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [viewportRef]);

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 select-none"
      />
      <div aria-hidden="true" className="halo-film-grain pointer-events-none fixed inset-0 z-[1]" />
    </>
  );
}
