import { NextResponse, type NextRequest } from "next/server";
import {
  hasLocale,
  isStableLocaleCrawler,
  isValidTimeZone,
  LOCALE_COOKIE_NAME,
  localeFromCountryCode,
  negotiateLocale,
  TIMEZONE_HEADER_NAME,
  timezoneFromCountryCode,
  type Locale,
} from "./lib/i18n";

const STATIC_OR_SYSTEM_RE =
  /^\/(?:api|updates|_next|icon\.svg|apple-icon\.png|favicon\.ico|robots\.txt|sitemap\.xml|llms\.txt|(?:zh|en)\/(?:opengraph-image|twitter-image))(?:\/|$)/i;
const FILE_EXTENSION_RE = /\.[a-z0-9]+$/i;
const BARE_SUBPATHS = new Set(["/terms", "/privacy"]);

interface CloudflareReqMeta {
  country: string | null;
  timezone: string | null;
}

function getCloudflareReqMeta(): CloudflareReqMeta {
  try {
    const sym = Symbol.for("__cloudflare-context__");
    const ctx = (
      globalThis as Record<
        symbol,
        { cf?: { country?: unknown; timezone?: unknown } } | undefined
      >
    )[sym];
    const country = typeof ctx?.cf?.country === "string" ? ctx.cf.country : null;
    const timezone = typeof ctx?.cf?.timezone === "string" ? ctx.cf.timezone : null;
    return { country, timezone };
  } catch {
    return { country: null, timezone: null };
  }
}

function resolveIpCountry(request: NextRequest, cfMeta: CloudflareReqMeta): string | null {
  return (
    request.headers.get("cf-ipcountry") ??
    cfMeta.country ??
    request.headers.get("x-vercel-ip-country")
  );
}

function resolveVisitorTimeZone(
  request: NextRequest,
  cfMeta: CloudflareReqMeta,
  ipCountry: string | null,
): string | null {
  const headerTz =
    request.headers.get("cf-timezone") ?? request.headers.get("x-vercel-ip-timezone");
  const headerCountry = request.headers.get("cf-ipcountry");
  const useCfMetaTz =
    !headerCountry ||
    !cfMeta.country ||
    headerCountry.trim().toUpperCase() === cfMeta.country.trim().toUpperCase();

  const candidates = [
    headerTz,
    useCfMetaTz ? cfMeta.timezone : null,
    timezoneFromCountryCode(ipCountry),
  ];
  for (const candidate of candidates) {
    const valid = isValidTimeZone(candidate);
    if (valid) return valid;
  }
  return null;
}

function resolvePreferredLocale(request: NextRequest, ipCountry: string | null): Locale {
  const cookieLocale = request.cookies.get(LOCALE_COOKIE_NAME)?.value;
  if (cookieLocale && hasLocale(cookieLocale)) {
    return cookieLocale;
  }
  const geoLocale = localeFromCountryCode(ipCountry);
  if (geoLocale) {
    return geoLocale;
  }
  return negotiateLocale(request.headers.get("accept-language"));
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (STATIC_OR_SYSTEM_RE.test(pathname) || FILE_EXTENSION_RE.test(pathname)) {
    return NextResponse.next();
  }

  const cfMeta = getCloudflareReqMeta();
  const ipCountry = resolveIpCountry(request, cfMeta);

  const firstSegment = pathname.split("/")[1] ?? "";
  if (hasLocale(firstSegment)) {
    const tz = resolveVisitorTimeZone(request, cfMeta, ipCountry);
    if (!tz) {
      return NextResponse.next();
    }
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set(TIMEZONE_HEADER_NAME, tz);
    return NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    });
  }

  const cleanPathname = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;

  if (cleanPathname === "/") {
    const locale: Locale = isStableLocaleCrawler(request.headers.get("user-agent"))
      ? "en"
      : resolvePreferredLocale(request, ipCountry);
    const url = request.nextUrl.clone();
    url.pathname = `/${locale}`;

    const response = NextResponse.redirect(url, 307);
    response.headers.set("Vary", "CF-IPCountry, Accept-Language, Cookie, User-Agent");
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("CDN-Cache-Control", "no-store");
    return response;
  }

  if (BARE_SUBPATHS.has(cleanPathname.toLowerCase())) {
    const url = request.nextUrl.clone();
    url.pathname = `/en${cleanPathname.toLowerCase()}`;
    return NextResponse.redirect(url, 301);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api|updates|_next/static|_next/image|icon\\.svg|apple-icon\\.png|favicon\\.ico|robots\\.txt|sitemap\\.xml|llms\\.txt).*)",
  ],
};
