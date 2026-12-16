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
    id: "screenshots",
    titleZh: "整理桌面上的截屏与临时文件",
    titleEn: "Organize desktop screenshots and temp files",
    stepCount: 6,
    compactedCount: 0,
    timeZh: "3 分钟前",
    timeEn: "3m ago",
    mode: "control",
    stepsZh: [
      { kind: "user", title: "把桌面上的截屏按月份整理好，临时安装包放到一边" },
      {
        kind: "tool",
        title: "查看桌面窗口与文件列表",
        detail: "找到 14 张截屏图片与 3 个未清理的安装包",
        ok: true,
      },
      {
        kind: "tool",
        title: "创建月份文件夹并安全归档",
        detail: "已整理 14 张截屏至 Desktop/Screenshots/2026-12，未覆盖原有文件",
        ok: true,
      },
      {
        kind: "system",
        title: "检测到你移动了鼠标，已自动暂停",
        detail: "点下方「继续」恢复后续步骤，或按 Esc 结束任务",
      },
    ],
    stepsEn: [
      { kind: "user", title: "Sort desktop screenshots by month and group loose installers" },
      {
        kind: "tool",
        title: "Scan active desktop and files",
        detail: "Found 14 loose screenshots and 3 installer files",
        ok: true,
      },
      {
        kind: "tool",
        title: "Create monthly folder and move safely",
        detail: "Archived 14 screenshots into Desktop/Screenshots/2026-12 with zero overwrites",
        ok: true,
      },
      {
        kind: "system",
        title: "Mouse movement detected, paused automatically",
        detail: "Click Resume below to continue or press Esc to stop",
      },
    ],
  },
  {
    id: "battery",
    titleZh: "排查耗电应用与内存占用",
    titleEn: "Check top battery and memory apps",
    stepCount: 4,
    compactedCount: 0,
    timeZh: "18 分钟前",
    timeEn: "18m ago",
    mode: "control",
    stepsZh: [
      { kind: "user", title: "看看现在是哪些应用在后台最耗电" },
      {
        kind: "tool",
        title: "检查当前活跃应用与后台能耗",
        detail: "已完成实时能耗与内存压力采样",
        ok: true,
      },
      {
        kind: "assistant",
        title: "目前占用最高的是浏览器视频标签页（32%）和云盘同步（14%），其余应用均正常。",
      },
    ],
    stepsEn: [
      { kind: "user", title: "Check which apps are draining the battery most right now" },
      {
        kind: "tool",
        title: "Inspect active apps and energy impact",
        detail: "Sampled live battery usage and memory pressure",
        ok: true,
      },
      {
        kind: "assistant",
        title: "Top usage is coming from a browser video tab (32%) and cloud sync (14%). Everything else is quiet.",
      },
    ],
  },
];

