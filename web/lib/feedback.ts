import type { D1DatabaseLike, KVNamespaceLike, R2BucketLike } from "./edge-cache.ts";

export type FeedbackCategory =
  | "bug"
  | "gui_accuracy"
  | "voice"
  | "model"
  | "performance"
  | "other";

export type FeedbackSource = "user_manual" | "agent_prefilled";

export interface SanitizedFeedbackPayload {
  schemaVersion: 1;
  clientReportId: string;
  source: FeedbackSource;
  category: FeedbackCategory;
  title: string;
  description: string;
  contact: string;
  session?: {
    sessionId?: string;
    runId?: string;
    mode?: string;
    promptSummary?: string;
    stepCount?: number;
    lastOutcomeSummary?: string;
    hadUserCorrection?: boolean;
  };
  environment: {
    appVersion: string;
    appBuild: number | null;
    packageVersion: string | null;
    packageBuild: number | null;
    nshVersion: string;
    osName: string;
    osVersion: string;
    osBuild: string;
    arch: string;
    locale: string;
  };
  modelConfig: {
    controlProvider: string;
    controlModel: string;
    controlThinkingLevel: string;
    visionEnabled: boolean;
    backgroundProvider: string;
    backgroundModel: string;
    asrReady: boolean;
    ttsReady: boolean;
    ttsVoice: string;
    mcpServerCount: number;
  };
  logs: {
    attached: boolean;
    truncated: boolean;
    totalMatched: number;
    entries: unknown[];
  };
}

export const MAX_FEEDBACK_BODY_BYTES = 262_144; // 256 KiB
const MAX_LOG_ENTRIES = 200;
const RATE_LIMIT_WINDOW_SEC = 3600;
const RATE_LIMIT_MAX_PER_WINDOW = 10;

const VALID_CATEGORIES = new Set<FeedbackCategory>([
  "bug",
  "gui_accuracy",
  "voice",
  "model",
  "performance",
  "other",
]);

const VALID_SOURCES = new Set<FeedbackSource>(["user_manual", "agent_prefilled"]);

const SENSITIVE_KEY_RE =
  /^(?:api[_-]?key|x[_-]?api[_-]?key|token|access[_-]?token|refresh[_-]?token|authorization|cookie|secret|password|passwd|private[_-]?key)$/i;

