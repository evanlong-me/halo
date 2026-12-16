import type { MetadataRoute } from "next";
import { LOCALES, localePath, SITE_URL } from "@/lib/i18n";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const entries: MetadataRoute.Sitemap = [];

  const pages = [
    { subPath: "", priority: 1, changeFrequency: "weekly" as const },
    { subPath: "terms", priority: 0.4, changeFrequency: "monthly" as const },
    { subPath: "privacy", priority: 0.4, changeFrequency: "monthly" as const },
  ];

  for (const page of pages) {
    const languages = {
      zh: `${SITE_URL}${localePath("zh", page.subPath)}`,
      en: `${SITE_URL}${localePath("en", page.subPath)}`,
    };
    for (const locale of LOCALES) {
      entries.push({
        url: `${SITE_URL}${localePath(locale, page.subPath)}`,
        lastModified: now,
        changeFrequency: page.changeFrequency,
        priority: page.priority,
        alternates: { languages },
      });
    }
  }

  return entries;
}
