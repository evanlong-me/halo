import { notFound } from "next/navigation";
import { getDictionary } from "@/lib/dictionaries";
import { hasLocale } from "@/lib/i18n";
import { BentoSection } from "../components/bento-section";
import { GitClonePill } from "../components/git-clone-pill";
import { GitHubIcon } from "../components/icons";
import { HaloJsonLd } from "../components/json-ld";
import { LocalFirstSection } from "../components/local-first-section";
import { ModesStage } from "../components/modes-stage";
import { ModelsSection } from "../components/models-section";
import { ShowcaseSection } from "../components/showcase-section";
import { SiteFooter } from "../components/site-footer";
import { SiteHeader } from "../components/site-header";
import { SkyBackdrop } from "../components/sky-backdrop";

const GITHUB_REPO_URL = "https://github.com/evanlong-me/halo";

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
    <div className="relative min-h-dvh overflow-x-clip text-ink">
      <link
        rel="preload"
        as="image"
        media="(dynamic-range: high)"
        imageSrcSet="/visuals/hero-sky-meadow-v5-m-hdr.jpg 1200w, /visuals/hero-sky-meadow-v5-hdr.jpg 2400w"
        imageSizes="100vw"
        fetchPriority="high"
      />
      <link
        rel="preload"
        as="image"
        media="(dynamic-range: standard)"
        type="image/avif"
        imageSrcSet="/visuals/hero-sky-meadow-v5-m.avif 1200w, /visuals/hero-sky-meadow-v5.avif 2400w"
        imageSizes="100vw"
        fetchPriority="high"
      />
      <HaloJsonLd locale={locale} />
      <SiteHeader />

      <main className="relative z-10">
        {/* ================= HERO ================= */}
        <section className="relative flex min-h-dvh w-full flex-col justify-between overflow-hidden">
          <SkyBackdrop
            src="/visuals/hero-sky-meadow-v5.webp"
            srcSet="/visuals/hero-sky-meadow-v5-m.webp 1200w, /visuals/hero-sky-meadow-v5.webp 2400w"
            avifSrcSet="/visuals/hero-sky-meadow-v5-m.avif 1200w, /visuals/hero-sky-meadow-v5.avif 2400w"
            hdrSrc="/visuals/hero-sky-meadow-v5-hdr.jpg"
            hdrSrcSet="/visuals/hero-sky-meadow-v5-m-hdr.jpg 1200w, /visuals/hero-sky-meadow-v5-hdr.jpg 2400w"
            sizes="100vw"
            placeholderTone="hero"
            objectPosition="bottom"
            driftVariant="a"
            parallax={20}
            edgeFade="none"
            priority
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, rgba(10,36,80,0.22) 0%, rgba(12,42,88,0.02) 34%, rgba(10,28,18,0.16) 56%, rgba(10,28,18,0.46) 70%, rgba(10,28,18,0.52) 78%, rgba(10,28,18,0.18) 85%, rgba(10,28,18,0) 90%, rgba(10,28,18,0) 100%)",
            }}
          />
          <div
            aria-hidden="true"
            className="halo-edge-feather-bottom pointer-events-none absolute inset-x-0 bottom-0 h-[28%]"
          />

          <div className="relative z-10 mx-auto w-full max-w-[1160px] px-4 pt-24 sm:px-8 sm:pt-32 lg:pt-36">
            <h1 className="halo-sky-headline max-w-[11.5ch] text-balance text-[clamp(2.35rem,6vw,5.15rem)] leading-[1.04] font-bold tracking-[-0.045em]">
              {dict.hero.headline}
            </h1>
          </div>

          <div className="relative z-10 mx-auto w-full max-w-[1160px] px-4 pt-10 pb-24 sm:px-8 sm:pt-12 sm:pb-32">
            <div className="grid grid-cols-1 items-end gap-6 lg:grid-cols-12 lg:gap-10">
              <div className="min-w-0 lg:col-span-6">
                <p className="max-w-[44ch] text-[15.5px] leading-[1.7] text-white/95 sm:text-[16px]">
                  {dict.hero.subheadline}
                </p>
                <p className="mt-4 inline-flex items-center gap-2 font-mono text-[13px] text-white/90">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#34d399] shadow-[0_0_8px_rgba(52,211,153,0.65)]"
                  />
                  <span>{dict.hero.meta}</span>
                </p>
              </div>

              <div className="min-w-0 lg:col-span-6 lg:flex lg:flex-col lg:items-end">
                <div className="flex w-full flex-col items-start gap-3 lg:items-end">
                  <a
                    href={GITHUB_REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-12 items-center justify-center gap-2.5 rounded-full bg-white px-7 text-[15px] font-semibold text-[#161b18] shadow-[0_18px_40px_-14px_rgba(12,32,26,0.4)] transition-colors duration-150 hover:bg-white/92"
                  >
                    <GitHubIcon className="h-[18px] w-[18px]" />
                    <span>{dict.hero.githubCta}</span>
                    <span aria-hidden="true">→</span>
                  </a>
                  <GitClonePill tone="sky" />
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================= DUAL-MODE INTERACTIVE STAGE ================= */}
        <ModesStage />

        {/* ================= REAL DESKTOP SHOWCASE ================= */}
        <ShowcaseSection />

        {/* ================= NATIVE ARCHITECTURE BENTO ================= */}
        <BentoSection locale={locale} />

        {/* ================= LOCAL-FIRST WORKSPACE & ECOSYSTEM ================= */}
        <LocalFirstSection />

        {/* ================= MODEL CONNECTIONS ================= */}
        <ModelsSection />

        {/* ================= CLOSING ================= */}
        <section
          id="closing"
          data-halo-waypoint="closing"
          className="relative flex min-h-[440px] w-full scroll-mt-24 items-center overflow-hidden sm:min-h-[520px]"
        >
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
            parallax={16}
            edgeFade="both"
          />
          <div
            aria-hidden="true"
            className="halo-meadow-feather-closing pointer-events-none absolute inset-0"
          />

          <div className="relative z-10 mx-auto w-full max-w-[700px] px-4 py-20 text-center sm:px-8 sm:py-28">
            <h2
              data-halo-anchor="closing"
              data-halo-anchor-align="right-top"
              data-halo-whisper-zh="MIT"
              data-halo-whisper-en="MIT"
              className="halo-display-ink inline-block text-[clamp(2rem,4vw,3rem)] leading-[1.1] font-bold tracking-[-0.04em]"
            >
              {dict.closingSection.heading}
            </h2>
            <p className="mx-auto mt-3.5 max-w-[30rem] text-balance text-[16px] leading-[1.7] text-ink/82">
              {dict.closingSection.body}
            </p>
            <div
              data-halo-frame="closing-oss"
              data-halo-auto-frame="true"
              data-halo-frame-pad="16"
              data-halo-frame-radius="24"
              data-halo-frame-label-zh="开源仓库"
              data-halo-frame-label-en="Open source"
              className="mt-8 inline-flex max-w-full flex-col items-center gap-3"
            >
              <a
                href={GITHUB_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-12 items-center justify-center gap-2.5 rounded-full bg-[#1b2a23] px-8 text-[15px] font-semibold text-[#fcfbf8] shadow-[0_16px_36px_-14px_rgba(12,32,26,0.35)] transition-colors duration-150 hover:bg-[#263a31]"
              >
                <GitHubIcon className="h-[18px] w-[18px]" />
                <span>{dict.hero.githubCta}</span>
                <span aria-hidden="true">→</span>
              </a>
              <GitClonePill tone="light" />
            </div>
          </div>
        </section>
      </main>

      <SiteFooter locale={locale} />
    </div>
  );
}
