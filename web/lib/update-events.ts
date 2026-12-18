export type UpdateTrack = "shell" | "package";

export type UpdateEventSource = "release_script" | "github_webhook" | "manifest_sync";

export interface UpdateReleaseEvent {
  type: "release";
  releaseKey: string;
  track: UpdateTrack;
  version: string;
  build: number | null;
  notes?: string;
  publishedAt: string;
  source: UpdateEventSource;
  manifestUrl: string;
  etag?: string | null;
}

export type UpdateHubServerMessage =
  | {
      type: "hello";
      connectedAt: string;
      latest: UpdateReleaseEvent | null;
    }
  | {
      type: "release";
      event: UpdateReleaseEvent;
    };

export const DEFAULT_MANIFEST_URL = "https://halo.evanlong.me/updates/latest.json";

export function computeReleaseKey(
  track: UpdateTrack,
  version: string,
  build: number | null,
): string {
  const cleanVersion = version.trim();
  if (track === "package" && typeof build === "number" && Number.isFinite(build) && build > 0) {
    return `package:${cleanVersion}:${Math.trunc(build)}`;
  }
  return `shell:${cleanVersion}`;
}

interface RawManifestShape {
  version?: unknown;
  notes?: unknown;
  platforms?: unknown;
  package?: {
    version?: unknown;
    build?: unknown;
    notes?: unknown;
  } | null;
}

