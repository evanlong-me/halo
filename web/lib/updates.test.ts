import assert from "node:assert/strict";
import test from "node:test";
import {
  inferUpdateCacheControl,
  inferUpdateContentType,
  parseByteRangeHeader,
  sanitizeUpdateKey,
} from "./updates.ts";

test("sanitizeUpdateKey accepts valid artifact paths and rejects traversal", () => {
  assert.equal(sanitizeUpdateKey(["latest.json"]), "latest.json");
  assert.equal(
    sanitizeUpdateKey(["v0.1.2", "me.evanlong.halo-2.nshpkg"]),
    "v0.1.2/me.evanlong.halo-2.nshpkg",
  );
  assert.equal(sanitizeUpdateKey(["..", "secret.txt"]), null);
  assert.equal(sanitizeUpdateKey(["_private", "feedback", "2026-12", "FB-1.json"]), null);
  assert.equal(sanitizeUpdateKey(["feedback", "2026-12", "FB-1.json"]), null);
  assert.equal(sanitizeUpdateKey(["latest.json?foo=1"]), null);
  assert.equal(sanitizeUpdateKey([]), null);
});

test("inferUpdateContentType and cache control distinguish manifests from immutable archives", () => {
  assert.equal(inferUpdateContentType("latest.json"), "application/json; charset=utf-8");
  assert.equal(inferUpdateContentType("latest.json.sig"), "text/plain; charset=utf-8");
  assert.equal(inferUpdateContentType("notes.zh-CN.md"), "text/markdown; charset=utf-8");
  assert.equal(inferUpdateContentType("Halo-0.1.2-macos-arm64.tar.gz"), "application/gzip");

  assert.equal(inferUpdateCacheControl("latest.json"), "public, max-age=0, must-revalidate");
  assert.equal(inferUpdateCacheControl("latest.json.sig"), "public, max-age=0, must-revalidate");
  assert.equal(inferUpdateCacheControl("notes.zh.md"), "public, max-age=0, must-revalidate");
  assert.equal(
    inferUpdateCacheControl("me.evanlong.halo-2.nshpkg"),
    "public, max-age=31536000, immutable",
  );
});

test("parseByteRangeHeader parses standard, open-ended, suffix, and invalid ranges", () => {
  assert.deepEqual(parseByteRangeHeader("bytes=0-99", 1000), { start: 0, end: 99 });
  assert.deepEqual(parseByteRangeHeader("bytes=500-", 1000), { start: 500, end: 999 });
  assert.deepEqual(parseByteRangeHeader("bytes=-200", 1000), { start: 800, end: 999 });
  assert.deepEqual(parseByteRangeHeader("bytes=0-5000", 1000), { start: 0, end: 999 });
  assert.equal(parseByteRangeHeader("bytes=1000-1200", 1000), "invalid");
  assert.equal(parseByteRangeHeader("bytes=500-100", 1000), "invalid");
  assert.equal(parseByteRangeHeader(null, 1000), null);
});
