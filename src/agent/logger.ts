import { Native } from "../native";
import { activeAgentId, agents, ephemeralSession } from "./sessions";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogModule =
  | "session"
  | "asr"
  | "tts"
  | "llm"
  | "tool"
  | "screen"
  | "gui"
  | "system_one"
  | "system";

export type LogMode = "control" | "realtime" | "ptt" | "replay";

export interface HaloLogError {
  name?: string;
  code?: string;
  message: string;
  stack?: string;
}

export interface HaloLogEntry {
  v: 1;
  ts: string;
  tsMs: number;
  level: LogLevel;
  module: LogModule;
  event: string;
  sessionId?: string;
  runId?: string;
  turnId?: string;
  step?: number;
  mode?: LogMode;
  ok?: boolean;
  durationMs?: number;
  msg: string;
  data?: Record<string, unknown>;
  error?: HaloLogError;
}

export interface LogContext {
  sessionId?: string;
  runId?: string;
  turnId?: string;
  step?: number;
  mode?: LogMode;
}

export interface LogInput extends LogContext {
  level?: LogLevel;
  module: LogModule;
  event: string;
  ok?: boolean;
  durationMs?: number;
  msg: string;
  data?: Record<string, unknown>;
  error?: unknown;
}

export interface LogQueryOptions {
  sessionId?: string;
  runId?: string;
  sinceMinutes?: number;
  modules?: LogModule[];
  minLevel?: LogLevel;
  keyword?: string;
  limit?: number;
  view?: "summary" | "entries";
}

export interface LogQuerySummaryByModule {
  total: number;
  errors: number;
  warns: number;
  maxDurationMs?: number;
}

export interface LogQueryResult {
  matchedCount: number;
  returnedCount: number;
  truncated: boolean;
  resolvedSessionId?: string;
  sessions: string[];
  runs: string[];
  errorCount: number;
  warnCount: number;
  summaryByModule: Partial<Record<LogModule, LogQuerySummaryByModule>>;
  recentErrors: Array<{
    ts: string;
    module: LogModule;
    event: string;
    sessionId?: string;
    runId?: string;
    msg: string;
    errorMessage?: string;
  }>;
  entries: HaloLogEntry[];
}

export interface LoggerAdapters {
  appendJsonl: (path: string, line: string, maxBytes: number) => Promise<void>;
  readText: (path: string, maxBytes: number) => Promise<{ ok: boolean; exists: boolean; content: string }>;
  pruneExpired: (retentionDays: number) => Promise<void>;
  now: () => number;
}

export const LOG_DIR = "~/.halo/logs";
export const LOG_MAX_BYTES_PER_DAY = 2 * 1024 * 1024; // Aligned with workspace_fs::read_text_file 2MB cap
export const LOG_RETENTION_DAYS = 14;
export const LOG_MAX_ENTRY_BYTES = 4096;
const MEMORY_RING_LIMIT = 400;

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const VALID_MODULES = new Set<LogModule>([
  "session",
  "asr",
  "tts",
  "llm",
  "tool",
  "screen",
  "gui",
  "system_one",
  "system",
]);

const SENSITIVE_KEY_RE =
  /^(?:api[_-]?key|x[_-]?api[_-]?key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth|authorization|cookie|set[_-]?cookie|secret|client[_-]?secret|password|passwd|pwd|credential|credentials|private[_-]?key)$/i;

const SENSITIVE_KEY_SUBSTRING_RE =
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|password|passwd|authorization|cookie)/i;

const REDACTED = "[REDACTED]";

