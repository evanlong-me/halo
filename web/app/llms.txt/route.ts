import { NextResponse } from "next/server";
import { HALO_PROVIDERS } from "@/lib/halo-catalog";
import { hasLocale, SITE_URL, type Locale } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const langParam = url.searchParams.get("lang")?.trim().toLowerCase() ?? "";
  const locale: Locale = hasLocale(langParam) ? langParam : "en";
  const isEn = locale === "en";

  const providerLines = HALO_PROVIDERS.map((p) => `- **${p.name}** (${p.defaultModel})`).join("\n");

  const body = isEn
    ? `# Halo · Native Mac Desktop Assistant

> Sees your screen, acts for you, or simply points the way. A lightweight native macOS floating assistant that works with your own model API keys. First 100 early-bird users receive 50% off their first purchase at launch.

Built by [Evan Long](https://evanlong.me/en).

## Core Pages

- [Halo Waitlist (English)](${SITE_URL}/en): Early-access waitlist and interactive product preview
- [Halo Waitlist (Chinese)](${SITE_URL}/zh): 中文版 Halo 首批内测候补与交互演示
- [Terms of Service](${SITE_URL}/en/terms): Licensing, waitlist, and refund terms (Zesto, LLC)
- [Privacy Policy](${SITE_URL}/en/privacy): Local-first desktop privacy and minimal waitlist data policy
- [Sitemap](${SITE_URL}/sitemap.xml): Bilingual XML sitemap

## Everyday Use Cases

- **Full Browser Automation**: Click, scroll, filter, and fill forms across your real browser—comparing prices, booking restaurants or travel, and pausing automatically before checkout or sensitive steps.
- **Typing & Writing in Local Apps**: Turn rough notes into structured reports, polish copy, and type directly into Notes, Docs, Notion, or Mail.
- **Cross-App Research & Data Entry**: Gather pricing, reviews, or papers across multiple web tabs and organize them directly into spreadsheets or databases.
- **Mouse Control & Desktop Care**: Tidy desktop screenshots by month, inspect battery-draining apps, and pause immediately whenever you move your mouse or press Esc.
- **Guide Mode**: Highlight buttons and settings directly on screen without touching your mouse or keyboard.

## Supported Models (Bring Your Own Key)

${providerLines}
`
    : `# Halo · 你的 Mac 桌面智能助手

> 看懂你的屏幕，替你完成繁琐操作，或只在界面上为你指路。轻量原生 macOS 悬浮助手，支持自带模型 API Key。前 100 位内测用户立享正式版首次 50% 优惠。

由 [Evan Long](https://evanlong.me/zh) 构建。

## 核心页面

- [Halo 首批内测候补（中文）](${SITE_URL}/zh): 首批内测候补注册与交互预览
- [Halo Waitlist (English)](${SITE_URL}/en): English waitlist and product preview
- [服务条款](${SITE_URL}/zh/terms): 候补权益、授权许可与退款约定（Zesto, LLC）
- [隐私政策](${SITE_URL}/zh/privacy): 本机隐私优先与极简候补数据说明
- [站点地图](${SITE_URL}/sitemap.xml): 中英双语 XML 站点地图

## 核心使用场景

- **浏览器全流程操作**：像真人一样点击、滚动、筛选与填表，完成比价加购、订餐厅与查机酒，遇到支付或敏感确认自动停手。
- **本地应用代输入与整理文案**：把零散记录整理成清晰文档、周报或邮件草稿，直接帮你输入到备忘录、Notion、文档与聊天软件里。
- **跨网页调研与自动填表**：浏览多个网站与社区收集定价或反馈，整理成对比表格批量录入本地文档或后台。
- **鼠标操控与桌面整理**：自动整理桌面截屏、排查后台高耗电应用，动一下鼠标或按 Esc 随时立即停手。
- **引导模式**：面对陌生软件或敏感设置，只在屏幕对应位置浮现柔和光环指路，不触碰你的键盘和鼠标。

## 支持的模型服务（自带密钥）

${providerLines}
`;

  return new NextResponse(body, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=300, stale-while-revalidate=600",
    },
  });
}
