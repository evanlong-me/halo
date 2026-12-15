"use client";

import { HaloPointerMark } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { LocaleSwitcher } from "./locale-switcher";
import { usePageScroll } from "./scroll";
import { useWaitlist } from "./waitlist-context";

export function SiteHeader() {
  const { dict } = useI18n();
  const { scrolled, scrollToElement, scrollToTop } = usePageScroll();
  const { member } = useWaitlist();

  const focusWaitlist = () => {
    scrollToTop();
    window.setTimeout(() => {
      const input = document.getElementById("waitlist-email-hero");
      if (input instanceof HTMLInputElement) {
        input.focus();
      }
    }, 220);
  };

  return (
    <header
      className={`sticky top-0 z-40 w-full transition-colors duration-200 ${
        scrolled
          ? "border-b border-white/[0.08] bg-[#050507]/92 backdrop-blur-2xl"
          : "border-b border-transparent bg-transparent"
      }`}
    >
      <div className="mx-auto flex h-16 max-w-[1080px] items-center justify-between gap-2 px-4 sm:gap-4 sm:px-8">
        <button
          type="button"
          onClick={scrollToTop}
          className="inline-flex items-center gap-2 text-left text-ink outline-none transition-opacity duration-150 hover:opacity-90"
        >
          {/* Anchor slot: when scrolling, the living Halo pointer detaches from here and glides down the page */}
          <span
            data-halo-logo-anchor
            className={`inline-flex items-center justify-center transition-opacity duration-300 ${
              scrolled ? "opacity-20" : "opacity-100"
            }`}
          >
            <HaloPointerMark className="h-[22px] w-[22px] text-ink" />
          </span>
          <span className="text-[19px] font-semibold tracking-[-0.03em] text-ink">
            Halo
          </span>
        </button>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-8 text-[14px] text-ink-secondary md:flex"
        >
          <button
            type="button"
            onClick={() => scrollToElement("modes")}
            className="transition-colors duration-150 hover:text-ink"
          >
            {dict.nav.modes}
          </button>
          <button
            type="button"
            onClick={() => scrollToElement("architecture")}
            className="transition-colors duration-150 hover:text-ink"
          >
            {dict.nav.architecture}
          </button>
          <button
            type="button"
            onClick={() => scrollToElement("models")}
            className="transition-colors duration-150 hover:text-ink"
          >
            {dict.nav.models}
          </button>
        </nav>

        <div className="flex items-center gap-2.5 sm:gap-3">
          <LocaleSwitcher />
          <button
            type="button"
            onClick={focusWaitlist}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink px-3.5 text-[14px] font-semibold text-[#09090b] transition-colors duration-150 hover:bg-[#e4e4e7]"
          >
            {member ? (
              <span className="font-mono tabular-nums">
                #{String(member.position).padStart(3, "0")}
              </span>
            ) : (
              <span>{dict.nav.joinWaitlist}</span>
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
