import { activeAgentId, agents, ephemeralSession, findAgentById } from "../../memory/sessions";
import { LEVEL_RANK, LOG_DIR, LOG_MAX_BYTES_PER_DAY, LOG_RETENTION_DAYS, VALID_MODULES, type HaloLogEntry, type HaloLogError, type LogLevel, type LogModule, type LogQueryOptions, type LogQueryResult, type LogQuerySummaryByModule } from "./types";
import { redactError, redactString, redactValue } from "./redact";
import { dedupeKeyForEntry, formatLocalDateKey, loggerCtx, logFilePathForDate, memoryRing } from "./storage";

export function sanitizeEntryForCloud(entry: HaloLogEntry): HaloLogEntry {
  return {
    ...entry,
    msg: redactString(entry.msg, { maxLen: 240, anonymizePaths: true }),
    ...(entry.data
      ? {
          data: redactValue(entry.data, {
            maxStrLen: 280,
            anonymizePaths: true,
          }) as Record<string, unknown>,
        }
      : {}),
    ...(entry.error ? { error: redactError(entry.error, { anonymizePaths: true }) } : {}),
  };
}

function parseLogLine(raw: string): HaloLogEntry | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed[0] !== "{") return null;
  try {
    const obj = JSON.parse(trimmed) as Partial<HaloLogEntry> & Record<string, unknown>;
    if (typeof obj.ts !== "string" || typeof obj.msg !== "string" || typeof obj.event !== "string") {
      return null;
    }
    const mod = typeof obj.module === "string" && VALID_MODULES.has(obj.module as LogModule)
      ? (obj.module as LogModule)
      : "system";
    const lvl: LogLevel =
      obj.level === "debug" || obj.level === "info" || obj.level === "warn" || obj.level === "error"
        ? obj.level
        : "info";
    const tsMs =
      typeof obj.tsMs === "number" && Number.isFinite(obj.tsMs)
        ? obj.tsMs
        : Date.parse(obj.ts) || 0;
    return {
      v: 1,
      ts: obj.ts,
      tsMs,
      level: lvl,
      module: mod,
      event: obj.event,
      ...(typeof obj.sessionId === "string" ? { sessionId: obj.sessionId } : {}),
      ...(typeof obj.runId === "string" ? { runId: obj.runId } : {}),
      ...(typeof obj.turnId === "string" ? { turnId: obj.turnId } : {}),
      ...(typeof obj.step === "number" ? { step: obj.step } : {}),
      ...(obj.mode === "control" || obj.mode === "realtime" || obj.mode === "ptt" || obj.mode === "replay"
        ? { mode: obj.mode }
        : {}),
      ...(typeof obj.ok === "boolean" ? { ok: obj.ok } : {}),
      ...(typeof obj.durationMs === "number" ? { durationMs: obj.durationMs } : {}),
      msg: obj.msg,
      ...(obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)
        ? { data: obj.data as Record<string, unknown> }
        : {}),
      ...(obj.error && typeof obj.error === "object"
        ? { error: obj.error as HaloLogError }
        : {}),
    };
  } catch {
    return null;
  }
}

function resolveSessionFilter(raw?: string): string | undefined {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return undefined;
  const low = trimmed.toLowerCase();
  if (low === "current") {
    return loggerCtx.activeContext.sessionId ?? activeAgentId() ?? ephemeralSession()?.id ?? agents()[0]?.id;
  }
  if (low === "latest" || low === "last") {
    return agents()[0]?.id ?? ephemeralSession()?.id ?? loggerCtx.activeContext.sessionId;
  }
  return trimmed;
}

