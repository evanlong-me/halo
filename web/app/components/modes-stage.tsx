"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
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
    whisperZh: "正在核对并填入申报项",
    whisperEn: "Filling tax portal fields",
    circleHintZh: "点这里核对本月税额",
    circleHintEn: "Click here to verify amount",
  },
  {
    id: "phones",
    xPct: 74,
    yPct: 34,
    labelZh: "桌面云手机窗",
    labelEn: "Desktop phone win",
    whisperZh: "正在操作桌面里的云手机窗口",
    whisperEn: "Acting inside desktop phone window",
    circleHintZh: "这里切到下一个手机窗口",
    circleHintEn: "Switch desktop phone window",
  },
  {
    id: "replay",
    xPct: 50,
    yPct: 72,
    labelZh: "表格批量填报",
    labelEn: "Batch sheet fill",
    whisperZh: "按已存轨迹一键重跑中",
    whisperEn: "Replaying saved trajectory",
    circleHintZh: "点这里一键复用步骤",
    circleHintEn: "Click to replay saved flow",
  },
];

// Draw exact Halo smooth-rounded white pointer inside interactive sandbox
function drawPointer(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  s: number,
  extraDeg: number,
) {
  const raw: ReadonlyArray<[number, number]> = [
    [0.0, -0.96],
    [0.84, 0.74],
    [0.0, 0.32],
    [-0.84, 0.74],
  ];
  const angle = ((-42.0 + extraDeg) * Math.PI) / 180.0;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const rotated = raw.map(([rx, ry]) => [rx * ca - ry * sa, rx * sa + ry * ca] as const);
  const [ax, ay] = rotated[0]!;
  const pts = rotated.map(([rx, ry]) => [ox + (rx - ax) * s, oy + (ry - ay) * s] as const);
  const radii = [s * 0.14, s * 0.14, s * 0.11, s * 0.14];

  ctx.beginPath();
  ctx.moveTo((pts[3]![0] + pts[0]![0]) * 0.5, (pts[3]![1] + pts[0]![1]) * 0.5);
  for (let i = 0; i < 4; i += 1) {
    const [cx, cy] = pts[i]!;
    const [nx, ny] = pts[(i + 1) % 4]!;
    ctx.arcTo(cx, cy, nx, ny, radii[i]!);
  }
  ctx.closePath();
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
  const goalRef = useRef({
    x: 140,
    y: 110,
    label: isEn ? "Filling tax portal fields" : "正在核对并填入申报项",
    clickAt: 0,
  });

  const activeTarget =
    SANDBOX_TARGETS.find((t) => t.id === activeTargetId) ?? SANDBOX_TARGETS[0]!;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    goalRef.current = {
      x: (rect.width * activeTarget.xPct) / 100 + 20,
      y: (rect.height * activeTarget.yPct) / 100 + 22,
      label: isEn ? activeTarget.whisperEn : activeTarget.whisperZh,
      clickAt: performance.now() / 1000,
    };
  }, [activeTarget, isEn]);

  const showLiveCursorCanvas = !isCircle;
  useEffect(() => {
    if (!showLiveCursorCanvas) return;
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = stage.clientWidth;
    let h = stage.clientHeight;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = stage.clientWidth;
      h = stage.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(stage);

    let curX = w * 0.26;
    let curY = h * 0.36;
    let velX = 0;
    let velY = 0;
    let tiltDeg = 0;
    let lastClickSeen = 0;
    const ripples: number[] = [];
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

      const g = goalRef.current;
      if (g.clickAt > lastClickSeen) {
        lastClickSeen = g.clickAt;
        ripples.push(now);
        if (ripples.length > 4) ripples.shift();
      }

      if (reducedMotion) {
        curX = g.x;
        curY = g.y;
        tiltDeg = 0;
      } else {
        const dx = g.x - curX;
        const dy = g.y - curY;
        const omega = 16.5;
        velX += (omega * omega * dx - 2 * omega * velX) * dt;
        velY += (omega * omega * dy - 2 * omega * velY) * dt;
        curX += velX * dt;
        curY += velY * dt;
        const targetTilt = Math.max(-6.5, Math.min(6.5, velX * 0.0045));
        tiltDeg += (targetTilt - tiltDeg) * Math.min(1, dt * 16.0);
      }

      let clickScale = 1.0;
      const clickElapsed = now - lastClickSeen;
      if (clickElapsed >= 0 && clickElapsed < 0.24) {
        const t = clickElapsed / 0.24;
        if (t < 0.32) {
          clickScale = 1.0 - 0.22 * Math.sin((t / 0.32) * Math.PI * 0.5);
        } else {
          const u = (t - 0.32) / 0.68;
          clickScale =
            0.78 + 0.22 * (1.0 - (1.0 - u) * (1.0 - u)) + 0.06 * Math.sin(u * Math.PI);
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      for (let i = ripples.length - 1; i >= 0; i -= 1) {
        const elapsed = now - ripples[i]!;
        if (elapsed >= 0.44) {
          ripples.splice(i, 1);
          continue;
        }
        const t = Math.max(0, elapsed / 0.44);
        const ease = 1.0 - Math.pow(1.0 - t, 3.0);
        const fade = Math.pow(1.0 - t, 1.45);

        ctx.save();
        ctx.beginPath();
        ctx.arc(curX, curY, 3.0 + 13.0 * ease, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${0.26 * fade})`;
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.arc(curX, curY, 4.0 + 24.0 * ease, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 255, 255, ${0.9 * fade})`;
        ctx.lineWidth = Math.max(0.75, 2.0 - 1.25 * ease);
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      drawPointer(ctx, curX, curY, 11.5 * clickScale, tiltDeg);
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.strokeStyle = "rgba(18, 18, 22, 0.42)";
      ctx.lineWidth = 1.05;
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.restore();

      if (g.label) {
        ctx.save();
        ctx.font =
          '500 12px "JetBrains Mono", "Maple Mono NF CN", ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textBaseline = "top";
        const labelW = ctx.measureText(g.label).width;
        const tx = curX + 22 + labelW > w - 14 ? Math.max(14, curX - labelW - 14) : curX + 22;
        const ty = Math.min(h - 24, curY + 8);
        ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
        ctx.fillText(g.label, tx, ty);
        ctx.restore();
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearInterval(patrolTimer);
      ro.disconnect();
    };
  }, [showLiveCursorCanvas]);

  const handleStageClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!showLiveCursorCanvas || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    goalRef.current = {
      x,
      y,
      label: isEn ? "Smooth click here" : "已平滑移动并点击",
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
            data-halo-whisper-zh="操控模式能干活也画圈，实时模式边看边聊"
            data-halo-whisper-en="Control acts or circles; Realtime sees and talks"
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
              hoverLabel: isEn ? "Switch to Control mode" : "切换 · 操控模式",
              icon: <HaloPointerMark className="h-3.5 w-3.5" />,
            },
            {
              id: "realtime",
              label: dict.modesSection.realtimeTab,
              hoverLabel: isEn ? "Switch to Realtime mode" : "切换 · 实时模式",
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
          data-halo-frame-label-zh={`聚焦 · ${activeTabLabel}`}
          data-halo-frame-label-en={`Focus · ${activeTabLabel}`}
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
                  ? "Speak directly · Press hotkey anytime to interrupt"
                  : "直接开口通话 · 按热键随时插话打断"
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
                    hoverLabel: isEn ? "Preview mouse control" : "演示 · 键鼠接管",
                  },
                  {
                    id: "circle",
                    label: isEn ? "Circle Guide" : "画圈指路",
                    hoverLabel: isEn ? "Preview hand-drawn circle" : "演示 · 手绘画圈指路",
                  },
                ]}
                value={controlScene}
                onChange={setControlScene}
                ariaLabel={isEn ? "Control preview" : "操控模式演示"}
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
            className="relative mt-4 h-[260px] w-full cursor-crosshair overflow-hidden rounded-2xl shadow-[0_14px_38px_-14px_rgba(15,44,88,0.22),0_0_0_0.5px_rgba(17,24,39,0.08)] select-none sm:mt-5 sm:h-[300px]"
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
                    ? "Live voice active · Watching screen · Interrupt anytime"
                    : "实时通话中 · 无感看屏 · 随时开口打断"}
                </span>
              </div>
            ) : null}

            {SANDBOX_TARGETS.map((target) => {
              const selected = target.id === activeTarget.id;
              return (
                <button
                  key={target.id}
                  type="button"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setActiveTargetId(target.id);
                    if (stageRef.current) {
                      const rect = stageRef.current.getBoundingClientRect();
                      goalRef.current = {
                        x: (rect.width * target.xPct) / 100 + 20,
                        y: (rect.height * target.yPct) / 100 + 22,
                        label: isEn ? target.whisperEn : target.whisperZh,
                        clickAt: performance.now() / 1000,
                      };
                    }
                  }}
                  style={{
                    left: `${target.xPct}%`,
                    top: `${target.yPct}%`,
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-[10px] px-3 py-1.5 font-mono text-[12px] backdrop-blur-md transition-colors duration-200 sm:px-4 sm:py-2 sm:text-[13px] ${
                    isCircle && selected
                      ? "bg-[#111318]/68 text-white"
                      : selected
                        ? "bg-[#111318]/65 text-white shadow-lg"
                        : "bg-[#111318]/44 text-white/90 hover:bg-[#111318]/62 hover:text-white"
                  }`}
                >
                  {/* Animated hand-drawn organic circle around button in Circle Guide preview */}
                  {isCircle && selected ? (
                    <>
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 180 76"
                        fill="none"
                        className="halo-view-enter pointer-events-none absolute -inset-x-5 -inset-y-4 h-[calc(100%+32px)] w-[calc(100%+40px)]"
                      >
                        <path
                          d="M22 44 C12 20, 48 8, 96 10 C146 12, 174 26, 168 46 C162 66, 122 70, 74 68 C30 66, 8 56, 18 34"
                          stroke="#FFFFFF"
                          strokeWidth="2.4"
                          strokeLinecap="round"
                          className="halo-circle-draw"
                        />
                      </svg>
                      <span className="halo-view-enter pointer-events-none absolute -top-10 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#111318]/88 px-3 py-1 text-[11.5px] font-medium text-white shadow-md">
                        {isEn ? target.circleHintEn : target.circleHintZh}
                      </span>
                    </>
                  ) : null}
                  {isEn ? target.labelEn : target.labelZh}
                </button>
              );
            })}

            {showLiveCursorCanvas ? (
              <canvas
                ref={canvasRef}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-10"
              />
            ) : null}
          </div>

          <div className="mt-4 flex items-center justify-between text-[13.5px] text-ink-muted">
            <span className="inline-flex items-center gap-2 text-ink-secondary">
              <HaloPointerMark className="h-4 w-4 text-ink" />
              <span>
                {isRealtime
                  ? isEn
                    ? "Live screen + voice · Fast & token-light"
                    : "无感看屏 + 实时通话 · 更快也更省 Token"
                  : isCircle
                    ? isEn
                      ? "Hand-drawn circle · Click-through & fades gently"
                      : "手绘圆圈不挡点击 · 提示后缓缓淡出"
                    : isEn
                      ? "Saves every step · Replay in 1 click anytime"
                      : "自动留存键鼠轨迹 · 下次一键重跑并播报"}
              </span>
            </span>
            <span className="font-mono">Esc</span>
          </div>
        </div>
      </div>
    </section>
  );
}
