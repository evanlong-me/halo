import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");

const POINTER_PATH =
  "M8.21 13.34L6.39 6.90C6.29 6.51 6.51 6.12 6.89 6.01C7.04 5.96 7.21 5.97 7.35 6.03L19.16 10.73C19.53 10.88 19.71 11.30 19.56 11.67C19.48 11.88 19.30 12.03 19.08 12.09L13.63 13.60C13.46 13.65 13.33 13.77 13.26 13.93L11.20 19.20C11.05 19.57 10.63 19.75 10.26 19.60C10.05 19.52 9.89 19.35 9.83 19.13Z";

const emailLogoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 64 64" fill="none">
  <defs>
    <linearGradient id="bg" x1="32" y1="0" x2="32" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1E1E26"/>
      <stop offset="100%" stop-color="#09090C"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="0%" r="80%">
      <stop offset="0%" stop-color="#FF6363" stop-opacity="0.36"/>
      <stop offset="100%" stop-color="#FF6363" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#bg)" stroke="#32323D" stroke-width="1.5"/>
  <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#glow)"/>
  <g transform="translate(12, 12) scale(1.6667)">
    <path d="${POINTER_PATH}" fill="#F5F5F7"/>
  </g>
</svg>`;

function buildOgSvg(locale) {
  const isEn = locale === "en";
  const fontStack = isEn
    ? "Helvetica Neue, Inter, Arial, sans-serif"
    : "PingFang SC, Hiragino Sans GB, Helvetica Neue, sans-serif";
  const title = isEn ? "Your Mac, commanded in one line" : "你的 Mac，一句话接管";
  const subtitle = isEn
    ? "Native AppKit command bar &amp; click-through visual overlay for macOS."
    : "原生 AppKit 悬浮指令栏与全屏视觉标注层 · 首批种子用户招募";
  const cmdText = isEn
    ? "Archive desktop screenshots by month and inspect power usage"
    : "把桌面截屏按月份归档，并汇报最耗电的应用";
  const footerLeft = isEn
    ? "halo.evanlong.me · Native Rust &amp; AppKit"
    : "halo.evanlong.me · Native Rust 与 AppKit";
  const footerRight = isEn ? "Seed Waitlist Open" : "种子用户候补开放中";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" fill="none">
  <defs>
    <radialGradient id="crimsonGlow" cx="50%" cy="22%" r="62%">
      <stop offset="0%" stop-color="#FF5454" stop-opacity="0.32"/>
      <stop offset="45%" stop-color="#FF7854" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#070709" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="panelBg" x1="600" y1="305" x2="600" y2="540" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#17171E"/>
      <stop offset="100%" stop-color="#0E0E13"/>
    </linearGradient>
    <linearGradient id="topStroke" x1="160" y1="305" x2="1040" y2="305" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.06"/>
      <stop offset="50%" stop-color="#FFFFFF" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.06"/>
    </linearGradient>
  </defs>

  <rect width="1200" height="630" fill="#070709"/>
  <rect width="1200" height="630" fill="url(#crimsonGlow)"/>

  <!-- Subtle architectural grid lines -->
  <line x1="120" y1="0" x2="120" y2="630" stroke="#FFFFFF" stroke-opacity="0.04" stroke-width="1"/>
  <line x1="1080" y1="0" x2="1080" y2="630" stroke="#FFFFFF" stroke-opacity="0.04" stroke-width="1"/>
  <line x1="0" y1="92" x2="1200" y2="92" stroke="#FFFFFF" stroke-opacity="0.05" stroke-width="1"/>

  <!-- Brand Lockup -->
  <g transform="translate(120, 32)">
    <rect x="0" y="0" width="34" height="34" rx="9" fill="#17171E" stroke="#FFFFFF" stroke-opacity="0.16" stroke-width="1"/>
    <g transform="translate(6.5, 6.5) scale(0.88)">
      <path d="${POINTER_PATH}" fill="#F5F5F7"/>
    </g>
    <text x="48" y="24" fill="#F5F5F7" font-family="${fontStack}" font-size="22" font-weight="700" letter-spacing="-0.5">Halo</text>
  </g>
  <text x="1080" y="56" text-anchor="end" fill="#9A9AA6" font-family="SF Mono, Menlo, monospace" font-size="15">Ctrl+Space · macOS 14+</text>

  <!-- Hero Title -->
  <text x="600" y="196" text-anchor="middle" fill="#F5F5F7" font-family="${fontStack}" font-size="${isEn ? "56" : "60"}" font-weight="700" letter-spacing="-1.6">${title}</text>
  <text x="600" y="250" text-anchor="middle" fill="#A1A1AE" font-family="${fontStack}" font-size="22" font-weight="400">${subtitle}</text>

  <!-- Floating Raycast-style Halo HUD Panel -->
  <g>
    <rect x="160" y="305" width="880" height="226" rx="18" fill="url(#panelBg)" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="1.2"/>
    <line x1="178" y1="305.5" x2="1022" y2="305.5" stroke="url(#topStroke)" stroke-width="1.5"/>

    <!-- Command Bar Row -->
    <g transform="translate(186, 326)">
      <path d="${POINTER_PATH}" fill="#F5F5F7"/>
    </g>
    <text x="224" y="346" fill="#F5F5F7" font-family="${fontStack}" font-size="20" font-weight="500">${cmdText}</text>
    <rect x="944" y="322" width="72" height="32" rx="8" fill="#F5F5F7"/>
    <text x="980" y="343" text-anchor="middle" fill="#09090B" font-family="${fontStack}" font-size="14" font-weight="600">${isEn ? "Run" : "执行"}</text>
    <line x1="160" y1="372" x2="1040" y2="372" stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="1"/>

    <!-- Tool Steps -->
    <circle cx="196" cy="408" r="4" fill="#34D399"/>
    <text x="216" y="413" fill="#D4D4DC" font-family="SF Mono, Menlo, monospace" font-size="15">capture_screen · Accessibility UI tree &amp; display frame ready</text>

    <circle cx="196" cy="446" r="4" fill="#FF6363"/>
    <text x="216" y="451" fill="#9A9AA6" font-family="SF Mono, Menlo, monospace" font-size="15">overlay_highlight · Control &amp; Guide modes · Local BYOK</text>

    <!-- Flush Action Footer -->
    <line x1="160" y1="482" x2="1040" y2="482" stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="1"/>
    <circle cx="192" cy="507" r="4" fill="#34D399"/>
    <text x="206" y="512" fill="#F5F5F7" font-family="SF Mono, Menlo, monospace" font-size="14" font-weight="600">Halo</text>
    <text x="264" y="512" fill="#9A9AA6" font-family="${fontStack}" font-size="14">${isEn ? "Control / Guide" : "接管 / 引导"}</text>
    <text x="1014" y="512" text-anchor="end" fill="#9A9AA6" font-family="SF Mono, Menlo, monospace" font-size="14">${isEn ? "Permissions 5/5 · Esc to stop" : "核心权限 5/5 · Esc 急停"}</text>
  </g>

  <!-- Bottom Meta -->
  <text x="120" y="586" fill="#71717E" font-family="SF Mono, Menlo, monospace" font-size="14">${footerLeft}</text>
  <text x="1080" y="586" text-anchor="end" fill="#FF6363" font-family="${fontStack}" font-size="15" font-weight="600">${footerRight}</text>
</svg>`;
}

