"use client";

import { useState } from "react";
import { EyeIcon, HaloPointerMark, ShieldIcon, TerminalIcon } from "./halo-logo";
import { useI18n } from "./i18n-context";

export function ModesStage() {
  const { dict, locale } = useI18n();
  const [mode, setMode] = useState<"control" | "guide">("control");
  const isControl = mode === "control";
  const isEn = locale === "en";

  const title = isControl ? dict.modesSection.controlTitle : dict.modesSection.guideTitle;
  const desc = isControl ? dict.modesSection.controlDesc : dict.modesSection.guideDesc;
  const points = isControl ? dict.modesSection.controlPoints : dict.modesSection.guidePoints;

  return (
    <section
      id="modes"
      className="mx-auto max-w-[1080px] scroll-mt-20 border-t border-white/[0.06] px-4 py-20 sm:px-8 sm:py-28"
    >
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div className="max-w-[600px]">
          <h2 className="halo-display-gradient text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]">
            {dict.modesSection.heading}
          </h2>
          <p className="mt-4 text-[16px] leading-[1.68] text-ink-secondary">
            {dict.modesSection.body}
          </p>
        </div>

        {/* Silky smooth sliding segmented control */}
        <div
          role="tablist"
          aria-label={dict.modesSection.heading}
          className="relative grid shrink-0 grid-cols-2 self-start rounded-xl bg-white/[0.05] p-1 md:self-auto"
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-lg bg-ink transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{
              transform: isControl ? "translateX(0)" : "translateX(100%)",
            }}
          />
          <button
            role="tab"
            type="button"
            aria-selected={isControl}
            onClick={() => setMode("control")}
            className={`relative z-10 min-w-[116px] rounded-lg px-4 py-2 text-center text-[14px] font-medium transition-colors duration-200 ${
              isControl ? "text-[#09090b]" : "text-ink-secondary hover:text-ink"
            }`}
          >
            {dict.modesSection.controlTab}
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={!isControl}
            onClick={() => setMode("guide")}
            className={`relative z-10 min-w-[116px] rounded-lg px-4 py-2 text-center text-[14px] font-medium transition-colors duration-200 ${
              !isControl ? "text-[#09090b]" : "text-ink-secondary hover:text-ink"
            }`}
          >
            {dict.modesSection.guideTab}
          </button>
        </div>
      </div>

      {/* Containerless Asymmetric Split — zero outer boxes, whisper-thin structural hairlines */}
      <div className="mt-14 grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-0">
        <div
          key={`copy-${mode}`}
          className="halo-view-enter flex flex-col justify-between lg:col-span-5 lg:border-r lg:border-white/[0.06] lg:pr-10"
        >
          <div>
            <h3 className="text-[16px] font-semibold text-ink">{title}</h3>
            <p className="mt-3 text-[16px] leading-[1.68] text-ink-secondary">{desc}</p>
            <ul className="mt-7 space-y-4 text-[16px] leading-[1.58] text-ink-secondary">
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

          <div className="mt-10 flex items-center gap-2.5 border-t border-white/[0.06] pt-5 font-mono text-[14px] text-ink-muted">
            {isControl ? (
              <ShieldIcon className="h-3.5 w-3.5 text-[#ff6363]" />
            ) : (
              <EyeIcon className="h-3.5 w-3.5 text-ink-secondary" />
            )}
            <span>
              {isControl
                ? dict.modesSection.guardCaption
                : isEn
                  ? "Overlay pointerEvents: none · 0 synthetic clicks"
                  : "全屏点击穿透 · 零模拟键鼠事件"}
            </span>
          </div>
        </div>

        {/* Ambient Visual Stage — smooth organic light, zero clunky bevel box */}
        <div className="relative overflow-hidden lg:col-span-7 lg:pl-10">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-20 right-0 h-72 w-72 rounded-full blur-3xl transition-opacity duration-500"
            style={{
              background: isControl
                ? "radial-gradient(circle, rgba(255,99,99,0.18) 0%, transparent 72%)"
                : "radial-gradient(circle, rgba(255,255,255,0.10) 0%, transparent 72%)",
            }}
          />

          {isControl ? (
            <div key="visual-control" className="halo-view-enter relative flex h-full flex-col justify-between gap-8">
              <div className="divide-y divide-white/[0.06] font-mono text-[14px]">
                <div className="flex items-center justify-between pb-4 text-ink-muted">
                  <span className="inline-flex items-center gap-2">
                    <TerminalIcon className="h-3.5 w-3.5" />
                    {isEn ? "Native execution chain" : "原生 macOS 执行链路"}
                  </span>
                  <span className="text-emerald">CGEvent + AXUIElement</span>
                </div>

                <div className="grid grid-cols-1 gap-6 py-6 sm:grid-cols-2">
                  <div>
                    <p className="text-ink">observe_screen()</p>
                    <p className="mt-1.5 font-sans text-[14px] leading-relaxed text-ink-secondary">
                      {isEn
                        ? "Captures display frames and native macOS Accessibility tree."
                        : "抓取屏幕画面与原生辅助功能 UI 树。"}
                    </p>
                  </div>
                  <div>
                    <p className="text-ink">act_or_script()</p>
                    <p className="mt-1.5 font-sans text-[14px] leading-relaxed text-ink-secondary">
                      {isEn
                        ? "Runs precise clicks, AppleScript, and zsh workflows."
                        : "执行精准点击、AppleScript 或 zsh 命令。"}
                    </p>
                  </div>
                  <div>
                    <p className="text-ink">cursor_daemon.rs</p>
                    <p className="mt-1.5 font-sans text-[14px] leading-relaxed text-ink-secondary">
                      {isEn
                        ? "Hardware cursor guard pauses the moment you move your mouse."
                        : "独立 Rust 守护进程监听物理位移，动鼠标立刻停手。"}
                    </p>
                  </div>
                  <div>
                    <p className="text-ink">keymap(Esc)</p>
                    <p className="mt-1.5 font-sans text-[14px] leading-relaxed text-ink-secondary">
                      {isEn
                        ? "Global emergency stop halts active steps in milliseconds."
                        : "全局 Esc 一键急停，毫秒中断当前任务。"}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-white/[0.06] pt-5 text-[14px] text-ink-muted">
                <span className="inline-flex items-center gap-2 text-ink-secondary">
                  <HaloPointerMark className="h-4 w-4 text-ink" />
                  <span>{isEn ? "Native Rust FFI · AppKit" : "Rust 原生扩展 · AppKit"}</span>
                </span>
                <span className="font-mono">Esc · Stop</span>
              </div>
            </div>
          ) : (
            <div key="visual-guide" className="halo-view-enter relative flex h-full flex-col justify-between gap-8">
              <div className="flex items-center justify-between border-b border-white/[0.06] pb-4 font-mono text-[14px] text-ink-muted">
                <span>{isEn ? "Click-through overlay window" : "全屏点击穿透标注层"}</span>
                <span className="text-ink-secondary">level: aboveDock</span>
              </div>

              {/* Authentic App.tsx translucent white highlight ring over dark macOS surface */}
              <div className="relative flex min-h-[196px] flex-col justify-center rounded-2xl bg-white/[0.025] p-6">
                <div className="flex items-center justify-between border-b border-white/[0.06] pb-3.5 text-[14px] text-ink-muted">
                  <span>{isEn ? "System Settings · Privacy & Security" : "系统设置 · 隐私与安全性"}</span>
                  <span className="font-mono">pointerEvents: none</span>
                </div>

                <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <HaloPointerMark className="h-5 w-5 text-ink" />
                    <span className="text-[16px] font-medium text-ink">Halo.app</span>
                  </div>

                  <div className="flex flex-col items-end gap-2">
                    <span className="rounded-[7px] bg-[#0F0F12]/90 px-3 py-1 font-mono text-[13px] font-medium text-ink">
                      {isEn ? "Step 1: Toggle switch on" : "第 1 步：点击开启权限开关"}
                    </span>
                    <div className="halo-overlay-ring flex h-10 w-18 items-center justify-end rounded-full border-[1.5px] border-white bg-white/[0.08] p-1">
                      <span className="h-7 w-7 rounded-full bg-emerald" />
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-white/[0.06] pt-5 text-[14px] text-ink-muted">
                <span>
                  {isEn
                    ? "Your clicks pass straight through to the real app underneath"
                    : "高亮期间你的每一次点击直接穿透到下方真实应用"}
                </span>
                <span className="font-mono">Read-only</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
