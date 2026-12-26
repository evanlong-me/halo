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
    const cap = isEn ? p.connectionEn : p.connectionZh;
    return `- **${p.name}** (${cap})`;
  }).join("\n");

  const body = isEn
    ? `# Halo · Open-Source Local-First Native Mac Desktop Assistant

> Voice, memory, notes, and keys stay right on your Mac. Live screen awareness—hold to speak or talk live while Halo gets it done on macOS 14+. Open source under the MIT License at ${GITHUB_REPO_URL}.

Built by [Evan Long](https://evanlong.me/en).

## Core Pages

- [GitHub Repository](${GITHUB_REPO_URL}): Source code, MIT License, and build instructions
- [Halo Homepage (English)](${SITE_URL}/en): Product overview and interactive preview
- [Halo Homepage (Chinese)](${SITE_URL}/zh): 中文版 Halo 开源项目介绍与交互演示
- [Terms of Service](${SITE_URL}/en/terms): MIT license, direct model connections, and usage terms
- [Privacy Policy](${SITE_URL}/en/privacy): Local-first desktop privacy policy
- [Sitemap](${SITE_URL}/sitemap.xml): Bilingual XML sitemap

## Key Features & Local-First Advantages

- **Live Screen Awareness**: Watches the screen continuously so it stops outdated speech and waits for page loads or popups before clicking—no clunky snapshots or blind clicks.
- **On-Device Offline Voice**: Optional on-demand offline voice understands English, Chinese, and common dialects right on your Mac, with built-in echo cancellation so you can speak on speakers and interrupt anytime.
- **Readable Local Memory & Learning**: Preferences, ongoing context, and lessons from corrections stay in plain text on your Mac. Important entries are locked, and idle cleanups save backups you can undo.
- **Personal Notes & Read-Only Obsidian Vault**: Compiles helpful research into local notes and mounts your existing Obsidian or notes folder strictly read-only.
- **Skills & 1-Click Tool Import**: Automatically saves repeated flows as reusable skills and imports existing tools from Claude Desktop, Cursor, and Antigravity in one click.
- **Encrypted Local Storage & Minimal Permissions**: Keys and sign-ins are encrypted right on your Mac and connect directly to providers. Only 4 macOS permissions.
- **Optional Fast Helper & Quiet Initiative**: Pair a lightweight helper model for snappier checks and lower bills; get 3 tailored suggestions on open and quiet drafts for copied errors or long foreign text without noisy popups.

## Supported Models, Subscriptions & Plans

${providerLines}
`
    : `# Halo · 开源、本地优先的 Mac 桌面智能助手

> 录音、记忆、笔记和密钥全留在你自己的 Mac。实时看屏，按住说话或直接开聊，边看边办妥。原生适配 macOS 14+。现已以 MIT 协议开源：${GITHUB_REPO_URL}。

由 [Evan Long](https://evanlong.me/zh) 构建。

## 核心页面

- [GitHub 开源仓库](${GITHUB_REPO_URL}): 源码、MIT 协议与本地构建说明
- [Halo 主页（中文）](${SITE_URL}/zh): 项目介绍与交互预览
- [Halo Homepage (English)](${SITE_URL}/en): English homepage and product preview
- [服务条款](${SITE_URL}/zh/terms): MIT 开源许可与使用约定
- [隐私政策](${SITE_URL}/zh/privacy): 本机隐私优先说明
- [站点地图](${SITE_URL}/sitemap.xml): 中英双语 XML 站点地图

## 核心特性与本地优先优势

- **实时看屏，边看边做才稳**：画面切换、弹出新窗口或加载中会自动等一拍再动手，并立刻收住旧话与旧标注，告别盲点。
- **本机离线语音与抗回声对讲**：按需下载后全在本机运行，中英混说与常见方言都能听懂；自带回声消除，外放不开耳机也能随时插话。
- **纯文本本地记忆与纠错学习**：称呼、偏好与日常事项全以清晰文本留在本机；重要记忆与经验自动加锁保护，闲置整理前自动留备份、随时可撤回。
- **个人知识库与 Obsidian 只读连接**：自动整理有用资料为本地专题笔记，并可只读连接你现有的 Obsidian 或文稿文件夹，只查不改。
- **常用技能与工具一键搬家**：重复流程自动整理成可复用技能，自动识别已有技能，并一键导入 Claude Desktop、Cursor、Antigravity 中已配好的工具。
- **本机加密保管与 4 项权限**：密钥与订阅凭证仅在你的 Mac 上加密存储，直连官方不中转；仅需 4 项系统权限。
- **主副模型搭配与克制提醒**：可选搭轻快小模型帮忙盯画面、听插话，更快更省钱；点开给出 3 条贴心建议，复制报错或长外文时悄悄备好草稿，绝不刷屏打扰。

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
