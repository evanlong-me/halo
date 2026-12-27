import { activeAgentId, findAgentById } from "../../memory/sessions";
import { redactError, redactString, redactValue } from "./redact";
import { defaultAdapters, fitEntrySize, formatLocalDateKey, loggerCtx, logFilePathForDate, pushMemoryRing } from "./storage";
import { LOG_DIR, LOG_MAX_BYTES_PER_DAY, LOG_RETENTION_DAYS, VALID_MODULES, type HaloLogEntry, type LogInput, type LogLevel, type LogModule } from "./types";

export * from "./types";
export { redactString, redactValue, redactError, summarizeToolArgsForLog } from "./redact";
export {
  setLoggerDiskPersistenceEnabled,
  setLoggerAdaptersForTest,
  resetLoggerStateForTest,
  flushLoggerWrites,
  createRunId,
  createTurnId,
  setActiveLogContext,
  patchActiveLogContext,
  getActiveLogContext,
  formatLocalDateKey,
  logFilePathForDate,
} from "./storage";
export { queryLogs, sanitizeEntryForCloud } from "./query";

export function buildLogEntry(input: LogInput): HaloLogEntry {
  const tsMs = loggerCtx.adapters.now();
  const level: LogLevel = input.level ?? (input.error || input.ok === false ? "error" : "info");
  const sessionId = input.sessionId ?? loggerCtx.activeContext.sessionId;
  const runId = input.runId ?? loggerCtx.activeContext.runId;
  const turnId = input.turnId ?? loggerCtx.activeContext.turnId;
  const step = typeof input.step === "number" ? input.step : loggerCtx.activeContext.step;
  const mode = input.mode ?? loggerCtx.activeContext.mode;
  const redactedData =
    input.data && Object.keys(input.data).length > 0
      ? (redactValue(input.data, { maxStrLen: 320 }) as Record<string, unknown>)
      : undefined;
  const redactedErr = redactError(input.error);

  return {
    v: 1,
    ts: new Date(tsMs).toISOString(),
    tsMs,
    level,
    module: input.module,
    event: input.event.slice(0, 80),
    ...(sessionId ? { sessionId } : {}),
    ...(runId ? { runId } : {}),
    ...(turnId ? { turnId } : {}),
    ...(typeof step === "number" ? { step } : {}),
    ...(mode ? { mode } : {}),
    ...(typeof input.ok === "boolean" ? { ok: input.ok } : {}),
    ...(typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
      ? { durationMs: Math.max(0, Math.round(input.durationMs)) }
      : {}),
    msg: redactString(input.msg, { maxLen: 240 }),
    ...(redactedData ? { data: redactedData } : {}),
    ...(redactedErr ? { error: redactedErr } : {}),
  };
}

export function logEvent(input: LogInput): HaloLogEntry {
  const entry = buildLogEntry(input);
  pushMemoryRing(entry);
  const usingDefaultDiskSink = loggerCtx.adapters.appendJsonl === defaultAdapters.appendJsonl;
  if (!loggerCtx.diskPersistenceEnabled && usingDefaultDiskSink) {
    return entry;
  }
  const path = logFilePathForDate(formatLocalDateKey(entry.tsMs));
  const line = fitEntrySize(entry);

  loggerCtx.writeChain = loggerCtx.writeChain
    .then(async () => {
      await loggerCtx.adapters.appendJsonl(path, line, LOG_MAX_BYTES_PER_DAY);
    })
    .catch(() => undefined);

  return entry;
}

export function scheduleLogRetentionPrune(): void {
  if (loggerCtx.pruneScheduled) return;
  loggerCtx.pruneScheduled = true;
  void loggerCtx.adapters.pruneExpired(LOG_RETENTION_DAYS).catch(() => undefined);
}

