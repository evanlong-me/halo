"use client";

import { useState } from "react";
import {
  ActivityIcon,
  EyeIcon,
  LayersIcon,
  ShieldIcon,
  SparkIcon,
} from "./halo-logo";
import { dispatchHaloCursorCue } from "./halo-scroll-cursor";
import { useI18n } from "./i18n-context";
import { SkyBackdrop } from "./sky-backdrop";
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
        promptZh: "“对比这三家店的同款价格和发货时间，把最划算的加入购物车，结账前停下来。”",
        promptEn: "“Compare prices and delivery across these three stores, add the best deal to cart, and pause before checkout.”",
        modeZh: "1 FPS 无感帧流 · 键鼠协同",
        modeEn: "1 FPS stream · Mouse & keyboard",
      },
      {
        id: "booking",
        titleZh: "餐厅与机酒预约",
        titleEn: "Dining & travel booking",
        badgeZh: "自动填表",
        badgeEn: "Auto-fill",
        promptZh: "“查下周五晚两人靠窗餐厅，填好我的姓名和手机号，提交前让我确认一眼。”",
        promptEn: "“Find a window table for two next Friday, fill in my contact details, and wait for my confirmation.”",
        modeZh: "严格零像素直读 · 极速响应",
        modeEn: "0-pixel UI tree · Instant",
      },
      {
        id: "admin",
        titleZh: "后台批量核对",
        titleEn: "Batch dashboard checks",
        badgeZh: "跨页翻阅",
        badgeEn: "Multi-page",
        promptZh: "“进后台把今天待审核的 20 条工单逐条核对状态，导出汇总表放桌面。”",
        promptEn: "“Review today's 20 pending tickets in the admin portal and export a summary sheet to Desktop.”",
        modeZh: "步骤自动留存 · 可一键复用",
        modeEn: "Saved steps · 1-click replay",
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
        titleZh: "会议纪要成周报",
        titleEn: "Notes to weekly update",
        badgeZh: "本地直输",
        badgeEn: "Direct type",
        promptZh: "“把备忘录里零散的会议记录整理成清晰周报，直接输进 Notion 排好版。”",
        promptEn: "“Turn these rough meeting notes into a crisp weekly update and type it straight into Notion.”",
        modeZh: "严格零像素 · 省海量 Token",
        modeEn: "0-pixel UI tree · Token-light",
      },
      {
        id: "mail",
        titleZh: "看屏草拟邮件回复",
        titleEn: "Screen-aware email reply",
        badgeZh: "附上附件",
        badgeEn: "With file",
        promptZh: "“看完当前这封客户邮件，起草一封礼貌回复，把桌面的报价单附进去等我发。”",
        promptEn: "“Read the client email on screen, draft a polite reply, attach the quote from Desktop, and hold to send.”",
        modeZh: "看懂当前窗 · 发送前确认",
        modeEn: "Active window · Hold to send",
      },
      {
        id: "schedule",
        titleZh: "方案提炼进日程",
        titleEn: "Proposal to calendar",
        badgeZh: "跨应用",
        badgeEn: "Cross-app",
        promptZh: "“提炼屏幕上这份长方案里的三个截止节点，直接帮我建进系统日历。”",
        promptEn: "“Pull the three milestones from the proposal on screen and add them straight to Calendar.”",
        modeZh: "无需截图落盘 · 一步到位",
        modeEn: "No screenshot clutter · 1 step",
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
        promptZh: "“逛一遍这 5 个竞品官网，整理套餐价格和核心差异，逐行填进我的表格。”",
        promptEn: "“Visit these five competitor pricing pages and fill a structured comparison into my spreadsheet.”",
        modeZh: "跨窗口协同 · 结构化录入",
        modeEn: "Cross-window · Structured entry",
      },
      {
        id: "tax",
        titleZh: "周期报税 / 填表复用",
        titleEn: "Recurring form replay",
        badgeZh: "一键复用",
        badgeEn: "1-click replay",
        promptZh: "“复用上个月跑通的税务申报步骤，换上本月新数据再走一遍，提交前停下。”",
        promptEn: "“Replay last month's filing workflow with this month's figures and pause right before submit.”",
        modeZh: "操作轨迹留存 · 教一次用十次",
        modeEn: "Recorded playbook · Teach once",
      },
      {
        id: "longtask",
        titleZh: "长任务不断线续跑",
        titleEn: "Resumable long sessions",
        badgeZh: "无限步数",
        badgeEn: "Unlimited",
        promptZh: "“先整理前 30 条素材，我下午回来打开历史会话从第 31 条接着跑。”",
        promptEn: "“Finish the first 30 entries now; I'll reopen the session later and resume from item 31.”",
        modeZh: "自动滚动压缩 · 永不丢上下文",
        modeEn: "Rolling memory · Never overflows",
      },
    ],
  },
  {
    id: "voice",
    tabZh: "语音与桌面",
    tabEn: "Voice & desktop",
    taglineZh: "右 Option 全局开口 · 零像素秒级执行",
    taglineEn: "Right-Option voice · Zero-pixel instant action",
    summaryZh: "免呼出窗口直接说话，支持全双工实时通话与本地离线中英双语语音。",
    summaryEn: "Speak without opening a window, with full-duplex live voice or optional local bilingual speech.",
    cueZh: "按住右 Option 随口一句，零像素极速办妥",
    cueEn: "Hold Right Option anywhere for instant zero-pixel action",
    cards: [
      {
        id: "ptt",
        titleZh: "右 Option 盲操整理",
        titleEn: "Hands-free file tidy",
        badgeZh: "免开窗口",
        badgeEn: "No popup",
        promptZh: "“按住右 Option 随口说：把下载目录里的截屏和 PDF 按项目名归档到文件夹。”",
        promptEn: "“Hold Right Option: sort all screenshots and PDFs in Downloads into project folders.”",
        modeZh: "严格零像素 · 0 像素上传",
        modeEn: "Strictly 0-pixel · Ultra-fast",
      },
      {
        id: "livecall",
        titleZh: "全双工边聊边改",
        titleEn: "Live voice co-editing",
        badgeZh: "随时插话",
        badgeEn: "Barge-in",
        promptZh: "“开着实时通话一边看 PPT 一边口述：把这页标题改短一点，图表字号放大。”",
        promptEn: "“Talk live while looking at slides: shorten this title, enlarge the chart labels—interrupt anytime.”",
        modeZh: "1 FPS 无感帧流 · 毫秒打断",
        modeEn: "1 FPS stream · Instant barge-in",
      },
      {
        id: "health",
        titleZh: "排查卡顿与耗电",
        titleEn: "Instant system check",
        badgeZh: "直给结论",
        badgeEn: "Direct answer",
        promptZh: "“看看现在后台是谁在狂吃内存和电量，顺手帮我关掉没用的闲置进程。”",
        promptEn: "“Check which background apps are draining memory and battery, and quit idle ones.”",
        modeZh: "原生命令直查 · 极省 Token",
        modeEn: "Native check · Minimal tokens",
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
        promptZh: "“教我在这个剪辑软件里导出 4K 透明通道视频，只圈按钮别替我点。”",
        promptEn: "“Show me how to export a 4K alpha-channel video in this editor—highlight steps without clicking.”",
        modeZh: "柔和光环指路 · 步步跟进",
        modeEn: "Visual rings · Step by step",
      },
      {
        id: "settings",
        titleZh: "系统与后台配置",
        titleEn: "System & DNS setup",
        badgeZh: "穿透点击",
        badgeEn: "Click-through",
        promptZh: "“带我一步步配好域名解析和 macOS 隐私开关，我点完一步你再标下一步。”",
        promptEn: "“Walk me through DNS records and macOS settings—update the ring as I click each step.”",
        modeZh: "100% 只读观察 · 零误操作",
        modeEn: "Read-only · Zero misclicks",
      },
      {
        id: "finance",
        titleZh: "敏感财务逐栏核对",
        titleEn: "Sensitive review",
        badgeZh: "亲手提交",
        badgeEn: "Manual submit",
        promptZh: "“把报销单里和发票金额不一致的栏位圈出来，核对完我自己点确认。”",
        promptEn: "“Highlight any reimbursement field that disagrees with the invoice so I can verify and submit.”",
        modeZh: "高危场景首选 · 绝对可控",
        modeEn: "Safe review · Full control",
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

  const renderIcon = (id: ScenarioCategoryId) => {
    if (id === "web") return <SparkIcon className="h-4 w-4 text-[#1f7a5c]" />;
    if (id === "writing") return <LayersIcon className="h-4 w-4 text-[#2b6cb0]" />;
    if (id === "research") return <EyeIcon className="h-4 w-4 text-[#1f7a5c]" />;
    if (id === "voice") return <ActivityIcon className="h-4 w-4 text-[#1f7a5c]" />;
    return <ShieldIcon className="h-4 w-4 text-[#2b6cb0]" />;
  };

  return (
    <section
      id="scenarios"
      data-halo-waypoint="scenarios"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-20 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col gap-6">
        <div className="max-w-[700px]">
          <h2 className="halo-display-ink text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
            {isEn ? "Everyday tasks, handled in one line" : "日常高频场景，一句话直接办妥"}
          </h2>
          <p className="mt-3.5 text-[15.5px] leading-[1.68] text-ink-secondary">
            {isEn
              ? "From shopping comparisons and local drafting to recurring form replay and hands-free voice—tuned to real Mac workflows."
              : "从多站比价、本地写作到周期填表复用与免窗口语音，细化到你每天真的会做的事。"}
          </p>
        </div>

        <SmoothTabs
          items={SCENARIO_CATEGORIES.map((c) => ({
            id: c.id,
            label: isEn ? c.tabEn : c.tabZh,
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
          variant="pill"
          className="flex-wrap self-start"
        />
      </div>

      {/* Sunlit Sky Editorial Micro-Scenario Stage */}
      <div className="relative mt-8 overflow-hidden rounded-[26px] shadow-[0_32px_88px_-28px_rgba(15,44,88,0.22),0_0_0_0.5px_rgba(17,24,39,0.08)]">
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
              "linear-gradient(180deg, rgba(16,46,90,0.18) 0%, rgba(16,46,90,0.08) 45%, rgba(16,42,36,0.28) 100%)",
          }}
        />

        <div className="relative z-10 px-5 py-7 sm:px-9 sm:py-10 lg:px-11 lg:py-11">
          <div key={active.id} className="halo-view-enter">
            {/* Compact Sky Header Row */}
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div className="inline-flex w-fit items-center gap-2 rounded-full bg-white/88 px-3.5 py-1.5 text-[13px] font-medium text-ink shadow-sm backdrop-blur-xl">
                {renderIcon(active.id)}
                <span>{isEn ? active.taglineEn : active.taglineZh}</span>
              </div>

              <p className="text-[14.5px] leading-[1.6] text-white/95 drop-shadow-[0_1px_10px_rgba(12,34,68,0.32)]">
                {isEn ? active.summaryEn : active.summaryZh}
              </p>
            </div>

            {/* 3 Concrete Micro-Scenario Frosted Milk-Glass Cards */}
            <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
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
                  className="halo-glass-light group flex flex-col justify-between rounded-[20px] p-5 text-left transition-[transform,background-color] duration-200 hover:-translate-y-0.5 hover:bg-white/88 sm:p-6"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-[15.5px] font-semibold tracking-[-0.015em] text-ink">
                        {isEn ? card.titleEn : card.titleZh}
                      </h3>
                      <span className="shrink-0 rounded-full bg-[#1f7a5c]/[0.09] px-2.5 py-0.5 text-[11.5px] font-medium text-[#1f7a5c]">
                        {isEn ? card.badgeEn : card.badgeZh}
                      </span>
                    </div>

                    <p className="mt-3.5 text-[14px] leading-[1.68] text-ink-secondary">
                      {isEn ? card.promptEn : card.promptZh}
                    </p>
                  </div>

                  <div className="mt-5 flex items-center justify-between border-t border-ink/[0.08] pt-3.5 text-[12px] text-ink-muted">
                    <span className="inline-flex items-center gap-1.5 font-mono">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#1f7a5c]/80" />
                      {isEn ? card.modeEn : card.modeZh}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
