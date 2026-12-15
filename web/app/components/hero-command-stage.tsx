"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { HALO_PROVIDERS } from "@/lib/halo-catalog";
import {
  ActivityIcon,
  ArrowUpIcon,
  ChevronLeftIcon,
  CopyIcon,
  EyeIcon,
  FolderIcon,
  HaloPointerMark,
  KeyIcon,
  LayersIcon,
  LinkIcon,
  RefreshIcon,
  ShieldIcon,
  SlidersIcon,
  SparkIcon,
  StopIcon,
  TerminalIcon,
  TrashIcon,
} from "./halo-logo";
import { dispatchHaloCursorCue } from "./halo-scroll-cursor";
import { useI18n } from "./i18n-context";
import { HaloScrollArea } from "./scroll";
import { SmoothTabs } from "./smooth-tabs";

type HudView = "home" | "trajectory" | "permissions" | "settings";
type AgentMode = "control" | "guide";

interface TrajectoryStep {
  kind: "user" | "tool" | "assistant" | "system";
  title: string;
  detail?: string;
  ok?: boolean;
}

interface TrajectoryItem {
  id: string;
  titleZh: string;
  titleEn: string;
  stepCount: number;
  compactedCount: number;
  timeZh: string;
  timeEn: string;
  mode: AgentMode;
  stepsZh: TrajectoryStep[];
  stepsEn: TrajectoryStep[];
}

const INITIAL_TRAJECTORIES: TrajectoryItem[] = [
  {
    id: "release",
    titleZh: "发布前签名检查与构建核对",
    titleEn: "Release signing check and build verification",
    stepCount: 18,
    compactedCount: 6,
    timeZh: "3 分钟前",
    timeEn: "3m ago",
    mode: "control",
    stepsZh: [
      { kind: "user", title: "检查 Halo.app 签名状态与核心权限，确认可打包发布" },
      {
        kind: "tool",
        title: "run_shell · codesign --verify --deep .nsh/out/Halo.app",
        detail: "签名有效 · Hardened Runtime 已启用，无沙盒阻塞项",
        ok: true,
      },
      {
        kind: "tool",
        title: "check_permissions · 校验 5 项核心 TCC 权限",
        detail: "辅助功能、屏幕录制、自动化、完整磁盘、剪贴板均已就绪",
        ok: true,
      },
      {
        kind: "assistant",
        title: "Halo.app 签名与 5 项核心权限均已通过校验，可以直接开始公证与归档。",
      },
    ],
    stepsEn: [
      { kind: "user", title: "Verify Halo.app code signing and core permissions before release" },
      {
        kind: "tool",
        title: "run_shell · codesign --verify --deep .nsh/out/Halo.app",
        detail: "Valid signature · Hardened Runtime active, zero sandbox blockers",
        ok: true,
      },
      {
        kind: "tool",
        title: "check_permissions · Inspect 5 core TCC grants",
        detail: "Accessibility, Screen Recording, Automation, Full Disk, Clipboard ready",
        ok: true,
      },
      {
        kind: "assistant",
        title: "Code signature and all 5 core macOS permissions passed. Ready to archive and ship.",
      },
    ],
  },
  {
    id: "screenshots",
    titleZh: "整理桌面上的截屏与临时文件",
    titleEn: "Organize desktop screenshots and temp files",
    stepCount: 6,
    compactedCount: 0,
    timeZh: "14 分钟前",
    timeEn: "14m ago",
    mode: "control",
    stepsZh: [
      { kind: "user", title: "整理桌面上的截屏与临时文件" },
      {
        kind: "tool",
        title: "capture_screen · 读取主屏幕窗口与桌面文件",
        detail: "定位到 14 张截屏与 3 个未清理安装包",
        ok: true,
      },
      {
        kind: "tool",
        title: "run_shell · 归档至 ~/Desktop/Screenshots/2026-12",
        detail: "安全移动 14 个文件，未覆盖任何同名文件",
        ok: true,
      },
      {
        kind: "system",
        title: "检测到物理鼠标移动，已自动交还控制权",
        detail: "点击下方「继续」恢复后续步骤，或按 Esc 结束任务",
      },
    ],
    stepsEn: [
      { kind: "user", title: "Organize desktop screenshots and temporary files" },
      {
        kind: "tool",
        title: "capture_screen · Read main display and Desktop folder",
        detail: "Located 14 loose screenshots and 3 installer archives",
        ok: true,
      },
      {
        kind: "tool",
        title: "run_shell · Move screenshots into ~/Desktop/Screenshots/2026-12",
        detail: "Safely archived 14 files with zero overwrites",
        ok: true,
      },
      {
        kind: "system",
        title: "Physical mouse movement detected, control yielded",
        detail: "Press Resume below to continue or Esc to stop",
      },
    ],
  },
];

const QUICK_PROMPTS = [
  {
    id: "power",
    icon: "activity" as const,
    labelZh: "查看当前系统资源占用与最耗电应用",
    labelEn: "Inspect system resource usage and top power apps",
    hintZh: "系统",
    hintEn: "System",
    stepsZh: [
      { kind: "tool" as const, title: "run_shell · top -l 1 -o cpu -n 5", detail: "采样 CPU 与能耗占比完成", ok: true },
      {
        kind: "assistant" as const,
        title: "当前最耗电进程为 Xcode Indexer（38% CPU）与 Chrome Renderer（16% CPU），内存压力正常。",
      },
    ],
    stepsEn: [
      { kind: "tool" as const, title: "run_shell · top -l 1 -o cpu -n 5", detail: "Sampled live CPU and energy impact", ok: true },
      {
        kind: "assistant" as const,
        title: "Top energy consumers right now are Xcode Indexer (38% CPU) and Chrome Renderer (16% CPU). Memory pressure is green.",
      },
    ],
  },
  {
    id: "vision",
    icon: "eye" as const,
    labelZh: "总结我当前屏幕上打开的内容",
    labelEn: "Summarize what is currently open on my screen",
    hintZh: "视觉",
    hintEn: "Vision",
    stepsZh: [
      { kind: "tool" as const, title: "capture_screen · 抓取当前显示器画面", detail: "已识别 2 个前端编辑器窗口与 1 个终端会话", ok: true },
      {
        kind: "assistant" as const,
        title: "你当前正在编辑 Halo 的 Next.js Waitlist 页面，终端显示 10 项测试全部通过。",
      },
    ],
    stepsEn: [
      { kind: "tool" as const, title: "capture_screen · Capture active display", detail: "Detected 2 editor panes and 1 terminal session", ok: true },
      {
        kind: "assistant" as const,
        title: "You are editing Halo's waitlist frontend while the terminal shows 10/10 unit tests passing.",
      },
    ],
  },
  {
    id: "desktop",
    icon: "folder" as const,
    labelZh: "整理桌面上的截屏与临时文件",
    labelEn: "Organize desktop screenshots and temporary files",
    hintZh: "自动化",
    hintEn: "Automation",
    stepsZh: [
      { kind: "tool" as const, title: "run_shell · find ~/Desktop -maxdepth 1 -name '截屏*'", detail: "找到 14 张截屏文件，准备按月份归档", ok: true },
      { kind: "assistant" as const, title: "已将 14 张截屏归档至 ~/Desktop/Screenshots/2026-12，桌面已清理完毕。" },
    ],
    stepsEn: [
      { kind: "tool" as const, title: "run_shell · find ~/Desktop -maxdepth 1 -name 'Screenshot*'", detail: "Found 14 screenshots ready to sort by month", ok: true },
      { kind: "assistant" as const, title: "Archived 14 screenshots into ~/Desktop/Screenshots/2026-12. Your Desktop is clear." },
    ],
  },
];

