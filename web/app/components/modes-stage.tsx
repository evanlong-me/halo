"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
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
import { ActivityIcon, EyeIcon, HaloPointerMark, MicIcon, ShieldIcon } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { SkyBackdrop } from "./sky-backdrop";
import { SmoothTabs } from "./smooth-tabs";

interface SandboxTarget {
  id: string;
  xPct: number;
  yPct: number;
  labelZh: string;
  labelEn: string;
  whisperZh: string;
  whisperEn: string;
  circleHintZh: string;
  circleHintEn: string;
}

const SANDBOX_TARGETS: readonly SandboxTarget[] = [
  {
    id: "tax",
    xPct: 26,
    yPct: 36,
    labelZh: "网页申报纳税",
    labelEn: "Tax portal form",
    whisperZh: "填入申报项...",
    whisperEn: "Filling form...",
    circleHintZh: "点这里核对本月税额",
    circleHintEn: "Click here to verify amount",
  },
  {
    id: "phones",
    xPct: 74,
    yPct: 34,
    labelZh: "桌面云手机窗",
    labelEn: "Desktop phone win",
    whisperZh: "点击手机窗...",
    whisperEn: "Clicking window...",
    circleHintZh: "这里切到下一个手机窗口",
    circleHintEn: "Switch desktop phone window",
  },
  {
    id: "replay",
    xPct: 50,
    yPct: 72,
    labelZh: "表格批量填报",
    labelEn: "Batch sheet fill",
    whisperZh: "重跑轨迹中...",
    whisperEn: "Replaying...",
    circleHintZh: "点这里一键复用步骤",
    circleHintEn: "Click to replay saved flow",
  },
];

interface CircleGuideState {
  targetId: string | null;
  phase: "swoop" | "draw" | "hold";
  phaseStart: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  hintLabel: string;
  swoopStart: { x: number; y: number };
  swoopCtrl: { x: number; y: number };
  swoopEnd: { x: number; y: number };
  swoopDur: number;
  drawProgress: number;
  hintAlpha: number;
  hintOffsetY: number;
}

