import {
  computeHaloClickScale,
  drawHaloClickRipple,
  drawHaloCursorPointer,
  drawHaloStatusLabel,
  HALO_CLICK_PRESS_DURATION,
  HALO_CURSOR_SCALE,
  HALO_MAX_TILT_DEG,
  HALO_SPRING_OMEGA,
} from "@/lib/halo-cursor";
import {
  drawFocusFrameCanvas,
  getLogoAnchor,
  pickAutoFrameCandidate,
  sampleDomAnchoredCurve,
} from "./geometry";
import type { FrameBox, HaloCursorFrameDetail, ScrollCursorState } from "./types";

export function createScrollCursorState(initialScrollTop: number): ScrollCursorState {
  const initHome = getLogoAnchor();
  return {
    curX: initHome.x,
    curY: initHome.y,
    velX: 0,
    velY: 0,
    targetX: initHome.x,
    targetY: initHome.y,
    curScale: initHome.dockedScale,
    scaleVel: 0,
    tiltDeg: 0,
    detached: false,
    airborne: false,
    labelAlpha: 0,
    statusLabel: "",
    clickStartTime: 0,
    lastStopId: "top",
    overrideUntil: 0,
    escPausedUntil: 0,
    realMouseX: -999,
    realMouseY: -999,
    prevScrollTop: initialScrollTop,
    scrollIdleFor: 0,
    lastAutoFramedId: "",
    lastAutoFramedScroll: -9999,
    activeAssist: null,
    activeFrame: null,
    hoveredFrameEl: null,
    hoverFrameTimer: null,
    ripples: [],
  };
}

export function setAnchorHidden(el: HTMLElement | null, hidden: boolean) {
  if (!el) return;
  const desired = hidden ? "0" : "1";
  if (el.style.opacity !== desired) {
    el.style.opacity = desired;
  }
}

export function triggerCursorClick(
  state: ScrollCursorState,
  nowSec: number,
  x = state.curX,
  y = state.curY,
  subtle = false,
) {
  if (!subtle) state.clickStartTime = nowSec;
  state.ripples.push({ startTime: nowSec, x, y, subtle });
  if (state.ripples.length > 6) state.ripples.shift();
}

export function ensureCursorAirborne(state: ScrollCursorState) {
  const home = getLogoAnchor();
  state.detached = true;
  if (!state.airborne) {
    state.curX = home.x;
    state.curY = home.y;
    state.curScale = home.dockedScale;
    state.scaleVel = 0;
    state.tiltDeg = 0;
    state.airborne = true;
  }
}

export function startCursorFocusFrame(
  state: ScrollCursorState,
  detail: HaloCursorFrameDetail,
  nowSec: number,
  isEn: boolean,
  fromHover = false,
) {
  if (!detail.el || !detail.el.isConnected) return;
  const r = detail.el.getBoundingClientRect();
  if (r.width < 24 || r.height < 18) return;
  ensureCursorAirborne(state);
  state.activeFrame = {
    el: detail.el,
    id: detail.id || detail.el.dataset.haloFrame || "frame",
    label:
      detail.label ||
      (isEn ? detail.el.dataset.haloFrameLabelEn : detail.el.dataset.haloFrameLabelZh) ||
      "",
    pad: detail.pad ?? Number(detail.el.dataset.haloFramePad || 10),
    radius: detail.radius ?? Number(detail.el.dataset.haloFrameRadius || 16),
    holdSec: detail.holdSec ?? 3.1,
    spotlight: detail.spotlight ?? true,
    phase: "approach",
    phaseStart: nowSec,
    alpha: 0,
    lockPulseAt: 0,
    fromHover,
  };
}

