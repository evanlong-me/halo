"use client";

import { HaloPointerMark } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { LocaleSwitcher } from "./locale-switcher";
import { usePageScroll } from "./scroll";
import { useWaitlist } from "./waitlist-context";

/**
 * Scrolltide Synapse-inspired floating frosted-glass pill navigation:
 * Bleeds cleanly over the y = 0 full-bleed hero visual without a stiff top bar.
 */
export function SiteHeader() {
  const { dict, locale } = useI18n();
  const isEn = locale === "en";
  const { scrolled, scrollToElement, scrollToTop } = usePageScroll();
  const { member } = useWaitlist();

  const focusWaitlist = () => {
    scrollToTop();
    window.setTimeout(() => {
      const input = document.getElementById("waitlist-email-hero");
      if (input instanceof HTMLInputElement) {
        input.focus();
      }
    }, 240);
  };

  return (
    <header className="pointer-events-none fixed top-0 right-0 left-0 z-40 px-5 pt-4 sm:px-8 sm:pt-5">
      <div
        className={`pointer-events-auto mx-auto flex h-13 max-w-[1160px] items-center justify-between gap-2 rounded-full px-3.5 transition-[background-color,box-shadow,max-width] duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] sm:px-5 ${
          scrolled
            ? "max-w-[780px] bg-[#090b10]/80 shadow-[0_20px_54px_rgba(0,0,0,0.62),0_0_0_0.5px_rgba(255,255,255,0.09)] backdrop-blur-2xl"
            : "bg-[#090b10]/40 shadow-[0_0_0_0.5px_rgba(255,255,255,0.06)] backdrop-blur-xl"
        }`}
      >
        <button
          type="button"
          onClick={scrollToTop}
          className="inline-flex items-center gap-2 pl-1 text-left text-ink outline-none transition-opacity duration-150 hover:opacity-90"
        >
          <span
            data-halo-logo-anchor
            className={`inline-flex items-center justify-center transition-opacity duration-300 ${
              scrolled ? "opacity-20" : "opacity-100"
            }`}
          >
            <HaloPointerMark className="h-[20px] w-[20px] text-ink" />
          </span>
          <span className="text-[17px] font-semibold tracking-[-0.03em] text-ink">
            Halo
          </span>
        </button>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-7 text-[14px] text-ink-secondary md:flex"
        >
          <button
            type="button"
            onClick={() => scrollToElement("hud-stage")}
            className="transition-colors duration-150 hover:text-ink"
          >
            {isEn ? "Preview" : "浮窗预览"}
          </button>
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

        <div className="flex items-center gap-2">
          <LocaleSwitcher />
          <button
            type="button"
            onClick={focusWaitlist}
            className="inline-flex h-8.5 items-center gap-1.5 rounded-full bg-ink px-4 text-[13.5px] font-semibold text-[#09090b] transition-colors duration-150 hover:bg-[#e4e4e7]"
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
