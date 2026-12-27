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
export const MEMORY_RING_LIMIT = 400;

export const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export const VALID_MODULES = new Set<LogModule>([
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

export const SENSITIVE_KEY_RE =
  /^(?:api[_-]?key|x[_-]?api[_-]?key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth|authorization|cookie|set[_-]?cookie|secret|client[_-]?secret|password|passwd|pwd|credential|credentials|private[_-]?key)$/i;

export const SENSITIVE_KEY_SUBSTRING_RE =
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|password|passwd|authorization|cookie)/i;

export const REDACTED = "[REDACTED]";

