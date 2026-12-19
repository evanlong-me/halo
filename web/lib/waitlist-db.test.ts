import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { D1DatabaseLike, D1PreparedStatementLike, KVNamespaceLike } from "./edge-cache.ts";
import {
  buildWaitlistCookie,
  claimPooledPromoCode,
  deactivateMemberByAuthToken,
  deactivateMemberByUnsubToken,
  extractWaitlistToken,
  getMemberByAuthToken,
  getWaitlistCount,
  invalidateWaitlistCountCache,
  maskEmail,
  normalizeEmail,
  prepareEmailOtp,
  setMemberPromoCode,
  updateMemberProfile,
  verifyEmailOtp,
  WAITLIST_COOKIE_NAME,
} from "./waitlist-db.ts";

function createTestD1(): D1DatabaseLike {
  const sqlite = new DatabaseSync(":memory:");
  const migrationSql = readFileSync(
    resolve(import.meta.dirname, "../migrations/0001_init_halo_waitlist.sql"),
    "utf8",
  );
  const migration2Sql = readFileSync(
    resolve(import.meta.dirname, "../migrations/0002_add_promo_code.sql"),
    "utf8",
  );
  const migration3Sql = readFileSync(
    resolve(import.meta.dirname, "../migrations/0003_add_promo_code_pool.sql"),
    "utf8",
  );
  const migration5Sql = readFileSync(
    resolve(import.meta.dirname, "../migrations/0005_beta_accounts_and_devices.sql"),
    "utf8",
  );
  sqlite.exec(migrationSql);
  sqlite.exec(migration2Sql);
  sqlite.exec(migration3Sql);
  sqlite.exec(migration5Sql);

  return {
    prepare(query: string): D1PreparedStatementLike {
      const sql = query;
      let bound: unknown[] = [];
      const stmt: D1PreparedStatementLike = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          const row = sqlite.prepare(sql).get(...(bound as never[]));
          return (row as T | undefined) ?? null;
        },
        async run() {
          const res = sqlite.prepare(sql).run(...(bound as never[]));
          return {
            success: true,
            meta: {
              changes: Number(res.changes ?? 0),
              last_row_id: Number(res.lastInsertRowid ?? 0),
            },
          };
        },
        async all<T = Record<string, unknown>>() {
          const rows = sqlite.prepare(sql).all(...(bound as never[]));
          return { success: true, results: rows as T[] };
        },
      };
      return stmt;
    },
  };
}

function createTestKv(): KVNamespaceLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

test("normalizeEmail and maskEmail", () => {
  assert.equal(normalizeEmail("  User@Example.COM "), "user@example.com");
  assert.equal(normalizeEmail("not-an-email"), null);
  assert.equal(normalizeEmail(""), null);
  assert.equal(maskEmail("alice@example.com"), "al***@example.com");
  assert.equal(maskEmail("a@b.co"), "a***@b.co");
});

test("cookie serialization and token extraction", () => {
  const token = "a".repeat(32);
  const req = new Request("https://halo.evanlong.me/api/waitlist/verify");
  const cookie = buildWaitlistCookie(req, token);
  assert.ok(cookie.includes(`${WAITLIST_COOKIE_NAME}=${token}`));
  assert.ok(cookie.includes("HttpOnly"));
  assert.ok(cookie.includes("Secure"));

  const withCookie = new Request("https://halo.evanlong.me/api/waitlist", {
    headers: { cookie: `other=1; ${WAITLIST_COOKIE_NAME}=${token}` },
  });
  assert.equal(extractWaitlistToken(withCookie), token);

  const cleared = buildWaitlistCookie(req, "", true);
  assert.ok(cleared.includes("Max-Age=0"));
});