export function ModesStage() {
  const { dict, locale } = useI18n();
  const [mode, setMode] = useState<"control" | "realtime">("control");
  const [controlScene, setControlScene] = useState<"act" | "circle">("act");
  const [activeTargetId, setActiveTargetId] = useState<string>("tax");
  const isControl = mode === "control";
  const isCircle = isControl && controlScene === "circle";
  const isRealtime = mode === "realtime";
  const isEn = locale === "en";

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const targetBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const isCircleRef = useRef(isCircle);

  const goalRef = useRef({
    x: 140,
    y: 110,
    label: isEn ? "Filling form..." : "填入申报项...",
    clickAt: 0,
  });

  const circleRequestRef = useRef<{
    seq: number;
    targetId: string | null;
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    hintLabel: string;
  } | null>(null);
  const circleSeqRef = useRef(0);

  const activeTarget =
    SANDBOX_TARGETS.find((t) => t.id === activeTargetId) ?? SANDBOX_TARGETS[0]!;

  useEffect(() => {
    isCircleRef.current = isCircle;
  }, [isCircle]);

  const measureTargetBounds = (target: SandboxTarget) => {
    const stage = stageRef.current;
    if (!stage) return null;
    const stageRect = stage.getBoundingClientRect();
    const btn = targetBtnRefs.current.get(target.id);
    if (btn) {
      const br = btn.getBoundingClientRect();
      return {
        cx: br.left - stageRect.left + br.width * 0.5,
        cy: br.top - stageRect.top + br.height * 0.5,
        rx: Math.max(36, br.width * 0.5 + 14),
        ry: Math.max(22, br.height * 0.5 + 12),
      };
    }
    return {
      cx: (stageRect.width * target.xPct) / 100,
      cy: (stageRect.height * target.yPct) / 100,
      rx: 68,
      ry: 26,
    };
  };

  useEffect(() => {
    const bounds = measureTargetBounds(activeTarget);
    if (!bounds) return;
    if (isCircle) {
      circleSeqRef.current += 1;
      circleRequestRef.current = {
        seq: circleSeqRef.current,
        targetId: activeTarget.id,
        cx: bounds.cx,
        cy: bounds.cy,
        rx: bounds.rx,
        ry: bounds.ry,
        hintLabel: isEn ? activeTarget.circleHintEn : activeTarget.circleHintZh,
      };
    } else {
      goalRef.current = {
        x: bounds.cx + 12,
        y: bounds.cy + 10,
        label: isEn ? activeTarget.whisperEn : activeTarget.whisperZh,
        clickAt: performance.now() / 1000,
      };
    }
  }, [activeTarget, isCircle, isEn]);

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = stage.clientWidth;
    let h = stage.clientHeight;

    let lastCircleSeq = 0;
    let circleState: CircleGuideState | null = null;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = stage.clientWidth;
      h = stage.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;

      if (circleState?.targetId) {
        const btn = targetBtnRefs.current.get(circleState.targetId);
        if (btn) {
          const sr = stage.getBoundingClientRect();
          const br = btn.getBoundingClientRect();
          circleState.cx = br.left - sr.left + br.width * 0.5;
          circleState.cy = br.top - sr.top + br.height * 0.5;
          circleState.rx = Math.max(36, br.width * 0.5 + 14);
          circleState.ry = Math.max(22, br.height * 0.5 + 12);
        }
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(stage);

    let curX = w * 0.26;
    let curY = h * 0.36;
    let velX = 0;
    let velY = 0;
    let tiltDeg = 0;
    let flightScale = 1.0;
    let lastClickSeen = 0;
    const ripples: Array<{ startTime: number; x: number; y: number }> = [];
    let lastTime = performance.now() / 1000;
    let rafId = 0;

    let patrolIdx = 0;
    const patrolTimer = window.setInterval(() => {
      if (reducedMotion) return;
      patrolIdx = (patrolIdx + 1) % SANDBOX_TARGETS.length;
      const next = SANDBOX_TARGETS[patrolIdx]!;
      setActiveTargetId(next.id);
    }, 3600);

    const tick = () => {
      const now = performance.now() / 1000;
      let dt = now - lastTime;
      lastTime = now;
      if (dt < 0.001) dt = 0.001;
      if (dt > 0.033) dt = 0.033;

      const circleMode = isCircleRef.current;
      let showLabel = !circleMode;

      if (circleMode) {
        const req = circleRequestRef.current;
        if (req && req.seq !== lastCircleSeq) {
          lastCircleSeq = req.seq;
          const penStart = haloHandDrawnPoint(req.cx, req.cy, req.rx, req.ry, 0);
          const dist = Math.hypot(penStart.x - curX, penStart.y - curY);
          const arcH = Math.min(dist * 0.16, 48.0);
          circleState = {
            targetId: req.targetId,
            phase: reducedMotion ? "hold" : "swoop",
            phaseStart: now,
            cx: req.cx,
            cy: req.cy,
            rx: req.rx,
            ry: req.ry,
            hintLabel: req.hintLabel,
            swoopStart: { x: curX, y: curY },
            swoopCtrl: {
              x: (curX + penStart.x) * 0.5,
              y: (curY + penStart.y) * 0.5 - arcH,
            },
            swoopEnd: penStart,
            swoopDur: Math.min(Math.max(dist / 1200.0, 0.24), 0.52),
            drawProgress: reducedMotion ? 1.0 : 0.0,
            hintAlpha: reducedMotion ? 1.0 : 0.0,
            hintOffsetY: reducedMotion ? 0.0 : 4.0,
          };
          velX = 0;
          velY = 0;
          if (reducedMotion) {
            curX = req.cx + req.rx * 0.78 + 8;
            curY = req.cy + req.ry * 0.78 + 8;
          }
        }

        if (circleState) {
          if (circleState.phase === "swoop") {
            const lin = Math.min(
              1,
              Math.max(0, (now - circleState.phaseStart) / Math.max(0.1, circleState.swoopDur)),
            );
            const t = lin * lin * (3.0 - 2.0 * lin);
            const omt = 1.0 - t;
            curX =
              omt * omt * circleState.swoopStart.x +
              2.0 * omt * t * circleState.swoopCtrl.x +
              t * t * circleState.swoopEnd.x;
            curY =
              omt * omt * circleState.swoopStart.y +
              2.0 * omt * t * circleState.swoopCtrl.y +
              t * t * circleState.swoopEnd.y;
            const tanX =
              2.0 * omt * (circleState.swoopCtrl.x - circleState.swoopStart.x) +
              2.0 * t * (circleState.swoopEnd.x - circleState.swoopCtrl.x);
            tiltDeg = Math.max(-8.0, Math.min(8.0, tanX * 0.014));
            flightScale = 1.0 + Math.sin(lin * Math.PI) * 0.09;

            if (lin >= 1) {
              circleState.phase = "draw";
              circleState.phaseStart = now;
              circleState.drawProgress = 0.01;
              flightScale = 1.0;
            }
          } else if (circleState.phase === "draw") {
            const lin = Math.min(
              1,
              Math.max(0, (now - circleState.phaseStart) / HALO_CIRCLE_DRAW_DURATION),
            );
            const eased =
              lin < 0.5 ? 2.0 * lin * lin : 1.0 - Math.pow(-2.0 * lin + 2.0, 2.0) * 0.5;
            const tip = haloHandDrawnPoint(
              circleState.cx,
              circleState.cy,
              circleState.rx,
              circleState.ry,
              eased,
            );
            curX = tip.x;
            curY = tip.y;
            circleState.drawProgress = eased;
            const hintFade = eased > 0.65 ? Math.min(1, (eased - 0.65) / 0.35) : 0;
            circleState.hintAlpha = hintFade * hintFade * (3.0 - 2.0 * hintFade);
            circleState.hintOffsetY = (1.0 - circleState.hintAlpha) * 4.0;
            tiltDeg = Math.sin(lin * Math.PI * 2.0) * 5.0;
            flightScale = 1.0;

            if (lin >= 1) {
              circleState.phase = "hold";
              circleState.phaseStart = now;
              circleState.drawProgress = 1.0;
              circleState.hintAlpha = 1.0;
              circleState.hintOffsetY = 0.0;
              velX = 0;
              velY = 0;
            }
          } else {
            // Park neatly beside rim (matches halo_cursor.m line 934)
            const parkX = Math.min(w - 22, circleState.cx + circleState.rx * 0.78 + 8.0);
            const parkY = Math.min(h - 22, circleState.cy + circleState.ry * 0.78 + 8.0);
            const dx = parkX - curX;
            const dy = parkY - curY;
            velX += (HALO_SPRING_OMEGA * HALO_SPRING_OMEGA * dx - 2 * HALO_SPRING_OMEGA * velX) * dt;
            velY += (HALO_SPRING_OMEGA * HALO_SPRING_OMEGA * dy - 2 * HALO_SPRING_OMEGA * velY) * dt;
            curX += velX * dt;
            curY += velY * dt;
            const targetTilt = Math.max(
              -HALO_MAX_TILT_DEG,
              Math.min(HALO_MAX_TILT_DEG, velX * 0.0045),
            );
            tiltDeg += (targetTilt - tiltDeg) * Math.min(1, dt * 16.0);
            flightScale = 1.0;
          }
        }
      } else {
        circleState = null;
        flightScale = 1.0;
        const g = goalRef.current;
        if (g.clickAt > lastClickSeen) {
          lastClickSeen = g.clickAt;
          ripples.push({ startTime: now, x: g.x, y: g.y });
          if (ripples.length > 4) ripples.shift();
        }

        if (reducedMotion) {
          curX = g.x;
          curY = g.y;
          tiltDeg = 0;
        } else {
          const dx = g.x - curX;
          const dy = g.y - curY;
          velX += (HALO_SPRING_OMEGA * HALO_SPRING_OMEGA * dx - 2 * HALO_SPRING_OMEGA * velX) * dt;
          velY += (HALO_SPRING_OMEGA * HALO_SPRING_OMEGA * dy - 2 * HALO_SPRING_OMEGA * velY) * dt;
          curX += velX * dt;
          curY += velY * dt;
          const targetTilt = Math.max(
            -HALO_MAX_TILT_DEG,
            Math.min(HALO_MAX_TILT_DEG, velX * 0.0045),
          );
          tiltDeg += (targetTilt - tiltDeg) * Math.min(1, dt * 16.0);
        }
        showLabel = Boolean(g.label);
      }

      const clickScale = circleMode ? 1.0 : computeHaloClickScale(now - lastClickSeen);
      const scale = HALO_CURSOR_SCALE * clickScale * flightScale;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // 1. Hand-drawn vermilion-coral circle + anchored hint pill (underneath pointer, exact halo_cursor.m layering)
      if (circleMode && circleState && circleState.drawProgress > 0.005) {
        drawHaloHandDrawnCircle(ctx, {
          cx: circleState.cx,
          cy: circleState.cy,
          rx: circleState.rx,
          ry: circleState.ry,
          drawProgress: circleState.drawProgress,
          strokeAlpha: 1.0,
          breathPhase: now * 2.8,
          hintLabel: circleState.hintLabel,
          hintAlpha: circleState.hintAlpha,
          hintOffsetY: circleState.hintOffsetY,
          stageWidth: w,
          stageHeight: h,
        });
      }

      // 2. Concentric click ripples (monochrome ink polarity over sky backdrop)
      for (let i = ripples.length - 1; i >= 0; i -= 1) {
        const r = ripples[i]!;
        const alive = drawHaloClickRipple(ctx, r.x, r.y, now - r.startTime, {
          polarity: "dark",
        });
        if (!alive) {
          ripples.splice(i, 1);
        }
      }

      // 3. Canonical flat white Halo pointer with crisp 1.35px dark rim
      drawHaloCursorPointer(ctx, curX, curY, scale, tiltDeg, { borderAlpha: 0.9 });

      // 4. Containerless monospace status label + calm 3-dot sequential glow ellipsis
      if (showLabel && goalRef.current.label) {
        drawHaloStatusLabel(ctx, goalRef.current.label, curX, curY, scale, now, {
          alpha: 1.0,
          maxWidth: w,
          maxHeight: h,
          polarity: "dark",
          margin: 14,
        });
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearInterval(patrolTimer);
      ro.disconnect();
    };
  }, []);

  const handleStageClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (isCircle) {
      circleSeqRef.current += 1;
      circleRequestRef.current = {
        seq: circleSeqRef.current,
        targetId: null,
        cx: x,
        cy: y,
        rx: 52,
        ry: 28,
        hintLabel: isEn ? "Look right here" : "看这里",
      };
      return;
    }
    goalRef.current = {
      x,
      y,
      label: isEn ? "Clicked" : "已点击",
      clickAt: performance.now() / 1000,
    };
  };

  const title = isControl ? dict.modesSection.controlTitle : dict.modesSection.realtimeTitle;
  const desc = isControl ? dict.modesSection.controlDesc : dict.modesSection.realtimeDesc;
  const points = isControl ? dict.modesSection.controlPoints : dict.modesSection.realtimePoints;
  const activeTabLabel = isControl ? dict.modesSection.controlTab : dict.modesSection.realtimeTab;
  const modeIndex = isControl ? "01" : "02";

  return (
    <section
      id="modes"
      data-halo-waypoint="modes"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-16 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div className="max-w-[620px]">
          <h2
            data-halo-anchor="modes"
            data-halo-anchor-align="right-top"
            data-halo-whisper-zh="实时响应中..."
            data-halo-whisper-en="Responding..."
            className="halo-display-ink inline-block text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]"
          >
            {dict.modesSection.heading}
          </h2>
          <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
            {dict.modesSection.body}
          </p>
        </div>

        <SmoothTabs
          items={[
            {
              id: "control",
              label: dict.modesSection.controlTab,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
              icon: <HaloPointerMark className="h-3.5 w-3.5" />,
            },
            {
              id: "realtime",
              label: dict.modesSection.realtimeTab,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
              icon: <ActivityIcon className="h-3.5 w-3.5" />,
            },
          ]}
          value={mode}
          onChange={setMode}
          ariaLabel={dict.modesSection.heading}
          variant="underline"
          className="self-start md:self-auto"
        />
      </div>

      {/* Clean aligned 12-column interactive stage matching Halo's real 2 modes */}
      <div className="mt-12 grid grid-cols-1 items-stretch gap-10 lg:grid-cols-12 lg:gap-12">
        <div
          key={`copy-${mode}`}
          data-halo-frame={`modes-copy-${mode}`}
          data-halo-auto-frame="true"
          data-halo-hover-frame="true"
          data-halo-frame-pad="16"
          data-halo-frame-radius="18"
          data-halo-frame-label-zh="已框选"
          data-halo-frame-label-en="Selected"
          className={`${
            isControl ? "halo-tab-from-left" : "halo-tab-from-right"
          } flex flex-col justify-between rounded-2xl lg:col-span-5`}
        >
          <div>
            <div className="flex items-center justify-between text-[13px] text-ink-muted">
              <span>{activeTabLabel}</span>
              <span className="font-mono text-[12px]">{modeIndex}</span>
            </div>
            <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">{title}</h3>
            <p className="mt-2.5 text-[15.5px] leading-[1.7] text-ink-secondary">{desc}</p>
            <ul className="mt-6 space-y-3 text-[15px] leading-[1.6] text-ink-secondary">
              {points.map((pt, idx) => (
                <li key={idx} className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#236c4e]"
                  />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-8 flex items-center gap-2.5 text-[13.5px] text-ink-muted">
            {isRealtime ? (
              <MicIcon className="h-3.5 w-3.5 text-[#236c4e]" />
            ) : (
              <ShieldIcon className="h-3.5 w-3.5 text-[#236c4e]" />
            )}
            <span>
              {isRealtime
                ? isEn
                  ? "Speak directly · Interrupt anytime by voice or hotkey"
                  : "直接开口通话 · 随时开口或按热键打断"
                : dict.modesSection.guardCaption}
            </span>
          </div>
        </div>

        {/* Interactive Sky Playground: Control (Act / Hand-Drawn Circle) & Realtime Voice */}
        <div className="flex flex-col justify-between lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 text-[13.5px] text-ink-muted">
            <span className="inline-flex min-w-0 items-center gap-2 truncate">
              {isRealtime ? (
                <ActivityIcon className="h-3.5 w-3.5 shrink-0 text-[#236c4e]" />
              ) : isCircle ? (
                <EyeIcon className="h-3.5 w-3.5 shrink-0 text-[#2d6a9f]" />
              ) : (
                <HaloPointerMark className="h-3.5 w-3.5 shrink-0 text-ink" />
              )}
              <span className="truncate">
                {isRealtime
                  ? isEn
                    ? "Live voice call · Watches screen seamlessly"
                    : "实时语音通话 · 边看屏边自然对话与操作"
                  : isCircle
                    ? isEn
                      ? "Click any button to preview hand-drawn circle guidance"
                      : "点击下方目标，体验不挡点击的手绘圆圈指路"
                    : isEn
                      ? "Click anywhere below to test smooth mouse control"
                      : "点击下方任意区域，体验独立模拟鼠标的丝滑操控"}
              </span>
            </span>

            {isControl ? (
              <SmoothTabs
                items={[
                  {
                    id: "act",
                    label: isEn ? "Act" : "键鼠接管",
                    hoverLabel: isEn ? "Clicking..." : "点击中...",
                  },
                  {
                    id: "circle",
                    label: isEn ? "Circle Guide" : "画圈指路",
                    hoverLabel: isEn ? "Clicking..." : "点击中...",
                  },
                ]}
                value={controlScene}
                onChange={setControlScene}
                ariaLabel={isEn ? "Push-to-talk preview" : "按住说话演示"}
                variant="glass"
                size="sm"
              />
            ) : (
              <span className="hidden shrink-0 whitespace-nowrap text-[#236c4e] sm:inline">
                {isEn ? "Live Call" : "实时通话"}
              </span>
            )}
          </div>

          <div
            ref={stageRef}
            onClick={handleStageClick}
            className="relative mt-4 h-[260px] w-full cursor-pointer overflow-hidden rounded-2xl shadow-[0_14px_38px_-14px_rgba(15,44,88,0.22),0_0_0_0.5px_rgba(17,24,39,0.08)] select-none sm:mt-5 sm:h-[300px]"
          >
            <SkyBackdrop
              src="/visuals/macos-sky-clouds.webp"
              objectPosition="bottom"
              driftVariant="a"
              parallax={10}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-[#0d2240]/16"
            />

            {isRealtime ? (
              <div className="pointer-events-none absolute top-3.5 left-3.5 z-20 inline-flex items-center gap-2 rounded-full bg-[#0d1826]/74 px-3 py-1 text-[12px] font-medium text-white/95 ring-1 ring-white/18 backdrop-blur-md">
                <span className="halo-dot-pulse h-1.5 w-1.5 rounded-full bg-[#34d399]" />
                <span>
                  {isEn
                    ? "Live call active · Watching screen · Interrupt anytime"
                    : "实时通话中 · 实时看屏 · 随时开口打断"}
                </span>
              </div>
            ) : null}

            {SANDBOX_TARGETS.map((target) => {
              const selected = target.id === activeTarget.id;
              return (
                <button
                  key={target.id}
                  ref={(el) => {
                    if (el) targetBtnRefs.current.set(target.id, el);
                    else targetBtnRefs.current.delete(target.id);
                  }}
                  type="button"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setActiveTargetId(target.id);
                    const bounds = measureTargetBounds(target);
                    if (!bounds) return;
                    if (isCircle) {
                      circleSeqRef.current += 1;
                      circleRequestRef.current = {
                        seq: circleSeqRef.current,
                        targetId: target.id,
                        cx: bounds.cx,
                        cy: bounds.cy,
                        rx: bounds.rx,
                        ry: bounds.ry,
                        hintLabel: isEn ? target.circleHintEn : target.circleHintZh,
                      };
                    } else {
                      goalRef.current = {
                        x: bounds.cx + 12,
                        y: bounds.cy + 10,
                        label: isEn ? target.whisperEn : target.whisperZh,
                        clickAt: performance.now() / 1000,
                      };
                    }
                  }}
                  style={{
                    left: `${target.xPct}%`,
                    top: `${target.yPct}%`,
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer whitespace-nowrap rounded-[10px] px-3 py-1.5 font-mono text-[12px] backdrop-blur-md transition-colors duration-200 sm:px-4 sm:py-2 sm:text-[13px] ${
                    selected
                      ? "bg-[#111318]/68 text-white shadow-lg"
                      : "bg-[#111318]/44 text-white/90 hover:bg-[#111318]/62 hover:text-white"
                  }`}
                >
                  {isEn ? target.labelEn : target.labelZh}
                </button>
              );
            })}

            <canvas
              ref={canvasRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-10"
            />
          </div>

          <div className="mt-4 flex items-center justify-between text-[13.5px] text-ink-muted">
            <span className="inline-flex items-center gap-2 text-ink-secondary">
              <HaloPointerMark className="h-4 w-4 text-ink" />
              <span>
                {isRealtime
                  ? isEn
                    ? "Live screen + natural voice · Get things done together"
                    : "实时看屏 + 自然通话 · 边聊边办妥"
                  : isCircle
                    ? isEn
                      ? "Hand-drawn circle · Click-through & fades gently"
                      : "手绘圆圈不挡点击 · 提示后缓缓淡出"
                    : isEn
                      ? "Saves steps & usage · Replay in 1 click anytime"
                      : "留存步骤与用量记录 · 下次一键重跑"}
              </span>
            </span>
            <span className="font-mono">Esc</span>
          </div>
        </div>
      </div>
    </section>
  );
}