export async function queryLogs(opts: LogQueryOptions = {}): Promise<LogQueryResult> {
  const nowMs = loggerCtx.adapters.now();
  const resolvedSessionId = resolveSessionFilter(opts.sessionId);
  const runIdFilter = opts.runId?.trim() || undefined;
  const hasExplicitId = Boolean(resolvedSessionId || runIdFilter);

  const defaultMinutes = hasExplicitId ? LOG_RETENTION_DAYS * 1440 : 60;
  const clampedMinutes = Math.max(
    1,
    Math.min(LOG_RETENTION_DAYS * 1440, Math.round(opts.sinceMinutes ?? defaultMinutes)),
  );
  const sinceMs = nowMs - clampedMinutes * 60_000;
  const minRank = LEVEL_RANK[opts.minLevel ?? "info"] ?? 1;
  const moduleSet =
    Array.isArray(opts.modules) && opts.modules.length > 0
      ? new Set(opts.modules.filter((m): m is LogModule => VALID_MODULES.has(m)))
      : null;
  const keyword = opts.keyword?.trim().toLowerCase() || "";
  const limit = Math.max(1, Math.min(200, Math.round(opts.limit ?? 40)));

  // Determine which daily files fall inside [sinceMs, nowMs]
  const dayKeys: string[] = [];
  const seenDays = new Set<string>();
  const totalDays = Math.min(LOG_RETENTION_DAYS, Math.ceil(clampedMinutes / 1440) + 1);
  for (let i = 0; i < totalDays; i += 1) {
    const key = formatLocalDateKey(nowMs - i * 86_400_000);
    if (!seenDays.has(key)) {
      seenDays.add(key);
      dayKeys.push(key);
    }
  }

  // Read daily files in parallel (bounded <= 14 files)
  const diskResults = await Promise.all(
    dayKeys.map(async (key) => {
      const res = await loggerCtx.adapters
        .readText(logFilePathForDate(key), LOG_MAX_BYTES_PER_DAY)
        .catch(() => ({ ok: false, exists: false, content: "" }));
      if (!res.ok || !res.exists || !res.content) return [] as HaloLogEntry[];
      const lines = res.content.split("\n");
      const parsed: HaloLogEntry[] = [];
      for (let i = 0; i < lines.length; i += 1) {
        const entry = parseLogLine(lines[i]!);
        if (entry) parsed.push(entry);
      }
      return parsed;
    }),
  );

  // Merge disk + in-memory ring buffer with deduplication so freshly logged events are always visible
  const seenEntries = new Set<string>();
  const combined: HaloLogEntry[] = [];
  for (const list of diskResults) {
    for (const entry of list) {
      const k = dedupeKeyForEntry(entry);
      if (seenEntries.has(k)) continue;
      seenEntries.add(k);
      combined.push(entry);
    }
  }
  for (const entry of memoryRing) {
    const k = dedupeKeyForEntry(entry);
    if (seenEntries.has(k)) continue;
    seenEntries.add(k);
    combined.push(entry);
  }

  const matched = combined
    .filter((entry) => {
      if (entry.tsMs < sinceMs) return false;
      if (LEVEL_RANK[entry.level] < minRank) return false;
      if (resolvedSessionId && entry.sessionId !== resolvedSessionId) return false;
      if (runIdFilter && entry.runId !== runIdFilter) return false;
      if (moduleSet && !moduleSet.has(entry.module)) return false;
      if (keyword) {
        const haystack = `${entry.event}\n${entry.msg}\n${entry.error?.message ?? ""}\n${entry.data ? JSON.stringify(entry.data) : ""}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    })
    .sort((a, b) => a.tsMs - b.tsMs);

  const summaryByModule: Partial<Record<LogModule, LogQuerySummaryByModule>> = {};
  const sessionSet = new Set<string>();
  const runSet = new Set<string>();
  let errorCount = 0;
  let warnCount = 0;
  const recentErrors: LogQueryResult["recentErrors"] = [];

  for (const e of matched) {
    if (e.sessionId) sessionSet.add(e.sessionId);
    if (e.runId) runSet.add(e.runId);
    const stat = summaryByModule[e.module] ?? { total: 0, errors: 0, warns: 0 };
    stat.total += 1;
    if (e.level === "error") {
      stat.errors += 1;
      errorCount += 1;
      recentErrors.push({
        ts: e.ts,
        module: e.module,
        event: e.event,
        ...(e.sessionId ? { sessionId: e.sessionId } : {}),
        ...(e.runId ? { runId: e.runId } : {}),
        msg: e.msg,
        ...(e.error?.message ? { errorMessage: e.error.message } : {}),
      });
    } else if (e.level === "warn") {
      stat.warns += 1;
      warnCount += 1;
    }
    if (typeof e.durationMs === "number") {
      stat.maxDurationMs = Math.max(stat.maxDurationMs ?? 0, e.durationMs);
    }
    summaryByModule[e.module] = stat;
  }

  // Keep the most recent `limit` entries chronologically
  const sliced = matched.length > limit ? matched.slice(-limit) : matched;
  const entries =
    opts.view === "summary"
      ? sliced.map((e) => ({
          ...e,
          ...(e.error?.stack ? { error: { ...e.error, stack: e.error.stack.slice(0, 320) } } : {}),
        }))
      : sliced;

  return {
    matchedCount: matched.length,
    returnedCount: entries.length,
    truncated: matched.length > entries.length,
    ...(resolvedSessionId ? { resolvedSessionId } : {}),
    sessions: Array.from(sessionSet).slice(-10),
    runs: Array.from(runSet).slice(-10),
    errorCount,
    warnCount,
    summaryByModule,
    recentErrors: recentErrors.slice(-8),
    entries,
  };
}

