"use client";

import { useRef, useState } from "react";
import {
  HALO_PROVIDERS,
  type HaloProviderCategory,
  type HaloProviderInfo,
} from "@/lib/catalog";
import { HaloPointerMark, LockIcon, MicIcon } from "./icons";
import { useI18n } from "./i18n-context";
import { SmoothTabs } from "./smooth-tabs";

type CategoryFilter = "all" | HaloProviderCategory;

const CATEGORY_ORDER: readonly CategoryFilter[] = ["all", "direct", "gateway", "local"];

export function ModelsSection() {
  const { dict, locale } = useI18n();
  const isEn = locale === "en";
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [categoryDir, setCategoryDir] = useState<"right" | "left">("right");
  const prevCategoryIdxRef = useRef(0);
  const [selectedId, setSelectedId] = useState<string>("openai");

  const visibleProviders: readonly HaloProviderInfo[] =
    category === "all"
      ? HALO_PROVIDERS
      : HALO_PROVIDERS.filter((p) => p.category === category);

  const selected =
    visibleProviders.find((p) => p.id === selectedId) ?? visibleProviders[0] ?? HALO_PROVIDERS[0]!;

  const badgeLabel = (provider: HaloProviderInfo) => {
    if (provider.oauth) return isEn ? "Sign in" : "订阅";
    if (provider.category === "local") return isEn ? "Local" : "离线";
    if (provider.id === "typesafe") return isEn ? "Helper" : "搭档";
    if (provider.category === "gateway") return isEn ? "Gateway" : "网关";
    return isEn ? "Direct" : "直连";
  };

  return (
    <section
      id="models"
      data-halo-waypoint="models"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-20 sm:px-8 sm:py-28 lg:py-32"
    >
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
        <p className="mt-4 max-w-[52ch] text-pretty text-[16px] leading-[1.68] text-ink-secondary">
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
              id: "direct",
              label: dict.modelsSection.directGroup,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
            },
            {
              id: "gateway",
              label: dict.modelsSection.gatewayGroup,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
            },
            {
              id: "local",
              label: dict.modelsSection.localGroup,
              hoverLabel: isEn ? "Clicking..." : "点击中...",
            },
          ]}
          value={category}
          onChange={(nextCategory) => {
            const nextIdx = CATEGORY_ORDER.indexOf(nextCategory);
            setCategoryDir(nextIdx >= prevCategoryIdxRef.current ? "right" : "left");
            prevCategoryIdxRef.current = nextIdx >= 0 ? nextIdx : 0;
            setCategory(nextCategory);
            const nextList =
              nextCategory === "all"
                ? HALO_PROVIDERS
                : HALO_PROVIDERS.filter((p) => p.category === nextCategory);
            if (!nextList.some((p) => p.id === selectedId) && nextList[0]) {
              setSelectedId(nextList[0].id);
            }
          }}
          ariaLabel={dict.modelsSection.heading}
          variant="underline"
          className="flex-nowrap"
        />
      </div>

      <div className="mt-9 grid grid-cols-1 items-start gap-8 lg:grid-cols-12 lg:gap-12">
        <div
          key={category}
          role="listbox"
          aria-label={dict.modelsSection.heading}
          className={`${
            categoryDir === "right" ? "halo-tab-from-right" : "halo-tab-from-left"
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
                  {isEn ? provider.nameEn : provider.nameZh}
                </span>
              </button>
            );
          })}
        </div>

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
              {isEn ? selected.nameEn : selected.nameZh}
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
    </section>
  );
}
