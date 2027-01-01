"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { ActivityIcon, EyeIcon, HaloPointerMark, MicIcon, ShieldIcon } from "../icons";
import { useI18n } from "../i18n-context";
import { SkyBackdrop } from "../sky-backdrop";
import { SmoothTabs } from "../smooth-tabs";
import { createStageEngineState, stepModesStageCanvas } from "./stage-engine";
import {
  SANDBOX_TARGETS,
  type CircleGuideRequest,
  type CursorGoal,
  type SandboxTarget,
} from "./types";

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

  const goalRef = useRef<CursorGoal>({
    x: 140,
    y: 110,
    label: isEn ? "Filling form..." : "填入申报项...",
    clickAt: 0,
  });

  const circleRequestRef = useRef<CircleGuideRequest | null>(null);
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
    const engineState = createStageEngineState(w, h);

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = stage.clientWidth;
      h = stage.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;

      if (engineState.circleState?.targetId) {
        const btn = targetBtnRefs.current.get(engineState.circleState.targetId);
        if (btn) {
          const sr = stage.getBoundingClientRect();
          const br = btn.getBoundingClientRect();
          engineState.circleState.cx = br.left - sr.left + br.width * 0.5;
          engineState.circleState.cy = br.top - sr.top + br.height * 0.5;
          engineState.circleState.rx = Math.max(36, br.width * 0.5 + 14);
          engineState.circleState.ry = Math.max(22, br.height * 0.5 + 12);
        }
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(stage);

    let lastTime = performance.now() / 1000;
    let rafId = 0;

    let patrolIdx = 0;
    const patrolTimer = window.setInterval(() => {
      if (reducedMotion) return;
      patrolIdx = (patrolIdx + 1) % SANDBOX_TARGETS.length;
      setActiveTargetId(SANDBOX_TARGETS[patrolIdx]!.id);
    }, 3600);

    const tick = () => {
      const now = performance.now() / 1000;
      let dt = now - lastTime;
      lastTime = now;
      if (dt < 0.001) dt = 0.001;
      if (dt > 0.033) dt = 0.033;

      stepModesStageCanvas({
        state: engineState,
        ctx,
        w,
        h,
        dpr,
        now,
        dt,
        circleMode: isCircleRef.current,
        reducedMotion,
        circleRequest: circleRequestRef.current,
        goal: goalRef.current,
      });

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

  return (
    <section
      id="modes"
      data-halo-waypoint="modes"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-20 sm:px-8 sm:py-28 lg:py-32"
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
            <div className="text-[13px] font-medium text-[#236c4e]">
              {activeTabLabel}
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
                  ? "Speak directly · Interrupt, steer, or stop anytime"
                  : "直接开口通话 · 随时插话、改口或叫停"
                : dict.modesSection.guardCaption}
            </span>
          </div>
        </div>

        {/* Interactive Sky Playground: Control (Act / Hand-Drawn Circle) & Realtime Voice */}
        <div className="flex flex-col justify-between lg:col-span-7">
          <div className="flex items-center justify-between gap-3 text-[13.5px] text-ink-muted">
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
                    ? "Live call · Sees your screen and acts while talking"
                    : "实时通话 · 边看屏边聊边操作"
                  : isCircle
                    ? isEn
                      ? "Click any target to preview circle guidance"
                      : "点下方目标，试试手绘圆圈指路"
                    : isEn
                      ? "Click anywhere below to test the cursor"
                      : "点下方任意区域，试试模拟光标操作"}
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
              src="/visuals/macos-sky-clouds-v5.webp"
              srcSet="/visuals/macos-sky-clouds-v5-m.webp 1200w, /visuals/macos-sky-clouds-v5.webp 2400w"
              avifSrcSet="/visuals/macos-sky-clouds-v5-m.avif 1200w, /visuals/macos-sky-clouds-v5.avif 2400w"
              hdrSrc="/visuals/macos-sky-clouds-v5-hdr.jpg"
              hdrSrcSet="/visuals/macos-sky-clouds-v5-m-hdr.jpg 1200w, /visuals/macos-sky-clouds-v5-hdr.jpg 2400w"
              sizes="(max-width: 1160px) 100vw, 1160px"
              placeholderTone="clouds"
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
                    ? "Live call · Interrupt anytime"
                    : "实时通话中 · 随时插话或叫停"}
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
                    ? "Live screen + offline voice · Works with every model"
                    : "实时看屏 + 离线语音 · 任意模型皆可通话"
                  : isCircle
                    ? isEn
                      ? "Hand-drawn circle · Click-through & fades gently"
                      : "手绘圆圈不挡点击 · 打断顺滑收笔"
                    : isEn
                      ? "Moves smoothly as it decides · Replay in 1 click anytime"
                      : "边想边动快半拍 · 常用流程一键重跑"}
              </span>
            </span>
            <span className="font-mono">⎋</span>
          </div>
        </div>
      </div>
    </section>
  );
}
