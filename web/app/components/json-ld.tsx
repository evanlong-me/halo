import { getDictionary } from "@/lib/dictionaries";
import { localePath, SITE_URL, type Locale } from "@/lib/i18n";

export function HaloJsonLd({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const pageUrl = `${SITE_URL}${localePath(locale)}`;
  const authorUrl = locale === "en" ? "https://evanlong.me/en" : "https://evanlong.me/zh";

  const payload = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        name: "Halo",
        url: pageUrl,
        inLanguage: locale === "en" ? "en-US" : "zh-CN",
        description: dict.meta.defaultDescription,
      },
      {
        "@type": "SoftwareApplication",
        name: "Halo",
        operatingSystem: "macOS 14+",
        applicationCategory: "UtilitiesApplication",
        description: dict.meta.defaultDescription,
        url: pageUrl,
        author: {
          "@type": "Person",
          name: "Evan Long",
          url: authorUrl,
        },
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "USD",
          availability: "https://schema.org/PreOrder",
        },
      },
    ],
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{
        __html: JSON.stringify(payload).replace(/</g, "\\u003c"),
      }}
    />
  );
}
