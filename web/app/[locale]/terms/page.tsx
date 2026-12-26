import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { hasLocale, hreflangLanguages, LOCALES, localePath, SITE_URL } from "@/lib/i18n";
import { ChevronLeftIcon, HaloPointerMark } from "../../components/halo-logo";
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
    title: isEn ? "Terms of Service" : "服务条款",
    description: isEn
      ? "Clear, concise terms for Halo open-source license, direct model connections, and usage."
      : "清晰、简洁的 Halo MIT 开源许可、自带密钥与使用约定。",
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
          title: "Open Source (MIT License)",
          body: "Halo is now open-source software released under the MIT License at https://github.com/evanlong-me/halo. The closed beta waitlist, device lock, and promotional vouchers have been discontinued; all previously issued 50% Stripe vouchers have been voided.",
        },
        {
          title: "Your Own API Keys & Third-Party AI Models",
          body: "Halo connects directly from your Mac to model providers you configure using your own API keys (such as OpenAI, Anthropic, Google Gemini, Qwen, DeepSeek, or local endpoints). Usage charges, rate limits, and model outputs from third-party providers are governed by your agreement with each respective provider.",
        },
        {
          title: "User Control & Safety",
          body: "Because Halo can automate mouse clicks, keyboard typing, and system workflows on your behalf, you remain responsible for reviewing sensitive actions such as payments, account modifications, or irreversible deletions. Pressing Esc stops Halo immediately, and you can also enable pause-on-mouse-move in Settings.",
        },
        {
          title: "Disclaimer",
          body: "Halo is provided “as is” under the MIT License without warranty of any kind, express or implied. In no event shall the authors or copyright holders (Evan Long / Zesto, LLC) be liable for any claim, damages, or other liability arising from the use of the software.",
        },
      ]
    : [
        {
          title: "MIT 开源许可",
          body: "Halo 现已以 MIT 协议在 GitHub 公开源码（https://github.com/evanlong-me/halo）。原内测候补、单机设备绑定与商业推广券已停止运营，此前随候补发放的 Stripe 50% 通用折扣券已统一作废。",
        },
        {
          title: "自带密钥与第三方模型",
          body: "Halo 支持由你的 Mac 直连你自行配置 API Key 的模型服务（包括 OpenAI、Claude、Gemini、千问、DeepSeek 或本地模型接口）。第三方模型的接口计费、服务可用性与输出内容受对应服务商条款约束。",
        },
        {
          title: "操作安全与控制权",
          body: "Halo 可按你的指令协助完成鼠标点击、键盘录入及跨应用操作。对于支付结算、账号变更或不可逆删除等敏感操作，请你始终保持确认；操作过程中按下 Esc 即可立即停止，也可在设置中开启「移动鼠标自动暂停」。",
        },
        {
          title: "免责声明",
          body: "Halo 依据 MIT 协议按「现状」提供，不附带任何明示或默示保证。在适用法律允许的最大范围内，作者及版权持有人（Evan Long / Zesto, LLC）不对使用本软件产生的任何直接或间接损害承担责任。",
        },
      ];

  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-clip text-ink">
      {/* Clean open top bar */}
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

      {/* Soft sunlit / moonlit meadow horizon accent */}
      <div className="pointer-events-none relative -mt-16 h-44 w-full overflow-hidden">
        <SkyBackdrop
          src="/visuals/meadow-horizon-closing.webp"
          objectPosition="bottom"
          driftVariant="a"
          parallax={8}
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
          {isEn ? "Terms of Service" : "服务条款"}
        </h1>
        <p className="mt-3 text-[16px] leading-[1.7] text-ink-secondary">
          {isEn
            ? "Clear, concise terms for Halo open-source license and usage."
            : "清晰、简洁的 Halo 开源许可与使用约定。"}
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
