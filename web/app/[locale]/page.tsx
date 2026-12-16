import { notFound } from "next/navigation";
import { getDictionary } from "@/lib/dictionaries";
import { hasLocale } from "@/lib/i18n";
import { BentoSection } from "../components/bento-section";
import { HeroCountLine } from "../components/hero-count";
import { HaloJsonLd } from "../components/json-ld";
import { ModesStage } from "../components/modes-stage";
import { ModelsSection } from "../components/models-section";
import { ScenariosSection } from "../components/scenarios-section";
import { SiteFooter } from "../components/site-footer";
import { SiteHeader } from "../components/site-header";
import { SkyBackdrop } from "../components/sky-backdrop";
import { WaitlistBar } from "../components/waitlist-bar";

export const revalidate = 60;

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
        {/* ================= ACT I: FULL-BLEED SUNLIT SKY & WILDFLOWER HERO ================= */}
        <section className="relative flex min-h-dvh w-full flex-col justify-between overflow-hidden">
          <SkyBackdrop
            src="/visuals/hero-sky-meadow.webp"
            objectPosition="bottom"
            driftVariant="a"
            parallax={20}
            priority
          />
          {/* Whisper-light sky clarity veil + soft natural meadow shadow along bottom edge for crisp contrast */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, rgba(20,56,108,0.22) 0%, rgba(20,56,108,0.04) 32%, rgba(20,38,30,0.04) 64%, rgba(16,30,24,0.52) 100%)",
            }}
          />

          {/* Upper Asymmetric Editorial Headline floating in open azure sky */}
          <div className="relative z-10 mx-auto w-full max-w-[1160px] px-4 pt-24 sm:px-8 sm:pt-32 lg:pt-36">
            <h1 className="halo-sky-headline max-w-[15ch] text-balance text-[clamp(2.35rem,6.2vw,5.25rem)] leading-[1.06] font-bold tracking-[-0.045em]">
              {dict.hero.headline}
            </h1>
          </div>

          {/* Lower Horizon Bar over sunlit wildflowers — no hard top divider line */}
          <div className="relative z-10 mx-auto w-full max-w-[1160px] px-4 pt-10 pb-16 sm:px-8 sm:pt-12 sm:pb-24">
            <div className="grid grid-cols-1 items-end gap-6 lg:grid-cols-12 lg:gap-10">
              <div className="min-w-0 lg:col-span-6">
                <p className="max-w-[44ch] text-[15.5px] leading-[1.7] text-white/95 drop-shadow-[0_1px_12px_rgba(10,24,20,0.35)] sm:text-[16px]">
                  {dict.hero.subheadline}
                </p>
                <HeroCountLine align="left" tone="sky" />
              </div>

              <div className="min-w-0 lg:col-span-6 lg:flex lg:flex-col lg:items-end">
                <div className="w-full min-w-0 sm:max-w-[520px]">
                  <WaitlistBar inputId="waitlist-email-hero" tone="sky" />
                  <p className="mt-2.5 text-left font-mono text-[12.5px] text-white/88 drop-shadow-[0_1px_10px_rgba(10,24,20,0.35)] sm:text-[13px] lg:text-right">
                    {isEn
                      ? "Right Option to speak · Ctrl+Space · Esc to stop"
                      : "右 Option 说话 · Ctrl+Space 呼出 · Esc 停止"}
                  </p>
                </div>
              </div>
            </div>
          </div>
          {/* Soft sunlit meadow-to-cotton dissolve at the very bottom edge */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-0 bottom-0 left-0 z-10 h-16"
            style={{
              background:
                "linear-gradient(180deg, rgba(250,250,247,0) 0%, rgba(250,250,247,0.72) 72%, rgb(250,250,247) 100%)",
            }}
          />
        </section>

        {/* ================= ACT II: EVERYDAY SCENARIOS OVER SUNLIT SKY ================= */}
        <ScenariosSection />

        {/* ================= ACT III: DUAL-MODE INTERACTIVE STUDIO ================= */}
        <ModesStage />

        {/* ================= ACT IV: SUNLIT MEADOW & EVERYDAY EXPERIENCE ================= */}
        <BentoSection locale={locale} />

        {/* ================= ACT V: MODEL CONNECTIONS ================= */}
        <ModelsSection />

        {/* ================= ACT VI: SUNLIT WILDFLOWER CLOSING HORIZON ================= */}
        <section
          id="closing"
          data-halo-waypoint="closing"
          className="relative flex min-h-[480px] w-full scroll-mt-24 items-center overflow-hidden sm:min-h-[600px]"
        >
          <SkyBackdrop
            src="/visuals/meadow-horizon-closing.webp"
            objectPosition="bottom"
            driftVariant="b"
            parallax={16}
          />
          <div
            aria-hidden="true"
            className="halo-meadow-feather-closing pointer-events-none absolute inset-0"
          />

          <div className="relative z-10 mx-auto w-full max-w-[700px] px-4 py-24 text-center sm:px-8 sm:py-32">
            <h2
              data-halo-anchor="closing"
              data-halo-anchor-align="right-top"
              data-halo-whisper-zh="预约优先内测，赠 50% 通用折扣券"
              data-halo-whisper-en="Priority beta · 50% universal voucher"
              className="halo-display-ink inline-block text-[clamp(2rem,4vw,3rem)] leading-[1.1] font-bold tracking-[-0.04em]"
            >
              {dict.closingSection.heading}
            </h2>
            <p className="mx-auto mt-4 max-w-[34rem] text-balance text-[16px] leading-[1.7] text-ink/85">
              {dict.closingSection.body}
            </p>
            <div
              data-halo-frame="closing-waitlist"
              data-halo-auto-frame="true"
              data-halo-frame-pad="14"
              data-halo-frame-radius="22"
              data-halo-frame-label-zh="聚焦 · 预约优先内测与 50% 通用折扣券"
              data-halo-frame-label-en="Focus · Priority beta & 50% universal voucher"
              className="mt-8"
            >
              <WaitlistBar inputId="waitlist-email-bottom" compact tone="light" />
              <HeroCountLine align="center" tone="light" />
            </div>
          </div>
          {/* Soft sunlit meadow-to-cotton dissolve at the very bottom edge */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-0 bottom-0 left-0 z-10 h-16"
            style={{
              background:
                "linear-gradient(180deg, rgba(250,250,247,0) 0%, rgba(250,250,247,0.72) 72%, rgb(250,250,247) 100%)",
            }}
          />
        </section>
      </main>

      <SiteFooter locale={locale} />
    </div>
  );
}
