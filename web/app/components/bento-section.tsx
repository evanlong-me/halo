import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";
import { EyeIcon, MicIcon, RefreshIcon, ShieldIcon, ZapIcon } from "./halo-logo";
import { SkyBackdrop } from "./sky-backdrop";

/**
 * Sunlit Wildflower Meadow & Airy 12-Column Bento Grid:
 * Mathematically aligned 7/5 + 5/7 translucent mist tiles floating over wildflowers —
 * tidy, calm, borderless, zero duplication with ModesStage.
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

      <div className="relative z-10 mx-auto max-w-[1160px] px-4 py-24 sm:px-8 sm:py-32">
        <div className="max-w-[540px]">
          <h2 className="halo-display-ink text-balance text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
            {dict.bentoSection.heading}
          </h2>
          <p className="mt-3 text-[16px] leading-[1.68] text-ink/80">
            {dict.bentoSection.body}
          </p>
        </div>

        {/* Neat 12-column airy sunlit Bento grid (7+5 / 5+7) */}
        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-12">
          {/* Tile 01 (7 cols): Fast & Token-light */}
          <article className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl md:col-span-7 sm:p-8">
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <ZapIcon className="h-3.5 w-3.5" />
                  <span>01</span>
                </span>
                <span className="text-ink-muted">{isEn ? "Speed & Tokens" : "极速 · 省 Token"}</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.nativeTitle}
              </h3>
              <p className="mt-2 max-w-[44ch] text-[14.5px] leading-[1.68] text-ink-secondary">
                {dict.bentoSection.nativeDesc}
              </p>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-ink-secondary">
              <span className="inline-flex items-center gap-1.5">
                <ZapIcon className="h-3.5 w-3.5 text-[#236c4e]" />
                <span>{isEn ? "Screenshot-free routine" : "常规操作免截图"}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <EyeIcon className="h-3.5 w-3.5 text-[#2d6a9f]" />
                <span>{isEn ? "Fluid live view" : "复杂界面实时看屏"}</span>
              </span>
            </div>
          </article>

          {/* Tile 02 (5 cols): Voice & Instant Stop */}
          <article className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl md:col-span-5 sm:p-8">
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <MicIcon className="h-3.5 w-3.5" />
                  <span>02</span>
                </span>
                <span className="text-ink-muted">{isEn ? "Voice & Safety" : "语音 · 随时停"}</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.safetyTitle}
              </h3>
              <p className="mt-2 text-[14.5px] leading-[1.68] text-ink-secondary">
                {dict.bentoSection.safetyDesc}
              </p>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[12.5px] text-ink">
              <span>
                {isEn ? "Right ⌥" : "右 Option"}{" "}
                <span className="font-sans text-ink-muted">{isEn ? "Talk" : "说话"}</span>
              </span>
              <span>
                ⌃ Space{" "}
                <span className="font-sans text-ink-muted">{isEn ? "Open" : "呼出"}</span>
              </span>
              <span>
                Esc{" "}
                <span className="font-sans text-ink-muted">{isEn ? "Stop" : "停手"}</span>
              </span>
            </div>
          </article>

          {/* Tile 03 (5 cols): Minimal 4 Permissions */}
          <article className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl md:col-span-5 sm:p-8">
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <ShieldIcon className="h-3.5 w-3.5" />
                  <span>03</span>
                </span>
                <span className="font-mono text-ink-muted">4 / 4</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.permissionsTitle}
              </h3>
              <p className="mt-2 text-[14.5px] leading-[1.68] text-ink-secondary">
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
                  ? "Accessibility · Screen · Mic · Automation"
                  : "辅助功能 · 录屏 · 麦克风 · 自动化"}
              </p>
            </div>
          </article>

          {/* Tile 04 (7 cols): Long Memory & 1-Click Replay */}
          <article className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl md:col-span-7 sm:p-8">
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <RefreshIcon className="h-3.5 w-3.5" />
                  <span>04</span>
                </span>
                <span className="text-ink-muted">{isEn ? "Replayable" : "不断线 · 可复用"}</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.trajectoriesTitle}
              </h3>
              <p className="mt-2 max-w-[44ch] text-[14.5px] leading-[1.68] text-ink-secondary">
                {dict.bentoSection.trajectoriesDesc}
              </p>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-3 font-mono text-[12.5px] text-ink-secondary">
              <span className="text-ink">{isEn ? "Run once" : "跑通一次"}</span>
              <span className="text-ink-muted">→</span>
              <span className="text-ink">{isEn ? "Saved on Mac" : "留存本机"}</span>
              <span className="text-ink-muted">→</span>
              <span className="font-medium text-[#236c4e]">
                {isEn ? "1-click replay" : "下次一键重跑"}
              </span>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
