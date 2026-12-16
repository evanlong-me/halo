import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { hasLocale, LOCALES, localePath, SITE_URL } from "@/lib/i18n";
import { HaloPointerMark } from "../../components/halo-logo";
import { LocaleSwitcher } from "../../components/locale-switcher";
import { SiteFooter } from "../../components/site-footer";
import { SkyBackdrop } from "../../components/sky-backdrop";

export function generateStaticParams() {
  return LOCALES.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(locale)) return {};
  const isEn = locale === "en";
  return {
    title: isEn ? "Privacy Policy" : "隐私政策",
    description: isEn
      ? "Minimal data, local-first macOS desktop privacy, and direct BYOK model connections."
      : "极简必要数据，桌面画面、语音与模型密钥全部留在你的 Mac 本机。",
    alternates: {
      canonical: `${SITE_URL}${localePath(locale, "privacy")}`,
      languages: {
        zh: `${SITE_URL}/zh/privacy`,
        en: `${SITE_URL}/en/privacy`,
      },
    },
  };
}

export default async function PrivacyPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!hasLocale(locale)) {
    notFound();
  }
  const isEn = locale === "en";

  const sections = isEn
    ? [
        {
          title: "Local Desktop, Screen & Voice Privacy",
          body: "Halo runs natively on your Mac. Your API keys, conversation trajectories, optional local Qwen3-ASR / Qwen3-TTS voice models, and desktop automation state are stored strictly on your device. Halo does not route your prompts, screenshots, or voice audio through Zesto, LLC proxy servers.",
        },
        {
          title: "Direct BYOK Model Connections",
          body: "When you run a task, Halo sends only the context required for that request directly from your Mac to the AI model provider endpoint you configured. Data handling by your chosen provider is governed by that provider's own privacy policy.",
        },
        {
          title: "Minimal Waitlist Information",
          body: "When you join the waitlist on halo.evanlong.me, we store only your verified email address, queue position, language preference, and optional workflow/provider selections so we can send your beta invite and early-bird perk. Every waitlist email includes a one-click link to leave and remove your entry.",
        },
        {
          title: "Website Analytics",
          body: "In production, this marketing website uses Google Analytics to measure aggregated page traffic, region, and device distribution without advertising or cross-site remarketing. This analytics script runs only on the website and is never bundled inside the Halo macOS application.",
        },
        {
          title: "Contact & Data Deletion",
          body: "Halo is operated by Zesto, LLC. To view, update, or permanently delete any waitlist or support record associated with your email address, email mail@evanlong.me and we will process your request promptly.",
        },
      ]
    : [
        {
          title: "桌面画面、语音与本机隐私",
          body: "Halo 原生运行于你的 Mac 本机。你的模型 API Key、历史任务轨迹、可选下载的本地语音模型（Qwen3-ASR / Qwen3-TTS）以及桌面状态均仅保存在你的电脑本地，绝不经过 Zesto, LLC 中转服务器，也不会在后台私自上传屏幕画面或录音内容。",
        },
        {
          title: "自带密钥（BYOK）直连机制",
          body: "执行任务时，Halo 仅会将完成当前指令所需的上下文从你的 Mac 直接发往你自行配置的官方或本地模型接口。你所选第三方模型服务商的数据处理方式适用该服务商各自的隐私政策。",
        },
        {
          title: "极简必要候补信息",
          body: "在 halo.evanlong.me 登记候补时，我们仅保留完成验证与发邀请所需的最低限度信息：你的邮箱地址、候补排位、语言偏好及可选填的使用场景/模型偏好。每封候补确认邮件底部均附有一键退出链接。",
        },
        {
          title: "官网访问统计",
          body: "本宣传网站在生产环境使用 Google Analytics 统计页面访问、地域与设备分布等聚合流量指标，不开启广告或跨站再营销功能；该统计仅作用于网站页面，不会进入 Halo macOS 桌面应用本体。",
        },
        {
          title: "联系我们与数据删除",
          body: "Halo 由 Zesto, LLC 运营。如需查询、导出或彻底删除与你的邮箱关联的候补或支持记录，请发送邮件至 mail@evanlong.me 说明对应邮箱即可及时处理。",
        },
      ];

  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-clip text-ink">
      <header className="relative z-20 mx-auto flex w-full max-w-[920px] items-center justify-between px-4 pt-6 sm:px-8">
        <Link
          href={localePath(locale)}
          className="inline-flex items-center gap-2 rounded-full bg-white/80 px-3.5 py-1.5 text-[14px] font-semibold text-ink shadow-sm ring-1 ring-ink/[0.08] backdrop-blur-xl transition-opacity hover:opacity-85 dark:bg-[#111926]/82 dark:ring-white/[0.12]"
        >
          <HaloPointerMark className="h-4.5 w-4.5 text-ink" />
          <span>Halo</span>
        </Link>

        <div className="flex items-center gap-3">
          <LocaleSwitcher tone="light" />
          <Link
            href={localePath(locale)}
            className="text-[13.5px] font-medium text-ink-secondary transition-colors hover:text-ink"
          >
            {isEn ? "← Back home" : "← 返回首页"}
          </Link>
        </div>
      </header>

      <div className="pointer-events-none relative -mt-16 h-44 w-full overflow-hidden">
        <SkyBackdrop
          src="/visuals/meadow-horizon-closing.webp"
          objectPosition="bottom"
          driftVariant="b"
          parallax={8}
        />
        <div
          aria-hidden="true"
          className="halo-meadow-feather-closing absolute inset-0"
        />
      </div>

      <main className="relative z-10 mx-auto w-full max-w-[780px] flex-1 px-4 pb-24 sm:px-8">
        <p className="font-mono text-[12.5px] text-[#1f7a5c] dark:text-[#34d399]">
          {isEn ? "Updated · 2026-12-16" : "更新日期 · 2026-12-16"}
        </p>
        <h1 className="halo-display-ink mt-2 text-[clamp(2rem,4vw,2.75rem)] leading-[1.12] font-bold tracking-[-0.04em]">
          {isEn ? "Privacy Policy" : "隐私政策"}
        </h1>
        <p className="mt-3 text-[16px] leading-[1.7] text-ink-secondary">
          {isEn
            ? "Minimal data collected; your screen, voice, and keys stay on your Mac."
            : "不收集多余数据，桌面画面、语音与模型密钥始终留在本机。"}
        </p>

        <div className="halo-studio-surface mt-10 divide-y divide-ink/[0.08] rounded-[24px] p-6 sm:p-10">
          {sections.map((section) => (
            <section key={section.title} className="py-6 first:pt-0 last:pb-0">
              <h2 className="text-[16.5px] font-semibold tracking-[-0.015em] text-ink">
                {section.title}
              </h2>
              <p className="mt-2.5 text-[15px] leading-[1.78] text-ink-secondary">
                {section.body}
              </p>
            </section>
          ))}
        </div>
      </main>

      <SiteFooter locale={locale} />
    </div>
  );
}
