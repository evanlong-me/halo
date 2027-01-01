"use client";

import { useEffect, useRef } from "react";
import { usePageScroll } from "./page-scroll";

/**
 * Living sunlit sky & wildflower meadow backdrop:
 * - Gentle continuous cloud/breeze micro-drift (CSS GPU transform)
 * - Subtle mouse & scroll optical parallax
 * - Soft drifting warm sunlight sheen
 */
export function SkyBackdrop({
  src,
  hdrSrc,
  objectPosition = "center",
  driftVariant = "a",
  parallax = 20,
  edgeFade = "none",
  blurClass = "",
  opacityClass = "opacity-100",
  priority = false,
}: {
  src: string;
  hdrSrc?: string;
  objectPosition?: "center" | "bottom" | "top";
  driftVariant?: "a" | "b";
  parallax?: number;
  edgeFade?: "none" | "bottom" | "both";
  blurClass?: string;
  opacityClass?: string;
  priority?: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const { viewportRef } = usePageScroll();

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 768) return;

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
      targetMx = -nx * 14;
      targetMy = -ny * 8;
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });

    let rafId = 0;
    const tick = () => {
      const rect = wrap.getBoundingClientRect();
      const vh = window.innerHeight || 900;
      if (rect.bottom > -200 && rect.top < vh + 200) {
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
    objectPosition === "bottom"
      ? "object-bottom"
      : objectPosition === "top"
        ? "object-top"
        : "object-center";

  const edgeFadeCls =
    edgeFade === "bottom"
      ? "halo-backdrop-fade-bottom"
      : edgeFade === "both"
        ? "halo-backdrop-fade-both"
        : "";

  return (
    <div
      ref={wrapRef}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden select-none ${edgeFadeCls}`}
    >
      <div ref={layerRef} className="absolute -inset-12 will-change-transform">
        <picture className="block h-full w-full">
          {hdrSrc ? (
            <source srcSet={hdrSrc} type="image/jpeg" media="(dynamic-range: high)" />
          ) : null}
          <img
            src={src}
            alt=""
            loading={priority ? "eager" : "lazy"}
            decoding="async"
            fetchPriority={priority ? "high" : "auto"}
            className={`halo-hdr-backdrop h-full w-full object-cover ${posCls} ${opacityClass} ${blurClass} ${
              driftVariant === "a" ? "halo-sky-drift-a" : "halo-sky-drift-b"
            }`}
          />
        </picture>
      </div>
    </div>
  );
}
