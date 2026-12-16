"use client";

import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

const EARLY_BIRD_CAP = 100;

export function HeroCountLine({
  align = "center",
  tone = "light",
}: {
  align?: "left" | "center";
  tone?: "light" | "sky";
}) {
  const { dict } = useI18n();
  const { totalCount } = useWaitlist();

  const filled = Math.min(totalCount, EARLY_BIRD_CAP);
  const remaining = Math.max(0, EARLY_BIRD_CAP - filled);
  const pct = Math.min(100, Math.round((filled / EARLY_BIRD_CAP) * 100));
  const isFull = totalCount >= EARLY_BIRD_CAP;
  const isSky = tone === "sky";

  return (
    <div
      className={`w-full max-w-[520px] ${
        align === "center" ? "mx-auto mt-6" : "mt-5"
      }`}
    >
      <div className="flex items-center justify-between gap-x-3 gap-y-1 text-[13px] sm:text-[14px]">
        <span
          className={`inline-flex min-w-0 items-center gap-2 font-medium ${
            isSky ? "text-white" : "text-ink"
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              isFull
                ? isSky
                  ? "bg-white/50"
                  : "bg-ink-muted"
                : isSky
                  ? "bg-white halo-dot-pulse"
                  : "bg-[#1f7a5c] dark:bg-[#34d399] halo-dot-pulse"
            }`}
          />
          <span className="truncate">{dict.hero.earlyBirdTitle}</span>
        </span>
        <span
          className={`shrink-0 whitespace-nowrap font-mono text-[12.5px] tabular-nums sm:text-[13px] ${
            isSky ? "text-white/85" : "text-ink-secondary"
          }`}
        >
          {filled} / {EARLY_BIRD_CAP}
        </span>
      </div>

      {/* Luminous hairline progress bar */}
      <div
        role="progressbar"
        aria-valuenow={filled}
        aria-valuemin={0}
        aria-valuemax={EARLY_BIRD_CAP}
        aria-label={dict.hero.earlyBirdTitle}
        className={`relative mt-2.5 h-[3px] w-full overflow-hidden rounded-full ${
          isSky ? "bg-white/28" : "bg-ink/12"
        }`}
      >
        <div
          className={`halo-progress-sheen relative h-full overflow-hidden rounded-full transition-[width] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isSky
              ? "bg-white shadow-[0_0_12px_rgba(255,255,255,0.65)]"
              : "bg-gradient-to-r from-[#2b6cb0] to-[#1f7a5c] dark:from-[#7cc4fa] dark:to-[#34d399]"
          }`}
          style={{
            width: filled > 0 ? `${Math.max(4, pct)}%` : "3%",
          }}
        />
      </div>

      <div
        className={`mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[13px] tabular-nums ${
          isSky ? "text-white/82" : "text-ink-secondary"
        }`}
      >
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
