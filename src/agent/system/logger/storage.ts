import { Native } from "../../../native";
import { activeAgentId, findAgentById } from "../../memory/sessions";
import { LOG_DIR, LOG_MAX_BYTES_PER_DAY, LOG_MAX_ENTRY_BYTES, LOG_RETENTION_DAYS, MEMORY_RING_LIMIT, type HaloLogEntry, type LogContext, type LoggerAdapters } from "./types";
import { redactString, redactValue } from "./redact";

export const defaultAdapters: LoggerAdapters = {
  appendJsonl: async (path, line, maxBytes) => {
    await Native.fsAppendJsonl(path, line, maxBytes);
  },
  readText: async (path, maxBytes) => {
    const res = await Native.fsReadText(path, maxBytes);
    return { ok: res.ok, exists: res.exists, content: res.content };
  },
  pruneExpired: async (retentionDays) => {
    const safeDays = Math.max(1, Math.min(90, Math.round(retentionDays)));
    await Native.runShell(
      `mkdir -p "$HOME/.halo/logs" && find "$HOME/.halo/logs" -maxdepth 1 -type f -name 'halo-????-??-??.jsonl' -mtime +${safeDays} -delete`,
      undefined,
      6_000,
    );
  },
  now: () => Date.now(),
};


export const memoryRing: HaloLogEntry[] = [];
export const memoryDedupeKeys = new Set<string>();
export const loggerCtx = {
  adapters: { ...defaultAdapters } as LoggerAdapters,
  diskPersistenceEnabled: true,
  activeContext: {} as LogContext,
  writeChain: Promise.resolve(),
  pruneScheduled: false,
};

export function setLoggerDiskPersistenceEnabled(enabled: boolean): void {
  loggerCtx.diskPersistenceEnabled = enabled;
}

export function setLoggerAdaptersForTest(override: Partial<LoggerAdapters> | null): void {
  loggerCtx.adapters = override ? { ...defaultAdapters, ...override } : { ...defaultAdapters };
}

export function resetLoggerStateForTest(): void {
  loggerCtx.activeContext = {};
  memoryRing.length = 0;
  memoryDedupeKeys.clear();
  loggerCtx.writeChain = Promise.resolve();
  loggerCtx.pruneScheduled = false;
  loggerCtx.adapters = { ...defaultAdapters };
}

export function flushLoggerWrites(): Promise<void> {
  return loggerCtx.writeChain;
}

export function createRunId(prefix = "run"): string {
  const ts = loggerCtx.adapters.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${prefix}_${ts}_${rand}`;
}

export function createTurnId(runId: string | undefined, seq: number): string {
  const tail = (runId ?? "").split("_").pop() || "t";
  const padded = String(Math.max(1, Math.round(seq))).padStart(2, "0");
  return `turn_${tail}_${padded}`;
}

export function setActiveLogContext(ctx: LogContext): void {
  loggerCtx.activeContext = {
    ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
    ...(ctx.runId ? { runId: ctx.runId } : {}),
    ...(ctx.turnId ? { turnId: ctx.turnId } : {}),
    ...(typeof ctx.step === "number" ? { step: ctx.step } : {}),
    ...(ctx.mode ? { mode: ctx.mode } : {}),
  };
}

export function patchActiveLogContext(patch: Partial<LogContext>): void {
  loggerCtx.activeContext = { ...loggerCtx.activeContext, ...patch };
}

export function getActiveLogContext(): LogContext {
  return { ...loggerCtx.activeContext };
}

export function formatLocalDateKey(tsMs: number): string {
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function logFilePathForDate(dateKey: string): string {
  return `${LOG_DIR}/halo-${dateKey}.jsonl`;
}


export function dedupeKeyForEntry(entry: HaloLogEntry): string {
  return `${entry.tsMs}|${entry.module}|${entry.event}|${entry.sessionId ?? ""}|${entry.runId ?? ""}|${entry.turnId ?? ""}|${entry.msg.slice(0, 60)}`;
}

export function pushMemoryRing(entry: HaloLogEntry): void {
  const key = dedupeKeyForEntry(entry);
  memoryRing.push(entry);
  memoryDedupeKeys.add(key);
  while (memoryRing.length > MEMORY_RING_LIMIT) {
    const dropped = memoryRing.shift();
    if (dropped) {
      memoryDedupeKeys.delete(dedupeKeyForEntry(dropped));
    }
  }
}

export function fitEntrySize(entry: HaloLogEntry): string {
  let serialized = JSON.stringify(entry);
  if (serialized.length <= LOG_MAX_ENTRY_BYTES) return serialized;

  const slim: HaloLogEntry = {
    ...entry,
    msg: entry.msg.slice(0, 200),
    ...(entry.data
      ? {
          data: redactValue(entry.data, { maxStrLen: 120 }) as Record<string, unknown>,
        }
      : {}),
    ...(entry.error
      ? {
          error: {
            ...entry.error,
            message: entry.error.message.slice(0, 300),
            ...(entry.error.stack ? { stack: entry.error.stack.slice(0, 600) } : {}),
          },
        }
      : {}),
  };
  serialized = JSON.stringify(slim);
  if (serialized.length <= LOG_MAX_ENTRY_BYTES) return serialized;

  const minimal: HaloLogEntry = {
    v: 1,
    ts: entry.ts,
    tsMs: entry.tsMs,
    level: entry.level,
    module: entry.module,
    event: entry.event,
    ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
    ...(entry.runId ? { runId: entry.runId } : {}),
    ...(entry.turnId ? { turnId: entry.turnId } : {}),
    ...(typeof entry.step === "number" ? { step: entry.step } : {}),
    ...(entry.mode ? { mode: entry.mode } : {}),
    ...(typeof entry.ok === "boolean" ? { ok: entry.ok } : {}),
    ...(typeof entry.durationMs === "number" ? { durationMs: entry.durationMs } : {}),
    msg: entry.msg.slice(0, 180),
    ...(entry.error ? { error: { message: entry.error.message.slice(0, 240) } } : {}),
  };
  return JSON.stringify(minimal);
}

