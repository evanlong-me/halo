import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");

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

const ogJpg = buildMinimalistMeadowOgJpeg();
await writeFile(resolve(rootDir, "public/og-halo.jpg"), ogJpg);
console.log(`Generated public/og-halo.jpg (${ogJpg.length} bytes)`);
