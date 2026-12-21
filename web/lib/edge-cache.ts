export interface KVNamespaceLike {
  get(key: string, type: "json"): Promise<unknown>;
  get(key: string, type?: "text"): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete?(key: string): Promise<void>;
}

export interface D1ResultLike<T = Record<string, unknown>> {
  results?: T[];
  success?: boolean;
  meta?: {
    changes?: number;
    last_row_id?: number;
  };
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
  all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch?<T = Record<string, unknown>>(
    statements: readonly D1PreparedStatementLike[],
  ): Promise<D1ResultLike<T>[]>;
}

export interface EmailSendPayload {
  to: string | string[];
  from: { email: string; name?: string } | string;
  replyTo?: { email: string; name?: string } | string;
  headers?: Record<string, string>;
  subject: string;
  text?: string;
  html?: string;
}

export interface EmailBindingLike {
  send(message: EmailSendPayload): Promise<{ messageId?: string } | void>;
}

export interface R2ObjectLike {
  key: string;
  size: number;
  etag?: string;
  httpEtag?: string;
  httpMetadata?: {
    contentType?: string;
    cacheControl?: string;
  };
  body?: ReadableStream<Uint8Array> | null;
  range?: { offset?: number; length?: number; suffix?: number };
}

export interface R2GetOptionsLike {
  range?: { offset?: number; length?: number; suffix?: number };
}

export interface R2BucketLike {
  head(key: string): Promise<R2ObjectLike | null>;
  get(key: string, options?: R2GetOptionsLike): Promise<R2ObjectLike | null>;
  put?(
    key: string,
    value: string | ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
}

export interface DurableObjectStubLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  getByName(name: string): DurableObjectStubLike;
}

export interface CloudflareEnvLike {
  CACHE_KV?: KVNamespaceLike;
  DB?: D1DatabaseLike;
  EMAIL?: EmailBindingLike;
  UPDATES_BUCKET?: R2BucketLike;
  UPDATE_HUB?: DurableObjectNamespaceLike;
  UPDATE_WEBHOOK_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_HALO_COUPON_ID?: string;
  BETA_ELIGIBLE_LIMIT?: string;
  BETA_LICENSE_PRIVATE_KEY?: string;
  BETA_DOWNLOAD_SECRET?: string;
  BETA_ADMIN_SECRET?: string;
  BETA_CN_MIRROR_BASE_URL?: string;
  BETA_CN_SIGNING_MODE?: string;
  BETA_CN_SIGNING_SECRET?: string;
}

interface CloudflareContextLike {
  env?: CloudflareEnvLike;
  ctx?: {
    waitUntil?: (promise: Promise<unknown>) => void;
  };
}

function getCloudflareContext(): CloudflareContextLike | null {
  try {
    const sym = Symbol.for("__cloudflare-context__");
    const ctx = (globalThis as Record<symbol, unknown>)[sym] as CloudflareContextLike | undefined;
    return ctx ?? null;
  } catch {
    return null;
  }
}

export async function getCloudflareEnvAsync(): Promise<CloudflareEnvLike | null> {
  const syncEnv = getCloudflareContext()?.env;
  if (syncEnv) return syncEnv;
  try {
    const mod = await import("@opennextjs/cloudflare");
    if (typeof mod.getCloudflareContext === "function") {
      const ctx = (await mod.getCloudflareContext({
        async: true,
      })) as CloudflareContextLike | undefined;
      return ctx?.env ?? null;
    }
  } catch {
    // Ignore outside Cloudflare / Next dev contexts.
  }
  return null;
}

export function getCacheKvBinding(): KVNamespaceLike | null {
  const kv = getCloudflareContext()?.env?.CACHE_KV;
  return kv && typeof kv.get === "function" && typeof kv.put === "function" ? kv : null;
}

export async function getCacheKvBindingAsync(): Promise<KVNamespaceLike | null> {
  const syncKv = getCacheKvBinding();
  if (syncKv) return syncKv;
  const env = await getCloudflareEnvAsync();
  const kv = env?.CACHE_KV;
  return kv && typeof kv.get === "function" && typeof kv.put === "function" ? kv : null;
}

export function getD1Binding(): D1DatabaseLike | null {
  const db = getCloudflareContext()?.env?.DB;
  return db && typeof db.prepare === "function" ? db : null;
}

export async function getD1BindingAsync(): Promise<D1DatabaseLike | null> {
  const syncDb = getD1Binding();
  if (syncDb) return syncDb;
  const env = await getCloudflareEnvAsync();
  const db = env?.DB;
  return db && typeof db.prepare === "function" ? db : null;
}

export function getEmailBinding(): EmailBindingLike | null {
  const email = getCloudflareContext()?.env?.EMAIL;
  return email && typeof email.send === "function" ? email : null;
}

