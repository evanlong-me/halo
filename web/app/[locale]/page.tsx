import { notFound } from "next/navigation";
import { getDictionary } from "@/lib/dictionaries";
import { hasLocale } from "@/lib/i18n";
import { AmbientBackdrop } from "../components/ambient-backdrop";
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
        {/* ================= ACT I: FULL-BLEED 100dvh CINEMATIC HERO ================= */}
        <section className="relative flex min-h-dvh w-full flex-col justify-between overflow-hidden">
          <AmbientBackdrop
            src="/visuals/hero-horizon.webp"
            opacityClass="opacity-95"
            driftVariant="a"
            parallax={22}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, rgba(6,7,11,0.56) 0%, rgba(6,7,11,0.12) 34%, rgba(6,7,11,0.18) 62%, rgba(6,7,11,0.92) 96%, #06070b 100%)",
            }}
          />

          {/* Upper Asymmetric Editorial Headline */}
          <div className="relative z-10 mx-auto w-full max-w-[1220px] px-4 pt-28 sm:px-8 sm:pt-32 lg:pt-36">
            <h1 className="halo-display-gradient max-w-[15ch] text-balance text-[clamp(2.65rem,6.4vw,5.4rem)] leading-[1.03] font-bold tracking-[-0.045em]">
              {dict.hero.headline}
            </h1>
          </div>

          {/* Lower Horizon Bar: Left Manifesto + 100-Spot Bar | Right Waitlist Input */}
          <div className="relative z-10 mx-auto w-full max-w-[1220px] px-4 pt-12 pb-12 sm:px-8 sm:pb-16">
            <div className="grid grid-cols-1 items-end gap-8 border-t border-white/[0.08] pt-7 lg:grid-cols-12 lg:gap-10">
              <div className="lg:col-span-6">
                <p className="max-w-[46ch] text-[16px] leading-[1.7] text-ink/88">
                  {dict.hero.subheadline}
                </p>
                <HeroCountLine align="left" />
              </div>

              <div className="lg:col-span-6 lg:flex lg:flex-col lg:items-end">
                <div className="w-full max-w-[520px]">
                  <WaitlistBar inputId="waitlist-email-hero" />
                  <p className="mt-2.5 text-left font-mono text-[13px] text-ink-secondary/75 lg:text-right">
                    {isEn
                      ? "Ctrl+Space to summon · Esc to stop · macOS 14+"
                      : "Ctrl+Space 呼出 · Esc 停止 · macOS 14+"}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================= ACT II: MACOS DESKTOP & INTERACTIVE HALO PREVIEW ================= */}
        <section className="mx-auto max-w-[1260px] px-4 py-20 sm:px-8 sm:py-28">
          <HeroCommandStage />
        </section>

        {/* ================= ACT III: DUAL-MODE INTERACTIVE STUDIO ================= */}
        <ModesStage />

        {/* ================= ACT IV: EVERYDAY EXPERIENCE & MATERIALITY ================= */}
        <BentoSection locale={locale} />

        {/* ================= ACT V: MODEL CONNECTIONS ================= */}
        <ModelsSection />

        {/* ================= ACT VI: FULL-BLEED CLOSING HORIZON ================= */}
        <section
          data-halo-waypoint="closing"
          className="relative flex min-h-[600px] w-full items-center overflow-hidden border-t border-white/[0.05]"
        >
          <AmbientBackdrop
            src="/visuals/closing-eclipse.webp"
            opacityClass="opacity-85"
            driftVariant="b"
            parallax={18}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, #06070b 0%, rgba(6,7,11,0.4) 28%, rgba(6,7,11,0.5) 72%, #05060a 100%)",
            }}
          />

          <div className="relative z-10 mx-auto w-full max-w-[740px] px-4 py-24 text-center sm:px-8 sm:py-32">
            <h2 className="halo-display-gradient text-[clamp(2rem,4.2vw,3.15rem)] leading-[1.08] font-bold tracking-[-0.04em]">
              {dict.closingSection.heading}
            </h2>
            <p className="mx-auto mt-4 max-w-[48ch] text-[16px] leading-[1.7] text-ink/85">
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
