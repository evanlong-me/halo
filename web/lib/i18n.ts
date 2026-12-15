export const SITE_URL = "https://halo.evanlong.me";
export const LOCALES = ["zh", "en"] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "zh";
export const LOCALE_COOKIE_NAME = "halo_locale";
export const TIMEZONE_HEADER_NAME = "x-halo-tz";

const ZH_COUNTRY_CODES = new Set(["CN", "HK", "MO", "TW"]);

const COUNTRY_DEFAULT_TIMEZONES: Record<string, string> = {
  CN: "Asia/Shanghai",
  HK: "Asia/Hong_Kong",
  MO: "Asia/Macau",
  TW: "Asia/Taipei",
  SG: "Asia/Singapore",
  JP: "Asia/Tokyo",
  KR: "Asia/Seoul",
  US: "America/Los_Angeles",
  CA: "America/Toronto",
  GB: "Europe/London",
  DE: "Europe/Berlin",
  FR: "Europe/Paris",
  AU: "Australia/Sydney",
};

export function hasLocale(value: unknown): value is Locale {
  return value === "zh" || value === "en";
}

export function localePath(locale: Locale, subPath = ""): string {
  const clean = subPath.replace(/^\/+/, "");
  return clean ? `/${locale}/${clean}` : `/${locale}`;
}

export function localeFromCountryCode(countryCode: string | null | undefined): Locale | null {
  if (!countryCode) return null;
  const upper = countryCode.trim().toUpperCase();
  if (!upper || upper === "XX" || upper === "T1") return null;
  return ZH_COUNTRY_CODES.has(upper) ? "zh" : "en";
}

export function negotiateLocale(acceptLanguage: string | null | undefined): Locale {
  if (!acceptLanguage) return DEFAULT_LOCALE;
  const parts = acceptLanguage
    .split(",")
    .map((entry) => {
      const [langRaw, ...params] = entry.trim().split(";");
      const qParam = params.find((p) => p.trim().startsWith("q="));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return {
        lang: (langRaw ?? "").trim().toLowerCase(),
        q: Number.isFinite(q) ? q : 0,
      };
    })
    .sort((a, b) => b.q - a.q);

  for (const item of parts) {
    if (item.lang.startsWith("zh")) return "zh";
    if (item.lang.startsWith("en")) return "en";
  }
  return DEFAULT_LOCALE;
}

export function isValidTimeZone(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  const tz = candidate.trim();
  if (!tz || tz.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

export function timezoneFromCountryCode(countryCode: string | null | undefined): string | null {
  if (!countryCode) return null;
  return COUNTRY_DEFAULT_TIMEZONES[countryCode.trim().toUpperCase()] ?? null;
}

export function formatLocaleDateTime(
  unixSec: number,
  locale: Locale,
  options?: {
    includeYear?: boolean;
    includeSeconds?: boolean;
    includeTimeZone?: boolean;
    timeZone?: string | null;
  },
): string {
  const tz = isValidTimeZone(options?.timeZone) ?? (locale === "zh" ? "Asia/Shanghai" : "UTC");
  const date = new Date(unixSec * 1000);
  return date.toLocaleString(locale === "en" ? "en-US" : "zh-CN", {
    timeZone: tz,
    ...(options?.includeYear ? { year: "numeric" } : {}),
    month: locale === "en" ? "short" : "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    ...(options?.includeSeconds ? { second: "2-digit" } : {}),
    ...(options?.includeTimeZone ? { timeZoneName: "short" } : {}),
    hour12: false,
  });
}
