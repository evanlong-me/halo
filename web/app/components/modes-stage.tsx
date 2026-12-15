"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { EyeIcon, HaloPointerMark, ShieldIcon, TerminalIcon } from "./halo-logo";
import { useI18n } from "./i18n-context";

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
    id: "archive",
    xPct: 24,
    yPct: 36,
    labelZh: "归档截屏",
    labelEn: "Archive screenshots",
    whisperZh: "click · 整理 14 张桌面临时截屏",
    whisperEn: "click · Archive 14 desktop screenshots",
    guideStepZh: "第 1 步 · 点击归档桌面截屏",
    guideStepEn: "Step 1 · Click Archive screenshots",
  },
  {
    id: "permissions",
    xPct: 72,
    yPct: 34,
    labelZh: "屏幕录制",
    labelEn: "Screen Recording",
    whisperZh: "ax_click · 核验系统隐私权限开关",
    whisperEn: "ax_click · Verify privacy toggle",
    guideStepZh: "第 2 步 · 开启屏幕录制权限",
    guideStepEn: "Step 2 · Enable Screen Recording",
  },
  {
    id: "release",
    xPct: 52,
    yPct: 72,
    labelZh: "打包 Halo.app",
    labelEn: "Package Halo.app",
    whisperZh: "run_shell · nsh package --target macos",
    whisperEn: "run_shell · nsh package --target macos",
    guideStepZh: "第 3 步 · 触发本地签包构建",
    guideStepEn: "Step 3 · Run native macOS build",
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
  const [mode, setMode] = useState<"control" | "guide">("control");
  const [activeTargetId, setActiveTargetId] = useState<string>("archive");
  const isControl = mode === "control";
  const isEn = locale === "en";

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const goalRef = useRef({
    x: 140,
    y: 110,
    label: isEn ? "click · Archive 14 desktop screenshots" : "click · 整理 14 张桌面临时截屏",
    clickAt: 0,
  });

  const activeTarget =
    SANDBOX_TARGETS.find((t) => t.id === activeTargetId) ?? SANDBOX_TARGETS[0]!;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    goalRef.current = {
      x: (rect.width * activeTarget.xPct) / 100,
      y: (rect.height * activeTarget.yPct) / 100,
      label: isEn ? activeTarget.whisperEn : activeTarget.whisperZh,
      clickAt: performance.now() / 1000,
    };
  }, [activeTarget, isEn]);

  // Live 120fps halo_cursor.m physics playground inside the Control Mode canvas
  useEffect(() => {
    if (!isControl) return;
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

      // Pure white pointer
      ctx.save();
      drawPointer(ctx, curX, curY, 11.5 * clickScale, tiltDeg);
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 2;
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.restore();

      ctx.save();
      drawPointer(ctx, curX, curY, 11.5 * clickScale, tiltDeg);
      ctx.strokeStyle = "rgba(13,13,18,0.36)";
      ctx.lineWidth = 0.75;
      ctx.stroke();
      ctx.restore();

      // Containerless floating monospace text right beside pointer (+24px, +4px)
      if (g.label) {
        ctx.save();
        ctx.font =
          '500 12px "JetBrains Mono", "Maple Mono NF CN", ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textBaseline = "top";
        const labelW = ctx.measureText(g.label).width;
        const tx = curX + 24 + labelW > w - 12 ? Math.max(12, curX - labelW - 16) : curX + 24;
        const ty = Math.min(h - 22, curY + 4);
        ctx.shadowColor = "rgba(0,0,0,0.9)";
        ctx.shadowBlur = 6;
        ctx.shadowOffsetY = 1;
        ctx.fillStyle = "rgba(247,247,249,0.96)";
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
  }, [isControl]);

  const handleStageClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!isControl || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    goalRef.current = {
      x,
      y,
      label: isEn
        ? `click (${Math.round(x)}, ${Math.round(y)})`
        : `click (${Math.round(x)}, ${Math.round(y)})`,
      clickAt: performance.now() / 1000,
    };
  };

  const title = isControl ? dict.modesSection.controlTitle : dict.modesSection.guideTitle;
  const desc = isControl ? dict.modesSection.controlDesc : dict.modesSection.guideDesc;
  const points = isControl ? dict.modesSection.controlPoints : dict.modesSection.guidePoints;

  return (
    <section
      id="modes"
      data-halo-waypoint="modes"
      className="mx-auto max-w-[1080px] scroll-mt-20 border-t border-white/[0.06] px-4 py-20 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div className="max-w-[600px]">
          <h2 className="halo-display-gradient text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
            {dict.modesSection.heading}
          </h2>
          <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
            {dict.modesSection.body}
          </p>
        </div>

        {/* Silky smooth sliding segmented control */}
        <div
          role="tablist"
          aria-label={dict.modesSection.heading}
          className="relative grid shrink-0 grid-cols-2 self-start rounded-xl bg-white/[0.05] p-1 md:self-auto"
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-lg bg-ink transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{
              transform: isControl ? "translateX(0)" : "translateX(100%)",
            }}
          />
          <button
            role="tab"
            type="button"
            aria-selected={isControl}
            onClick={() => setMode("control")}
            className={`relative z-10 min-w-[116px] rounded-lg px-4 py-2 text-center text-[14px] font-medium transition-colors duration-200 ${
              isControl ? "text-[#09090b]" : "text-ink-secondary hover:text-ink"
            }`}
          >
            {dict.modesSection.controlTab}
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={!isControl}
            onClick={() => setMode("guide")}
            className={`relative z-10 min-w-[116px] rounded-lg px-4 py-2 text-center text-[14px] font-medium transition-colors duration-200 ${
              !isControl ? "text-[#09090b]" : "text-ink-secondary hover:text-ink"
            }`}
          >
            {dict.modesSection.guideTab}
          </button>
        </div>
      </div>

      {/* Containerless Split: Left Editorial + Right Live 120fps Cursor / Overlay Sandbox */}
      <div className="mt-14 grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-0">
        <div
          key={`copy-${mode}`}
          className="halo-view-enter flex flex-col justify-between lg:col-span-5 lg:border-r lg:border-white/[0.06] lg:pr-10"
        >
          <div>
            <h3 className="text-[16px] font-semibold text-ink">{title}</h3>
            <p className="mt-3 text-[16px] leading-[1.68] text-ink-secondary">{desc}</p>
            <ul className="mt-7 space-y-4 text-[16px] leading-[1.58] text-ink-secondary">
              {points.map((pt, idx) => (
                <li key={idx} className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className={`mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                      isControl ? "bg-ink" : "bg-ink-secondary"
                    }`}
                  />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-10 flex items-center gap-2.5 border-t border-white/[0.06] pt-5 font-mono text-[14px] text-ink-muted">
            {isControl ? (
              <ShieldIcon className="h-3.5 w-3.5 text-emerald" />
            ) : (
              <EyeIcon className="h-3.5 w-3.5 text-ink-secondary" />
            )}
            <span>
              {isControl
                ? dict.modesSection.guardCaption
                : isEn
                  ? "Overlay pointerEvents: none · 0 synthetic clicks"
                  : "全屏点击穿透 · 零模拟键鼠事件"}
            </span>
          </div>
        </div>

        {/* Interactive Live Virtual Cursor / Visual Guide Stage */}
        <div className="flex flex-col justify-between lg:col-span-7 lg:pl-10">
          <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] pb-4 font-mono text-[13px] text-ink-muted">
            <span className="inline-flex min-w-0 items-center gap-2 truncate">
              {isControl ? (
                <TerminalIcon className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <EyeIcon className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">
                {isControl
                  ? isEn
                    ? "halo-cursor · Click below for 120fps spring cursor"
                    : "halo-cursor · 点击下方体验 120fps 弹簧鼠标"
                  : isEn
                    ? "overlay · Click targets for click-through ring"
                    : "overlay · 点击下方体验全屏穿透高亮环"}
              </span>
            </span>
            <span className="hidden shrink-0 whitespace-nowrap text-ink-secondary sm:inline">
              {isControl ? "ω = 16.5 · ±6.5°" : "aboveDock"}
            </span>
          </div>

          <div
            ref={stageRef}
            onClick={handleStageClick}
            className="relative mt-5 h-[290px] w-full cursor-crosshair overflow-hidden rounded-2xl bg-white/[0.025] select-none"
          >
            {/* Subtle lunar ambient glow inside the interactive stage */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  "radial-gradient(ellipse 64% 58% at 50% 45%, rgba(255,255,255,0.055) 0%, transparent 74%)",
              }}
            />

            {/* Interactive target controls inside the mini macOS surface */}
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
                        x: (rect.width * target.xPct) / 100,
                        y: (rect.height * target.yPct) / 100,
                        label: isEn ? target.whisperEn : target.whisperZh,
                        clickAt: performance.now() / 1000,
                      };
                    }
                  }}
                  style={{
                    left: `${target.xPct}%`,
                    top: `${target.yPct}%`,
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-[10px] px-4 py-2 font-mono text-[13px] transition-colors duration-200 ${
                    !isControl && selected
                      ? "halo-overlay-ring border-[1.5px] border-white bg-white/[0.1] text-ink"
                      : selected
                        ? "bg-white/[0.09] text-ink"
                        : "bg-white/[0.04] text-ink-secondary hover:bg-white/[0.075] hover:text-ink"
                  }`}
                >
                  {/* Floating -26px guide step label in Guide Mode (exact App.tsx overlay geometry) */}
                  {!isControl && selected ? (
                    <span className="halo-view-enter pointer-events-none absolute -top-9 left-0 whitespace-nowrap rounded-[7px] bg-[#0F0F12]/92 px-2.5 py-1 text-[11.5px] font-medium text-[#F5F5F7]">
                      {isEn ? target.guideStepEn : target.guideStepZh}
                    </span>
                  ) : null}
                  {isEn ? target.labelEn : target.labelZh}
                </button>
              );
            })}

            {/* Real 120fps halo_cursor.m canvas layer in Control Mode */}
            {isControl ? (
              <canvas
                ref={canvasRef}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-10"
              />
            ) : null}
          </div>

          <div className="mt-5 flex items-center justify-between border-t border-white/[0.06] pt-4 text-[14px] text-ink-muted">
            <span className="inline-flex items-center gap-2 text-ink-secondary">
              <HaloPointerMark className="h-4 w-4 text-ink" />
              <span>
                {isControl
                  ? isEn
                    ? "Isolated Mach-O daemon · Invisible to Dock & Cmd+Tab"
                    : "独立 Mach-O 光标进程 · 不占 Dock 与 Cmd+Tab"
                  : isEn
                    ? "Zero synthetic input · Click straight through to apps"
                    : "零模拟输入 · 点击直接穿透下方真实窗口"}
              </span>
            </span>
            <span className="font-mono">Esc</span>
          </div>
        </div>
      </div>
    </section>
  );
}