export function parseManifestToReleaseEvent(
  rawManifest: unknown,
  opts: {
    source: UpdateEventSource;
    etag?: string | null;
    publishedAt?: string;
    manifestUrl?: string;
  },
): UpdateReleaseEvent | null {
  if (!rawManifest || typeof rawManifest !== "object") {
    return null;
  }
  const manifest = rawManifest as RawManifestShape;
  const topVersion = typeof manifest.version === "string" ? manifest.version.trim() : "";
  const platformsObj =
    manifest.platforms && typeof manifest.platforms === "object" && !Array.isArray(manifest.platforms)
      ? (manifest.platforms as Record<string, unknown>)
      : null;
  const hasShellPlatforms = Boolean(platformsObj && Object.keys(platformsObj).length > 0);

  const pkg =
    manifest.package && typeof manifest.package === "object" ? manifest.package : null;
  const pkgVersion =
    typeof pkg?.version === "string" && pkg.version.trim() ? pkg.version.trim() : topVersion;
  const pkgBuild =
    typeof pkg?.build === "number" && Number.isFinite(pkg.build) && pkg.build > 0
      ? Math.trunc(pkg.build)
      : null;

  const rawNotes =
    typeof manifest.notes === "string"
      ? manifest.notes.trim()
      : typeof pkg?.notes === "string"
        ? pkg.notes.trim()
        : "";
  const notes = rawNotes || undefined;

  const publishedAt = opts.publishedAt || new Date().toISOString();
  const manifestUrl = opts.manifestUrl || DEFAULT_MANIFEST_URL;
  const etag = opts.etag ?? null;

  if (hasShellPlatforms && topVersion) {
    return {
      type: "release",
      releaseKey: computeReleaseKey("shell", topVersion, null),
      track: "shell",
      version: topVersion,
      build: pkgBuild,
      notes,
      publishedAt,
      source: opts.source,
      manifestUrl,
      etag,
    };
  }

  if (pkgVersion && pkgBuild !== null) {
    return {
      type: "release",
      releaseKey: computeReleaseKey("package", pkgVersion, pkgBuild),
      track: "package",
      version: pkgVersion,
      build: pkgBuild,
      notes,
      publishedAt,
      source: opts.source,
      manifestUrl,
      etag,
    };
  }

  if (topVersion) {
    return {
      type: "release",
      releaseKey: computeReleaseKey("shell", topVersion, null),
      track: "shell",
      version: topVersion,
      build: null,
      notes,
      publishedAt,
      source: opts.source,
      manifestUrl,
      etag,
    };
  }

  return null;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase();
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
    return null;
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function computeHmacSha256Hex(secret: string, bodyText: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(bodyText));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyHmacSha256Signature(
  secret: string,
  bodyText: string,
  signatureHeader: string | null,
): Promise<boolean> {
  if (!secret || !signatureHeader) return false;
  const trimmed = signatureHeader.trim();
  const match = trimmed.match(/^sha256=([0-9a-f]{64})$/i);
  if (!match) return false;

  const provided = hexToBytes(match[1]);
  if (!provided) return false;

  const expectedHex = await computeHmacSha256Hex(secret, bodyText);
  const expected = hexToBytes(expectedHex);
  if (!expected) return false;

  return timingSafeEqualBytes(provided, expected);
}

export async function verifyWebhookAuth(
  headers: Headers,
  bodyText: string,
  secret: string | null,
): Promise<{ ok: boolean; method: "hmac" | "bearer" | "none"; reason?: string }> {
  const cleanSecret = secret?.trim() ?? "";
  if (!cleanSecret) {
    return { ok: false, method: "none", reason: "webhook_secret_not_configured" };
  }

  const sigHeader =
    headers.get("x-hub-signature-256") ?? headers.get("x-halo-signature-256");
  if (sigHeader) {
    const valid = await verifyHmacSha256Signature(cleanSecret, bodyText, sigHeader);
    return valid
      ? { ok: true, method: "hmac" }
      : { ok: false, method: "hmac", reason: "invalid_signature" };
  }

  const authHeader = headers.get("authorization");
  if (authHeader) {
    const m = authHeader.trim().match(/^Bearer\s+(.+)$/i);
    if (m) {
      const enc = new TextEncoder();
      const valid = timingSafeEqualBytes(enc.encode(m[1].trim()), enc.encode(cleanSecret));
      return valid
        ? { ok: true, method: "bearer" }
        : { ok: false, method: "bearer", reason: "invalid_bearer_token" };
    }
  }

  return { ok: false, method: "none", reason: "missing_credentials" };
}

export function shouldTriggerBroadcastForGitHubEvent(
  githubEvent: string | null,
  payload: unknown,
): { trigger: boolean; isPing: boolean; reason: string } {
  const eventName = githubEvent?.trim().toLowerCase() ?? "";
  if (!eventName) {
    return { trigger: true, isPing: false, reason: "direct_webhook" };
  }
  if (eventName === "ping") {
    return { trigger: false, isPing: true, reason: "github_ping" };
  }

  const body =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};

  if (eventName === "release") {
    const action = typeof body.action === "string" ? body.action.toLowerCase() : "";
    if (action === "published" || action === "released") {
      return { trigger: true, isPing: false, reason: `github_release_${action}` };
    }
    return { trigger: false, isPing: false, reason: `github_release_ignored_${action || "unknown"}` };
  }

  if (eventName === "push") {
    const ref = typeof body.ref === "string" ? body.ref : "";
    if (ref.startsWith("refs/tags/v")) {
      return { trigger: true, isPing: false, reason: "github_version_tag_push" };
    }
    const commits = Array.isArray(body.commits) ? body.commits : [];
    for (const c of commits) {
      if (!c || typeof c !== "object") continue;
      const commit = c as {
        added?: unknown;
        modified?: unknown;
        removed?: unknown;
      };
      const files = [
        ...(Array.isArray(commit.added) ? commit.added : []),
        ...(Array.isArray(commit.modified) ? commit.modified : []),
      ];
      if (files.some((f) => typeof f === "string" && f === "nsh.json")) {
        return { trigger: true, isPing: false, reason: "github_push_nsh_json" };
      }
    }
    return { trigger: false, isPing: false, reason: "github_push_no_release_change" };
  }

  return { trigger: false, isPing: false, reason: `github_event_ignored_${eventName}` };
}
