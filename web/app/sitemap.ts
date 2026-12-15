import type { MetadataRoute } from "next";
import { LOCALES, localePath, SITE_URL } from "@/lib/i18n";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const languages = {
    zh: `${SITE_URL}/zh`,
    en: `${SITE_URL}/en`,
  };

  return LOCALES.map((locale) => ({
    url: `${SITE_URL}${localePath(locale)}`,
    lastModified: now,
    changeFrequency: "weekly" as const,
    priority: 1,
    alternates: { languages },
  }));
}
