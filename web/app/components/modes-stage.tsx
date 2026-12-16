"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  ActivityIcon,
  EyeIcon,
  HaloPointerMark,
  MicIcon,
  ShieldIcon,
  TerminalIcon,
  ZapIcon,
} from "./halo-logo";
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
  guideStepZh: string;
  guideStepEn: string;
}

const SANDBOX_TARGETS: readonly SandboxTarget[] = [
  {
    id: "browser",
    xPct: 24,
    yPct: 36,
    labelZh: "浏览器自动比价",
    labelEn: "Compare in browser",
    whisperZh: "正在浏览页面并筛选最低价",
    whisperEn: "Browsing pages to compare prices",
    guideStepZh: "第 1 步 · 点击筛选并对比方案",
    guideStepEn: "Step 1 · Click to compare options",
  },
  {
    id: "typing",
    xPct: 72,
    yPct: 34,
    labelZh: "本地文档写文案",
    labelEn: "Draft in Notes",
    whisperZh: "正在本地文档中输入整理好的文案",
    whisperEn: "Typing polished draft into Notes",
    guideStepZh: "第 2 步 · 选中文档正文区域",
    guideStepEn: "Step 2 · Focus the document editor",
  },
  {
    id: "archive",
    xPct: 50,
    yPct: 72,
    labelZh: "整理桌面截屏",
    labelEn: "Sort screenshots",
    whisperZh: "正在归档 14 张桌面截屏",
    whisperEn: "Sorting 14 desktop screenshots",
    guideStepZh: "第 3 步 · 一键按月份归档文件",
    guideStepEn: "Step 3 · Archive files by month",
  },
];

