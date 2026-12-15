"use client";

import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

const EARLY_BIRD_CAP = 100;

export function HeroCountLine() {
  const { dict } = useI18n();
  const { totalCount } = useWaitlist();

  const filled = Math.min(totalCount, EARLY_BIRD_CAP);
  const remaining = Math.max(0, EARLY_BIRD_CAP - filled);
  const pct = Math.min(100, Math.round((filled / EARLY_BIRD_CAP) * 100));
  const isFull = totalCount >= EARLY_BIRD_CAP;

  return (
    <div className="mx-auto mt-6 w-full max-w-[520px]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[14px]">
        <span className="inline-flex items-center gap-2 font-medium text-ink">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              isFull ? "bg-ink-muted" : "bg-[#ff6363] halo-dot-pulse"
            }`}
          />
          {dict.hero.earlyBirdTitle}
        </span>
        <span className="font-mono text-[13px] text-ink-secondary tabular-nums">
          {filled} / {EARLY_BIRD_CAP}
        </span>
      </div>

      {/* Smooth hairline early-bird progress bar */}
      <div
        role="progressbar"
        aria-valuenow={filled}
        aria-valuemin={0}
        aria-valuemax={EARLY_BIRD_CAP}
        aria-label={dict.hero.earlyBirdTitle}
        className="relative mt-2.5 h-[4px] w-full overflow-hidden rounded-full bg-white/[0.08]"
      >
        <div
          className="halo-progress-sheen relative h-full overflow-hidden rounded-full transition-[width] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            width: filled > 0 ? `${Math.max(4, pct)}%` : "3%",
            background:
              "linear-gradient(90deg, #ff6363 0%, #ff8259 62%, #f5f5f7 100%)",
          }}
        />
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[13px] text-ink-muted tabular-nums">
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
