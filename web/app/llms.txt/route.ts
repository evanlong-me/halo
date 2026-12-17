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
        ? "screen actions & live call"
        : "看屏操作与实时通话"
      : p.region === "local"
        ? isEn
          ? "local & custom models"
          : "本地与自定义模型"
        : isEn
          ? "screen actions & chat"
          : "看屏操作与问答";
    return `- **${p.name}** (${cap})`;
  }).join("\n");

  const body = isEn
    ? `# Halo · Native Mac Desktop Assistant

> Sees your screen, acts for you, or talks in real time. Built for macOS 14+. Join the waitlist for priority macOS beta access—first 100 receive a single-use, never-expiring 50% universal voucher by email.

Built by [Evan Long](https://evanlong.me/en).

## Core Pages

- [Halo Waitlist (English)](${SITE_URL}/en): Early-access waitlist and interactive product preview
- [Halo Waitlist (Chinese)](${SITE_URL}/zh): 中文版 Halo 首批内测候补与交互演示
- [Terms of Service](${SITE_URL}/en/terms): Licensing, waitlist, and refund terms (Zesto, LLC)
- [Privacy Policy](${SITE_URL}/en/privacy): Local-first desktop privacy and minimal waitlist data policy
- [Sitemap](${SITE_URL}/sitemap.xml): Bilingual XML sitemap

## Everyday Use Cases & Highlights

- **Two Ways to Talk, One Assistant**: Hold **Right ⌥** to run a task or draw gentle circles when you ask where/how. Press **⌥ Space** to start a live call that sees your screen and steps in when clicks are needed.
- **Visible Cursor & Current Input Method**: Choose from 3 cursor speeds and type with your current input method—no extensions needed, across web, Mac apps, displays, and desktop phone windows.
- **Clear Usage & 1-Click Replay**: Saves clean steps, duration, and usage per task so recurring flows replay in one click.
- **Memory, Voice & Seamless Updates**: Customizable hotkeys, built-in memory, optional offline voice & voiceprint lock, and 4 permissions kept intact across updates.

## Supported Models (Your Own Keys)

${providerLines}
`
    : `# Halo · 你的 Mac 桌面智能助手

> 能看屏、能动手，也能实时对话。原生适配 macOS 14+，按住说话或一键开启实时通话，边看屏边办妥。加入候补可优先获得 macOS 内测资格，前 100 位随邮件获赠一次性、永不过期的 50% 通用折扣券。

由 [Evan Long](https://evanlong.me/zh) 构建。

## 核心页面

- [Halo 首批内测候补（中文）](${SITE_URL}/zh): 首批内测候补注册与交互预览
- [Halo Waitlist (English)](${SITE_URL}/en): English waitlist and product preview
- [服务条款](${SITE_URL}/zh/terms): 候补权益、授权许可与退款约定（Zesto, LLC）
- [隐私政策](${SITE_URL}/zh/privacy): 本机隐私优先与极简候补数据说明
- [站点地图](${SITE_URL}/sitemap.xml): 中英双语 XML 站点地图

## 核心体验与使用场景

- **两种说话方式，同一位助手**：按住 **右 ⌥** 交代任务，问「在哪」时画柔和圆圈指路；按 **⌥ Space** 开启实时通话，边看屏边聊，需要点击或填表时自动接手。
- **可见模拟光标与当前输入法**：零延迟执行搭配自适应丝滑轨迹，跟随当前输入法直接打字；免装插件，覆盖网页、桌面软件、多屏与电脑里的手机窗口。
- **用量一目了然，教一次一键重跑**：记录每次任务的步骤、耗时与用量，常用流程一键复用。
- **记忆、语音与免重授更新**：双热键均可自定义，支持长期记忆、可选离线双语语音与声纹锁定；仅需 4 项基础权限，自动更新保留权限。

## 支持的模型服务（自带密钥）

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
