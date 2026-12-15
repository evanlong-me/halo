"use client";
/* eslint-disable @next/next/no-img-element */

import { useEffect, useRef } from "react";
import { usePageScroll } from "./scroll";

/**
 * Living micro-motion backdrop for editorial visuals:
 * - Slow continuous Ken Burns breathing drift (CSS transform, 60fps GPU-only)
 * - Gentle mouse-reactive optical parallax (±10px lerped)
 * - Subtle scroll-linked parallax scrubbed against PageScroll
 * - Soft drifting light sheen across glass & horizon surfaces
 */
export function AmbientBackdrop({
  src,
  objectPosition = "center",
  opacityClass = "opacity-90",
  driftVariant = "a",
  parallax = 22,
  blurClass = "",
}: {
  src: string;
  objectPosition?: "center" | "right" | "left";
  opacityClass?: string;
  driftVariant?: "a" | "b";
  parallax?: number;
  blurClass?: string;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const { viewportRef } = usePageScroll();

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const wrap = wrapRef.current;
    const layer = layerRef.current;
    if (!wrap || !layer) return;

    let targetMx = 0;
    let targetMy = 0;
    let curMx = 0;
    let curMy = 0;
    let curPy = 0;

    const onPointerMove = (e: PointerEvent) => {
      const nx = e.clientX / Math.max(1, window.innerWidth) - 0.5;
      const ny = e.clientY / Math.max(1, window.innerHeight) - 0.5;
      targetMx = -nx * 16;
      targetMy = -ny * 10;
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });

    let rafId = 0;
    const tick = () => {
      const rect = wrap.getBoundingClientRect();
      const vh = window.innerHeight || 900;
      const inView = rect.bottom > -200 && rect.top < vh + 200;

      if (inView) {
        const centerOffset = (rect.top + rect.height * 0.5 - vh * 0.5) / vh;
        const targetPy = Math.max(-1, Math.min(1, centerOffset)) * parallax;

        curMx += (targetMx - curMx) * 0.05;
        curMy += (targetMy - curMy) * 0.05;
        curPy += (targetPy - curPy) * 0.08;

        layer.style.transform = `translate3d(${curMx.toFixed(2)}px, ${(curMy + curPy).toFixed(2)}px, 0)`;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, [parallax, viewportRef]);

  const posCls =
    objectPosition === "right"
      ? "object-right"
      : objectPosition === "left"
        ? "object-left"
        : "object-center";

  return (
    <div
      ref={wrapRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
    >
      <div
        ref={layerRef}
        className="absolute -inset-6 will-change-transform"
      >
        <img
          src={src}
          alt=""
          className={`h-full w-full object-cover ${posCls} ${opacityClass} ${blurClass} ${
            driftVariant === "a" ? "halo-bg-drift-a" : "halo-bg-drift-b"
          }`}
        />
      </div>
      {/* Whisper-soft drifting optical light sheen */}
      <div className="halo-light-sweep pointer-events-none absolute inset-0" />
    </div>
  );
}
