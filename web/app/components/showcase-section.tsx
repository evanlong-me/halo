"use client";
/* eslint-disable @next/next/no-img-element */

import { useRef, useState } from "react";
import type { ShowcaseTab } from "@/lib/dictionaries";
import { GlobeIcon, PenIcon, ShieldIcon, ZapIcon } from "./icons";
import { useI18n } from "./i18n-context";
import { SmoothTabs } from "./smooth-tabs";

type ShowcaseTabId = ShowcaseTab["id"];

export function ShowcaseSection() {
  const { dict, locale } = useI18n();
  const isEn = locale === "en";
  const tabs = dict.showcaseSection.tabs;
  const [activeId, setActiveId] = useState<ShowcaseTabId>("dualSpeed");
  const [slideDir, setSlideDir] = useState<"right" | "left">("right");
  const prevIdxRef = useRef(0);

  const active = tabs.find((t) => t.id === activeId) ?? tabs[0]!;

  const getTabIcon = (id: ShowcaseTabId) => {
    if (id === "dualSpeed") return <ZapIcon className="h-3.5 w-3.5" />;
    if (id === "visualCraft") return <PenIcon className="h-3.5 w-3.5" />;
    if (id === "safetyNet") return <ShieldIcon className="h-3.5 w-3.5" />;
    return <GlobeIcon className="h-3.5 w-3.5" />;
  };

  return (
    <section
      id="showcase"
      data-halo-waypoint="showcase"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-16 sm:px-8 sm:py-24"
    >
      <div className="max-w-[640px]">
        <h2
          data-halo-anchor="showcase"
          data-halo-anchor-align="right-top"
          data-halo-whisper-zh="实景预览"
          data-halo-whisper-en="Real app"
          className="halo-display-ink inline-block text-balance text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]"
        >
          {dict.showcaseSection.heading}
        </h2>
        <p className="mt-3 text-[15.5px] leading-[1.7] text-ink-secondary sm:text-[16px]">
          {dict.showcaseSection.body}
        </p>
      </div>

      <div className="relative -mx-4 mt-8 sm:mx-0">
        <div className="halo-no-scrollbar overflow-x-auto px-4 pr-10 sm:px-0">
          <SmoothTabs
            items={tabs.map((t) => ({
              id: t.id,
              label: t.tab,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
              icon: getTabIcon(t.id),
            }))}
            value={activeId}
            onChange={(next) => {
              const nextIdx = tabs.findIndex((t) => t.id === next);
              setSlideDir(nextIdx >= prevIdxRef.current ? "right" : "left");
              prevIdxRef.current = nextIdx >= 0 ? nextIdx : 0;
              setActiveId(next);
            }}
            ariaLabel={dict.showcaseSection.heading}
            variant="underline"
            className="flex-nowrap"
          />
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-[#fafaf7] to-transparent sm:hidden"
        />
      </div>

      <div className="mt-10 grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
        <figure
          data-halo-frame="showcase-preview"
          data-halo-auto-frame="true"
          data-halo-hover-frame="true"
          data-halo-frame-pad="10"
          data-halo-frame-radius="24"
          data-halo-frame-label-zh="真实截图"
          data-halo-frame-label-en="Real UI"
          className="lg:col-span-7"
        >
          <div className="overflow-hidden rounded-[22px] bg-[#14171a] shadow-[0_28px_64px_-24px_rgba(12,30,54,0.28),0_0_0_0.5px_rgba(17,24,39,0.12)]">
            <img
              src="/visuals/halo-hud-preview.jpg"
              alt={dict.showcaseSection.previewAlt}
              width={1690}
              height={1380}
              loading="eager"
              decoding="async"
              className="halo-hdr-backdrop block h-auto w-full object-cover"
            />
          </div>
          <figcaption className="mt-3.5 text-[13px] text-ink-muted">
            {dict.showcaseSection.previewCaption}
          </figcaption>
        </figure>

        <div
          key={active.id}
          className={`${
            slideDir === "right" ? "halo-tab-from-right" : "halo-tab-from-left"
          } lg:col-span-5`}
        >
          <h3 className="text-[20px] font-semibold leading-[1.3] tracking-[-0.025em] text-ink">
            {active.title}
          </h3>
          <p className="mt-3 text-[15px] leading-[1.7] text-ink-secondary">
            {active.description}
          </p>

          <dl className="mt-6 divide-y divide-ink/[0.07] border-y border-ink/[0.07]">
            {active.highlights.map((item) => (
              <div key={item.label} className="py-3.5">
                <dt className="text-[14px] font-semibold text-ink">{item.label}</dt>
                <dd className="mt-1 text-[13.5px] leading-[1.6] text-ink-secondary">
                  {item.detail}
                </dd>
              </div>
            ))}
          </dl>

          <p className="mt-4 text-[13px] text-ink-muted">{active.footnote}</p>
        </div>
      </div>
    </section>
  );
}
