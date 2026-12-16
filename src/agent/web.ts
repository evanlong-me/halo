/**
 * Native web research tools (`web_search` and `web_fetch`) available to Halo across ALL modes
 * (control, realtime text, and live realtime voice). These are pure thinking/information tools
 * and are NEVER recorded into replayable desktop trajectories.
 */

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  ok: boolean;
  query: string;
  engine: string;
  results: WebSearchResultItem[];
  error?: string;
}

export interface WebFetchResponse {
  ok: boolean;
  url: string;
  status?: number;
  title?: string;
  content: string;
  truncated?: boolean;
  error?: string;
}

const DEFAULT_UA = "HaloDesktop/1.0 (macOS; +https://github.com/evanlong-me/halo)";

function decodeEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    });
}

export function stripHtmlToText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? decodeEntities(titleMatch[1]).replace(/\s+/g, " ").trim()
    : "";

  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|canvas|iframe)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|article|section|blockquote|pre|br)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  const decoded = decodeEntities(cleaned)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { title, text: decoded };
}

export function parseBingRssXml(xml: string, maxResults: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null && results.length < maxResults) {
    const block = m[1];
    const title = decodeEntities((block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "").trim())
      .replace(/\s+/g, " ")
      .trim();
    const url = decodeEntities((block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? "").trim());
    const snippet = decodeEntities(
      (block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? "").trim(),
    )
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (title && url) {
      results.push({ title, url, snippet });
    }
  }
  return results;
}

async function fetchWithTimeout(url: string, timeoutMs = 10_000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "text/html,application/xhtml+xml,application/xml,application/json,text/plain;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function webSearch(query: string, maxResults = 6): Promise<WebSearchResponse> {
  const cleanQuery = query.trim();
  const limit = Math.min(Math.max(Math.round(maxResults || 6), 1), 10);
  if (!cleanQuery) {
    return { ok: false, query: "", engine: "none", results: [], error: "搜索关键词不能为空" };
  }

  const encoded = encodeURIComponent(cleanQuery);
  const rssEndpoints = [
    { engine: "bing", url: `https://www.bing.com/search?format=rss&q=${encoded}` },
    { engine: "bing-cn", url: `https://cn.bing.com/search?format=rss&q=${encoded}` },
  ];

  let lastErr = "";
  for (const ep of rssEndpoints) {
    try {
      const resp = await fetchWithTimeout(ep.url, 8_000);
      if (!resp.ok) {
        lastErr = `${ep.engine} HTTP ${resp.status}`;
        continue;
      }
      const xml = await resp.text();
      const results = parseBingRssXml(xml, limit);
      if (results.length > 0) {
        return { ok: true, query: cleanQuery, engine: ep.engine, results };
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  // Fallback to Wikipedia search API for factual/encyclopedic queries
  try {
    const isChinese = /[\u4e00-\u9fff]/.test(cleanQuery);
    const host = isChinese ? "zh.wikipedia.org" : "en.wikipedia.org";
    const wikiUrl = `https://${host}/w/api.php?action=query&list=search&srsearch=${encoded}&format=json&srlimit=${limit}`;
    const resp = await fetchWithTimeout(wikiUrl, 8_000);
    if (resp.ok) {
      const data = (await resp.json()) as {
        query?: { search?: Array<{ title?: string; snippet?: string; pageid?: number }> };
      };
      const items = (data.query?.search ?? []).map((it) => ({
        title: String(it.title ?? ""),
        url: `https://${host}/?curid=${it.pageid ?? ""}`,
        snippet: decodeEntities(String(it.snippet ?? "").replace(/<[^>]+>/g, " "))
          .replace(/\s+/g, " ")
          .trim(),
      }));
      if (items.length > 0) {
        return { ok: true, query: cleanQuery, engine: host, results: items };
      }
    }
  } catch (err) {
    lastErr = err instanceof Error ? err.message : String(err);
  }

  return {
    ok: false,
    query: cleanQuery,
    engine: "bing",
    results: [],
    error: lastErr || "未检索到相关网页结果",
  };
}

export async function webFetch(rawUrl: string, maxChars = 8000): Promise<WebFetchResponse> {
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

  try {
    const resp = await fetchWithTimeout(url, 12_000);
    const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
    const rawText = await resp.text();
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

    const truncated = content.length > limit;
    return {
      ok: true,
      url,
      status: resp.status,
      title: title || undefined,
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
