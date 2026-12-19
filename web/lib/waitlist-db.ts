import type { D1DatabaseLike, KVNamespaceLike } from "./edge-cache.ts";
import { hasLocale, type Locale } from "./i18n.ts";

export const OTP_TTL_SEC = 600;
export const OTP_COOLDOWN_SEC = 60;
export const MAX_OTP_ATTEMPTS = 5;
export const WAITLIST_COOKIE_NAME = "halo_waitlist_token";
export const WAITLIST_COOKIE_MAX_AGE = 60 * 60 * 24 * 400;
export const WAITLIST_COUNT_CACHE_KEY = "halo:waitlist:active_count:v1";

export const WORKFLOW_OPTIONS = ["general", "dev", "research", "automation", "design"] as const;
export type WaitlistWorkflow = (typeof WORKFLOW_OPTIONS)[number];

export const PROVIDER_CHOICES = [
  "any",
  "openai",
  "anthropic",
  "gemini",
  "qwen",
  "deepseek",
  "zhipu",
  "kimi",
  "doubao",
  "minimax",
  "custom",
] as const;
export type PreferredProvider = (typeof PROVIDER_CHOICES)[number];

export interface WaitlistMember {
  id: number;
  position: number;
  email: string;
  maskedEmail: string;
  authToken: string;
  unsubscribeToken: string;
  locale: Locale;
  workflow: WaitlistWorkflow;
  preferredProvider: PreferredProvider;
  promoCode: string | null;
  stripePromoId: string | null;
  betaOverride: number;
  active: boolean;
  verifiedAt: number;
  createdAt: number;
}

interface VerificationRow {
  email: string;
  code_hash: string;
  attempts: number;
  expires_at: number;
  cooldown_until: number;
}

interface WaitlistRow {
  id: number;
  email: string;
  auth_token: string;
  unsubscribe_token: string;
  locale: string;
  workflow: string;
  preferred_provider: string;
  promo_code: string | null;
  stripe_promo_id: string | null;
  beta_override?: number | null;
  active: number;
  verified_at: number;
  created_at: number;
}

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 160) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : null;
}

export function normalizeWorkflow(raw: unknown): WaitlistWorkflow {
  if (typeof raw === "string") {
    const clean = raw.trim().toLowerCase();
    if ((WORKFLOW_OPTIONS as readonly string[]).includes(clean)) {
      return clean as WaitlistWorkflow;
    }
  }
  return "general";
}

export function normalizePreferredProvider(raw: unknown): PreferredProvider {
  if (typeof raw === "string") {
    const clean = raw.trim().toLowerCase();
    if ((PROVIDER_CHOICES as readonly string[]).includes(clean)) {
      return clean as PreferredProvider;
    }
  }
  return "any";
}

export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const prefix = local.length <= 2 ? (local[0] ?? "*") : local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

export async function hashOtpCode(email: string, code: string): Promise<string> {
  const input = new TextEncoder().encode(`${email.trim().toLowerCase()}:${code.trim()}`);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function generateOtpCode(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(100_000 + (buf[0]! % 900_000));
}

function generateToken(): string {
  return `${crypto.randomUUID().replace(/-/g, "")}${crypto.randomUUID().replace(/-/g, "")}`;
}

function rowToMember(row: WaitlistRow, position: number): WaitlistMember {
  return {
    id: Number(row.id),
    position,
    email: row.email,
    maskedEmail: maskEmail(row.email),
    authToken: row.auth_token,
    unsubscribeToken: row.unsubscribe_token,
    locale: hasLocale(row.locale) ? row.locale : "zh",
    workflow: normalizeWorkflow(row.workflow),
    preferredProvider: normalizePreferredProvider(row.preferred_provider),
    promoCode: typeof row.promo_code === "string" && row.promo_code.trim() ? row.promo_code.trim() : null,
    stripePromoId:
      typeof row.stripe_promo_id === "string" && row.stripe_promo_id.trim()
        ? row.stripe_promo_id.trim()
        : null,
    betaOverride: Number(row.beta_override ?? 0),
    active: Number(row.active) === 1,
    verifiedAt: Number(row.verified_at),
    createdAt: Number(row.created_at),
  };
}

export function extractWaitlistToken(request: Request): string | null {
  const headerToken = request.headers.get("x-waitlist-token")?.trim();
  if (headerToken && headerToken.length >= 16 && headerToken.length <= 128) {
    return headerToken;
  }
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (name !== WAITLIST_COOKIE_NAME) continue;
    const value = decodeURIComponent(part.slice(eq + 1).trim());
    if (value.length >= 16 && value.length <= 128) {
      return value;
    }
  }
  return null;
}

