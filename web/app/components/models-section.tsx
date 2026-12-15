"use client";

import { useState } from "react";
import { HALO_PROVIDERS, type HaloProviderInfo } from "@/lib/halo-catalog";
import { useI18n } from "./i18n-context";

type RegionFilter = "all" | "global" | "china" | "local";

export function ModelsSection() {
  const { dict, locale } = useI18n();
  const [region, setRegion] = useState<RegionFilter>("all");
  const [selectedId, setSelectedId] = useState<string>("anthropic");

  const visibleProviders: readonly HaloProviderInfo[] =
    region === "all"
      ? HALO_PROVIDERS
      : HALO_PROVIDERS.filter((p) => p.region === region);

  const selected =
    visibleProviders.find((p) => p.id === selectedId) ?? visibleProviders[0] ?? HALO_PROVIDERS[0]!;

  return (
    <section
      id="models"
      data-halo-waypoint="models"
      className="mx-auto max-w-[1080px] scroll-mt-20 border-t border-white/[0.06] px-4 py-20 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div className="max-w-[600px]">
          <h2 className="halo-display-gradient text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
            {dict.modelsSection.heading}
          </h2>
          <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
            {dict.modelsSection.body}
          </p>
        </div>

        {/* Minimal inline filter tabs */}
        <div
          role="tablist"
          aria-label={dict.modelsSection.heading}
          className="inline-flex shrink-0 flex-wrap gap-1 self-start rounded-xl bg-white/[0.04] p-1 md:self-auto"
        >
          {(
            [
              { id: "all", label: locale === "en" ? "All" : "全部" },
              { id: "global", label: dict.modelsSection.globalGroup },
              { id: "china", label: dict.modelsSection.chinaGroup },
              { id: "local", label: dict.modelsSection.localGroup },
            ] as const
          ).map((tab) => {
            const active = region === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => {
                  setRegion(tab.id);
                  const nextList =
                    tab.id === "all"
                      ? HALO_PROVIDERS
                      : HALO_PROVIDERS.filter((p) => p.region === tab.id);
                  if (!nextList.some((p) => p.id === selectedId) && nextList[0]) {
                    setSelectedId(nextList[0].id);
                  }
                }}
                className={`rounded-lg px-3.5 py-1.5 text-[14px] font-medium transition-colors duration-150 ${
                  active ? "bg-ink text-[#09090b]" : "text-ink-secondary hover:text-ink"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Containerless Raycast Split List + Inspector */}
      <div className="mt-12 grid grid-cols-1 border-t border-white/[0.06] lg:grid-cols-12">
        <div
          role="listbox"
          aria-label={dict.modelsSection.heading}
          className="divide-y divide-white/[0.05] border-b border-white/[0.06] lg:col-span-7 lg:border-r lg:border-b-0 lg:pr-6"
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
                className={`my-0.5 flex w-full items-center justify-between gap-4 rounded-lg px-3 py-3 text-left transition-colors duration-150 ${
                  isSelected
                    ? "bg-white/[0.075] text-ink"
                    : "text-ink-secondary hover:bg-white/[0.035] hover:text-ink"
                }`}
              >
                <span className="flex min-w-0 items-center gap-3 text-[16px] font-medium">
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-150 ${
                      isSelected ? "bg-ink" : "bg-white/20"
                    }`}
                  />
                  <span className="truncate">{provider.name}</span>
                </span>
                <span className="max-w-[46%] shrink-0 truncate font-mono text-[14px] text-ink-muted">
                  {provider.defaultModel}
                </span>
              </button>
            );
          })}
        </div>

        {/* Inspector matching SettingsView inline rows */}
        <div
          key={selected.id}
          className="halo-view-enter flex flex-col justify-between pt-8 lg:col-span-5 lg:pt-6 lg:pl-10"
        >
          <div>
            <h3 className="text-[16px] font-semibold text-ink">{selected.name}</h3>
            <dl className="mt-6 divide-y divide-white/[0.06] border-t border-white/[0.06] text-[14px]">
              <div className="flex items-center justify-between gap-4 py-3.5">
                <dt className="text-ink-muted">{dict.modelsSection.protocolLabel}</dt>
                <dd className="font-mono text-ink">{selected.protocol}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3.5">
                <dt className="text-ink-muted">{dict.modelsSection.defaultModelLabel}</dt>
                <dd className="font-mono text-ink">{selected.defaultModel}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3.5">
                <dt className="text-ink-muted">{dict.modelsSection.endpointLabel}</dt>
                <dd className="truncate font-mono text-ink-secondary">
                  {selected.endpointHost}
                </dd>
              </div>
            </dl>
          </div>

          <p className="mt-8 border-t border-white/[0.06] pt-5 text-[14px] leading-relaxed text-ink-muted">
            {dict.modelsSection.privacyNote}
          </p>
        </div>
      </div>
    </section>
  );
}
