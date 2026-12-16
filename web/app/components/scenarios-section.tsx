"use client";

import { useState } from "react";
import {
  ActivityIcon,
  EyeIcon,
  FolderIcon,
  HaloPointerMark,
  LayersIcon,
  ShieldIcon,
  SparkIcon,
} from "./halo-logo";
import { dispatchHaloCursorCue } from "./halo-scroll-cursor";
import { useI18n } from "./i18n-context";
import { SkyBackdrop } from "./sky-backdrop";
import { SmoothTabs } from "./smooth-tabs";

type ScenarioId = "realtime" | "browser" | "writing" | "research" | "desktop" | "guide";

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
    id: "realtime",
    tabZh: "零像素 · 极速省 Token",
    tabEn: "Zero-pixel & live",
    tagZh: "无感帧流 · 严格零像素直读",
    tagEn: "1 FPS stream · Zero-pixel UI tree",
    promptZh: "“按住右 Option 直接跟它说：帮我切到邮件把这份附件转发给财务，顺便把日程改到明天下午三点”",
    promptEn: "“Hold Right Option and say: forward this attachment to finance in Mail and move tomorrow's meeting to 3 PM”",
    outcomeZh:
      "常规操作走严格零像素 UI 树直读、真不采图，复杂视觉走 ScreenCaptureKit 1 FPS 无感内存帧流——告别反复截图等待，极速响应且大幅省 Token。",
    outcomeEn:
      "Reads native macOS Accessibility UI trees with strictly zero pixels captured, or switches to zero-disk 1 FPS ScreenCaptureKit streaming—blazing fast and radically token-light.",
    highlightsZh: [
      "严格零像素 / 真不采图：0 像素上传，极速定位按钮并大幅省 Token",
      "无感视频帧流（1 FPS）：零磁盘读写内存画面流，拒绝卡顿截图循环",
      "按住右 Option 全局直接说话，支持全双工实时语音随时插话打断",
    ],
    highlightsEn: [
      "Strictly zero-pixel UI tree reading: zero images sent, slashing vision token cost",
      "Zero-disk 1 FPS ScreenCaptureKit frame stream for instant live screen awareness",
      "Hold Right Option anywhere to speak, or jump into full-duplex realtime voice",
    ],
    cueZh: "严格零像素真不采图，极速响应又省 Token",
    cueEn: "Zero-pixel speed & 1 FPS frame stream, radically token-light",
  },
  {
    id: "browser",
    tabZh: "浏览器操作",
    tabEn: "Browser",
    tagZh: "键鼠协同 · 浏览器",
    tagEn: "Mouse & keyboard · Browser",
    promptZh: "“帮我逛一遍这几个网站对比价格和房型，把最划算的加进购物车，付款前停下来等我”",
    promptEn: "“Compare options across these sites, add the best match to my cart, and pause before checkout”",
    outcomeZh:
      "像真人一样在浏览器里点击、滚动、筛选与输入，直接操作已登录页面，订餐厅、查机酒、填表单都能替你跑完。",
    outcomeEn:
      "Clicks, scrolls, filters, and types directly inside your real browser—handling price comparisons, bookings, and multi-step web forms.",
    highlightsZh: [
      "支持所有网页界面点击、滚动、下拉筛选与填表",
      "比价加购、订餐厅、查机酒与预约流程一站跑完",
      "遇到支付、验证码或敏感确认自动停手交给你",
    ],
    highlightsEn: [
      "Clicks, scrolls, filters, and fills any web interface",
      "Handles shopping, dining reservations, and travel checks",
      "Pauses automatically before checkout or sensitive steps",
    ],
    cueZh: "像真人一样操控浏览器所有界面",
    cueEn: "Navigate any website just like you would",
  },
  {
    id: "writing",
    tabZh: "输入与写文案",
    tabEn: "Typing & writing",
    tagZh: "本地应用 · 代打字整理",
    tagEn: "Local apps · Drafting",
    promptZh: "“把这些零散会议记录整理成清晰周报，直接帮我输入到文档里排好版，再草拟一封邮件”",
    promptEn: "“Turn these rough meeting notes into a clean weekly update, type it into my doc, and draft the email”",
    outcomeZh:
      "不止生成文字，而是直接切换进你的备忘录、Notion、文档或邮件应用，帮你整理结构、润色文案并逐段输入到位。",
    outcomeEn:
      "More than chat replies—Halo steps into Notes, Docs, Notion, or Mail to organize drafts, polish copy, and type directly where you work.",
    highlightsZh: [
      "直接在本地笔记、文档、邮件与聊天软件里代输入",
      "自动整理零散素材、润色文案与提炼汇报大纲",
      "随时接手修改，所有文稿始终留在你的电脑里",
    ],
    highlightsEn: [
      "Types directly into local docs, Notes, Notion, and Mail",
      "Polishes copy, structures notes, and drafts replies",
      "Jump in to edit anytime—everything stays on your Mac",
    ],
    cueZh: "本地应用直接打字录入与整理文案",
    cueEn: "Organize copy and type straight into Mac apps",
  },
  {
    id: "research",
    tabZh: "调研填表",
    tabEn: "Research & sheets",
    tagZh: "跨应用 · 数据汇总",
    tagEn: "Cross-app · Data entry",
    promptZh: "“去 5 个竞品官网和社区整理最新定价与用户评价，做成对比表填进我的表格里”",
    promptEn: "“Check five competitor sites and community threads, then fill the pricing and feedback into my spreadsheet”",
    outcomeZh:
      "跨多个网页标签与本地表格协同作业，自动浏览、摘录信息并结构化录入，彻底告别机械的复制粘贴。",
    outcomeEn:
      "Moves across browser tabs and local spreadsheets to gather details, structure comparisons, and populate rows without tedious copy-paste.",
    highlightsZh: [
      "自动翻阅网页、论文、论坛与商品评价并提炼要点",
      "跨窗口把零散信息批量录入表格、数据库或后台",
      "多步操作轨迹自动留存，周期性填表与申报下次一键复用",
    ],
    highlightsEn: [
      "Reads across websites, docs, and reviews automatically",
      "Enters structured data into spreadsheets and dashboards",
      "Saves recorded steps so recurring forms replay in one click",
    ],
    cueZh: "跨网页调研汇总并自动填入表格",
    cueEn: "Research across tabs and fill spreadsheets automatically",
  },
  {
    id: "desktop",
    tabZh: "鼠标与桌面",
    tabEn: "Desktop & mouse",
    tagZh: "系统操控 · 文件整理",
    tagEn: "Desktop · Mouse control",
    promptZh: "“把桌面上的截屏按月份整理好，顺便看看现在是哪些应用在后台最耗电”",
    promptEn: "“Sort my desktop screenshots by month, and check which apps are draining the battery most”",
    outcomeZh:
      "看懂桌面上的每个窗口与文件，用丝滑鼠标完成点击、归档与系统排查，让日常维护变成一句话的事。",
    outcomeEn:
      "Sees every window and file on your desktop, gliding the pointer to sort folders, tidy downloads, and check system health.",
    highlightsZh: [
      "自动识别桌面截屏、下载目录与临时文件并安全归类",
      "一键排查后台高耗电应用与内存占用，直给结论",
      "动一下鼠标或按 Esc 立即暂停，控制权随时回到手里",
    ],
    highlightsEn: [
      "Sorts loose screenshots, downloads, and folders safely",
      "Checks battery drainers and memory usage in seconds",
      "Move your mouse or press Esc to pause instantly",
    ],
    cueZh: "丝滑鼠标操控桌面与文件整理",
    cueEn: "Smooth pointer control for everyday desktop tasks",
  },
  {
    id: "guide",
    tabZh: "只指路不乱点",
    tabEn: "Visual guide",
    tagZh: "引导模式 · 安全零干扰",
    tagEn: "Guide mode · Hands-off",
    promptZh: "“带我一步步配置新软件的权限和后台设置，只在屏幕上圈出来，不要替我点”",
    promptEn: "“Walk me through configuring this app and settings—just highlight where to click without touching my mouse”",
    outcomeZh:
      "面对陌生软件、后台配置或敏感操作，Halo 只在屏幕上浮现柔和光环与步骤提示，键鼠始终由你掌控。",
    outcomeEn:
      "For unfamiliar tools or sensitive settings, Halo simply draws soft non-blocking highlights on screen while your mouse and keyboard stay untouched.",
    highlightsZh: [
      "只画圈提示下一步位置，不模拟任何键鼠输入",
      "柔和光环完全不挡操作，直接点击下方原按钮",
      "跟着你的每一步操作自动更新后续指引",
    ],
    highlightsEn: [
      "Highlights every step with zero simulated clicks or typing",
      "Click straight through soft visual rings onto real controls",
      "Updates automatically as you move through each step",
    ],
    cueZh: "敏感操作只圈出指路，键鼠全由你掌控",
    cueEn: "Gentle on-screen guides for sensitive workflows",
  },
];

