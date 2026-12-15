import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";

export function BentoSection({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const isEn = locale === "en";

  return (
    <section
      id="architecture"
      data-halo-waypoint="architecture"
      className="mx-auto max-w-[1160px] scroll-mt-20 px-4 py-20 sm:px-8 sm:py-28"
    >
      <div className="max-w-[640px]">
        <h2 className="halo-display-gradient text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
          {dict.bentoSection.heading}
        </h2>
        <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
          {dict.bentoSection.body}
        </p>
      </div>

      {/* Balanced 2x2 Luxury Architectural Gallery — equal visual density & bespoke live schematics */}
      <div className="mt-12 grid grid-cols-1 gap-5 md:grid-cols-2">
        {/* Panel 1: Native hudWindow Vibrancy & Shortcut Keycaps */}
        <article className="halo-studio-surface relative flex flex-col justify-between overflow-hidden rounded-[24px] p-7 sm:p-9">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-20 right-0 h-56 w-56 rounded-full bg-white/[0.045] blur-3xl"
          />
          <div className="relative flex min-h-[124px] items-center justify-between gap-4 border-b border-white/[0.07] pb-6">
            {/* Layered translucent glass depth visual */}
            <div className="relative h-20 w-40">
              <div className="absolute top-0 left-0 h-14 w-32 rounded-xl border border-white/[0.08] bg-white/[0.025]" />
              <div className="absolute top-3 left-4 h-14 w-32 rounded-xl border border-white/[0.12] bg-white/[0.05] backdrop-blur-md" />
              <div className="absolute top-6 left-8 flex h-14 w-32 items-center justify-between rounded-xl border border-white/[0.18] bg-[#10121a]/90 px-3 font-mono text-[11px] text-ink shadow-xl">
                <span>hudWindow</span>
                <span className="h-1.5 w-1.5 rounded-full bg-emerald" />
              </div>
            </div>

            {/* Tactile macOS Shortcut Keycaps */}
            <div className="flex items-center gap-2 font-mono text-[13px] text-ink">
              <kbd className="flex h-10 min-w-10 items-center justify-center rounded-xl border border-white/[0.14] bg-white/[0.05] px-3 shadow-[0_6px_16px_rgba(0,0,0,0.45)]">
                ⌃
              </kbd>
              <kbd className="flex h-10 items-center justify-center rounded-xl border border-white/[0.14] bg-white/[0.05] px-4 shadow-[0_6px_16px_rgba(0,0,0,0.45)]">
                Space
              </kbd>
            </div>
          </div>

          <div className="mt-7">
            <h3 className="text-[16px] font-semibold text-ink">
              {dict.bentoSection.nativeTitle}
            </h3>
            <p className="mt-2.5 text-[16px] leading-[1.68] text-ink-secondary">
              {dict.bentoSection.nativeDesc}
            </p>
            <p className="mt-5 font-mono text-[13px] text-ink-muted">
              NSVisualEffectView · activationPolicy: accessory
            </p>
          </div>
        </article>

        {/* Panel 2: Physical Cursor Daemon & Spring Physics Curve */}
        <article className="halo-studio-surface relative flex flex-col justify-between overflow-hidden rounded-[24px] p-7 sm:p-9">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-20 left-0 h-56 w-56 rounded-full bg-[#9ab8ff]/[0.06] blur-3xl"
          />
          <div className="relative flex min-h-[124px] items-center justify-between gap-4 border-b border-white/[0.07] pb-6">
            {/* Critically-damped spring curve schematic */}
            <svg
              viewBox="0 0 220 76"
              fill="none"
              aria-hidden="true"
              className="h-[74px] w-[200px] shrink-0"
            >
              <line x1="0" y1="62" x2="220" y2="62" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
              <line x1="0" y1="22" x2="220" y2="22" stroke="rgba(255,255,255,0.08)" strokeDasharray="3 4" strokeWidth="1" />
              <path
                d="M4 62 C 36 62, 48 12, 86 19 C 118 25, 146 21, 214 22"
                stroke="rgba(245,246,250,0.88)"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
              <circle cx="86" cy="19" r="3.5" fill="#FFFFFF" />
              <circle cx="86" cy="19" r="10" stroke="rgba(255,255,255,0.28)" strokeWidth="1" />
            </svg>

            <div className="flex flex-col items-end gap-2 font-mono">
              <kbd className="flex h-10 items-center justify-center rounded-xl border border-white/[0.14] bg-white/[0.05] px-4 text-[13px] text-ink shadow-[0_6px_16px_rgba(0,0,0,0.45)]">
                Esc
              </kbd>
              <span className="text-[11.5px] text-ink-muted">120Hz · ω=16.5</span>
            </div>
          </div>

          <div className="mt-7">
            <h3 className="text-[16px] font-semibold text-ink">
              {dict.bentoSection.safetyTitle}
            </h3>
            <p className="mt-2.5 text-[16px] leading-[1.68] text-ink-secondary">
              {dict.bentoSection.safetyDesc}
            </p>
            <p className="mt-5 font-mono text-[13px] text-ink-muted">
              halo-cursor · cursor_daemon.rs · hardware interrupt
            </p>
          </div>
        </article>

        {/* Panel 3: Built-in Permissions Center with 5-segment HairlineProgress */}
        <article className="halo-studio-surface relative flex flex-col justify-between overflow-hidden rounded-[24px] p-7 sm:p-9">
          <div className="min-h-[124px] border-b border-white/[0.07] pb-6 font-mono text-[13px]">
            <div className="flex items-center justify-between tabular-nums">
              <span className="text-ink">{isEn ? "Core TCC permissions" : "核心权限状态"}</span>
              <span className="text-emerald">5 / 5</span>
            </div>
            <div className="mt-2.5 flex items-center gap-1.5" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <span key={i} className="h-[2.5px] flex-1 rounded-full bg-emerald" />
              ))}
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2 text-[12px] text-ink-secondary">
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald" />
                {isEn ? "Accessibility" : "辅助功能"}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald" />
                {isEn ? "Screen" : "屏幕录制"}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald" />
                {isEn ? "Automation" : "自动化"}
              </span>
            </div>
          </div>

          <div className="mt-7">
            <h3 className="text-[16px] font-semibold text-ink">
              {dict.bentoSection.permissionsTitle}
            </h3>
            <p className="mt-2.5 text-[16px] leading-[1.68] text-ink-secondary">
              {dict.bentoSection.permissionsDesc}
            </p>
            <p className="mt-5 font-mono text-[13px] text-ink-muted">
              System Settings deep-links · live TCC polling
            </p>
          </div>
        </article>

        {/* Panel 4: Persistent Trajectories & Memory Compaction */}
        <article className="halo-studio-surface relative flex flex-col justify-between overflow-hidden rounded-[24px] p-7 sm:p-9">
          <div className="min-h-[124px] space-y-2.5 border-b border-white/[0.07] pb-6 font-mono text-[12.5px] tabular-nums">
            <div className="flex items-center justify-between rounded-lg bg-white/[0.04] px-3 py-2">
              <span className="truncate text-ink">
                {isEn ? "Release signing verification" : "发布前签名检查与构建核对"}
              </span>
              <span className="shrink-0 text-emerald">
                {isEn ? "18 steps · 6 compacted" : "18 步 · 压缩 6 条"}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-white/[0.025] px-3 py-2">
              <span className="truncate text-ink-secondary">
                {isEn ? "Archive desktop screenshots" : "整理桌面截屏与临时文件"}
              </span>
              <span className="shrink-0 text-ink-muted">
                {isEn ? "6 steps · 14m ago" : "6 步 · 14 分钟前"}
              </span>
            </div>
          </div>

          <div className="mt-7">
            <h3 className="text-[16px] font-semibold text-ink">
              {dict.bentoSection.trajectoriesTitle}
            </h3>
            <p className="mt-2.5 text-[16px] leading-[1.68] text-ink-secondary">
              {dict.bentoSection.trajectoriesDesc}
            </p>
            <p className="mt-5 font-mono text-[13px] text-ink-muted">
              sessions.ts · context.ts · unlimited steps
            </p>
          </div>
        </article>
      </div>
    </section>
  );
}