export async function getEmailBindingAsync(): Promise<EmailBindingLike | null> {
  const syncEmail = getEmailBinding();
  if (syncEmail) return syncEmail;
  const env = await getCloudflareEnvAsync();
  const email = env?.EMAIL;
  return email && typeof email.send === "function" ? email : null;
}

export function getUpdatesBucketBinding(): R2BucketLike | null {
  const bucket = getCloudflareContext()?.env?.UPDATES_BUCKET;
  return bucket && typeof bucket.get === "function" && typeof bucket.head === "function"
    ? bucket
    : null;
}

export async function getUpdatesBucketBindingAsync(): Promise<R2BucketLike | null> {
  const syncBucket = getUpdatesBucketBinding();
  if (syncBucket) return syncBucket;
  const env = await getCloudflareEnvAsync();
  const bucket = env?.UPDATES_BUCKET;
  return bucket && typeof bucket.get === "function" && typeof bucket.head === "function"
    ? bucket
    : null;
}

export async function getUpdateHubBindingAsync(): Promise<DurableObjectNamespaceLike | null> {
  const syncHub = getCloudflareContext()?.env?.UPDATE_HUB;
  if (syncHub && typeof syncHub.getByName === "function") return syncHub;
  const env = await getCloudflareEnvAsync();
  const hub = env?.UPDATE_HUB;
  return hub && typeof hub.getByName === "function" ? hub : null;
}

export async function getUpdateWebhookSecretAsync(): Promise<string | null> {
  const env = await getCloudflareEnvAsync();
  const secret =
    (typeof env?.UPDATE_WEBHOOK_SECRET === "string" && env.UPDATE_WEBHOOK_SECRET.trim()) ||
    (typeof process !== "undefined" && process.env?.UPDATE_WEBHOOK_SECRET?.trim()) ||
    null;
  return secret;
}

export async function getStripeConfigAsync(): Promise<{
  secretKey: string | null;
  couponId: string | null;
}> {
  const env = await getCloudflareEnvAsync();
  const secretKey =
    (typeof env?.STRIPE_SECRET_KEY === "string" && env.STRIPE_SECRET_KEY.trim()) ||
    (typeof process !== "undefined" && process.env?.STRIPE_SECRET_KEY?.trim()) ||
    null;
  const couponId =
    (typeof env?.STRIPE_HALO_COUPON_ID === "string" && env.STRIPE_HALO_COUPON_ID.trim()) ||
    (typeof process !== "undefined" && process.env?.STRIPE_HALO_COUPON_ID?.trim()) ||
    null;
  return { secretKey, couponId };
}

export interface BetaConfig {
  eligibleLimit: number;
  licensePrivateKey: string | null;
  downloadSecret: string | null;
  adminSecret: string | null;
  cnMirrorBaseUrl: string | null;
  cnSigningMode: "none" | "aliyun_cdn_type_a" | "tencent_cdn_type_a" | "query_hmac";
  cnSigningSecret: string | null;
}

function readEnvStr(
  env: CloudflareEnvLike | null,
  key: keyof CloudflareEnvLike & string,
): string | null {
  const fromCf = env?.[key];
  if (typeof fromCf === "string" && fromCf.trim()) {
    return fromCf.trim();
  }
  const fromProc = typeof process !== "undefined" ? process.env?.[key] : undefined;
  if (typeof fromProc === "string" && fromProc.trim()) {
    return fromProc.trim();
  }
  return null;
}

export async function getBetaConfigAsync(): Promise<BetaConfig> {
  const env = await getCloudflareEnvAsync();
  const rawLimit = readEnvStr(env, "BETA_ELIGIBLE_LIMIT");
  const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 100;
  const eligibleLimit =
    Number.isFinite(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 100_000 ? parsedLimit : 100;

  const webhookSecret = readEnvStr(env, "UPDATE_WEBHOOK_SECRET");
  const rawMode = (readEnvStr(env, "BETA_CN_SIGNING_MODE") ?? "none").toLowerCase();
  const cnSigningMode =
    rawMode === "aliyun_cdn_type_a" ||
    rawMode === "tencent_cdn_type_a" ||
    rawMode === "query_hmac"
      ? rawMode
      : "none";

  return {
    eligibleLimit,
    licensePrivateKey: readEnvStr(env, "BETA_LICENSE_PRIVATE_KEY"),
    downloadSecret: readEnvStr(env, "BETA_DOWNLOAD_SECRET") ?? webhookSecret,
    adminSecret: readEnvStr(env, "BETA_ADMIN_SECRET") ?? webhookSecret,
    cnMirrorBaseUrl: readEnvStr(env, "BETA_CN_MIRROR_BASE_URL"),
    cnSigningMode,
    cnSigningSecret: readEnvStr(env, "BETA_CN_SIGNING_SECRET"),
  };
}

export function runInBackground(promise: Promise<unknown>): void {
  const safe = promise.catch(() => {});
  try {
    const ctx = getCloudflareContext()?.ctx;
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(safe);
    }
  } catch {
    // Ignore outside Workers request context.
  }
}