const QUICK_PROMPTS = [
  {
    id: "power",
    icon: "activity" as const,
    labelZh: "查看当前系统资源占用与最耗电应用",
    labelEn: "Check system usage and top battery apps",
    hintZh: "系统",
    hintEn: "System",
    stepsZh: [
      { kind: "tool" as const, title: "查看当前运行应用与能耗排行", detail: "已汇总前 5 个高占用应用", ok: true },
      {
        kind: "assistant" as const,
        title: "当前最耗电的是浏览器视频标签页（32%）与云盘后台同步（14%），内存占用平稳。",
      },
    ],
    stepsEn: [
      { kind: "tool" as const, title: "Check running apps and energy impact", detail: "Ranked top 5 active apps", ok: true },
      {
        kind: "assistant" as const,
        title: "Highest usage right now is a browser video tab (32%) and cloud sync (14%). Memory pressure looks healthy.",
      },
    ],
  },
  {
    id: "vision",
    icon: "eye" as const,
    labelZh: "总结我当前屏幕上打开的内容",
    labelEn: "Summarize what is open on my screen",
    hintZh: "识屏",
    hintEn: "Screen",
    stepsZh: [
      { kind: "tool" as const, title: "理解当前屏幕画面与重点内容", detail: "已识别正在阅读的文档与邮件窗口", ok: true },
      {
        kind: "assistant" as const,
        title: "你正在查看产品发布计划文档，待确认的 3 项事项已为你整理成清单。",
      },
    ],
    stepsEn: [
      { kind: "tool" as const, title: "Read active screen content", detail: "Identified open document and mail window", ok: true },
      {
        kind: "assistant" as const,
        title: "You are reviewing the launch plan document. I extracted the 3 open action items for you.",
      },
    ],
  },
  {
    id: "desktop",
    icon: "folder" as const,
    labelZh: "整理桌面上的截屏与临时文件",
    labelEn: "Organize desktop screenshots and temp files",
    hintZh: "整理",
    hintEn: "Files",
    stepsZh: [
      { kind: "tool" as const, title: "扫描桌面上的截屏与临时文件", detail: "找到 14 张截屏图片，准备按月份分类", ok: true },
      { kind: "assistant" as const, title: "已将 14 张截屏整理到 Desktop/Screenshots/2026-12，桌面现在清爽多了。" },
    ],
    stepsEn: [
      { kind: "tool" as const, title: "Scan desktop screenshots and temp files", detail: "Found 14 screenshots ready to sort by month", ok: true },
      { kind: "assistant" as const, title: "Sorted 14 screenshots into Desktop/Screenshots/2026-12. Your Desktop is tidy now." },
    ],
  },
];

const CORE_PERMISSIONS = [
  { id: "ax", zh: "辅助功能", en: "Accessibility", detailZh: "识别界面按钮并完成流畅点击", detailEn: "Locate controls and interact smoothly" },
  { id: "screen", zh: "屏幕录制", en: "Screen Recording", detailZh: "看懂当前画面并显示引导光环", detailEn: "See screen context and show visual guides" },
  { id: "auto", zh: "应用自动化", en: "App Automation", detailZh: "配合访达、浏览器等日常应用", detailEn: "Work with Finder, browsers, and everyday apps" },
  { id: "disk", zh: "文件与目录", en: "Files & Folders", detailZh: "整理桌面、文稿与下载文件夹", detailEn: "Organize Desktop, Documents, Downloads" },
  { id: "clip", zh: "快捷键与剪贴板", en: "Hotkeys & Clipboard", detailZh: "随时呼出浮窗与快捷粘贴内容", detailEn: "Summon anywhere and paste results" },
];

