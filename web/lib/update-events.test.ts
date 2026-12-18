import assert from "node:assert/strict";
import test from "node:test";
import {
  computeHmacSha256Hex,
  computeReleaseKey,
  parseManifestToReleaseEvent,
  shouldTriggerBroadcastForGitHubEvent,
  verifyHmacSha256Signature,
  verifyWebhookAuth,
} from "./update-events.ts";

test("parseManifestToReleaseEvent distinguishes package hot-updates from full shell updates", () => {
  const hotManifest = {
    id: "me.evanlong.halo",
    version: "0.1.14",
    notes: "优化自动更新推送机制\n",
    platforms: {},
    package: {
      version: "0.1.14",
      build: 35,
      url: "https://halo.evanlong.me/updates/me.evanlong.halo-35.nshpkg",
      size: 2888248,
    },
  };
  const hotEvent = parseManifestToReleaseEvent(hotManifest, {
    source: "release_script",
    etag: "\"abc123\"",
    publishedAt: "2026-12-18T14:30:00.000Z",
  });
  assert.ok(hotEvent);
  assert.equal(hotEvent.track, "package");
  assert.equal(hotEvent.version, "0.1.14");
  assert.equal(hotEvent.build, 35);
  assert.equal(hotEvent.releaseKey, "package:0.1.14:35");
  assert.equal(hotEvent.notes, "优化自动更新推送机制");
  assert.equal(hotEvent.etag, "\"abc123\"");

  const fullManifest = {
    id: "me.evanlong.halo",
    version: "0.1.15",
    notes: "升级原生能力",
    platforms: {
      "darwin-aarch64": {
        url: "https://halo.evanlong.me/updates/Halo-0.1.15-macos-aarch64.tar.gz",
      },
    },
  };
  const fullEvent = parseManifestToReleaseEvent(fullManifest, {
    source: "github_webhook",
    publishedAt: "2026-12-18T14:35:00.000Z",
  });
  assert.ok(fullEvent);
  assert.equal(fullEvent.track, "shell");
  assert.equal(fullEvent.version, "0.1.15");
  assert.equal(fullEvent.build, null);
  assert.equal(fullEvent.releaseKey, "shell:0.1.15");
  assert.equal(computeReleaseKey("shell", "0.1.15", 36), "shell:0.1.15");
  assert.equal(computeReleaseKey("package", "0.1.14", 35), "package:0.1.14:35");
});

test("verifyWebhookAuth validates HMAC-SHA256 signatures and Bearer tokens safely", async () => {
  const secret = "test-halo-webhook-secret-2026";
  const body = JSON.stringify({ source: "release_script", version: "0.1.14", build: 35 });
  const sigHex = await computeHmacSha256Hex(secret, body);

  assert.equal(await verifyHmacSha256Signature(secret, body, `sha256=${sigHex}`), true);
  assert.equal(await verifyHmacSha256Signature(secret, `${body} `, `sha256=${sigHex}`), false);
  assert.equal(await verifyHmacSha256Signature(secret, body, "sha256=deadbeef"), false);

  const githubHeaders = new Headers({ "x-hub-signature-256": `sha256=${sigHex}` });
  assert.deepEqual(await verifyWebhookAuth(githubHeaders, body, secret), {
    ok: true,
    method: "hmac",
  });

  const haloHeaders = new Headers({ "x-halo-signature-256": `sha256=${sigHex}` });
  assert.deepEqual(await verifyWebhookAuth(haloHeaders, body, secret), {
    ok: true,
    method: "hmac",
  });

  const bearerHeaders = new Headers({ authorization: `Bearer ${secret}` });
  assert.deepEqual(await verifyWebhookAuth(bearerHeaders, body, secret), {
    ok: true,
    method: "bearer",
  });

  const badBearer = new Headers({ authorization: "Bearer wrong-secret" });
  assert.equal((await verifyWebhookAuth(badBearer, body, secret)).ok, false);

  const missing = new Headers();
  assert.equal((await verifyWebhookAuth(missing, body, secret)).ok, false);
  assert.equal(
    (await verifyWebhookAuth(bearerHeaders, body, null)).reason,
    "webhook_secret_not_configured",
  );
});

test("shouldTriggerBroadcastForGitHubEvent filters pings, drafts, and non-release pushes", () => {
  assert.deepEqual(shouldTriggerBroadcastForGitHubEvent(null, {}), {
    trigger: true,
    isPing: false,
    reason: "direct_webhook",
  });
  assert.deepEqual(shouldTriggerBroadcastForGitHubEvent("ping", {}), {
    trigger: false,
    isPing: true,
    reason: "github_ping",
  });
  assert.equal(
    shouldTriggerBroadcastForGitHubEvent("release", { action: "published" }).trigger,
    true,
  );
  assert.equal(
    shouldTriggerBroadcastForGitHubEvent("release", { action: "created" }).trigger,
    false,
  );
  assert.equal(
    shouldTriggerBroadcastForGitHubEvent("push", { ref: "refs/tags/v0.1.15", commits: [] }).trigger,
    true,
  );
  assert.equal(
    shouldTriggerBroadcastForGitHubEvent("push", {
      ref: "refs/heads/main",
      commits: [{ modified: ["nsh.json"] }],
    }).trigger,
    true,
  );
  assert.equal(
    shouldTriggerBroadcastForGitHubEvent("push", {
      ref: "refs/heads/main",
      commits: [{ modified: ["README.md"] }],
    }).trigger,
    false,
  );
});
