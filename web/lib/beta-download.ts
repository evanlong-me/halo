import type { BetaConfig, D1DatabaseLike, R2BucketLike } from "./edge-cache.ts";
import { SITE_URL } from "./i18n.ts";

export const DOWNLOAD_TOKEN_TTL_SEC = 900; // 15 minutes
export const BETA_INSTALLER_MANIFEST_KEY = "beta-installer.json";

export type DownloadRouteId = "global" | "cn";

export interface BetaInstallerManifest {
  version: string;
  build: number;
  publishedAt: string;
  artifactKey: string;
  filename: string;
  format: "dmg" | "tar.gz";
  sizeBytes: number;
  sha256: string | null;
  minMacos: string;
  arch: "arm64" | "universal";
  notarized: boolean;
  notes: string;
}

export interface DownloadRouteInfo {
  id: DownloadRouteId;
  recommended: boolean;
  dedicated: boolean;
}

export interface SignedDownloadTokenPayload {
  memberId: number;
  expiresAt: number;
  artifactKey: string;
  filename: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  try {
    const padded = input.replaceAll("-", "+").replaceAll("_", "/").padEnd(
      Math.ceil(input.length / 4) * 4,
      "=",
    );
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Minimal pure-JS MD5 for Aliyun CDN / Tencent EdgeOne Type-A URL auth signing.
 */
function md5Hex(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const bitLen = utf8.length * 8;
  const paddedLen = (((utf8.length + 8) >> 6) + 1) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(utf8);
  buf[utf8.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x1_0000_0000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const k = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x1_0000_0000) >>> 0);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    const m = new Uint32Array(16);
    for (let j = 0; j < 16; j += 1) {
      m[j] = view.getUint32(offset + j * 4, true);
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i += 1) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const temp = d;
      d = c;
      c = b;
      const sum = (a + f + k[i]! + m[g]!) >>> 0;
      const shift = s[i]!;
      const rot = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;
      b = (b + rot) >>> 0;
      a = temp;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createSignedDownloadToken(
  payload: SignedDownloadTokenPayload,
  secret: string,
): Promise<string> {
  const bodyB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await hmacSha256Hex(secret, `halo:dl:v1:${bodyB64}`);
  return `${bodyB64}.${sig}`;
}

export async function verifySignedDownloadToken(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<SignedDownloadTokenPayload | null> {
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [bodyB64, sig] = parts;
  if (!bodyB64 || !sig || !/^[0-9a-f]{64}$/i.test(sig)) return null;

  const expected = await hmacSha256Hex(secret, `halo:dl:v1:${bodyB64}`);
  if (expected.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= expected.charCodeAt(i) ^ sig.toLowerCase().charCodeAt(i);
  }
  if (diff !== 0) return null;

  const rawBytes = base64UrlToBytes(bodyB64);
  if (!rawBytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(rawBytes)) as Partial<SignedDownloadTokenPayload>;
    if (
      typeof parsed.memberId !== "number" ||
      typeof parsed.expiresAt !== "number" ||
      typeof parsed.artifactKey !== "string" ||
      typeof parsed.filename !== "string"
    ) {
      return null;
    }
    if (parsed.expiresAt < nowSec) return null;
    if (!isSafeBetaArtifactKey(parsed.artifactKey)) return null;
    return {
      memberId: parsed.memberId,
      expiresAt: parsed.expiresAt,
      artifactKey: parsed.artifactKey,
      filename: parsed.filename,
    };
  } catch {
    return null;
  }
}

export function isSafeBetaArtifactKey(key: string): boolean {
  if (!key || key.length > 200 || key.startsWith("/") || key.includes("..")) {
    return false;
  }
  return /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+){0,3}$/.test(key);
}

export function detectRequestCountry(request: Request): string {
  const cfCountry = (request as Request & { cf?: { country?: string } }).cf?.country;
  if (typeof cfCountry === "string" && /^[A-Z]{2}$/i.test(cfCountry)) {
    return cfCountry.toUpperCase();
  }
  const headerCountry = request.headers.get("cf-ipcountry")?.trim();
  if (headerCountry && /^[A-Z]{2}$/i.test(headerCountry)) {
    return headerCountry.toUpperCase();
  }
  return "";
}

export function getAvailableDownloadRoutes(
  country: string,
  config: Pick<BetaConfig, "cnMirrorBaseUrl">,
): {
  recommendedRoute: DownloadRouteId;
  routes: DownloadRouteInfo[];
} {
  const hasCnMirror = Boolean(config.cnMirrorBaseUrl);
  const isChina = country === "CN";
  const recommendedRoute: DownloadRouteId = isChina && hasCnMirror ? "cn" : "global";
  return {
    recommendedRoute,
    routes: [
      {
        id: "cn",
        recommended: isChina && hasCnMirror,
        dedicated: hasCnMirror,
      },
      {
        id: "global",
        recommended: !isChina || !hasCnMirror,
        dedicated: true,
      },
    ],
  };
}

export async function buildSignedRouteUrl(opts: {
  route: DownloadRouteId;
  manifest: BetaInstallerManifest;
  memberId: number;
  config: Pick<
    BetaConfig,
    "downloadSecret" | "cnMirrorBaseUrl" | "cnSigningMode" | "cnSigningSecret"
  >;
  siteOrigin?: string;
  nowSec?: number;
  ttlSec?: number;
}): Promise<{ url: string; effectiveRoute: DownloadRouteId; expiresAt: number }> {
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const ttlSec = opts.ttlSec ?? DOWNLOAD_TOKEN_TTL_SEC;
  const expiresAt = nowSec + ttlSec;

  if (opts.route === "cn" && opts.config.cnMirrorBaseUrl) {
    const base = opts.config.cnMirrorBaseUrl.replace(/\/+$/, "");
    const cleanKey = opts.manifest.artifactKey.replace(/^\/+/, "");
    const rawUrl = `${base}/${cleanKey}`;
    const parsed = new URL(rawUrl);

    if (
      (opts.config.cnSigningMode === "aliyun_cdn_type_a" ||
        opts.config.cnSigningMode === "tencent_cdn_type_a") &&
      opts.config.cnSigningSecret
    ) {
      // Standard Aliyun CDN / Tencent EdgeOne Type-A auth_key:
      // md5(uri-timestamp-rand-uid-privateKey)
      const rand = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
      const uid = String(opts.memberId);
      const hash = md5Hex(
        `${parsed.pathname}-${expiresAt}-${rand}-${uid}-${opts.config.cnSigningSecret}`,
      );
      const paramName =
        opts.config.cnSigningMode === "tencent_cdn_type_a" ? "sign" : "auth_key";
      parsed.searchParams.set(paramName, `${expiresAt}-${rand}-${uid}-${hash}`);
    } else if (opts.config.cnSigningMode === "query_hmac" && opts.config.cnSigningSecret) {
      const sig = await hmacSha256Hex(
        opts.config.cnSigningSecret,
        `${parsed.pathname}:${expiresAt}:${opts.memberId}`,
      );
      parsed.searchParams.set("exp", String(expiresAt));
      parsed.searchParams.set("uid", String(opts.memberId));
      parsed.searchParams.set("sig", sig);
    }

    return {
      url: parsed.toString(),
      effectiveRoute: "cn",
      expiresAt,
    };
  }

  if (!opts.config.downloadSecret) {
    throw new Error("download_secret_not_configured");
  }

  const token = await createSignedDownloadToken(
    {
      memberId: opts.memberId,
      expiresAt,
      artifactKey: opts.manifest.artifactKey,
      filename: opts.manifest.filename,
    },
    opts.config.downloadSecret,
  );
  const origin = (opts.siteOrigin || SITE_URL).replace(/\/+$/, "");
  return {
    url: `${origin}/api/beta/download/file?token=${encodeURIComponent(token)}`,
    effectiveRoute: "global",
    expiresAt,
  };
}

export async function loadBetaInstallerManifest(
  bucket: R2BucketLike | null,
): Promise<BetaInstallerManifest | null> {
  if (!bucket) return null;

  // 1. Prefer dedicated beta-installer.json (with .dmg, sha256, notarized metadata)
  try {
    const obj = await bucket.get(BETA_INSTALLER_MANIFEST_KEY);
    if (obj?.body) {
      const raw = (await new Response(obj.body).json()) as Partial<BetaInstallerManifest>;
      if (
        typeof raw.version === "string" &&
        typeof raw.artifactKey === "string" &&
        isSafeBetaArtifactKey(raw.artifactKey)
      ) {
        const filename =
          typeof raw.filename === "string" && raw.filename.trim()
            ? raw.filename.trim()
            : raw.artifactKey.split("/").pop() || `Halo-${raw.version}-macos-arm64.dmg`;
        return {
          version: raw.version,
          build: Number(raw.build ?? 0),
          publishedAt: typeof raw.publishedAt === "string" ? raw.publishedAt : "",
          artifactKey: raw.artifactKey,
          filename,
          format: filename.endsWith(".dmg") ? "dmg" : "tar.gz",
          sizeBytes: Math.max(0, Number(raw.sizeBytes ?? 0)),
          sha256: typeof raw.sha256 === "string" && raw.sha256.trim() ? raw.sha256.trim() : null,
          minMacos: typeof raw.minMacos === "string" && raw.minMacos.trim() ? raw.minMacos.trim() : "14.0",
          arch: raw.arch === "universal" ? "universal" : "arm64",
          notarized: Boolean(raw.notarized),
          notes: typeof raw.notes === "string" ? raw.notes : "",
        };
      }
    }
  } catch {
    // Fall back to latest.json
  }

  // 2. Fallback: read latest.json platform archive if beta-installer.json not published yet
  try {
    const latestObj = await bucket.get("latest.json");
    if (!latestObj?.body) return null;
    const latest = (await new Response(latestObj.body).json()) as {
      version?: string;
      build?: number;
      pub_date?: string;
      notes?: string;
      platforms?: Record<string, { url?: string; sha256?: string }>;
    };
    const mac = latest.platforms?.["macos-aarch64"] ?? latest.platforms?.["darwin-aarch64"];
    if (!latest.version || !mac?.url) return null;
    const urlPath = new URL(mac.url).pathname;
    const key = urlPath.replace(/^\/updates\//, "").replace(/^\/+/, "");
    if (!isSafeBetaArtifactKey(key)) return null;
    const meta = await bucket.head(key);
    const filename = key.split("/").pop() || `Halo-${latest.version}-macos-aarch64.tar.gz`;
    return {
      version: latest.version,
      build: Number(latest.build ?? 0),
      publishedAt: typeof latest.pub_date === "string" ? latest.pub_date : "",
      artifactKey: key,
      filename,
      format: filename.endsWith(".dmg") ? "dmg" : "tar.gz",
      sizeBytes: Number(meta?.size ?? 0),
      sha256: typeof mac.sha256 === "string" ? mac.sha256 : null,
      minMacos: "14.0",
      arch: "arm64",
      notarized: false,
      notes: typeof latest.notes === "string" ? latest.notes : "",
    };
  } catch {
    return null;
  }
}

export async function recordBetaDownloadLog(
  db: D1DatabaseLike,
  entry: {
    memberId: number;
    version: string;
    artifactKey: string;
    route: DownloadRouteId;
    country: string;
    nowSec?: number;
  },
): Promise<void> {
  const nowSec = entry.nowSec ?? Math.floor(Date.now() / 1000);
  try {
    await db
      .prepare(
        `INSERT INTO beta_download_logs
         (member_id, version, artifact_key, route, country, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      )
      .bind(entry.memberId, entry.version, entry.artifactKey, entry.route, entry.country, nowSec)
      .run();
  } catch {
    // Non-fatal audit log write failure
  }
}
