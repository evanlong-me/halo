import { NextResponse, type NextRequest } from "next/server";
import {
  hasLocale,
  isStableLocaleCrawler,
  LOCALE_COOKIE_NAME,
  localeFromCountryCode,
  negotiateLocale,
  type Locale,
} from "./lib/i18n";

const STATIC_OR_SYSTEM_RE =
  /^\/(?:api|updates|_next|icon\.svg|apple-icon\.png|favicon\.ico|robots\.txt|sitemap\.xml|llms\.txt|(?:zh|en)\/(?:opengraph-image|twitter-image))(?:\/|$)/i;
const FILE_EXTENSION_RE = /\.[a-z0-9]+$/i;
const BARE_SUBPATHS = new Set(["/terms", "/privacy"]);

function getCloudflareCountry(): string | null {
  try {
    const sym = Symbol.for("__cloudflare-context__");
    const ctx = (
      globalThis as Record<
        symbol,
        { cf?: { country?: unknown } } | undefined
      >
    )[sym];
    return typeof ctx?.cf?.country === "string" ? ctx.cf.country : null;
  } catch {
    return null;
  }
}

function resolveIpCountry(request: NextRequest): string | null {
  return (
    request.headers.get("cf-ipcountry") ??
    getCloudflareCountry() ??
    request.headers.get("x-vercel-ip-country")
  );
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

  const firstSegment = pathname.split("/")[1] ?? "";
  if (hasLocale(firstSegment)) {
    return NextResponse.next();
  }

  const ipCountry = resolveIpCountry(request);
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
