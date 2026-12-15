import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";
import { HaloPointerMark } from "./halo-logo";

export function SiteFooter({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const authorUrl = locale === "en" ? "https://evanlong.me/en" : "https://evanlong.me/zh";
  const llmsHref = locale === "en" ? "/llms.txt?lang=en" : "/llms.txt?lang=zh";

  return (
    <footer className="border-t border-white/[0.08] bg-[#070709]">
      <div className="mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-8 text-[14px] text-ink-muted sm:px-8">
        <div className="flex items-center gap-2.5">
          <HaloPointerMark className="h-4 w-4 text-ink-secondary" />
          <p>{dict.footer.note}</p>
        </div>
        <div className="flex items-center gap-4">
          <a
            href={authorUrl}
            target="_blank"
            rel="noopener"
            className="font-medium text-ink-secondary transition-colors duration-150 hover:text-ink"
          >
            Evan Long
          </a>
          <span aria-hidden="true" className="text-white/20">
            /
          </span>
          <a
            href={llmsHref}
            className="font-mono text-[13px] transition-colors duration-150 hover:text-ink"
          >
            llms.txt
          </a>
          <span aria-hidden="true" className="text-white/20">
            /
          </span>
          <a
            href="/sitemap.xml"
            className="font-mono text-[13px] transition-colors duration-150 hover:text-ink"
          >
            sitemap.xml
          </a>
        </div>
      </div>
    </footer>
  );
}
