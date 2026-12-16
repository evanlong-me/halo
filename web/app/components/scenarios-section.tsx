"use client";

import { useState } from "react";
import { ActivityIcon, EyeIcon, FolderIcon, HaloPointerMark, ShieldIcon } from "./halo-logo";
import { dispatchHaloCursorCue } from "./halo-scroll-cursor";
import { useI18n } from "./i18n-context";
import { SkyBackdrop } from "./sky-backdrop";
import { SmoothTabs } from "./smooth-tabs";

type ScenarioId = "desktop" | "battery" | "summary" | "setup";

interface ScenarioItem {
  id: ScenarioId;
  tabZh: string;
  tabEn: string;
  tagZh: string;
  tagEn: string;
  promptZh: string;
  promptEn: string;
  outcomeZh: string;
  outcomeEn: string;
  highlightsZh: readonly [string, string, string];
  highlightsEn: readonly [string, string, string];
  cueZh: string;
  cueEn: string;
}

const SCENARIOS: readonly ScenarioItem[] = [
  {
    id: "desktop",
    tabZh: "文件整理",
    tabEn: "Desktop tidy",
    tagZh: "日常自动化",
    tagEn: "Everyday automation",
    promptZh: "“把桌面上的截屏按月份整理好，临时安装包放到一边”",
    promptEn: "“Sort my desktop screenshots by month and group loose installers”",
    outcomeZh:
      "Halo 会看懂当前桌面上的零散文件，自动按日期归类整理，并保留原有命名不覆盖重要资料。",
    outcomeEn:
      "Halo sees the loose files on your desktop, sorts them neatly by month, and keeps every existing file untouched.",
    highlightsZh: [
      "自动识别截屏与临时安装包",
      "按月份归档，零误删零覆盖",
      "动一下鼠标随时暂停并接管",
    ],
    highlightsEn: [
      "Recognizes screenshots and loose installers",
      "Sorts by month with zero overwrites",
      "Move your mouse anytime to pause",
    ],
    cueZh: "零散截屏一句话归档",
    cueEn: "Tidy desktop screenshots in one line",
  },
  {
    id: "battery",
    tabZh: "能耗排查",
    tabEn: "Battery check",
    tagZh: "系统状态",
    tagEn: "System insight",
    promptZh: "“看看现在是哪些应用在后台最耗电，内存还够用吗？”",
    promptEn: "“Which apps are draining my battery right now, and how is memory?”",
    outcomeZh:
      "无需翻找复杂监控面板，直接帮你汇总高占用应用与内存压力，一眼看清卡顿和发热源头。",
    outcomeEn:
      "Skip digging through system monitors. Get a plain-language summary of top power-hungry apps and memory pressure in seconds.",
    highlightsZh: [
      "秒级定位高耗电与高占用应用",
      "用大白话直接给出排查结论",
      "轻巧常驻，几乎不占系统资源",
    ],
    highlightsEn: [
      "Spots power-hungry apps in seconds",
      "Clear plain-language summary",
      "Lightweight menu-bar presence",
    ],
    cueZh: "一眼揪出后台耗电大户",
    cueEn: "Spot battery drainers at a glance",
  },
  {
    id: "summary",
    tabZh: "屏幕总结",
    tabEn: "Screen summary",
    tagZh: "视觉理解",
    tagEn: "Visual context",
    promptZh: "“总结我当前屏幕上打开的方案文档，把待办事项列出来”",
    promptEn: "“Summarize the proposal open on my screen and list the action items”",
    outcomeZh:
      "不用反复复制粘贴，直接理解你眼前打开的长文档、网页或邮件窗口，提炼重点与待办清单。",
    outcomeEn:
      "No copying and pasting across windows. Halo reads the document, webpage, or email right in front of you and distills next steps.",
    highlightsZh: [
      "跨窗口直接看懂屏幕内容",
      "自动提炼核心结论与待办清单",
      "支持随时接着上一步继续追问",
    ],
    highlightsEn: [
      "Reads content directly across windows",
      "Distills key takeaways and next steps",
      "Resume the conversation anytime later",
    ],
    cueZh: "不用复制粘贴，直接读懂屏幕",
    cueEn: "Understand your screen without copy-paste",
  },
  {
    id: "setup",
    tabZh: "引导设置",
    tabEn: "Guided setup",
    tagZh: "屏幕指路",
    tagEn: "Visual guidance",
    promptZh: "“带我一步步开启新软件的屏幕权限，不要替我点”",
    promptEn: "“Walk me through enabling permissions for this app without clicking for me”",
    outcomeZh:
      "面对陌生软件或敏感系统设置，Halo 只在屏幕对应按钮上浮现柔和光环指路，点击权始终在你手里。",
    outcomeEn:
      "For unfamiliar apps or sensitive settings, Halo simply highlights each button with a soft non-blocking ring while you stay in full control.",
    highlightsZh: [
      "只画圈提示，不模拟任何鼠标点击",
      "提示光环不挡操作，直接点击原按钮",
      "跟着你的每一步操作自动更新指引",
    ],
    highlightsEn: [
      "Highlights steps without touching your cursor",
      "Click straight through soft guide rings",
      "Advances automatically as you go",
    ],
    cueZh: "敏感设置只指路，不替你乱点",
    cueEn: "Gentle visual guides for sensitive settings",
  },
];

