"use client";

import { useState } from "react";
import { CompassIcon, EyeIcon, GlobeIcon, MicIcon, PenIcon } from "./halo-logo";
import { dispatchHaloCursorCue } from "./halo-scroll-cursor";
import { useI18n } from "./i18n-context";
import { SmoothTabs } from "./smooth-tabs";

type ScenarioCategoryId = "web" | "writing" | "research" | "voice" | "guide";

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
  taglineZh: string;
  taglineEn: string;
  summaryZh: string;
  summaryEn: string;
  cueZh: string;
  cueEn: string;
  cards: readonly [MicroScenario, MicroScenario, MicroScenario];
}

const SCENARIO_CATEGORIES: readonly ScenarioCategory[] = [
  {
    id: "web",
    tabZh: "网页与比价",
    tabEn: "Web & shopping",
    taglineZh: "浏览器全流程 · 敏感步自动停手",
    taglineEn: "Full browser flow · Pauses before checkout",
    summaryZh: "直接操作你已登录的真实浏览器，点击、筛选、填表一气呵成。",
    summaryEn: "Acts inside your real signed-in browser—clicking, filtering, and filling forms naturally.",
    cueZh: "像真人一样操控浏览器，付款前自动停手",
    cueEn: "Navigates real websites and pauses before checkout",
    cards: [
      {
        id: "compare",
        titleZh: "多站比价加购",
        titleEn: "Multi-site price check",
        badgeZh: "付款前停手",
        badgeEn: "Pauses at pay",
        promptZh: "“对比这三家同款价格，最划算的加购物车，结账前停下。”",
        promptEn: "“Compare prices across these three stores, add the best deal, and pause at checkout.”",
        modeZh: "流畅看屏",
        modeEn: "Live view",
      },
      {
        id: "booking",
        titleZh: "餐厅与机酒预约",
        titleEn: "Dining & travel booking",
        badgeZh: "自动填表",
        badgeEn: "Auto-fill",
        promptZh: "“找下周五晚靠窗双人座，填好信息，提交前让我确认。”",
        promptEn: "“Find a window table for two next Friday, fill my details, and wait to confirm.”",
        modeZh: "免截图直达",
        modeEn: "Screenshot-free",
      },
      {
        id: "admin",
        titleZh: "后台批量核对",
        titleEn: "Batch dashboard checks",
        badgeZh: "跨页翻阅",
        badgeEn: "Multi-page",
        promptZh: "“把今天 20 条待审工单核对完，导出汇总放桌面。”",
        promptEn: "“Review today's 20 pending tickets and export a summary to Desktop.”",
        modeZh: "步骤可复用",
        modeEn: "1-click replay",
      },
    ],
  },
  {
    id: "writing",
    tabZh: "写作与邮件",
    tabEn: "Writing & mail",
    taglineZh: "本地直输 · 告别来回复制粘贴",
    taglineEn: "Direct local typing · Zero copy-paste",
    summaryZh: "看懂眼前打开的文档或邮件，润色整理后直接帮你逐段输入到位。",
    summaryEn: "Reads open docs or threads and types polished drafts straight into your Mac apps.",
    cueZh: "直接切进文档与邮件应用帮你代输入",
    cueEn: "Drafts and types directly inside local Mac apps",
    cards: [
      {
        id: "weekly",
        titleZh: "纪要整理成周报",
        titleEn: "Notes to weekly update",
        badgeZh: "本地直输",
        badgeEn: "Direct type",
        promptZh: "“把零散会议记录整理成周报，直接排进 Notion。”",
        promptEn: "“Turn these rough meeting notes into a crisp update inside Notion.”",
        modeZh: "省 Token",
        modeEn: "Token-light",
      },
      {
        id: "mail",
        titleZh: "看屏草拟邮件",
        titleEn: "Screen-aware email reply",
        badgeZh: "附上附件",
        badgeEn: "With file",
        promptZh: "“看完这封客户邮件草拟回复，附上桌面报价单等我发。”",
        promptEn: "“Read this client thread, draft a reply, attach the quote, and hold to send.”",
        modeZh: "发送前确认",
        modeEn: "Hold to send",
      },
      {
        id: "schedule",
        titleZh: "节点提炼进日历",
        titleEn: "Proposal to calendar",
        badgeZh: "跨应用",
        badgeEn: "Cross-app",
        promptZh: "“提炼屏幕上方案的三个截止时间，直接建进日历。”",
        promptEn: "“Pull the three milestones from this doc and add them to Calendar.”",
        modeZh: "一步到位",
        modeEn: "1 step",
      },
    ],
  },
  {
    id: "research",
    tabZh: "调研与复用",
    tabEn: "Research & replay",
    taglineZh: "多窗汇总 · 跑通一次下次一键复用",
    taglineEn: "Multi-tab research · Replay learned flows",
    summaryZh: "跨网页搜集并结构化填表，周期性繁琐流程自动留存轨迹、一键重放。",
    summaryEn: "Collects info across tabs into sheets and saves recurring multi-step flows for one-click replay.",
    cueZh: "调研填表一次跑通，周期任务下次一键复用",
    cueEn: "Research into sheets and replay recurring steps in one click",
    cards: [
      {
        id: "competitor",
        titleZh: "竞品定价填表格",
        titleEn: "Competitor sheet fill",
        badgeZh: "多标签",
        badgeEn: "Multi-tab",
        promptZh: "“看完这 5 家官网定价，逐行整理进我的表格。”",
        promptEn: "“Check these five pricing pages and fill a clean comparison table.”",
        modeZh: "跨窗协同",
        modeEn: "Cross-window",
      },
      {
        id: "tax",
        titleZh: "周期报税一键复用",
        titleEn: "Recurring form replay",
        badgeZh: "一键复用",
        badgeEn: "1-click replay",
        promptZh: "“复用上月申报步骤，换上本月数据再走一遍，提交前停下。”",
        promptEn: "“Replay last month's filing flow with new figures and pause before submit.”",
        modeZh: "教一次用十次",
        modeEn: "Teach once",
      },
      {
        id: "longtask",
        titleZh: "长任务随时续跑",
        titleEn: "Resumable long sessions",
        badgeZh: "不丢失",
        badgeEn: "Resumable",
        promptZh: "“先处理前 30 条素材，下午回来接着跑第 31 条。”",
        promptEn: "“Handle the first 30 items now; I'll resume from #31 later.”",
        modeZh: "随时续跑",
        modeEn: "Resume anytime",
      },
    ],
  },
  {
    id: "voice",
    tabZh: "语音与桌面",
    tabEn: "Voice & desktop",
    taglineZh: "右 Option 全局开口 · 秒级响应",
    taglineEn: "Right-Option voice · Instant action",
    summaryZh: "免呼出窗口直接说话，支持实时对话与本地离线中英双语语音。",
    summaryEn: "Speak without opening a window, with live voice or optional offline bilingual speech.",
    cueZh: "按住右 Option 随口一句，秒级办妥",
    cueEn: "Hold Right Option anywhere for instant action",
    cards: [
      {
        id: "ptt",
        titleZh: "右 Option 盲操整理",
        titleEn: "Hands-free file tidy",
        badgeZh: "免开窗口",
        badgeEn: "No popup",
        promptZh: "“按住右 Option 说：把下载里的截屏和 PDF 按项目归档。”",
        promptEn: "“Hold Right Option: sort screenshots and PDFs in Downloads into folders.”",
        modeZh: "免截图极速",
        modeEn: "Screenshot-free",
      },
      {
        id: "livecall",
        titleZh: "实时边聊边改",
        titleEn: "Live voice co-editing",
        badgeZh: "随时插话",
        badgeEn: "Interrupt anytime",
        promptZh: "“边看 PPT 边口述：标题改短，图表字号放大。”",
        promptEn: "“Talk live over slides: shorten this title and enlarge the chart labels.”",
        modeZh: "实时看屏",
        modeEn: "Fluid live view",
      },
      {
        id: "health",
        titleZh: "秒查卡顿与耗电",
        titleEn: "Instant system check",
        badgeZh: "直给结论",
        badgeEn: "Direct answer",
        promptZh: "“看看谁在吃内存和电量，关掉闲置后台进程。”",
        promptEn: "“See what's draining memory and battery, and quit idle apps.”",
        modeZh: "极省 Token",
        modeEn: "Minimal tokens",
      },
    ],
  },
  {
    id: "guide",
    tabZh: "只指路不乱点",
    tabEn: "Hands-off guide",
    taglineZh: "引导模式 · 只画光环不碰键鼠",
    taglineEn: "Guide mode · Soft rings, zero clicks",
    summaryZh: "面对陌生软件或敏感设置，Halo 只在屏幕上温柔圈出下一步位置，完全由你亲手点击。",
    summaryEn: "For unfamiliar tools or sensitive settings, Halo simply draws click-through rings while you stay in control.",
    cueZh: "敏感操作只画圈指路，键鼠全程由你掌控",
    cueEn: "Click-through visual rings with zero simulated input",
    cards: [
      {
        id: "newapp",
        titleZh: "陌生软件快速上手",
        titleEn: "Learn unfamiliar apps",
        badgeZh: "零干扰",
        badgeEn: "Non-blocking",
        promptZh: "“教我导出透明通道视频，只圈按钮别替我点。”",
        promptEn: "“Show me how to export alpha video—highlight steps without clicking.”",
        modeZh: "柔和光环",
        modeEn: "Visual rings",
      },
      {
        id: "settings",
        titleZh: "系统与后台配置",
        titleEn: "System & DNS setup",
        badgeZh: "穿透点击",
        badgeEn: "Click-through",
        promptZh: "“带我配好域名解析和权限开关，我点完再标下一步。”",
        promptEn: "“Walk me through DNS and macOS settings one ring at a time.”",
        modeZh: "零误操作",
        modeEn: "Read-only",
      },
      {
        id: "finance",
        titleZh: "敏感财务逐栏核对",
        titleEn: "Sensitive review",
        badgeZh: "亲手提交",
        badgeEn: "Manual submit",
        promptZh: "“把和发票不一致的金额圈出来，我自己点确认。”",
        promptEn: "“Highlight any field that disagrees with the invoice so I can verify.”",
        modeZh: "绝对可控",
        modeEn: "Full control",
      },
    ],
  },
];

