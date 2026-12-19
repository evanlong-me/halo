import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSignedRouteUrl,
  createSignedDownloadToken,
  getAvailableDownloadRoutes,
  verifySignedDownloadToken,
  type BetaInstallerManifest,
} from "./beta-download.ts";
import { evaluateMacOsPreflight } from "./macos-preflight.ts";

const SAMPLE_MANIFEST: BetaInstallerManifest = {
  version: "0.1.29",
  build: 52,
  publishedAt: "2026-12-20T00:00:00.000Z",
  artifactKey: "beta/Halo-0.1.29-macos-arm64.dmg",
  filename: "Halo-0.1.29-macos-arm64.dmg",
  format: "dmg",
  sizeBytes: 18_500_000,
  sha256: "a".repeat(64),
  minMacos: "14.0",
  arch: "arm64",
  notarized: false,
  notes: "Closed beta release",
};

test("signed download tokens round-trip and reject expiry or tampering", async () => {
  const secret = "test-download-secret-key-123456";
  const t0 = 1_765_900_000;
  const token = await createSignedDownloadToken(
    {
      memberId: 7,
      expiresAt: t0 + 900,
      artifactKey: SAMPLE_MANIFEST.artifactKey,
      filename: SAMPLE_MANIFEST.filename,
    },
    secret,
  );

  const ok = await verifySignedDownloadToken(token, secret, t0 + 100);
  assert.deepEqual(ok, {
    memberId: 7,
    expiresAt: t0 + 900,
    artifactKey: SAMPLE_MANIFEST.artifactKey,
    filename: SAMPLE_MANIFEST.filename,
  });

  // Expired token rejected
  assert.equal(await verifySignedDownloadToken(token, secret, t0 + 901), null);
  // Wrong secret rejected
  assert.equal(await verifySignedDownloadToken(token, "wrong-secret", t0 + 100), null);
  // Tampered token rejected
  assert.equal(await verifySignedDownloadToken(`${token.slice(0, -2)}ff`, secret, t0 + 100), null);
});

test("download route selection prefers China mirror for CN visitors when configured", async () => {
  const withoutCn = getAvailableDownloadRoutes("CN", { cnMirrorBaseUrl: null });
  assert.equal(withoutCn.recommendedRoute, "global");
  assert.equal(withoutCn.routes.find((r) => r.id === "cn")?.dedicated, false);

  const withCn = getAvailableDownloadRoutes("CN", {
    cnMirrorBaseUrl: "https://cn-dl.example.cn/halo",
  });
  assert.equal(withCn.recommendedRoute, "cn");
  assert.equal(withCn.routes.find((r) => r.id === "cn")?.dedicated, true);

  const signedCn = await buildSignedRouteUrl({
    route: "cn",
    manifest: SAMPLE_MANIFEST,
    memberId: 42,
    config: {
      downloadSecret: "global-secret",
      cnMirrorBaseUrl: "https://cn-dl.example.cn/halo",
      cnSigningMode: "aliyun_cdn_type_a",
      cnSigningSecret: "aliyun-key",
    },
    nowSec: 1_765_900_000,
  });
  assert.equal(signedCn.effectiveRoute, "cn");
  assert.ok(signedCn.url.startsWith("https://cn-dl.example.cn/halo/beta/Halo-0.1.29-macos-arm64.dmg?auth_key="));

  const signedGlobal = await buildSignedRouteUrl({
    route: "global",
    manifest: SAMPLE_MANIFEST,
    memberId: 42,
    config: {
      downloadSecret: "global-secret",
      cnMirrorBaseUrl: "https://cn-dl.example.cn/halo",
      cnSigningMode: "none",
      cnSigningSecret: null,
    },
    siteOrigin: "https://halo.evanlong.me",
    nowSec: 1_765_900_000,
  });
  assert.equal(signedGlobal.effectiveRoute, "global");
  assert.ok(signedGlobal.url.startsWith("https://halo.evanlong.me/api/beta/download/file?token="));
});

test("macOS preflight detector handles Apple Silicon, Intel, old macOS, Safari, and Windows", () => {
  // 1. Chromium on Apple Silicon macOS 15.2 -> all pass
  const m3 = evaluateMacOsPreflight({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0",
    platform: "MacIntel",
    uaDataPlatform: "macOS",
    uaDataArchitecture: "arm",
    uaDataPlatformVersion: "15.2.0",
    webglRenderer: "ANGLE (Apple, Apple M3 Max, OpenGL 4.1)",
  });
  assert.equal(m3.isMacOs, true);
  assert.equal(m3.chip, "apple_silicon");
  assert.equal(m3.osCheck, "pass");
  assert.equal(m3.chipCheck, "pass");
  assert.equal(m3.versionCheck, "pass");
  assert.equal(m3.canDownloadDirectly, true);

  // 2. Safari on Apple Silicon (frozen UA 10_15_7, WebGL says Apple GPU) -> chip pass, version warn
  const safari = evaluateMacOsPreflight({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
    platform: "MacIntel",
    webglRenderer: "Apple GPU",
  });
  assert.equal(safari.isMacOs, true);
  assert.equal(safari.chip, "apple_silicon");
  assert.equal(safari.chipCheck, "pass");
  assert.equal(safari.versionCheck, "warn");
  assert.equal(safari.canDownloadDirectly, true);

  // 3. Intel Mac -> chip fail, requires manual override
  const intel = evaluateMacOsPreflight({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0",
    platform: "MacIntel",
    uaDataPlatform: "macOS",
    uaDataArchitecture: "x86",
    uaDataPlatformVersion: "14.5.0",
    webglRenderer: "Intel(R) Iris(TM) Plus Graphics 655",
  });
  assert.equal(intel.chip, "intel");
  assert.equal(intel.chipCheck, "fail");
  assert.equal(intel.canDownloadDirectly, false);
  assert.equal(intel.needsManualOverride, true);

  // 4. Apple Silicon running macOS 13.6 (< 14.0) -> version fail
  const oldMac = evaluateMacOsPreflight({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0",
    platform: "MacIntel",
    uaDataPlatform: "macOS",
    uaDataArchitecture: "arm",
    uaDataPlatformVersion: "13.6.0",
  });
  assert.equal(oldMac.versionCheck, "fail");
  assert.equal(oldMac.canDownloadDirectly, false);

  // 5. Windows PC -> osCheck fail
  const win = evaluateMacOsPreflight({
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0",
    platform: "Win32",
    uaDataPlatform: "Windows",
  });
  assert.equal(win.isMacOs, false);
  assert.equal(win.osCheck, "fail");
  assert.equal(win.canDownloadDirectly, false);
});
