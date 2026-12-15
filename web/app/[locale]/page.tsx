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
        {/* ================= ACT I: FULL-BLEED 100dvh CINEMATIC HERO ================= */}
        <section className="relative flex min-h-dvh w-full flex-col justify-between overflow-hidden">
          {/* Art-directed curved obsidian glass lens refracting glacial light */}
          <img
            src="/visuals/hero-horizon.webp"
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-95 select-none"
          />
          {/* Subtle top/bottom vignette keeping the luminous lens vivid while guaranteeing crisp contrast */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, rgba(6,7,11,0.58) 0%, rgba(6,7,11,0.12) 34%, rgba(6,7,11,0.18) 62%, rgba(6,7,11,0.92) 96%, #06070b 100%)",
            }}
          />

          {/* Upper Asymmetric Editorial Headline (Scrolltide Synapse-inspired tension) */}
          <div className="relative z-10 mx-auto w-full max-w-[1220px] px-4 pt-28 sm:px-8 sm:pt-32 lg:pt-36">
            <h1 className="halo-display-gradient max-w-[15ch] text-balance text-[clamp(2.65rem,6.6vw,5.6rem)] leading-[1.02] font-bold tracking-[-0.048em]">
              {dict.hero.headline}
            </h1>
          </div>

          {/* Lower Full-Width Horizon Bar: Left Manifesto + 100-Spot Bar | Right Waitlist Input */}
          <div className="relative z-10 mx-auto w-full max-w-[1220px] px-4 pt-12 pb-12 sm:px-8 sm:pb-16">
            <div className="grid grid-cols-1 items-end gap-8 border-t border-white/[0.1] pt-7 lg:grid-cols-12 lg:gap-10">
              <div className="lg:col-span-6">
                <p className="max-w-[48ch] text-[16px] leading-[1.68] text-ink/90">
                  {dict.hero.subheadline}
                </p>
                <HeroCountLine align="left" />
              </div>

              <div className="lg:col-span-6 lg:flex lg:flex-col lg:items-end">
                <div className="w-full max-w-[520px]">
                  <WaitlistBar inputId="waitlist-email-hero" />
                  <p className="mt-2.5 text-left font-mono text-[13px] text-ink-secondary/80 lg:text-right">
                    {isEn
                      ? "Ctrl+Space to summon · Esc to stop · macOS 14+"
                      : "Ctrl+Space 随时呼出 · Esc 一键急停 · macOS 14+"}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================= ACT II: FULL-BLEED MACOS PRO DISPLAY & 1:1 HALO HUD ================= */}
        <section className="mx-auto max-w-[1280px] px-4 py-16 sm:px-8 sm:py-24">
          <HeroCommandStage />
        </section>

        {/* ================= ACT III: DUAL-MODE 120FPS INTERACTIVE STUDIO ================= */}
        <ModesStage />

        {/* ================= ACT IV: FULL-BLEED MATERIALITY SHOWCASE (prism-glass-craft.webp) ================= */}
        <BentoSection locale={locale} />

        {/* ================= ACT V: BYOK FRONTIER MODEL DIRECT-CONNECT STUDIO ================= */}
        <ModelsSection />

        {/* ================= ACT VI: FULL-BLEED MONOLITH ECLIPSE CLOSING HORIZON ================= */}
        <section
          data-halo-waypoint="closing"
          className="relative flex min-h-[640px] w-full items-center overflow-hidden border-t border-white/[0.06]"
        >
          <img
            src="/visuals/closing-eclipse.webp"
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-85 select-none"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, #06070b 0%, rgba(6,7,11,0.42) 28%, rgba(6,7,11,0.52) 72%, #05060a 100%)",
            }}
          />

          <div className="relative z-10 mx-auto w-full max-w-[760px] px-4 py-24 text-center sm:px-8 sm:py-32">
            <h2 className="halo-display-gradient text-[clamp(2rem,4.2vw,3.25rem)] leading-[1.08] font-bold tracking-[-0.04em]">
              {dict.closingSection.heading}
            </h2>
            <p className="mx-auto mt-4 max-w-[52ch] text-[16px] leading-[1.68] text-ink/85">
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