export function ScenariosSection() {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const [activeId, setActiveId] = useState<ScenarioCategoryId>("web");

  const active =
    SCENARIO_CATEGORIES.find((c) => c.id === activeId) ?? SCENARIO_CATEGORIES[0]!;

  const getTabIcon = (id: ScenarioCategoryId) => {
    if (id === "web") return <GlobeIcon className="h-3.5 w-3.5" />;
    if (id === "writing") return <PenIcon className="h-3.5 w-3.5" />;
    if (id === "research") return <CompassIcon className="h-3.5 w-3.5" />;
    if (id === "voice") return <MicIcon className="h-3.5 w-3.5" />;
    return <EyeIcon className="h-3.5 w-3.5" />;
  };

  return (
    <section
      id="scenarios"
      data-halo-waypoint="scenarios"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-24 sm:px-8 sm:py-32"
    >
      <div className="max-w-[620px]">
        <h2 className="halo-display-ink text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
          {isEn ? "Everyday tasks, done in one line" : "日常高频事，一句话办妥"}
        </h2>
        <p className="mt-3.5 text-[16px] leading-[1.7] text-ink-secondary">
          {isEn
            ? "Across browser, docs, and native Mac apps."
            : "跨网页、文档与系统应用，直接帮做到位。"}
        </p>
      </div>

      {/* Open borderless underline tabs */}
      <div className="mt-9">
        <SmoothTabs
          items={SCENARIO_CATEGORIES.map((c) => ({
            id: c.id,
            label: isEn ? c.tabEn : c.tabZh,
            icon: getTabIcon(c.id),
          }))}
          value={activeId}
          onChange={(next) => {
            setActiveId(next);
            const target = SCENARIO_CATEGORIES.find((c) => c.id === next);
            if (target) {
              dispatchHaloCursorCue({
                label: isEn ? target.cueEn : target.cueZh,
                click: true,
              });
            }
          }}
          ariaLabel={isEn ? "Everyday Halo scenarios" : "Halo 细分使用场景"}
          variant="underline"
          className="flex-wrap"
        />
      </div>

      {/* Seamless open 3-column canvas — no divider lines, pure sunlit whitespace */}
      <div
        key={active.id}
        className="halo-view-enter mt-10 grid grid-cols-1 gap-10 md:grid-cols-3 md:gap-12"
      >
        {active.cards.map((card) => (
          <button
            key={card.id}
            type="button"
            onClick={() =>
              dispatchHaloCursorCue({
                label: isEn ? `${card.titleEn} · ${card.badgeEn}` : `${card.titleZh} · ${card.badgeZh}`,
                click: true,
              })
            }
            className="group flex flex-col justify-between text-left transition-opacity duration-200 hover:opacity-80"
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
