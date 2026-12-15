"use client";

import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

const EARLY_BIRD_CAP = 100;

export function HeroCountLine({ align = "center" }: { align?: "left" | "center" }) {
  const { dict } = useI18n();
  const { totalCount } = useWaitlist();

  const filled = Math.min(totalCount, EARLY_BIRD_CAP);
  const remaining = Math.max(0, EARLY_BIRD_CAP - filled);
  const pct = Math.min(100, Math.round((filled / EARLY_BIRD_CAP) * 100));
  const isFull = totalCount >= EARLY_BIRD_CAP;

  return (
    <div
      className={`w-full max-w-[520px] ${
        align === "center" ? "mx-auto mt-6" : "mt-5"
      }`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[14px]">
        <span className="inline-flex items-center gap-2 font-medium text-ink">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              isFull ? "bg-ink-muted" : "bg-ink halo-dot-pulse"
            }`}
          />
          {dict.hero.earlyBirdTitle}
        </span>
        <span className="font-mono text-[13px] text-ink-secondary tabular-nums">
          {filled} / {EARLY_BIRD_CAP}
        </span>
      </div>

      {/* Pure monochrome luminous hairline progress bar */}
      <div
        role="progressbar"
        aria-valuenow={filled}
        aria-valuemin={0}
        aria-valuemax={EARLY_BIRD_CAP}
        aria-label={dict.hero.earlyBirdTitle}
        className="relative mt-2.5 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.12]"
      >
        <div
          className="halo-progress-sheen relative h-full overflow-hidden rounded-full bg-gradient-to-r from-white/80 via-white to-white shadow-[0_0_12px_rgba(255,255,255,0.5)] transition-[width] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            width: filled > 0 ? `${Math.max(4, pct)}%` : "3%",
          }}
        />
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[13px] text-ink-secondary/80 tabular-nums">
        <span>
          {isFull
            ? dict.hero.earlyBirdFull(totalCount)
            : dict.hero.earlyBirdRemaining(filled, remaining)}
        </span>
        <span>{dict.hero.platformNote}</span>
      </div>
    </div>
  );
}
