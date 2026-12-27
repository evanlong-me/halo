import {
  computeHaloClickScale,
  drawHaloClickRipple,
  drawHaloCursorPointer,
  drawHaloHandDrawnCircle,
  drawHaloStatusLabel,
  HALO_CIRCLE_DRAW_DURATION,
  HALO_CURSOR_SCALE,
  HALO_MAX_TILT_DEG,
  HALO_SPRING_OMEGA,
  haloHandDrawnPoint,
} from "@/lib/halo-cursor";
import type { CircleGuideRequest, CursorGoal, StageEngineState } from "./types";

export function createStageEngineState(w: number, h: number): StageEngineState {
  return {
    curX: w * 0.26,
    curY: h * 0.36,
    velX: 0,
    velY: 0,
    tiltDeg: 0,
    flightScale: 1.0,
    lastClickSeen: 0,
    lastCircleSeq: 0,
    circleState: null,
    ripples: [],
  };
}

export function stepModesStageCanvas(params: {
  state: StageEngineState;
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  dpr: number;
  now: number;
  dt: number;
  circleMode: boolean;
  reducedMotion: boolean;
  circleRequest: CircleGuideRequest | null;
  goal: CursorGoal;
}) {
  const {
    state,
    ctx,
    w,
    h,
    dpr,
    now,
    dt,
    circleMode,
    reducedMotion,
    circleRequest,
    goal,
  } = params;

  let showLabel = !circleMode;

  if (circleMode) {
    if (circleRequest && circleRequest.seq !== state.lastCircleSeq) {
      state.lastCircleSeq = circleRequest.seq;
      const penStart = haloHandDrawnPoint(
        circleRequest.cx,
        circleRequest.cy,
        circleRequest.rx,
        circleRequest.ry,
        0,
      );
      const dist = Math.hypot(penStart.x - state.curX, penStart.y - state.curY);
      const arcH = Math.min(dist * 0.16, 48.0);
      state.circleState = {
        targetId: circleRequest.targetId,
        phase: reducedMotion ? "hold" : "swoop",
        phaseStart: now,
        cx: circleRequest.cx,
        cy: circleRequest.cy,
        rx: circleRequest.rx,
        ry: circleRequest.ry,
        hintLabel: circleRequest.hintLabel,
        swoopStart: { x: state.curX, y: state.curY },
        swoopCtrl: {
          x: (state.curX + penStart.x) * 0.5,
          y: (state.curY + penStart.y) * 0.5 - arcH,
        },
        swoopEnd: penStart,
        swoopDur: Math.min(Math.max(dist / 1200.0, 0.24), 0.52),
        drawProgress: reducedMotion ? 1.0 : 0.0,
        hintAlpha: reducedMotion ? 1.0 : 0.0,
        hintOffsetY: reducedMotion ? 0.0 : 4.0,
      };
      state.velX = 0;
      state.velY = 0;
      if (reducedMotion) {
        state.curX = circleRequest.cx + circleRequest.rx * 0.78 + 8;
        state.curY = circleRequest.cy + circleRequest.ry * 0.78 + 8;
      }
    }

    const cs = state.circleState;
    if (cs) {
      if (cs.phase === "swoop") {
        const lin = Math.min(
          1,
          Math.max(0, (now - cs.phaseStart) / Math.max(0.1, cs.swoopDur)),
        );
        const t = lin * lin * (3.0 - 2.0 * lin);
        const omt = 1.0 - t;
        state.curX =
          omt * omt * cs.swoopStart.x +
          2.0 * omt * t * cs.swoopCtrl.x +
          t * t * cs.swoopEnd.x;
        state.curY =
          omt * omt * cs.swoopStart.y +
          2.0 * omt * t * cs.swoopCtrl.y +
          t * t * cs.swoopEnd.y;
        const tanX =
          2.0 * omt * (cs.swoopCtrl.x - cs.swoopStart.x) +
          2.0 * t * (cs.swoopEnd.x - cs.swoopCtrl.x);
        state.tiltDeg = Math.max(-8.0, Math.min(8.0, tanX * 0.014));
        state.flightScale = 1.0 + Math.sin(lin * Math.PI) * 0.09;

        if (lin >= 1) {
          cs.phase = "draw";
          cs.phaseStart = now;
          cs.drawProgress = 0.01;
          state.flightScale = 1.0;
        }
      } else if (cs.phase === "draw") {
        const lin = Math.min(
          1,
          Math.max(0, (now - cs.phaseStart) / HALO_CIRCLE_DRAW_DURATION),
        );
        const eased =
          lin < 0.5 ? 2.0 * lin * lin : 1.0 - Math.pow(-2.0 * lin + 2.0, 2.0) * 0.5;
        const tip = haloHandDrawnPoint(cs.cx, cs.cy, cs.rx, cs.ry, eased);
        state.curX = tip.x;
        state.curY = tip.y;
        cs.drawProgress = eased;
        const hintFade = eased > 0.65 ? Math.min(1, (eased - 0.65) / 0.35) : 0;
        cs.hintAlpha = hintFade * hintFade * (3.0 - 2.0 * hintFade);
        cs.hintOffsetY = (1.0 - cs.hintAlpha) * 4.0;
        state.tiltDeg = Math.sin(lin * Math.PI * 2.0) * 5.0;
        state.flightScale = 1.0;

        if (lin >= 1) {
          cs.phase = "hold";
          cs.phaseStart = now;
          cs.drawProgress = 1.0;
          cs.hintAlpha = 1.0;
          cs.hintOffsetY = 0.0;
          state.velX = 0;
          state.velY = 0;
        }
      } else {
        // Park neatly beside rim (matches halo_cursor.m)
        const parkX = Math.min(w - 22, cs.cx + cs.rx * 0.78 + 8.0);
        const parkY = Math.min(h - 22, cs.cy + cs.ry * 0.78 + 8.0);
        const dx = parkX - state.curX;
        const dy = parkY - state.curY;
        state.velX +=
          (HALO_SPRING_OMEGA * HALO_SPRING_OMEGA * dx - 2 * HALO_SPRING_OMEGA * state.velX) * dt;
        state.velY +=
          (HALO_SPRING_OMEGA * HALO_SPRING_OMEGA * dy - 2 * HALO_SPRING_OMEGA * state.velY) * dt;
        state.curX += state.velX * dt;
        state.curY += state.velY * dt;
        const targetTilt = Math.max(
          -HALO_MAX_TILT_DEG,
          Math.min(HALO_MAX_TILT_DEG, state.velX * 0.0045),
        );
        state.tiltDeg += (targetTilt - state.tiltDeg) * Math.min(1, dt * 16.0);
        state.flightScale = 1.0;
      }
    }
  } else {
    state.circleState = null;
    state.flightScale = 1.0;
    if (goal.clickAt > state.lastClickSeen) {
      state.lastClickSeen = goal.clickAt;
      state.ripples.push({ startTime: now, x: goal.x, y: goal.y });
      if (state.ripples.length > 4) state.ripples.shift();
    }

    if (reducedMotion) {
      state.curX = goal.x;
      state.curY = goal.y;
      state.tiltDeg = 0;
    } else {
      const dx = goal.x - state.curX;
      const dy = goal.y - state.curY;
      state.velX +=
        (HALO_SPRING_OMEGA * HALO_SPRING_OMEGA * dx - 2 * HALO_SPRING_OMEGA * state.velX) * dt;
      state.velY +=
        (HALO_SPRING_OMEGA * HALO_SPRING_OMEGA * dy - 2 * HALO_SPRING_OMEGA * state.velY) * dt;
      state.curX += state.velX * dt;
      state.curY += state.velY * dt;
      const targetTilt = Math.max(
        -HALO_MAX_TILT_DEG,
        Math.min(HALO_MAX_TILT_DEG, state.velX * 0.0045),
      );
      state.tiltDeg += (targetTilt - state.tiltDeg) * Math.min(1, dt * 16.0);
    }
    showLabel = Boolean(goal.label);
  }

  const clickScale = circleMode ? 1.0 : computeHaloClickScale(now - state.lastClickSeen);
  const scale = HALO_CURSOR_SCALE * clickScale * state.flightScale;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  if (circleMode && state.circleState && state.circleState.drawProgress > 0.005) {
    drawHaloHandDrawnCircle(ctx, {
      cx: state.circleState.cx,
      cy: state.circleState.cy,
      rx: state.circleState.rx,
      ry: state.circleState.ry,
      drawProgress: state.circleState.drawProgress,
      strokeAlpha: 1.0,
      breathPhase: now * 2.8,
      hintLabel: state.circleState.hintLabel,
      hintAlpha: state.circleState.hintAlpha,
      hintOffsetY: state.circleState.hintOffsetY,
      stageWidth: w,
      stageHeight: h,
    });
  }

  for (let i = state.ripples.length - 1; i >= 0; i -= 1) {
    const r = state.ripples[i]!;
    const alive = drawHaloClickRipple(ctx, r.x, r.y, now - r.startTime, {
      polarity: "dark",
    });
    if (!alive) {
      state.ripples.splice(i, 1);
    }
  }

  drawHaloCursorPointer(ctx, state.curX, state.curY, scale, state.tiltDeg, {
    borderAlpha: 0.9,
  });

  if (showLabel && goal.label) {
    drawHaloStatusLabel(ctx, goal.label, state.curX, state.curY, scale, now, {
      alpha: 1.0,
      maxWidth: w,
      maxHeight: h,
      polarity: "dark",
      margin: 14,
    });
  }
}
