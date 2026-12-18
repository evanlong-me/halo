import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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

/**
 * Generates the minimalist sunlit wildflower OG image (1200x630 JPEG).
 * Served as a static CDN asset (public/og-halo.jpg) for maximum reliability across X, WeChat, Telegram, etc.
 */
function buildMinimalistMeadowOgJpeg() {
  const workDir = mkdtempSync(join(tmpdir(), "halo-og-"));
  try {
    const meadowSrc = resolve(rootDir, "public/visuals/meadow-horizon-closing.webp");
    const compositeJpgPath = join(workDir, "og.jpg");

    execFileSync("python3", [
      "-c",
      `from PIL import Image; im = Image.open(${JSON.stringify(meadowSrc)}).convert("RGB").resize((1200, 800), Image.Resampling.LANCZOS).crop((0, 170, 1200, 800)); im.save(${JSON.stringify(compositeJpgPath)}, format="JPEG", quality=88, subsampling=0, optimize=True)`,
    ]);

    return readFileSync(compositeJpgPath);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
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

const ogJpg = buildMinimalistMeadowOgJpeg();

await Promise.all([
  writeFile(resolve(rootDir, "public/email-logo.png"), emailPng),
  writeFile(resolve(rootDir, "public/email-logo-dark.png"), emailDarkPng),
  writeFile(resolve(rootDir, "public/og-halo.jpg"), ogJpg),
]);

console.log(
  `Generated public/email-logo.png, public/email-logo-dark.png, and public/og-halo.jpg (${ogJpg.length} bytes)`,
);
