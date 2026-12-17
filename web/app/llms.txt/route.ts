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

> Sees your screen, acts for you, or talks in real time. Fast and token-light on macOS 14+. Join the waitlist for priority macOS beta access—first 100 receive a single-use, never-expiring 50% universal Stripe voucher by email.

Built by [Evan Long](https://evanlong.me/en).

## Core Pages

- [Halo Waitlist (English)](${SITE_URL}/en): Early-access waitlist and interactive product preview
- [Halo Waitlist (Chinese)](${SITE_URL}/zh): 中文版 Halo 首批内测候补与交互演示
- [Terms of Service](${SITE_URL}/en/terms): Licensing, waitlist, and refund terms (Zesto, LLC)
- [Privacy Policy](${SITE_URL}/en/privacy): Local-first desktop privacy and minimal waitlist data policy
- [Sitemap](${SITE_URL}/sitemap.xml): Bilingual XML sitemap

## Everyday Use Cases & Highlights

- **Two Unified Modes (Control & Realtime)**: In **Control** mode, Halo acts across your Mac via pure mouse & keyboard—or automatically draws gentle click-through hand-drawn circles when you ask where/how. In **Realtime** mode, Halo sees your screen seamlessly and talks live like a sharp friend with instant interruption.
- **Works Across Everything on Screen**: No browser extensions needed—handles online tax filing, multi-page forms, native Mac apps, multiple monitors, and even cloud phone, iPhone Mirroring, or emulator windows open on your Mac.
- **3-Stage Trajectory & 1-Click Replay**: Saves clean, clutter-free task trajectories (Intent → Ordered Mouse/Keyboard Steps → Spoken Outcome) locally so recurring flows like monthly filings replay in one click.
- **Customizable Global Hotkey & Offline Multi-Voice Speech**: Default Right Option push-to-talk (customizable to any preset or recorded key), optional offline bilingual speech with multiple voices, subtle tactile sound effects, and only 4 Mac permissions.

## Supported Models (Your Own Keys)

${providerLines}
`
    : `# Halo · 你的 Mac 桌面智能助手

> 能看屏、能动手，也能实时对话。原生适配 macOS 14+，操控 / 实时双模式自由切换，极速省 Token。加入候补可优先获得 macOS 内测资格，前 100 位随邮件获赠一次性、永不过期的 50% 通用折扣券。

由 [Evan Long](https://evanlong.me/zh) 构建。

## 核心页面

- [Halo 首批内测候补（中文）](${SITE_URL}/zh): 首批内测候补注册与交互预览
- [Halo Waitlist (English)](${SITE_URL}/en): English waitlist and product preview
- [服务条款](${SITE_URL}/zh/terms): 候补权益、授权许可与退款约定（Zesto, LLC）
- [隐私政策](${SITE_URL}/zh/privacy): 本机隐私优先与极简候补数据说明
- [站点地图](${SITE_URL}/sitemap.xml): 中英双语 XML 站点地图

## 核心体验与使用场景

- **操控 · 实时双模式合一**：操控模式下既能纯键鼠替你干活，问「在哪 / 怎么弄」时也会自动飞过去手绘柔和圆圈指路（穿透不挡点击）；实时模式下边无感看屏边自然通话，随时开口或按热键打断。
- **纯键鼠操作，屏幕看得见都能控**：免装浏览器插件，全面覆盖浏览器在线申报纳税、批量填表、本地文档邮件、多块外接显示器，以及电脑里打开的云手机、iPhone 镜像与模拟器窗口。
- **三段式任务轨迹，教一次一键复用**：不堆冗长聊天记录，只留存「原需求 → 有序键鼠轨迹 → 语音播报结果」；周期性填表报税下次一键重跑，界面微调也能自动适配。
- **自定义全局说话热键 & 离线多音色语音**：默认按住右 Option 开口，支持预设或自由录制任意热键；可选本地离线中英双语听写与多音色自然播报、轻柔交互音效与仅 4 项基础权限。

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
