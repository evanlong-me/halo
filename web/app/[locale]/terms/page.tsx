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
    title: isEn ? "Terms" : "条款",
    description: isEn
      ? "MIT License terms and usage guidelines for Halo."
      : "Halo 的 MIT 开源许可与使用说明。",
    alternates: {
      canonical: `${SITE_URL}${localePath(locale, "terms")}`,
      languages: hreflangLanguages("terms"),
    },
  };
}

export default async function TermsPage({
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
          title: "MIT License",
          body: "Halo is open-source software released under the MIT License. You are free to use, copy, modify, merge, publish, distribute, and build it from https://github.com/evanlong-me/halo.",
        },
        {
          title: "Third-Party AI Models & Keys",
          body: "Halo connects directly from your Mac to model providers you configure using your own API keys or subscriptions (such as OpenAI, Anthropic, Google Gemini, Qwen, DeepSeek, or local endpoints). Charges, rate limits, and outputs are governed by each provider's own terms.",
        },
        {
          title: "User Control & Safety",
          body: "Halo can automate mouse clicks, keyboard typing, and cross-app workflows. You remain responsible for reviewing sensitive actions such as payments, account changes, or deletions. Press Esc anytime to stop.",
        },
        {
          title: "Warranty Disclaimer",
          body: "The software is provided “as is”, without warranty of any kind, express or implied. In no event shall the authors or copyright holders be liable for any claim, damages, or other liability arising from its use.",
        },
      ]
    : [
        {
          title: "MIT 开源许可",
          body: "Halo 依据 MIT 协议在 https://github.com/evanlong-me/halo 开源。你可以自由使用、复制、修改、分发或本地构建。",
        },
        {
          title: "自带密钥与第三方模型",
          body: "Halo 由你的 Mac 直连你自行配置的模型服务或订阅（包括 OpenAI、Claude、Gemini、千问、DeepSeek 或本地接口）。接口计费、限额与输出内容受各服务商条款约束。",
        },
        {
          title: "操作安全与控制权",
          body: "Halo 可协助执行点击、输入与跨应用操作。对于支付、账号变更或删除等敏感操作，请始终自行确认；随时按下 Esc 即可停止。",
        },
        {
          title: "免责声明",
          body: "本软件按「现状」提供，不附带任何明示或默示保证。在适用法律允许的最大范围内，作者及版权持有人不对使用本软件产生的任何损害承担责任。",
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
          driftVariant="a"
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
          {isEn ? "Terms" : "条款"}
        </h1>
        <p className="mt-3 text-[16px] leading-[1.7] text-ink-secondary">
          {isEn
            ? "MIT License terms and usage notes for Halo."
            : "Halo 的 MIT 开源许可与使用说明。"}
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