// Draw exact halo_cursor.m smooth-rounded white pointer inside interactive sandbox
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
  const [mode, setMode] = useState<"control" | "guide" | "realtime">("realtime");
  const [realtimeChannel, setRealtimeChannel] = useState<"ui_tree" | "stream">("ui_tree");
  const [activeTargetId, setActiveTargetId] = useState<string>("browser");
  const isControl = mode === "control";
  const isGuide = mode === "guide";
  const isRealtime = mode === "realtime";
  const isEn = locale === "en";

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const goalRef = useRef({
    x: 140,
    y: 110,
    label: isEn ? "Browsing pages to compare prices" : "正在浏览页面并筛选最低价",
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

  // Live 120fps halo_cursor.m physics playground inside Control & Realtime Stream stages
  const showLiveCursorCanvas = isControl || (isRealtime && realtimeChannel === "stream");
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

    let curX = w * 0.24;
    let curY = h * 0.36;
    let velX = 0;
    let velY = 0;
    let tiltDeg = 0;
    let lastClickSeen = 0;
    const ripples: number[] = [];
    let lastTime = performance.now() / 1000;
    let rafId = 0;

    // Gentle autonomous patrol every 3.6s so visitors immediately see Halo's cursor alive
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

      // Concentric monochrome click ripples (exact halo_cursor.m 0.44s curve)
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

      // Pure white shadowless pointer with crisp dark hairline
      ctx.save();
      drawPointer(ctx, curX, curY, 11.5 * clickScale, tiltDeg);
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.strokeStyle = "rgba(18, 18, 22, 0.42)";
      ctx.lineWidth = 1.05;
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.restore();

      // Containerless floating monospace text right beside pointer (+22px, +6px), staying clear of edges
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

  const title = isControl
    ? dict.modesSection.controlTitle
    : isGuide
      ? dict.modesSection.guideTitle
      : dict.modesSection.realtimeTitle;
  const desc = isControl
    ? dict.modesSection.controlDesc
    : isGuide
      ? dict.modesSection.guideDesc
      : dict.modesSection.realtimeDesc;
  const points = isControl
    ? dict.modesSection.controlPoints
    : isGuide
      ? dict.modesSection.guidePoints
      : dict.modesSection.realtimePoints;
  const activeTabLabel = isControl
    ? dict.modesSection.controlTab
    : isGuide
      ? dict.modesSection.guideTab
      : dict.modesSection.realtimeTab;
  const modeIndex = isRealtime ? "01" : isControl ? "02" : "03";

  return (
    <section
      id="modes"
      data-halo-waypoint="modes"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-20 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div className="max-w-[620px]">
          <h2 className="halo-display-ink text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
            {dict.modesSection.heading}
          </h2>
          <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
            {dict.modesSection.body}
          </p>
        </div>

        <SmoothTabs
          items={[
            {
              id: "realtime",
              label: dict.modesSection.realtimeTab,
              icon: <ActivityIcon className="h-3.5 w-3.5" />,
            },
            {
              id: "control",
              label: dict.modesSection.controlTab,
              icon: <HaloPointerMark className="h-3.5 w-3.5" />,
            },
            {
              id: "guide",
              label: dict.modesSection.guideTab,
              icon: <EyeIcon className="h-3.5 w-3.5" />,
            },
          ]}
          value={mode}
          onChange={setMode}
          ariaLabel={dict.modesSection.heading}
          variant="underline"
          className="self-start md:self-auto"
        />
      </div>

      {/* Seamless 3-pillar highlights — pure whitespace, crisp subtle icons */}
      <div className="mt-11 grid grid-cols-1 gap-8 md:grid-cols-3 md:gap-12">
        <div>
          <p className="inline-flex items-center gap-1.5 font-mono text-[12px] font-medium text-[#236c4e]">
            <ZapIcon className="h-3.5 w-3.5" />
            <span>{isEn ? "01 · Token-light" : "01 · 省 Token"}</span>
          </p>
          <p className="mt-2 text-[15.5px] font-semibold tracking-[-0.015em] text-ink">
            {isEn ? "Screenshot-free speed" : "免截图也能精准操作"}
          </p>
          <p className="mt-1.5 text-[14px] leading-[1.65] text-ink-secondary">
            {isEn
              ? "Routine controls skip images—fast and economical."
              : "常规操作不传图片，响应极快更省 Token。"}
          </p>
        </div>

        <div>
          <p className="inline-flex items-center gap-1.5 font-mono text-[12px] font-medium text-[#2d6a9f]">
            <EyeIcon className="h-3.5 w-3.5" />
            <span>{isEn ? "02 · Live view" : "02 · 无感跟屏"}</span>
          </p>
          <p className="mt-2 text-[15.5px] font-semibold tracking-[-0.015em] text-ink">
            {isEn ? "Fluid real-time view" : "流畅实时看屏，不卡顿"}
          </p>
          <p className="mt-1.5 text-[14px] leading-[1.65] text-ink-secondary">
            {isEn
              ? "Follows complex screens smoothly without snapshot pauses."
              : "实时跟进复杂画面，告别截图等待。"}
          </p>
        </div>

        <div>
          <p className="inline-flex items-center gap-1.5 font-mono text-[12px] font-medium text-[#236c4e]">
            <MicIcon className="h-3.5 w-3.5" />
            <span>{isEn ? "03 · Right ⌥" : "03 · 右 Option"}</span>
          </p>
          <p className="mt-2 text-[15.5px] font-semibold tracking-[-0.015em] text-ink">
            {isEn ? "Hold to speak anytime" : "按住直接说话，随时插话"}
          </p>
          <p className="mt-1.5 text-[14px] leading-[1.65] text-ink-secondary">
            {isEn
              ? "Speak without opening a window, interrupt mid-task."
              : "免呼出窗口直接开口，随时插话打断。"}
          </p>
        </div>
      </div>

      {/* Seamless 12-column editorial split — zero internal horizontal rules */}
      <div className="mt-14 grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
        <div
          key={`copy-${mode}`}
          className="halo-view-enter flex flex-col justify-between lg:col-span-5"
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
                    className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${
                      isGuide
                        ? "bg-[#2d6a9f]"
                        : "bg-[#236c4e]"
                    }`}
                  />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-8 flex items-center gap-2.5 text-[13.5px] text-ink-muted">
            {isRealtime ? (
              <ActivityIcon className="h-3.5 w-3.5 text-[#236c4e]" />
            ) : isControl ? (
              <ShieldIcon className="h-3.5 w-3.5 text-ink/75" />
            ) : (
              <EyeIcon className="h-3.5 w-3.5 text-ink-secondary" />
            )}
            <span>
              {isRealtime
                ? isEn
                  ? "Hold Right Option to speak · Switch anytime"
                  : "按住右 Option 说话 · 两种模式一键切换"
                : isControl
                  ? dict.modesSection.guardCaption
                  : isEn
                    ? "Click through guides · Zero simulated input"
                    : "光环不挡点击 · 零模拟操作"}
            </span>
          </div>
        </div>

        {/* Interactive Live Virtual Cursor / Visual Guide / Realtime Sky Viewport */}
        <div className="flex flex-col justify-between lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 text-[13.5px] text-ink-muted">
            <span className="inline-flex min-w-0 items-center gap-2 truncate">
              {isRealtime ? (
                <ActivityIcon className="h-3.5 w-3.5 shrink-0 text-[#1f7a5c]" />
              ) : isControl ? (
                <TerminalIcon className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <EyeIcon className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">
                {isRealtime
                  ? realtimeChannel === "ui_tree"
                    ? isEn
                      ? "Screenshot-free mode · Instant & token-light"
                      : "免截图直达 · 速度极快且省 Token"
                    : isEn
                      ? "Fluid live view · Smooth real-time screen awareness"
                      : "流畅实时看屏 · 像真人一样看着界面"
                  : isControl
                    ? isEn
                      ? "Click anywhere below to test the smooth pointer"
                      : "点击下方任意区域，体验丝滑跟随与点击反馈"
                    : isEn
                      ? "Click any button below to preview step highlights"
                      : "点击下方按钮，体验不遮挡操作的屏幕高亮指引"}
              </span>
            </span>

            {isRealtime ? (
              <SmoothTabs
                items={[
                  { id: "ui_tree", label: isEn ? "No-Snapshot" : "免截图极速" },
                  { id: "stream", label: isEn ? "Live View" : "实时看屏" },
                ]}
                value={realtimeChannel}
                onChange={setRealtimeChannel}
                ariaLabel={isEn ? "Live screen mode" : "实时看屏方式"}
                variant="glass"
                size="sm"
              />
            ) : (
              <span className="hidden shrink-0 whitespace-nowrap text-ink-secondary sm:inline">
                {isEn ? "Interactive" : "可点击互动"}
              </span>
            )}
          </div>

          <div
            ref={stageRef}
            onClick={handleStageClick}
            className="relative mt-5 h-[300px] w-full cursor-crosshair overflow-hidden rounded-2xl shadow-[0_14px_38px_-14px_rgba(15,44,88,0.22),0_0_0_0.5px_rgba(17,24,39,0.08)] select-none"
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

            {/* Top-left live status pill inside Realtime stage */}
            {isRealtime ? (
              <div className="pointer-events-none absolute top-3.5 left-3.5 z-20 inline-flex items-center gap-2 rounded-full bg-[#0d1826]/72 px-3 py-1 text-[12px] font-medium text-white/95 ring-1 ring-white/18 backdrop-blur-md">
                <span className="halo-dot-pulse h-1.5 w-1.5 rounded-full bg-[#34d399]" />
                <span>
                  {realtimeChannel === "ui_tree"
                    ? isEn
                      ? "Screenshot-free · Instant · Token-light"
                      : "免截图直达 · 极速响应 · 省 Token"
                    : isEn
                      ? "Fluid live view · Smooth real-time following"
                      : "流畅实时看屏 · 边看边操作"}
                </span>
              </div>
            ) : null}

            {/* Interactive target controls inside the sunlit macOS sky canvas */}
            {SANDBOX_TARGETS.map((target) => {
              const selected = target.id === activeTarget.id;
              const isZeroPixelView = isRealtime && realtimeChannel === "ui_tree";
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
                  className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-[10px] px-4 py-2 font-mono text-[13px] backdrop-blur-md transition-colors duration-200 ${
                    isZeroPixelView && selected
                      ? "border-[1.5px] border-[#34d399] bg-[#0b1822]/80 text-white shadow-[0_0_24px_rgba(52,211,153,0.35)]"
                      : isGuide && selected
                        ? "halo-overlay-ring border-[1.5px] border-white bg-[#111318]/68 text-white"
                        : selected
                          ? "bg-[#111318]/65 text-white shadow-lg"
                          : "bg-[#111318]/44 text-white/90 hover:bg-[#111318]/62 hover:text-white"
                  }`}
                >
                  {/* Clean user-facing target lock pill in screenshot-free mode */}
                  {isZeroPixelView && selected ? (
                    <span className="halo-view-enter pointer-events-none absolute -top-9 left-0 whitespace-nowrap rounded-[7px] bg-[#0b1822]/92 px-2.5 py-1 text-[11.5px] font-medium text-[#6ee7b7] ring-1 ring-[#34d399]/35 shadow-md">
                      {isEn ? "Located instantly · No screenshot" : "免截图已定位 · 极速省 Token"}
                    </span>
                  ) : null}

                  {/* Floating guide step label in Guide Mode */}
                  {isGuide && selected ? (
                    <span className="halo-view-enter pointer-events-none absolute -top-9 left-0 whitespace-nowrap rounded-[7px] bg-[#111318]/92 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-md">
                      {isEn ? target.guideStepEn : target.guideStepZh}
                    </span>
                  ) : null}
                  {isEn ? target.labelEn : target.labelZh}
                </button>
              );
            })}

            {/* Real 120fps halo_cursor.m canvas layer in Control & Realtime Stream modes */}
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
                    ? "Faster response · Lower token cost"
                    : "更快响应 · 更省 Token"
                  : isControl
                    ? isEn
                      ? "Smooth cursor glide · Move mouse to pause"
                      : "流畅跟随 · 动鼠标随时暂停"
                    : isEn
                      ? "Floats cleanly above apps · Never blocks clicks"
                      : "柔和光环轻浮上方 · 不挡原窗口点击"}
              </span>
            </span>
            <span className="font-mono">Esc</span>
          </div>
        </div>
      </div>
    </section>
  );
}
