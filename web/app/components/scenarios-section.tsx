"use client";

import { useRef, useState } from "react";
import {
  EyeIcon,
  GlobeIcon,
  LayersIcon,
  MicIcon,
  PenIcon,
  SmartphoneIcon,
} from "./halo-logo";
import { dispatchHaloFocusFrame } from "./halo-scroll-cursor";
import { useI18n } from "./i18n-context";
import { SmoothTabs } from "./smooth-tabs";

type ScenarioCategoryId = "tax" | "phones" | "web" | "office" | "voice" | "guide";

interface MicroScenario {
  id: string;
  titleZh: string;
  titleEn: string;
  badgeZh: string;
  badgeEn: string;
  promptZh: string;
  promptEn: string;
  modeZh: string;
  modeEn: string;
}

interface ScenarioCategory {
  id: ScenarioCategoryId;
  tabZh: string;
  tabEn: string;
  cueZh: string;
  cueEn: string;
  cards: readonly [MicroScenario, MicroScenario, MicroScenario];
}

const SCENARIO_CATEGORIES: readonly ScenarioCategory[] = [
  {
    id: "tax",
    tabZh: "报税与填表",
    tabEn: "Tax & forms",
    cueZh: "网页申报纳税与批量填表，跑通一次下次一键复用",
    cueEn: "Browser tax filing and form filling—replay in one click",
    cards: [
      {
        id: "tax-filing",
        titleZh: "浏览器申报纳税",
        titleEn: "Online tax filing",
        badgeZh: "提交前停手",
        badgeEn: "Pauses to review",
        promptZh: "“核对本月报表数据，逐项填完税务网页申报表，提交前等我确认。”",
        promptEn: "“Check this month's figures, fill every tax portal field, and pause before submit.”",
        modeZh: "操控模式 · 轨迹留存",
        modeEn: "Control · Saved flow",
      },
      {
        id: "batch-forms",
        titleZh: "多页表单批量录入",
        titleEn: "Batch form entry",
        badgeZh: "精准填表",
        badgeEn: "Auto-fill",
        promptZh: "“把表格里的 30 条客户资料，逐行录入网页后台并核对状态。”",
        promptEn: "“Enter these 30 rows from my sheet into the web portal one by one.”",
        modeZh: "纯键鼠录入",
        modeEn: "Pure mouse & keys",
      },
      {
        id: "recurring-replay",
        titleZh: "周期报销一键重跑",
        titleEn: "1-click monthly replay",
        badgeZh: "一键复用",
        badgeEn: "1-click replay",
        promptZh: "“复用上月申报轨迹，换上本月新数据再跑一遍并播报结果。”",
        promptEn: "“Replay last month's filing trajectory with new figures and speak the summary.”",
        modeZh: "需求 → 轨迹 → 播报",
        modeEn: "Intent → Steps → Voice",
      },
    ],
  },
  {
    id: "phones",
    tabZh: "电脑里的手机窗口",
    tabEn: "Phone windows on Mac",
    cueZh: "Mac 屏幕上打开的云手机、iPhone 镜像与模拟器窗口，都能直接操作",
    cueEn: "Operates cloud phones, iPhone Mirroring & emulators open on your Mac",
    cards: [
      {
        id: "multi-phone-ops",
        titleZh: "多开云手机 / 模拟器窗口",
        titleEn: "Desktop cloud phone windows",
        badgeZh: "桌面多窗",
        badgeEn: "Mac windows",
        promptZh: "“在 Mac 屏幕上并排开着的 4 个云手机窗口里，依次发图文、回评论。”",
        promptEn: "“Across four cloud phone windows open on my Mac, publish posts and reply.”",
        modeZh: "桌面窗口 · 见屏即点",
        modeEn: "Any window on Mac",
      },
      {
        id: "phone-mirror",
        titleZh: "Mac 里的 iPhone 镜像代办",
        titleEn: "iPhone Mirroring on Mac",
        badgeZh: "镜像窗口",
        badgeEn: "Mirror window",
        promptZh: "“在电脑的 iPhone 镜像窗口中，把几个 App 的每日签到和未读消息清一遍。”",
        promptEn: "“Inside the iPhone Mirroring window on my Mac, clear check-ins and unread messages.”",
        modeZh: "同屏键鼠操作",
        modeEn: "Direct window click",
      },
      {
        id: "phone-to-mac",
        titleZh: "手机窗口与桌面表格联动",
        titleEn: "Phone window to Mac sheet",
        badgeZh: "同屏跨窗",
        badgeEn: "Same-screen",
        promptZh: "“把电脑里手机窗口显示的客户报价摘出来，直接填进旁边的表格或后台。”",
        promptEn: "“Read quotes from a desktop phone window and enter them into my Mac sheet.”",
        modeZh: "跨窗口协同",
        modeEn: "Cross-window",
      },
    ],
  },
  {
    id: "web",
    tabZh: "网页与比价",
    tabEn: "Web & shopping",
    cueZh: "直接操控真实浏览器，比价预约一气呵成",
    cueEn: "Operates your real signed-in browser end to end",
    cards: [
      {
        id: "compare",
        titleZh: "多站比价加购",
        titleEn: "Multi-site price check",
        badgeZh: "付款前停手",
        badgeEn: "Pauses at pay",
        promptZh: "“对比三家同款价格，最划算的加购物车，结账前停下。”",
        promptEn: "“Compare three stores, add the best deal, and pause at checkout.”",
        modeZh: "流畅看屏",
        modeEn: "Live view",
      },
      {
        id: "booking",
        titleZh: "餐厅与差旅预约",
        titleEn: "Dining & travel booking",
        badgeZh: "自动填表",
        badgeEn: "Auto-fill",
        promptZh: "“找周五晚靠窗双人座，填好姓名手机，提交前让我确认。”",
        promptEn: "“Find a Friday window table, fill my details, and pause to confirm.”",
        modeZh: "免截图直达",
        modeEn: "Screenshot-free",
      },
      {
        id: "admin",
        titleZh: "网页后台批量核对",
        titleEn: "Admin portal checks",
        badgeZh: "跨页翻阅",
        badgeEn: "Multi-page",
        promptZh: "“核对今天 20 条待审工单，导出汇总表放桌面。”",
        promptEn: "“Review today's 20 pending tickets and export a summary to Desktop.”",
        modeZh: "轨迹可复用",
        modeEn: "Replayable",
      },
    ],
  },
  {
    id: "office",
    tabZh: "办公与写作",
    tabEn: "Docs & mail",
    cueZh: "看懂眼前文档与邮件，直接输入排好版",
    cueEn: "Drafts, formats, and types directly into your Mac apps",
    cards: [
      {
        id: "weekly",
        titleZh: "纪要整理成周报",
        titleEn: "Notes to weekly update",
        badgeZh: "本地直输",
        badgeEn: "Direct type",
        promptZh: "“把零散会议记录整理成周报，排进 Notion 或飞书。”",
        promptEn: "“Turn rough notes into a clean weekly update inside Notion.”",
        modeZh: "大幅省 Token",
        modeEn: "Token-light",
      },
      {
        id: "mail",
        titleZh: "看屏草拟带附件邮件",
        titleEn: "Email reply with file",
        badgeZh: "发送前确认",
        badgeEn: "Hold to send",
        promptZh: "“看完这封客户邮件草拟回复，附上桌面报价单等我点发送。”",
        promptEn: "“Draft a reply to this thread, attach the quote from Desktop, and hold.”",
        modeZh: "看懂当前窗",
        modeEn: "Screen-aware",
      },
      {
        id: "schedule",
        titleZh: "方案节点自动建日程",
        titleEn: "Deadlines to Calendar",
        badgeZh: "跨应用",
        badgeEn: "Cross-app",
        promptZh: "“提炼方案里的三个截止节点，直接建进系统日历。”",
        promptEn: "“Pull three deadlines from this doc and add them to Calendar.”",
        modeZh: "一步到位",
        modeEn: "1 step",
      },
    ],
  },
  {
    id: "voice",
    tabZh: "语音与多屏",
    tabEn: "Voice & screens",
    cueZh: "按住热键直接说话，或开启实时通话边聊边做",
    cueEn: "Hold a hotkey to speak, or start a live voice call",
    cards: [
      {
        id: "livecall",
        titleZh: "实时通话边聊边改",
        titleEn: "Live voice co-editing",
        badgeZh: "随时插话",
        badgeEn: "Interrupt anytime",
        promptZh: "“开着实时通话边看 PPT 边口述：标题改短，图表字号放大。”",
        promptEn: "“Talk live over slides: shorten this title and enlarge the chart text.”",
        modeZh: "实时模式 · 边聊边做",
        modeEn: "Realtime voice",
      },
      {
        id: "ptt",
        titleZh: "按住热键盲操归档",
        titleEn: "Hands-free file tidy",
        badgeZh: "自定义热键",
        badgeEn: "Custom hotkey",
        promptZh: "“按住右 Option 随口说：把下载里的截屏和 PDF 按项目分类。”",
        promptEn: "“Hold Right Option: sort screenshots and PDFs in Downloads into folders.”",
        modeZh: "离线中英语音",
        modeEn: "Offline voice",
      },
      {
        id: "multimonitor",
        titleZh: "多块外接屏跨窗整理",
        titleEn: "Multi-monitor flow",
        badgeZh: "多屏支持",
        badgeEn: "Multi-display",
        promptZh: "“把副屏参考资料里的核心数据，整理进主屏表格并汇总。”",
        promptEn: "“Pull key numbers from the side monitor into my main spreadsheet.”",
        modeZh: "全屏视野",
        modeEn: "All displays",
      },
    ],
  },
  {
    id: "guide",
    tabZh: "手绘画圈指路",
    tabEn: "Circle guide",
    cueZh: "只画柔和手绘圆圈指路，零点击零误操作",
    cueEn: "Draws soft hand-drawn circles without clicking",
    cards: [
      {
        id: "newapp",
        titleZh: "陌生软件快速上手",
        titleEn: "Learn unfamiliar apps",
        badgeZh: "手绘圆圈",
        badgeEn: "Drawn circle",
        promptZh: "“教我导出透明通道视频，只画圈指路别替我点。”",
        promptEn: "“Show me how to export alpha video—circle the steps, don't click.”",
        modeZh: "缓缓淡出",
        modeEn: "Gentle fade",
      },
      {
        id: "settings",
        titleZh: "系统与后台逐步配置",
        titleEn: "System & DNS setup",
        badgeZh: "穿透点击",
        badgeEn: "Click-through",
        promptZh: "“带我配好域名与权限开关，我点完一步再圈下一步。”",
        promptEn: "“Walk me through DNS and Mac settings, one circle at a time.”",
        modeZh: "不挡操作",
        modeEn: "Non-blocking",
      },
      {
        id: "finance",
        titleZh: "敏感财务逐栏核对",
        titleEn: "Sensitive review",
        badgeZh: "亲手确认",
        badgeEn: "Manual submit",
        promptZh: "“把报销单和发票不一致的栏位圈出来，我自己确认。”",
        promptEn: "“Circle any reimbursement field that disagrees with the invoice.”",
        modeZh: "零点击零误操",
        modeEn: "Zero misclicks",
      },
    ],
  },
];

