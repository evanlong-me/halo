import { stripHtmlToText } from "./parsers";
import { haloFetch } from "../../../llm/auth/network";
import { settings } from "../../../llm/providers";
import { fetchWithTimeout, readResponseTextBounded } from "./search";
import { BINARY_CONTENT_TYPE_RE, JINA_READER_PREFIX, MAX_RESPONSE_BYTES, type WebFetchResponse } from "./types";

function isLocalOrPrivateUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.startsWith("192.168.") ||
      host.startsWith("10.") ||
      host.endsWith(".local")
    );
  } catch {
    return false;
  }
}

async function fetchViaJinaReader(
  url: string,
  limit: number,
  signal?: AbortSignal,
): Promise<WebFetchResponse | null> {
  const jinaUrl = `${JINA_READER_PREFIX}${url}`;
  const resp = await fetchWithTimeout(
    jinaUrl,
    {
      headers: {
        Accept: "text/markdown, text/plain;q=0.9",
        "X-Return-Format": "markdown",
      },
    },
    11_000,
    signal,
  );
  if (!resp.ok) return null;
  const { text: raw, truncatedBySize } = await readResponseTextBounded(resp, MAX_RESPONSE_BYTES);
  const content = raw.trim();
  if (content.length < 80) return null;

  const titleMatch = content.match(/^Title:\s*(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim() : undefined;
  const truncated = truncatedBySize || content.length > limit;
  return {
    ok: true,
    url,
    status: resp.status,
    title,
    engine: "jina-reader",
    content: truncated ? `${content.slice(0, limit)}\n…[内容已截断]` : content,
    truncated,
  };
}

export async function webFetch(
  rawUrl: string,
  maxChars = 8000,
  signal?: AbortSignal,
): Promise<WebFetchResponse> {
  const url = rawUrl.trim();
  const limit = Math.min(Math.max(Math.round(maxChars || 8000), 500), 20_000);
  if (!/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      url,
      content: "",
      error: "仅支持读取 http:// 或 https:// 网址",
    };
  }

  const preset = settings().webSearchPreset ?? "auto";
  // For public web pages in Agent presets, prefer Jina Reader (free zero-key LLM-ready Markdown,
  // handles SPA/JS pages cleanly) unless targeting localhost/private endpoints or raw JSON/API.
  const looksLikeApi = /\.(json|xml|txt|csv|yaml|yml)(\?|$)/i.test(url);
  if (preset !== "builtin" && !looksLikeApi && !isLocalOrPrivateUrl(url) && !signal?.aborted) {
    try {
      const jina = await fetchViaJinaReader(url, limit, signal);
      if (jina && jina.ok) {
        return jina;
      }
    } catch {
      // Fall back to direct fetch seamlessly
    }
  }

  try {
    const resp = await fetchWithTimeout(url, {}, 12_000, signal);
    const contentType = (resp.headers.get("content-type") ?? "").toLowerCase().trim();
    if (BINARY_CONTENT_TYPE_RE.test(contentType)) {
      await resp.body?.cancel?.().catch(() => undefined);
      return {
        ok: false,
        url,
        status: resp.status,
        content: "",
        error: `目标为二进制资源 (${contentType.split(";")[0]})，不支持直接文本抓取`,
      };
    }

    const { text: rawText, truncatedBySize } = await readResponseTextBounded(
      resp,
      MAX_RESPONSE_BYTES,
    );
    if (!resp.ok) {
      return {
        ok: false,
        url,
        status: resp.status,
        content: rawText.slice(0, 600),
        error: `网页返回 HTTP ${resp.status}`,
      };
    }

    let title = "";
    let content = rawText;
    if (contentType.includes("html") || /^\s*<!doctype\s+html|^\s*<html/i.test(rawText)) {
      const parsed = stripHtmlToText(rawText);
      title = parsed.title;
      content = parsed.text;
    } else if (contentType.includes("json")) {
      content = rawText.trim();
    } else {
      content = rawText.replace(/\r\n?/g, "\n").trim();
    }

    const truncated = truncatedBySize || content.length > limit;
    return {
      ok: true,
      url,
      status: resp.status,
      title: title || undefined,
      engine: "direct",
      content: truncated ? `${content.slice(0, limit)}\n…[内容已截断]` : content,
      truncated,
    };
  } catch (err) {
    return {
      ok: false,
      url,
      content: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
