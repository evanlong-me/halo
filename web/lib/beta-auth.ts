import type { D1DatabaseLike } from "./edge-cache.ts";
import { hasLocale, type Locale } from "./i18n.ts";
import { getMemberByEmail, getMemberById, maskEmail, type WaitlistMember } from "./waitlist-db.ts";

export const DEFAULT_BETA_ELIGIBLE_LIMIT = 100;
/**
 * Permanent device-binding sentinel timestamp (2100-01-01T00:00:00Z).
 * Activation permanently binds the account to one Mac with no offline grace window;
 * using a far-future timestamp also preserves backward compatibility with older desktop shells.
 */
export const PERMANENT_LICENSE_EXPIRES_AT = 4_102_444_800;

export type BetaEligibilityReason = "top_100" | "whitelisted" | "waitlist_queue" | "revoked" | "inactive";

export interface BetaEligibilityResult {
  eligible: boolean;
  reason: BetaEligibilityReason;
  position: number;
  limit: number;
}

export interface BoundDeviceSummary {
  deviceName: string;
  osVersion: string;
  arch: string;
  appVersion: string;
  boundAt: number;
  lastSeenAt: number;
  revoked: boolean;
}

export interface DeviceIdentityInput {
  deviceFingerprint: string;
  deviceName: string;
  osVersion?: string;
  arch?: string;
  appVersion?: string;
}

export interface BetaLicensePayload {
  version: 1;
  memberId: number;
  position: number;
  maskedEmail: string;
  deviceFingerprint: string;
  issuedAt: number;
  expiresAt: number;
  nonce: string;
}

export interface SignedBetaLicense {
  payload: BetaLicensePayload;
  canonical: string;
  signature: string;
}

interface DeviceBindingRow {
  member_id: number;
  device_fingerprint_hash: string;
  device_name: string;
  os_version: string;
  arch: string;
  app_version: string;
  session_token_hash: string;
  bound_at: number;
  last_seen_at: number;
  revoked: number;
}

const FINGERPRINT_HEX_RE = /^[0-9a-f]{64}$/;

export function evaluateBetaEligibility(
  member: Pick<WaitlistMember, "position" | "active" | "betaOverride">,
  limit = DEFAULT_BETA_ELIGIBLE_LIMIT,
): BetaEligibilityResult {
  const safeLimit = Math.max(1, Math.floor(limit));
  if (member.betaOverride === -1) {
    return { eligible: false, reason: "revoked", position: member.position, limit: safeLimit };
  }
  if (!member.active) {
    return { eligible: false, reason: "inactive", position: member.position, limit: safeLimit };
  }
  if (member.betaOverride === 1) {
    return { eligible: true, reason: "whitelisted", position: member.position, limit: safeLimit };
  }
  if (member.position <= safeLimit) {
    return { eligible: true, reason: "top_100", position: member.position, limit: safeLimit };
  }
  return { eligible: false, reason: "waitlist_queue", position: member.position, limit: safeLimit };
}

export function normalizeDeviceFingerprint(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  return FINGERPRINT_HEX_RE.test(clean) ? clean : null;
}

