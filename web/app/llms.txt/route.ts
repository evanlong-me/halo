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

> Open-source (MIT), local-first macOS 14+ assistant that sees your screen, speaks offline, annotates directly on screen, mounts read-only notes, and connects to 20+ models locally.

- Repository: ${GITHUB_REPO_URL}
- Issues: ${GITHUB_REPO_URL}/issues
- Author: [Evan Long](https://evanlong.me/en)

## Key Capabilities

- Dual-speed Run and Voice modes with live screen awareness and smooth handoff
- Click-through screen annotations and curved brushwork inside canvas apps
- Live window guard, clear command approvals, and instant Esc or mouse takeover
- Cross-Mac WebDAV sync (with optional key redaction), native HTTP/3 and proxy routing, and signed hot updates
- Plain-text memory (\`SOUL.md\`, daily journal), read-only Obsidian/Markdown mounting, and web search presets
- \`.agents\` / Claude / Codex skill discovery, standard MCP OAuth, and dual offline ASR engines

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

> 开源（MIT）、本地优先的 macOS 14+ 桌面智能助手。实时看屏、离线语音、透传屏幕标注、只读笔记库与 20+ 模型直连，数据全留在你的 Mac。

- 开源仓库：${GITHUB_REPO_URL}
- 问题反馈：${GITHUB_REPO_URL}/issues
- 作者：[Evan Long](https://evanlong.me/zh)

## 核心能力

- 双速执行与实时通话，持续看屏且支持随时打断与自然收口
- 透传屏幕标注与画板弧线笔触，不挡点击且温柔淡出
- 操作前画面校验、敏感操作弹窗确认与动鼠标/Esc 即接管
- WebDAV 跨机同步（可选密钥脱敏）、原生 HTTP/3 与代理分流、签名热更新
- 本地纯文本记忆（\`SOUL.md\`、日志与归档回退）、只读 Obsidian/Markdown 挂载与多引擎搜索预设
- \`.agents\` / Claude / Codex 技能发现、标准 MCP 授权与双离线语音识别引擎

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
