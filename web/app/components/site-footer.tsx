"use client";

import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";
import { HaloPointerMark } from "./halo-logo";
import { usePageScroll } from "./scroll";

/**
 * Monumental dark-luxury footer inspired by footer.design (Nothin', Aperios, Baseten):
 * - Structured upper asymmetric column grid with hairline divisions
 * - Edge-to-edge oversized metallic-fade HALO display wordmark anchored at the bottom horizon
 * - Crisp bottom micro-utility bar
 */
export function SiteFooter({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const { scrollToElement, scrollToTop } = usePageScroll();
  const isEn = locale === "en";
  const authorUrl = isEn ? "https://evanlong.me/en" : "https://evanlong.me/zh";
  const llmsHref = isEn ? "/llms.txt?lang=en" : "/llms.txt?lang=zh";

  const focusWaitlist = () => {
    scrollToTop();
    window.setTimeout(() => {
      const input = document.getElementById("waitlist-email-hero");
      if (input instanceof HTMLInputElement) input.focus();
    }, 240);
  };

  return (
    <footer className="relative overflow-hidden border-t border-white/[0.07] bg-[#05060a]/80 backdrop-blur-xl">
      <div className="mx-auto max-w-[1220px] px-4 pt-16 sm:px-8 sm:pt-20">
        {/* Upper Structured Asymmetric Grid */}
        <div className="grid grid-cols-1 gap-12 pb-14 md:grid-cols-12 md:gap-8">
          <div className="md:col-span-5">
            <div className="flex items-center gap-2.5">
              <HaloPointerMark className="h-5 w-5 text-ink" />
              <span className="text-[18px] font-semibold tracking-[-0.03em] text-ink">
                Halo
              </span>
            </div>
            <p className="mt-4 max-w-[36ch] text-[15px] leading-relaxed text-ink-secondary">
              {dict.footer.note}
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={focusWaitlist}
                className="inline-flex h-10 items-center rounded-xl bg-ink px-4 text-[14px] font-semibold text-[#09090b] transition-colors duration-150 hover:bg-[#e4e4e7]"
              >
                {dict.nav.joinWaitlist}
              </button>
              <span className="inline-flex items-center gap-2 font-mono text-[13px] text-ink-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald" />
                {isEn ? "First 100 · 50% off" : "前 100 席 · 首次 50% 优惠"}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 md:col-span-7">
            <div>
              <p className="text-[13px] font-medium text-ink">
                {isEn ? "Explore" : "探索"}
              </p>
              <ul className="mt-4 space-y-3 text-[14px] text-ink-muted">
                <li>
                  <button
                    type="button"
                    onClick={() => scrollToElement("hud-stage")}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {isEn ? "Interactive HUD" : "真实浮窗体验"}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => scrollToElement("modes")}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {dict.nav.modes}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => scrollToElement("architecture")}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {dict.nav.architecture}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => scrollToElement("models")}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {dict.nav.models}
                  </button>
                </li>
              </ul>
            </div>

            <div>
              <p className="text-[13px] font-medium text-ink">
                {isEn ? "Architecture" : "技术规格"}
              </p>
              <ul className="mt-4 space-y-3 font-mono text-[13px] text-ink-muted">
                <li>macOS 14+ Native</li>
                <li>AppKit · hudWindow</li>
                <li>120Hz halo-cursor</li>
                <li>Local BYOK Only</li>
              </ul>
            </div>

            <div>
              <p className="text-[13px] font-medium text-ink">
                {isEn ? "Connect" : "连接与索引"}
              </p>
              <ul className="mt-4 space-y-3 text-[14px] text-ink-muted">
                <li>
                  <a
                    href={authorUrl}
                    target="_blank"
                    rel="noopener"
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    Evan Long
                  </a>
                </li>
                <li>
                  <a
                    href="mailto:halo@evanlong.me"
                    className="font-mono text-[13px] transition-colors duration-150 hover:text-ink"
                  >
                    halo@evanlong.me
                  </a>
                </li>
                <li>
                  <a
                    href={llmsHref}
                    className="font-mono text-[13px] transition-colors duration-150 hover:text-ink"
                  >
                    llms.txt
                  </a>
                </li>
                <li>
                  <a
                    href="/sitemap.xml"
                    className="font-mono text-[13px] transition-colors duration-150 hover:text-ink"
                  >
                    sitemap.xml
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </div>

        {/* Monumental Edge-to-Edge Watermark Wordmark (footer.design signature) */}
        <div
          aria-hidden="true"
          className="relative overflow-hidden border-t border-white/[0.06] pt-6 select-none"
        >
          <p className="halo-footer-wordmark text-center font-sans text-[clamp(4.5rem,21vw,15.5rem)] leading-[0.82] font-bold tracking-[-0.065em]">
            HALO
          </p>
        </div>

        {/* Micro-utility Bottom Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] py-6 text-[13px] text-ink-muted">
          <p>© 2026 Halo · halo.evanlong.me</p>
          <button
            type="button"
            onClick={scrollToTop}
            className="font-mono text-[12.5px] text-ink-secondary transition-colors duration-150 hover:text-ink"
          >
            {isEn ? "Back to top ↑" : "回到顶部 ↑"}
          </button>
        </div>
      </div>
    </footer>
  );
}
