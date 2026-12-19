export interface ParsedByteRange {
  start: number;
  end: number;
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const BLOCKED_UPDATE_PREFIXES = new Set([
  "feedback",
  "_private",
  "private",
  "beta",
  "beta-installer.json",
]);

/**
 * Normalizes and validates an update artifact path (e.g. ["latest.json"] or ["v0.1.1", "Halo-0.1.1-macos-arm64.tar.gz"]).
 * Returns null if any segment is empty, contains traversal (".."), starts with "_", targets a private prefix,
 * or has disallowed characters.
 */
export function sanitizeUpdateKey(segments: readonly string[] | undefined): string | null {
  if (!segments || segments.length === 0 || segments.length > 4) {
    return null;
  }
  const clean: string[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!.trim();
    if (!seg || seg === "." || seg === ".." || seg.startsWith("_") || !SAFE_SEGMENT_RE.test(seg)) {
      return null;
    }
    if (i === 0 && BLOCKED_UPDATE_PREFIXES.has(seg.toLowerCase())) {
      return null;
    }
    clean.push(seg);
  }
  return clean.join("/");
}

export function inferUpdateContentType(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".sig")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (lower.endsWith(".nshpkg")) return "application/octet-stream";
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "application/gzip";
  if (lower.endsWith(".zip")) return "application/zip";
  if (lower.endsWith(".dmg")) return "application/x-apple-diskimage";
  if (lower.endsWith(".delta")) return "application/octet-stream";
  return "application/octet-stream";
}

export function inferUpdateCacheControl(key: string): string {
  const lower = key.toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  if (
    base === "latest.json" ||
    base === "latest.json.sig" ||
    base === "notes.md" ||
    /^notes\.[a-z0-9-]+\.md$/i.test(base)
  ) {
    return "public, max-age=0, must-revalidate";
  }
  return "public, max-age=31536000, immutable";
}

/**
 * Parses a single HTTP `Range: bytes=...` header against a known object size.
 * Returns `"invalid"` for unsatisfiable/malformed ranges, or `null` if no Range header was sent.
 */
export function parseByteRangeHeader(
  header: string | null,
  totalSize: number,
): ParsedByteRange | "invalid" | null {
  if (!header) return null;
  if (totalSize <= 0) return "invalid";
  const m = header.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!m) return "invalid";

  const [, rawStart, rawEnd] = m;
  if (!rawStart && !rawEnd) return "invalid";

  if (!rawStart) {
    const suffix = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    const start = Math.max(0, totalSize - suffix);
    return { start, end: totalSize - 1 };
  }

  const start = Number.parseInt(rawStart, 10);
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) {
    return "invalid";
  }

  const end = rawEnd ? Math.min(Number.parseInt(rawEnd, 10), totalSize - 1) : totalSize - 1;
  if (!Number.isFinite(end) || end < start) {
    return "invalid";
  }
  return { start, end };
}
