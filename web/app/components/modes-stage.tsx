"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { ActivityIcon, EyeIcon, HaloPointerMark, ShieldIcon, TerminalIcon } from "./halo-logo";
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
            { id: "realtime", label: dict.modesSection.realtimeTab },
            { id: "control", label: dict.modesSection.controlTab },
            { id: "guide", label: dict.modesSection.guideTab },
          ]}
          value={mode}
          onChange={setMode}
          ariaLabel={dict.modesSection.heading}
          variant="pill"
          className="self-start md:self-auto"
        />
      </div>

      {/* 3-Pillar Speed & Token Architecture Strip (concise, scannable at a glance) */}
      <div className="mt-9 grid grid-cols-1 gap-3.5 md:grid-cols-3">
        <div className="halo-studio-surface flex items-start gap-3.5 rounded-[18px] px-5 py-4">
          <span className="mt-0.5 shrink-0 rounded-lg bg-[#1f7a5c]/[0.1] px-2.5 py-1 font-mono text-[12px] font-semibold text-[#1f7a5c]">
            0 px
          </span>
          <div className="min-w-0">
            <p className="text-[14.5px] font-semibold text-ink">
              {isEn ? "Strictly zero-pixel UI tree" : "严格零像素 · 真不采图"}
            </p>
            <p className="mt-1 text-[13px] leading-[1.55] text-ink-secondary">
              {isEn
                ? "Reads native macOS controls directly—instant speed, huge token savings."
                : "直读系统控件与坐标，0 像素上传，极速响应且省下海量视觉 Token。"}
            </p>
          </div>
        </div>

        <div className="halo-studio-surface flex items-start gap-3.5 rounded-[18px] px-5 py-4">
          <span className="mt-0.5 shrink-0 rounded-lg bg-[#2b6cb0]/[0.1] px-2.5 py-1 font-mono text-[12px] font-semibold text-[#2b6cb0]">
            1 FPS
          </span>
          <div className="min-w-0">
            <p className="text-[14.5px] font-semibold text-ink">
              {isEn ? "Seamless video frame stream" : "无感视频帧流 · 0 落盘"}
            </p>
            <p className="mt-1 text-[13px] leading-[1.55] text-ink-secondary">
              {isEn
                ? "ScreenCaptureKit memory stream—no sluggish screenshot-and-wait loop."
                : "ScreenCaptureKit 原生内存流实时看屏，告别截一张等几秒的卡顿。"}
            </p>
          </div>
        </div>

        <div className="halo-studio-surface flex items-start gap-3.5 rounded-[18px] px-5 py-4">
          <span className="mt-0.5 shrink-0 rounded-lg bg-[#1f7a5c]/[0.1] px-2.5 py-1 font-mono text-[12px] font-semibold text-[#1f7a5c]">
            {isEn ? "Right ⌥" : "右 ⌥"}
          </span>
          <div className="min-w-0">
            <p className="text-[14.5px] font-semibold text-ink">
              {isEn ? "Hold to speak · Live barge-in" : "全局按住说话 · 随时插话"}
            </p>
            <p className="mt-1 text-[13px] leading-[1.55] text-ink-secondary">
              {isEn
                ? "Talk anywhere without opening a window, or run full-duplex voice calls."
                : "免呼出窗口直接开口发指令，支持全双工实时语音通话与毫秒级打断。"}
            </p>
          </div>
        </div>
      </div>

      {/* Balanced 12-column Frosted Studio with strictly aligned top & bottom baselines */}
      <div className="halo-studio-surface mt-5 grid grid-cols-1 gap-10 rounded-[24px] p-6 sm:p-10 lg:grid-cols-12 lg:gap-0">
        <div
          key={`copy-${mode}`}
          className="halo-view-enter flex flex-col justify-between lg:col-span-5 lg:border-r lg:border-ink/[0.08] lg:pr-10"
        >
          <div>
            <div className="flex items-center justify-between border-b border-ink/[0.08] pb-4 text-[13.5px] text-ink-muted">
              <span>{activeTabLabel}</span>
              <span className="font-mono text-[12px]">{modeIndex}</span>
            </div>
            <h3 className="mt-5 text-[17px] font-semibold text-ink">{title}</h3>
            <p className="mt-2.5 text-[15.5px] leading-[1.68] text-ink-secondary">{desc}</p>
            <ul className="mt-6 space-y-3.5 text-[15px] leading-[1.58] text-ink-secondary">
              {points.map((pt, idx) => (
                <li key={idx} className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${
                      isGuide
                        ? "bg-[#2b6cb0]"
                        : "bg-[#1f7a5c]"
                    }`}
                  />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-6 flex items-center gap-2.5 border-t border-ink/[0.08] pt-4 text-[14px] text-ink-muted">
            {isRealtime ? (
              <ActivityIcon className="h-3.5 w-3.5 text-[#1f7a5c]" />
            ) : isControl ? (
              <ShieldIcon className="h-3.5 w-3.5 text-ink/75" />
            ) : (
              <EyeIcon className="h-3.5 w-3.5 text-ink-secondary" />
            )}
            <span>
              {isRealtime
                ? isEn
                  ? "Hold Right Option to speak · Switch stream / 0-pixel live"
                  : "按住右 Option 随时说话 · 帧流 / 零像素一键切换"
                : isControl
                  ? dict.modesSection.guardCaption
                  : isEn
                    ? "Click straight through guides · Zero simulated input"
                    : "提示框不挡点击 · 零模拟鼠标操作"}
            </span>
          </div>
        </div>

        {/* Interactive Live Virtual Cursor / Visual Guide / Dual-Channel Realtime Stage */}
        <div className="flex flex-col justify-between lg:col-span-7 lg:pl-10">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/[0.08] pb-4 text-[13.5px] text-ink-muted">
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
                      ? "Strictly 0-pixel AX UI tree · Zero screenshots"
                      : "严格零像素 · 真不采图，仅直读原生 UI 树"
                    : isEn
                      ? "Zero-disk 1 FPS ScreenCaptureKit live frame stream"
                      : "ScreenCaptureKit 1 FPS 无感内存视频帧流"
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
                  { id: "ui_tree", label: isEn ? "0-Pixel" : "严格零像素" },
                  { id: "stream", label: isEn ? "1 FPS Stream" : "无感帧流" },
                ]}
                value={realtimeChannel}
                onChange={setRealtimeChannel}
                ariaLabel={isEn ? "Realtime screen perception channel" : "实时看屏通道切换"}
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

            {/* Top-left live channel telemetry badge inside Realtime stage */}
            {isRealtime ? (
              <div className="pointer-events-none absolute top-3.5 left-3.5 z-20 inline-flex items-center gap-2 rounded-full bg-[#0d1826]/74 px-3 py-1 font-mono text-[11.5px] text-white/95 ring-1 ring-white/18 backdrop-blur-md">
                <span className="halo-dot-pulse h-1.5 w-1.5 rounded-full bg-[#34d399]" />
                <span>
                  {realtimeChannel === "ui_tree"
                    ? isEn
                      ? "0 px uploaded · AXUIElement · Ultra-low tokens"
                      : "0 像素上传 · 真不采图 · 极速省 Token"
                    : isEn
                      ? "ScreenCaptureKit · 1 FPS · 0 Disk I/O"
                      : "ScreenCaptureKit · 1 FPS 内存帧流 · 0 落盘"}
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
                  {/* Floating zero-pixel AXUIElement coordinate pill in Realtime 0-pixel mode */}
                  {isZeroPixelView && selected ? (
                    <span className="halo-view-enter pointer-events-none absolute -top-9 left-0 whitespace-nowrap rounded-[7px] bg-[#0b1822]/92 px-2.5 py-1 font-mono text-[11px] font-medium text-[#6ee7b7] ring-1 ring-[#34d399]/35 shadow-md">
                      {`AXButton · (${Math.round(target.xPct * 12)}, ${Math.round(target.yPct * 7)}) · 0 px`}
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

          <div className="mt-6 flex items-center justify-between border-t border-ink/[0.08] pt-4 text-[14px] text-ink-muted">
            <span className="inline-flex items-center gap-2 text-ink-secondary">
              <HaloPointerMark className="h-4 w-4 text-ink" />
              <span>
                {isRealtime
                  ? isEn
                    ? "Zero screenshot pauses · Instant full-duplex voice & UI tree"
                    : "告别「截图→等待→点击」循环 · 极速响应且大幅省 Token"
                  : isControl
                    ? isEn
                      ? "Smooth cursor glide · Move your mouse anytime to pause"
                      : "流畅跟随与点击反馈 · 动一下鼠标随时暂停"
                    : isEn
                      ? "Guides float cleanly above apps · Never blocks your clicks"
                      : "柔和光环轻浮在界面上方 · 点击直接作用到原窗口"}
              </span>
            </span>
            <span className="font-mono">Esc</span>
          </div>
        </div>
      </div>
    </section>
  );
}