const emailPng = new Resvg(emailLogoSvg, {
  fitTo: { mode: "width", value: 80 },
})
  .render()
  .asPng();

const ogZhPng = new Resvg(buildOgSvg("zh"), {
  fitTo: { mode: "width", value: 1200 },
  font: { loadSystemFonts: true },
})
  .render()
  .asPng();

const ogEnPng = new Resvg(buildOgSvg("en"), {
  fitTo: { mode: "width", value: 1200 },
  font: { loadSystemFonts: true },
})
  .render()
  .asPng();

const generatedModule = `// Auto-generated by scripts/generate-brand-assets.mjs — do not edit manually.
import type { Locale } from "./i18n.ts";

export const OG_IMAGE_BASE64: Record<Locale, string> = {
  zh: "${Buffer.from(ogZhPng).toString("base64")}",
  en: "${Buffer.from(ogEnPng).toString("base64")}",
};
`;

await Promise.all([
  writeFile(resolve(rootDir, "public/email-logo.png"), emailPng),
  writeFile(resolve(rootDir, "public/og-zh.png"), ogZhPng),
  writeFile(resolve(rootDir, "public/og-en.png"), ogEnPng),
  writeFile(resolve(rootDir, "lib/og-images.generated.ts"), generatedModule),
]);

console.log(
  "Generated public/email-logo.png, public/og-zh.png, public/og-en.png, and lib/og-images.generated.ts",
);