export function ScenariosSection() {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const [activeId, setActiveId] = useState<ScenarioId>("desktop");

  const active = SCENARIOS.find((s) => s.id === activeId) ?? SCENARIOS[0]!;

  const renderIcon = (id: ScenarioId) => {
    if (id === "desktop") return <FolderIcon className="h-4 w-4 text-ink" />;
    if (id === "battery") return <ActivityIcon className="h-4 w-4 text-ink" />;
    if (id === "summary") return <EyeIcon className="h-4 w-4 text-ink" />;
    return <ShieldIcon className="h-4 w-4 text-ink" />;
  };

  return (
    <section
      id="scenarios"
      data-halo-waypoint="scenarios"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-20 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div className="max-w-[600px]">
          <h2 className="halo-display-ink text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
            {isEn ? "Say what you need, naturally" : "一句话，搞定 Mac 上的日常琐事"}
          </h2>
          <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
            {isEn
              ? "From sorting messy desktops to reading what is on your screen, Halo fits quietly into the way you already work."
              : "无需复杂命令，像交代同事一样说出想法，让重复的桌面操作轻盈顺手。"}
          </p>
        </div>

        <SmoothTabs
          items={SCENARIOS.map((s) => ({ id: s.id, label: isEn ? s.tabEn : s.tabZh }))}
          value={activeId}
          onChange={(next) => {
            setActiveId(next);
            const target = SCENARIOS.find((s) => s.id === next);
            if (target) {
              dispatchHaloCursorCue({
                label: isEn ? target.cueEn : target.cueZh,
                click: true,
              });
            }
          }}
          ariaLabel={isEn ? "Everyday Halo scenarios" : "Halo 常见使用场景"}
          variant="pill"
          className="flex-wrap self-start md:self-auto"
        />
      </div>

      {/* Sunlit Sky Editorial Scenario Stage (pure concept storytelling, zero app UI exposed) */}
      <div className="relative mt-12 overflow-hidden rounded-[26px] shadow-[0_32px_88px_-28px_rgba(15,44,88,0.24),0_0_0_0.5px_rgba(17,24,39,0.08)]">
        <SkyBackdrop
          src="/visuals/macos-sky-clouds.webp"
          objectPosition="bottom"
          driftVariant="b"
          parallax={14}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(16,46,90,0.14) 0%, rgba(16,46,90,0.06) 50%, rgba(16,38,52,0.24) 100%)",
          }}
        />

        <div className="relative z-10 px-5 py-10 sm:px-10 sm:py-14 lg:px-14 lg:py-16">
          <div
            key={active.id}
            className="halo-view-enter grid grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-10"
          >
            {/* Left: Natural-language prompt bubble floating over clear sky */}
            <div className="lg:col-span-7">
              <div className="inline-flex items-center gap-2 rounded-full bg-white/82 px-3.5 py-1.5 text-[13px] font-medium text-ink shadow-sm backdrop-blur-xl">
                {renderIcon(active.id)}
                <span>{isEn ? active.tagEn : active.tagZh}</span>
              </div>

              <p className="mt-6 text-balance text-[clamp(1.5rem,3vw,2.25rem)] leading-[1.28] font-semibold tracking-[-0.03em] text-white drop-shadow-[0_2px_20px_rgba(14,42,82,0.28)]">
                {isEn ? active.promptEn : active.promptZh}
              </p>

              <p className="mt-4 max-w-[50ch] text-[15.5px] leading-[1.72] text-white/92 drop-shadow-[0_1px_12px_rgba(14,42,82,0.26)]">
                {isEn ? active.outcomeEn : active.outcomeZh}
              </p>
            </div>

            {/* Right: Clean frosted milk-glass summary card (no real app chrome) */}
            <div className="halo-glass-light rounded-[22px] p-6 sm:p-7 lg:col-span-5">
              <div className="flex items-center justify-between border-b border-ink/[0.08] pb-4 text-[13px] text-ink-muted">
                <span className="inline-flex items-center gap-2 font-medium text-ink">
                  <HaloPointerMark className="h-4 w-4 text-ink" />
                  <span>{isEn ? "How Halo helps" : "Halo 如何协助你"}</span>
                </span>
                <span className="font-mono text-[12px]">⌃Space</span>
              </div>

              <ul className="mt-5 space-y-3.5 text-[15px] leading-[1.6] text-ink-secondary">
                {(isEn ? active.highlightsEn : active.highlightsZh).map((item, idx) => (
                  <li key={idx} className="flex items-start gap-3">
                    <span
                      aria-hidden="true"
                      className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-ink"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-6 flex items-center justify-between border-t border-ink/[0.08] pt-4 text-[13px] text-ink-muted">
                <span>{isEn ? "Runs quietly on macOS 14+" : "轻巧运行于 macOS 14+"}</span>
                <span className="font-mono text-ink-secondary">Esc</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
