import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";
import { SkyBackdrop } from "./sky-backdrop";

/**
 * Full-bleed Sunlit Wildflower Meadow & Pale Sky showcase:
 * Seamless frosted milk-glass cards float gracefully over softly swaying daisies & sky.
 */
export function BentoSection({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const isEn = locale === "en";

  const cards = [
    {
      num: "01",
      tag: isEn ? "Instant summon" : "随呼随到",
      title: dict.bentoSection.nativeTitle,
      desc: dict.bentoSection.nativeDesc,
      foot: isEn ? "Menu-bar resident · Light footprint" : "常驻菜单栏 · 轻盈无感",
    },
    {
      num: "02",
      tag: isEn ? "Always in control" : "随时停手",
      title: dict.bentoSection.safetyTitle,
      desc: dict.bentoSection.safetyDesc,
      foot: isEn ? "Move mouse or press Esc to pause" : "动鼠标或按 Esc 立即暂停",
    },
    {
      num: "03",
      tag: isEn ? "Every app" : "全场景兼容",
      title: dict.bentoSection.permissionsTitle,
      desc: dict.bentoSection.permissionsDesc,
      foot: isEn ? "Browser, Docs, Sheets & system apps" : "网页、文档、表格与系统应用全覆盖",
    },
    {
      num: "04",
      tag: isEn ? "Resumable" : "随时续跑",
      title: dict.bentoSection.trajectoriesTitle,
      desc: dict.bentoSection.trajectoriesDesc,
      foot: isEn ? "History saved locally on your Mac" : "任务记录自动留存本机",
    },
  ] as const;

  return (
    <section
      id="architecture"
      data-halo-waypoint="architecture"
      className="relative w-full scroll-mt-24 overflow-hidden"
    >
      <SkyBackdrop
        src="/visuals/meadow-horizon-closing.webp"
        objectPosition="bottom"
        driftVariant="a"
        parallax={16}
      />
      {/* Airy porcelain mist feathering top & bottom edges seamlessly into surrounding daylight sections */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg, #f7f9fc 0%, rgba(247,249,252,0.45) 18%, rgba(247,249,252,0.12) 55%, rgba(247,249,252,0.5) 86%, #f7f9fc 100%)",
        }}
      />

      <div className="relative z-10 mx-auto max-w-[1160px] px-4 py-24 sm:px-8 sm:py-32">
        <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12 lg:gap-12">
          {/* Left Editorial Column */}
          <div className="lg:col-span-5">
            <h2 className="halo-display-ink text-balance text-[clamp(1.9rem,3.15vw,2.55rem)] leading-[1.12] font-bold tracking-[-0.04em]">
              {dict.bentoSection.heading}
            </h2>
            <p className="mt-5 max-w-[40ch] text-[16px] leading-[1.7] text-ink/85">
              {dict.bentoSection.body}
            </p>

            {/* Quiet borderless frosted milk-glass shortcut hints */}
            <div className="mt-8 flex flex-wrap items-center gap-3 text-[13.5px]">
              <div className="halo-glass-light inline-flex items-center gap-2.5 rounded-full px-4 py-2">
                <span className="font-mono font-medium text-ink">⌃ Space</span>
                <span className="h-3 w-px bg-ink/15" aria-hidden="true" />
                <span className="text-ink-secondary">
                  {isEn ? "Summon anytime" : "随时呼出"}
                </span>
              </div>

              <div className="halo-glass-light inline-flex items-center gap-2.5 rounded-full px-4 py-2">
                <span className="font-mono font-medium text-ink">Esc</span>
                <span className="h-3 w-px bg-ink/15" aria-hidden="true" />
                <span className="text-ink-secondary">
                  {isEn ? "Stop immediately" : "立刻停手"}
                </span>
              </div>
            </div>

            {/* Clean 5-segment readiness indicator */}
            <div className="mt-9 max-w-[360px] border-t border-ink/[0.12] pt-6 text-[13.5px]">
              <div className="flex items-center justify-between tabular-nums">
                <span className="font-medium text-ink">
                  {isEn ? "macOS Readiness Check" : "macOS 基础授权状态"}
                </span>
                <span className="font-mono font-medium text-ink">5 / 5</span>
              </div>
              <div className="mt-2.5 flex items-center gap-1.5" aria-hidden="true">
                {[0, 1, 2, 3, 4].map((i) => (
                  <span key={i} className="h-[2.5px] flex-1 rounded-full bg-[#111318]/80" />
                ))}
              </div>
              <p className="mt-3 text-[13px] text-ink-secondary">
                {isEn
                  ? "Accessibility · Screen · Automation · Files · Hotkeys"
                  : "辅助功能 · 屏幕查看 · 应用协同 · 文件目录 · 快捷键"}
              </p>
            </div>
          </div>

          {/* Right Column: 4 Seamless Frosted Milk-Glass Cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-7">
            {cards.map((card) => (
              <article
                key={card.num}
                className="halo-glass-light flex flex-col justify-between rounded-[22px] p-6 sm:p-7"
              >
                <div className="flex items-center justify-between text-[12.5px] text-ink-muted">
                  <span className="font-mono tabular-nums">{card.num}</span>
                  <span>{card.tag}</span>
                </div>
                <div className="mt-5">
                  <h3 className="text-[16px] font-semibold text-ink">{card.title}</h3>
                  <p className="mt-2.5 text-[15px] leading-[1.68] text-ink-secondary">{card.desc}</p>
                </div>
                <p className="mt-6 border-t border-ink/[0.08] pt-3.5 text-[12.5px] text-ink-muted">
                  {card.foot}
                </p>
              </article>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
