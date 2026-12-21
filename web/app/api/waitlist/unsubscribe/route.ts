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
  const heroUrl = `${SITE_URL}/visuals/email-hero-meadow.jpg`;
  const html = `<!doctype html>
<html lang="${isEn ? "en" : "zh-CN"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>${escapeHtml(title)} · Halo</title>
  <style>
    :root { color-scheme: light dark; }
    html, body { margin: 0; padding: 0; min-height: 100%; }
    body {
      background: #F7F9FC;
      color: #111318;
      font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'PingFang SC', sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .wrap { width: 100%; min-height: 100vh; display: flex; flex-direction: column; background: #FFFFFF; }
    .banner { width: 100%; height: 200px; object-fit: cover; object-position: center bottom; display: block; }
    .body { padding: 40px 40px; flex: 1; }
    .eyebrow { margin: 0 0 10px; font-family: ui-monospace, Menlo, monospace; font-size: 12px; color: #2563A8; }
    h1 { margin: 0 0 12px; font-size: 24px; font-weight: 600; letter-spacing: -0.025em; color: #111318; }
    p.desc { margin: 0 0 26px; font-size: 15px; line-height: 1.7; color: #475061; }
    a.btn {
      display: inline-block; padding: 12px 22px; border-radius: 11px;
      background: #111318; color: #FFFFFF; font-size: 14px; font-weight: 600; text-decoration: none;
    }
    @media (max-width: 600px) { .body { padding: 28px 20px; } .banner { height: 150px; } }
    @media (prefers-color-scheme: dark) {
      body { background: #0B0E14; color: #F3F6FA; }
      .wrap { background: #10151E; }
      .banner { filter: brightness(0.84) saturate(0.92); }
      .eyebrow { color: #7CC4FA; }
      h1 { color: #F3F6FA; }
      p.desc { color: #A8B3C5; }
      a.btn { background: #F3F6FA; color: #0B0E14; }
    }
  </style>
</head>
<body>
  <main class="wrap">
    <img class="banner" src="${heroUrl}" alt="" />
    <section class="body">
      <p class="eyebrow">halo.evanlong.me</p>
      <h1>${escapeHtml(title)}</h1>
      <p class="desc">${escapeHtml(description)}</p>
      <a class="btn" href="${backUrl}">${isEn ? "Return to Halo" : "返回 Halo 页面"}</a>
    </section>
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
    isEn ? "Removed from Halo waitlist" : "已退出 Halo 内测候补",
    isEn
      ? `${removed.maskedEmail} has been removed from the Halo beta waitlist. You can rejoin anytime from the homepage.`
      : `邮箱 ${removed.maskedEmail} 已移出 Halo 内测候补名单。如需再次加入，随时在首页重新验证即可。`,
    locale,
  );
}

/**
 * RFC 8058 One-Click Unsubscribe handler for mail clients (`List-Unsubscribe-Post`).
 */
export async function POST(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  const [db, kv] = await Promise.all([getD1BindingAsync(), getCacheKvBindingAsync()]);
  const headers = {
    "x-robots-tag": "noindex, nofollow",
    "cache-control": "no-store",
  };

  if (!db || !token) {
    return NextResponse.json({ ok: false, error: "invalid_token" }, { status: 400, headers });
  }

  const removed = await deactivateMemberByUnsubToken(db, token);
  if (!removed) {
    return NextResponse.json({ ok: true, unsubscribed: false }, { status: 200, headers });
  }

  await invalidateWaitlistCountCache(kv);
  return NextResponse.json({ ok: true, unsubscribed: true }, { status: 200, headers });
}
