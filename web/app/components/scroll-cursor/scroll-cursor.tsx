"use client";

import { useEffect, useRef } from "react";
import { useI18n } from "../i18n-context";
import { usePageScroll } from "../page-scroll";
import {
  createScrollCursorState,
  ensureCursorAirborne,
  setAnchorHidden,
  startCursorFocusFrame,
  stepScrollCursorFrame,
  triggerCursorClick,
} from "./engine";
import type {
  HaloCursorClickAssistDetail,
  HaloCursorCueDetail,
  HaloCursorFrameDetail,
} from "./types";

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

    const state = createScrollCursorState(
      viewportRef.current ? viewportRef.current.scrollTop : window.scrollY,
    );

    const onPointerMove = (e: PointerEvent) => {
      state.realMouseX = e.clientX;
      state.realMouseY = e.clientY;
    };

    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const target = e.target as HTMLElement | null;
      const frameEl = target?.closest<HTMLElement>("[data-halo-hover-frame='true']") ?? null;
      if (frameEl === state.hoveredFrameEl) return;

      if (state.hoverFrameTimer !== null) {
        window.clearTimeout(state.hoverFrameTimer);
        state.hoverFrameTimer = null;
      }
      state.hoveredFrameEl = frameEl;

      if (!frameEl) return;
      state.hoverFrameTimer = window.setTimeout(() => {
        state.hoverFrameTimer = null;
        if (state.hoveredFrameEl !== frameEl || !frameEl.isConnected) return;
        const nowSec = performance.now() / 1000;
        if (nowSec < state.escPausedUntil) return;
        if (state.activeAssist && !state.activeAssist.clicked) return;
        if (
          state.activeFrame &&
          state.activeFrame.el === frameEl &&
          (state.activeFrame.phase === "drawing" || state.activeFrame.phase === "holding")
        ) {
          state.activeFrame.phaseStart = nowSec;
          return;
        }
        startCursorFocusFrame(
          state,
          { el: frameEl, id: frameEl.dataset.haloFrame || "hover-frame", holdSec: 3.6 },
          nowSec,
          localeRef.current === "en",
          true,
        );
      }, 210);
    };

    const onPointerOut = (e: PointerEvent) => {
      if (!state.hoveredFrameEl) return;
      const related = e.relatedTarget as HTMLElement | null;
      if (related && state.hoveredFrameEl.contains(related)) return;
      if (state.hoverFrameTimer !== null) {
        window.clearTimeout(state.hoverFrameTimer);
        state.hoverFrameTimer = null;
      }
      const leftEl = state.hoveredFrameEl;
      state.hoveredFrameEl = null;
      if (
        state.activeFrame &&
        state.activeFrame.fromHover &&
        state.activeFrame.el === leftEl &&
        state.activeFrame.phase === "holding"
      ) {
        const nowSec = performance.now() / 1000;
        state.activeFrame.holdSec = Math.min(
          state.activeFrame.holdSec,
          nowSec - state.activeFrame.phaseStart + 0.45,
        );
      }
    };

    const onCue = (event: Event) => {
      const detail = (event as CustomEvent<HaloCursorCueDetail>).detail;
      if (!detail) return;
      const nowSec = performance.now() / 1000;
      if (typeof detail.x === "number" && typeof detail.y === "number") {
        ensureCursorAirborne(state);
        state.targetX = detail.x;
        state.targetY = detail.y;
        state.overrideUntil = nowSec + 1.1;
      }
      if (typeof detail.label === "string") {
        state.statusLabel = detail.label;
      }
      if (detail.click && state.airborne) {
        triggerCursorClick(state, nowSec, state.targetX, state.targetY, false);
      }
    };

    const onClickAssist = (event: Event) => {
      const detail = (event as CustomEvent<HaloCursorClickAssistDetail>).detail;
      if (!detail || !detail.el || !detail.el.isConnected) return;
      const nowSec = performance.now() / 1000;
      ensureCursorAirborne(state);
      if (state.activeFrame && state.activeFrame.phase !== "fading") {
        state.activeFrame.phase = "fading";
        state.activeFrame.phaseStart = nowSec;
      }
      state.activeAssist = {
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
      state.statusLabel = state.activeAssist.label;
      state.overrideUntil = nowSec + 0.9;
    };

    const onCancelAssist = (event: Event) => {
      const detail = (event as CustomEvent<{ token?: string }>).detail;
      if (!detail?.token || !state.activeAssist) return;
      if (state.activeAssist.token === detail.token && !state.activeAssist.clicked) {
        state.activeAssist = null;
      }
    };

    const onFocusFrame = (event: Event) => {
      const detail = (event as CustomEvent<HaloCursorFrameDetail>).detail;
      if (!detail?.el) return;
      const nowSec = performance.now() / 1000;
      if (nowSec < state.escPausedUntil) return;
      startCursorFocusFrame(state, detail, nowSec, localeRef.current === "en", false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (state.detached || state.activeFrame || state.activeAssist)) {
        const nowSec = performance.now() / 1000;
        state.escPausedUntil = nowSec + 2.6;
        state.activeAssist = null;
        if (state.activeFrame && state.activeFrame.phase !== "fading") {
          state.activeFrame.phase = "fading";
          state.activeFrame.phaseStart = nowSec;
        }
        state.statusLabel = localeRef.current === "en" ? "Paused" : "已停手";
        triggerCursorClick(state, nowSec);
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
      stepScrollCursorFrame({
        state,
        ctx,
        now,
        dt,
        scrollTop: vp ? vp.scrollTop : window.scrollY,
        maxScroll: vp ? Math.max(1, vp.scrollHeight - vp.clientHeight) : 1,
        viewW,
        viewH,
        dpr,
        isEn: localeRef.current === "en",
      });

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (state.hoverFrameTimer !== null) window.clearTimeout(state.hoverFrameTimer);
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