export function buildWaitlistCookie(
  request: Request,
  token: string,
  clear = false,
): string {
  let isHttps = false;
  try {
    isHttps = new URL(request.url).protocol === "https:";
  } catch {
    isHttps = process.env.NODE_ENV === "production";
  }
  const secureAttr = isHttps ? "; Secure" : "";
  if (clear) {
    return `${WAITLIST_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureAttr}`;
  }
  return `${WAITLIST_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${WAITLIST_COOKIE_MAX_AGE}${secureAttr}`;
}

export async function getQueuePosition(db: D1DatabaseLike, id: number): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS pos FROM waitlist_signups WHERE active = 1 AND id <= ?1")
    .bind(id)
    .first<{ pos: number }>();
  return Math.max(1, Number(row?.pos ?? 1));
}

export async function getWaitlistCount(
  db: D1DatabaseLike | null,
  kv?: KVNamespaceLike | null,
): Promise<number> {
  if (kv) {
    try {
      const cached = await kv.get(WAITLIST_COUNT_CACHE_KEY, "text");
      if (cached !== null) {
        const parsed = Number(cached);
        if (Number.isFinite(parsed) && parsed >= 0) return parsed;
      }
    } catch {
      // Ignore KV cache errors and fall back to D1.
    }
  }

  if (!db) return 0;

  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS total FROM waitlist_signups WHERE active = 1")
      .first<{ total: number }>();
    const total = Math.max(0, Number(row?.total ?? 0));
    if (kv) {
      try {
        await kv.put(WAITLIST_COUNT_CACHE_KEY, String(total), { expirationTtl: 60 });
      } catch {
        // Ignore KV write error.
      }
    }
    return total;
  } catch {
    return 0;
  }
}

export async function invalidateWaitlistCountCache(
  kv?: KVNamespaceLike | null,
): Promise<void> {
  if (!kv || typeof kv.delete !== "function") return;
  try {
    await kv.delete(WAITLIST_COUNT_CACHE_KEY);
  } catch {
    // Ignore KV delete error.
  }
}

