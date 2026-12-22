"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { getDictionary } from "@/lib/dictionaries";
import { localePath, type Locale } from "@/lib/i18n";
import { ArrowUpIcon, HaloPointerMark, MailIcon } from "./halo-logo";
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
    <footer className="relative overflow-hidden bg-[#fafaf7] transition-colors duration-250">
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
                className="inline-flex h-10 items-center rounded-full bg-[#1b2a23] px-5 text-[14px] font-medium text-[#fcfbf8] transition-colors duration-150 hover:bg-[#263a31]"
              >
                {dict.nav.joinWaitlist}
              </button>
              <span className="inline-flex items-center gap-2 font-mono text-[13px] text-ink-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-[#236c4e]" />
                {isEn ? "Priority beta · 50% universal voucher" : "优先内测 · 赠 50% 通用折扣券"}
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
                    onClick={() => jumpToSection("local-first")}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {dict.nav.localFirst}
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
                <li>{isEn ? "Push-to-talk & live call" : "按住说话与实时通话"}</li>
                <li>{isEn ? "On-screen circles & markups" : "屏幕画圈与批注"}</li>
                <li>{isEn ? "Task history & 1-click replay" : "历史轨迹与一键重跑"}</li>
                <li>{isEn ? "Local voice · Memory & notes" : "本地语音 · 记忆与知识库"}</li>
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
                    className="inline-flex items-center gap-1.5 transition-colors duration-150 hover:text-ink"
                  >
                    <MailIcon className="h-3.5 w-3.5 opacity-75" />
                    <span>{isEn ? "Contact" : "联系作者"}</span>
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
          className="relative overflow-hidden pt-4 select-none"
        >
          <p className="halo-footer-wordmark text-center font-sans text-[clamp(4.5rem,21vw,15.5rem)] leading-[0.82] font-bold tracking-[-0.065em]">
            HALO
          </p>
        </div>

        {/* Prism-aligned Micro-utility Legal Bar */}
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-7 text-[13px] text-ink-muted">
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
              macOS 14+
            </span>
            <button
              type="button"
              onClick={scrollToTop}
              className="inline-flex items-center gap-1.5 font-mono text-[12.5px] text-ink-secondary transition-colors duration-150 hover:text-ink"
            >
              <span>{isEn ? "Back to top" : "回到顶部"}</span>
              <ArrowUpIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
}
