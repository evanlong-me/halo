import { notFound } from "next/navigation";
import { getDictionary } from "@/lib/dictionaries";
import { hasLocale } from "@/lib/i18n";
import { BentoSection } from "../components/bento-section";
import { HeroCommandStage } from "../components/hero-command-stage";
import { HeroCountLine } from "../components/hero-count";
import { HaloJsonLd } from "../components/json-ld";
import { ModesStage } from "../components/modes-stage";
import { ModelsSection } from "../components/models-section";
import { SiteFooter } from "../components/site-footer";
import { SiteHeader } from "../components/site-header";
import { WaitlistBar } from "../components/waitlist-bar";

export const dynamic = "force-dynamic";

export default async function HomePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!hasLocale(locale)) {
    notFound();
  }

  const dict = getDictionary(locale);

  return (
    <div className="relative min-h-dvh overflow-x-clip bg-canvas text-ink">
      <HaloJsonLd locale={locale} />

      {/* Pure monochrome lunar-white Halo optical atmosphere (zero gridlines, zero Raycast red) */}
      <div className="halo-lunar-aura" aria-hidden="true" />
      <div className="halo-eclipse-arc" aria-hidden="true" />

      <SiteHeader />

      <main className="relative z-10">
        {/* Centered Monumental Hero + Interactive Halo Command Bar Stage */}
        <section className="mx-auto max-w-[1120px] px-4 pt-12 pb-20 sm:px-8 sm:pt-18 sm:pb-28">
          <div className="mx-auto max-w-[920px] text-center">
            <h1 className="halo-display-gradient text-[clamp(2.4rem,5.8vw,4.85rem)] leading-[1.04] font-bold tracking-[-0.045em] text-balance">
              {dict.hero.headline}
            </h1>
            <p className="mx-auto mt-5 max-w-[54ch] text-[16px] leading-[1.65] text-ink-secondary">
              {dict.hero.subheadline}
            </p>
          </div>

          <div className="mt-8 sm:mt-10">
            <WaitlistBar inputId="waitlist-email-hero" />
            <HeroCountLine />
          </div>

          <HeroCommandStage />
        </section>

        {/* Dual-Mode Interactive Stage */}
        <ModesStage />

        {/* Raycast Asymmetric Glass Bento */}
        <BentoSection locale={locale} />

        {/* BYOK Frontier Model Explorer */}
        <ModelsSection />

        {/* Final Horizon Waitlist Stage */}
        <section
          data-halo-waypoint="closing"
          className="relative overflow-hidden border-t border-white/[0.06]"
        >
          <div
            aria-hidden="true"
            className="halo-closing-glow pointer-events-none absolute inset-0"
          />
          <div className="relative z-10 mx-auto max-w-[780px] px-4 py-24 text-center sm:px-8 sm:py-32">
            <h2 className="halo-display-gradient text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
              {dict.closingSection.heading}
            </h2>
            <p className="mx-auto mt-4 max-w-[54ch] text-[16px] leading-[1.68] text-ink-secondary">
              {dict.closingSection.body}
            </p>
            <div className="mt-8">
              <WaitlistBar inputId="waitlist-email-bottom" compact />
              <HeroCountLine />
            </div>
          </div>
        </section>
      </main>

      <SiteFooter locale={locale} />
    </div>
  );
}
