import assert from "node:assert/strict";
import test from "node:test";
import type { D1DatabaseLike, KVNamespaceLike, R2BucketLike } from "./edge-cache.ts";
import {
  buildFeedbackR2Key,
  checkFeedbackRateLimit,
  parseAndSanitizeFeedbackPayload,
  redactServerString,
  saveFeedbackReport,
} from "./feedback.ts";

test("parseAndSanitizeFeedbackPayload validates fields and performs server-side redaction", () => {
  const invalid = parseAndSanitizeFeedbackPayload({ title: "", description: "" });
  assert.equal(invalid.ok, false);

  const parsed = parseAndSanitizeFeedbackPayload(
    {
      schemaVersion: 1,
      clientReportId: "report-12345678",
      source: "agent_prefilled",
      category: "gui_accuracy",
      title: "Click missed on /Users/bob/Desktop",
      description: "Bearer abcdef1234567890 with sk-proj-1234567890abcdefghij",
      session: {
        sessionId: "agent_12345_abc",
        runId: "run_123_x",
        stepCount: 3,
      },
      environment: {
        appVersion: "0.1.18",
        appBuild: 40,
        osVersion: "15.3.1",
      },
      modelConfig: {
        controlProvider: "openai",
        controlModel: "gpt-5.4",
        visionEnabled: true,
      },
      logs: {
        attached: true,
        entries: [
          {
            ts: "2026-12-19T08:00:00Z",
            module: "tool",
            msg: "ran curl ?token=supersecret",
            data: { apiKey: "sk-1234567890abcdefghij" },
          },
        ],
      },
    },
    null,
  );

  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.payload.clientReportId, "report-12345678");
  assert.ok(!parsed.payload.title.includes("/Users/bob"));
  assert.ok(!parsed.payload.description.includes("abcdef1234567890"));
  assert.ok(!parsed.payload.description.includes("sk-proj-1234567890abcdefghij"));
  assert.equal(parsed.payload.logs.entries.length, 1);
  const firstEntry = parsed.payload.logs.entries[0] as { msg: string; data: { apiKey: string } };
  assert.equal(firstEntry.data.apiKey, "[REDACTED]");
  assert.ok(!firstEntry.msg.includes("supersecret"));

  assert.ok(!redactServerString("https://admin:pass123@example.com").includes("pass123"));
});

test("saveFeedbackReport stores full report in R2 under _private/feedback and deduplicates retries via D1", async () => {
  const rows = new Map<string, { ticket_id: string; created_at: number; r2_key: string | null }>();
  const r2Objects = new Map<string, string>();

  const fakeDb: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      return {
        bind(...values: unknown[]) {
          bound = values;
          return this;
        },
        async first<T>() {
          if (query.includes("SELECT ticket_id")) {
            const clientReportId = String(bound[0] ?? "");
            const row = rows.get(clientReportId);
            return (row ?? null) as T | null;
          }
          return null;
        },
        async run() {
          if (query.includes("INSERT INTO halo_feedback")) {
            const ticketId = String(bound[0] ?? "");
            const clientReportId = String(bound[1] ?? "");
            const r2Key = (bound[14] as string | null) ?? null;
            const createdAt = Number(bound[16] ?? Date.now());
            rows.set(clientReportId, { ticket_id: ticketId, created_at: createdAt, r2_key: r2Key });
          }
          return { success: true };
        },
        async all() {
          return { results: [], success: true };
        },
      };
    },
  };

  const fakeBucket: R2BucketLike = {
    async head() {
      return null;
    },
    async get() {
      return null;
    },
    async put(key, value) {
      r2Objects.set(key, String(value));
    },
  };

  const parsed = parseAndSanitizeFeedbackPayload({
    clientReportId: "idemp-report-001",
    category: "bug",
    title: "Test feedback",
    description: "Something happened",
    logs: { attached: true, entries: [{ msg: "log 1" }] },
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const fixedNow = Date.UTC(2026, 11, 19, 8, 45, 0);
  const first = await saveFeedbackReport({
    db: fakeDb,
    bucket: fakeBucket,
    payload: parsed.payload,
    nowMs: fixedNow,
  });
  assert.equal(first.deduplicated, false);
  assert.match(first.ticketId, /^FB-20261219-[A-Z2-9]{4}$/);

  const expectedKey = buildFeedbackR2Key(first.ticketId, fixedNow);
  assert.ok(expectedKey.startsWith("_private/feedback/2026-12/"));
  assert.ok(r2Objects.has(expectedKey));

  // Retry with the exact same clientReportId returns existing ticket without creating duplicate
  const retry = await saveFeedbackReport({
    db: fakeDb,
    bucket: fakeBucket,
    payload: parsed.payload,
    nowMs: fixedNow + 5000,
  });
  assert.equal(retry.deduplicated, true);
  assert.equal(retry.ticketId, first.ticketId);
  assert.equal(r2Objects.size, 1);
});

test("checkFeedbackRateLimit enforces per-IP hourly limit in KV", async () => {
  const store = new Map<string, string>();
  const fakeKv: KVNamespaceLike = {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
  };

  const now = Date.UTC(2026, 11, 19, 9, 0, 0);
  for (let i = 0; i < 10; i += 1) {
    const ok = await checkFeedbackRateLimit(fakeKv, "203.0.113.10", now);
    assert.equal(ok, true);
  }
  const blocked = await checkFeedbackRateLimit(fakeKv, "203.0.113.10", now);
  assert.equal(blocked, false);
});
