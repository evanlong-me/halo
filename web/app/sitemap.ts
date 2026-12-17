import type { MetadataRoute } from "next";
import { hreflangLanguages, LOCALES, localePath, SITE_URL } from "@/lib/i18n";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const entries: MetadataRoute.Sitemap = [];

  const pages = [
    { subPath: "", priority: 1, changeFrequency: "weekly" as const },
    { subPath: "terms", priority: 0.4, changeFrequency: "monthly" as const },
    { subPath: "privacy", priority: 0.4, changeFrequency: "monthly" as const },
  ];

  for (const page of pages) {
    const languages = hreflangLanguages(page.subPath);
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
