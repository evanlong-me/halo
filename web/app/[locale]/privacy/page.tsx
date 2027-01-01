import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { hasLocale, hreflangLanguages, LOCALES, localePath, SITE_URL } from "@/lib/i18n";
import { ChevronLeftIcon, HaloPointerMark } from "../../components/icons";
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
    title: isEn ? "Privacy" : "隐私",
    description: isEn
      ? "Local-first macOS privacy: your screen, voice, logs, and keys stay on your Mac."
      : "本地优先：屏幕、语音、日志与密钥全部留在你的 Mac。",
    alternates: {
      canonical: `${SITE_URL}${localePath(locale, "privacy")}`,
      languages: hreflangLanguages("privacy"),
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
          title: "Local-First Desktop Data",
          body: "Halo runs natively on your Mac. Your API keys, memory, local notes, task history, optional offline voice models, and diagnostic logs stay strictly on your device. Halo does not upload your screen, audio, or logs to any cloud server.",
        },
        {
          title: "Direct Model Connections",
          body: "When you run a task, Halo sends only the context needed for that request directly from your Mac to the model provider you configured. Data handling by that provider is governed by its own privacy policy.",
        },
        {
          title: "Website Analytics",
          body: "In production, this website uses Google Analytics to measure aggregated page views, region, and device distribution without advertising or remarketing. It runs only on this site and is never part of the macOS app.",
        },
        {
          title: "Contact",
          body: "For questions or bug reports, open an issue on https://github.com/evanlong-me/halo/issues or email mail@evanlong.me.",
        },
      ]
    : [
        {
          title: "本地优先与本机数据",
          body: "Halo 原生运行于你的 Mac。模型密钥、记忆、本地知识库、历史步骤、可选离线语音包以及诊断日志均仅保存在本机，不会上传屏幕画面、录音或日志至任何云端服务器。",
        },
        {
          title: "直连模型接口",
          body: "执行任务时，Halo 仅将当前指令所需的上下文从你的 Mac 直接发往你自行配置的模型接口。数据处理方式适用对应服务商的隐私政策。",
        },
        {
          title: "官网访问统计",
          body: "本网站在生产环境使用 Google Analytics 统计页面访问、地域与设备分布等聚合指标，不开启广告或再营销；该统计仅作用于网站页面，不包含在 macOS 应用内。",
        },
        {
          title: "联系与反馈",
          body: "如有疑问或遇到问题，欢迎前往 https://github.com/evanlong-me/halo/issues 提交 Issue，或发送邮件至 mail@evanlong.me。",
        },
      ];

  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-clip text-ink">
      <header className="relative z-20 mx-auto flex w-full max-w-[780px] items-center justify-between px-4 pt-7 sm:px-8">
        <Link
          href={localePath(locale)}
          className="inline-flex items-center gap-2 text-[15px] font-semibold tracking-[-0.025em] text-ink transition-opacity hover:opacity-75"
        >
          <HaloPointerMark className="h-5 w-5 text-ink" />
          <span>Halo</span>
        </Link>

        <div className="flex items-center gap-3">
          <LocaleSwitcher tone="light" />
          <Link
            href={localePath(locale)}
            className="inline-flex items-center gap-1 text-[13.5px] font-medium text-ink-secondary transition-colors hover:text-ink"
          >
            <ChevronLeftIcon className="h-3.5 w-3.5" />
            <span>{isEn ? "Back home" : "返回首页"}</span>
          </Link>
        </div>
      </header>

      <div className="pointer-events-none relative -mt-16 h-44 w-full overflow-hidden">
        <SkyBackdrop
          src="/visuals/meadow-horizon-closing-v5.webp"
          srcSet="/visuals/meadow-horizon-closing-v5-m.webp 1200w, /visuals/meadow-horizon-closing-v5.webp 2400w"
          avifSrcSet="/visuals/meadow-horizon-closing-v5-m.avif 1200w, /visuals/meadow-horizon-closing-v5.avif 2400w"
          hdrSrc="/visuals/meadow-horizon-closing-v5-hdr.jpg"
          hdrSrcSet="/visuals/meadow-horizon-closing-v5-m-hdr.jpg 1200w, /visuals/meadow-horizon-closing-v5-hdr.jpg 2400w"
          sizes="100vw"
          placeholderTone="meadow"
          objectPosition="bottom"
          driftVariant="b"
          parallax={8}
          edgeFade="bottom"
        />
        <div
          aria-hidden="true"
          className="halo-meadow-feather-closing absolute inset-0"
        />
      </div>

      <main className="relative z-10 mx-auto w-full max-w-[780px] flex-1 px-4 pb-24 sm:px-8">
        <p className="font-mono text-[12.5px] text-[#236c4e]">
          {isEn ? "Updated · 2026-12-26" : "更新日期 · 2026-12-26"}
        </p>
        <h1 className="halo-display-ink mt-2 text-[clamp(2rem,4vw,2.75rem)] leading-[1.12] font-bold tracking-[-0.04em]">
          {isEn ? "Privacy" : "隐私"}
        </h1>
        <p className="mt-3 text-[16px] leading-[1.7] text-ink-secondary">
          {isEn
            ? "Your screen, voice, logs, and keys stay on your Mac."
            : "屏幕、语音、日志与密钥始终留在本机。"}
        </p>

        <div className="mt-12 space-y-9">
          {sections.map((section) => (
            <section key={section.title}>
              <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-ink">
                {section.title}
              </h2>
              <p className="mt-2 text-[15.5px] leading-[1.8] text-ink-secondary">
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
