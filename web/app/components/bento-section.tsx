import { getDictionary } from "@/lib/dictionaries";
import type { Locale } from "@/lib/i18n";
import { MicIcon, RefreshIcon, ShieldIcon, ZapIcon } from "./halo-logo";
import { SkyBackdrop } from "./sky-backdrop";

/**
 * Full-bleed Sunlit Wildflower Meadow & Pale Sky showcase:
 * Highlights Halo's everyday user benefits: fast & token-light operation,
 * Right-Option push-to-talk & instant pause, minimal 4-permission model, and one-click replay.
 */
export function BentoSection({ locale }: { locale: Locale }) {
  const dict = getDictionary(locale);
  const isEn = locale === "en";

  const cards = [
    {
      num: "01",
      tag: isEn ? "Fast & token-light" : "极速 · 省 Token",
      title: dict.bentoSection.nativeTitle,
      desc: dict.bentoSection.nativeDesc,
      foot: isEn
        ? "Screenshot-free speed · Fluid live view"
        : "常规免截图直达 · 复杂画面实时跟进",
    },
    {
      num: "02",
      tag: isEn ? "Voice & safety" : "语音 · 随时停手",
      title: dict.bentoSection.safetyTitle,
      desc: dict.bentoSection.safetyDesc,
      foot: isEn
        ? "Hold Right Option to talk · Move mouse or Esc to pause"
        : "右 Option 按住说话 · 动鼠标或 Esc 暂停",
    },
    {
      num: "03",
      tag: isEn ? "Minimal 4 perms" : "仅 4 项最小权限",
      title: dict.bentoSection.permissionsTitle,
      desc: dict.bentoSection.permissionsDesc,
      foot: isEn
        ? "Browser, Docs, Sheets & system apps"
        : "网页、文档、表格与本地应用全覆盖",
    },
    {
      num: "04",
      tag: isEn ? "Replayable" : "不断线 · 可复用",
      title: dict.bentoSection.trajectoriesTitle,
      desc: dict.bentoSection.trajectoriesDesc,
      foot: isEn
        ? "Long-task memory · One-click step replay"
        : "长任务全程稳记 · 操作步骤一键复用",
    },
  ] as const;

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
      {/* Airy porcelain / alpine twilight mist feathering seamlessly into surrounding sections */}
      <div
        aria-hidden="true"
        className="halo-meadow-feather-bento pointer-events-none absolute inset-0"
      />

      <div className="relative z-10 mx-auto max-w-[1160px] px-4 py-24 sm:px-8 sm:py-32">
        <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12 lg:gap-12">
          {/* Left Editorial Column */}
          <div className="lg:col-span-5">
            <h2 className="halo-display-ink text-balance text-[clamp(1.9rem,3.15vw,2.55rem)] leading-[1.12] font-bold tracking-[-0.04em]">
              {dict.bentoSection.heading}
            </h2>
            <p className="mt-5 max-w-[40ch] text-[16px] leading-[1.7] text-ink/85">
              {dict.bentoSection.body}
            </p>

            {/* Open borderless typographic shortcut strip — zero lines or pills */}
            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13.5px]">
              <span className="inline-flex items-center gap-2">
                <span className="font-mono font-medium text-ink">
                  {isEn ? "Right ⌥" : "右 Option"}
                </span>
                <span className="text-ink-secondary">
                  {isEn ? "Talk" : "说话"}
                </span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="font-mono font-medium text-ink">⌃ Space</span>
                <span className="text-ink-secondary">
                  {isEn ? "Summon" : "呼出"}
                </span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="font-mono font-medium text-ink">Esc</span>
                <span className="text-ink-secondary">
                  {isEn ? "Stop" : "停手"}
                </span>
              </span>
            </div>

            {/* Clean 4-segment minimal readiness indicator */}
            <div className="mt-8 max-w-[340px] text-[13.5px]">
              <div className="flex items-center justify-between tabular-nums">
                <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                  <ShieldIcon className="h-3.5 w-3.5 text-[#236c4e]" />
                  <span>{isEn ? "Minimal Permissions" : "精简最小权限"}</span>
                </span>
                <span className="font-mono font-medium text-ink">4 / 4</span>
              </div>
              <div className="mt-2.5 flex items-center gap-1.5" aria-hidden="true">
                {[0, 1, 2, 3].map((i) => (
                  <span
                    key={i}
                    className="h-[2px] flex-1 rounded-full bg-[#236c4e]/85"
                  />
                ))}
              </div>
              <p className="mt-2.5 text-[13px] text-ink-secondary">
                {isEn
                  ? "Accessibility · Screen · Mic · Automation"
                  : "辅助功能 · 录屏 · 麦克风 · 自动化"}
              </p>
            </div>
          </div>

          {/* Right Column: Seamless 2x2 Editorial Grid floating freely over sunlit wildflowers */}
          <div className="grid grid-cols-1 gap-x-12 gap-y-10 sm:grid-cols-2 lg:col-span-7">
            {cards.map((card) => {
              const Icon =
                card.num === "01"
                  ? ZapIcon
                  : card.num === "02"
                    ? MicIcon
                    : card.num === "03"
                      ? ShieldIcon
                      : RefreshIcon;
              return (
                <article key={card.num}>
                  <div className="flex items-center justify-between text-[12.5px] text-ink-muted">
                    <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[#236c4e]">
                      <Icon className="h-3.5 w-3.5" />
                      <span>{card.num}</span>
                    </span>
                    <span>{card.tag}</span>
                  </div>
                  <h3 className="mt-3 text-[17px] font-semibold tracking-[-0.02em] text-ink">
                    {card.title}
                  </h3>
                  <p className="mt-2 text-[15px] leading-[1.68] text-ink/82">
                    {card.desc}
                  </p>
                </article>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
