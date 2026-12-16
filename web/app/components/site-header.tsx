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

  const onSky = !scrolled;

  return (
    <header className="pointer-events-none fixed top-0 right-0 left-0 z-40 px-4 pt-4 sm:px-8 sm:pt-5">
      <div
        className={`pointer-events-auto mx-auto flex h-13 max-w-[1160px] items-center justify-between gap-2 rounded-full px-3.5 transition-[background-color,box-shadow,max-width,color] duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] sm:px-5 ${
          scrolled
            ? "max-w-[780px] bg-white/82 text-ink shadow-[0_14px_38px_rgba(15,32,62,0.09),0_0_0_0.5px_rgba(17,24,39,0.08)] backdrop-blur-2xl dark:bg-[#111926]/84 dark:shadow-[0_16px_44px_rgba(2,6,14,0.55),0_0_0_0.5px_rgba(160,204,250,0.16)]"
            : "bg-white/16 text-white shadow-[0_10px_30px_rgba(15,44,88,0.12),0_0_0_0.5px_rgba(255,255,255,0.28)] backdrop-blur-xl dark:bg-[#0d1726]/36 dark:shadow-[0_12px_32px_rgba(2,8,18,0.38),0_0_0_0.5px_rgba(196,226,255,0.2)]"
        }`}
      >
        <button
          type="button"
          onClick={scrollToTop}
          className="inline-flex items-center gap-1.5 pl-0.5 text-left outline-none transition-opacity duration-150 hover:opacity-85"
        >
          <span
            data-halo-logo-anchor
            className="inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center"
          >
            <HaloPointerMark
              className={`h-[24px] w-[24px] ${onSky ? "text-white" : "text-ink"}`}
            />
          </span>
          <span
            className={`text-[17px] font-semibold tracking-[-0.03em] ${
              onSky ? "text-white" : "text-ink"
            }`}
          >
            Halo
          </span>
        </button>

        <nav
          aria-label="Primary"
          className={`hidden items-center gap-7 text-[14px] md:flex ${
            onSky ? "text-white/85" : "text-ink-secondary"
          }`}
        >
          <button
            type="button"
            onClick={() => scrollToElement("scenarios")}
            className={`transition-colors duration-150 ${
              onSky ? "hover:text-white" : "hover:text-ink"
            }`}
          >
            {isEn ? "Scenarios" : "使用场景"}
          </button>
          <button
            type="button"
            onClick={() => scrollToElement("modes")}
            className={`transition-colors duration-150 ${
              onSky ? "hover:text-white" : "hover:text-ink"
            }`}
          >
            {dict.nav.modes}
          </button>
          <button
            type="button"
            onClick={() => scrollToElement("architecture")}
            className={`transition-colors duration-150 ${
              onSky ? "hover:text-white" : "hover:text-ink"
            }`}
          >
            {dict.nav.architecture}
          </button>
          <button
            type="button"
            onClick={() => scrollToElement("models")}
            className={`transition-colors duration-150 ${
              onSky ? "hover:text-white" : "hover:text-ink"
            }`}
          >
            {dict.nav.models}
          </button>
        </nav>

        <div className="flex items-center gap-2">
          <LocaleSwitcher tone={onSky ? "sky" : "light"} />
          <button
            type="button"
            onClick={focusWaitlist}
            className={`inline-flex h-8.5 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition-colors duration-150 ${
              onSky
                ? "bg-white text-[#111318] hover:bg-white/90"
                : "bg-[#111318] text-white hover:bg-[#232833] dark:bg-[#f1f5fa] dark:text-[#0b111b] dark:hover:bg-white"
            }`}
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
