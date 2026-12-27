import { REDACTED, SENSITIVE_KEY_RE, SENSITIVE_KEY_SUBSTRING_RE, type HaloLogError } from "./types";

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