export function stepScrollCursorFrame(params: {
  state: ScrollCursorState;
  ctx: CanvasRenderingContext2D;
  now: number;
  dt: number;
  scrollTop: number;
  maxScroll: number;
  viewW: number;
  viewH: number;
  dpr: number;
  isEn: boolean;
}) {
  const { state, ctx, now, dt, scrollTop, maxScroll, viewW, viewH, dpr, isEn } = params;
  const scrollDelta = Math.abs(scrollTop - state.prevScrollTop);
  state.prevScrollTop = scrollTop;

  if (scrollDelta > 1.5) {
    state.scrollIdleFor = 0;
  } else {
    state.scrollIdleFor += dt;
  }

  if (Math.abs(scrollTop - state.lastAutoFramedScroll) > 260) {
    state.lastAutoFramedId = "";
  }

  const home = getLogoAnchor();
  const flyingScale = HALO_CURSOR_SCALE;
  let springOmega = state.detached ? HALO_SPRING_OMEGA : 16.0;
  let directDrag = false;
  let frameBox: FrameBox | null = null;

  // Priority 1: Hover-to-click tab assist
  if (state.activeAssist) {
    if (!state.activeAssist.el.isConnected) {
      state.activeAssist = null;
    } else {
      const r = state.activeAssist.el.getBoundingClientRect();
      state.targetX = r.left + r.width * 0.52;
      state.targetY = r.top + r.height * 0.55;
      springOmega = 25.0;
      state.statusLabel = state.activeAssist.clicked
        ? isEn
          ? "Clicked"
          : "已点击"
        : isEn
          ? "Clicking..."
          : "点击中...";

      if (!state.activeAssist.clicked) {
        const dist = Math.hypot(state.curX - state.targetX, state.curY - state.targetY);
        if (dist < 7 || now - state.activeAssist.startTime >= 0.24) {
          state.activeAssist.clicked = true;
          state.activeAssist.clickedAt = now;
          triggerCursorClick(state, now, state.targetX, state.targetY, false);
          const cb = state.activeAssist.onClick;
          state.activeAssist.onClick = undefined;
          cb?.();
        }
      } else if (now - state.activeAssist.clickedAt >= 0.42) {
        state.activeAssist = null;
      }
    }
  }

  // Priority 2: Spotlight Focus Frame (only when no active unclicked tab assist)
  if (!state.activeAssist && state.activeFrame) {
    if (!state.activeFrame.el.isConnected) {
      state.activeFrame = null;
    } else {
      const af = state.activeFrame;
      const r = af.el.getBoundingClientRect();
      const offscreen = r.bottom < 30 || r.top > viewH - 30;
      if (offscreen && af.phase !== "fading") {
        af.phase = "fading";
        af.phaseStart = now;
      }

      const x0 = Math.max(10, r.left - af.pad);
      const y0 = Math.max(72, r.top - af.pad);
      const x1 = Math.min(viewW - 10, r.right + af.pad);
      const y1 = Math.min(viewH - 12, r.bottom + af.pad);

      if (af.phase === "approach") {
        state.targetX = x0;
        state.targetY = y0;
        springOmega = 21.5;
        af.alpha = Math.min(0.45, af.alpha + dt * 3.5);
        if (now > state.escPausedUntil) {
          state.statusLabel = isEn ? "Moving..." : "移动中...";
        }
        const dist = Math.hypot(state.curX - x0, state.curY - y0);
        if (dist < 9 || now - af.phaseStart >= 0.28) {
          af.phase = "drawing";
          af.phaseStart = now;
          triggerCursorClick(state, now, x0, y0, true);
        }
      } else if (af.phase === "drawing") {
        const drawDur = 0.56;
        const rawT = Math.max(0, Math.min(1, (now - af.phaseStart) / drawDur));
        const ease = 1 - Math.pow(1 - rawT, 3);
        const bow = Math.sin(rawT * Math.PI) * 10;
        const dragX = x0 + (x1 - x0) * ease + bow * 0.4;
        const dragY = y0 + (y1 - y0) * ease - bow * 0.35;

        directDrag = true;
        const prevX = state.curX;
        const prevY = state.curY;
        state.curX = dragX;
        state.curY = dragY;
        state.velX = (state.curX - prevX) / dt;
        state.velY = (state.curY - prevY) / dt;
        state.targetX = dragX;
        state.targetY = dragY;

        af.alpha = Math.min(1, 0.45 + rawT * 0.55);
        frameBox = {
          x0,
          y0,
          x1: Math.max(x0 + 8, Math.min(x1, dragX)),
          y1: Math.max(y0 + 8, Math.min(y1, dragY)),
          drawProgress: ease,
        };
        if (now > state.escPausedUntil) {
          state.statusLabel = isEn ? "Selecting..." : "框选中...";
        }
        if (rawT >= 1) {
          af.phase = "holding";
          af.phaseStart = now;
          af.lockPulseAt = now;
          triggerCursorClick(state, now, x1, y1, false);
        }
      } else if (af.phase === "holding") {
        af.alpha = 1;
        frameBox = { x0, y0, x1, y1, drawProgress: 1 };
        state.targetX = Math.min(viewW - 44, x1 + 2);
        state.targetY = Math.min(viewH - 44, y1 + 2);
        springOmega = 18.0;
        if (now > state.escPausedUntil) {
          state.statusLabel = isEn ? "Selected" : "已框选";
        }
        const holdElapsed = now - af.phaseStart;
        const isHoveringThis = af.fromHover && state.hoveredFrameEl === af.el;
        if (!isHoveringThis && holdElapsed >= af.holdSec) {
          af.phase = "fading";
          af.phaseStart = now;
        }
      } else if (af.phase === "fading") {
        const fadeElapsed = now - af.phaseStart;
        const fadeDur = 0.4;
        af.alpha = Math.max(0, 1 - fadeElapsed / fadeDur);
        frameBox = { x0, y0, x1, y1, drawProgress: 1 };
        if (fadeElapsed >= fadeDur) {
          state.activeFrame = null;
          frameBox = null;
        }
      }
    }
  }

  // Priority 3: Normal DOM-anchored scroll tour & docking
  if (!state.activeAssist && (!state.activeFrame || state.activeFrame.phase === "fading")) {
    if (scrollTop < 18 && !state.activeFrame) {
      state.targetX = home.x;
      state.targetY = home.y;
      if (state.detached) {
        state.detached = false;
        state.statusLabel = "";
        state.lastStopId = "top";
      }
    } else if (scrollTop >= 18) {
      if (!state.detached) {
        state.detached = true;
        if (!state.airborne) {
          state.curX = home.x;
          state.curY = home.y;
          state.curScale = home.dockedScale;
          state.scaleVel = 0;
          state.tiltDeg = 0;
          state.velX = 220;
          state.velY = 130;
        }
        state.airborne = true;
      }

      if (now >= state.overrideUntil) {
        const sample = sampleDomAnchoredCurve(scrollTop, maxScroll, viewW, viewH, isEn);
        let tx = sample.x;
        let ty = sample.y;

        const mdx = tx - state.realMouseX;
        const mdy = ty - state.realMouseY;
        const mdist = Math.hypot(mdx, mdy);
        if (mdist > 1 && mdist < 76) {
          const push = (76 - mdist) * 0.36;
          tx += (mdx / mdist) * push;
          ty += (mdy / mdist) * push;
        }

        state.targetX = Math.max(44, Math.min(viewW - 48, tx));
        state.targetY = Math.max(82, Math.min(viewH - 72, ty));

        if (now > state.escPausedUntil) {
          state.statusLabel =
            state.scrollIdleFor < 0.25
              ? isEn
                ? "Scrolling..."
                : "滚动中..."
              : sample.label || (isEn ? "Thinking..." : "思考中...");
        }
        if (state.lastStopId !== sample.id) {
          state.lastStopId = sample.id;
          triggerCursorClick(state, now, state.targetX, state.targetY, true);
        }

        if (
          !state.activeFrame &&
          state.scrollIdleFor >= 0.24 &&
          scrollTop > 120 &&
          now > state.escPausedUntil
        ) {
          const best = pickAutoFrameCandidate(viewH);
          if (best) {
            const fid = best.el.dataset.haloFrame || "auto";
            if (fid !== state.lastAutoFramedId && best.score < viewH * 0.28) {
              state.lastAutoFramedId = fid;
              state.lastAutoFramedScroll = scrollTop;
              startCursorFocusFrame(state, { el: best.el, id: fid, holdSec: 2.9 }, now, isEn, false);
            }
          }
        }
      }
    }
  }

  // 1. Critically-damped 2D position spring (skipped during direct 1:1 drag drawing)
  if (!directDrag) {
    const dx = state.targetX - state.curX;
    const dy = state.targetY - state.curY;
    state.velX += (springOmega * springOmega * dx - 2.0 * springOmega * state.velX) * dt;
    state.velY += (springOmega * springOmega * dy - 2.0 * springOmega * state.velY) * dt;
    state.curX += state.velX * dt;
    state.curY += state.velY * dt;
  }

  // 2. Smooth spring scale morph between exact 1:1 docked logo scale and flying cursor scale
  const desiredScale = state.detached ? flyingScale : home.dockedScale;
  const scaleOmega = state.detached ? 12.0 : 15.0;
  state.scaleVel +=
    (scaleOmega * scaleOmega * (desiredScale - state.curScale) -
      2.0 * scaleOmega * state.scaleVel) *
    dt;
  state.curScale += state.scaleVel * dt;

  // 3. Velocity-driven banking matching halo_cursor.m (±6.5 deg)
  const distHome = Math.hypot(state.curX - home.x, state.curY - home.y);
  const bankFactor = state.detached ? 1.0 : Math.min(1, distHome / 90);
  const targetTilt =
    Math.max(-HALO_MAX_TILT_DEG, Math.min(HALO_MAX_TILT_DEG, state.velX * 0.0045)) * bankFactor;
  state.tiltDeg += (targetTilt - state.tiltDeg) * Math.min(1, dt * 16.0);

  // 4. Tactile click press-rebound (0.24s) matching halo_cursor.m
  let clickScale = 1.0;
  if (state.clickStartTime > 0) {
    const elapsed = now - state.clickStartTime;
    if (elapsed < HALO_CLICK_PRESS_DURATION) {
      clickScale = computeHaloClickScale(elapsed);
    } else {
      state.clickStartTime = 0;
    }
  }

  // 5. Magnetic docking completion
  const speed = Math.hypot(state.velX, state.velY);
  if (
    !state.detached &&
    state.airborne &&
    distHome < 1.35 &&
    speed < 18 &&
    Math.abs(state.curScale - home.dockedScale) < 0.28
  ) {
    state.airborne = false;
    state.curX = home.x;
    state.curY = home.y;
    state.curScale = home.dockedScale;
    state.velX = 0;
    state.velY = 0;
    state.scaleVel = 0;
    state.tiltDeg = 0;
    triggerCursorClick(state, now, home.x + 5, home.y + 5, true);
  }

  setAnchorHidden(home.el, state.airborne);

  const desiredLabelAlpha = state.detached && state.statusLabel ? 1.0 : 0.0;
  state.labelAlpha += (desiredLabelAlpha - state.labelAlpha) * Math.min(1, dt * 9.0);

  // Render canvas
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewW, viewH);

  if (state.activeFrame && frameBox) {
    drawFocusFrameCanvas(
      ctx,
      state.activeFrame,
      frameBox.x0,
      frameBox.y0,
      frameBox.x1,
      frameBox.y1,
    );
  }

  if (state.airborne || state.ripples.length > 0) {
    for (let i = state.ripples.length - 1; i >= 0; i -= 1) {
      const r = state.ripples[i]!;
      const alive = drawHaloClickRipple(ctx, r.x, r.y, now - r.startTime, {
        polarity: "light",
        subtle: r.subtle,
      });
      if (!alive) {
        state.ripples.splice(i, 1);
      }
    }

    if (state.airborne) {
      const dragPress = state.activeFrame && state.activeFrame.phase === "drawing" ? 0.94 : 1.0;
      const s = Math.max(0.5, state.curScale * clickScale * dragPress);
      const flightBlend = state.detached ? 1.0 : Math.min(1, distHome / 56);

      drawHaloCursorPointer(ctx, state.curX, state.curY, s, state.tiltDeg, {
        borderAlpha: 0.9 * flightBlend,
      });

      if (state.statusLabel && state.labelAlpha > 0.02) {
        drawHaloStatusLabel(ctx, state.statusLabel, state.curX, state.curY, s, now, {
          alpha: state.labelAlpha,
          maxWidth: viewW,
          maxHeight: viewH,
          polarity: "light",
          margin: 20,
        });
      }
    }
  }
}
