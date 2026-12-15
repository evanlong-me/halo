import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";

/**
 * Full-bleed tactile materiality showcase backed by `prism-glass-craft.webp`:
 * Left column rests cleanly in the quiet dark gallery negative space;
 * Right column floats 4 genuine frosted smoked-glass surfaces refracting the machined aluminum & optical glass underneath.
 */
export function BentoSection({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const isEn = locale === "en";

  return (
    <section
      id="architecture"
      data-halo-waypoint="architecture"
      className="relative w-full scroll-mt-24 overflow-hidden border-y border-white/[0.07]"
    >
      {/* Full-bleed precision aluminum & frosted glass macro studio visual */}
      <img
        src="/visuals/prism-glass-craft.webp"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover object-right opacity-80 select-none"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(90deg, rgba(6,7,11,0.94) 0%, rgba(6,7,11,0.78) 42%, rgba(6,7,11,0.42) 76%, rgba(6,7,11,0.58) 100%)",
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg, #06070b 0%, rgba(6,7,11,0.12) 18%, rgba(6,7,11,0.12) 82%, #06070b 100%)",
        }}
      />

      <div className="relative z-10 mx-auto max-w-[1220px] px-4 py-24 sm:px-8 sm:py-32">
        <div className="grid grid-cols-1 items-start gap-12 lg:grid-cols-12 lg:gap-10">
          {/* Left Editorial Column in clean dark negative space */}
          <div className="lg:col-span-5 lg:pt-4">
            <h2 className="halo-display-gradient text-[clamp(2rem,3.6vw,2.75rem)] leading-[1.08] font-bold tracking-[-0.04em]">
              {dict.bentoSection.heading}
            </h2>
            <p className="mt-5 max-w-[44ch] text-[16px] leading-[1.7] text-ink/85">
              {dict.bentoSection.body}
            </p>

            {/* Tactile macOS Shortcut Keycap Cluster */}
            <div className="mt-9 flex flex-wrap items-center gap-3 font-mono text-[13px] text-ink">
              <div className="inline-flex items-center gap-1.5 rounded-2xl border border-white/[0.12] bg-[#0a0c12]/70 p-2 backdrop-blur-xl">
                <kbd className="flex h-9 min-w-9 items-center justify-center rounded-lg border border-white/[0.15] bg-white/[0.06] px-2.5">
                  ⌃
                </kbd>
                <kbd className="flex h-9 items-center justify-center rounded-lg border border-white/[0.15] bg-white/[0.06] px-3.5">
                  Space
                </kbd>
                <span className="px-2 text-[12px] text-ink-secondary">
                  {isEn ? "Summon" : "毫秒唤起"}
                </span>
              </div>

              <div className="inline-flex items-center gap-1.5 rounded-2xl border border-white/[0.12] bg-[#0a0c12]/70 p-2 backdrop-blur-xl">
                <kbd className="flex h-9 items-center justify-center rounded-lg border border-white/[0.15] bg-white/[0.06] px-3">
                  Esc
                </kbd>
                <span className="px-2 text-[12px] text-ink-secondary">
                  {isEn ? "Instant stop" : "物理急停"}
                </span>
              </div>
            </div>

            {/* Live 5-segment TCC HairlineProgress */}
            <div className="mt-10 max-w-[380px] border-t border-white/[0.1] pt-6 font-mono text-[13px]">
              <div className="flex items-center justify-between tabular-nums">
                <span className="text-ink/90">
                  {isEn ? "macOS Core TCC Permissions" : "macOS 核心 TCC 权限"}
                </span>
                <span className="text-emerald">5 / 5</span>
              </div>
              <div className="mt-2.5 flex items-center gap-1.5" aria-hidden="true">
                {[0, 1, 2, 3, 4].map((i) => (
                  <span key={i} className="h-[2.5px] flex-1 rounded-full bg-emerald" />
                ))}
              </div>
              <p className="mt-3 text-[12px] text-ink-secondary/80">
                {isEn
                  ? "Accessibility · Screen Recording · Automation · Files · Clipboard"
                  : "辅助功能 · 屏幕录制 · 自动化 · 文件目录 · 剪贴板"}
              </p>
            </div>
          </div>

          {/* Right Column: 4 Real Frosted Smoked-Glass Panels Refracting the Aluminum/Glass Macro Photo */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-7">
            <article className="flex flex-col justify-between rounded-[22px] border border-white/[0.12] bg-[#090b12]/68 p-6 shadow-[0_24px_60px_rgba(0,0,0,0.5)] backdrop-blur-2xl">
              <div className="flex items-center justify-between font-mono text-[12px] text-ink-secondary">
                <span>hudWindow</span>
                <span className="text-emerald">AppKit</span>
              </div>
              <div className="mt-5">
                <h3 className="text-[16px] font-semibold text-ink">
                  {dict.bentoSection.nativeTitle}
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.65] text-ink/80">
                  {dict.bentoSection.nativeDesc}
                </p>
              </div>
              <p className="mt-5 border-t border-white/[0.08] pt-3.5 font-mono text-[12px] text-ink-muted">
                activationPolicy: accessory
              </p>
            </article>

            <article className="flex flex-col justify-between rounded-[22px] border border-white/[0.12] bg-[#090b12]/68 p-6 shadow-[0_24px_60px_rgba(0,0,0,0.5)] backdrop-blur-2xl">
              <div className="flex items-center justify-between font-mono text-[12px] text-ink-secondary">
                <span>halo-cursor</span>
                <span>120Hz · ω=16.5</span>
              </div>
              <div className="mt-5">
                <h3 className="text-[16px] font-semibold text-ink">
                  {dict.bentoSection.safetyTitle}
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.65] text-ink/80">
                  {dict.bentoSection.safetyDesc}
                </p>
              </div>
              <p className="mt-5 border-t border-white/[0.08] pt-3.5 font-mono text-[12px] text-ink-muted">
                cursor_daemon.rs · hardware interrupt
              </p>
            </article>

            <article className="flex flex-col justify-between rounded-[22px] border border-white/[0.12] bg-[#090b12]/68 p-6 shadow-[0_24px_60px_rgba(0,0,0,0.5)] backdrop-blur-2xl">
              <div className="flex items-center justify-between font-mono text-[12px] text-ink-secondary">
                <span>TCC Center</span>
                <span className="text-emerald">5 / 5</span>
              </div>
              <div className="mt-5">
                <h3 className="text-[16px] font-semibold text-ink">
                  {dict.bentoSection.permissionsTitle}
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.65] text-ink/80">
                  {dict.bentoSection.permissionsDesc}
                </p>
              </div>
              <p className="mt-5 border-t border-white/[0.08] pt-3.5 font-mono text-[12px] text-ink-muted">
                System Settings deep-links
              </p>
            </article>

            <article className="flex flex-col justify-between rounded-[22px] border border-white/[0.12] bg-[#090b12]/68 p-6 shadow-[0_24px_60px_rgba(0,0,0,0.5)] backdrop-blur-2xl">
              <div className="flex items-center justify-between font-mono text-[12px] text-ink-secondary">
                <span>Trajectories</span>
                <span>Auto-compact</span>
              </div>
              <div className="mt-5">
                <h3 className="text-[16px] font-semibold text-ink">
                  {dict.bentoSection.trajectoriesTitle}
                </h3>
                <p className="mt-2.5 text-[15px] leading-[1.65] text-ink/80">
                  {dict.bentoSection.trajectoriesDesc}
                </p>
              </div>
              <p className="mt-5 border-t border-white/[0.08] pt-3.5 font-mono text-[12px] text-ink-muted">
                sessions.ts · unlimited steps
              </p>
            </article>
          </div>
        </div>
      </div>
    </section>
  );
}
