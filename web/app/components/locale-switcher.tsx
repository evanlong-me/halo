"use client";

import { usePathname, useRouter } from "next/navigation";
import { LOCALE_COOKIE_NAME, type Locale } from "@/lib/i18n";
import { useI18n } from "./i18n-context";

export function LocaleSwitcher() {
  const { locale } = useI18n();
  const pathname = usePathname();
  const router = useRouter();

  const switchTo = (nextLocale: Locale) => {
    if (nextLocale === locale) return;
    document.cookie = `${LOCALE_COOKIE_NAME}=${nextLocale}; Path=/; Max-Age=${60 * 60 * 24 * 400}; SameSite=Lax`;
    const rest = pathname.replace(/^\/(?:zh|en)(?=\/|$)/, "");
    router.push(`/${nextLocale}${rest}`);
  };

  return (
    <div
      role="group"
      aria-label={locale === "en" ? "Language" : "切换语言"}
      className="inline-flex items-center rounded-lg border border-white/10 bg-white/[0.04] p-0.5 text-[13px]"
    >
      <button
        type="button"
        onClick={() => switchTo("zh")}
        aria-pressed={locale === "zh"}
        className={`rounded-md px-2.5 py-1 font-medium transition-colors duration-150 ${
          locale === "zh"
            ? "bg-white/14 text-ink"
            : "text-ink-secondary hover:text-ink"
        }`}
      >
        中文
      </button>
      <button
        type="button"
        onClick={() => switchTo("en")}
        aria-pressed={locale === "en"}
        className={`rounded-md px-2.5 py-1 font-medium transition-colors duration-150 ${
          locale === "en"
            ? "bg-white/14 text-ink"
            : "text-ink-secondary hover:text-ink"
        }`}
      >
        EN
      </button>
    </div>
  );
}
