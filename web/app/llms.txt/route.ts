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

> Sees your screen, acts for you, or talks in real time. Built for macOS 14+. Join the waitlist for priority macOS beta access—first 100 receive a single-use, never-expiring 50% universal voucher by email.

Built by [Evan Long](https://evanlong.me/en).

## Core Pages

- [Halo Waitlist (English)](${SITE_URL}/en): Early-access waitlist and interactive product preview
- [Halo Waitlist (Chinese)](${SITE_URL}/zh): 中文版 Halo 首批内测候补与交互演示
- [Terms of Service](${SITE_URL}/en/terms): Licensing, waitlist, and refund terms (Zesto, LLC)
- [Privacy Policy](${SITE_URL}/en/privacy): Local-first desktop privacy and minimal waitlist data policy
- [Sitemap](${SITE_URL}/sitemap.xml): Bilingual XML sitemap

## Everyday Use Cases & Highlights

- **Two Ways to Talk, One Assistant**: Hold **Right Option** (push-to-talk) to run a task across your Mac or draw gentle click-through circles when you ask where/how. Press **Option + Space** to start a live voice call that understands your screen in real time, supports natural interruption, and steps in automatically when clicks or forms are needed.
- **Visible Isolated Cursor & Active Input Method**: Choose between three cursor speeds and type using your active system input method—no browser extensions needed. Handles online tax filing, multi-page forms, native Mac apps, multiple monitors, and cloud phone, iPhone Mirroring, or emulator windows open on your Mac.
- **Clear Usage & 1-Click Replay**: Saves clean task steps alongside per-task usage and duration locally so recurring flows like monthly filings replay in one click with a spoken summary.
- **Memory, Voice & Permission-Preserving Updates**: Customizable global hotkeys, built-in memory that remembers your preferences, web search, optional offline bilingual speech and voiceprint lock, clean separation between Agent and app settings, and only 4 Mac permissions kept intact across automatic updates.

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

- **两种说话方式，同一位助手**：按住**右 Option** 即可直接交代任务，问「在哪 / 怎么弄」时会自动手绘柔和圆圈指路（穿透不挡点击）；按下 **Option + Space** 开启实时通话，边看屏边自然聊天、随时打断，需要点击或填表时自动接手。
- **独立模拟光标与输入法直输**：肉眼可见的独立模拟光标支持极速、流畅、演示三档速度，并跟随当前系统输入法自然打字；免装浏览器插件，覆盖网页报税填表、本地文档邮件、多块外接显示器，以及电脑里打开的云手机、iPhone 镜像与模拟器窗口。
- **用量清晰可见，教一次一键复用**：只留存干净的操作步骤与播报结果，并清晰记录每次任务的耗时与用量；周期性填表报税下次一键重跑。
- **记忆、语音与免重授更新**：双热键均可自由录制，内置长期记忆与联网搜索，支持可选离线中英双语语音与声纹锁定；Agent 与软件设置清晰分离，仅需 4 项基础权限且自动更新保留权限。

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