const CORE_PERMISSIONS = [
  { id: "ax", zh: "辅助功能", en: "Accessibility", detailZh: "读取 UI 树与模拟精准点击", detailEn: "Read UI tree and drive pointer input" },
  { id: "screen", zh: "屏幕录制", en: "Screen Recording", detailZh: "多模态视觉理解与标注定位", detailEn: "Visual screen understanding & overlay" },
  { id: "auto", zh: "自动化 · AppleEvents", en: "Automation · AppleEvents", detailZh: "控制 Finder、Safari 等原生应用", detailEn: "Automate native macOS applications" },
  { id: "disk", zh: "文件与目录", en: "Files & Folders", detailZh: "整理桌面、文稿与下载目录", detailEn: "Organize Desktop, Documents, Downloads" },
  { id: "clip", zh: "剪贴板与快捷键", en: "Clipboard & Hotkeys", detailZh: "全局 Ctrl+Space 唤起与粘贴", detailEn: "Global Ctrl+Space summon & clipboard" },
];

export function HeroCommandStage() {
  const { locale } = useI18n();
  const isEn = locale === "en";

  const [view, setView] = useState<HudView>("home");
  const [mode, setMode] = useState<AgentMode>("control");
  const [showGuideOverlay, setShowGuideOverlay] = useState(false);
  const [promptInput, setPromptInput] = useState("");
  const [trajectories, setTrajectories] = useState<TrajectoryItem[]>(INITIAL_TRAJECTORIES);
  const [activeTrajectoryId, setActiveTrajectoryId] = useState<string>("release");
  const [runState, setRunState] = useState<"idle" | "running" | "paused">("idle");
  const [visibleSteps, setVisibleSteps] = useState<number>(4);

  // Permissions view interactive state
  const [copiedPath, setCopiedPath] = useState(false);

  // Settings view interactive state
  const [selectedProviderId, setSelectedProviderId] = useState<string>("anthropic");
  const [visionEnabled, setVisionEnabled] = useState(true);
  const [mouseGuard, setMouseGuard] = useState(true);
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<string | null>(null);

  const timersRef = useRef<number[]>([]);
  const seqRef = useRef<number>(1);

  const clearTimers = () => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  };

  useEffect(() => () => clearTimers(), []);

  const activeProvider =
    HALO_PROVIDERS.find((p) => p.id === selectedProviderId) ?? HALO_PROVIDERS[1]!;

  const activeTrajectory =
    trajectories.find((t) => t.id === activeTrajectoryId) ?? trajectories[0]!;

  const openTrajectory = (id: string, animate = false) => {
    clearTimers();
    setActiveTrajectoryId(id);
    setView("trajectory");
    const target = trajectories.find((t) => t.id === id);
    const total = target ? (isEn ? target.stepsEn.length : target.stepsZh.length) : 3;
    if (!animate) {
      setVisibleSteps(total);
      setRunState(id === "screenshots" ? "paused" : "idle");
      return;
    }
    setVisibleSteps(1);
    setRunState("running");
    const t1 = window.setTimeout(() => setVisibleSteps(2), 420);
    const t2 = window.setTimeout(() => {
      setVisibleSteps(total);
      setRunState("idle");
    }, 960);
    timersRef.current.push(t1, t2);
  };

  const launchQuickPrompt = (promptId: string) => {
    const qp = QUICK_PROMPTS.find((q) => q.id === promptId);
    if (!qp) return;
    seqRef.current += 1;
    const newId = `run-${qp.id}-${seqRef.current}`;
    const item: TrajectoryItem = {
      id: newId,
      titleZh: qp.labelZh,
      titleEn: qp.labelEn,
      stepCount: qp.stepsZh.length + 1,
      compactedCount: 0,
      timeZh: "刚刚",
      timeEn: "Just now",
      mode,
      stepsZh: [{ kind: "user", title: qp.labelZh }, ...qp.stepsZh],
      stepsEn: [{ kind: "user", title: qp.labelEn }, ...qp.stepsEn],
    };
    setTrajectories((prev) => [item, ...prev.slice(0, 2)]);
    clearTimers();
    setActiveTrajectoryId(newId);
    setView("trajectory");
    setVisibleSteps(1);
    setRunState("running");
    const t1 = window.setTimeout(() => setVisibleSteps(2), 440);
    const t2 = window.setTimeout(() => {
      setVisibleSteps(3);
      setRunState("idle");
    }, 1050);
    timersRef.current.push(t1, t2);
  };

  const handlePromptSubmit = (e: FormEvent) => {
    e.preventDefault();
    const text = promptInput.trim();
    if (!text) return;
    setPromptInput("");
    seqRef.current += 1;
    const newId = `custom-${seqRef.current}`;
    const item: TrajectoryItem = {
      id: newId,
      titleZh: text,
      titleEn: text,
      stepCount: 3,
      compactedCount: 0,
      timeZh: "刚刚",
      timeEn: "Just now",
      mode,
      stepsZh: [
        { kind: "user", title: text },
        {
          kind: "tool",
          title:
            mode === "guide"
              ? "overlay_highlight · 绘制全屏穿透标注"
              : "capture_screen · 分析当前桌面与窗口树",
          detail:
            mode === "guide"
              ? "已定位目标控件并高亮引导，未模拟键鼠输入"
              : "已通过原生 AppKit + Accessibility 树解析界面结构",
          ok: true,
        },
        {
          kind: "assistant",
          title:
            mode === "guide"
              ? "已在屏幕上标出操作步骤，直接点击高亮区域即可继续。"
              : "已规划好执行路径。加入上方候补名单，即可在你的 Mac 上实际运行。",
        },
      ],
      stepsEn: [
        { kind: "user", title: text },
        {
          kind: "tool",
          title:
            mode === "guide"
              ? "overlay_highlight · Draw click-through guide ring"
              : "capture_screen · Inspect active screen and AX tree",
          detail:
            mode === "guide"
              ? "Target control highlighted with zero synthetic clicks"
              : "Resolved native macOS window hierarchy via AppKit",
          ok: true,
        },
        {
          kind: "assistant",
          title:
            mode === "guide"
              ? "Step callout is live on screen. Click straight through to continue."
              : "Execution plan ready. Join the waitlist above to run Halo natively on your Mac.",
        },
      ],
    };
    setTrajectories((prev) => [item, ...prev.slice(0, 2)]);
    clearTimers();
    setActiveTrajectoryId(newId);
    setView("trajectory");
    setVisibleSteps(1);
    setRunState("running");
    const t1 = window.setTimeout(() => setVisibleSteps(2), 420);
    const t2 = window.setTimeout(() => {
      setVisibleSteps(3);
      setRunState("idle");
    }, 980);
    timersRef.current.push(t1, t2);
  };

  const triggerTestConnection = () => {
    if (testingConn) return;
    setTestingConn(true);
    setConnResult(null);
    const t = window.setTimeout(() => {
      setTestingConn(false);
      setConnResult(isEn ? "Connected (138ms)" : "连接成功 (138ms)");
    }, 520);
    timersRef.current.push(t);
  };

  const renderQuickIcon = (icon: "activity" | "eye" | "folder") => {
    if (icon === "activity") return <ActivityIcon className="h-3.5 w-3.5 shrink-0 text-[#71717A]" />;
    if (icon === "eye") return <EyeIcon className="h-3.5 w-3.5 shrink-0 text-[#71717A]" />;
    return <FolderIcon className="h-3.5 w-3.5 shrink-0 text-[#71717A]" />;
  };

  const currentSteps = isEn ? activeTrajectory.stepsEn : activeTrajectory.stepsZh;
  const overseas = HALO_PROVIDERS.filter((p) => p.region === "global");
  const domestic = HALO_PROVIDERS.filter((p) => p.region !== "global");

  const statusDotColor =
    runState === "running"
      ? "#F5F5F7"
      : runState === "paused"
        ? "#FBBF24"
        : "#34D399";

  const activeTabKey =
    showGuideOverlay && view === "home"
      ? "overlay"
      : view === "home"
        ? "home"
        : view;

  const tabItems = [
    { id: "home", label: isEn ? "Launcher" : "悬浮主页" },
    { id: "trajectory", label: isEn ? "Trajectories" : "Agent 轨迹" },
    { id: "overlay", label: isEn ? "Visual overlay" : "视觉标注层" },
    { id: "permissions", label: isEn ? "Permissions" : "权限中心" },
    { id: "settings", label: isEn ? "BYOK Settings" : "BYOK 设置" },
  ] as const;

  return (
    <div
      id="hud-stage"
      data-halo-waypoint="hud"
      className="relative mx-auto w-full scroll-mt-24"
    >
      {/* Full-Width macOS Pro Display Stage backed by bespoke titanium/sapphire wallpaper */}
      <div className="relative overflow-hidden rounded-[26px] border border-white/[0.11] shadow-[0_40px_110px_-24px_rgba(0,0,0,0.85)]">
        <img
          src="/visuals/macos-desktop-wallpaper.webp"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center select-none"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[#06080f]/35"
        />

        {/* Authentic Translucent macOS Menu Bar */}
        <div className="relative z-10 flex h-9 items-center justify-between border-b border-white/[0.08] bg-black/42 px-4 font-sans text-[12px] text-white/85 backdrop-blur-xl">
          <div className="flex items-center gap-4">
            <span className="font-semibold text-white">Finder</span>
            <span className="hidden text-white/65 sm:inline">{isEn ? "File" : "文件"}</span>
            <span className="hidden text-white/65 sm:inline">{isEn ? "Edit" : "编辑"}</span>
            <span className="hidden text-white/65 sm:inline">{isEn ? "View" : "显示"}</span>
            <span className="hidden text-white/65 md:inline">{isEn ? "Window" : "窗口"}</span>
          </div>
          <div className="flex items-center gap-3.5 font-mono text-[11.5px] text-white/85">
            <span className="inline-flex items-center gap-1.5 text-white">
              <HaloPointerMark className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">⌃Space</span>
            </span>
            <span className="h-2.5 w-px bg-white/20" />
            <span className="text-white/70 tabular-nums">macOS 15</span>
          </div>
        </div>

        {/* Desktop Workspace Canvas: flanking translucent macOS windows + centered real Halo hudWindow */}
        <div className="relative z-10 px-3 py-8 sm:px-8 sm:py-12 lg:py-16">
          {/* Left Background macOS Terminal Window (frosted glass over real wallpaper!) */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-14 left-6 hidden w-[270px] rounded-2xl border border-white/[0.12] bg-[#0b0d14]/65 p-4 font-mono text-[11px] text-white/55 shadow-2xl backdrop-blur-xl lg:block"
          >
            <div className="mb-3 flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
              <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
              <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
              <span className="ml-2 text-[10.5px] text-white/45">zsh — halo</span>
            </div>
            <p className="text-white/70">$ nsh check</p>
            <p className="mt-1 text-emerald/80">✓ rustc + tsc ok (1.4s)</p>
            <p className="mt-2 text-white/70">$ codesign --verify Halo.app</p>
            <p className="mt-1 text-white/45">valid on disk · hardened</p>
            <p className="mt-2 text-white/70">$ ps -o %cpu,comm | head -3</p>
            <p className="mt-1 text-white/45">38.1 Xcode Indexer</p>
            <p className="text-white/45">16.4 Chrome Renderer</p>
          </div>

          {/* Right Background macOS System Settings Window */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-6 bottom-20 hidden w-[260px] rounded-2xl border border-white/[0.12] bg-[#0b0d14]/65 p-4 font-mono text-[11px] text-white/60 shadow-2xl backdrop-blur-xl lg:block"
          >
            <div className="mb-3 flex items-center justify-between text-[10.5px] text-white/55">
              <span>{isEn ? "Privacy & Security" : "隐私与安全性"}</span>
              <span>TCC</span>
            </div>
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span>{isEn ? "Accessibility" : "辅助功能"}</span>
                <span className="h-3.5 w-6 rounded-full bg-emerald/75" />
              </div>
              <div className="flex items-center justify-between">
                <span>{isEn ? "Screen Recording" : "屏幕录制"}</span>
                <span className="h-3.5 w-6 rounded-full bg-emerald/75" />
              </div>
              <div className="flex items-center justify-between">
                <span>{isEn ? "Automation" : "自动化"}</span>
                <span className="h-3.5 w-6 rounded-full bg-emerald/75" />
              </div>
            </div>
          </div>

          {/* Authentic Guide Mode Click-Through Floating Ring Overlay (from App.tsx) */}
          {showGuideOverlay ? (
            <div className="halo-view-enter pointer-events-none absolute top-10 right-6 z-20 hidden sm:block lg:right-10">
              <div className="relative">
                <div className="mb-1.5 inline-block rounded-[7px] bg-[#0F0F12]/92 px-2.5 py-1 font-mono text-[11px] font-medium text-[#F5F5F7] shadow-lg">
                  {isEn ? "Step 1 · Click Switch" : "第 1 步 · 点击此处开关"}
                </div>
                <div className="halo-overlay-ring flex h-12 w-44 items-center justify-between rounded-[10px] border-[1.5px] border-white bg-white/[0.08] px-3 backdrop-blur-xs">
                  <span className="font-mono text-[11.5px] text-white/95">
                    {isEn ? "Screen Recording" : "屏幕录制权限"}
                  </span>
                  <span className="flex h-5 w-9 items-center justify-end rounded-full bg-emerald p-0.5">
                    <span className="h-4 w-4 rounded-full bg-white" />
                  </span>
                </div>
              </div>
            </div>
          ) : null}

          {/* 1:1 Authentic Halo macOS AppKit hudWindow Panel */}
          <div
            className="halo-macos-window relative z-10 mx-auto flex h-[488px] w-full max-w-[560px] flex-col overflow-hidden rounded-[16px] text-left font-mono"
          >
          {/* ================= VIEW: MAIN (LAUNCHER HOME & TRAJECTORY) ================= */}
          {view === "home" || view === "trajectory" ? (
            <>
              {/* Flush Top Command Bar */}
              <form
                onSubmit={handlePromptSubmit}
                className="flex items-center gap-2.5 border-b border-white/[0.085] px-3.5 py-3"
              >
                {view === "trajectory" ? (
                  <button
                    type="button"
                    onClick={() => {
                      clearTimers();
                      setRunState("idle");
                      setView("home");
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[7px] px-2 py-1 text-[11.5px] text-[#A1A1AA] transition-colors duration-150 hover:bg-white/[0.075] hover:text-[#F5F5F7]"
                  >
                    <ChevronLeftIcon className="h-3.5 w-3.5" />
                    <span>{isEn ? "Back" : "列表"}</span>
                  </button>
                ) : (
                  <span className="pl-0.5 text-[#F5F5F7]">
                    <HaloPointerMark className="h-[17px] w-[17px]" />
                  </span>
                )}

                <input
                  type="text"
                  value={promptInput}
                  onChange={(e) => setPromptInput(e.target.value)}
                  placeholder={
                    view === "trajectory"
                      ? isEn
                        ? "Continue conversation, Enter to send…"
                        : "继续对话，回车发送…"
                      : isEn
                        ? "Type a command to launch a new Agent…"
                        : "输入指令，启动新 Agent…"
                  }
                  aria-label={isEn ? "Halo command input preview" : "Halo 指令输入演示"}
                  className="min-w-0 flex-1 bg-transparent py-0.5 text-[13.5px] text-[#F5F5F7] placeholder:text-[#71717A] outline-none"
                />

                <button
                  type={runState === "running" ? "button" : "submit"}
                  onClick={() => {
                    if (runState === "running") {
                      clearTimers();
                      setRunState("idle");
                    }
                  }}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-[7px] px-2.5 py-1.5 text-[11.5px] font-medium transition-colors duration-150 ${
                    runState === "running"
                      ? "bg-[#F87171]/15 text-[#F87171] hover:bg-[#F87171]/25"
                      : promptInput.trim()
                        ? "bg-[#F5F5F7] text-[#09090B] hover:bg-[#E4E4E7]"
                        : "bg-white/[0.065] text-[#A1A1AA] hover:bg-white/[0.13]"
                  }`}
                >
                  {runState === "running" ? (
                    <StopIcon className="h-2.5 w-2.5" />
                  ) : (
                    <ArrowUpIcon className="h-2.5 w-2.5" />
                  )}
                  <span>
                    {runState === "running"
                      ? isEn
                        ? "Stop"
                        : "停止"
                      : isEn
                        ? "Send"
                        : "发送"}
                  </span>
                </button>
              </form>

              {/* Scrollable Containerless Body */}
              <HaloScrollArea axis="y" className="min-h-0 flex-1">
                {view === "home" ? (
                  <div key="home" className="halo-view-enter pb-2.5">
                    {/* Agent Trajectories */}
                    {trajectories.length > 0 ? (
                      <div className="border-b border-white/[0.05] pb-2">
                        <div className="flex items-center justify-between px-4 pt-3 pb-1.5 text-[11px]">
                          <span className="font-medium text-[#71717A]">
                            {isEn ? "Agent Trajectories" : "Agent 轨迹"}
                          </span>
                          <span className="text-[10.5px] text-[#4B4B55] tabular-nums">
                            {isEn
                              ? `${trajectories.length} sessions`
                              : `${trajectories.length} 个会话`}
                          </span>
                        </div>
                        <div className="space-y-0.5 px-2">
                          {trajectories.map((item) => (
                            <div key={item.id} className="group flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openTrajectory(item.id, false)}
                                className="flex min-w-0 flex-1 items-center justify-between gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors duration-150 hover:bg-white/[0.075]"
                              >
                                <span className="flex min-w-0 flex-1 items-center gap-2.5">
                                  <LayersIcon className="h-[13px] w-[13px] shrink-0 text-[#71717A]" />
                                  <span className="truncate text-[12.5px] text-[#F5F5F7]">
                                    {isEn ? item.titleEn : item.titleZh}
                                  </span>
                                </span>
                                <span className="shrink-0 text-[10.5px] text-[#71717A] tabular-nums">
                                  {isEn
                                    ? `${item.stepCount} steps · ${item.timeEn}`
                                    : `${item.stepCount} 步 · ${item.timeZh}`}
                                </span>
                              </button>
                              <button
                                type="button"
                                aria-label={isEn ? "Remove session" : "删除会话"}
                                onClick={() =>
                                  setTrajectories((prev) =>
                                    prev.length > 1 ? prev.filter((x) => x.id !== item.id) : prev,
                                  )
                                }
                                className="rounded-[7px] p-1.5 text-[#4B4B55] transition-colors duration-150 hover:bg-[#F87171]/15 hover:text-[#F87171]"
                              >
                                <TrashIcon className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {/* Quick Prompts (exact 3 prompts from MainView.tsx) */}
                    <div className="flex items-center justify-between px-4 pt-3 pb-1.5 text-[11px]">
                      <span className="font-medium text-[#71717A]">
                        {isEn ? "Minimalist Mac Desktop Agent" : "极简 Mac 桌面操控助手"}
                      </span>
                      <span className="text-[10.5px] text-[#4B4B55]">Ctrl+Space · Esc</span>
                    </div>

                    <div className="space-y-0.5 px-2">
                      {QUICK_PROMPTS.map((qp) => (
                        <button
                          key={qp.id}
                          type="button"
                          onClick={() => launchQuickPrompt(qp.id)}
                          className="flex w-full items-center justify-between gap-2.5 rounded-[8px] px-2.5 py-2.5 text-left transition-colors duration-150 hover:bg-white/[0.075]"
                        >
                          <span className="flex min-w-0 flex-1 items-center gap-2.5">
                            {renderQuickIcon(qp.icon)}
                            <span className="truncate text-[12.5px] text-[#F5F5F7]">
                              {isEn ? qp.labelEn : qp.labelZh}
                            </span>
                          </span>
                          <span className="shrink-0 text-[11px] text-[#71717A]">
                            {isEn ? qp.hintEn : qp.hintZh}
                          </span>
                        </button>
                      ))}
                    </div>

                    {/* Concise Configuration Rows */}
                    <div className="mt-2 border-t border-white/[0.05]">
                      <div className="px-4 pt-3 pb-1.5 text-[11px] font-medium text-[#71717A]">
                        {isEn ? "Configuration" : "配置"}
                      </div>
                      <div className="space-y-0.5 px-2">
                        <button
                          type="button"
                          onClick={() => setView("settings")}
                          className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-left transition-colors duration-150 hover:bg-white/[0.075]"
                        >
                          <span className="flex items-center gap-2.5 text-[12px] text-[#A1A1AA]">
                            <SparkIcon className="h-3.5 w-3.5 text-[#71717A]" />
                            {isEn ? "Model" : "模型"}
                          </span>
                          <span className="truncate text-[11.5px] text-[#F5F5F7]">
                            {activeProvider.shortName} · {activeProvider.defaultModel}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const next = mode === "control" ? "guide" : "control";
                            setMode(next);
                            setShowGuideOverlay(next === "guide");
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-left transition-colors duration-150 hover:bg-white/[0.075]"
                        >
                          <span className="flex items-center gap-2.5 text-[12px] text-[#A1A1AA]">
                            {mode === "guide" ? (
                              <EyeIcon className="h-3.5 w-3.5 text-[#71717A]" />
                            ) : (
                              <TerminalIcon className="h-3.5 w-3.5 text-[#71717A]" />
                            )}
                            {isEn ? "Mode" : "模式"}
                          </span>
                          <span className="text-[11.5px] text-[#F5F5F7]">
                            {mode === "guide"
                              ? isEn
                                ? "Visual observation & overlay"
                                : "仅视觉观察与标注"
                              : isEn
                                ? "Pointer control & automation"
                                : "模拟鼠标与系统自动化"}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* Active Agent Trajectory View */
                  <div key={activeTrajectory.id} className="halo-view-enter">
                    <div className="flex items-center justify-between gap-2.5 border-b border-white/[0.05] px-4 py-2">
                      <span className="flex min-w-0 flex-1 items-center gap-2 text-[11.5px] text-[#A1A1AA]">
                        <LayersIcon className="h-3 w-3 shrink-0 text-[#71717A]" />
                        <span className="truncate">
                          {isEn ? activeTrajectory.titleEn : activeTrajectory.titleZh}
                        </span>
                      </span>
                      <span className="shrink-0 text-[10.5px] text-[#71717A] tabular-nums">
                        {activeTrajectory.compactedCount > 0
                          ? isEn
                            ? `${activeTrajectory.stepCount} steps · ${activeTrajectory.compactedCount} compacted`
                            : `${activeTrajectory.stepCount} 步 · 已压缩 ${activeTrajectory.compactedCount} 条记忆`
                          : isEn
                            ? `${activeTrajectory.stepCount} steps`
                            : `${activeTrajectory.stepCount} 步`}
                      </span>
                    </div>

                    <div>
                      {currentSteps.slice(0, visibleSteps).map((item, idx) => (
                        <div
                          key={idx}
                          className={`halo-view-enter px-4 ${
                            item.kind === "tool"
                              ? "py-2"
                              : "border-b border-white/[0.05] py-3"
                          }`}
                        >
                          {item.kind === "user" ? (
                            <div className="flex items-start gap-2">
                              <span className="pt-0.5 text-[12px] text-[#71717A]">›</span>
                              <p className="text-[13px] leading-5 font-medium text-[#F5F5F7]">
                                {item.title}
                              </p>
                            </div>
                          ) : null}

                          {item.kind === "tool" ? (
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-2">
                                <span className="h-[5px] w-[5px] shrink-0 rounded-full bg-[#34D399]" />
                                <p className="truncate text-[11.5px] text-[#A1A1AA]">
                                  {item.title}
                                </p>
                              </div>
                              {item.detail ? (
                                <p className="pl-3.5 text-[11px] leading-4 text-[#71717A]">
                                  {item.detail}
                                </p>
                              ) : null}
                            </div>
                          ) : null}

                          {item.kind === "assistant" ? (
                            <p className="text-[12.5px] leading-5 text-[#D4D4D8]">{item.title}</p>
                          ) : null}

                          {item.kind === "system" ? (
                            <div className="space-y-0.5">
                              <p className="text-[12px] font-medium text-[#FBBF24]">
                                {item.title}
                              </p>
                              {item.detail ? (
                                <p className="text-[11px] leading-4 text-[#A1A1AA]">
                                  {item.detail}
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </HaloScrollArea>

              {/* Active Run / Pause Inline Strip (exact match to MainView.tsx) */}
              {view === "trajectory" && (runState === "running" || runState === "paused") ? (
                <div className="flex items-center justify-between gap-2 border-t border-white/[0.085] px-4 py-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span
                      className="halo-dot-pulse h-[5px] w-[5px] shrink-0 rounded-full"
                      style={{
                        backgroundColor: runState === "paused" ? "#FBBF24" : "#F5F5F7",
                      }}
                    />
                    <span className="truncate text-[11.5px] text-[#A1A1AA]">
                      {runState === "paused"
                        ? isEn
                          ? "Paused by cursor guard"
                          : "已暂停 · 鼠标接管保护已触发"
                        : isEn
                          ? "Executing native macOS tool…"
                          : "正在调用原生 macOS 工具…"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {runState === "paused" ? (
                      <button
                        type="button"
                        onClick={() => setRunState("idle")}
                        className="rounded-[7px] bg-[#F5F5F7] px-2.5 py-1 text-[11px] font-semibold text-[#09090B] transition-colors duration-150 hover:bg-[#E4E4E7]"
                      >
                        {isEn ? "Resume" : "继续"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        clearTimers();
                        setRunState("idle");
                      }}
                      className="rounded-[7px] bg-[#F87171]/15 px-2.5 py-1 text-[11px] font-medium text-[#F87171] transition-colors duration-150 hover:bg-[#F87171]/25"
                    >
                      {isEn ? "Stop" : "停止"}
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Raycast/Halo Signature Flush Bottom Action Footer Bar */}
              <div className="flex items-center justify-between border-t border-white/[0.085] bg-white/[0.03] px-2.5 py-2">
                <div className="flex items-center gap-2 pl-1.5">
                  <span className="flex items-center gap-1.5">
                    <span
                      className={`h-[5px] w-[5px] rounded-full ${
                        runState !== "idle" ? "halo-dot-pulse" : ""
                      }`}
                      style={{ backgroundColor: statusDotColor }}
                    />
                    <span className="text-[12px] font-semibold text-[#F5F5F7]">Halo</span>
                  </span>

                  <span aria-hidden="true" className="h-3 w-px bg-white/[0.085]" />

                  <button
                    type="button"
                    onClick={() => {
                      const next = mode === "control" ? "guide" : "control";
                      setMode(next);
                      setShowGuideOverlay(next === "guide");
                    }}
                    className="inline-flex items-center gap-1.5 rounded-[7px] px-2 py-1 text-[11.5px] font-medium text-[#F5F5F7] transition-colors duration-150 hover:bg-white/[0.075]"
                  >
                    <span
                      className="h-[5px] w-[5px] rounded-full"
                      style={{
                        backgroundColor: mode === "guide" ? "#A1A1AA" : "#F5F5F7",
                      }}
                    />
                    <span>
                      {mode === "guide"
                        ? isEn
                          ? "Guide"
                          : "引导"
                        : isEn
                          ? "Control"
                          : "接管"}
                    </span>
                  </button>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setView("permissions")}
                    className="inline-flex items-center gap-1.5 rounded-[7px] px-2 py-1 text-[11.5px] text-[#A1A1AA] tabular-nums transition-colors duration-150 hover:bg-white/[0.075] hover:text-[#F5F5F7]"
                  >
                    <ShieldIcon className="h-3 w-3 text-[#34D399]" />
                    <span>{isEn ? "Perms 5/5" : "权限 5/5"}</span>
                  </button>

                  <span aria-hidden="true" className="h-3 w-px bg-white/[0.085]" />

                  <button
                    type="button"
                    onClick={() => setView("settings")}
                    className="inline-flex items-center gap-1.5 rounded-[7px] px-2 py-1 text-[11.5px] text-[#A1A1AA] transition-colors duration-150 hover:bg-white/[0.075] hover:text-[#F5F5F7]"
                  >
                    <SlidersIcon className="h-3 w-3" />
                    <span>{isEn ? "Settings" : "设置"}</span>
                  </button>
                </div>
              </div>
            </>
          ) : null}

          {/* ================= VIEW: REAL PERMISSIONS CENTER (PermissionsView.tsx) ================= */}
          {view === "permissions" ? (
            <div key="permissions" className="halo-view-enter flex h-full flex-col">
              <div className="flex items-center justify-between border-b border-white/[0.085] px-2.5 py-2.5">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setView("home")}
                    className="inline-flex items-center gap-1 rounded-[7px] px-2 py-1 text-[11.5px] text-[#A1A1AA] transition-colors duration-150 hover:bg-white/[0.075] hover:text-[#F5F5F7]"
                  >
                    <ChevronLeftIcon className="h-3.5 w-3.5" />
                    <span>{isEn ? "Back" : "返回"}</span>
                  </button>
                  <span className="text-[11.5px] text-[#4B4B55]">/</span>
                  <span className="text-[12.5px] font-semibold text-[#F5F5F7]">
                    {isEn ? "macOS Permissions Center" : "macOS 权限中心"}
                  </span>
                </div>
                <span className="pr-1.5 text-[11px] text-[#34D399] tabular-nums">5/5</span>
              </div>

              <HaloScrollArea axis="y" className="min-h-0 flex-1">
                {/* 5-segment HairlineProgress strip */}
                <div className="border-b border-white/[0.085] px-4 py-3">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[12px] font-medium text-[#F5F5F7] tabular-nums">
                      {isEn ? "Core permissions 5/5" : "核心权限 5/5"}
                    </span>
                    <span className="text-[10.5px] text-[#71717A]">
                      {isEn ? "Live sync" : "自动同步"}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center gap-1">
                    {[0, 1, 2, 3, 4].map((idx) => (
                      <span key={idx} className="h-[2px] flex-1 rounded-full bg-[#34D399]" />
                    ))}
                  </div>
                </div>

                {/* Runtime process path row */}
                <div className="border-b border-white/[0.085] px-4 py-2.5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
                      <TerminalIcon className="h-3 w-3" />
                      {isEn ? "Authorized binary" : "授权进程"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setCopiedPath(true);
                        const t = window.setTimeout(() => setCopiedPath(false), 1600);
                        timersRef.current.push(t);
                      }}
                      className="inline-flex items-center gap-1 rounded-[7px] px-2 py-0.5 text-[11px] text-[#A1A1AA] transition-colors duration-150 hover:bg-white/[0.075] hover:text-[#F5F5F7]"
                    >
                      <CopyIcon className="h-2.5 w-2.5" />
                      <span>
                        {copiedPath
                          ? isEn
                            ? "Copied"
                            : "已复制"
                          : isEn
                            ? "Copy path"
                            : "复制路径"}
                      </span>
                    </button>
                  </div>
                  <p className="mt-1 truncate text-[10.5px] text-[#A1A1AA]">
                    /Applications/Halo.app
                  </p>
                </div>

                {/* Core permissions hairline list */}
                <div className="px-4 pt-3 pb-1.5 text-[11px] font-medium text-[#71717A]">
                  {isEn ? "Core permissions" : "核心权限"}
                </div>
                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  {CORE_PERMISSIONS.map((perm) => (
                    <div
                      key={perm.id}
                      className="flex items-center justify-between gap-3 px-4 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="h-[5px] w-[5px] shrink-0 rounded-full bg-[#34D399]" />
                          <span className="text-[12px] font-medium text-[#F5F5F7]">
                            {isEn ? perm.en : perm.zh}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate pl-3.5 text-[10.5px] text-[#71717A]">
                          {isEn ? perm.detailEn : perm.detailZh}
                        </p>
                      </div>
                      <span className="shrink-0 text-[11px] font-medium text-[#34D399]">
                        {isEn ? "Ready" : "已就绪"}
                      </span>
                    </div>
                  ))}
                </div>
              </HaloScrollArea>

              <div className="flex items-center justify-between border-t border-white/[0.085] bg-white/[0.03] px-2.5 py-2">
                <button
                  type="button"
                  onClick={() => setView("home")}
                  className="inline-flex items-center gap-1.5 rounded-[7px] px-2 py-1 text-[11.5px] text-[#A1A1AA] transition-colors duration-150 hover:bg-white/[0.075] hover:text-[#F5F5F7]"
                >
                  <RefreshIcon className="h-3 w-3" />
                  <span>{isEn ? "Refresh" : "刷新"}</span>
                </button>
                <span className="rounded-[8px] bg-[#F5F5F7] px-3 py-1 text-[11.5px] font-semibold text-[#09090B]">
                  {isEn ? "Grant all core" : "一键拉满核心权限"}
                </span>
              </div>
            </div>
          ) : null}

          {/* ================= VIEW: REAL BYOK SETTINGS (SettingsView.tsx) ================= */}
          {view === "settings" ? (
            <div key="settings" className="halo-view-enter flex h-full flex-col">
              <div className="flex items-center justify-between border-b border-white/[0.085] px-2.5 py-2.5">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setView("home")}
                    className="inline-flex items-center gap-1 rounded-[7px] px-2 py-1 text-[11.5px] text-[#A1A1AA] transition-colors duration-150 hover:bg-white/[0.075] hover:text-[#F5F5F7]"
                  >
                    <ChevronLeftIcon className="h-3.5 w-3.5" />
                    <span>{isEn ? "Back" : "返回"}</span>
                  </button>
                  <span className="text-[11.5px] text-[#4B4B55]">/</span>
                  <span className="text-[12.5px] font-semibold text-[#F5F5F7]">
                    {isEn ? "Models & BYOK" : "模型与 BYOK 设置"}
                  </span>
                </div>
                <span className="pr-1.5 text-[10.5px] text-[#71717A]">
                  {isEn ? "Local storage" : "本地存储"}
                </span>
              </div>

              <HaloScrollArea axis="y" className="min-h-0 flex-1">
                {/* Provider pill groups */}
                <div className="border-b border-white/[0.085] pb-2.5">
                  <div className="px-4 pt-2.5 pb-1.5 text-[11px] font-medium text-[#71717A]">
                    {isEn ? "Global frontier" : "海外主流厂家"}
                  </div>
                  <div className="flex flex-wrap gap-1 px-2.5">
                    {overseas.map((p) => {
                      const active = p.id === selectedProviderId;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setSelectedProviderId(p.id);
                            setConnResult(null);
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[11.5px] transition-colors duration-150 ${
                            active
                              ? "bg-white/[0.13] font-medium text-[#F5F5F7]"
                              : "text-[#A1A1AA] hover:bg-white/[0.075] hover:text-[#F5F5F7]"
                          }`}
                        >
                          <span className="h-[4.5px] w-[4.5px] rounded-full bg-[#34D399]" />
                          {p.shortName}
                        </button>
                      );
                    })}
                  </div>

                  <div className="px-4 pt-2.5 pb-1.5 text-[11px] font-medium text-[#71717A]">
                    {isEn ? "China vision & Local" : "国内厂家 & 自定义"}
                  </div>
                  <div className="flex flex-wrap gap-1 px-2.5">
                    {domestic.map((p) => {
                      const active = p.id === selectedProviderId;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setSelectedProviderId(p.id);
                            setConnResult(null);
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[11.5px] transition-colors duration-150 ${
                            active
                              ? "bg-white/[0.13] font-medium text-[#F5F5F7]"
                              : "text-[#A1A1AA] hover:bg-white/[0.075] hover:text-[#F5F5F7]"
                          }`}
                        >
                          {p.shortName}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Inline key-value inspector rows */}
                <div className="divide-y divide-white/[0.05] border-b border-white/[0.085]">
                  <div className="flex items-center justify-between px-4 py-2">
                    <span className="text-[12.5px] font-semibold text-[#F5F5F7]">
                      {activeProvider.name}
                    </span>
                    <span className="text-[11px] text-[#71717A]">{activeProvider.protocol}</span>
                  </div>
                  <div className="flex items-center gap-2.5 px-4 py-2 text-[11.5px]">
                    <span className="flex w-24 shrink-0 items-center gap-1.5 text-[#71717A]">
                      <KeyIcon className="h-3 w-3" />
                      API Key
                    </span>
                    <span className="truncate text-[#F5F5F7]">sk-••••••••••••••</span>
                  </div>
                  <div className="flex items-center gap-2.5 px-4 py-2 text-[11.5px]">
                    <span className="flex w-24 shrink-0 items-center gap-1.5 text-[#71717A]">
                      <SparkIcon className="h-3 w-3" />
                      {isEn ? "Model" : "模型"}
                    </span>
                    <span className="truncate text-[#F5F5F7]">{activeProvider.defaultModel}</span>
                  </div>
                  <div className="flex items-center gap-2.5 px-4 py-2 text-[11.5px]">
                    <span className="flex w-24 shrink-0 items-center gap-1.5 text-[#71717A]">
                      <LinkIcon className="h-3 w-3" />
                      Base URL
                    </span>
                    <span className="truncate text-[#A1A1AA]">{activeProvider.endpointHost}</span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2 text-[11.5px]">
                    <span className="flex items-center gap-1.5 text-[#A1A1AA]">
                      <EyeIcon className="h-3 w-3 text-[#71717A]" />
                      {isEn ? "Vision" : "视觉识图"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setVisionEnabled((v) => !v)}
                      className="inline-flex items-center gap-1.5 rounded-[7px] px-2 py-0.5 text-[#F5F5F7] transition-colors duration-150 hover:bg-white/[0.075]"
                    >
                      <span
                        className="h-[5px] w-[5px] rounded-full"
                        style={{ backgroundColor: visionEnabled ? "#34D399" : "#71717A" }}
                      />
                      {visionEnabled
                        ? isEn
                          ? "Enabled"
                          : "已开启"
                        : isEn
                          ? "Text only"
                          : "仅文本"}
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-white/[0.05]">
                  <div className="flex items-center justify-between px-4 py-2 text-[11.5px]">
                    <span className="flex items-center gap-1.5 text-[#A1A1AA]">
                      <ShieldIcon className="h-3 w-3 text-[#71717A]" />
                      {isEn ? "Mouse takeover guard" : "鼠标接管保护"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setMouseGuard((v) => !v)}
                      className="inline-flex items-center gap-1.5 rounded-[7px] px-2 py-0.5 text-[#F5F5F7] transition-colors duration-150 hover:bg-white/[0.075]"
                    >
                      <span
                        className="h-[5px] w-[5px] rounded-full"
                        style={{ backgroundColor: mouseGuard ? "#34D399" : "#71717A" }}
                      />
                      {mouseGuard ? (isEn ? "On" : "开启") : isEn ? "Off" : "关闭"}
                    </button>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2 text-[11.5px]">
                    <span className="flex items-center gap-1.5 text-[#A1A1AA]">
                      <LayersIcon className="h-3 w-3 text-[#71717A]" />
                      {isEn ? "Context & steps" : "上下文与步数"}
                    </span>
                    <span className="inline-flex items-center gap-1.5 pr-1 text-[#F5F5F7]">
                      <span className="h-[5px] w-[5px] rounded-full bg-[#34D399]" />
                      {isEn ? "Unlimited · Auto-compact" : "无限步数 · 自动滚动压缩"}
                    </span>
                  </div>
                </div>
              </HaloScrollArea>

              <div className="flex items-center justify-between border-t border-white/[0.085] bg-white/[0.03] px-2.5 py-2">
                <span
                  className={`pl-1.5 text-[11px] ${
                    connResult ? "text-[#34D399]" : "text-[#71717A]"
                  }`}
                >
                  {connResult ?? (isEn ? "Auto-saved" : "自动保存")}
                </span>
                <button
                  type="button"
                  disabled={testingConn}
                  onClick={triggerTestConnection}
                  className="rounded-[8px] bg-[#F5F5F7] px-3 py-1 text-[11.5px] font-semibold text-[#09090B] transition-colors duration-150 hover:bg-[#E4E4E7] disabled:opacity-60"
                >
                  {testingConn
                    ? isEn
                      ? "Testing…"
                      : "测试中…"
                    : isEn
                      ? "Test connection"
                      : "测试连接"}
                </button>
              </div>
            </div>
          ) : null}
        </div>

          {/* Smooth spring-gliding view switcher rail below the real HUD */}
          <div className="mt-8 flex justify-center">
            <SmoothTabs
              items={tabItems}
              value={activeTabKey}
              onChange={(id) => {
                if (id === "overlay") {
                  setView("home");
                  setMode("guide");
                  setShowGuideOverlay(true);
                  dispatchHaloCursorCue({
                    label: isEn
                      ? "overlay_highlight · Guide ring active"
                      : "overlay_highlight · 穿透标注层已激活",
                    click: true,
                  });
                } else if (id === "home") {
                  setView("home");
                  setShowGuideOverlay(false);
                  dispatchHaloCursorCue({
                    label: isEn ? "⌃Space · Halo Launcher" : "⌃Space · Halo 悬浮主页",
                    click: true,
                  });
                } else if (id === "trajectory") {
                  setShowGuideOverlay(false);
                  openTrajectory(trajectories[0]?.id ?? "release", true);
                  dispatchHaloCursorCue({
                    label: isEn
                      ? "load_trajectory · 18 steps"
                      : "load_trajectory · 恢复 18 步轨迹",
                    click: true,
                  });
                } else {
                  setShowGuideOverlay(false);
                  setView(id);
                  dispatchHaloCursorCue({
                    label:
                      id === "permissions"
                        ? isEn
                          ? "check_permissions · 5/5 ready"
                          : "check_permissions · 核心权限 5/5"
                        : isEn
                          ? "byok_settings · Local storage"
                          : "byok_settings · 本地模型设置",
                    click: true,
                  });
                }
              }}
              ariaLabel={isEn ? "Inspect Halo screens" : "切换体验 Halo 真实界面"}
              variant="glass"
              size="sm"
              className="flex-wrap justify-center border border-white/[0.12] bg-[#090b12]/72 shadow-xl backdrop-blur-2xl"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
