import { hasLocale, type Locale } from "@/lib/i18n";
import { OG_IMAGE_BASE64 } from "@/lib/og-images.generated";

export const size = { width: 1200, height: 630 };
export const contentType = "image/jpeg";

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale: rawLocale } = await params;
  const locale: Locale = hasLocale(rawLocale) ? rawLocale : "zh";
  const bytes = Buffer.from(OG_IMAGE_BASE64[locale], "base64");

  return new Response(bytes, {
    headers: {
      "content-type": "image/jpeg",
      "cache-control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });
}
