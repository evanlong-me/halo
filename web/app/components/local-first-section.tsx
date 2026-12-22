"use client";

import { useRef, useState } from "react";
import { CpuIcon, FolderIcon, LockIcon, PlugIcon, SparkleIcon } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { SmoothTabs } from "./smooth-tabs";

type LocalTabId = "memory" | "knowledge" | "ecosystem" | "voice";

export function LocalFirstSection() {
  const { dict, locale } = useI18n();
  const isEn = locale === "en";
  const tabs = dict.localFirstSection.tabs;
  const [activeId, setActiveId] = useState<LocalTabId>("memory");
  const [slideDir, setSlideDir] = useState<"right" | "left">("right");
  const prevIdxRef = useRef(0);

  const active = tabs.find((t) => t.id === activeId) ?? tabs[0]!;

  const getTabIcon = (id: LocalTabId) => {
    if (id === "memory") return <SparkleIcon className="h-3.5 w-3.5" />;
    if (id === "knowledge") return <FolderIcon className="h-3.5 w-3.5" />;
    if (id === "ecosystem") return <PlugIcon className="h-3.5 w-3.5" />;
    return <LockIcon className="h-3.5 w-3.5" />;
  };

  return (
    <section
      id="local-first"
      data-halo-waypoint="local-first"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-16 sm:px-8 sm:py-28"
    >
      <div className="max-w-[680px]">
        <h2
          data-halo-anchor="local-first"
          data-halo-anchor-align="right-top"
          data-halo-whisper-zh="仅留本机"
          data-halo-whisper-en="Local only"
          className="halo-display-ink inline-block text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]"
        >
          {dict.localFirstSection.heading}
        </h2>
        <p className="mt-3.5 text-[15.5px] leading-[1.7] text-ink-secondary sm:text-[16px]">
          {dict.localFirstSection.body}
        </p>
      </div>

      {/* Swipeable single-row underline tabs on mobile, calm horizontal row on desktop */}
      <div className="halo-no-scrollbar -mx-4 mt-8 overflow-x-auto px-4 sm:mx-0 sm:mt-9 sm:overflow-visible sm:px-0">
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
          ariaLabel={dict.localFirstSection.heading}
          variant="underline"
          className="flex-nowrap sm:flex-wrap"
        />
      </div>

      {/* Interactive Split: Plain-spoken story + tangible local workspace layout */}
      <div
        key={active.id}
        data-halo-frame={`local-first-${active.id}`}
        data-halo-auto-frame="true"
        data-halo-hover-frame="true"
        data-halo-frame-pad="16"
        data-halo-frame-radius="20"
        data-halo-frame-label-zh="本机可读"
        data-halo-frame-label-en="On disk"
        className={`${
          slideDir === "right" ? "halo-tab-from-right" : "halo-tab-from-left"
        } mt-9 grid grid-cols-1 items-start gap-10 rounded-2xl lg:grid-cols-12 lg:gap-14`}
      >
        {/* Left copy */}
        <div className="lg:col-span-6">
          <h3 className="text-[19px] font-semibold tracking-[-0.025em] text-ink sm:text-[20px]">
            {active.title}
          </h3>
          <p className="mt-3 text-[15.5px] leading-[1.72] text-ink-secondary">
            {active.subtitle}
          </p>

          <ul className="mt-6 space-y-3 text-[15px] leading-[1.62] text-ink-secondary">
            {active.bullets.map((b, idx) => (
              <li key={idx} className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#236c4e]"
                />
                <span>{b}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Right airy frosted local filesystem card */}
        <div className="rounded-[22px] bg-[#f3f5f0]/88 p-6 shadow-[0_14px_38px_-20px_rgba(17,24,39,0.12),0_0_0_0.5px_rgba(17,24,39,0.06)] sm:p-7 lg:col-span-6">
          <div className="flex items-center justify-between gap-3 pb-4 text-[12.5px] text-ink-muted">
            <span className="inline-flex items-center gap-2 font-medium text-ink-secondary">
              {active.id === "voice" ? (
                <CpuIcon className="h-3.5 w-3.5 text-[#236c4e]" />
              ) : (
                <FolderIcon className="h-3.5 w-3.5 text-[#236c4e]" />
              )}
              <span>{active.pathLabel}</span>
            </span>
            <span className="font-mono text-[11.5px] text-[#236c4e]">macOS</span>
          </div>

          <ul className="space-y-2.5 border-t border-ink/[0.06] pt-4">
            {active.tree.map((row) => (
              <li
                key={row.path}
                className="flex flex-col justify-between gap-1 rounded-xl bg-white/75 px-3.5 py-2.5 sm:flex-row sm:items-center sm:gap-3"
              >
                <span className="truncate font-mono text-[12.5px] font-medium text-ink">
                  {row.path}
                </span>
                <span className="flex shrink-0 items-center gap-2 text-[12.5px] text-ink-muted">
                  <span>{row.note}</span>
                  {row.badge ? (
                    <span className="rounded-full bg-[#236c4e]/10 px-2 py-0.5 text-[11px] font-medium text-[#236c4e]">
                      {row.badge}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>

          <p className="mt-4 inline-flex items-center gap-2 text-[12.5px] text-ink-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-[#236c4e]/75" />
            <span>{active.footerNote}</span>
          </p>
        </div>
      </div>

      {/* Calm 3-column local-first promise strip */}
      <div className="mt-14 grid grid-cols-1 gap-8 border-t border-ink/[0.07] pt-10 md:grid-cols-3 md:gap-12">
        {dict.localFirstSection.pillars.map((pillar) => (
          <div key={pillar.index}>
            <div className="flex items-baseline gap-2.5">
              <span className="font-mono text-[12px] font-medium text-[#236c4e]">
                {pillar.index}
              </span>
              <h3 className="text-[16px] font-semibold tracking-[-0.02em] text-ink">
                {pillar.title}
              </h3>
            </div>
            <p className="mt-2.5 text-[14.5px] leading-[1.68] text-ink-secondary">
              {pillar.desc}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}