const defaultAdapters: LoggerAdapters = {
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

let adapters: LoggerAdapters = { ...defaultAdapters };
let diskPersistenceEnabled = true;
let activeContext: LogContext = {};
const memoryRing: HaloLogEntry[] = [];
const memoryDedupeKeys = new Set<string>();
let writeChain: Promise<void> = Promise.resolve();
let pruneScheduled = false;

/** Controls whether default disk writes to `~/.halo/logs/` are active (disabled in unit tests to prevent log pollution). */
export function setLoggerDiskPersistenceEnabled(enabled: boolean): void {
  diskPersistenceEnabled = enabled;
}

export function setLoggerAdaptersForTest(override: Partial<LoggerAdapters> | null): void {
  adapters = override ? { ...defaultAdapters, ...override } : { ...defaultAdapters };
}

export function resetLoggerStateForTest(): void {
  activeContext = {};
  memoryRing.length = 0;
  memoryDedupeKeys.clear();
  writeChain = Promise.resolve();
  pruneScheduled = false;
  adapters = { ...defaultAdapters };
}

export function flushLoggerWrites(): Promise<void> {
  return writeChain;
}

export function createRunId(prefix = "run"): string {
  const ts = adapters.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${prefix}_${ts}_${rand}`;
}

export function createTurnId(runId: string | undefined, seq: number): string {
  const tail = (runId ?? "").split("_").pop() || "t";
  const padded = String(Math.max(1, Math.round(seq))).padStart(2, "0");
  return `turn_${tail}_${padded}`;
}

export function setActiveLogContext(ctx: LogContext): void {
  activeContext = {
    ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
    ...(ctx.runId ? { runId: ctx.runId } : {}),
    ...(ctx.turnId ? { turnId: ctx.turnId } : {}),
    ...(typeof ctx.step === "number" ? { step: ctx.step } : {}),
    ...(ctx.mode ? { mode: ctx.mode } : {}),
  };
}

export function patchActiveLogContext(patch: Partial<LogContext>): void {
  activeContext = { ...activeContext, ...patch };
}

export function getActiveLogContext(): LogContext {
  return { ...activeContext };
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

export function stripLocalUserPath(text: string): string {
  return text
    .replace(/\/Users\/[^/\s"'`]+/g, "~")
    .replace(/\/home\/[^/\s"'`]+/g, "~");
}

export function redactString(raw: string, opts?: { maxLen?: number; anonymizePaths?: boolean }): string {
  const maxLen = opts?.maxLen ?? 600;
  let out = raw;

  // Replace data-URL base64 blobs early before regex scans
  out = out.replace(
    /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{32,}/gi,
    (m) => `[BASE64:${m.length}B]`,
  );

  // PEM private keys
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]",
  );

  // Authorization header / Bearer & Basic tokens
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]");

  // Common provider / platform API keys
  out = out.replace(/\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, REDACTED);
  out = out.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, REDACTED);
  out = out.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, REDACTED);
  out = out.replace(/\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, REDACTED);
  out = out.replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED);

  // Basic auth credentials embedded in URLs (https://user:pass@host)
  out = out.replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1$2:[REDACTED]@");

  // Sensitive URL query params (?key=..., &token=..., &api_key=...)
  out = out.replace(
    /([?&](?:api[_-]?key|apikey|key|token|access[_-]?token|refresh[_-]?token|secret|password|sig|signature)=)[^&\s"'`]+/gi,
    `$1${REDACTED}`,
  );

  // Inline key=value / "apiKey": "..." patterns in serialized payloads or shell commands
  out = out.replace(
    /((?:["']?(?:api[_-]?key|x-api-key|authorization|access[_-]?token|refresh[_-]?token|password|passwd|secret)["']?\s*[:=]\s*["']?))([^"'\s,;}\]]{6,})/gi,
    `$1${REDACTED}`,
  );

  // Long opaque base64-like payloads (e.g. raw PCM/JPEG strings)
  out = out.replace(/(?<![A-Za-z0-9+/=])[A-Za-z0-9+/]{320,}={0,2}(?![A-Za-z0-9+/=])/g, (m) => `[BASE64:${m.length}B]`);

  if (opts?.anonymizePaths) {
    out = stripLocalUserPath(out);
  }

  if (out.length > maxLen) {
    out = `${out.slice(0, maxLen)}…[+${out.length - maxLen}c]`;
  }
  return out;
}

export function redactValue(
  value: unknown,
  opts?: { depth?: number; maxStrLen?: number; anonymizePaths?: boolean },
): unknown {
  const depth = opts?.depth ?? 0;
  const maxStrLen = opts?.maxStrLen ?? 400;
  if (value === null || value === undefined) return value;
  if (typeof value === "boolean" || typeof value === "number") {
    return typeof value === "number" && !Number.isFinite(value) ? null : value;
  }
  if (typeof value === "string") {
    return redactString(value, { maxLen: maxStrLen, anonymizePaths: opts?.anonymizePaths });
  }
  if (depth >= 4) {
    return "[Truncated]";
  }
  if (Array.isArray(value)) {
    const capped = value.slice(0, 20).map((item) =>
      redactValue(item, {
        depth: depth + 1,
        maxStrLen: Math.min(maxStrLen, 240),
        anonymizePaths: opts?.anonymizePaths,
      }),
    );
    if (value.length > 20) {
      capped.push(`[+${value.length - 20} items]`);
    }
    return capped;
  }
  if (typeof value === "object") {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const entries = Object.entries(src).slice(0, 24);
    for (const [k, v] of entries) {
      if (SENSITIVE_KEY_RE.test(k) || SENSITIVE_KEY_SUBSTRING_RE.test(k)) {
        out[k] = REDACTED;
        continue;
      }
      if ((k === "base64" || k === "audio" || k === "image") && typeof v === "string" && v.length > 64) {
        out[k] = `[BASE64:${v.length}B]`;
        continue;
      }
      out[k] = redactValue(v, {
        depth: depth + 1,
        maxStrLen: Math.min(maxStrLen, 300),
        anonymizePaths: opts?.anonymizePaths,
      });
    }
    return out;
  }
  return String(value).slice(0, maxStrLen);
}

export function redactError(err: unknown, opts?: { anonymizePaths?: boolean }): HaloLogError | undefined {
  if (err === null || err === undefined) return undefined;
  if (err instanceof Error) {
    const codeRaw = (err as { code?: unknown; status?: unknown }).code ?? (err as { status?: unknown }).status;
    return {
      name: err.name ? redactString(err.name, { maxLen: 80 }) : undefined,
      ...(codeRaw !== undefined && codeRaw !== null ? { code: String(codeRaw).slice(0, 40) } : {}),
      message: redactString(err.message || String(err), {
        maxLen: 500,
        anonymizePaths: opts?.anonymizePaths,
      }),
      ...(err.stack
        ? {
            stack: redactString(err.stack, {
              maxLen: 1500,
              anonymizePaths: opts?.anonymizePaths,
            }),
          }
        : {}),
    };
  }
  if (typeof err === "object") {
    const obj = err as Record<string, unknown>;
    const message = typeof obj.message === "string" ? obj.message : JSON.stringify(redactValue(obj));
    return {
      ...(typeof obj.name === "string" ? { name: obj.name.slice(0, 80) } : {}),
      ...(obj.code !== undefined ? { code: String(obj.code).slice(0, 40) } : {}),
      message: redactString(message, { maxLen: 500, anonymizePaths: opts?.anonymizePaths }),
      ...(typeof obj.stack === "string"
        ? { stack: redactString(obj.stack, { maxLen: 1500, anonymizePaths: opts?.anonymizePaths }) }
        : {}),
    };
  }
  return {
    message: redactString(String(err), { maxLen: 500, anonymizePaths: opts?.anonymizePaths }),
  };
}

export function summarizeToolArgsForLog(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (tool === "keyboard_type") {
    const text = typeof args.text === "string" ? args.text : "";
    const looksSensitive =
      /password|passwd|secret|token|api[_-]?key|sk-[a-z0-9]/i.test(text);
    return {
      chars: text.length,
      press_enter: Boolean(args.press_enter),
      preview: looksSensitive ? REDACTED : redactString(text, { maxLen: 80 }),
    };
  }
  if (tool === "clipboard_write") {
    const text = typeof args.text === "string" ? args.text : "";
    return {
      hasText: text.length > 0,
      textChars: text.length,
      hasImagePath: typeof args.image_path === "string" && args.image_path.length > 0,
      fileCount: Array.isArray(args.file_paths) ? args.file_paths.length : 0,
    };
  }
  if (tool === "run_shell") {
    return {
      command: typeof args.command === "string" ? redactString(args.command, { maxLen: 260 }) : "",
      ...(typeof args.cwd === "string" ? { cwd: redactString(args.cwd, { maxLen: 140 }) } : {}),
      ...(typeof args.timeout_ms === "number" ? { timeoutMs: args.timeout_ms } : {}),
    };
  }
  return (redactValue(args, { maxStrLen: 180 }) as Record<string, unknown>) ?? {};
}

function dedupeKeyForEntry(entry: HaloLogEntry): string {
  return `${entry.tsMs}|${entry.module}|${entry.event}|${entry.sessionId ?? ""}|${entry.runId ?? ""}|${entry.turnId ?? ""}|${entry.msg.slice(0, 60)}`;
}

function pushMemoryRing(entry: HaloLogEntry): void {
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

function fitEntrySize(entry: HaloLogEntry): string {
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

export function buildLogEntry(input: LogInput): HaloLogEntry {
  const tsMs = adapters.now();
  const level: LogLevel = input.level ?? (input.error || input.ok === false ? "error" : "info");
  const sessionId = input.sessionId ?? activeContext.sessionId;
  const runId = input.runId ?? activeContext.runId;
  const turnId = input.turnId ?? activeContext.turnId;
  const step = typeof input.step === "number" ? input.step : activeContext.step;
  const mode = input.mode ?? activeContext.mode;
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
  const usingDefaultDiskSink = adapters.appendJsonl === defaultAdapters.appendJsonl;
  if (!diskPersistenceEnabled && usingDefaultDiskSink) {
    return entry;
  }
  const path = logFilePathForDate(formatLocalDateKey(entry.tsMs));
  const line = fitEntrySize(entry);

  writeChain = writeChain
    .then(async () => {
      await adapters.appendJsonl(path, line, LOG_MAX_BYTES_PER_DAY);
    })
    .catch(() => undefined);

  return entry;
}

export function scheduleLogRetentionPrune(): void {
  if (pruneScheduled) return;
  pruneScheduled = true;
  void adapters.pruneExpired(LOG_RETENTION_DAYS).catch(() => undefined);
}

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
    return activeContext.sessionId ?? activeAgentId() ?? ephemeralSession()?.id ?? agents()[0]?.id;
  }
  if (low === "latest" || low === "last") {
    return agents()[0]?.id ?? ephemeralSession()?.id ?? activeContext.sessionId;
  }
  return trimmed;
}

export async function queryLogs(opts: LogQueryOptions = {}): Promise<LogQueryResult> {
  const nowMs = adapters.now();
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
      const res = await adapters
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
