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
  UPDATES_BUCKET?: R2BucketLike;
  UPDATE_HUB?: DurableObjectNamespaceLike;
  UPDATE_WEBHOOK_SECRET?: string;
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
