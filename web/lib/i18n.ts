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

const STABLE_CRAWLER_TOKENS = [
  "googlebot",
  "google-inspectiontool",
  "storebot-google",
  "adsbot-google",
  "mediapartners-google",
  "bingbot",
  "msnbot",
  "duckduckbot",
  "baiduspider",
  "yandexbot",
  "applebot",
  "slurp",
  "gptbot",
  "oai-searchbot",
  "chatgpt-user",
  "claudebot",
  "claude-searchbot",
  "perplexitybot",
];

/** Search and AI crawlers receive a deterministic x-default (/en) locale on `/`. */
export function isStableLocaleCrawler(userAgent: string | null | undefined): boolean {
  if (!userAgent) return false;
  const ua = userAgent.toLowerCase();
  return STABLE_CRAWLER_TOKENS.some((token) => ua.includes(token));
}

export function hreflangLanguages(subPath = ""): Record<string, string> {
  return {
    zh: `${SITE_URL}${localePath("zh", subPath)}`,
    en: `${SITE_URL}${localePath("en", subPath)}`,
    "x-default": `${SITE_URL}${localePath("en", subPath)}`,
  };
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

const ZH_TIMEZONE_LABELS: Record<string, string> = {
  "Asia/Shanghai": "北京时间",
  "Asia/Chongqing": "北京时间",
  "Asia/Harbin": "北京时间",
  "Asia/Hong_Kong": "香港时间",
  "Asia/Macau": "澳门时间",
  "Asia/Taipei": "台北时间",
  "Asia/Singapore": "新加坡时间",
  "Asia/Tokyo": "东京时间",
  "Asia/Seoul": "首尔时间",
  UTC: "UTC",
  "Etc/UTC": "UTC",
};

function formatTimeZoneLabel(
  tz: string,
  locale: Locale,
  offsetPart: string | undefined,
): string {
  if (locale === "zh" && ZH_TIMEZONE_LABELS[tz]) {
    return ZH_TIMEZONE_LABELS[tz]!;
  }
  const raw = (offsetPart ?? tz).trim();
  if (!raw || raw === "GMT" || raw === "Etc/UTC" || /^(?:GMT|UTC)[+-]0(?::00)?$/.test(raw)) {
    return "UTC";
  }
  return raw.replace(/^GMT(?=[+-])/, "UTC");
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
  const formatter = new Intl.DateTimeFormat(locale === "en" ? "en-US" : "zh-CN", {
    timeZone: tz,
    year: "numeric",
    month: locale === "en" ? "short" : "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    ...(options?.includeTimeZone ? { timeZoneName: "shortOffset" } : {}),
  });

  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") {
      parts[part.type] = part.value;
    }
  }

  const year = parts.year ?? "";
  const month = parts.month ?? "";
  const day = parts.day ?? "";
  const hour = parts.hour === "24" ? "00" : (parts.hour ?? "00");
  const minute = parts.minute ?? "00";
  const second = parts.second ?? "00";
  const timePart = options?.includeSeconds ? `${hour}:${minute}:${second}` : `${hour}:${minute}`;
  const tzLabel = options?.includeTimeZone
    ? formatTimeZoneLabel(tz, locale, parts.timeZoneName)
    : "";

  if (locale === "zh") {
    const monthNum = Number.parseInt(month, 10);
    const dayNum = Number.parseInt(day, 10);
    const mStr = Number.isFinite(monthNum) ? String(monthNum) : month;
    const dStr = Number.isFinite(dayNum) ? String(dayNum) : day;
    const datePart = options?.includeYear ? `${year}年${mStr}月${dStr}日` : `${mStr}月${dStr}日`;
    return tzLabel ? `${datePart} ${timePart}（${tzLabel}）` : `${datePart} ${timePart}`;
  }

  const dayNum = Number.parseInt(day, 10);
  const dStr = Number.isFinite(dayNum) ? String(dayNum) : day;
  const datePart = options?.includeYear ? `${month} ${dStr}, ${year}` : `${month} ${dStr}`;
  return tzLabel ? `${datePart}, ${timePart} (${tzLabel})` : `${datePart}, ${timePart}`;
}
