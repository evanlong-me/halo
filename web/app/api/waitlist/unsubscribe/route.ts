import { NextResponse } from "next/server";
import { getCacheKvBindingAsync, getD1BindingAsync } from "@/lib/edge-cache";
import { escapeHtml } from "@/lib/email-templates";
import {
  hasLocale,
  LOCALE_COOKIE_NAME,
  localePath,
  negotiateLocale,
  SITE_URL,
  type Locale,
} from "@/lib/i18n";
import {
  deactivateMemberByUnsubToken,
  invalidateWaitlistCountCache,
} from "@/lib/waitlist-db";

export const dynamic = "force-dynamic";

function resolveUnsubscribeLocale(request: Request, url: URL): Locale {
  const queryLang = url.searchParams.get("locale") ?? url.searchParams.get("lang");
  if (queryLang && hasLocale(queryLang)) {
    return queryLang;
  }
  const cookieHeader = request.headers.get("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.split("=");
    if (name?.trim() === LOCALE_COOKIE_NAME) {
      const val = rest.join("=").trim();
      if (hasLocale(val)) return val;
    }
  }
  return negotiateLocale(request.headers.get("accept-language"));
}

function renderPage(title: string, description: string, locale: Locale): NextResponse {
  const isEn = locale === "en";
  const backUrl = `${SITE_URL}${localePath(locale)}`;
  const html = `<!doctype html>
<html lang="${isEn ? "en" : "zh-CN"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} · Halo</title>
</head>
<body style="margin:0;padding:40px 16px;background:#070709;color:#F5F5F7;font-family:-apple-system,BlinkMacSystemFont,'Inter','PingFang SC',sans-serif;">
  <main style="max-width:460px;margin:48px auto;padding:28px;border:1px solid rgba(255,255,255,0.12);border-radius:16px;background:#0E0E12;box-shadow:0 24px 64px rgba(0,0,0,0.6);">
    <p style="margin:0 0 10px;font-family:ui-monospace,Menlo,monospace;font-size:12px;color:#9A9AA6;">halo.evanlong.me</p>
    <h1 style="margin:0 0 12px;font-size:20px;font-weight:600;letter-spacing:-0.02em;color:#F5F5F7;">${escapeHtml(title)}</h1>
    <p style="margin:0 0 24px;font-size:14px;line-height:1.65;color:#9A9AA6;">${escapeHtml(description)}</p>
    <a href="${backUrl}" style="display:inline-block;padding:10px 16px;border-radius:10px;background:#F5F5F7;color:#09090B;font-size:14px;font-weight:600;text-decoration:none;">${isEn ? "Return to Halo" : "返回 Halo 页面"}</a>
  </main>
</body>
</html>`;

  return new NextResponse(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "x-robots-tag": "noindex, nofollow",
      "cache-control": "no-store",
    },
  });
}

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const locale = resolveUnsubscribeLocale(request, url);
  const isEn = locale === "en";
  const token = url.searchParams.get("token");
  const [db, kv] = await Promise.all([getD1BindingAsync(), getCacheKvBindingAsync()]);

  if (!db || !token) {
    return renderPage(
      isEn ? "Invalid or expired link" : "链接无效或已过期",
      isEn
        ? "We could not recognize this unsubscribe link. You can manage your waitlist status anytime from Halo."
        : "未能识别该退订凭证，你可以随时在 Halo 首页管理候补状态。",
      locale,
    );
  }

  const removed = await deactivateMemberByUnsubToken(db, token);
  if (!removed) {
    return renderPage(
      isEn ? "Entry not found" : "未找到对应候补记录",
      isEn
        ? "This email may have already left the waitlist or the link has expired."
        : "该邮箱可能已退出候补名单，或链接已失效。",
      locale,
    );
  }

  await invalidateWaitlistCountCache(kv);

  return renderPage(
    isEn ? "Removed from Halo waitlist" : "已退出 Halo 种子用户候补",
    isEn
      ? `${removed.maskedEmail} has been removed from the Halo beta waitlist. You can rejoin anytime from the homepage.`
      : `邮箱 ${removed.maskedEmail} 已移出 Halo 内测候补名单。如需再次加入，随时在首页重新验证即可。`,
    locale,
  );
}
