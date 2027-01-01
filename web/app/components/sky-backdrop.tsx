const PLACEHOLDER_GRADIENTS: Record<"hero" | "clouds" | "meadow", string> = {
  hero: "linear-gradient(180deg, #0b4a96 0%, #1b6dc4 38%, #5aa0dc 58%, #6c9a5e 74%, #2f5b35 100%)",
  clouds: "linear-gradient(180deg, #1b5ca8 0%, #4b8fd1 52%, #9dc7e8 100%)",
  meadow: "linear-gradient(180deg, #e7f0e9 0%, #bfd8c3 45%, #7ba477 82%, #4c744b 100%)",
};

/**
 * Static-composited sunlit sky & wildflower meadow backdrop:
 * - Responsive AVIF / WebP / ISO 21496-1 Display P3 HDR JPEG <picture> delivery
 * - Instant color-matched atmospheric placeholder gradient (zero blank white flash)
 * - Zero mask-image and zero nested transform animations on HDR images to eliminate
 *   horizontal compositor tile seams during scrolling on macOS XDR displays
 */
export function SkyBackdrop({
  src,
  srcSet,
  avifSrcSet,
  hdrSrc,
  hdrSrcSet,
  sizes = "100vw",
  placeholderTone = "meadow",
  objectPosition = "center",
  edgeFade = "none",
  blurClass = "",
  opacityClass = "opacity-100",
  priority = false,
}: {
  src: string;
  srcSet?: string;
  avifSrcSet?: string;
  hdrSrc?: string;
  hdrSrcSet?: string;
  sizes?: string;
  placeholderTone?: "hero" | "clouds" | "meadow";
  objectPosition?: "center" | "bottom" | "top";
  driftVariant?: "a" | "b";
  parallax?: number;
  edgeFade?: "none" | "bottom" | "both";
  blurClass?: string;
  opacityClass?: string;
  priority?: boolean;
}) {
  const posCls =
    objectPosition === "bottom"
      ? "object-bottom"
      : objectPosition === "top"
        ? "object-top"
        : "object-center";

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
      style={{ background: PLACEHOLDER_GRADIENTS[placeholderTone] }}
    >
      <picture className="block h-full w-full">
        {hdrSrcSet || hdrSrc ? (
          <source
            srcSet={hdrSrcSet ?? hdrSrc}
            sizes={sizes}
            type="image/jpeg"
            media="(dynamic-range: high)"
          />
        ) : null}
        {avifSrcSet ? (
          <source srcSet={avifSrcSet} sizes={sizes} type="image/avif" />
        ) : null}
        {srcSet ? (
          <source srcSet={srcSet} sizes={sizes} type="image/webp" />
        ) : null}
        <img
          src={src}
          srcSet={srcSet}
          sizes={sizes}
          alt=""
          loading={priority ? "eager" : "lazy"}
          decoding={priority ? "sync" : "async"}
          fetchPriority={priority ? "high" : "low"}
          className={`halo-hdr-backdrop h-full w-full object-cover ${posCls} ${opacityClass} ${blurClass}`}
        />
      </picture>

      {edgeFade === "bottom" ? (
        <div
          aria-hidden="true"
          className="halo-edge-feather-bottom pointer-events-none absolute inset-0 z-[1]"
        />
      ) : edgeFade === "both" ? (
        <div
          aria-hidden="true"
          className="halo-edge-feather-both pointer-events-none absolute inset-0 z-[1]"
        />
      ) : null}
    </div>
  );
}
