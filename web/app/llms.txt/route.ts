import { NextResponse } from "next/server";
import { HALO_PROVIDERS } from "@/lib/halo-catalog";
import { hasLocale, SITE_URL, type Locale } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const langParam = url.searchParams.get("lang")?.trim().toLowerCase() ?? "";
  const locale: Locale = hasLocale(langParam) ? langParam : "en";
  const isEn = locale === "en";

  const providerLines = HALO_PROVIDERS.map(
    (p) => `- **${p.name}** (${p.protocol}): default \`${p.defaultModel}\` -> \`${p.endpointHost}\``,
  ).join("\n");

  const body = isEn
    ? `# Halo · Native macOS Desktop Control & Visual Guide Agent

> A native AppKit floating command bar and click-through visual overlay for macOS. Built with Native Shell (TSX + Rust) directly on AppKit and CoreGraphics, with BYOK multi-model support.

Built by [Evan Long](https://evanlong.me/en).

## Core Pages

- [Halo Waitlist (English)](${SITE_URL}/en): Seed user waitlist, interactive command bar preview, dual-mode architecture, and BYOK model matrix
- [Halo Waitlist (Chinese)](${SITE_URL}/zh): 中文版 Halo 种子用户候补与交互演示
- [Sitemap](${SITE_URL}/sitemap.xml): Bilingual XML sitemap

## Key Capabilities

- **Dual Mode**: Control Mode (vision + Accessibility UI tree + mouse/keyboard + AppleScript + zsh with instant mouse-takeover guard and Esc emergency stop) and Guide Mode (read-only screen observation with full-screen click-through visual annotations).
- **Native macOS Craft**: Borderless hudWindow vibrancy, continuous corners, menu bar accessory mode, Ctrl+Space / Option+Space global summon, and built-in macOS TCC Permissions Center.
- **Persistent Agent Trajectories**: Multi-session local task history with automatic memory compaction.

## Supported BYOK Providers

${providerLines}
`
    : `# Halo · 原生 macOS 桌面操控与视觉引导助手

> 原生 AppKit 悬浮指令栏与全屏点击穿透视觉标注层。基于 Native Shell（TSX + Rust）直连 macOS AppKit 与 CoreGraphics，支持自带密钥（BYOK）直连国内外旗舰与本地模型。

由 [Evan Long](https://evanlong.me/zh) 构建。

## 核心页面

- [Halo 种子用户候补（中文）](${SITE_URL}/zh): 种子用户候补注册、交互式指令栏预览、双模式架构与 BYOK 模型矩阵
- [Halo Waitlist (English)](${SITE_URL}/en): English waitlist and product preview
- [站点地图](${SITE_URL}/sitemap.xml): 中英双语 XML 站点地图

## 核心特性

- **双模式协作**：接管模式（视觉 + 辅助功能 UI 树 + 键鼠控制 + AppleScript + zsh，支持移动鼠标自动交还控制权与 Esc 一键急停）与引导模式（仅屏幕观察与全屏点击穿透可视化标注）。
- **原生 macOS 体验**：无边框 hudWindow 原生毛玻璃材质、菜单栏常驻、Ctrl+Space / Option+Space 全局唤起，以及内置 macOS 权限中心。
- **持久化 Agent 轨迹**：多会话本地历史记录与长流程记忆自动压缩。

## 支持的 BYOK 模型服务

${providerLines}
`;

  return new NextResponse(body, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=300, stale-while-revalidate=600",
    },
  });
}
