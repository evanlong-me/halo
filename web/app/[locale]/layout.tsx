import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { notFound } from "next/navigation";
import Script from "next/script";
import type { ReactNode } from "react";
import { getDictionary } from "@/lib/dictionaries";
import { hasLocale, hreflangLanguages, LOCALES, localePath, SITE_URL } from "@/lib/i18n";
import { HaloAmbientField } from "../components/ambient-field";
import { HaloScrollCursor } from "../components/scroll-cursor";
import { I18nProvider } from "../components/i18n-context";
import { PageScroll } from "../components/page-scroll";
import "../globals.css";

const GA_MEASUREMENT_ID =
  process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ?? "G-6KSQBYSJBQ";

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-jetbrains-mono",
  display: "swap",
  preload: false,
});

export function generateStaticParams() {
  return LOCALES.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(locale)) return {};

  const dict = getDictionary(locale);
  const pageUrl = `${SITE_URL}${localePath(locale)}`;
  const ogLocale = locale === "en" ? "en_US" : "zh_CN";
  const alternateOgLocale = locale === "en" ? "zh_CN" : "en_US";
  const authorUrl = locale === "en" ? "https://evanlong.me/en" : "https://evanlong.me/zh";

  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: dict.meta.defaultTitle,
      template: "%s · Halo",
    },
    description: dict.meta.defaultDescription,
    category: "technology",
    applicationName: "Halo",
    authors: [{ name: "Evan Long", url: authorUrl }],
    creator: "Evan Long",
    publisher: "Evan Long",
    alternates: {
      canonical: pageUrl,
      languages: hreflangLanguages(),
      types: {
        "text/plain": `/llms.txt?lang=${locale}`,
      },
    },
    openGraph: {
      title: dict.meta.defaultTitle,
      description: dict.meta.defaultDescription,
      url: pageUrl,
      siteName: "Halo",
      type: "website",
      locale: ogLocale,
      alternateLocale: [alternateOgLocale],
      images: [
        {
          url: `${SITE_URL}/og-halo.jpg`,
          width: 2400,
          height: 1260,
          type: "image/jpeg",
          alt: dict.meta.ogAlt,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      site: "@evanlong_me",
      creator: "@evanlong_me",
      title: dict.meta.defaultTitle,
      description: dict.meta.defaultDescription,
      images: [
        {
          url: `${SITE_URL}/og-halo.jpg`,
          width: 2400,
          height: 1260,
          alt: dict.meta.ogAlt,
        },
      ],
    },
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        "max-video-preview": -1,
        "max-image-preview": "large",
        "max-snippet": -1,
      },
    },
  };
}

export const viewport: Viewport = {
  themeColor: "#f7f9fc",
  colorScheme: "light",
  width: "device-width",
  initialScale: 1,
};

export default async function LocaleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!hasLocale(locale)) {
    notFound();
  }

  return (
    <html
      lang={locale === "en" ? "en" : "zh-CN"}
      className={`${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body className="bg-canvas font-sans text-ink antialiased selection:bg-[#2563a8]/16 selection:text-ink">
        <I18nProvider locale={locale}>
          <PageScroll>
            <HaloAmbientField />
            {children}
            <HaloScrollCursor />
          </PageScroll>
        </I18nProvider>
        {process.env.NODE_ENV === "production" && GA_MEASUREMENT_ID ? (
          <Script
            id="google-analytics"
            strategy="afterInteractive"
            dangerouslySetInnerHTML={{
              __html: `(function(){var id='${GA_MEASUREMENT_ID}';window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.gtag=gtag;function load(){setTimeout(function(){var s=document.createElement('script');s.async=true;s.src='https://www.googletagmanager.com/gtag/js?id='+id;document.head.appendChild(s);gtag('js',new Date());gtag('config',id);},1500);}function sched(){if(window.requestIdleCallback){requestIdleCallback(load,{timeout:4000});}else{load();}}if(document.readyState==='complete'){sched();}else{window.addEventListener('load',sched,{once:true});}})();`,
            }}
          />
        ) : null}
      </body>
    </html>
  );
}
