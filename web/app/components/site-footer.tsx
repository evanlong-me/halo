"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { getDictionary } from "@/lib/dictionaries";
import { localePath, type Locale } from "@/lib/i18n";
import { HaloPointerMark } from "./halo-logo";
import { usePageScroll } from "./scroll";

/**
 * Monumental adaptive Light/Dark footer aligned with prism.evanlong.me & Zesto, LLC legal links:
 * - Structured upper asymmetric column grid with hairline divisions
 * - Edge-to-edge oversized watermark HALO wordmark anchored at the bottom horizon
 * - Prism-matched micro-utility legal bar (© 2026 Zesto, LLC · Terms · Privacy · Evan Long · llms.txt · sitemap.xml)
 */
export function SiteFooter({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const pathname = usePathname();
  const router = useRouter();
  const { scrollToElement, scrollToTop } = usePageScroll();
  const isEn = locale === "en";
  const authorUrl = isEn ? "https://evanlong.me/en" : "https://evanlong.me/zh";
  const llmsHref = isEn ? "/llms.txt?lang=en" : "/llms.txt?lang=zh";
  const termsHref = localePath(locale, "terms");
  const privacyHref = localePath(locale, "privacy");
  const isHome = pathname === localePath(locale) || pathname === `${localePath(locale)}/`;

  const jumpToSection = (id: string) => {
    if (isHome) {
      scrollToElement(id);
    } else {
      router.push(`${localePath(locale)}#${id}`);
    }
  };

  const focusWaitlist = () => {
    if (!isHome) {
      router.push(localePath(locale));
      return;
    }
    scrollToTop();
    window.setTimeout(() => {
      const input = document.getElementById("waitlist-email-hero");
      if (input instanceof HTMLInputElement) input.focus();
    }, 240);
  };

  return (
    <footer className="relative overflow-hidden border-t border-ink/[0.08] bg-white/76 backdrop-blur-2xl transition-colors duration-250 dark:bg-[#0d1420]/84">
      <div className="mx-auto max-w-[1160px] px-4 pt-16 sm:px-8 sm:pt-20">
        {/* Upper Structured Asymmetric Grid */}
        <div className="grid grid-cols-1 gap-12 pb-14 md:grid-cols-12 md:gap-8">
          <div className="md:col-span-5">
            <div className="flex items-center gap-2">
              <HaloPointerMark className="h-6 w-6 text-ink" />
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
                className="inline-flex h-10 items-center rounded-xl bg-[#111318] px-4 text-[14px] font-semibold text-white transition-colors duration-150 hover:bg-[#232936] dark:bg-[#f1f5fa] dark:text-[#0b111b] dark:hover:bg-white"
              >
                {dict.nav.joinWaitlist}
              </button>
              <span className="inline-flex items-center gap-2 font-mono text-[13px] text-ink-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-[#1f7a5c] dark:bg-[#34d399]" />
                {isEn ? "First 100 · 50% off" : "前 100 席 · 首次 50% 优惠"}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 md:col-span-7">
            <div>
              <p className="text-[13px] font-medium text-ink">
                {isEn ? "Product" : "产品"}
              </p>
              <ul className="mt-4 space-y-3 text-[14px] text-ink-muted">
                <li>
                  <button
                    type="button"
                    onClick={() => jumpToSection("scenarios")}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {isEn ? "Scenarios" : "使用场景"}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => jumpToSection("modes")}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {dict.nav.modes}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => jumpToSection("architecture")}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {dict.nav.architecture}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => jumpToSection("models")}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {dict.nav.models}
                  </button>
                </li>
              </ul>
            </div>

            <div>
              <p className="text-[13px] font-medium text-ink">
                {isEn ? "Highlights" : "产品特性"}
              </p>
              <ul className="mt-4 space-y-3 text-[14px] text-ink-muted">
                <li>{isEn ? "1 FPS stream & 0-pixel mode" : "无感帧流 & 严格零像素"}</li>
                <li>{isEn ? "Control, Guide & Realtime" : "接管 · 引导 · 实时三模式"}</li>
                <li>{isEn ? "Right-Option push-to-talk" : "右 Option 全局按住说话"}</li>
                <li>{isEn ? "BYOK direct · Token-light" : "自带密钥 · 极速省 Token"}</li>
              </ul>
            </div>

            <div>
              <p className="text-[13px] font-medium text-ink">
                {isEn ? "Support" : "支持与条款"}
              </p>
              <ul className="mt-4 space-y-3 text-[14px] text-ink-muted">
                <li>
                  <a
                    href="mailto:mail@evanlong.me"
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {isEn ? "Contact" : "联系作者"}
                  </a>
                </li>
                <li>
                  <Link
                    href={termsHref}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {isEn ? "Terms" : "服务条款"}
                  </Link>
                </li>
                <li>
                  <Link
                    href={privacyHref}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {isEn ? "Privacy" : "隐私政策"}
                  </Link>
                </li>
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
              </ul>
            </div>
          </div>
        </div>

        {/* Monumental Edge-to-Edge Watermark Wordmark */}
        <div
          aria-hidden="true"
          className="relative overflow-hidden border-t border-ink/[0.07] pt-6 select-none"
        >
          <p className="halo-footer-wordmark text-center font-sans text-[clamp(4.5rem,21vw,15.5rem)] leading-[0.82] font-bold tracking-[-0.065em]">
            HALO
          </p>
        </div>

        {/* Prism-aligned Micro-utility Legal Bar */}
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-ink/[0.07] py-6 text-[13px] text-ink-muted">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <span>© 2026 Zesto, LLC</span>
            <Link
              href={termsHref}
              className="transition-colors duration-150 hover:text-ink"
            >
              {isEn ? "Terms" : "服务条款"}
            </Link>
            <Link
              href={privacyHref}
              className="transition-colors duration-150 hover:text-ink"
            >
              {isEn ? "Privacy" : "隐私政策"}
            </Link>
            <a
              href={authorUrl}
              target="_blank"
              rel="noopener"
              className="transition-colors duration-150 hover:text-ink"
            >
              Evan Long
            </a>
            <a
              href={llmsHref}
              className="font-mono text-[12.5px] transition-colors duration-150 hover:text-ink"
            >
              llms.txt
            </a>
            <a
              href="/sitemap.xml"
              className="font-mono text-[12.5px] transition-colors duration-150 hover:text-ink"
            >
              sitemap.xml
            </a>
          </div>

          <div className="flex items-center gap-4">
            <span className="hidden font-mono text-[12px] text-ink-muted sm:inline">
              macOS 14+ · Apple Silicon &amp; Intel
            </span>
            <button
              type="button"
              onClick={scrollToTop}
              className="font-mono text-[12.5px] text-ink-secondary transition-colors duration-150 hover:text-ink"
            >
              {isEn ? "Back to top ↑" : "回到顶部 ↑"}
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
}
