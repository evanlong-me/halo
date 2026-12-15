"use client";

import { useState } from "react";
import { HaloPointerMark } from "./halo-logo";
import { useI18n } from "./i18n-context";

export function HeroCommandStage() {
  const { dict } = useI18n();
  const [activeId, setActiveId] = useState<"control" | "guide" | "trajectory">("control");

  const active =
    dict.demo.scenarios.find((s) => s.id === activeId) ?? dict.demo.scenarios[0]!;

  return (
    <div className="relative mx-auto mt-12 w-full max-w-[860px] sm:mt-14">
      {/* Raycast-signature crimson/coral radial backlight bloom behind the floating HUD */}
      <div
        aria-hidden="true"
        className="halo-stage-bloom pointer-events-none absolute inset-x-0 -top-8 -bottom-6 z-0 rounded-[40px] sm:-inset-x-10 sm:-top-10"
      />

      {/* Concentric macOS AppKit hudWindow floating panel */}
      <div className="halo-glass-panel relative z-10 overflow-hidden rounded-[20px]">
        {/* Flush Top Command Input Row */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <HaloPointerMark className="h-[19px] w-[19px] shrink-0 text-ink" />
            <p className="truncate text-[15px] font-medium text-ink sm:text-[16px]">
              {active.command}
            </p>
          </div>
          <div className="hidden shrink-0 items-center gap-2 sm:flex">
            <kbd className="rounded-md border border-white/12 bg-white/[0.05] px-2 py-0.5 font-mono text-[13px] text-ink-secondary">
              ⌃ Space
            </kbd>
          </div>
        </div>

        {/* Interactive Scenario Selector Strip (Raycast command tabs) */}
        <div
          role="tablist"
          aria-label={dict.hero.shortcutHint}
          className="grid grid-cols-1 border-b border-white/[0.06] bg-white/[0.015] sm:grid-cols-3"
        >
          {dict.demo.scenarios.map((scenario, idx) => {
            const selected = scenario.id === active.id;
            return (
              <button
                key={scenario.id}
                role="tab"
                type="button"
                aria-selected={selected}
                onClick={() => setActiveId(scenario.id)}
                className={`flex items-center justify-between gap-3 px-4 py-3 text-left transition-colors duration-150 sm:px-5 ${
                  idx > 0 ? "border-t border-white/[0.06] sm:border-t-0 sm:border-l" : ""
                } ${
                  selected
                    ? "bg-white/[0.07] text-ink"
                    : "text-ink-secondary hover:bg-white/[0.03] hover:text-ink"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5 truncate text-[14px] font-medium">
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-150 ${
                      selected ? "bg-[#ff6363]" : "bg-white/25"
                    }`}
                  />
                  <span className="truncate">{scenario.label}</span>
                </span>
                <span className="shrink-0 font-mono text-[13px] text-ink-muted">{scenario.hint}</span>
              </button>
            );
          })}
        </div>

        {/* Live Trajectory / Visual Overlay Viewport */}
        <div className="min-h-[250px] px-4 py-4 sm:min-h-[268px] sm:px-6 sm:py-5">
          <div className="space-y-3.5">
            {active.steps.map((step, index) => (
              <div
                key={`${active.id}-${index}`}
                className={
                  step.kind === "assistant"
                    ? "border-t border-white/[0.07] pt-3.5"
                    : "flex items-start gap-3"
                }
              >
                {step.kind === "tool" ? (
                  <>
                    <span
                      aria-hidden="true"
                      className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="break-words font-mono text-[14px] text-ink">{step.title}</p>
                      {step.detail ? (
                        <p className="mt-0.5 break-words text-[14px] leading-relaxed text-ink-secondary">
                          {step.detail}
                        </p>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <p className="text-[15px] leading-relaxed text-ink sm:text-[16px]">
                    {step.title}
                  </p>
                )}
              </div>
            ))}
          </div>

          {/* Click-through macOS Visual Annotation Overlay Preview when Guide scenario is active */}
          {active.overlayCallout ? (
            <div className="relative mt-5 overflow-hidden rounded-xl border border-white/10 bg-[#0a0a0f] p-4 sm:p-5">
              <div className="flex items-center justify-between border-b border-white/[0.06] pb-3">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                  <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                  <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                  <span className="ml-2 text-[14px] text-ink-secondary">
                    {active.overlayCallout.targetApp}
                  </span>
                </div>
                <span className="font-mono text-[13px] text-ink-muted">
                  {active.overlayCallout.ringCaption}
                </span>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <HaloPointerMark framed />
                  <span className="text-[15px] font-medium text-ink">
                    {active.overlayCallout.targetTitle}
                  </span>
                </div>

                {/* Translucent click-through ring + floating step bubble */}
                <div className="relative flex items-center gap-3">
                  <div className="rounded-lg border border-white/16 bg-[#0d0d12]/95 px-3 py-1.5 text-[14px] font-medium text-ink shadow-[0_8px_24px_rgba(0,0,0,0.6)]">
                    {active.overlayCallout.stepLabel}
                  </div>
                  <div className="halo-overlay-ring flex h-9 w-16 items-center justify-end rounded-full border-2 border-white bg-white/10 p-1">
                    <span className="h-6 w-6 rounded-full bg-emerald shadow-sm" />
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Authentic Raycast/Halo Flush Bottom Action Footer Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-white/[0.025] px-4 py-3 text-[14px] sm:px-5">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-2 font-semibold text-ink">
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald" />
              Halo
            </span>
            <span aria-hidden="true" className="h-3.5 w-px bg-white/12" />
            <span className="inline-flex items-center gap-2 text-ink-secondary">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  active.mode === "control" ? "bg-[#ff6363]" : "bg-ink-secondary"
                }`}
              />
              {active.mode === "control" ? dict.demo.modeControl : dict.demo.modeGuide}
            </span>
            <span aria-hidden="true" className="hidden h-3.5 w-px bg-white/12 md:inline-block" />
            <span className="hidden text-ink-muted md:inline">{active.status}</span>
          </div>

          <div className="flex items-center gap-3 font-mono text-[13px] text-ink-secondary">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald" />
              {dict.demo.footerPermissions}
            </span>
            <span aria-hidden="true" className="h-3.5 w-px bg-white/12" />
            <span className="text-ink-muted">{dict.demo.footerSettings}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