test("OTP lifecycle, cooldown, queue rank, profile update, and unsubscribe", async () => {
  const db = createTestD1();
  const kv = createTestKv();
  const t0 = 1_765_800_000;

  const otp1 = await prepareEmailOtp(db, "first@example.com", t0);
  assert.equal(otp1.ok, true);
  if (!otp1.ok) return;

  const rateLimited = await prepareEmailOtp(db, "first@example.com", t0 + 10);
  assert.equal(rateLimited.ok, false);
  if (!rateLimited.ok) {
    assert.equal(rateLimited.error, "rate_limited");
    assert.equal(rateLimited.retryAfterSec, 50);
  }

  const wrong = await verifyEmailOtp(db, "first@example.com", "000000", { locale: "zh" }, t0 + 15);
  assert.deepEqual(wrong, { ok: false, error: "invalid_code" });

  const verified1 = await verifyEmailOtp(
    db,
    "first@example.com",
    otp1.code,
    { locale: "zh", workflow: "dev", preferredProvider: "anthropic" },
    t0 + 20,
  );
  assert.equal(verified1.ok, true);
  if (!verified1.ok) return;
  assert.equal(verified1.isNewMember, true);
  assert.equal(verified1.member.position, 1);
  assert.equal(verified1.member.workflow, "dev");
  assert.equal(verified1.member.preferredProvider, "anthropic");

  const otp2 = await prepareEmailOtp(db, "second@example.com", t0 + 30);
  assert.equal(otp2.ok, true);
  if (!otp2.ok) return;

  const verified2 = await verifyEmailOtp(
    db,
    "second@example.com",
    otp2.code,
    { locale: "en" },
    t0 + 40,
  );
  assert.equal(verified2.ok, true);
  if (!verified2.ok) return;
  assert.equal(verified2.member.position, 2);

  assert.equal(await getWaitlistCount(db, kv), 2);
  assert.equal(kv.store.size, 1);

  const fetched = await getMemberByAuthToken(db, verified2.member.authToken);
  assert.equal(fetched?.email, "second@example.com");
  assert.equal(fetched?.promoCode, null);

  await setMemberPromoCode(db, verified2.member.id, "HALO50-ABC234", "promo_abc", t0 + 45);
  await setMemberPromoCode(db, verified2.member.id, "HALO50-OTHER9", "promo_other", t0 + 46);
  const fetchedWithPromo = await getMemberByAuthToken(db, verified2.member.authToken);
  assert.equal(fetchedWithPromo?.promoCode, "HALO50-ABC234");
  assert.equal(fetchedWithPromo?.stripePromoId, "promo_abc");

  await db
    .prepare(
      `INSERT INTO promo_code_pool (code, stripe_promo_id, created_at)
       VALUES (?1, ?2, ?3), (?4, ?5, ?3)`,
    )
    .bind("HALO50-POOL01", "promo_pool_1", t0, "HALO50-POOL02", "promo_pool_2")
    .run();
  const claimed1 = await claimPooledPromoCode(db, verified1.member.id, t0 + 47);
  assert.deepEqual(claimed1, { code: "HALO50-POOL01", stripePromoId: "promo_pool_1" });
  const claimedAgain = await claimPooledPromoCode(db, verified1.member.id, t0 + 48);
  assert.deepEqual(claimedAgain, { code: "HALO50-POOL01", stripePromoId: "promo_pool_1" });

  const updated = await updateMemberProfile(
    db,
    verified2.member.authToken,
    { workflow: "automation", preferredProvider: "gemini" },
    t0 + 50,
  );
  assert.equal(updated?.workflow, "automation");
  assert.equal(updated?.preferredProvider, "gemini");

  const removed = await deactivateMemberByUnsubToken(
    db,
    verified1.member.unsubscribeToken,
    t0 + 60,
  );
  assert.equal(removed?.active, false);

  await invalidateWaitlistCountCache(kv);
  assert.equal(await getWaitlistCount(db, kv), 1);

  const removed2 = await deactivateMemberByAuthToken(db, verified2.member.authToken, t0 + 70);
  assert.equal(removed2?.active, false);
  await invalidateWaitlistCountCache(kv);
  assert.equal(await getWaitlistCount(db, kv), 0);
});
