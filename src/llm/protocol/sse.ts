import type { ThinkingLevel } from "../providers/types";
import { extractApiErrorMessage, formatFriendlyHttpError, hasEmbeddedApiError } from "./errors";

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error("Aborted"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}


export class SseLineParser {
  private buf = "";
  private currentEvent: string | null = null;
  private dataLines: string[] = [];

  push(chunk: string): Array<{ event: string | null; data: Record<string, unknown> }> {
    const out: Array<{ event: string | null; data: Record<string, unknown> }> = [];
    this.buf += chunk;
    let nlIdx = this.buf.indexOf("\n");
    while (nlIdx !== -1) {
      const rawLine = this.buf.slice(0, nlIdx);
      this.buf = this.buf.slice(nlIdx + 1);
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      this.consumeLine(line, out);
      nlIdx = this.buf.indexOf("\n");
    }
    return out;
  }

  flush(): Array<{ event: string | null; data: Record<string, unknown> }> {
    const out: Array<{ event: string | null; data: Record<string, unknown> }> = [];
    if (this.buf.length > 0) {
      const line = this.buf.endsWith("\r") ? this.buf.slice(0, -1) : this.buf;
      this.buf = "";
      this.consumeLine(line, out);
    }
    this.emitCurrent(out);
    return out;
  }

  private consumeLine(
    line: string,
    out: Array<{ event: string | null; data: Record<string, unknown> }>,
  ): void {
    if (line === "") {
      this.emitCurrent(out);
      return;
    }
    if (line.startsWith(":")) return;
    if (line.startsWith("event:")) {
      this.currentEvent = line.slice(6).trim() || null;
      return;
    }
    if (line.startsWith("data:")) {
      this.dataLines.push(line.slice(5).trimStart());
    }
  }

  private emitCurrent(
    out: Array<{ event: string | null; data: Record<string, unknown> }>,
  ): void {
    const ev = this.currentEvent;
    this.currentEvent = null;
    if (this.dataLines.length === 0) return;
    const joined = this.dataLines.join("\n").trim();
    this.dataLines = [];
    if (!joined || joined === "[DONE]") return;
    try {
      const parsed = JSON.parse(joined);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out.push({ event: ev, data: parsed as Record<string, unknown> });
      }
    } catch {
      // ignore malformed SSE JSON frame
    }
  }
}

/**
 * Resolves the first-byte stall timeout (TTFT watchdog) so stuck upstream cloud TCP/SSE queues
 * (e.g. 45s tail stalls) abort and re-dial cleanly on a fresh connection instead of freezing Halo.
 */
export function resolveAdaptiveFirstByteTimeoutMs(params: {
  liveVoiceMode?: boolean;
  thinkingLevel: ThinkingLevel;
  isLocal?: boolean;
}): number | undefined {
  if (params.isLocal) return undefined;
  if (params.thinkingLevel === "minimal" || params.thinkingLevel === "low") {
    return params.liveVoiceMode ? 12_000 : 22_000;
  }
  if (params.thinkingLevel === "medium") {
    return params.liveVoiceMode ? 45_000 : 60_000;
  }
  return params.liveVoiceMode ? 75_000 : 90_000;
}


function parseJsonObjectSafe(rawText: string): Record<string, unknown> {
  if (!rawText) return {};
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Non-JSON payload
  }
  return {};
}

function looksLikeSseLead(sample: string): boolean {
  const trimmed = sample.replace(/^\uFEFF/, "").trimStart();
  if (!trimmed) return false;
  return /^(?:event:|data:|id:|retry:|:)/m.test(trimmed);
}

/**
 * Reads an HTTP 2xx `Response` body without EVER double-consuming the underlying `ReadableStream`.
 *
 * Strategy:
 *  - If `resp.body?.getReader` is present, reads strictly through the stream reader:
 *    - Immediately enters incremental SSE mode if `Content-Type` includes `text/event-stream`
 *      OR the first non-whitespace bytes match SSE framing (`event:`/`data:`/`:`).
 *    - Otherwise buffers as UTF-8 text and parses JSON (falling back to SSE if later framed).
 *  - Only calls `resp.text()` when `resp.body?.getReader` is absent (e.g. minimal mock Responses).
 */
