import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { hasLocale, LOCALES, localePath, SITE_URL } from "@/lib/i18n";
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
      ? "Clear, concise terms for Halo waitlist, licensing, direct model connections, and refunds."
      : "清晰、简洁的 Halo 内测候补、授权许可、自带密钥与退款约定。",
    alternates: {
      canonical: `${SITE_URL}${localePath(locale, "terms")}`,
      languages: {
        zh: `${SITE_URL}/zh/terms`,
        en: `${SITE_URL}/en/terms`,
      },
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
          title: "Waitlist, Priority Beta & Early-Bird Voucher",
          body: "Joining the Halo waitlist reserves your queue priority for macOS beta invitations. In addition, the first 100 verified members receive a personal, single-use Stripe discount code for 50% off their first purchase at launch—emailed upon verification and valid with no expiration date. You may leave the waitlist at any time via the unsubscribe link in any waitlist email.",
        },
        {
          title: "Software License",
          body: "Halo is native desktop automation software built for macOS 14 and later. Each license grants you a non-exclusive, non-transferable right to run Halo on your Mac for personal or commercial desktop workflows. You may not resell, redistribute, or reverse-engineer the packaged application without prior permission.",
        },
        {
          title: "Your Own API Keys & Third-Party AI Models",
          body: "Halo connects directly from your Mac to model providers you configure using your own API keys (such as OpenAI, Anthropic, Google Gemini, Qwen, DeepSeek, or local endpoints). Usage charges, rate limits, and model outputs from third-party providers are governed by your agreement with each respective provider.",
        },
        {
          title: "User Control & Safety",
          body: "Because Halo can automate mouse clicks, keyboard typing, and system workflows on your behalf, you remain responsible for reviewing sensitive actions such as payments, account modifications, or irreversible deletions. Moving your mouse or pressing Esc pauses Halo immediately.",
        },
        {
          title: "Refund Policy",
          body: "Once paid licenses become available, if Halo does not work as expected on a supported Mac within 14 days of purchase, contact us via mail@evanlong.me with your checkout email or order reference for a full refund.",
        },
        {
          title: "Operator & Disclaimer",
          body: "Halo is operated by Zesto, LLC. To the fullest extent permitted by applicable law, the software and preview builds are provided “as is” without warranties of any kind, and Zesto, LLC shall not be liable for any indirect, incidental, or consequential damages.",
        },
      ]
    : [
        {
          title: "优先内测候补与早鸟折扣券",
          body: "加入 Halo 候补名单后，我们将按候补顺序优先为你发放 macOS 内测资格。同时，前 100 位完成邮箱验证的用户在加入后将随确认邮件获赠一张一次性有效、永不过期的 Stripe 50% 专属折扣码，可用于正式版首次购买。你可以随时通过任意候补邮件底部的「退出候补」链接取消登记。",
        },
        {
          title: "软件授权许可",
          body: "Halo 是专为 macOS 14 及以上系统打造的桌面操控助手。获得授权后，你享有在个人或商业桌面环境中运行 Halo 的非独占、不可转让许可。未经许可，不得转售、再分发或对软件本体进行逆向工程。",
        },
        {
          title: "自带密钥与第三方模型",
          body: "Halo 支持由你的 Mac 直连你自行配置 API Key 的模型服务（包括 OpenAI、Claude、Gemini、千问、DeepSeek 或本地模型接口）。第三方模型的接口计费、服务可用性与输出内容受对应服务商条款约束。",
        },
        {
          title: "操作安全与控制权",
          body: "Halo 可按你的指令协助完成鼠标点击、键盘录入及跨应用操作。对于支付结算、账号变更或不可逆删除等敏感操作，请你始终保持确认；操作过程中随时轻动鼠标或按下 Esc 即可立即暂停。",
        },
        {
          title: "退款政策",
          body: "正式版开放购买后，若购买 14 天内应用在受支持的 Mac 上无法正常运行或体验未达预期，请发送邮件至 mail@evanlong.me 并附上付款邮箱或订单信息，我们将为你办理全额退款。",
        },
        {
          title: "运营主体与免责声明",
          body: "Halo 由 Zesto, LLC 运营。在适用法律允许的最大范围内，软件及内测版本按「现状」提供，不附带任何明示或默示保证，运营方不承担任何附带或间接损害责任。",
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
          {isEn ? "Updated · 2026-12-16" : "更新日期 · 2026-12-16"}
        </p>
        <h1 className="halo-display-ink mt-2 text-[clamp(2rem,4vw,2.75rem)] leading-[1.12] font-bold tracking-[-0.04em]">
          {isEn ? "Terms of Service" : "服务条款"}
        </h1>
        <p className="mt-3 text-[16px] leading-[1.7] text-ink-secondary">
          {isEn
            ? "Clear, concise terms for Halo waitlist, licensing, and usage."
            : "清晰、简洁的 Halo 内测候补、授权许可与使用约定。"}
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