export async function prepareEmailOtp(
  db: D1DatabaseLike,
  email: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<
  | { ok: true; code: string }
  | { ok: false; error: "rate_limited"; retryAfterSec: number }
> {
  const existing = await db
    .prepare("SELECT cooldown_until FROM email_verifications WHERE email = ?1")
    .bind(email)
    .first<{ cooldown_until: number }>();

  if (existing && existing.cooldown_until > nowSec) {
    return {
      ok: false,
      error: "rate_limited",
      retryAfterSec: Math.max(1, existing.cooldown_until - nowSec),
    };
  }

  const code = generateOtpCode();
  const codeHash = await hashOtpCode(email, code);

  await db
    .prepare(
      `INSERT OR REPLACE INTO email_verifications
       (email, code_hash, attempts, expires_at, cooldown_until, created_at)
       VALUES (?1, ?2, 0, ?3, ?4, ?5)`,
    )
    .bind(email, codeHash, nowSec + OTP_TTL_SEC, nowSec + OTP_COOLDOWN_SEC, nowSec)
    .run();

  return { ok: true, code };
}

export async function clearEmailOtp(db: D1DatabaseLike, email: string): Promise<void> {
  await db.prepare("DELETE FROM email_verifications WHERE email = ?1").bind(email).run();
}

export async function verifyEmailOtp(
  db: D1DatabaseLike,
  email: string,
  rawCode: string,
  opts?: {
    locale?: Locale;
    workflow?: WaitlistWorkflow;
    preferredProvider?: PreferredProvider;
  },
  nowSec = Math.floor(Date.now() / 1000),
): Promise<
  | { ok: true; member: WaitlistMember; isNewMember: boolean }
  | { ok: false; error: "invalid_code" | "invalid_or_expired_code" }
> {
  const code = rawCode.trim();
  if (!/^\d{6}$/.test(code)) {
    return { ok: false, error: "invalid_code" };
  }

  const row = await db
    .prepare(
      "SELECT email, code_hash, attempts, expires_at, cooldown_until FROM email_verifications WHERE email = ?1",
    )
    .bind(email)
    .first<VerificationRow>();

  if (!row || row.expires_at < nowSec || row.attempts >= MAX_OTP_ATTEMPTS) {
    return { ok: false, error: "invalid_or_expired_code" };
  }

  const expectedHash = await hashOtpCode(email, code);
  if (expectedHash !== row.code_hash) {
    await db
      .prepare("UPDATE email_verifications SET attempts = attempts + 1 WHERE email = ?1")
      .bind(email)
      .run();
    return { ok: false, error: "invalid_code" };
  }

  await db.prepare("DELETE FROM email_verifications WHERE email = ?1").bind(email).run();

  const locale = opts?.locale && hasLocale(opts.locale) ? opts.locale : "zh";
  const workflow = normalizeWorkflow(opts?.workflow);
  const preferredProvider = normalizePreferredProvider(opts?.preferredProvider);

  const existing = await db
    .prepare(
      `SELECT id, email, auth_token, unsubscribe_token, locale, workflow, preferred_provider, promo_code, stripe_promo_id, beta_override, active, verified_at, created_at
       FROM waitlist_signups WHERE email = ?1`,
    )
    .bind(email)
    .first<WaitlistRow>();

  if (existing) {
    const wasActive = Number(existing.active) === 1;
    await db
      .prepare(
        `UPDATE waitlist_signups
         SET active = 1, locale = ?2, verified_at = ?3, updated_at = ?3
         WHERE id = ?1`,
      )
      .bind(existing.id, locale, nowSec)
      .run();

    const updated: WaitlistRow = {
      ...existing,
      active: 1,
      locale,
      verified_at: nowSec,
    };
    const pos = await getQueuePosition(db, Number(existing.id));
    return {
      ok: true,
      member: rowToMember(updated, pos),
      isNewMember: !wasActive,
    };
  }

  const authToken = generateToken();
  const unsubscribeToken = generateToken();

  await db
    .prepare(
      `INSERT INTO waitlist_signups
       (email, auth_token, unsubscribe_token, locale, workflow, preferred_provider, active, verified_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7, ?7)`,
    )
    .bind(email, authToken, unsubscribeToken, locale, workflow, preferredProvider, nowSec)
    .run();

  const inserted = await db
    .prepare(
      `SELECT id, email, auth_token, unsubscribe_token, locale, workflow, preferred_provider, promo_code, stripe_promo_id, beta_override, active, verified_at, created_at
       FROM waitlist_signups WHERE email = ?1`,
    )
    .bind(email)
    .first<WaitlistRow>();

  if (!inserted) {
    throw new Error("Failed to read inserted waitlist signup");
  }

  const pos = await getQueuePosition(db, Number(inserted.id));
  return {
    ok: true,
    member: rowToMember(inserted, pos),
    isNewMember: true,
  };
}

export async function getMemberByAuthToken(
  db: D1DatabaseLike,
  authToken: string,
): Promise<WaitlistMember | null> {
  const row = await db
    .prepare(
      `SELECT id, email, auth_token, unsubscribe_token, locale, workflow, preferred_provider, promo_code, stripe_promo_id, beta_override, active, verified_at, created_at
       FROM waitlist_signups WHERE auth_token = ?1 AND active = 1`,
    )
    .bind(authToken)
    .first<WaitlistRow>();
  if (!row) return null;
  const pos = await getQueuePosition(db, Number(row.id));
  return rowToMember(row, pos);
}

export async function getMemberByEmail(
  db: D1DatabaseLike,
  email: string,
): Promise<WaitlistMember | null> {
  const row = await db
    .prepare(
      `SELECT id, email, auth_token, unsubscribe_token, locale, workflow, preferred_provider, promo_code, stripe_promo_id, beta_override, active, verified_at, created_at
       FROM waitlist_signups WHERE email = ?1`,
    )
    .bind(email)
    .first<WaitlistRow>();
  if (!row) return null;
  const pos = await getQueuePosition(db, Number(row.id));
  return rowToMember(row, pos);
}

export async function getMemberById(
  db: D1DatabaseLike,
  id: number,
): Promise<WaitlistMember | null> {
  const row = await db
    .prepare(
      `SELECT id, email, auth_token, unsubscribe_token, locale, workflow, preferred_provider, promo_code, stripe_promo_id, beta_override, active, verified_at, created_at
       FROM waitlist_signups WHERE id = ?1`,
    )
    .bind(id)
    .first<WaitlistRow>();
  if (!row) return null;
  const pos = await getQueuePosition(db, Number(row.id));
  return rowToMember(row, pos);
}

export async function updateMemberProfile(
  db: D1DatabaseLike,
  authToken: string,
  patch: {
    workflow?: WaitlistWorkflow;
    preferredProvider?: PreferredProvider;
  },
  nowSec = Math.floor(Date.now() / 1000),
): Promise<WaitlistMember | null> {
  const current = await getMemberByAuthToken(db, authToken);
  if (!current) return null;

  const nextWorkflow = patch.workflow ? normalizeWorkflow(patch.workflow) : current.workflow;
  const nextProvider = patch.preferredProvider
    ? normalizePreferredProvider(patch.preferredProvider)
    : current.preferredProvider;

  await db
    .prepare(
      `UPDATE waitlist_signups
       SET workflow = ?2, preferred_provider = ?3, updated_at = ?4
       WHERE id = ?1 AND active = 1`,
    )
    .bind(current.id, nextWorkflow, nextProvider, nowSec)
    .run();

  return {
    ...current,
    workflow: nextWorkflow,
    preferredProvider: nextProvider,
  };
}

export async function setMemberPromoCode(
  db: D1DatabaseLike,
  memberId: number,
  promoCode: string,
  stripePromoId: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<void> {
  await db
    .prepare(
      `UPDATE waitlist_signups
       SET promo_code = ?2, stripe_promo_id = ?3, updated_at = ?4
       WHERE id = ?1 AND (promo_code IS NULL OR promo_code = '')`,
    )
    .bind(memberId, promoCode, stripePromoId, nowSec)
    .run();
}

export async function claimPooledPromoCode(
  db: D1DatabaseLike,
  memberId: number,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ code: string; stripePromoId: string } | null> {
  const existing = await db
    .prepare(
      `SELECT code, stripe_promo_id
       FROM promo_code_pool
       WHERE assigned_signup_id = ?1`,
    )
    .bind(memberId)
    .first<{ code: string; stripe_promo_id: string }>();

  if (existing?.code && existing.stripe_promo_id) {
    await setMemberPromoCode(db, memberId, existing.code, existing.stripe_promo_id, nowSec);
    return { code: existing.code, stripePromoId: existing.stripe_promo_id };
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = await db
      .prepare(
        `SELECT id, code, stripe_promo_id
         FROM promo_code_pool
         WHERE assigned_signup_id IS NULL
         ORDER BY id ASC
         LIMIT 1`,
      )
      .first<{ id: number; code: string; stripe_promo_id: string }>();

    if (!candidate) return null;

    const claimed = await db
      .prepare(
        `UPDATE promo_code_pool
         SET assigned_signup_id = ?2, assigned_at = ?3
         WHERE id = ?1 AND assigned_signup_id IS NULL`,
      )
      .bind(candidate.id, memberId, nowSec)
      .run();

    if (Number(claimed.meta?.changes ?? 0) > 0) {
      await setMemberPromoCode(db, memberId, candidate.code, candidate.stripe_promo_id, nowSec);
      return { code: candidate.code, stripePromoId: candidate.stripe_promo_id };
    }
  }

  return null;
}

export async function deactivateMemberByAuthToken(
  db: D1DatabaseLike,
  authToken: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<WaitlistMember | null> {
  const current = await getMemberByAuthToken(db, authToken);
  if (!current) return null;
  await db
    .prepare("UPDATE waitlist_signups SET active = 0, updated_at = ?2 WHERE id = ?1")
    .bind(current.id, nowSec)
    .run();
  return { ...current, active: false };
}

export async function deactivateMemberByUnsubToken(
  db: D1DatabaseLike,
  unsubscribeToken: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<WaitlistMember | null> {
  const row = await db
    .prepare(
      `SELECT id, email, auth_token, unsubscribe_token, locale, workflow, preferred_provider, promo_code, stripe_promo_id, beta_override, active, verified_at, created_at
       FROM waitlist_signups WHERE unsubscribe_token = ?1`,
    )
    .bind(unsubscribeToken)
    .first<WaitlistRow>();
  if (!row) return null;
  const pos = await getQueuePosition(db, Number(row.id));
  await db
    .prepare("UPDATE waitlist_signups SET active = 0, updated_at = ?2 WHERE id = ?1")
    .bind(row.id, nowSec)
    .run();
  return rowToMember({ ...row, active: 0 }, pos);
}
