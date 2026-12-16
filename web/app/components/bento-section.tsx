import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";
import {
  GlobeIcon,
  LayersIcon,
  MicIcon,
  RefreshIcon,
  ShieldIcon,
  SmartphoneIcon,
  ZapIcon,
} from "./halo-logo";
import { SkyBackdrop } from "./sky-backdrop";

/**
 * Sunlit Wildflower Meadow & Airy 12-Column Bento Grid:
 * Mathematically aligned 7/5 + 5/7 translucent mist tiles floating over wildflowers —
 * synced with Halo's real latest capabilities (pure mouse/keyboard across apps/monitors/phones,
 * 3-stage trajectory 1-click replay, custom global PTT + offline multi-voice speech, 4 permissions).
 */
export function BentoSection({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const isEn = locale === "en";

  return (
    <section
      id="architecture"
      data-halo-waypoint="architecture"
      className="relative w-full scroll-mt-24 overflow-hidden"
    >
      <SkyBackdrop
        src="/visuals/meadow-horizon-closing.webp"
        objectPosition="bottom"
        driftVariant="a"
        parallax={16}
      />
      <div
        aria-hidden="true"
        className="halo-meadow-feather-bento pointer-events-none absolute inset-0"
      />

      <div className="relative z-10 mx-auto max-w-[1160px] px-4 py-16 sm:px-8 sm:py-28">
        <div className="max-w-[540px]">
          <h2
            data-halo-anchor="architecture"
            data-halo-anchor-align="right-top"
            data-halo-whisper-zh="自定义热键开口，任务轨迹一键重跑"
            data-halo-whisper-en="Custom hotkey to speak, replay steps in 1 click"
            className="halo-display-ink inline-block text-balance text-[length:var(--text-heading)] leading-[1.12] font-semibold tracking-[-0.035em]"
          >
            {dict.bentoSection.heading}
          </h2>
          <p className="mt-3 text-[16px] leading-[1.68] text-ink/80">
            {dict.bentoSection.body}
          </p>
        </div>

        {/* Neat 12-column airy sunlit Bento grid (7+5 / 5+7) */}
        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-12">
          {/* Tile 01 (7 cols): Pure Mouse & Keyboard Across Everything on Screen */}
          <article
            data-halo-frame="bento-01"
            data-halo-auto-frame="true"
            data-halo-hover-frame="true"
            data-halo-frame-pad="6"
            data-halo-frame-radius="24"
            data-halo-frame-label-zh="聚焦 · 屏幕看得见就能操作"
            data-halo-frame-label-en="Focus · Universal screen control"
            className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl transition-colors duration-200 hover:bg-white/76 md:col-span-7 sm:p-8"
          >
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <ZapIcon className="h-3.5 w-3.5" />
                  <span>01</span>
                </span>
                <span className="text-ink-muted">{isEn ? "Universal Control" : "全场景通吃"}</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.nativeTitle}
              </h3>
              <p className="mt-2 max-w-[48ch] text-[14.5px] leading-[1.68] text-ink-secondary">
                {dict.bentoSection.nativeDesc}
              </p>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-ink-secondary">
              <span className="inline-flex items-center gap-1.5">
                <GlobeIcon className="h-3.5 w-3.5 text-[#236c4e]" />
                <span>{isEn ? "Web & Mac apps" : "浏览器与软件"}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <LayersIcon className="h-3.5 w-3.5 text-[#2d6a9f]" />
                <span>{isEn ? "Multi-monitor" : "多块外接屏"}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <SmartphoneIcon className="h-3.5 w-3.5 text-[#236c4e]" />
                <span>{isEn ? "Desktop phone windows" : "桌面手机窗口"}</span>
              </span>
            </div>
          </article>

          {/* Tile 02 (5 cols): 3-Stage Task Trajectory & 1-Click Replay */}
          <article
            data-halo-frame="bento-02"
            data-halo-hover-frame="true"
            data-halo-frame-pad="6"
            data-halo-frame-radius="24"
            data-halo-frame-label-zh="聚焦 · 三段式轨迹一键重跑"
            data-halo-frame-label-en="Focus · 1-click trajectory replay"
            className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl transition-colors duration-200 hover:bg-white/76 md:col-span-5 sm:p-8"
          >
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <RefreshIcon className="h-3.5 w-3.5" />
                  <span>02</span>
                </span>
                <span className="text-ink-muted">{isEn ? "Replayable" : "三段式复用"}</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.trajectoriesTitle}
              </h3>
              <p className="mt-2 text-[14.5px] leading-[1.68] text-ink-secondary">
                {dict.bentoSection.trajectoriesDesc}
              </p>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-2.5 font-mono text-[12.5px] text-ink-secondary">
              <span className="text-ink">{isEn ? "Intent" : "需求"}</span>
              <span className="text-ink-muted">→</span>
              <span className="text-ink">{isEn ? "Steps" : "键鼠轨迹"}</span>
              <span className="text-ink-muted">→</span>
              <span className="font-medium text-[#236c4e]">
                {isEn ? "Voice readout" : "语音播报"}
              </span>
            </div>
          </article>

          {/* Tile 03 (5 cols): Customizable Global Hotkey & Natural Voice */}
          <article
            data-halo-frame="bento-03"
            data-halo-hover-frame="true"
            data-halo-frame-pad="6"
            data-halo-frame-radius="24"
            data-halo-frame-label-zh="聚焦 · 自定义热键与离线语音"
            data-halo-frame-label-en="Focus · Custom hotkey & voice"
            className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl transition-colors duration-200 hover:bg-white/76 md:col-span-5 sm:p-8"
          >
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <MicIcon className="h-3.5 w-3.5" />
                  <span>03</span>
                </span>
                <span className="text-ink-muted">{isEn ? "Voice & Hotkey" : "热键 · 离线语音"}</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.safetyTitle}
              </h3>
              <p className="mt-2 text-[14.5px] leading-[1.68] text-ink-secondary">
                {dict.bentoSection.safetyDesc}
              </p>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[12.5px] text-ink">
              <span>
                {isEn ? "Right ⌥" : "右 Option"}{" "}
                <span className="font-sans text-ink-muted">{isEn ? "Default" : "默认"}</span>
              </span>
              <span>
                {isEn ? "Custom" : "自由录制"}{" "}
                <span className="font-sans text-ink-muted">{isEn ? "Hotkey" : "热键"}</span>
              </span>
              <span>
                Esc{" "}
                <span className="font-sans text-ink-muted">{isEn ? "Stop" : "停手"}</span>
              </span>
            </div>
          </article>

          {/* Tile 04 (7 cols): Minimal 4 Permissions + Calm Native Polish */}
          <article
            data-halo-frame="bento-04"
            data-halo-hover-frame="true"
            data-halo-frame-pad="6"
            data-halo-frame-radius="24"
            data-halo-frame-label-zh="聚焦 · 仅 4 项最小权限"
            data-halo-frame-label-en="Focus · 4 minimal permissions"
            className="flex flex-col justify-between rounded-[22px] bg-white/64 p-7 backdrop-blur-xl transition-colors duration-200 hover:bg-white/76 md:col-span-7 sm:p-8"
          >
            <div>
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#236c4e]">
                  <ShieldIcon className="h-3.5 w-3.5" />
                  <span>04</span>
                </span>
                <span className="font-mono text-ink-muted">4 / 4</span>
              </div>
              <h3 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.bentoSection.permissionsTitle}
              </h3>
              <p className="mt-2 max-w-[48ch] text-[14.5px] leading-[1.68] text-ink-secondary">
                {isEn
                  ? "No browser extensions. Subtle tactile sound effects, day/night frosted glass, and instant pause if you move your mouse."
                  : "不装浏览器插件；内置轻柔交互音效与日夜自适应毛玻璃，轻动鼠标随时停手。"}
              </p>
            </div>

            <div className="mt-7">
              <div className="flex items-center gap-1.5" aria-hidden="true">
                {[0, 1, 2, 3].map((i) => (
                  <span
                    key={i}
                    className="h-[2.5px] flex-1 rounded-full bg-[#236c4e]/80"
                  />
                ))}
              </div>
              <p className="mt-2.5 text-[12.5px] text-ink-muted">
                {isEn
                  ? "Accessibility · Screen · Mic · Automation"
                  : "辅助功能 · 录屏 · 麦克风 · 自动化"}
              </p>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