const REDACTED = "[REDACTED]";
const TICKET_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function redactServerString(raw: string, maxLen = 4000): string {
  let out = raw
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]")
    .replace(/\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, REDACTED)
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, REDACTED)
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1$2:[REDACTED]@")
    .replace(
      /([?&](?:api[_-]?key|apikey|key|token|access[_-]?token|secret|password)=)[^&\s"'`]+/gi,
      `$1${REDACTED}`,
    )
    .replace(/\/Users\/[^/\s"'`]+/g, "~")
    .replace(/\/home\/[^/\s"'`]+/g, "~");

  if (out.length > maxLen) {
    out = out.slice(0, maxLen);
  }
  return out;
}

function redactServerValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "boolean" || typeof value === "number") {
    return typeof value === "number" && !Number.isFinite(value) ? null : value;
  }
  if (typeof value === "string") {
    return redactServerString(value, 1600);
  }
  if (depth >= 5) return "[Truncated]";
  if (Array.isArray(value)) {
    return value.slice(0, MAX_LOG_ENTRIES).map((item) => redactServerValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 32)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = REDACTED;
      } else {
        out[k] = redactServerValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value).slice(0, 200);
}

function cleanStr(val: unknown, maxLen: number): string {
  if (typeof val !== "string") return "";
  return redactServerString(val.trim(), maxLen);
}

function cleanOptionalInt(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.trunc(val);
  }
  return null;
}

export function parseAndSanitizeFeedbackPayload(
  raw: unknown,
  idempotencyHeader?: string | null,
): { ok: true; payload: SanitizedFeedbackPayload } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "invalid_payload" };
  }
  const obj = raw as Record<string, unknown>;
  const rawReportId =
    cleanStr(obj.clientReportId, 64) || cleanStr(idempotencyHeader ?? "", 64);
  const clientReportId = rawReportId && /^[A-Za-z0-9._-]{8,64}$/.test(rawReportId)
    ? rawReportId
    : crypto.randomUUID();

  const rawSource = cleanStr(obj.source, 32) as FeedbackSource;
  const source: FeedbackSource = VALID_SOURCES.has(rawSource) ? rawSource : "user_manual";

  const rawCat = cleanStr(obj.category, 32) as FeedbackCategory;
  const category: FeedbackCategory = VALID_CATEGORIES.has(rawCat) ? rawCat : "other";

  const title = cleanStr(obj.title, 120);
  const description = cleanStr(obj.description, 4000);
  if (!title && !description) {
    return { ok: false, error: "missing_title_or_description" };
  }

  const contact = cleanStr(obj.contact, 120);

  const rawSession =
    obj.session && typeof obj.session === "object" && !Array.isArray(obj.session)
      ? (obj.session as Record<string, unknown>)
      : null;

  const session = rawSession
    ? {
        ...(cleanStr(rawSession.sessionId, 80) ? { sessionId: cleanStr(rawSession.sessionId, 80) } : {}),
        ...(cleanStr(rawSession.runId, 80) ? { runId: cleanStr(rawSession.runId, 80) } : {}),
        ...(cleanStr(rawSession.mode, 32) ? { mode: cleanStr(rawSession.mode, 32) } : {}),
        ...(cleanStr(rawSession.promptSummary, 240)
          ? { promptSummary: cleanStr(rawSession.promptSummary, 240) }
          : {}),
        ...(typeof rawSession.stepCount === "number" && Number.isFinite(rawSession.stepCount)
          ? { stepCount: Math.max(0, Math.trunc(rawSession.stepCount)) }
          : {}),
        ...(cleanStr(rawSession.lastOutcomeSummary, 300)
          ? { lastOutcomeSummary: cleanStr(rawSession.lastOutcomeSummary, 300) }
          : {}),
        ...(rawSession.hadUserCorrection === true ? { hadUserCorrection: true } : {}),
      }
    : undefined;

  const rawEnv =
    obj.environment && typeof obj.environment === "object" && !Array.isArray(obj.environment)
      ? (obj.environment as Record<string, unknown>)
      : {};

  const environment = {
    appVersion: cleanStr(rawEnv.appVersion, 40) || "unknown",
    appBuild: cleanOptionalInt(rawEnv.appBuild),
    packageVersion: cleanStr(rawEnv.packageVersion, 40) || null,
    packageBuild: cleanOptionalInt(rawEnv.packageBuild),
    nshVersion: cleanStr(rawEnv.nshVersion, 40) || "unknown",
    osName: cleanStr(rawEnv.osName, 32) || "macOS",
    osVersion: cleanStr(rawEnv.osVersion, 40) || "unknown",
    osBuild: cleanStr(rawEnv.osBuild, 40) || "unknown",
    arch: cleanStr(rawEnv.arch, 24) || "arm64",
    locale: cleanStr(rawEnv.locale, 32) || "zh-CN",
  };

  const rawModel =
    obj.modelConfig && typeof obj.modelConfig === "object" && !Array.isArray(obj.modelConfig)
      ? (obj.modelConfig as Record<string, unknown>)
      : {};

  const modelConfig = {
    controlProvider: cleanStr(rawModel.controlProvider, 40),
    controlModel: cleanStr(rawModel.controlModel, 80),
    controlThinkingLevel: cleanStr(rawModel.controlThinkingLevel, 24),
    visionEnabled: Boolean(rawModel.visionEnabled),
    backgroundProvider: cleanStr(rawModel.backgroundProvider, 40),
    backgroundModel: cleanStr(rawModel.backgroundModel, 80),
    asrReady: Boolean(rawModel.asrReady),
    ttsReady: Boolean(rawModel.ttsReady),
    ttsVoice: cleanStr(rawModel.ttsVoice, 40),
    mcpServerCount:
      typeof rawModel.mcpServerCount === "number" && Number.isFinite(rawModel.mcpServerCount)
        ? Math.max(0, Math.trunc(rawModel.mcpServerCount))
        : 0,
  };

  const rawLogs =
    obj.logs && typeof obj.logs === "object" && !Array.isArray(obj.logs)
      ? (obj.logs as Record<string, unknown>)
      : {};
  const rawEntries = Array.isArray(rawLogs.entries) ? rawLogs.entries.slice(-MAX_LOG_ENTRIES) : [];
  const entries = rawEntries.map((item) => redactServerValue(item, 0));

  return {
    ok: true,
    payload: {
      schemaVersion: 1,
      clientReportId,
      source,
      category,
      title: title || "问题反馈",
      description,
      contact,
      ...(session && Object.keys(session).length > 0 ? { session } : {}),
      environment,
      modelConfig,
      logs: {
        attached: Boolean(rawLogs.attached) && entries.length > 0,
        truncated: Boolean(rawLogs.truncated) || (Array.isArray(rawLogs.entries) && rawLogs.entries.length > MAX_LOG_ENTRIES),
        totalMatched:
          typeof rawLogs.totalMatched === "number" && Number.isFinite(rawLogs.totalMatched)
            ? Math.max(entries.length, Math.trunc(rawLogs.totalMatched))
            : entries.length,
        entries,
      },
    },
  };
}