export async function readResponseStreamOrText(params: {
  resp: Response;
  signal?: AbortSignal;
  onSseEvent?: (event: string | null, data: Record<string, unknown>) => void;
  onFirstEvent?: () => void;
}): Promise<{
  data: Record<string, unknown>;
  streamed: boolean;
  contentType: string;
  rawPreview?: string;
  deliveredAnyEvent: boolean;
}> {
  const { resp, signal, onSseEvent, onFirstEvent } = params;
  const contentType = (resp.headers?.get?.("content-type") ?? "").toLowerCase();
  let deliveredAnyEvent = false;

  const emitSse = (ev: { event: string | null; data: Record<string, unknown> }) => {
    if (!deliveredAnyEvent) {
      deliveredAnyEvent = true;
      onFirstEvent?.();
    }
    onSseEvent?.(ev.event, ev.data);
  };

  // Obtain reader ONLY when we intend to consume the response exclusively via reader.
  const reader = typeof resp.body?.getReader === "function" ? resp.body.getReader() : null;

  if (reader) {
    const decoder = new TextDecoder();
    const parser = new SseLineParser();
    let mode: "undecided" | "sse" | "text" =
      onSseEvent && contentType.includes("text/event-stream")
        ? "sse"
        : !onSseEvent || contentType.includes("application/json")
          ? "text"
          : "undecided";
    let bufferedText = "";
    let rawPreviewBuf = "";

    try {
      while (true) {
        if (signal?.aborted) {
          void reader.cancel().catch(() => undefined);
          throw new Error("Aborted");
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        const textChunk = decoder.decode(value, { stream: true });
        if (!deliveredAnyEvent && rawPreviewBuf.length < 240) {
          rawPreviewBuf += textChunk.slice(0, 240 - rawPreviewBuf.length);
        }

        if (mode === "undecided") {
          bufferedText += textChunk;
          const lead = bufferedText.replace(/^\uFEFF/, "").trimStart();
          if (!lead) continue;
          // Need enough characters to disambiguate SSE (`event:`/`data:`/`:`) vs JSON (`{`/`[`)
          if (looksLikeSseLead(lead)) {
            mode = "sse";
            for (const ev of parser.push(bufferedText)) {
              emitSse(ev);
            }
            bufferedText = "";
          } else if (lead[0] === "{" || lead[0] === "[" || lead.length >= 16) {
            mode = "text";
          }
          continue;
        }

        if (mode === "sse") {
          for (const ev of parser.push(textChunk)) {
            emitSse(ev);
          }
        } else {
          bufferedText += textChunk;
        }
      }

      const tail = decoder.decode(new Uint8Array(), { stream: false });
      if (tail) {
        if (!deliveredAnyEvent && rawPreviewBuf.length < 240) {
          rawPreviewBuf += tail.slice(0, 240 - rawPreviewBuf.length);
        }
        if (mode === "sse") {
          for (const ev of parser.push(tail)) {
            emitSse(ev);
          }
        } else {
          bufferedText += tail;
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore if already released/cancelled
      }
    }

    if (mode === "sse") {
      for (const ev of parser.flush()) {
        emitSse(ev);
      }
      return {
        data: {},
        streamed: true,
        contentType,
        rawPreview: deliveredAnyEvent ? undefined : rawPreviewBuf.trim().slice(0, 240),
        deliveredAnyEvent,
      };
    }

    // Mode stayed "undecided" (very short body) or "text": check if it's SSE before JSON fallback
    const fullText = bufferedText;
    const rawPreview = fullText.trim().slice(0, 240);
    if (onSseEvent && fullText.trim().length > 0 && looksLikeSseLead(fullText)) {
      for (const ev of parser.push(fullText)) {
        emitSse(ev);
      }
      for (const ev of parser.flush()) {
        emitSse(ev);
      }
      return {
        data: {},
        streamed: true,
        contentType,
        rawPreview: deliveredAnyEvent ? undefined : rawPreview,
        deliveredAnyEvent,
      };
    }

    return {
      data: parseJsonObjectSafe(fullText),
      streamed: false,
      contentType,
      rawPreview,
      deliveredAnyEvent,
    };
  }

  // Fallback path for mock Responses without `resp.body.getReader`
  const rawText = await resp.text().catch(() => "");
  const rawPreview = rawText.trim().slice(0, 240);
  const looksLikeSse =
    contentType.includes("text/event-stream") || looksLikeSseLead(rawText);
  if (onSseEvent && looksLikeSse && rawText.trim().length > 0) {
    const parser = new SseLineParser();
    for (const ev of parser.push(rawText)) {
      emitSse(ev);
    }
    for (const ev of parser.flush()) {
      emitSse(ev);
    }
    return {
      data: {},
      streamed: true,
      contentType,
      rawPreview: deliveredAnyEvent ? undefined : rawPreview,
      deliveredAnyEvent,
    };
  }

  return {
    data: parseJsonObjectSafe(rawText),
    streamed: false,
    contentType,
    rawPreview,
    deliveredAnyEvent,
  };
}

export { parseJsonObjectSafe };
