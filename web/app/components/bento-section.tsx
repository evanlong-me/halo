import { getDictionary, type BentoTile } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";
import {
  CpuIcon,
  EyeIcon,
  GlobeIcon,
  PenIcon,
  ShieldIcon,
  SparkleIcon,
} from "./icons";
import { SkyBackdrop } from "./sky-backdrop";

function renderTileIcon(id: BentoTile["id"]) {
  switch (id) {
    case "liveVision":
      return <EyeIcon className="h-4 w-4 text-[#236c4e]" />;
    case "canvasSketch":
      return <PenIcon className="h-4 w-4 text-[#236c4e]" />;
    case "proactive":
      return <SparkleIcon className="h-4 w-4 text-[#236c4e]" />;
    case "routingReplay":
      return <CpuIcon className="h-4 w-4 text-[#236c4e]" />;
    case "connectivity":
      return <GlobeIcon className="h-4 w-4 text-[#236c4e]" />;
    case "privacyVault":
      return <ShieldIcon className="h-4 w-4 text-[#236c4e]" />;
  }
}

function getSpanClass(span: BentoTile["span"]) {
  if (span === "7") return "md:col-span-7";
  if (span === "5") return "md:col-span-5";
  return "md:col-span-6";
}

/**
 * Vivid HDR wildflower meadow section with 6 balanced translucent frosted tiles
 * covering Halo's real native engineering across vision, brushwork, quiet initiative,
 * dual-slot routing & replay, connectivity/sync, and device-bound privacy.
 */
export function BentoSection({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);

  return (
    <section
      id="architecture"
      data-halo-waypoint="architecture"
      className="relative w-full scroll-mt-24 overflow-hidden"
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
        driftVariant="a"
        parallax={16}
        edgeFade="both"
      />
      <div
        aria-hidden="true"
        className="halo-meadow-feather-bento pointer-events-none absolute inset-0"
      />

      <div className="relative z-10 mx-auto max-w-[1160px] px-4 py-20 sm:px-8 sm:py-28 lg:py-32">
        <div className="max-w-[580px]">
          <h2
            data-halo-anchor="architecture"
            data-halo-anchor-align="right-top"
            data-halo-whisper-zh="待命中"
            data-halo-whisper-en="Ready"
            className="halo-display-ink inline-block text-balance text-[length:var(--text-heading)] leading-[1.1] font-semibold tracking-[-0.04em]"
          >
            {dict.bentoSection.heading}
          </h2>
          <p className="mt-4 max-w-[50ch] text-pretty text-[16px] leading-[1.68] text-ink/86">
            {dict.bentoSection.body}
          </p>
        </div>

        <div className="mt-12 grid grid-cols-1 gap-5 md:grid-cols-12">
          {dict.bentoSection.tiles.map((tile, idx) => (
            <article
              key={tile.id}
              data-halo-frame={`bento-${tile.id}`}
              data-halo-auto-frame={idx === 0 ? "true" : undefined}
              data-halo-hover-frame="true"
              data-halo-frame-pad="6"
              data-halo-frame-radius="24"
              data-halo-frame-label-zh="已框选"
              data-halo-frame-label-en="Selected"
              className={`flex flex-col justify-between rounded-[22px] bg-white/74 p-7 ring-1 ring-white/70 backdrop-blur-xl transition-colors duration-200 hover:bg-white/84 sm:p-9 ${getSpanClass(tile.span)}`}
            >
              <div>
                <div className="flex items-center gap-2 text-[13px] font-medium text-[#236c4e]">
                  {renderTileIcon(tile.id)}
                  <span>{tile.category}</span>
                </div>
                <h3 className="mt-3.5 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                  {tile.title}
                </h3>
                <p className="mt-2.5 max-w-[50ch] text-pretty text-[14.5px] leading-[1.68] text-ink-secondary">
                  {tile.description}
                </p>
              </div>

              {tile.id === "privacyVault" ? (
                <div className="mt-7">
                  <div className="flex items-center gap-1.5" aria-hidden="true">
                    {[0, 1, 2, 3].map((i) => (
                      <span
                        key={i}
                        className="h-[2.5px] flex-1 rounded-full bg-[#236c4e]/85"
                      />
                    ))}
                  </div>
                  <p className="mt-2.5 text-[13px] text-ink-secondary">
                    {dict.bentoSection.permissionsCaption}
                  </p>
                </div>
              ) : (
                <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-secondary">
                  {tile.details.map((detail, detailIdx) => (
                    <span key={detail} className="inline-flex items-center gap-3">
                      {detailIdx > 0 ? (
                        <span aria-hidden="true" className="text-ink-muted">
                          ·
                        </span>
                      ) : null}
                      <span>{detail}</span>
                    </span>
                  ))}
                </div>
              )}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
