"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { getDictionary } from "@/lib/dictionaries";
import { localePath, type Locale } from "@/lib/i18n";
import { ArrowUpIcon, GitHubIcon, HaloPointerMark } from "./icons";
import { usePageScroll } from "./page-scroll";

const GITHUB_REPO_URL = "https://github.com/evanlong-me/halo";
const GITHUB_LICENSE_URL = `${GITHUB_REPO_URL}/blob/main/LICENSE`;
const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;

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

  return (
    <footer className="relative overflow-hidden bg-transparent transition-colors duration-250">
      <div className="mx-auto max-w-[1160px] px-4 pt-16 sm:px-8 sm:pt-20">
        <div className="grid grid-cols-1 gap-12 pb-14 md:grid-cols-12 md:gap-8">
          <div className="md:col-span-6">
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
              <a
                href={GITHUB_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-10 items-center gap-2 rounded-full bg-[#1b2a23] px-5 text-[14px] font-medium text-[#fcfbf8] transition-colors duration-150 hover:bg-[#263a31]"
              >
                <GitHubIcon className="h-4 w-4" />
                <span>{dict.nav.github}</span>
              </a>
              <span className="inline-flex items-center gap-2 font-mono text-[13px] text-ink-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-[#236c4e]" />
                MIT License
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-8 md:col-span-6 md:justify-items-end">
            <div>
              <p className="text-[13px] font-medium text-ink">
                {isEn ? "Explore" : "导航"}
              </p>
              <ul className="mt-4 space-y-3 text-[14px] text-ink-muted">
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
                    onClick={() => jumpToSection("showcase")}
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    {dict.nav.showcase}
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
                {isEn ? "Project" : "开源"}
              </p>
              <ul className="mt-4 space-y-3 text-[14px] text-ink-muted">
                <li>
                  <a
                    href={GITHUB_REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    GitHub
                  </a>
                </li>
                <li>
                  <a
                    href={GITHUB_LICENSE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    MIT License
                  </a>
                </li>
                <li>
                  <a
                    href={GITHUB_ISSUES_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="transition-colors duration-150 hover:text-ink"
                  >
                    Issues
                  </a>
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

        <div
          aria-hidden="true"
          className="relative overflow-hidden pt-4 select-none"
        >
          <p className="halo-footer-wordmark text-center font-sans text-[clamp(4.5rem,21vw,15.5rem)] leading-[0.82] font-bold tracking-[-0.065em]">
            HALO
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-7 text-[13px] text-ink-muted">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <span>MIT License · © 2026 Evan Long</span>
            <Link
              href={termsHref}
              className="transition-colors duration-150 hover:text-ink"
            >
              {isEn ? "Terms" : "条款"}
            </Link>
            <Link
              href={privacyHref}
              className="transition-colors duration-150 hover:text-ink"
            >
              {isEn ? "Privacy" : "隐私"}
            </Link>
            <a
              href={llmsHref}
              className="font-mono text-[12.5px] transition-colors duration-150 hover:text-ink"
            >
              llms.txt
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
