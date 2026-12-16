import { NextResponse } from "next/server";
import { HALO_PROVIDERS } from "@/lib/halo-catalog";
import { hasLocale, SITE_URL, type Locale } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const langParam = url.searchParams.get("lang")?.trim().toLowerCase() ?? "";
  const locale: Locale = hasLocale(langParam) ? langParam : "en";
  const isEn = locale === "en";

  const providerLines = HALO_PROVIDERS.map((p) => {
    const cap = p.supportsRealtime
      ? isEn
        ? "multimodal & live voice"
        : "多模态与实时语音"
      : p.region === "local"
        ? isEn
          ? "local & custom endpoints"
          : "本地与自定义服务"
        : isEn
          ? "multimodal"
          : "多模态";
    return `- **${p.name}** (${cap})`;
  }).join("\n");

  const body = isEn
    ? `# Halo · Native Mac Desktop Assistant

> Sees your screen, acts for you, or talks in real time. Blazing fast, screenshot-free for routine actions, and radically token-light on macOS 14+. Join the waitlist for priority macOS beta access—the first 100 also receive a single-use, never-expiring 50% Stripe discount code by email.

Built by [Evan Long](https://evanlong.me/en).

## Core Pages

- [Halo Waitlist (English)](${SITE_URL}/en): Early-access waitlist and interactive product preview
- [Halo Waitlist (Chinese)](${SITE_URL}/zh): 中文版 Halo 首批内测候补与交互演示
- [Terms of Service](${SITE_URL}/en/terms): Licensing, waitlist, and refund terms (Zesto, LLC)
- [Privacy Policy](${SITE_URL}/en/privacy): Local-first desktop privacy and minimal waitlist data policy
- [Sitemap](${SITE_URL}/sitemap.xml): Bilingual XML sitemap

## Everyday Use Cases & Highlights

- **Fast & Token-Light Screen Understanding**: Routine clicks and form fills happen instantly without taking screenshots, saving substantial token costs; complex visual screens stay fluid and continuously followed.
- **Hold Right Option to Speak & Live Voice**: Hold Right Option anywhere on macOS to give a voice command without opening a window, or start a live voice call via supported providers where you can interrupt naturally at any time.
- **Browser & Local App Automation + One-Click Replay**: Click, scroll, filter, draft, and replay multi-step workflows in one click—pausing automatically before checkout or sensitive steps.
- **Guide Mode & Minimal 4 Permissions**: Highlight buttons directly on screen without touching your mouse or keyboard, requiring only 4 macOS permissions (Accessibility, Screen Recording, Microphone, Automation).

## Supported Models (Your Own Keys)

${providerLines}
`
    : `# Halo · 你的 Mac 桌面智能助手

> 能看屏、能动手，也能实时对话。常规操作免截图直达、复杂画面流畅跟进，速度极快且大幅省 Token。原生适配 macOS 14+，接管 / 引导 / 实时三模式自由切换，按住右 Option 随时说话。加入候补可优先获得 macOS 内测资格，前 100 位随邮件获赠一次性、永不过期的 50% 折扣券。

由 [Evan Long](https://evanlong.me/zh) 构建。

## 核心页面

- [Halo 首批内测候补（中文）](${SITE_URL}/zh): 首批内测候补注册与交互预览
- [Halo Waitlist (English)](${SITE_URL}/en): English waitlist and product preview
- [服务条款](${SITE_URL}/zh/terms): 候补权益、授权许可与退款约定（Zesto, LLC）
- [隐私政策](${SITE_URL}/zh/privacy): 本机隐私优先与极简候补数据说明
- [站点地图](${SITE_URL}/sitemap.xml): 中英双语 XML 站点地图

## 核心体验与使用场景

- **极速响应，大幅省 Token**：日常点选与填表免截图直接完成，响应飞快并大幅降低 Token 消耗；遇到图表、设计稿或复杂页面时流畅实时跟进画面，告别反复截图等待。
- **按住右 Option 直接说话 & 实时语音**：无需呼出窗口即可按住右侧 Option 说出指令，也支持直连主流实时语音服务边看屏边自然对话、随时插话打断，或选用可选本地离线中英语音。
- **跨浏览器与本地应用自动化 + 步骤一键复用**：自然协助完成比价填表、整理文案、桌面归档，已跑通的步骤留存本机并支持下次一键复用；动鼠标或按 Esc 立刻停手。
- **引导模式 & 仅 4 项基础权限**：面对陌生软件或敏感设置只画圈指路不碰键鼠，全站仅申请辅助功能、屏幕录制、麦克风与自动化 4 项必要权限。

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
