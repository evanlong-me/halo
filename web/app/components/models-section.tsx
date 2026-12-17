"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HALO_PROVIDERS, type HaloProviderInfo } from "@/lib/halo-catalog";
import { EyeIcon, HaloPointerMark, LockIcon, MicIcon } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { SmoothTabs } from "./smooth-tabs";

type RegionFilter = "all" | "global" | "china" | "local";

export function ModelsSection() {
  const { dict, locale } = useI18n();
  const isEn = locale === "en";
  const [region, setRegion] = useState<RegionFilter>("all");
  const [regionDir, setRegionDir] = useState<"right" | "left">("right");
  const prevRegionIdxRef = useRef(0);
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
      className="mx-auto max-w-[1160px] scroll-mt-24 px-4 py-16 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div className="max-w-[700px]">
          <h2
            data-halo-anchor="models"
            data-halo-anchor-align="right-top"
            data-halo-whisper-zh="已就绪"
            data-halo-whisper-en="Connected"
            className="halo-display-ink inline-block text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]"
          >
            {dict.modelsSection.heading}
          </h2>
          <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
            {dict.modelsSection.body}
          </p>
        </div>

        <div className="halo-no-scrollbar -mx-4 max-w-[calc(100%+2rem)] overflow-x-auto px-4 sm:mx-0 sm:max-w-full sm:overflow-visible sm:px-0">
          <SmoothTabs
            items={[
              {
                id: "all",
                label: isEn ? "All" : "全部",
                hoverLabel: isEn ? "Clicking..." : "点击中...",
              },
              {
                id: "global",
                label: dict.modelsSection.globalGroup,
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
              const order: RegionFilter[] = ["all", "global", "china", "local"];
              const nextIdx = order.indexOf(nextRegion);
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
            className="flex-nowrap self-start sm:flex-wrap md:self-auto"
          />
        </div>
      </div>

      {/* Seamless 12-column Direct-Connect Layout — open whitespace, zero framing lines */}
      <div className="mt-10 grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-16">
        {/* Left Provider List with Smooth Vertical Sliding Active Highlight */}
        <div
          ref={listRef}
          role="listbox"
          aria-label={dict.modelsSection.heading}
          className="relative py-1 lg:col-span-6"
        >
          {/* GPU-accelerated vertical sliding subtle sage mist highlight */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-0 left-0 rounded-xl bg-[#236c4e]/[0.06] transition-[transform,height,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{
              transform: `translate3d(0, ${rowHighlight.top}px, 0)`,
              height: `${rowHighlight.height}px`,
              opacity: rowHighlight.ready ? 1 : 0,
            }}
          />

          <div
            key={region}
            className={`${
              regionDir === "right" ? "halo-tab-from-right" : "halo-tab-from-left"
            } relative z-10 space-y-0.5`}
          >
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
                          ? "bg-[#1f7a5c] shadow-[0_0_8px_rgba(31,122,92,0.45)]"
                          : "bg-ink/20"
                      }`}
                    />
                    <span className="truncate">{provider.name}</span>
                  </span>
                  <span className="max-w-[46%] shrink-0 truncate text-[13px] text-ink-muted">
                    {provider.supportsRealtime
                      ? isEn
                        ? "Vision · Live voice"
                        : "看屏 · 实时语音"
                      : provider.region === "local"
                        ? isEn
                          ? "Local · Custom"
                          : "本地 · 自定义"
                        : isEn
                          ? "Multimodal"
                          : "多模态看屏"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Open Direct-Connect Inspector — borderless over sunlit canvas */}
        <div
          key={selected.id}
          data-halo-frame="models-inspector"
          data-halo-auto-frame="true"
          data-halo-hover-frame="true"
          data-halo-frame-pad="16"
          data-halo-frame-radius="18"
          data-halo-frame-label-zh="已框选"
          data-halo-frame-label-en="Selected"
          className="halo-view-enter flex flex-col justify-between rounded-2xl py-2 lg:col-span-6"
        >
          <div>
            {/* Open Animated Mac -> Direct Connection -> Provider Signal Line */}
            <div className="pb-4">
              <div className="flex items-center justify-between gap-3 font-mono text-[12.5px]">
                <span className="inline-flex items-center gap-2 text-ink">
                  <HaloPointerMark className="h-4 w-4 text-ink" />
                  <span>{isEn ? "Your Mac" : "你的 Mac"}</span>
                </span>

                {/* Animated signal stream */}
                <div className="relative mx-2 h-[1.5px] flex-1 overflow-hidden rounded-full bg-[#236c4e]/18">
                  <span className="halo-signal-pulse absolute inset-y-0 left-0 w-1/3 rounded-full bg-gradient-to-r from-transparent via-[#236c4e]/85 to-transparent" />
                </div>

                <span className="inline-flex items-center gap-1.5 text-ink">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#236c4e]" />
                  <span>{selected.shortName}</span>
                </span>
              </div>
              <p className="mt-2.5 text-center text-[12.5px] text-ink-muted">
                {selected.region === "local"
                  ? isEn
                    ? "Local or custom service · Never routed through us"
                    : "本地运行或自定义服务 · 不经中转"
                  : isEn
                    ? "Direct connection · Keys stay on Mac"
                    : "直连官方服务 · 密钥仅存本机"}
              </p>
            </div>

            <div className="mt-6 flex items-baseline justify-between gap-4">
              <h3 className="text-[19px] font-semibold tracking-[-0.02em] text-ink">
                {selected.name}
              </h3>
              <span className="inline-flex items-center gap-1.5 text-[13px] text-[#236c4e]">
                {selected.supportsRealtime ? (
                  <MicIcon className="h-3.5 w-3.5" />
                ) : (
                  <EyeIcon className="h-3.5 w-3.5" />
                )}
                <span>
                  {selected.supportsRealtime
                    ? isEn
                      ? "Screen view + Live voice"
                      : "看屏 + 实时语音"
                    : selected.region === "local"
                      ? isEn
                        ? "Local & custom"
                        : "本地与自定义"
                      : isEn
                        ? "Multimodal view"
                        : "多模态看屏"}
                </span>
              </span>
            </div>

            <dl className="mt-5 space-y-3.5 text-[14.5px]">
              <div className="flex items-center justify-between gap-4">
                <dt className="text-ink-muted">{dict.modelsSection.capabilitiesLabel}</dt>
                <dd className={selected.supportsRealtime ? "text-[#236c4e]" : "text-ink"}>
                  {selected.supportsRealtime
                    ? isEn
                      ? "Screen actions & live voice"
                      : "看屏操作 + 实时语音"
                    : isEn
                      ? "Screen actions & Q&A"
                      : "看屏操作与问答"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-ink-muted">{dict.modelsSection.modelChoiceLabel}</dt>
                <dd className="text-ink">
                  {selected.region === "local"
                    ? isEn
                      ? "Local or custom service"
                      : "本地模型与自定义服务"
                    : isEn
                      ? "Any model on your key"
                      : "自由切换该平台任意模型"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-ink-muted">{dict.modelsSection.connectionLabel}</dt>
                <dd className="text-ink-secondary">
                  {selected.region === "local"
                    ? isEn
                      ? "Local or custom service"
                      : "本地运行或自定义服务"
                    : isEn
                      ? "Direct · Keys stay on Mac"
                      : "官方直连 · 密钥仅存本机"}
                </dd>
              </div>
            </dl>
          </div>

          <p className="mt-8 inline-flex items-center gap-2 text-[13.5px] leading-relaxed text-ink-muted">
            <LockIcon className="h-3.5 w-3.5 shrink-0 text-[#236c4e]" />
            <span>{dict.modelsSection.privacyNote}</span>
          </p>
        </div>
      </div>
    </section>
  );
}
