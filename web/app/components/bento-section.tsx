import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";

export function BentoSection({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const isEn = locale === "en";

  return (
    <section
      id="architecture"
      data-halo-waypoint="architecture"
      className="mx-auto max-w-[1080px] scroll-mt-20 border-t border-white/[0.06] px-4 py-20 sm:px-8 sm:py-28"
    >
      <div className="max-w-[620px]">
        <h2 className="halo-display-gradient text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
          {dict.bentoSection.heading}
        </h2>
        <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
          {dict.bentoSection.body}
        </p>
      </div>

      {/* Containerless 2x2 Architectural Hairline Grid — zero thick box borders */}
      <div className="mt-14 grid grid-cols-1 border-t border-white/[0.06] md:grid-cols-2">
        {/* Cell 1: Native hudWindow */}
        <article className="border-b border-white/[0.06] py-8 md:border-r md:pr-10">
          <div className="flex items-center justify-between font-mono text-[13px] text-ink-muted">
            <span>NSVisualEffectView · hudWindow</span>
            <span className="text-ink-secondary">⌃ Space</span>
          </div>
          <h3 className="mt-5 text-[16px] font-semibold text-ink">
            {dict.bentoSection.nativeTitle}
          </h3>
          <p className="mt-2.5 max-w-[52ch] text-[16px] leading-[1.68] text-ink-secondary">
            {dict.bentoSection.nativeDesc}
          </p>
          <p className="mt-6 font-mono text-[13px] text-ink-muted">
            activationPolicy: accessory · borderCurve: continuous
          </p>
        </article>

        {/* Cell 2: Physical Safety */}
        <article className="border-b border-white/[0.06] py-8 md:pl-10">
          <div className="flex items-center justify-between font-mono text-[13px] text-ink-muted">
            <span>halo-cursor · cursor_daemon.rs</span>
            <span className="text-ink-secondary">Esc</span>
          </div>
          <h3 className="mt-5 text-[16px] font-semibold text-ink">
            {dict.bentoSection.safetyTitle}
          </h3>
          <p className="mt-2.5 max-w-[52ch] text-[16px] leading-[1.68] text-ink-secondary">
            {dict.bentoSection.safetyDesc}
          </p>
          <p className="mt-6 font-mono text-[13px] text-ink-muted">
            mouseTakeoverGuard: true · hardware interrupt
          </p>
        </article>

        {/* Cell 3: Permissions Center with real 5-segment HairlineProgress */}
        <article className="border-b border-white/[0.06] py-8 md:border-r md:border-b-0 md:pr-10">
          <div className="flex items-center justify-between font-mono text-[13px] text-ink-muted tabular-nums">
            <span>{isEn ? "Core TCC permissions" : "核心权限状态"}</span>
            <span className="text-emerald">5/5</span>
          </div>
          <div className="mt-2.5 flex items-center gap-1.5" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} className="h-[2px] flex-1 rounded-full bg-emerald" />
            ))}
          </div>
          <h3 className="mt-6 text-[16px] font-semibold text-ink">
            {dict.bentoSection.permissionsTitle}
          </h3>
          <p className="mt-2.5 max-w-[52ch] text-[16px] leading-[1.68] text-ink-secondary">
            {dict.bentoSection.permissionsDesc}
          </p>
        </article>

        {/* Cell 4: Persistent Trajectories */}
        <article className="py-8 md:pl-10">
          <div className="flex items-center justify-between font-mono text-[13px] text-ink-muted tabular-nums">
            <span>sessions.ts · context.ts</span>
            <span className="text-ink-secondary">
              {isEn ? "Auto-compaction" : "自动滚动压缩"}
            </span>
          </div>
          <h3 className="mt-5 text-[16px] font-semibold text-ink">
            {dict.bentoSection.trajectoriesTitle}
          </h3>
          <p className="mt-2.5 max-w-[52ch] text-[16px] leading-[1.68] text-ink-secondary">
            {dict.bentoSection.trajectoriesDesc}
          </p>
          <p className="mt-6 font-mono text-[13px] text-ink-muted">
            {isEn
              ? "Unlimited steps · Resumable local trajectories"
              : "无限步数 · 本地可续跑轨迹"}
          </p>
        </article>
      </div>
    </section>
  );
}