export function ScenariosSection() {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const [activeId, setActiveId] = useState<ScenarioId>("realtime");

  const active = SCENARIOS.find((s) => s.id === activeId) ?? SCENARIOS[0]!;

  const renderIcon = (id: ScenarioId) => {
    if (id === "realtime") return <ActivityIcon className="h-4 w-4 text-[#1f7a5c] dark:text-[#34d399]" />;
    if (id === "browser") return <SparkIcon className="h-4 w-4 text-ink" />;
    if (id === "writing") return <LayersIcon className="h-4 w-4 text-ink" />;
    if (id === "research") return <EyeIcon className="h-4 w-4 text-ink" />;
    if (id === "desktop") return <FolderIcon className="h-4 w-4 text-ink" />;
    return <ShieldIcon className="h-4 w-4 text-ink" />;
  };

  return (
    <section
      id="scenarios"
      data-halo-waypoint="scenarios"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-20 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col justify-between gap-6">
        <div className="max-w-[680px]">
          <h2 className="halo-display-ink text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
            {isEn
              ? "Zero-pixel speed, or live frame vision"
              : "极速省 Token，键鼠一套帮你搞定"}
          </h2>
          <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
            {isEn
              ? "From strictly zero-pixel UI tree actions and 1 FPS live screen streaming to browser automation and one-click workflow replay."
              : "支持严格零像素真不采图与无感视频帧流，响应极快更省 Token；无论是浏览器操作、本地代写还是步骤复用，一句话就能办好。"}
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
          className="flex-wrap self-start"
        />
      </div>

      {/* Sunlit Sky Editorial Scenario Stage (pure concept storytelling, zero app UI exposed) */}
      <div className="relative mt-8 overflow-hidden rounded-[26px] shadow-[0_32px_88px_-28px_rgba(15,44,88,0.24),0_0_0_0.5px_rgba(17,24,39,0.08)]">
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
              "linear-gradient(180deg, rgba(16,46,90,0.16) 0%, rgba(16,46,90,0.08) 50%, rgba(16,38,52,0.26) 100%)",
          }}
        />

        <div className="relative z-10 px-5 py-10 sm:px-10 sm:py-14 lg:px-14 lg:py-16">
          <div
            key={active.id}
            className="halo-view-enter grid grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-10"
          >
            {/* Left: Natural-language prompt floating over clear sky */}
            <div className="lg:col-span-7">
              <div className="inline-flex items-center gap-2 rounded-full bg-white/85 px-3.5 py-1.5 text-[13px] font-medium text-ink shadow-sm backdrop-blur-xl dark:bg-[#111926]/82 dark:ring-1 dark:ring-white/15">
                {renderIcon(active.id)}
                <span>{isEn ? active.tagEn : active.tagZh}</span>
              </div>

              <p className="mt-6 text-balance text-[clamp(1.45rem,2.85vw,2.15rem)] leading-[1.3] font-semibold tracking-[-0.03em] text-white drop-shadow-[0_2px_20px_rgba(14,42,82,0.3)]">
                {isEn ? active.promptEn : active.promptZh}
              </p>

              <p className="mt-4 max-w-[52ch] text-[15.5px] leading-[1.72] text-white/94 drop-shadow-[0_1px_12px_rgba(14,42,82,0.28)]">
                {isEn ? active.outcomeEn : active.outcomeZh}
              </p>
            </div>

            {/* Right: Clean frosted milk-glass summary card */}
            <div className="halo-glass-light rounded-[22px] p-6 sm:p-7 lg:col-span-5">
              <div className="flex items-center justify-between border-b border-ink/[0.08] pb-4 text-[13px] text-ink-muted">
                <span className="inline-flex items-center gap-2 font-medium text-ink">
                  <HaloPointerMark className="h-5 w-5 text-ink" />
                  <span>{isEn ? "How Halo helps" : "Halo 如何协助你"}</span>
                </span>
                <span className="font-mono text-[12px]">⌃Space</span>
              </div>

              <ul className="mt-5 space-y-3.5 text-[15px] leading-[1.6] text-ink-secondary">
                {(isEn ? active.highlightsEn : active.highlightsZh).map((item, idx) => (
                  <li key={idx} className="flex items-start gap-3">
                    <span
                      aria-hidden="true"
                      className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#1f7a5c] dark:bg-[#34d399]"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-6 flex items-center justify-between border-t border-ink/[0.08] pt-4 text-[13px] text-ink-muted">
                <span>
                  {isEn ? "Mouse + Keyboard · macOS 14+" : "键鼠协同 · macOS 14+"}
                </span>
                <span className="font-mono text-ink-secondary">Esc</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