export function generateFeedbackTicketId(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (let i = 0; i < bytes.length; i += 1) {
    suffix += TICKET_ALPHABET[bytes[i]! % TICKET_ALPHABET.length];
  }
  return `FB-${y}${m}${day}-${suffix}`;
}

export function buildFeedbackR2Key(ticketId: string, nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return `_private/feedback/${ym}/${ticketId}.json`;
}

export async function checkFeedbackRateLimit(
  kv: KVNamespaceLike | null,
  clientIp: string,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!kv) return true;
  const hourBucket = Math.floor(nowMs / (RATE_LIMIT_WINDOW_SEC * 1000));
  const cleanIp = clientIp.replace(/[^a-zA-Z0-9:._-]/g, "").slice(0, 64) || "unknown";
  const key = `feedback:rl:${cleanIp}:${hourBucket}`;
  try {
    const raw = await kv.get(key);
    const count = raw ? Number.parseInt(raw, 10) || 0 : 0;
    if (count >= RATE_LIMIT_MAX_PER_WINDOW) {
      return false;
    }
    await kv.put(key, String(count + 1), { expirationTtl: RATE_LIMIT_WINDOW_SEC + 120 });
    return true;
  } catch {
    return true;
  }
}

export async function saveFeedbackReport(params: {
  db: D1DatabaseLike | null;
  bucket: R2BucketLike | null;
  payload: SanitizedFeedbackPayload;
  nowMs?: number;
}): Promise<{ ticketId: string; receivedAt: string; deduplicated: boolean }> {
  const nowMs = params.nowMs ?? Date.now();
  const receivedAt = new Date(nowMs).toISOString();

  // Idempotency check on client_report_id
  if (params.db) {
    const existing = await params.db
      .prepare("SELECT ticket_id, created_at FROM halo_feedback WHERE client_report_id = ? LIMIT 1")
      .bind(params.payload.clientReportId)
      .first<{ ticket_id?: string; created_at?: number }>();
    if (existing?.ticket_id) {
      return {
        ticketId: existing.ticket_id,
        receivedAt: existing.created_at ? new Date(existing.created_at).toISOString() : receivedAt,
        deduplicated: true,
      };
    }
  }

  const ticketId = generateFeedbackTicketId(nowMs);
  const r2Key = buildFeedbackR2Key(ticketId, nowMs);
  const serialized = JSON.stringify({
    ticketId,
    receivedAt,
    ...params.payload,
  });

  let storedInR2 = false;
  if (params.bucket && typeof params.bucket.put === "function") {
    try {
      await params.bucket.put(r2Key, serialized, {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
      storedInR2 = true;
    } catch {
      storedInR2 = false;
    }
  }

  if (params.db) {
    await params.db
      .prepare(
        `INSERT INTO halo_feedback (
          ticket_id, client_report_id, source, category, title, description, contact,
          session_id, run_id, app_version, app_build, os_version, control_model,
          log_count, r2_key, payload_json, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      )
      .bind(
        ticketId,
        params.payload.clientReportId,
        params.payload.source,
        params.payload.category,
        params.payload.title,
        params.payload.description,
        params.payload.contact,
        params.payload.session?.sessionId ?? null,
        params.payload.session?.runId ?? null,
        params.payload.environment.appVersion,
        params.payload.environment.appBuild,
        params.payload.environment.osVersion,
        params.payload.modelConfig.controlModel,
        params.payload.logs.entries.length,
        storedInR2 ? r2Key : null,
        storedInR2 ? null : serialized.slice(0, 64_000),
        nowMs,
      )
      .run();
  }

  return { ticketId, receivedAt, deduplicated: false };
}
