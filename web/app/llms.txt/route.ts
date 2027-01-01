import { NextResponse } from "next/server";
import { HALO_PROVIDERS } from "@/lib/catalog";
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

> Open-source (MIT), local-first desktop assistant for macOS 14+. Dual-speed Run & Voice modes, 5fps live screen awareness, click-through screen annotations & 4D curved brushwork, dual offline ASR engines, built-in English/Chinese UI, WebDAV sync, HTTP/3 proxy routing, MCP OAuth 2.1, and 20+ direct models.

- Repository: ${GITHUB_REPO_URL}
- Issues: ${GITHUB_REPO_URL}/issues
- Author: [Evan Long](https://evanlong.me/en)

## Key Capabilities

- Dual-speed Run (zero-wait execution + progressive glass notes) and Voice (5fps SCStream eye-hand-mouth sync + natural soft supersede)
- Direct on-screen annotations (click-through circles, arrows, highlights, sequential notes) and 4D curved brushwork (\`mouse_sketch\`)
- Pre-Action Visual Guard, Action Guard confirmation window, and instant physical mouse/Esc pause
- Built-in English / Simplified Chinese UI switching, WebDAV cross-Mac sync (with optional secret redaction), native HTTP/3 & HTTP/SOCKS5 proxy routing, and signed hot OTA updates
- Local plain-text memory (\`SOUL.md\`, daily journal, Auto-Dream lossless distillation), read-only Obsidian/Markdown mounting, and Smart Search / Exa / Tavily / Bocha / SearXNG presets
- \`.agents\` / Claude / Codex skill discovery, MCP OAuth 2.1 (PKCE) + persistent stdio pool, and dual offline ASR engines (Fast Streaming ASR ~239 MB + Qwen3 multilingual & dialect ASR)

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

> 开源（MIT）、本地优先的 macOS 14+ 桌面智能助手。双速 Run / Voice 模式、5fps 实时看屏、透传屏幕标注与 4D 轻重笔触、离线双引擎语音、原生中英双语界面、WebDAV 跨机同步、HTTP/3 代理分流、MCP OAuth 2.1 与 20+ 模型直连。

- 开源仓库：${GITHUB_REPO_URL}
- 问题反馈：${GITHUB_REPO_URL}/issues
- 作者：[Evan Long](https://evanlong.me/zh)

## 核心能力

- 双速执行（Run 零等待批量操作与渐进式结果便签）与 Voice 实时通话（5fps 实时视频流眼手嘴同步 + 句末自然收口）
- 屏幕直绘标注（透传圆圈、箭头、高亮、逐段写字）与 4D 压感弧线笔触作画（\`mouse_sketch\`）
- 操作前视觉刹停、独立 Action Guard 敏感操作确认与物理鼠标/Esc 优先接管
- 原生中英双语即时切换、WebDAV 跨机同步（可选密钥脱敏）、原生 HTTP/3 与 HTTP/SOCKS5 代理分流及签名热更新
- 本地纯文本记忆（\`SOUL.md\`、每日日志、Auto-Dream 无损整理）、只读 Obsidian/Markdown 知识库挂载与 5 种网页搜索预设
- \`.agents\` / Claude / Codex 技能发现、MCP OAuth 2.1 (PKCE) 与持久 stdio 进程池，以及双离线语音识别引擎（极速流式识别 + Qwen3 多语言方言识别）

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
