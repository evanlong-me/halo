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

> Sees your screen, acts for you, or simply points the way. A lightweight native macOS floating assistant that works with your own model API keys. First 100 seed users receive 50% off their first purchase at launch.

Built by [Evan Long](https://evanlong.me/en).

## Core Pages

- [Halo Waitlist (English)](${SITE_URL}/en): Seed user waitlist and interactive product preview
- [Halo Waitlist (Chinese)](${SITE_URL}/zh): 中文版 Halo 种子用户候补与交互演示
- [Sitemap](${SITE_URL}/sitemap.xml): Bilingual XML sitemap

## Everyday Use Cases

- **Control Mode**: Clean up desktop screenshots, inspect power-hungry apps, and handle repetitive cross-app workflows while pausing immediately whenever you move your mouse or press Esc.
- **Guide Mode**: Highlight buttons and settings directly on screen without touching your mouse or blocking your clicks.
- **Native Mac Feel**: Lives in the menu bar, wakes instantly with a shortcut, and keeps past task sessions saved locally so you can resume anytime.

## Supported Models (Bring Your Own Key)

${providerLines}
`
    : `# Halo · 你的 Mac 桌面智能助手

> 看懂你的屏幕，替你完成繁琐操作，或只在界面上为你指路。轻量原生 macOS 悬浮助手，支持自带模型 API Key。前 100 位种子用户立享正式版首次 50% 优惠。

由 [Evan Long](https://evanlong.me/zh) 构建。

## 核心页面

- [Halo 种子用户候补（中文）](${SITE_URL}/zh): 种子用户候补注册与交互预览
- [Halo Waitlist (English)](${SITE_URL}/en): English waitlist and product preview
- [站点地图](${SITE_URL}/sitemap.xml): 中英双语 XML 站点地图

## 核心使用场景

- **接管模式**：自动整理桌面截屏、排查高耗电应用与处理跨窗口繁琐步骤，移动鼠标或按下 Esc 随时交还控制权。
- **引导模式**：不触碰鼠标，只在屏幕对应位置浮现高亮光环与步骤提示，适合陌生软件或敏感设置。
- **轻盈原生体验**：常驻菜单栏，快捷键随呼随到，自动保存历史任务轨迹以便随时继续。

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