export function sanitizeField(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== "string") return fallback;
  const clean = raw
    .replace(/[\r\n\t|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return fallback;
  return clean.slice(0, maxLen);
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashDeviceFingerprintServer(clientFingerprintHex: string): Promise<string> {
  return sha256Hex(`halo:device:v1:${clientFingerprintHex.toLowerCase()}`);
}

export async function hashSessionToken(sessionToken: string): Promise<string> {
  return sha256Hex(`halo:session:v1:${sessionToken}`);
}

function generateSessionToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function generateNonce(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

export function buildCanonicalLicenseString(payload: BetaLicensePayload): string {
  const safeMaskedEmail = sanitizeField(payload.maskedEmail, "user", 160);
  const safeFp = payload.deviceFingerprint.trim().toLowerCase();
  const safeNonce = sanitizeField(payload.nonce, "0", 64);
  return `v1|${payload.memberId}|${payload.position}|${safeMaskedEmail}|${safeFp}|${payload.issuedAt}|${payload.expiresAt}|${safeNonce}`;
}

export async function signBetaLicense(
  payload: BetaLicensePayload,
  pkcs8Base64PrivateKey: string,
): Promise<SignedBetaLicense> {
  const canonical = buildCanonicalLicenseString(payload);
  const keyBytes = base64ToBytes(pkcs8Base64PrivateKey);
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    keyBytes.buffer as ArrayBuffer,
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign(
    "Ed25519",
    privateKey,
    new TextEncoder().encode(canonical),
  );
  return {
    payload,
    canonical,
    signature: bytesToBase64(new Uint8Array(sigBuf)),
  };
}

export async function verifyBetaLicenseSignature(
  license: SignedBetaLicense,
  rawPublicKeyBase64: string,
): Promise<boolean> {
  try {
    const expectedCanonical = buildCanonicalLicenseString(license.payload);
    if (license.canonical !== expectedCanonical) {
      return false;
    }
    const pubBytes = base64ToBytes(rawPublicKeyBase64);
    const sigBytes = base64ToBytes(license.signature);
    if (pubBytes.length !== 32 || sigBytes.length !== 64) {
      return false;
    }
    const publicKey = await crypto.subtle.importKey(
      "raw",
      pubBytes.buffer as ArrayBuffer,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      "Ed25519",
      publicKey,
      sigBytes.buffer as ArrayBuffer,
      new TextEncoder().encode(license.canonical),
    );
  } catch {
    return false;
  }
}

function rowToDeviceSummary(row: DeviceBindingRow): BoundDeviceSummary {
  return {
    deviceName: row.device_name,
    osVersion: row.os_version,
    arch: row.arch,
    appVersion: row.app_version,
    boundAt: Number(row.bound_at),
    lastSeenAt: Number(row.last_seen_at),
    revoked: Number(row.revoked) === 1,
  };
}

export async function getBoundDeviceForMember(
  db: D1DatabaseLike,
  memberId: number,
): Promise<BoundDeviceSummary | null> {
  const row = await db
    .prepare(
      `SELECT member_id, device_fingerprint_hash, device_name, os_version, arch, app_version, session_token_hash, bound_at, last_seen_at, revoked
       FROM device_bindings WHERE member_id = ?1`,
    )
    .bind(memberId)
    .first<DeviceBindingRow>();
  return row ? rowToDeviceSummary(row) : null;
}

export type BindDesktopSessionResult =
  | {
      ok: true;
      sessionToken: string;
      license: SignedBetaLicense;
      device: BoundDeviceSummary;
      newlyBound: boolean;
    }
  | {
      ok: false;
      error: "device_already_bound" | "device_revoked" | "signing_unavailable";
      boundDevice?: BoundDeviceSummary;
    };

/**
 * Strictly binds one beta account to one Mac hardware fingerprint.
 * - First login: creates the permanent binding row.
 * - Subsequent login on the SAME Mac: rotates session token and refreshes metadata.
 * - Login attempt from a DIFFERENT Mac: strictly rejected (admin reset required).
 */
export async function bindOrVerifyDeviceSession(
  db: D1DatabaseLike,
  member: WaitlistMember,
  device: DeviceIdentityInput,
  opts: {
    licensePrivateKey: string | null;
    nowSec?: number;
    graceSec?: number;
  },
): Promise<BindDesktopSessionResult> {
  if (!opts.licensePrivateKey) {
    return { ok: false, error: "signing_unavailable" };
  }
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const expiresAt =
    opts.graceSec !== undefined ? nowSec + opts.graceSec : PERMANENT_LICENSE_EXPIRES_AT;
  const fpHash = await hashDeviceFingerprintServer(device.deviceFingerprint);
  const deviceName = sanitizeField(device.deviceName, "Mac", 80);
  const osVersion = sanitizeField(device.osVersion, "", 32);
  const arch = sanitizeField(device.arch, "arm64", 16);
  const appVersion = sanitizeField(device.appVersion, "", 32);

  const existing = await db
    .prepare(
      `SELECT member_id, device_fingerprint_hash, device_name, os_version, arch, app_version, session_token_hash, bound_at, last_seen_at, revoked
       FROM device_bindings WHERE member_id = ?1`,
    )
    .bind(member.id)
    .first<DeviceBindingRow>();

  const sessionToken = generateSessionToken();
  const sessionTokenHash = await hashSessionToken(sessionToken);

  let boundAt = nowSec;
  let newlyBound = false;

  if (existing) {
    if (Number(existing.revoked) === 1) {
      return { ok: false, error: "device_revoked", boundDevice: rowToDeviceSummary(existing) };
    }
    if (existing.device_fingerprint_hash !== fpHash) {
      return {
        ok: false,
        error: "device_already_bound",
        boundDevice: rowToDeviceSummary(existing),
      };
    }

    boundAt = Number(existing.bound_at);
    await db
      .prepare(
        `UPDATE device_bindings
         SET device_name = ?2, os_version = ?3, arch = ?4, app_version = ?5,
             session_token_hash = ?6, last_seen_at = ?7
         WHERE member_id = ?1 AND device_fingerprint_hash = ?8 AND revoked = 0`,
      )
      .bind(member.id, deviceName, osVersion, arch, appVersion, sessionTokenHash, nowSec, fpHash)
      .run();
  } else {
    try {
      await db
        .prepare(
          `INSERT INTO device_bindings
           (member_id, device_fingerprint_hash, device_name, os_version, arch, app_version, session_token_hash, bound_at, last_seen_at, revoked)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, 0)`,
        )
        .bind(member.id, fpHash, deviceName, osVersion, arch, appVersion, sessionTokenHash, nowSec)
        .run();
      newlyBound = true;
    } catch {
      // Handle concurrent first-login race safely by re-checking the inserted row.
      const raced = await db
        .prepare(
          `SELECT member_id, device_fingerprint_hash, device_name, os_version, arch, app_version, session_token_hash, bound_at, last_seen_at, revoked
           FROM device_bindings WHERE member_id = ?1`,
        )
        .bind(member.id)
        .first<DeviceBindingRow>();
      if (!raced || raced.device_fingerprint_hash !== fpHash) {
        return {
          ok: false,
          error: "device_already_bound",
          ...(raced ? { boundDevice: rowToDeviceSummary(raced) } : {}),
        };
      }
      boundAt = Number(raced.bound_at);
      await db
        .prepare(
          `UPDATE device_bindings
           SET session_token_hash = ?2, last_seen_at = ?3
           WHERE member_id = ?1 AND device_fingerprint_hash = ?4 AND revoked = 0`,
        )
        .bind(member.id, sessionTokenHash, nowSec, fpHash)
        .run();
    }
  }

  const license = await signBetaLicense(
    {
      version: 1,
      memberId: member.id,
      position: member.position,
      maskedEmail: member.maskedEmail,
      deviceFingerprint: device.deviceFingerprint.toLowerCase(),
      issuedAt: nowSec,
      expiresAt,
      nonce: generateNonce(),
    },
    opts.licensePrivateKey,
  );

  return {
    ok: true,
    sessionToken,
    license,
    device: {
      deviceName,
      osVersion,
      arch,
      appVersion,
      boundAt,
      lastSeenAt: nowSec,
      revoked: false,
    },
    newlyBound,
  };
}

export type HeartbeatResult =
  | {
      ok: true;
      member: WaitlistMember;
      eligibility: BetaEligibilityResult;
      device: BoundDeviceSummary;
      license: SignedBetaLicense;
    }
  | {
      ok: false;
      error:
        | "unauthorized"
        | "device_mismatch"
        | "device_revoked"
        | "beta_revoked"
        | "signing_unavailable";
    };

export async function verifyAndRefreshDesktopSession(
  db: D1DatabaseLike,
  sessionToken: string,
  device: Pick<DeviceIdentityInput, "deviceFingerprint" | "osVersion" | "appVersion">,
  opts: {
    eligibleLimit: number;
    licensePrivateKey: string | null;
    nowSec?: number;
    graceSec?: number;
  },
): Promise<HeartbeatResult> {
  if (!opts.licensePrivateKey) {
    return { ok: false, error: "signing_unavailable" };
  }
  const cleanToken = sessionToken.trim();
  if (cleanToken.length < 32 || cleanToken.length > 256) {
    return { ok: false, error: "unauthorized" };
  }

  const tokenHash = await hashSessionToken(cleanToken);
  const row = await db
    .prepare(
      `SELECT member_id, device_fingerprint_hash, device_name, os_version, arch, app_version, session_token_hash, bound_at, last_seen_at, revoked
       FROM device_bindings WHERE session_token_hash = ?1`,
    )
    .bind(tokenHash)
    .first<DeviceBindingRow>();

  if (!row) {
    return { ok: false, error: "unauthorized" };
  }
  if (Number(row.revoked) === 1) {
    return { ok: false, error: "device_revoked" };
  }

  const fpHash = await hashDeviceFingerprintServer(device.deviceFingerprint);
  if (row.device_fingerprint_hash !== fpHash) {
    return { ok: false, error: "device_mismatch" };
  }

  const member = await getMemberById(db, Number(row.member_id));
  if (!member) {
    return { ok: false, error: "beta_revoked" };
  }

  const eligibility = evaluateBetaEligibility(member, opts.eligibleLimit);
  if (!eligibility.eligible) {
    return { ok: false, error: "beta_revoked" };
  }

  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const expiresAt =
    opts.graceSec !== undefined ? nowSec + opts.graceSec : PERMANENT_LICENSE_EXPIRES_AT;
  const nextOs = sanitizeField(device.osVersion, row.os_version, 32);
  const nextApp = sanitizeField(device.appVersion, row.app_version, 32);

  await db
    .prepare(
      `UPDATE device_bindings
       SET os_version = ?2, app_version = ?3, last_seen_at = ?4
       WHERE member_id = ?1`,
    )
    .bind(member.id, nextOs, nextApp, nowSec)
    .run();

  const license = await signBetaLicense(
    {
      version: 1,
      memberId: member.id,
      position: member.position,
      maskedEmail: member.maskedEmail,
      deviceFingerprint: device.deviceFingerprint.toLowerCase(),
      issuedAt: nowSec,
      expiresAt,
      nonce: generateNonce(),
    },
    opts.licensePrivateKey,
  );

  return {
    ok: true,
    member,
    eligibility,
    device: {
      deviceName: row.device_name,
      osVersion: nextOs,
      arch: row.arch,
      appVersion: nextApp,
      boundAt: Number(row.bound_at),
      lastSeenAt: nowSec,
      revoked: false,
    },
    license,
  };
}

/**
 * Signs out the active desktop session WITHOUT removing the hardware device binding.
 * Only the originally bound Mac can sign back in unless an admin resets the binding.
 */
export async function logoutDesktopSession(
  db: D1DatabaseLike,
  sessionToken: string,
): Promise<boolean> {
  const cleanToken = sessionToken.trim();
  if (cleanToken.length < 32 || cleanToken.length > 256) return false;
  const tokenHash = await hashSessionToken(cleanToken);
  const invalidatedHash = `signed_out:${crypto.randomUUID()}`;
  const res = await db
    .prepare(
      `UPDATE device_bindings
       SET session_token_hash = ?2
       WHERE session_token_hash = ?1`,
    )
    .bind(tokenHash, invalidatedHash)
    .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

export async function adminUnbindDeviceByEmail(
  db: D1DatabaseLike,
  email: string,
): Promise<{ ok: true; memberId: number; unbound: boolean } | { ok: false; error: "not_found" }> {
  const member = await getMemberByEmail(db, email);
  if (!member) {
    return { ok: false, error: "not_found" };
  }
  const res = await db
    .prepare("DELETE FROM device_bindings WHERE member_id = ?1")
    .bind(member.id)
    .run();
  return { ok: true, memberId: member.id, unbound: Number(res.meta?.changes ?? 0) > 0 };
}

export async function adminSetBetaOverrideByEmail(
  db: D1DatabaseLike,
  email: string,
  override: -1 | 0 | 1,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; member: WaitlistMember } | { ok: false; error: "not_found" }> {
  const member = await getMemberByEmail(db, email);
  if (!member) {
    return { ok: false, error: "not_found" };
  }
  await db
    .prepare("UPDATE waitlist_signups SET beta_override = ?2, updated_at = ?3 WHERE id = ?1")
    .bind(member.id, override, nowSec)
    .run();
  return {
    ok: true,
    member: { ...member, betaOverride: override },
  };
}

export function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+([A-Za-z0-9._-]{16,256})$/i);
  return match?.[1] ?? null;
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export interface BetaInviteCandidate {
  memberId: number;
  position: number;
  email: string;
  maskedEmail: string;
  locale: Locale;
  unsubscribeToken: string;
  betaReason: BetaEligibilityReason;
  alreadySentAt: number | null;
  alreadySentVersion: string | null;
}

interface BetaInviteCandidateRow {
  id: number;
  email: string;
  locale: string;
  unsubscribe_token: string;
  beta_override: number | null;
  active: number;
  sent_at: number | null;
  sent_version: string | null;
}

export async function listEligibleBetaMembersForNotification(
  db: D1DatabaseLike,
  opts: {
    eligibleLimit: number;
    targetEmail?: string | null;
    includeAlreadySent?: boolean;
    maxCount?: number;
  },
): Promise<{
  eligibleTotal: number;
  alreadySentCount: number;
  candidates: BetaInviteCandidate[];
}> {
  const res = await db
    .prepare(
      `SELECT
         w.id,
         w.email,
         w.locale,
         w.unsubscribe_token,
         w.beta_override,
         w.active,
         n.sent_at,
         n.version AS sent_version
       FROM waitlist_signups w
       LEFT JOIN beta_invite_notifications n ON n.member_id = w.id
       WHERE w.active = 1
       ORDER BY w.id ASC`,
    )
    .all<BetaInviteCandidateRow>();

  const rows = res.results ?? [];
  const targetClean = opts.targetEmail?.trim().toLowerCase() || null;
  const maxCount = Math.max(1, Math.min(500, opts.maxCount ?? 100));

  let eligibleTotal = 0;
  let alreadySentCount = 0;
  const candidates: BetaInviteCandidate[] = [];

  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx]!;
    const position = idx + 1;
    const eligibility = evaluateBetaEligibility(
      {
        position,
        active: Number(row.active) === 1,
        betaOverride: Number(row.beta_override ?? 0),
      },
      opts.eligibleLimit,
    );
    if (!eligibility.eligible) continue;

    if (targetClean && row.email.toLowerCase() !== targetClean) {
      continue;
    }

    eligibleTotal += 1;
    const alreadySentAt = row.sent_at !== null && row.sent_at !== undefined ? Number(row.sent_at) : null;
    if (alreadySentAt) {
      alreadySentCount += 1;
      if (!opts.includeAlreadySent) {
        continue;
      }
    }

    if (candidates.length < maxCount) {
      candidates.push({
        memberId: Number(row.id),
        position,
        email: row.email,
        maskedEmail: maskEmail(row.email),
        locale: hasLocale(row.locale) ? row.locale : "zh",
        unsubscribeToken: row.unsubscribe_token,
        betaReason: eligibility.reason,
        alreadySentAt,
        alreadySentVersion:
          typeof row.sent_version === "string" && row.sent_version ? row.sent_version : null,
      });
    }
  }

  return { eligibleTotal, alreadySentCount, candidates };
}

export async function recordBetaInviteSent(
  db: D1DatabaseLike,
  entry: {
    memberId: number;
    email: string;
    version: string;
    messageId?: string | null;
    sentAt?: number;
  },
): Promise<void> {
  const sentAt = entry.sentAt ?? Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT OR REPLACE INTO beta_invite_notifications
       (member_id, email, version, sent_at, message_id)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
    )
    .bind(entry.memberId, entry.email, entry.version, sentAt, entry.messageId ?? null)
    .run();
}
