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

> Sees your screen, acts for you, or talks in real time. Supports zero-disk 1 FPS ScreenCaptureKit streaming and strictly zero-pixel Accessibility UI tree reading—blazing fast and radically token-light on macOS 14+. First 100 early-bird users receive 50% off their first purchase at launch.

Built by [Evan Long](https://evanlong.me/en).

## Core Pages

- [Halo Waitlist (English)](${SITE_URL}/en): Early-access waitlist and interactive product preview
- [Halo Waitlist (Chinese)](${SITE_URL}/zh): 中文版 Halo 首批内测候补与交互演示
- [Terms of Service](${SITE_URL}/en/terms): Licensing, waitlist, and refund terms (Zesto, LLC)
- [Privacy Policy](${SITE_URL}/en/privacy): Local-first desktop privacy and minimal waitlist data policy
- [Sitemap](${SITE_URL}/sitemap.xml): Bilingual XML sitemap

## Everyday Use Cases & Architecture

- **Zero-Pixel UI Tree & 1 FPS Live Frame Stream**: Read native macOS Accessibility UI trees with strictly zero pixels captured (ultra-fast and slashing vision token costs), or switch seamlessly to zero-disk 1 FPS ScreenCaptureKit memory streaming.
- **Full-Duplex Realtime Voice & Push-to-Talk**: Hold Right Option anywhere on macOS to speak without opening a window, or start full-duplex realtime calls (OpenAI Realtime, Gemini Live, Qwen-Omni Realtime) with instant barge-in.
- **Full Browser & Local App Automation**: Click, scroll, filter, type drafts, and replay recorded multi-step workflows in one click—pausing automatically before checkout or sensitive steps.
- **Guide Mode & Minimal 4 Permissions**: Highlight buttons directly on screen without touching your mouse or keyboard, requiring only 4 macOS permissions (Accessibility, Screen Recording, Microphone, Automation).

## Supported Models (Bring Your Own Key)

${providerLines}
`
    : `# Halo · 你的 Mac 桌面智能助手

> 支持无感视频帧流与严格零像素真不采图——速度极快、大幅省 Token。原生 macOS 14+ 桌面智能助手，接管 / 引导 / 实时全双工三模式自由切换，全局按住右 Option 直接说话。前 100 位内测用户立享正式版首次 50% 优惠。

由 [Evan Long](https://evanlong.me/zh) 构建。

## 核心页面

- [Halo 首批内测候补（中文）](${SITE_URL}/zh): 首批内测候补注册与交互预览
- [Halo Waitlist (English)](${SITE_URL}/en): English waitlist and product preview
- [服务条款](${SITE_URL}/zh/terms): 候补权益、授权许可与退款约定（Zesto, LLC）
- [隐私政策](${SITE_URL}/zh/privacy): 本机隐私优先与极简候补数据说明
- [站点地图](${SITE_URL}/sitemap.xml): 中英双语 XML 站点地图

## 核心架构与使用场景

- **无感视频帧流 & 严格零像素真不采图**：常规操作直读系统辅助功能 UI 树、0 像素上传，速度极快并省下海量视觉 Token；需要看细节时一键切换 ScreenCaptureKit 1 FPS 零落盘内存视频帧流，彻底告别反复截图卡顿循环。
- **全局按住右 Option 说话 & 全双工实时语音**：无需呼出窗口即可全局按住右侧 Option 发语音指令，支持直连 OpenAI Realtime / Gemini Live / Qwen-Omni 全双工实时通话与随时插话打断，也支持可选离线本地中英双语语音。
- **跨浏览器与本地应用自动化 + 步骤一键复用**：自然模拟键鼠完成比价填表、整理文案、桌面归档，已跑通的操作轨迹留存本机并支持下次一键复用；动鼠标或按 Esc 立刻停手。
- **引导模式 & 精简 4 项最小权限**：面对陌生软件或敏感设置只画圈指路不碰键鼠，全站仅申请辅助功能、屏幕录制、麦克风与自动化 4 项必要权限。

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
