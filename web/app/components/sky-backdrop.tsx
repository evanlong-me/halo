"use client";

import { useEffect, useRef } from "react";
import { usePageScroll } from "./page-scroll";

const PLACEHOLDER_GRADIENTS: Record<"hero" | "clouds" | "meadow", string> = {
  hero: "linear-gradient(180deg, #0b4a96 0%, #1b6dc4 38%, #5aa0dc 58%, #6c9a5e 74%, #2f5b35 100%)",
  clouds: "linear-gradient(180deg, #1b5ca8 0%, #4b8fd1 52%, #9dc7e8 100%)",
  meadow: "linear-gradient(180deg, #e7f0e9 0%, #bfd8c3 45%, #7ba477 82%, #4c744b 100%)",
};

/**
 * Living sunlit sky & wildflower meadow backdrop:
 * - Responsive AVIF / WebP / ISO 21496-1 Display P3 HDR JPEG <picture> delivery
 * - Instant color-matched atmospheric placeholder gradient (zero blank white flash)
 * - Unified single GPU transform layer combining continuous breeze/cloud drift,
 *   gentle mouse sway, and scroll optical parallax (zero double-nested transform layers)
 * - Seamless cubic S-curve section edge dissolve without full-viewport HDR mask tiling on Hero
 */
export function SkyBackdrop({
  src,
  srcSet,
  avifSrcSet,
  hdrSrc,
  hdrSrcSet,
  sizes = "100vw",
  placeholderTone = "meadow",
  objectPosition = "center",
  driftVariant = "a",
  parallax = 20,
  edgeFade = "none",
  blurClass = "",
  opacityClass = "opacity-100",
  priority = false,
}: {
  src: string;
  srcSet?: string;
  avifSrcSet?: string;
  hdrSrc?: string;
  hdrSrcSet?: string;
  sizes?: string;
  placeholderTone?: "hero" | "clouds" | "meadow";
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

    const periodSec = driftVariant === "a" ? 28 : 32;

    const onPointerMove = (e: PointerEvent) => {
      const nx = e.clientX / Math.max(1, window.innerWidth) - 0.5;
      const ny = e.clientY / Math.max(1, window.innerHeight) - 0.5;
      targetMx = -nx * 14;
      targetMy = -ny * 8;
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });

    let rafId = 0;
    const tick = (nowMs: number) => {
      const rect = wrap.getBoundingClientRect();
      const vh = window.innerHeight || 900;
      if (rect.bottom > -200 && rect.top < vh + 200) {
        const centerOffset = (rect.top + rect.height * 0.5 - vh * 0.5) / vh;
        const targetPy = Math.max(-1, Math.min(1, centerOffset)) * parallax;

        curMx += (targetMx - curMx) * 0.05;
        curMy += (targetMy - curMy) * 0.05;
        curPy += (targetPy - curPy) * 0.08;

        // Smooth continuous breeze/cloud drift (runs even with zero mouse movement)
        const phase = (nowMs * 0.001) / periodSec;
        const wave = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
        const driftScale = 1.025 + wave * 0.03;
        const driftX =
          driftVariant === "a"
            ? -0.008 * wave * rect.width
            : (-0.004 + wave * 0.011) * rect.width;
        const driftY =
          driftVariant === "a"
            ? -0.004 * wave * rect.height
            : (0.002 - wave * 0.006) * rect.height;

        const tx = curMx + driftX;
        const ty = curMy + curPy + driftY;

        layer.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${driftScale.toFixed(4)})`;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, [driftVariant, parallax, viewportRef]);

  const posCls =
    objectPosition === "bottom"
      ? "object-bottom"
      : objectPosition === "top"
        ? "object-top"
        : "object-center";

  const mobileDriftCls =
    driftVariant === "a" ? "halo-sky-drift-mobile-a" : "halo-sky-drift-mobile-b";

  return (
    <div
      ref={wrapRef}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden select-none ${
        edgeFade === "both" ? "halo-backdrop-fade-both" : ""
      }`}
      style={{ background: PLACEHOLDER_GRADIENTS[placeholderTone] }}
    >
      <div
        ref={layerRef}
        className={`absolute -inset-12 will-change-transform [backface-visibility:hidden] ${mobileDriftCls}`}
      >
        <picture className="block h-full w-full">
          {hdrSrcSet || hdrSrc ? (
            <source
              srcSet={hdrSrcSet ?? hdrSrc}
              sizes={sizes}
              type="image/jpeg"
              media="(dynamic-range: high)"
            />
          ) : null}
          {avifSrcSet ? (
            <source srcSet={avifSrcSet} sizes={sizes} type="image/avif" />
          ) : null}
          {srcSet ? (
            <source srcSet={srcSet} sizes={sizes} type="image/webp" />
          ) : null}
          <img
            src={src}
            srcSet={srcSet}
            sizes={sizes}
            alt=""
            loading={priority ? "eager" : "lazy"}
            decoding={priority ? "sync" : "async"}
            fetchPriority={priority ? "high" : "low"}
            className={`halo-hdr-backdrop h-full w-full object-cover ${posCls} ${opacityClass} ${blurClass}`}
          />
        </picture>
      </div>

      {edgeFade === "bottom" ? (
        <div
          aria-hidden="true"
          className="halo-edge-feather-bottom pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-[30%]"
        />
      ) : null}
    </div>
  );
}
