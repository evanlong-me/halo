import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");

const POINTER_PATH =
  "M8.21 13.34L6.39 6.90C6.29 6.51 6.51 6.12 6.89 6.01C7.04 5.96 7.21 5.97 7.35 6.03L19.16 10.73C19.53 10.88 19.71 11.30 19.56 11.67C19.48 11.88 19.30 12.03 19.08 12.09L13.63 13.60C13.46 13.65 13.33 13.77 13.26 13.93L11.20 19.20C11.05 19.57 10.63 19.75 10.26 19.60C10.05 19.52 9.89 19.35 9.83 19.13Z";

const emailLogoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 24 24" fill="none">
  <path d="${POINTER_PATH}" fill="#F5F5F7"/>
</svg>`;

const emailLogoDarkSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 24 24" fill="none">
  <path d="${POINTER_PATH}" fill="#171C19"/>
</svg>`;

function buildOgSvg(locale) {
  const isEn = locale === "en";
  const fontStack = isEn
    ? "Helvetica Neue, Inter, Arial, sans-serif"
    : "PingFang SC, Hiragino Sans GB, Helvetica Neue, sans-serif";
  const title = isEn ? "Your Mac, commanded in one line" : "你的 Mac，一句话接管";
  const subtitle = isEn
    ? "Fast, token-light screen assistance · Native macOS assistant."
    : "极速响应，大幅省 Token · 原生 macOS 桌面智能助手";
  const promptText = isEn ? "Type a command to launch a new agent…" : "输入指令，启动新 Agent…";
  const footerLeft = isEn
    ? "halo.evanlong.me · Priority beta access · First 100 get 50% off"
    : "halo.evanlong.me · 优先内测资格 · 前 100 位赠 50% 永不过期折扣券";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" fill="none">
  <defs>
    <radialGradient id="aurora" cx="50%" cy="18%" r="64%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.16"/>
      <stop offset="48%" stop-color="#D4D8E4" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="#050507" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="hudGlow" cx="50%" cy="68%" r="45%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.09"/>
      <stop offset="100%" stop-color="#050507" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <rect width="1200" height="630" fill="#050507"/>
  <rect width="1200" height="630" fill="url(#aurora)"/>
  <rect width="1200" height="630" fill="url(#hudGlow)"/>

  <!-- Borderless Pointer Brand Lockup -->
  <g transform="translate(104, 42)">
    <g transform="scale(1.15)">
      <path d="${POINTER_PATH}" fill="#F5F5F7"/>
    </g>
    <text x="38" y="21" fill="#F5F5F7" font-family="${fontStack}" font-size="22" font-weight="600" letter-spacing="-0.5">Halo</text>
  </g>
  <text x="1096" y="62" text-anchor="end" fill="#8A8A98" font-family="SF Mono, Menlo, monospace" font-size="14">Ctrl+Space · macOS 14+</text>

  <!-- Hero Title -->
  <text x="600" y="186" text-anchor="middle" fill="#F5F5F7" font-family="${fontStack}" font-size="${isEn ? "56" : "60"}" font-weight="700" letter-spacing="-1.6">${title}</text>
  <text x="600" y="236" text-anchor="middle" fill="#9A9AA8" font-family="${fontStack}" font-size="21" font-weight="400">${subtitle}</text>

  <!-- Faithful Containerless Halo macOS HUD Window -->
  <g>
    <rect x="260" y="286" width="680" height="252" rx="16" fill="#0F0F12" fill-opacity="0.92" stroke="#FFFFFF" stroke-opacity="0.13" stroke-width="1"/>
    <!-- Flush Top Command Bar -->
    <g transform="translate(284, 304) scale(0.85)">
      <path d="${POINTER_PATH}" fill="#F5F5F7"/>
    </g>
    <text x="316" y="321" fill="#71717A" font-family="${fontStack}" font-size="16">${promptText}</text>
    <rect x="854" y="301" width="66" height="28" rx="7" fill="#FFFFFF" fill-opacity="0.08"/>
    <text x="887" y="320" text-anchor="middle" fill="#A1A1AA" font-family="${fontStack}" font-size="13">${isEn ? "Send" : "发送"}</text>
    <line x1="260" y1="344" x2="940" y2="344" stroke="#FFFFFF" stroke-opacity="0.085" stroke-width="1"/>

    <!-- Section: Quick Prompts -->
    <text x="284" y="370" fill="#71717A" font-family="${fontStack}" font-size="12" font-weight="500">${isEn ? "Minimalist Mac Desktop Agent" : "极简 Mac 桌面操控助手"}</text>
    <text x="916" y="370" text-anchor="end" fill="#4B4B55" font-family="SF Mono, Menlo, monospace" font-size="12">Ctrl+Space · Esc</text>

    <rect x="272" y="382" width="656" height="36" rx="8" fill="#FFFFFF" fill-opacity="0.075"/>
    <text x="292" y="405" fill="#F5F5F7" font-family="${fontStack}" font-size="14">${isEn ? "Inspect system resource usage and top power apps" : "查看当前系统资源占用与最耗电应用"}</text>
    <text x="908" y="405" text-anchor="end" fill="#71717A" font-family="${fontStack}" font-size="12">${isEn ? "System" : "系统"}</text>

    <text x="292" y="440" fill="#D4D4D8" font-family="${fontStack}" font-size="14">${isEn ? "Summarize what is currently open on my screen" : "总结我当前屏幕上打开的内容"}</text>
    <text x="908" y="440" text-anchor="end" fill="#71717A" font-family="${fontStack}" font-size="12">${isEn ? "Vision" : "视觉"}</text>

    <text x="292" y="474" fill="#D4D4D8" font-family="${fontStack}" font-size="14">${isEn ? "Organize desktop screenshots and temporary files" : "整理桌面上的截屏与临时文件"}</text>
    <text x="908" y="474" text-anchor="end" fill="#71717A" font-family="${fontStack}" font-size="12">${isEn ? "Automation" : "自动化"}</text>

    <!-- Flush Action Footer Bar -->
    <line x1="260" y1="494" x2="940" y2="494" stroke="#FFFFFF" stroke-opacity="0.085" stroke-width="1"/>
    <rect x="261" y="495" width="678" height="42" rx="15" fill="#FFFFFF" fill-opacity="0.03"/>
    <circle cx="284" cy="516" r="3.5" fill="#34D399"/>
    <text x="296" y="520" fill="#F5F5F7" font-family="SF Mono, Menlo, monospace" font-size="13" font-weight="600">Halo</text>
    <line x1="342" y1="509" x2="342" y2="523" stroke="#FFFFFF" stroke-opacity="0.1" stroke-width="1"/>
    <circle cx="358" cy="516" r="3" fill="#F5F5F7"/>
    <text x="369" y="520" fill="#F5F5F7" font-family="${fontStack}" font-size="13">${isEn ? "Control" : "接管"}</text>
    <text x="916" y="520" text-anchor="end" fill="#A1A1AA" font-family="SF Mono, Menlo, monospace" font-size="13">${isEn ? "Permissions 4/4 · Settings" : "权限 4/4 · 设置"}</text>
  </g>

  <!-- Bottom Meta -->
  <text x="600" y="586" text-anchor="middle" fill="#8A8A98" font-family="${fontStack}" font-size="14">${footerLeft}</text>
</svg>`;
}

const emailPng = new Resvg(emailLogoSvg, {
  fitTo: { mode: "width", value: 80 },
})
  .render()
  .asPng();

const emailDarkPng = new Resvg(emailLogoDarkSvg, {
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
  writeFile(resolve(rootDir, "public/email-logo-dark.png"), emailDarkPng),
  writeFile(resolve(rootDir, "public/og-zh.png"), ogZhPng),
  writeFile(resolve(rootDir, "public/og-en.png"), ogEnPng),
  writeFile(resolve(rootDir, "lib/og-images.generated.ts"), generatedModule),
]);

console.log(
  "Generated public/email-logo.png, public/email-logo-dark.png, public/og-zh.png, public/og-en.png, and lib/og-images.generated.ts",
);
