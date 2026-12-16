import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const COUPON_ID = process.env.STRIPE_HALO_COUPON_ID?.trim() || "U93wRTrD";
const TARGET_COUNT = Number(process.env.HALO_PROMO_POOL_SIZE || 100);
const CONCURRENCY = 5;
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function generateCode() {
  const bytes = randomBytes(6);
  let suffix = "";
  for (let i = 0; i < bytes.length; i += 1) {
    suffix += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return `HALO50-${suffix}`;
}

function parseStripeJson(stdout) {
  const start = stdout.indexOf("{");
  if (start === -1) throw new Error(`Unexpected Stripe CLI output: ${stdout.slice(0, 200)}`);
  return JSON.parse(stdout.slice(start));
}

async function listExistingCodes() {
  const { stdout } = await execFileAsync("stripe", [
    "promotion_codes",
    "list",
    "--live",
    "--coupon",
    COUPON_ID,
    "--limit",
    "100",
  ]);
  const parsed = parseStripeJson(stdout);
  const items = Array.isArray(parsed.data) ? parsed.data : [];
  return items
    .filter((item) => item && typeof item.id === "string" && typeof item.code === "string" && item.active !== false)
    .map((item) => ({
      id: item.id,
      code: item.code,
      created: Number(item.created || Math.floor(Date.now() / 1000)),
    }));
}

async function mintOneCode(index) {
  const code = generateCode();
  const { stdout } = await execFileAsync("stripe", [
    "promotion_codes",
    "create",
    "--live",
    "-d",
    "promotion[type]=coupon",
    "-d",
    `promotion[coupon]=${COUPON_ID}`,
    "-d",
    `code=${code}`,
    "-d",
    "max_redemptions=1",
    "-d",
    "active=true",
    "-d",
    "metadata[product]=halo",
    "-d",
    "metadata[source]=halo_waitlist_pool",
    "-d",
    `metadata[batch_index]=${index}`,
  ]);
  const parsed = parseStripeJson(stdout);
  if (typeof parsed.id !== "string" || typeof parsed.code !== "string") {
    throw new Error(`Invalid Stripe response for ${code}`);
  }
  return {
    id: parsed.id,
    code: parsed.code,
    created: Number(parsed.created || Math.floor(Date.now() / 1000)),
  };
}

async function main() {
  console.log(`Checking existing live Stripe promotion codes for coupon ${COUPON_ID}...`);
  const existing = await listExistingCodes();
  console.log(`Found ${existing.length} existing active codes on coupon ${COUPON_ID}.`);

  const needed = Math.max(0, TARGET_COUNT - existing.length);
  const allCodes = [...existing];

  if (needed > 0) {
    console.log(`Minting ${needed} new single-use never-expiring Stripe promotion codes via Stripe CLI...`);
    let nextIdx = existing.length + 1;
    let completed = 0;

    async function worker() {
      while (true) {
        const myIdx = nextIdx;
        if (myIdx > TARGET_COUNT) return;
        nextIdx += 1;
        const minted = await mintOneCode(myIdx);
        allCodes.push(minted);
        completed += 1;
        if (completed % 20 === 0 || completed === needed) {
          console.log(`Minted ${completed}/${needed} codes...`);
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, needed) }, () => worker()));
  }

  const valuesSql = allCodes
    .map(
      (item) =>
        `('${item.code.replaceAll("'", "''")}', '${item.id.replaceAll("'", "''")}', ${item.created})`,
    )
    .join(",\n");

  const sql = `INSERT OR IGNORE INTO promo_code_pool (code, stripe_promo_id, created_at) VALUES\n${valuesSql};\n`;
  const sqlFile = join(tmpdir(), `halo-promo-pool-${Date.now()}.sql`);
  await writeFile(sqlFile, sql, "utf8");

  console.log(`Seeding ${allCodes.length} live Stripe promotion codes into remote & local D1...`);
  await execFileAsync(
    "pnpm",
    ["exec", "wrangler", "d1", "execute", "halo-evanlong-me", "--remote", "--yes", `--file=${sqlFile}`],
    { cwd: new URL("..", import.meta.url) },
  );
  await execFileAsync(
    "pnpm",
    ["exec", "wrangler", "d1", "execute", "halo-evanlong-me", "--local", `--file=${sqlFile}`],
    { cwd: new URL("..", import.meta.url) },
  );

  const { stdout: countOut } = await execFileAsync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "d1",
      "execute",
      "halo-evanlong-me",
      "--remote",
      "--yes",
      "--command",
      "SELECT COUNT(*) AS available FROM promo_code_pool WHERE assigned_signup_id IS NULL;",
    ],
    { cwd: new URL("..", import.meta.url) },
  );
  console.log("Remote D1 promo pool verified:");
  console.log(countOut);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
