"use client";

import { usePathname, useRouter } from "next/navigation";
import { LOCALE_COOKIE_NAME, type Locale } from "@/lib/i18n";
import { useI18n } from "./i18n-context";
import { SmoothTabs } from "./smooth-tabs";

const LOCALE_ITEMS = [
  { id: "zh", label: "中文" },
  { id: "en", label: "EN" },
] as const;

export function LocaleSwitcher({ tone = "light" }: { tone?: "light" | "sky" }) {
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
    <SmoothTabs
      items={LOCALE_ITEMS}
      value={locale}
      onChange={switchTo}
      ariaLabel={locale === "en" ? "Language" : "切换语言"}
      variant="glass"
      tone={tone}
      size="sm"
      autoClickOnHover={false}
    />
  );
}
