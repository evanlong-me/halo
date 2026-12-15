import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";

export function BentoSection({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const isEn = locale === "en";

  return (
    <section
      id="architecture"
      className="mx-auto max-w-[1120px] scroll-mt-20 border-t border-white/[0.07] px-5 py-20 sm:px-8 sm:py-28"
    >
      <div className="max-w-[640px]">
        <h2 className="halo-display-gradient text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
          {dict.bentoSection.heading}
        </h2>
        <p className="mt-4 text-[16px] leading-[1.65] text-ink-secondary">
          {dict.bentoSection.body}
        </p>
      </div>

      {/* Raycast-style 2-row Asymmetric Glass Bento Grid (7+5, then 5+7) */}
      <div className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-12">
        {/* Tile 1: Wide Native AppKit HUD */}
        <article className="halo-bento-tile relative overflow-hidden rounded-2xl p-6 sm:p-8 md:col-span-7">
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-4 font-mono text-[14px] text-ink-muted">
            <span>NSVisualEffectView · hudWindow</span>
            <span className="text-ink-secondary">⌃ Space</span>
          </div>
          <div className="mt-6">
            <h3 className="text-[16px] font-semibold text-ink">
              {dict.bentoSection.nativeTitle}
            </h3>
            <p className="mt-2.5 max-w-[54ch] text-[16px] leading-[1.65] text-ink-secondary">
              {dict.bentoSection.nativeDesc}
            </p>
          </div>
          <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-white/[0.06] pt-4 font-mono text-[14px] text-ink-muted">
            <span>activationPolicy: accessory</span>
            <span>borderCurve: continuous</span>
            <span>LSMinimumSystemVersion: 14.0</span>
          </div>
        </article>

        {/* Tile 2: Safety by Physics */}
        <article className="halo-bento-tile relative overflow-hidden rounded-2xl p-6 sm:p-8 md:col-span-5">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-12 -bottom-12 h-40 w-40 rounded-full bg-[#ff6363]/16 blur-3xl"
          />
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-4 font-mono text-[14px] text-ink-muted">
            <span>cursor_daemon.rs</span>
            <span className="text-[#ff7d7d]">Esc</span>
          </div>
          <div className="mt-6">
            <h3 className="text-[16px] font-semibold text-ink">
              {dict.bentoSection.safetyTitle}
            </h3>
            <p className="mt-2.5 text-[16px] leading-[1.65] text-ink-secondary">
              {dict.bentoSection.safetyDesc}
            </p>
          </div>
        </article>

        {/* Tile 3: Built-in Permissions Center */}
        <article className="halo-bento-tile rounded-2xl p-6 sm:p-8 md:col-span-5">
          <div className="space-y-2 border-b border-white/[0.08] pb-4 font-mono text-[14px]">
            <div className="flex items-center justify-between">
              <span className="text-ink-secondary">
                {isEn ? "Accessibility" : "辅助功能"}
              </span>
              <span className="text-emerald">{isEn ? "Granted" : "已就绪"}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-ink-secondary">
                {isEn ? "Screen Recording" : "屏幕录制"}
              </span>
              <span className="text-emerald">{isEn ? "Granted" : "已就绪"}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-ink-secondary">
                {isEn ? "Automation" : "自动化与 AppleEvents"}
              </span>
              <span className="text-emerald">{isEn ? "Granted" : "已就绪"}</span>
            </div>
          </div>
          <div className="mt-6">
            <h3 className="text-[16px] font-semibold text-ink">
              {dict.bentoSection.permissionsTitle}
            </h3>
            <p className="mt-2.5 text-[16px] leading-[1.65] text-ink-secondary">
              {dict.bentoSection.permissionsDesc}
            </p>
          </div>
        </article>

        {/* Tile 4: Wide Persistent Trajectories */}
        <article className="halo-bento-tile rounded-2xl p-6 sm:p-8 md:col-span-7">
          <div className="space-y-2 border-b border-white/[0.08] pb-4 font-mono text-[14px] tabular-nums">
            <div className="flex items-center justify-between gap-4">
              <span className="truncate text-ink">
                {isEn ? "Release verification & notarization" : "发布前签名检查与构建核对"}
              </span>
              <span className="shrink-0 text-ink-muted">
                {isEn ? "18 steps · compacted" : "18 步 · 已压缩记忆"}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="truncate text-ink-secondary">
                {isEn ? "Organize desktop screenshots" : "按月份整理桌面截屏"}
              </span>
              <span className="shrink-0 text-ink-muted">
                {isEn ? "6 steps · 4m ago" : "6 步 · 4 分钟前"}
              </span>
            </div>
          </div>
          <div className="mt-6">
            <h3 className="text-[16px] font-semibold text-ink">
              {dict.bentoSection.trajectoriesTitle}
            </h3>
            <p className="mt-2.5 max-w-[54ch] text-[16px] leading-[1.65] text-ink-secondary">
              {dict.bentoSection.trajectoriesDesc}
            </p>
          </div>
        </article>
      </div>
    </section>
  );
}
