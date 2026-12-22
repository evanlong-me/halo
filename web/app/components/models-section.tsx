"use client";

import { useRef, useState } from "react";
import {
  HALO_PROVIDERS,
  type HaloProviderInfo,
  type HaloProviderRegion,
} from "@/lib/halo-catalog";
import { CpuIcon, HaloPointerMark, LockIcon, MicIcon } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { SmoothTabs } from "./smooth-tabs";

type RegionFilter = "all" | HaloProviderRegion;

const REGION_ORDER: readonly RegionFilter[] = ["all", "global", "gateway", "china", "local"];

export function ModelsSection() {
  const { dict, locale } = useI18n();
  const isEn = locale === "en";
  const [region, setRegion] = useState<RegionFilter>("all");
  const [regionDir, setRegionDir] = useState<"right" | "left">("right");
  const prevRegionIdxRef = useRef(0);
  const [selectedId, setSelectedId] = useState<string>("openai");

  const visibleProviders: readonly HaloProviderInfo[] =
    region === "all"
      ? HALO_PROVIDERS
      : HALO_PROVIDERS.filter((p) => p.region === region);

  const selected =
    visibleProviders.find((p) => p.id === selectedId) ?? visibleProviders[0] ?? HALO_PROVIDERS[0]!;

  const badgeLabel = (provider: HaloProviderInfo) => {
    if (provider.oauth) return isEn ? "Sign in" : "订阅";
    if (provider.region === "local") return isEn ? "Local" : "离线";
    if (provider.id === "typesafe") return isEn ? "Helper" : "搭档";
    if (provider.region === "gateway") return isEn ? "Plan" : "聚合";
    if (provider.region === "china") return isEn ? "Plan" : "套餐";
    return isEn ? "Direct" : "直连";
  };

  return (
    <section
      id="models"
      data-halo-waypoint="models"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-16 sm:px-8 sm:py-24"
    >
      {/* Stacked heading + single-line tab bar — matches Scenarios & Local-first rhythm */}
      <div className="max-w-[600px]">
        <h2
          data-halo-anchor="models"
          data-halo-anchor-align="right-top"
          data-halo-whisper-zh="已就绪"
          data-halo-whisper-en="Connected"
          className="halo-display-ink inline-block text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]"
        >
          {dict.modelsSection.heading}
        </h2>
        <p className="mt-3 text-[15.5px] leading-[1.7] text-ink-secondary sm:text-[16px]">
          {dict.modelsSection.body}
        </p>
      </div>

      <div className="halo-no-scrollbar -mx-4 mt-8 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <SmoothTabs
          items={[
            {
              id: "all",
              label: `${dict.modelsSection.allGroup} (${HALO_PROVIDERS.length})`,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
            },
            {
              id: "global",
              label: dict.modelsSection.globalGroup,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
            },
            {
              id: "gateway",
              label: dict.modelsSection.gatewayGroup,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
            },
            {
              id: "china",
              label: dict.modelsSection.chinaGroup,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
            },
            {
              id: "local",
              label: dict.modelsSection.localGroup,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
            },
          ]}
          value={region}
          onChange={(nextRegion) => {
            const nextIdx = REGION_ORDER.indexOf(nextRegion);
            setRegionDir(nextIdx >= prevRegionIdxRef.current ? "right" : "left");
            prevRegionIdxRef.current = nextIdx >= 0 ? nextIdx : 0;
            setRegion(nextRegion);
            const nextList =
              nextRegion === "all"
                ? HALO_PROVIDERS
                : HALO_PROVIDERS.filter((p) => p.region === nextRegion);
            if (!nextList.some((p) => p.id === selectedId) && nextList[0]) {
              setSelectedId(nextList[0].id);
            }
          }}
          ariaLabel={dict.modelsSection.heading}
          variant="underline"
          className="flex-nowrap"
        />
      </div>

      {/* Balanced 12-column grid with sticky inspector — zero offset drift */}
      <div className="mt-9 grid grid-cols-1 items-start gap-8 lg:grid-cols-12 lg:gap-12">
        {/* Left Clean Provider Selector (no cluttered row badges) */}
        <div
          key={region}
          role="listbox"
          aria-label={dict.modelsSection.heading}
          className={`${
            regionDir === "right" ? "halo-tab-from-right" : "halo-tab-from-left"
          } grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:col-span-7 lg:grid-cols-2 lg:gap-x-3 lg:gap-y-1`}
        >
          {visibleProviders.map((provider) => {
            const isSelected = provider.id === selected.id;
            return (
              <button
                key={provider.id}
                role="option"
                type="button"
                aria-selected={isSelected}
                onClick={() => setSelectedId(provider.id)}
                className={`flex min-w-0 cursor-pointer items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-left transition-colors duration-150 ${
                  isSelected
                    ? "bg-[#236c4e]/[0.09] text-ink"
                    : "text-ink-secondary hover:bg-ink/[0.03] hover:text-ink"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-150 ${
                    isSelected
                      ? "bg-[#1f7a5c] shadow-[0_0_8px_rgba(31,122,92,0.45)]"
                      : "bg-ink/20"
                  }`}
                />
                <span className="truncate text-[14px] font-medium">
                  {provider.name}
                </span>
              </button>
            );
          })}
        </div>

        {/* Right Calm Sticky Inspector Card */}
        <div
          key={selected.id}
          data-halo-frame="models-inspector"
          data-halo-auto-frame="true"
          data-halo-hover-frame="true"
          data-halo-frame-pad="12"
          data-halo-frame-radius="20"
          data-halo-frame-label-zh="已框选"
          data-halo-frame-label-en="Selected"
          className="halo-view-enter rounded-2xl bg-[#f3f5f0]/72 p-6 sm:p-7 lg:sticky lg:top-24 lg:col-span-5"
        >
          {/* Mac -> Direct -> Provider signal */}
          <div className="flex items-center justify-between gap-3 font-mono text-[12px]">
            <span className="inline-flex shrink-0 items-center gap-1.5 text-ink">
              <HaloPointerMark className="h-3.5 w-3.5 text-ink" />
              <span>{isEn ? "Your Mac" : "你的 Mac"}</span>
            </span>

            <div className="relative h-[1.5px] flex-1 overflow-hidden rounded-full bg-[#236c4e]/18">
              <span className="halo-signal-pulse absolute inset-y-0 left-0 w-1/3 rounded-full bg-gradient-to-r from-transparent via-[#236c4e]/85 to-transparent" />
            </div>

            <span className="inline-flex shrink-0 items-center gap-1.5 text-ink">
              <span className="h-1.5 w-1.5 rounded-full bg-[#236c4e]" />
              <span>{selected.shortName}</span>
            </span>
          </div>

          <div className="mt-5 flex items-baseline justify-between gap-3">
            <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
              {selected.name}
            </h3>
            <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-[#236c4e]">
              <MicIcon className="h-3.5 w-3.5" />
              <span>{badgeLabel(selected)}</span>
            </span>
          </div>

          <p className="mt-2.5 text-[14px] leading-[1.68] text-ink-secondary">
            {isEn ? selected.summaryEn : selected.summaryZh}
          </p>

          <dl className="mt-5 space-y-3 border-t border-ink/[0.07] pt-4 text-[13.5px]">
            <div className="flex items-start justify-between gap-4">
              <dt className="shrink-0 text-ink-muted">{dict.modelsSection.capabilitiesLabel}</dt>
              <dd className="text-right text-[#236c4e]">
                {isEn ? selected.capabilitiesEn : selected.capabilitiesZh}
              </dd>
            </div>
            <div className="flex items-start justify-between gap-4">
              <dt className="shrink-0 text-ink-muted">{dict.modelsSection.modelChoiceLabel}</dt>
              <dd className="text-right text-ink">
                {isEn ? selected.modelChoiceEn : selected.modelChoiceZh}
              </dd>
            </div>
            <div className="flex items-start justify-between gap-4">
              <dt className="shrink-0 text-ink-muted">{dict.modelsSection.connectionLabel}</dt>
              <dd className="text-right text-ink-secondary">
                {isEn ? selected.connectionEn : selected.connectionZh}
              </dd>
            </div>
          </dl>

          <p className="mt-5 inline-flex items-start gap-2 text-[12.5px] leading-relaxed text-ink-muted">
            <LockIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#236c4e]" />
            <span>{dict.modelsSection.privacyNote}</span>
          </p>
        </div>
      </div>

      {/* Lightweight inline note for optional fast helper model */}
      <div className="mt-10 flex items-start gap-3.5 border-t border-ink/[0.07] pt-7">
        <CpuIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#236c4e]" />
        <p className="text-[14px] leading-[1.68] text-ink-secondary">
          <span className="font-semibold text-ink">{dict.modelsSection.decisionNoteTitle}：</span>
          {dict.modelsSection.decisionNoteBody}
        </p>
      </div>
    </section>
  );
}
