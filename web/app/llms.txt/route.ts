import { NextResponse } from "next/server";
import { HALO_PROVIDERS } from "@/lib/halo-catalog";
import { hasLocale, SITE_URL, type Locale } from "@/lib/i18n";

export const dynamic = "force-dynamic";

const GITHUB_REPO_URL = "https://github.com/evanlong-me/halo";

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const langParam = url.searchParams.get("lang")?.trim().toLowerCase() ?? "";
  const locale: Locale = hasLocale(langParam) ? langParam : "en";
  const isEn = locale === "en";

  const providerLines = HALO_PROVIDERS.map((p) => {
    const label = isEn ? p.nameEn : p.nameZh;
    const cap = isEn ? p.connectionEn : p.connectionZh;
    return `- **${label}** (${cap})`;
  }).join("\n");

  const body = isEn
    ? `# Halo · Open-Source Local-First Mac Assistant

> Open-source (MIT), local-first desktop assistant for macOS 14+. Live screen awareness, offline voice, plain-text memory, read-only notes mounting, and 20+ direct models—all on your Mac.

- Repository: ${GITHUB_REPO_URL}
- Issues: ${GITHUB_REPO_URL}/issues
- Author: [Evan Long](https://evanlong.me/en)

## Pages

- [Halo (English)](${SITE_URL}/en)
- [Halo (Chinese)](${SITE_URL}/zh)
- [Terms](${SITE_URL}/en/terms)
- [Privacy](${SITE_URL}/en/privacy)
- [Sitemap](${SITE_URL}/sitemap.xml)

## Supported Models & Subscriptions

${providerLines}
`
    : `# Halo · 开源本地优先的 Mac 桌面智能助手

> 开源（MIT）、本地优先的 macOS 14+ 桌面智能助手。实时看屏、离线语音、纯文本记忆、只读笔记库与 20+ 模型直连，数据全留在你的 Mac。

- 开源仓库：${GITHUB_REPO_URL}
- 问题反馈：${GITHUB_REPO_URL}/issues
- 作者：[Evan Long](https://evanlong.me/zh)

## 页面

- [Halo（中文）](${SITE_URL}/zh)
- [Halo (English)](${SITE_URL}/en)
- [条款](${SITE_URL}/zh/terms)
- [隐私](${SITE_URL}/zh/privacy)
- [站点地图](${SITE_URL}/sitemap.xml)

## 支持的模型与订阅

${providerLines}
`;

  return new NextResponse(body, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=300, stale-while-revalidate=600",
      "x-robots-tag": "noindex",
    },
  });
}
