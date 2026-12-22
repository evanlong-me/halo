import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";
import {
  CpuIcon,
  EyeIcon,
  MicIcon,
  RefreshIcon,
  ShieldIcon,
  SparkleIcon,
  ZapIcon,
} from "./halo-logo";
import { SkyBackdrop } from "./sky-backdrop";

/**
 * Sunlit Wildflower Meadow & Airy 12-Column Bento Grid:
 * Mathematically aligned 7/5 + 5/7 translucent mist tiles floating over wildflowers —
 * spotlighting Halo's real native engineering (5fps SCStream eye-hand-mouth sync,
 * dual-brain decision slot & skill crystallization, offline voice + silence budget,
 * and 4 minimal permissions + hardware-bound encrypted vault).
 */
export function BentoSection({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const isEn = locale === "en";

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
      <div
        aria-hidden="true"
        className="halo-meadow-feather-bento pointer-events-none absolute inset-0"
      />

      <div className="relative z-10 mx-auto max-w-[1160px] px-4 py-16 sm:px-8 sm:py-28">
        <div className="max-w-[580px]">
          <h2
            data-halo-anchor="architecture"
            data-halo-anchor-align="right-top"
            data-halo-whisper-zh="待命中"
            data-halo-whisper-en="Ready"
            className="halo-display-ink inline-block text-balance text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]"
          >
            {dict.bentoSection.heading}
          </h2>
          <p className="mt-3 text-[16px] leading-[1.68] text-ink/80">
            {dict.bentoSection.body}
          </p>
        </div>

        {/* Neat 12-column airy sunlit Bento grid (7+5 / 5+7) */}
        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-12">
          {/* Tile 01 (7 cols): 5fps Live SCStream Eye-Hand-Mouth Sync */}
          <article
            data-halo-frame="bento-01"
            data-halo-auto-frame="true"
            data-halo-hover-frame="true"
            data-halo-frame-pad="6"
            data-halo-frame-radius="24"
            data-halo-frame-label-zh="已框选"
            data-halo-frame-label-en="Selected"
            className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl transition-colors duration-200 hover:bg-white/76 md:col-span-7 sm:p-8"
          >
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <EyeIcon className="h-3.5 w-3.5" />
                  <span>01</span>
                </span>
                <span className="text-ink-muted">{isEn ? "Live vision" : "实时看屏"}</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.nativeTitle}
              </h3>
              <p className="mt-2 max-w-[52ch] text-[14.5px] leading-[1.68] text-ink-secondary">
                {dict.bentoSection.nativeDesc}
              </p>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-ink-secondary">
              <span className="inline-flex items-center gap-1.5">
                <ZapIcon className="h-3.5 w-3.5 text-[#236c4e]" />
                <span>{isEn ? "Live screen tracking" : "流畅实时看屏"}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <RefreshIcon className="h-3.5 w-3.5 text-[#2d6a9f]" />
                <span>{isEn ? "Steps aside on change" : "画面变了自动停手"}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <SparkleIcon className="h-3.5 w-3.5 text-[#236c4e]" />
                <span>{isEn ? "Natural hand-drawn marks" : "自然手绘圈注"}</span>
              </span>
            </div>
          </article>

          {/* Tile 02 (5 cols): Dual-Brain Decision Slot, Usage & 1-Click Replay */}
          <article
            data-halo-frame="bento-02"
            data-halo-hover-frame="true"
            data-halo-frame-pad="6"
            data-halo-frame-radius="24"
            data-halo-frame-label-zh="已框选"
            data-halo-frame-label-en="Selected"
            className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl transition-colors duration-200 hover:bg-white/76 md:col-span-5 sm:p-8"
          >
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <CpuIcon className="h-3.5 w-3.5" />
                  <span>02</span>
                </span>
                <span className="text-ink-muted">{isEn ? "Routing & Replay" : "双脑与轨迹"}</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.trajectoriesTitle}
              </h3>
              <p className="mt-2 text-[14.5px] leading-[1.68] text-ink-secondary">
                {dict.bentoSection.trajectoriesDesc}
              </p>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-2 font-mono text-[12px] text-ink-secondary">
              <span className="text-ink">{isEn ? "Fast helper" : "快判搭档"}</span>
              <span className="text-ink-muted">→</span>
              <span className="text-ink">{isEn ? "1-click replay" : "一键重跑"}</span>
              <span className="text-ink-muted">→</span>
              <span className="font-medium text-[#236c4e]">{isEn ? "Reusable skill" : "存为常用技能"}</span>
            </div>
          </article>

          {/* Tile 03 (5 cols): Restrained Proactive Help & Silence Budget */}
          <article
            data-halo-frame="bento-03"
            data-halo-hover-frame="true"
            data-halo-frame-pad="6"
            data-halo-frame-radius="24"
            data-halo-frame-label-zh="已框选"
            data-halo-frame-label-en="Selected"
            className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl transition-colors duration-200 hover:bg-white/76 md:col-span-5 sm:p-8"
          >
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <MicIcon className="h-3.5 w-3.5" />
                  <span>03</span>
                </span>
                <span className="text-ink-muted">{isEn ? "Quiet Initiative" : "主动不打扰"}</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.safetyTitle}
              </h3>
              <p className="mt-2 text-[14.5px] leading-[1.68] text-ink-secondary">
                {dict.bentoSection.safetyDesc}
              </p>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px] text-ink-secondary">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-[#236c4e]/75" />
                <span>{isEn ? "Instant suggestions" : "点开即得建议"}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-[#236c4e]/75" />
                <span>{isEn ? "Auto-quiets if ignored" : "忽略自动安静"}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-[#236c4e]/75" />
                <span>{isEn ? "Fades cleanly" : "过期自动收起"}</span>
              </span>
            </div>
          </article>

          {/* Tile 04 (7 cols): Minimal 4 Permissions + Hardware-Bound Vault */}
          <article
            data-halo-frame="bento-04"
            data-halo-hover-frame="true"
            data-halo-frame-pad="6"
            data-halo-frame-radius="24"
            data-halo-frame-label-zh="已框选"
            data-halo-frame-label-en="Selected"
            className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl transition-colors duration-200 hover:bg-white/76 md:col-span-7 sm:p-8"
          >
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <ShieldIcon className="h-3.5 w-3.5" />
                  <span>04</span>
                </span>
                <span className="font-mono text-ink-muted">4 / 4</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.permissionsTitle}
              </h3>
              <p className="mt-2 max-w-[52ch] text-[14.5px] leading-[1.68] text-ink-secondary">
                {dict.bentoSection.permissionsDesc}
              </p>
            </div>

            <div className="mt-7">
              <div className="flex items-center gap-1.5" aria-hidden="true">
                {[0, 1, 2, 3].map((i) => (
                  <span
                    key={i}
                    className="h-[2.5px] flex-1 rounded-full bg-[#236c4e]/80"
                  />
                ))}
              </div>
              <p className="mt-2.5 text-[12.5px] text-ink-muted">
                {isEn
                  ? "Accessibility · Screen · Mic · Automation · Encrypted locally"
                  : "辅助功能 · 录屏 · 麦克风 · 自动化 · 密钥本机加密"}
              </p>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
