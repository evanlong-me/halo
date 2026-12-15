"use client";

import { useState } from "react";
import { HaloPointerMark } from "./halo-logo";
import { useI18n } from "./i18n-context";

export function ModesStage() {
  const { dict, locale } = useI18n();
  const [mode, setMode] = useState<"control" | "guide">("control");
  const isControl = mode === "control";

  const title = isControl ? dict.modesSection.controlTitle : dict.modesSection.guideTitle;
  const desc = isControl ? dict.modesSection.controlDesc : dict.modesSection.guideDesc;
  const points = isControl ? dict.modesSection.controlPoints : dict.modesSection.guidePoints;

  return (
    <section
      id="modes"
      className="mx-auto max-w-[1120px] scroll-mt-20 border-t border-white/[0.07] px-5 py-20 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div className="max-w-[620px]">
          <h2 className="halo-display-gradient text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
            {dict.modesSection.heading}
          </h2>
          <p className="mt-4 text-[16px] leading-[1.65] text-ink-secondary">
            {dict.modesSection.body}
          </p>
        </div>

        {/* Connected Segmented Toggle (Non-button wall) */}
        <div
          role="tablist"
          aria-label={dict.modesSection.heading}
          className="inline-flex shrink-0 self-start rounded-xl border border-white/12 bg-white/[0.035] p-1 md:self-auto"
        >
          <button
            role="tab"
            type="button"
            aria-selected={isControl}
            onClick={() => setMode("control")}
            className={`rounded-lg px-4 py-2 text-[14px] font-medium transition-colors duration-150 ${
              isControl
                ? "bg-ink text-[#09090b]"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            {dict.modesSection.controlTab}
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={!isControl}
            onClick={() => setMode("guide")}
            className={`rounded-lg px-4 py-2 text-[14px] font-medium transition-colors duration-150 ${
              !isControl
                ? "bg-ink text-[#09090b]"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            {dict.modesSection.guideTab}
          </button>
        </div>
      </div>

      {/* Asymmetric Split Stage */}
      <div className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="halo-bento-tile flex flex-col justify-between rounded-2xl p-6 sm:p-8 lg:col-span-5">
          <div>
            <h3 className="text-[16px] font-semibold text-ink">{title}</h3>
            <p className="mt-3 text-[16px] leading-[1.65] text-ink-secondary">{desc}</p>
            <ul className="mt-6 space-y-3.5 text-[16px] leading-[1.55] text-ink-secondary">
              {points.map((pt, idx) => (
                <li key={idx} className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className={`mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                      isControl ? "bg-[#ff6363]" : "bg-ink"
                    }`}
                  />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-8 border-t border-white/[0.08] pt-4 font-mono text-[14px] text-ink-muted">
            {isControl
              ? dict.modesSection.guardCaption
              : locale === "en"
                ? "Overlay pointerEvents: none · 0 synthetic clicks"
                : "全屏点击穿透 · 零模拟键鼠事件"}
          </div>
        </div>

        {/* Live Architectural Visual Surface */}
        <div className="halo-bento-tile relative overflow-hidden rounded-2xl p-6 sm:p-8 lg:col-span-7">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 right-0 h-64 w-64 rounded-full blur-3xl transition-opacity duration-300"
            style={{
              background: isControl
                ? "radial-gradient(circle, rgba(255,99,99,0.22) 0%, transparent 72%)"
                : "radial-gradient(circle, rgba(255,255,255,0.14) 0%, transparent 72%)",
            }}
          />

          {isControl ? (
            <div className="relative flex h-full flex-col justify-between gap-6">
              {/* Native Execution Pipeline Visual */}
              <div className="space-y-3 font-mono text-[14px]">
                <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 text-ink-secondary">
                  <span>{locale === "en" ? "Native macOS Execution Pipeline" : "原生 macOS 执行管线"}</span>
                  <span className="text-emerald">CGEvent + AXUIElement</span>
                </div>

                <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
                  <div className="border-l-2 border-[#ff6363] pl-3.5">
                    <p className="text-ink">1. observe_screen()</p>
                    <p className="mt-1 font-sans text-[14px] text-ink-secondary">
                      {locale === "en"
                        ? "Captures display frame & native Accessibility tree."
                        : "抓取屏幕画面与原生辅助功能 UI 树。"}
                    </p>
                  </div>
                  <div className="border-l-2 border-white/25 pl-3.5">
                    <p className="text-ink">2. act_or_script()</p>
                    <p className="mt-1 font-sans text-[14px] text-ink-secondary">
                      {locale === "en"
                        ? "Executes clicks, AppleScript, or zsh tools."
                        : "执行精准点击、AppleScript 或 zsh 命令。"}
                    </p>
                  </div>
                  <div className="border-l-2 border-emerald pl-3.5">
                    <p className="text-ink">3. cursor_daemon</p>
                    <p className="mt-1 font-sans text-[14px] text-ink-secondary">
                      {locale === "en"
                        ? "Hardware cursor guard pauses on user movement."
                        : "Rust 守护进程监听物理位移，动鼠标立刻停手。"}
                    </p>
                  </div>
                  <div className="border-l-2 border-white/25 pl-3.5">
                    <p className="text-ink">4. keymap(Esc)</p>
                    <p className="mt-1 font-sans text-[14px] text-ink-secondary">
                      {locale === "en"
                        ? "Global emergency stop cancels active step."
                        : "全局 Esc 一键急停，瞬间中断当前任务。"}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-white/[0.08] pt-4 text-[14px] text-ink-secondary">
                <span className="inline-flex items-center gap-2">
                  <HaloPointerMark className="h-4 w-4 text-ink" />
                  <span>{locale === "en" ? "Rust FFI · Native AppKit" : "Rust 原生扩展 · AppKit"}</span>
                </span>
                <span className="font-mono text-ink-muted">Esc · Stop</span>
              </div>
            </div>
          ) : (
            <div className="relative flex h-full flex-col justify-between gap-6">
              {/* Click-through Overlay Layer Visual */}
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 font-mono text-[14px] text-ink-secondary">
                <span>{locale === "en" ? "Click-through Overlay Canvas" : "全屏点击穿透标注层"}</span>
                <span className="text-ink">level: aboveDock</span>
              </div>

              <div className="relative flex min-h-[172px] flex-col justify-center rounded-xl border border-white/[0.08] bg-[#09090d] p-5">
                <div className="flex items-center justify-between border-b border-white/[0.06] pb-3 text-[14px] text-ink-muted">
                  <span>{locale === "en" ? "Any macOS App Window" : "任意 macOS 应用窗口"}</span>
                  <span className="font-mono">x: 842 y: 318</span>
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="h-2.5 w-36 rounded bg-white/12" />
                    <div className="h-2.5 w-24 rounded bg-white/[0.06]" />
                  </div>

                  <div className="relative flex flex-col items-end gap-2">
                    <span className="rounded-lg border border-white/18 bg-[#121218] px-3 py-1 text-[14px] font-medium text-ink">
                      {locale === "en" ? "Click Export Archive here" : "点击这里导出归档包"}
                    </span>
                    <div className="halo-overlay-ring rounded-xl border-2 border-white bg-white/[0.08] px-4 py-2 text-[14px] font-semibold text-ink">
                      {locale === "en" ? "Export Archive" : "导出归档"}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-white/[0.08] pt-4 text-[14px] text-ink-secondary">
                <span>
                  {locale === "en"
                    ? "Your clicks pass directly to the window underneath"
                    : "高亮期间你的每一次点击直接穿透到下方真实应用"}
                </span>
                <span className="font-mono text-ink-muted">Read-only</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
