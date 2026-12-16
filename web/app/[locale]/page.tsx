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
  const isEn = locale === "en";

  return (
    <div className="relative min-h-dvh overflow-x-clip text-ink">
      <HaloJsonLd locale={locale} />
      <SiteHeader />

      <main className="relative z-10">
        {/* ================= ACT I: MINIMALIST MONOCHROME HALO HERO ================= */}
        <section className="relative flex min-h-dvh w-full flex-col justify-between overflow-hidden">
          {/* Upper Asymmetric Editorial Headline floating over the live optical Halo ring */}
          <div className="relative z-10 mx-auto w-full max-w-[1160px] px-5 pt-28 sm:px-8 sm:pt-32 lg:pt-36">
            <h1 className="halo-display-gradient max-w-[15ch] text-balance text-[clamp(2.65rem,6.2vw,5.25rem)] leading-[1.04] font-bold tracking-[-0.045em]">
              {dict.hero.headline}
            </h1>
          </div>

          {/* Lower Horizon Bar: Left Manifesto + 100-Spot Bar | Right Waitlist Input */}
          <div className="relative z-10 mx-auto w-full max-w-[1160px] px-5 pt-12 pb-12 sm:px-8 sm:pb-16">
            <div className="grid grid-cols-1 items-end gap-8 border-t border-white/[0.08] pt-7 lg:grid-cols-12 lg:gap-10">
              <div className="lg:col-span-6">
                <p className="max-w-[44ch] text-[16px] leading-[1.7] text-ink/88">
                  {dict.hero.subheadline}
                </p>
                <HeroCountLine align="left" />
              </div>

              <div className="lg:col-span-6 lg:flex lg:flex-col lg:items-end">
                <div className="w-full max-w-[520px]">
                  <WaitlistBar inputId="waitlist-email-hero" />
                  <p className="mt-2.5 text-left font-mono text-[13px] text-ink-secondary/75 lg:text-right">
                    {isEn ? "Ctrl+Space to summon · Esc to stop" : "Ctrl+Space 随时呼出 · Esc 立即停止"}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================= ACT II: MACOS DESKTOP & INTERACTIVE HALO PREVIEW ================= */}
        <section className="mx-auto max-w-[1160px] px-5 py-20 sm:px-8 sm:py-28">
          <HeroCommandStage />
        </section>

        {/* ================= ACT III: DUAL-MODE INTERACTIVE STUDIO ================= */}
        <ModesStage />

        {/* ================= ACT IV: EVERYDAY EXPERIENCE ================= */}
        <BentoSection locale={locale} />

        {/* ================= ACT V: MODEL CONNECTIONS ================= */}
        <ModelsSection />

        {/* ================= ACT VI: SERENE HALO CLOSING HORIZON ================= */}
        <section
          id="closing"
          data-halo-waypoint="closing"
          className="relative flex min-h-[560px] w-full scroll-mt-24 items-center overflow-hidden border-t border-white/[0.05]"
        >
          <div className="relative z-10 mx-auto w-full max-w-[700px] px-5 py-24 text-center sm:px-8 sm:py-32">
            <h2 className="halo-display-gradient text-[clamp(2rem,4vw,3rem)] leading-[1.1] font-bold tracking-[-0.04em]">
              {dict.closingSection.heading}
            </h2>
            <p className="mx-auto mt-4 max-w-[46ch] text-[16px] leading-[1.7] text-ink/82">
              {dict.closingSection.body}
            </p>
            <div className="mt-8">
              <WaitlistBar inputId="waitlist-email-bottom" compact />
              <HeroCountLine align="center" />
            </div>
          </div>
        </section>
      </main>

      <SiteFooter locale={locale} />
    </div>
  );
}
