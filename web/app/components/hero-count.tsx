"use client";

import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

export function HeroCountLine() {
  const { dict } = useI18n();
  const { totalCount } = useWaitlist();

  return (
    <p className="mt-4 text-center text-[14px] text-ink-muted tabular-nums">
      {totalCount > 0 ? dict.hero.countLabel(totalCount) : dict.hero.countEmpty}
      <span aria-hidden="true" className="mx-2.5 text-white/20">
        ·
      </span>
      <span>{dict.hero.platformNote}</span>
    </p>
  );
}