export function HeroCommandStage() {
  const { locale } = useI18n();
  const isEn = locale === "en";

  const [view, setView] = useState<HudView>("home");
  const [mode, setMode] = useState<AgentMode>("control");
  const [showGuideOverlay, setShowGuideOverlay] = useState(false);
  const [promptInput, setPromptInput] = useState("");
  const [trajectories, setTrajectories] = useState<TrajectoryItem[]>(INITIAL_TRAJECTORIES);
  const [activeTrajectoryId, setActiveTrajectoryId] = useState<string>("screenshots");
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
              ? "在屏幕上定位目标按钮并显示引导光环"
              : "理解当前屏幕画面并规划执行步骤",
          detail:
            mode === "guide"
              ? "已用柔和光环标出点击位置，不会接管你的鼠标"
              : "已识别当前窗口与按钮位置，准备按步骤完成",
          ok: true,
        },
        {
          kind: "assistant",
          title:
            mode === "guide"
              ? "已在屏幕上标出操作步骤，直接点击高亮区域即可继续。"
              : "已为你规划好操作步骤。加入上方候补名单，即可在你的 Mac 上直接运行。",
        },
      ],
      stepsEn: [
        { kind: "user", title: text },
        {
          kind: "tool",
          title:
            mode === "guide"
              ? "Highlight target control on screen"
              : "Understand active screen and plan steps",
          detail:
            mode === "guide"
              ? "Soft guide ring is active without touching your cursor"
              : "Identified active windows and controls to complete the task",
          ok: true,
        },
        {
          kind: "assistant",
          title:
            mode === "guide"
              ? "Step callout is live on screen. Click straight through to continue."
              : "Steps are ready. Join the waitlist above to run Halo on your Mac.",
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
    { id: "trajectory", label: isEn ? "History" : "任务记录" },
    { id: "overlay", label: isEn ? "Visual guide" : "引导标注" },
    { id: "permissions", label: isEn ? "Permissions" : "权限状态" },
    { id: "settings", label: isEn ? "Models" : "模型设置" },
  ] as const;

  return (
    <div
      id="hud-stage"
      data-halo-waypoint="hud"
      className="relative mx-auto w-full scroll-mt-24"
    >
      {/* Full-Width Minimalist Monochrome macOS Studio Display */}
      <div className="halo-desktop-studio relative overflow-hidden rounded-[26px] shadow-[0_40px_110px_-24px_rgba(0,0,0,0.85),0_0_0_0.5px_rgba(255,255,255,0.08)]">
        {/* Subtle breathing monochrome optical studio light behind the frosted HUD */}
        <div
          aria-hidden="true"
          className="halo-studio-aura pointer-events-none absolute top-1/2 left-1/2 h-[620px] w-[620px] -translate-x-1/2 -translate-y-1/2 rounded-full"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-1/2 h-[480px] w-[480px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/[0.045]"
        />

        {/* Translucent macOS Menu Bar */}
        <div className="relative z-10 flex h-9 items-center justify-between border-b border-white/[0.06] bg-black/38 px-4 font-sans text-[12px] text-white/85 backdrop-blur-xl">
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
            <span className="h-2.5 w-px bg-white/15" />
            <span className="text-white/70 tabular-nums">macOS</span>
          </div>
        </div>

        {/* Desktop Workspace Canvas: flanking translucent macOS windows + centered real Halo hudWindow */}
        <div className="relative z-10 px-3 py-8 sm:px-8 sm:py-12 lg:py-16">
          {/* Left Background macOS Finder Window (everyday desktop organization scenario) */}
          <div
            aria-hidden="true"
            className="halo-glass-soft pointer-events-none absolute top-14 left-6 hidden w-[264px] rounded-2xl p-4 text-[12px] text-white/60 lg:block"
          >
            <div className="mb-3 flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-white/18" />
              <span className="h-2.5 w-2.5 rounded-full bg-white/18" />
              <span className="h-2.5 w-2.5 rounded-full bg-white/18" />
              <span className="ml-2 text-[11px] text-white/45">
                {isEn ? "Desktop" : "桌面"}
              </span>
            </div>
            <div className="space-y-2 text-[11.5px]">
              <p className="flex items-center justify-between text-white/82">
                <span className="truncate">Screenshots / 2026-12</span>
                <span className="font-mono text-[10.5px] text-white/45">14</span>
              </p>
              <p className="truncate text-white/55">
                {isEn ? "Q4 Launch Plan.pdf" : "产品发布计划.pdf"}
              </p>
              <p className="truncate text-white/55">
                {isEn ? "Weekly Notes.md" : "本周会议纪要.md"}
              </p>
              <p className="mt-2.5 border-t border-white/[0.06] pt-2 text-[11px] text-white/45">
                {isEn ? "Sorted automatically by Halo" : "已由 Halo 自动分类归档"}
              </p>
            </div>
          </div>

          {/* Right Background macOS System Settings Window */}
          <div
            aria-hidden="true"
            className="halo-glass-soft pointer-events-none absolute right-6 bottom-20 hidden w-[256px] rounded-2xl p-4 text-[12px] text-white/65 lg:block"
          >
            <div className="mb-3 flex items-center justify-between text-[11px] text-white/50">
              <span>{isEn ? "Privacy & Security" : "隐私与安全性"}</span>
              <span>{isEn ? "Ready" : "已就绪"}</span>
            </div>
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span>{isEn ? "Accessibility" : "辅助功能"}</span>
                <span className="h-3.5 w-6 rounded-full bg-white/75" />
              </div>
              <div className="flex items-center justify-between">
                <span>{isEn ? "Screen Recording" : "屏幕录制"}</span>
                <span className="h-3.5 w-6 rounded-full bg-white/75" />
              </div>
              <div className="flex items-center justify-between">
                <span>{isEn ? "Automation" : "应用自动化"}</span>
                <span className="h-3.5 w-6 rounded-full bg-white/75" />
              </div>
            </div>
          </div>

          {/* Guide Mode Click-Through Floating Ring Overlay */}
          {showGuideOverlay ? (
            <div className="halo-view-enter pointer-events-none absolute top-28 right-6 z-20 hidden sm:block lg:right-8">
              <div className="relative">
                <div className="mb-1.5 inline-block rounded-[7px] bg-[#0F0F12]/90 px-2.5 py-1 text-[11.5px] font-medium text-[#F5F5F7] shadow-lg">
                  {isEn ? "Step 1 · Click Switch" : "第 1 步 · 点击此处开关"}
                </div>
                <div className="halo-overlay-ring flex h-12 w-44 items-center justify-between rounded-[10px] border-[1.5px] border-white bg-white/[0.08] px-3 backdrop-blur-xs">
                  <span className="text-[12px] text-white/95">
                    {isEn ? "Screen Recording" : "屏幕录制权限"}
                  </span>
                  <span className="flex h-5 w-9 items-center justify-end rounded-full bg-white/85 p-0.5">
                    <span className="h-4 w-4 rounded-full bg-[#09090b]" />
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
                        ? "Tell Halo what you'd like done…"
                        : "输入想让 Halo 帮你做的事…"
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
                    {/* Recent Tasks */}
                    {trajectories.length > 0 ? (
                      <div className="border-b border-white/[0.05] pb-2">
                        <div className="flex items-center justify-between px-4 pt-3 pb-1.5 text-[11px]">
                          <span className="font-medium text-[#71717A]">
                            {isEn ? "Recent tasks" : "最近任务"}
                          </span>
                          <span className="text-[10.5px] text-[#4B4B55] tabular-nums">
                            {isEn
                              ? `${trajectories.length} saved`
                              : `${trajectories.length} 条记录`}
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
                        {isEn ? "Quick actions" : "常用快捷指令"}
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
                          ? "Paused · You moved the mouse"
                          : "已暂停 · 检测到你移动了鼠标"
                        : isEn
                          ? "Working on your request…"
                          : "正在为你处理中…"}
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
                    {isEn ? "Model settings" : "模型设置"}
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
                      {isEn ? "Auto-resume long tasks" : "长任务自动续接"}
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
                      ? "Visual guide · Click straight through"
                      : "引导标注 · 直接点击下方按钮",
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
                  openTrajectory(trajectories[0]?.id ?? "screenshots", true);
                  dispatchHaloCursorCue({
                    label: isEn
                      ? "Resume previous task anytime"
                      : "随时回看并续跑历史任务",
                    click: true,
                  });
                } else {
                  setShowGuideOverlay(false);
                  setView(id);
                  dispatchHaloCursorCue({
                    label:
                      id === "permissions"
                        ? isEn
                          ? "macOS permissions · 5/5 ready"
                          : "系统授权状态 · 5/5 已就绪"
                        : isEn
                          ? "Model settings · Stored locally"
                          : "模型设置 · 密钥仅存本机",
                    click: true,
                  });
                }
              }}
              ariaLabel={isEn ? "Inspect Halo screens" : "切换体验 Halo 界面"}
              variant="glass"
              size="sm"
              className="halo-glass-soft flex-wrap justify-center"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