export function ScenariosSection() {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const [activeId, setActiveId] = useState<ScenarioCategoryId>("tax");
  const [slideDir, setSlideDir] = useState<"right" | "left">("right");
  const prevIdxRef = useRef(0);

  const active =
    SCENARIO_CATEGORIES.find((c) => c.id === activeId) ?? SCENARIO_CATEGORIES[0]!;

  const getTabIcon = (id: ScenarioCategoryId) => {
    if (id === "tax") return <LayersIcon className="h-3.5 w-3.5" />;
    if (id === "phones") return <SmartphoneIcon className="h-3.5 w-3.5" />;
    if (id === "web") return <GlobeIcon className="h-3.5 w-3.5" />;
    if (id === "office") return <PenIcon className="h-3.5 w-3.5" />;
    if (id === "voice") return <MicIcon className="h-3.5 w-3.5" />;
    return <EyeIcon className="h-3.5 w-3.5" />;
  };

  return (
    <section
      id="scenarios"
      data-halo-waypoint="scenarios"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-16 sm:px-8 sm:py-28"
    >
      <div className="max-w-[660px]">
        <h2
          data-halo-anchor="scenarios"
          data-halo-anchor-align="right-top"
          data-halo-whisper-zh="报税填表、电脑里的手机窗口，见屏就能操作"
          data-halo-whisper-en="Tax forms, Mac apps & desktop phone windows"
          className="halo-display-ink inline-block text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]"
        >
          {isEn ? "Everyday tasks, done in one line" : "日常高频事，一句话办妥"}
        </h2>
        <p className="mt-3.5 text-[15.5px] leading-[1.7] text-ink-secondary sm:text-[16px]">
          {isEn
            ? "Browser tax filing, Mac apps, extra monitors—even cloud phone and iPhone Mirroring windows open on your Mac."
            : "浏览器报税填表、桌面软件与多块外接屏，连电脑里打开的云手机和镜像窗口都能直接操作。"}
        </p>
      </div>

      {/* Swipeable single-row underline tabs on mobile, full row on desktop */}
      <div className="halo-no-scrollbar -mx-4 mt-8 overflow-x-auto px-4 sm:mx-0 sm:mt-9 sm:overflow-visible sm:px-0">
        <SmoothTabs
          items={SCENARIO_CATEGORIES.map((c) => ({
            id: c.id,
            label: isEn ? c.tabEn : c.tabZh,
            hoverLabel: isEn ? c.cueEn : c.cueZh,
            icon: getTabIcon(c.id),
          }))}
          value={activeId}
          onChange={(next) => {
            const nextIdx = SCENARIO_CATEGORIES.findIndex((c) => c.id === next);
            setSlideDir(nextIdx >= prevIdxRef.current ? "right" : "left");
            prevIdxRef.current = nextIdx >= 0 ? nextIdx : 0;
            setActiveId(next);
          }}
          ariaLabel={isEn ? "Everyday Halo scenarios" : "Halo 细分使用场景"}
          variant="underline"
          className="flex-nowrap sm:flex-wrap"
        />
      </div>

      {/* Seamless open 3-column canvas — directional glide, focus-frame ready */}
      <div
        key={active.id}
        data-halo-frame={`scenarios-${active.id}`}
        data-halo-auto-frame="true"
        data-halo-frame-pad="16"
        data-halo-frame-radius="18"
        data-halo-frame-label-zh={`聚焦 · ${active.tabZh}`}
        data-halo-frame-label-en={`Focus · ${active.tabEn}`}
        className={`${
          slideDir === "right" ? "halo-tab-from-right" : "halo-tab-from-left"
        } mt-8 grid grid-cols-1 gap-8 sm:mt-10 md:grid-cols-3 md:gap-12`}
      >
        {active.cards.map((card, cardIdx) => (
          <button
            key={card.id}
            type="button"
            data-halo-frame={`scenario-card-${card.id}`}
            data-halo-hover-frame="true"
            data-halo-frame-pad="14"
            data-halo-frame-radius="16"
            data-halo-frame-label-zh={`${card.titleZh} · ${card.badgeZh}`}
            data-halo-frame-label-en={`${card.titleEn} · ${card.badgeEn}`}
            style={{ animationDelay: `${cardIdx * 38}ms` }}
            onClick={(e) =>
              dispatchHaloFocusFrame({
                el: e.currentTarget,
                id: `scenario-card-${card.id}`,
                label: isEn
                  ? `${card.titleEn} · ${card.badgeEn}`
                  : `${card.titleZh} · ${card.badgeZh}`,
                pad: 14,
                radius: 16,
                holdSec: 3.2,
              })
            }
            className="halo-card-stagger group flex cursor-pointer flex-col justify-between rounded-2xl p-1 text-left transition-colors duration-200"
          >
            <div>
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-[16.5px] font-semibold tracking-[-0.02em] text-ink transition-colors duration-200 group-hover:text-[#236c4e]">
                  {isEn ? card.titleEn : card.titleZh}
                </h3>
                <span className="shrink-0 text-[12.5px] font-medium text-[#236c4e]">
                  {isEn ? card.badgeEn : card.badgeZh}
                </span>
              </div>

              <p className="mt-3 text-[15px] leading-[1.7] text-ink-secondary">
                {isEn ? card.promptEn : card.promptZh}
              </p>
            </div>

            <p className="mt-5 inline-flex items-center gap-2 font-mono text-[12px] text-ink-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-[#236c4e]/75" />
              <span>{isEn ? card.modeEn : card.modeZh}</span>
            </p>
          </button>
        ))}
      </div>
    </section>
  );
}
