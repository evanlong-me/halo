import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  adminSetBetaOverrideByEmail,
  adminUnbindDeviceByEmail,
  bindOrVerifyDeviceSession,
  evaluateBetaEligibility,
  getBoundDeviceForMember,
  listEligibleBetaMembersForNotification,
  logoutDesktopSession,
  PERMANENT_LICENSE_EXPIRES_AT,
  recordBetaInviteSent,
  verifyAndRefreshDesktopSession,
  verifyBetaLicenseSignature,
} from "./beta-auth.ts";
import type { D1DatabaseLike, D1PreparedStatementLike } from "./edge-cache.ts";
import { prepareEmailOtp, verifyEmailOtp } from "./waitlist-db.ts";

function createTestD1(): D1DatabaseLike {
  const sqlite = new DatabaseSync(":memory:");
  for (const name of [
    "0001_init_halo_waitlist.sql",
    "0002_add_promo_code.sql",
    "0003_add_promo_code_pool.sql",
    "0005_beta_accounts_and_devices.sql",
    "0006_beta_invite_notifications.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dirname, `../migrations/${name}`), "utf8"));
  }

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

async function generateTestEd25519Pair(): Promise<{ privateKeyB64: string; publicKeyB64: string }> {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", kp.privateKey)).toString("base64");
  const rawPub = Buffer.from(await crypto.subtle.exportKey("raw", kp.publicKey)).toString("base64");
  return { privateKeyB64: pkcs8, publicKeyB64: rawPub };
}

test("evaluateBetaEligibility enforces top-100 cap and admin overrides", () => {
  assert.deepEqual(
    evaluateBetaEligibility({ position: 1, active: true, betaOverride: 0 }, 100),
    { eligible: true, reason: "top_100", position: 1, limit: 100 },
  );
  assert.deepEqual(
    evaluateBetaEligibility({ position: 100, active: true, betaOverride: 0 }, 100),
    { eligible: true, reason: "top_100", position: 100, limit: 100 },
  );
  assert.deepEqual(
    evaluateBetaEligibility({ position: 101, active: true, betaOverride: 0 }, 100),
    { eligible: false, reason: "waitlist_queue", position: 101, limit: 100 },
  );
  assert.deepEqual(
    evaluateBetaEligibility({ position: 150, active: true, betaOverride: 1 }, 100),
    { eligible: true, reason: "whitelisted", position: 150, limit: 100 },
  );
  assert.deepEqual(
    evaluateBetaEligibility({ position: 5, active: true, betaOverride: -1 }, 100),
    { eligible: false, reason: "revoked", position: 5, limit: 100 },
  );
});

test("strict 1-account-to-1-machine binding, Ed25519 license signing, logout preservation, and admin unbind", async () => {
  const db = createTestD1();
  const { privateKeyB64, publicKeyB64 } = await generateTestEd25519Pair();
  const t0 = 1_765_900_000;

  const prep = await prepareEmailOtp(db, "beta1@example.com", t0);
  assert.equal(prep.ok, true);
  if (!prep.ok) return;
  const ver = await verifyEmailOtp(db, "beta1@example.com", prep.code, { locale: "zh" }, t0 + 10);
  assert.equal(ver.ok, true);
  if (!ver.ok) return;

  const macA = "a".repeat(64);
  const macB = "b".repeat(64);

  // 1. First login on Mac A binds permanently and signs a valid Ed25519 license
  const bindA = await bindOrVerifyDeviceSession(
    db,
    ver.member,
    {
      deviceFingerprint: macA,
      deviceName: "MacBook Pro (M3 Max)",
      osVersion: "15.2",
      arch: "arm64",
      appVersion: "0.1.29",
    },
    { licensePrivateKey: privateKeyB64, nowSec: t0 + 20 },
  );
  assert.equal(bindA.ok, true);
  if (!bindA.ok) return;
  assert.equal(bindA.newlyBound, true);
  assert.equal(bindA.license.payload.expiresAt, PERMANENT_LICENSE_EXPIRES_AT);
  assert.equal(await verifyBetaLicenseSignature(bindA.license, publicKeyB64), true);

  // Tampering with the license payload breaks Ed25519 verification
  const tampered = {
    ...bindA.license,
    payload: { ...bindA.license.payload, deviceFingerprint: macB },
  };
  assert.equal(await verifyBetaLicenseSignature(tampered, publicKeyB64), false);

  // 2. Login attempt from Mac B is strictly rejected
  const bindB = await bindOrVerifyDeviceSession(
    db,
    ver.member,
    {
      deviceFingerprint: macB,
      deviceName: "Mac Studio",
      osVersion: "15.1",
      arch: "arm64",
      appVersion: "0.1.29",
    },
    { licensePrivateKey: privateKeyB64, nowSec: t0 + 30 },
  );
  assert.equal(bindB.ok, false);
  if (bindB.ok) return;
  assert.equal(bindB.error, "device_already_bound");
  assert.equal(bindB.boundDevice?.deviceName, "MacBook Pro (M3 Max)");

  // 3. Heartbeat with Mac A token + Mac A fingerprint succeeds
  const hbOk = await verifyAndRefreshDesktopSession(
    db,
    bindA.sessionToken,
    { deviceFingerprint: macA, osVersion: "15.3", appVersion: "0.1.30" },
    { eligibleLimit: 100, licensePrivateKey: privateKeyB64, nowSec: t0 + 100 },
  );
  assert.equal(hbOk.ok, true);

  // 4. Copying Mac A session token to Mac B is caught by heartbeat
  const hbStolen = await verifyAndRefreshDesktopSession(
    db,
    bindA.sessionToken,
    { deviceFingerprint: macB, osVersion: "15.3", appVersion: "0.1.30" },
    { eligibleLimit: 100, licensePrivateKey: privateKeyB64, nowSec: t0 + 110 },
  );
  assert.equal(hbStolen.ok, false);
  if (hbStolen.ok) return;
  assert.equal(hbStolen.error, "device_mismatch");

  // 5. Logout invalidates session token, but keeps hardware binding locked to Mac A
  assert.equal(await logoutDesktopSession(db, bindA.sessionToken), true);
  const hbAfterLogout = await verifyAndRefreshDesktopSession(
    db,
    bindA.sessionToken,
    { deviceFingerprint: macA },
    { eligibleLimit: 100, licensePrivateKey: privateKeyB64, nowSec: t0 + 120 },
  );
  assert.equal(hbAfterLogout.ok, false);
  assert.ok(await getBoundDeviceForMember(db, ver.member.id));

  // Mac B STILL cannot bind after logout
  const bindBAfterLogout = await bindOrVerifyDeviceSession(
    db,
    ver.member,
    { deviceFingerprint: macB, deviceName: "Mac Studio" },
    { licensePrivateKey: privateKeyB64, nowSec: t0 + 130 },
  );
  assert.equal(bindBAfterLogout.ok, false);

  // 6. Admin unbind resets the lock so Mac B can now bind
  const unbindRes = await adminUnbindDeviceByEmail(db, "beta1@example.com");
  assert.equal(unbindRes.ok, true);
  if (unbindRes.ok) assert.equal(unbindRes.unbound, true);

  const bindBNow = await bindOrVerifyDeviceSession(
    db,
    ver.member,
    { deviceFingerprint: macB, deviceName: "Mac Studio" },
    { licensePrivateKey: privateKeyB64, nowSec: t0 + 140 },
  );
  assert.equal(bindBNow.ok, true);

  // 7. Admin revoke blocks heartbeat immediately
  const revokeRes = await adminSetBetaOverrideByEmail(db, "beta1@example.com", -1, t0 + 150);
  assert.equal(revokeRes.ok, true);
  if (bindBNow.ok) {
    const hbRevoked = await verifyAndRefreshDesktopSession(
      db,
      bindBNow.sessionToken,
      { deviceFingerprint: macB },
      { eligibleLimit: 100, licensePrivateKey: privateKeyB64, nowSec: t0 + 160 },
    );
    assert.equal(hbRevoked.ok, false);
    if (!hbRevoked.ok) assert.equal(hbRevoked.error, "beta_revoked");
  }
});

test("listEligibleBetaMembersForNotification respects cap, overrides, and sent deduplication", async () => {
  const db = createTestD1();
  const t0 = 1_765_950_000;

  for (const [idx, email] of [
    "u1@example.com",
    "u2@example.com",
    "u3@example.com",
    "u4@example.com",
  ].entries()) {
    const prep = await prepareEmailOtp(db, email, t0 + idx * 10);
    assert.equal(prep.ok, true);
    if (!prep.ok) return;
    const ver = await verifyEmailOtp(db, email, prep.code, { locale: idx === 1 ? "en" : "zh" }, t0 + idx * 10 + 5);
    assert.equal(ver.ok, true);
  }

  // Whitelist #4 and revoke #2 under eligibleLimit = 2 -> eligible should be #1 and #4
  await adminSetBetaOverrideByEmail(db, "u2@example.com", -1, t0 + 100);
  await adminSetBetaOverrideByEmail(db, "u4@example.com", 1, t0 + 101);

  const first = await listEligibleBetaMembersForNotification(db, { eligibleLimit: 2 });
  assert.equal(first.eligibleTotal, 2);
  assert.equal(first.alreadySentCount, 0);
  assert.deepEqual(
    first.candidates.map((c) => c.email),
    ["u1@example.com", "u4@example.com"],
  );

  // Mark u1 as already sent -> next run only includes u4 unless includeAlreadySent=true
  await recordBetaInviteSent(db, {
    memberId: first.candidates[0]!.memberId,
    email: "u1@example.com",
    version: "0.1.31",
    messageId: "msg-1",
    sentAt: t0 + 200,
  });

  const second = await listEligibleBetaMembersForNotification(db, { eligibleLimit: 2 });
  assert.equal(second.eligibleTotal, 2);
  assert.equal(second.alreadySentCount, 1);
  assert.deepEqual(
    second.candidates.map((c) => c.email),
    ["u4@example.com"],
  );

  const forced = await listEligibleBetaMembersForNotification(db, {
    eligibleLimit: 2,
    includeAlreadySent: true,
  });
  assert.equal(forced.candidates.length, 2);
});
