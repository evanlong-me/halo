"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HALO_PROVIDERS, type HaloProviderInfo } from "@/lib/halo-catalog";
import { HaloPointerMark } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { SmoothTabs } from "./smooth-tabs";

type RegionFilter = "all" | "global" | "china" | "local";

export function ModelsSection() {
  const { dict, locale } = useI18n();
  const isEn = locale === "en";
  const [region, setRegion] = useState<RegionFilter>("all");
  const [selectedId, setSelectedId] = useState<string>("openai");

  const listRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [rowHighlight, setRowHighlight] = useState<{
    top: number;
    height: number;
    ready: boolean;
  }>({ top: 0, height: 0, ready: false });

  const visibleProviders: readonly HaloProviderInfo[] =
    region === "all"
      ? HALO_PROVIDERS
      : HALO_PROVIDERS.filter((p) => p.region === region);

  const selected =
    visibleProviders.find((p) => p.id === selectedId) ?? visibleProviders[0] ?? HALO_PROVIDERS[0]!;
  const activeId = selected.id;

  useLayoutEffect(() => {
    const btn = itemRefs.current.get(activeId);
    if (!btn) return;
    setRowHighlight({
      top: btn.offsetTop,
      height: btn.offsetHeight,
      ready: true,
    });
  }, [activeId, region]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const sync = () => {
      const btn = itemRefs.current.get(activeId);
      if (!btn) return;
      setRowHighlight({
        top: btn.offsetTop,
        height: btn.offsetHeight,
        ready: true,
      });
    };
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    window.addEventListener("resize", sync);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [activeId]);

  return (
    <section
      id="models"
      data-halo-waypoint="models"
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-20 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div className="max-w-[700px]">
          <h2 className="halo-display-ink text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
            {dict.modelsSection.heading}
          </h2>
          <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
            {dict.modelsSection.body}
          </p>
        </div>

        <SmoothTabs
          items={[
            { id: "all", label: isEn ? "All" : "全部" },
            { id: "global", label: dict.modelsSection.globalGroup },
            { id: "china", label: dict.modelsSection.chinaGroup },
            { id: "local", label: dict.modelsSection.localGroup },
          ]}
          value={region}
          onChange={(nextRegion) => {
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
          variant="pill"
          className="flex-wrap self-start md:self-auto"
        />
      </div>

      {/* Balanced 12-column Frosted BYOK Direct-Connect Studio */}
      <div className="halo-studio-surface mt-12 grid grid-cols-1 overflow-hidden rounded-[24px] lg:grid-cols-12">
        {/* Left Provider List with Smooth Vertical Sliding Active Highlight */}
        <div
          ref={listRef}
          role="listbox"
          aria-label={dict.modelsSection.heading}
          className="relative border-b border-ink/[0.08] p-3 lg:col-span-6 lg:border-r lg:border-b-0 lg:p-4"
        >
          {/* GPU-accelerated vertical sliding botanical mist pill */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-3 left-3 rounded-xl bg-gradient-to-r from-[#2b6cb0]/[0.08] via-[#1f7a5c]/[0.06] to-[#2b6cb0]/[0.04] ring-1 ring-[#2b6cb0]/[0.12] transition-[transform,height,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] dark:from-[#7cc4fa]/[0.14] dark:via-[#34d399]/[0.1] dark:to-[#7cc4fa]/[0.06] dark:ring-[#7cc4fa]/[0.18] lg:right-4 lg:left-4"
            style={{
              transform: `translate3d(0, ${rowHighlight.top}px, 0)`,
              height: `${rowHighlight.height}px`,
              opacity: rowHighlight.ready ? 1 : 0,
            }}
          />

          <div className="relative z-10 space-y-0.5">
            {visibleProviders.map((provider) => {
              const isSelected = provider.id === selected.id;
              return (
                <button
                  key={provider.id}
                  ref={(el) => {
                    if (el) itemRefs.current.set(provider.id, el);
                    else itemRefs.current.delete(provider.id);
                  }}
                  role="option"
                  type="button"
                  aria-selected={isSelected}
                  onClick={() => setSelectedId(provider.id)}
                  className={`flex w-full items-center justify-between gap-4 rounded-xl px-3.5 py-3 text-left transition-colors duration-200 ${
                    isSelected ? "text-ink" : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-3 text-[15px] font-medium">
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-200 ${
                        isSelected
                          ? "bg-[#1f7a5c] shadow-[0_0_8px_rgba(31,122,92,0.45)] dark:bg-[#34d399] dark:shadow-[0_0_8px_rgba(52,211,153,0.5)]"
                          : "bg-ink/20"
                      }`}
                    />
                    <span className="truncate">{provider.name}</span>
                  </span>
                  <span className="max-w-[46%] shrink-0 truncate font-mono text-[13.5px] text-ink-muted">
                    {provider.defaultModel}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Direct-Connect Architecture Inspector */}
        <div
          key={selected.id}
          className="halo-view-enter flex flex-col justify-between p-6 sm:p-9 lg:col-span-6"
        >
          <div>
            {/* Animated Mac -> Direct Connection -> Provider Diagram */}
            <div className="rounded-2xl bg-[#2b6cb0]/[0.045] ring-1 ring-[#2b6cb0]/[0.09] p-5 dark:bg-[#7cc4fa]/[0.06] dark:ring-[#7cc4fa]/[0.12]">
              <div className="flex items-center justify-between gap-3 font-mono text-[12.5px]">
                <span className="inline-flex items-center gap-2 text-ink">
                  <HaloPointerMark className="h-4 w-4 text-ink" />
                  <span>{isEn ? "Your Mac" : "你的 Mac"}</span>
                </span>

                {/* Animated signal stream */}
                <div className="relative mx-2 h-[1.5px] flex-1 overflow-hidden rounded-full bg-[#2b6cb0]/18 dark:bg-[#7cc4fa]/18">
                  <span className="halo-signal-pulse absolute inset-y-0 left-0 w-1/3 rounded-full bg-gradient-to-r from-transparent via-[#1f7a5c]/85 to-transparent dark:via-[#34d399]/85" />
                </div>

                <span className="inline-flex items-center gap-1.5 text-ink">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#1f7a5c] dark:bg-[#34d399]" />
                  <span>{selected.shortName}</span>
                </span>
              </div>
              <p className="mt-3 text-center text-[12.5px] text-ink-muted">
                {isEn
                  ? "Direct connection · No proxy servers · Keys stay on Mac"
                  : "直连官方服务 · 无需中转 · 密钥仅存本机"}
              </p>
            </div>

            <div className="mt-7 flex items-baseline justify-between gap-4">
              <h3 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {selected.name}
              </h3>
              <span className="text-[13px] text-[#1f7a5c] dark:text-[#34d399]">
                {selected.realtimeModel
                  ? isEn
                    ? "Vision + Realtime voice"
                    : "视觉 + 全双工实时语音"
                  : isEn
                    ? "Screen vision & UI tree"
                    : "支持视觉与零像素直读"}
              </span>
            </div>

            <dl className="mt-5 divide-y divide-ink/[0.07] border-t border-ink/[0.07] text-[14px]">
              <div className="flex items-center justify-between gap-4 py-3.5">
                <dt className="text-ink-muted">{dict.modelsSection.protocolLabel}</dt>
                <dd className="font-mono text-ink">{selected.protocol}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3.5">
                <dt className="text-ink-muted">{dict.modelsSection.defaultModelLabel}</dt>
                <dd className="font-mono text-ink">{selected.defaultModel}</dd>
              </div>
              {selected.realtimeModel ? (
                <div className="flex items-center justify-between gap-4 py-3.5">
                  <dt className="text-ink-muted">{dict.modelsSection.realtimeModelLabel}</dt>
                  <dd className="font-mono text-[#1f7a5c] dark:text-[#34d399]">
                    {selected.realtimeModel}
                  </dd>
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-4 py-3.5">
                <dt className="text-ink-muted">{dict.modelsSection.endpointLabel}</dt>
                <dd className="truncate font-mono text-ink-secondary">
                  {selected.endpointHost}
                </dd>
              </div>
            </dl>
          </div>

          <p className="mt-8 border-t border-ink/[0.07] pt-5 text-[14px] leading-relaxed text-ink-muted">
            {dict.modelsSection.privacyNote}
          </p>
        </div>
      </div>
    </section>
  );
}
