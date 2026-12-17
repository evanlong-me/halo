/**
 * Agent-grade Web Search & Reader (`web_search` and `web_fetch`) available across ALL modes.
 *
 * Default free zero-key preset (`auto`):
 *  - Search: Exa Neural Search free public MCP endpoint (`https://mcp.exa.ai/mcp`) -> Bing RSS -> DuckDuckGo Lite -> Wikipedia
 *  - Fetch:  Jina Reader (`https://r.jina.ai/<url>`, zero-key JS-rendered Markdown extraction) -> direct HTML-to-text fallback
 *
 * Also supports optional upgrades: Exa API Key, Tavily (1,000 free/mo), Bocha (中文优化), custom SearXNG, or direct builtin.
 */

import { settings, type WebSearchPresetId } from "../llm/providers";

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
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
  engine?: string;
  content: string;
  truncated?: boolean;
  error?: string;
}

export interface WebSearchPresetMeta {
  id: WebSearchPresetId;
  name: string;
  badge: string;
  needsKey: boolean;
  needsEndpoint?: boolean;
  keyHint?: string;
  endpointHint?: string;
  description: string;
}

export const WEB_SEARCH_PRESETS: WebSearchPresetMeta[] = [
  {
    id: "auto",
    name: "智能免费预设（推荐）",
    badge: "零配置免费",
    needsKey: false,
    description:
      "默认优先使用 Exa 神经 Agent 搜索免费端点 + Jina Reader 网页转 Markdown，失败时自动无缝兜底 Bing / DuckDuckGo / Wikipedia。",
  },
  {
    id: "exa",
    name: "Exa 神经搜索",
    badge: "Agent 语义",
    needsKey: false,
    keyHint: "可选：填写 Exa API Key 解锁更高额度（留空走免费端点）",
    description: "专为 AI Agent 打造的神经语义搜索与实时内容提取。",
  },
  {
    id: "tavily",
    name: "Tavily Agent Search",
    badge: "1000次/月免费",
    needsKey: true,
    keyHint: "tvly-...",
    description: "主流 Agent RAG 搜索引擎，免费层每月 1,000 次高质量结构化检索。",
  },
  {
    id: "bocha",
    name: "博查 AI 搜索",
    badge: "中文优化",
    needsKey: true,
    keyHint: "sk-...",
    description: "面向中文网页、国内资讯与百科问答优化的 AI 搜索引擎。",
  },
  {
    id: "searxng",
    name: "SearXNG 聚合搜索",
    badge: "开源无上限",
    needsKey: false,
    needsEndpoint: true,
    endpointHint: "例如 http://127.0.0.1:8080 或公共 SearXNG 实例地址",
    description: "连接自建或公共 SearXNG JSON API，聚合 Google / Bing / GitHub 等多源结果。",
  },
  {
    id: "builtin",
    name: "纯直连模式",
    badge: "零第三方",
    needsKey: false,
    description: "直接检索 Bing RSS、DuckDuckGo Lite 与 Wikipedia，不经过任何外部 Agent 搜索服务。",
  },
];

const DEFAULT_UA = "HaloDesktop/1.0 (macOS; +https://halo.evanlong.me)";
const EXA_PUBLIC_MCP_URL = "https://mcp.exa.ai/mcp";
const JINA_READER_PREFIX = "https://r.jina.ai/";
const MAX_RESPONSE_BYTES = 512 * 1024;
const BINARY_CONTENT_TYPE_RE =
  /^(image|audio|video)\/|^application\/(pdf|octet-stream|zip|gzip|x-tar|x-7z-compressed|vnd\.|wasm)/i;

function safeFromCodePoint(code: number): string {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) {
    return "";
  }
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

export function decodeEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_m, n) => safeFromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => safeFromCodePoint(parseInt(hex, 16)));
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

export function parseDuckDuckGoLiteHtml(html: string, maxResults: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const linkRe =
    /<a[^>]*class=["'][^"']*result-link[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<td[^>]*class=["'][^"']*result-snippet[^"']*["'][^>]*>([\s\S]*?)<\/td>/gi;

  const snippets: string[] = [];
  let sm: RegExpExecArray | null;
  while ((sm = snippetRe.exec(html)) !== null) {
    snippets.push(
      decodeEntities(sm[1].replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim(),
    );
  }

  let lm: RegExpExecArray | null;
  let idx = 0;
  while ((lm = linkRe.exec(html)) !== null && results.length < maxResults) {
    let url = decodeEntities(lm[1].trim());
    const uddgMatch = url.match(/[?&]uddg=([^&]+)/);
    if (uddgMatch) {
      try {
        url = decodeURIComponent(uddgMatch[1]);
      } catch {
        // Keep raw url
      }
    }
    const title = decodeEntities(lm[2].replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    const snippet = snippets[idx] ?? "";
    idx += 1;
    if (title && /^https?:\/\//i.test(url)) {
      results.push({ title, url, snippet });
    }
  }
  return results;
}

/**
 * Parses Exa MCP `web_search_exa` text output (which formats results as Title / URL / Text blocks
 * or JSON payloads) into normalized `WebSearchResultItem[]`.
 */
export function parseExaMcpSearchText(raw: string, maxResults: number): WebSearchResultItem[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  // Try structured JSON first
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as
        | Array<Record<string, unknown>>
        | { results?: Array<Record<string, unknown>> };
      const arr = Array.isArray(parsed) ? parsed : parsed.results ?? [];
      const items: WebSearchResultItem[] = [];
      for (const row of arr) {
        if (items.length >= maxResults) break;
        const url = String(row.url ?? row.id ?? "").trim();
        const title = String(row.title ?? url).trim();
        const snippet = String(
          row.text ?? row.summary ?? row.snippet ?? (Array.isArray(row.highlights) ? row.highlights.join(" ") : ""),
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 600);
        if (title && /^https?:\/\//i.test(url)) {
          items.push({
            title,
            url,
            snippet,
            publishedDate:
              typeof row.publishedDate === "string" ? row.publishedDate : undefined,
          });
        }
      }
      if (items.length > 0) return items;
    } catch {
      // Fall through to text block parser
    }
  }

  // Standard Exa MCP formatted text blocks (`Title: ...\nURL: ...\nText: ...`)
  const results: WebSearchResultItem[] = [];
  const blocks = trimmed.split(/(?=^Title:\s*)/m);
  for (const block of blocks) {
    if (results.length >= maxResults) break;
    const title = block.match(/^Title:\s*(.+)$/m)?.[1]?.trim() ?? "";
    const url = block.match(/^URL:\s*(https?:\/\/\S+)/m)?.[1]?.trim() ?? "";
    const publishedDate = block.match(/^Published Date:\s*(.+)$/m)?.[1]?.trim();
    const textIdx = block.search(/^Text:\s*/m);
    let snippet = "";
    if (textIdx >= 0) {
      snippet = block
        .slice(textIdx)
        .replace(/^Text:\s*/m, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 600);
    }
    if (title && url) {
      results.push({ title, url, snippet, publishedDate });
    }
  }

  if (results.length > 0) return results;

  // Fallback: extract Markdown links `[Title](https://...)`
  const mdLinkRe = /\[([^\]]{3,160})\]\((https?:\/\/[^)\s]+)\)/g;
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = mdLinkRe.exec(trimmed)) !== null && results.length < maxResults) {
    const url = m[2].trim();
    if (seen.has(url)) continue;
    seen.add(url);
    results.push({
      title: m[1].trim(),
      url,
      snippet: trimmed.slice(Math.max(0, m.index - 40), m.index + 240).replace(/\s+/g, " ").trim(),
    });
  }
  return results;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10_000,
  externalSignal?: AbortSignal,
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new Error("Aborted");
  }
  const ctrl = new AbortController();
  const onExternalAbort = () => ctrl.abort();
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = new Headers(init.headers ?? {});
    if (!headers.has("User-Agent")) {
      headers.set("User-Agent", DEFAULT_UA);
    }
    if (!headers.has("Accept")) {
      headers.set(
        "Accept",
        "text/html,application/xhtml+xml,application/xml,application/json,text/plain;q=0.9,*/*;q=0.8",
      );
    }
    if (!headers.has("Accept-Language")) {
      headers.set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
    }
    return await fetch(url, {
      ...init,
      headers,
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

async function readResponseTextBounded(
  resp: Response,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<{ text: string; truncatedBySize: boolean }> {
  const reader = resp.body?.getReader?.();
  if (!reader) {
    const raw = await resp.text();
    if (raw.length > maxBytes) {
      return { text: raw.slice(0, maxBytes), truncatedBySize: true };
    }
    return { text: raw, truncatedBySize: false };
  }

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const parts: string[] = [];
  let totalBytes = 0;
  let truncatedBySize = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (totalBytes + value.byteLength > maxBytes) {
        const remain = Math.max(0, maxBytes - totalBytes);
        if (remain > 0) {
          parts.push(decoder.decode(value.subarray(0, remain), { stream: false }));
        }
        truncatedBySize = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      totalBytes += value.byteLength;
      parts.push(decoder.decode(value, { stream: true }));
    }
    if (!truncatedBySize) {
      parts.push(decoder.decode());
    }
  } catch {
    // Return partial content if stream closed after cancel
  }
  return { text: parts.join(""), truncatedBySize };
}

/** Extracts JSON-RPC payload from either direct JSON or `text/event-stream` SSE response. */
function extractJsonRpcBody(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  // Parse SSE `data: {...}` frames (Streamable HTTP MCP)
  const lines = trimmed.split(/\r?\n/);
  let lastJson: Record<string, unknown> | null = null;
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as Record<string, unknown>;
      if ("result" in parsed || "error" in parsed) {
        lastJson = parsed;
      }
    } catch {
      // Ignore non-JSON SSE events
    }
  }
  return lastJson;
}

async function searchViaExaPublicMcp(
  query: string,
  limit: number,
  apiKey: string,
  signal?: AbortSignal,
): Promise<WebSearchResponse | null> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (apiKey.trim()) {
    headers["x-api-key"] = apiKey.trim();
  }

  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "web_search_exa",
      arguments: {
        query,
        numResults: limit,
        type: "auto",
      },
    },
  });

  const resp = await fetchWithTimeout(
    EXA_PUBLIC_MCP_URL,
    { method: "POST", headers, body },
    9_000,
    signal,
  );
  if (!resp.ok) {
    return null;
  }
  const { text } = await readResponseTextBounded(resp, 384 * 1024);
  const rpc = extractJsonRpcBody(text);
  const result = rpc?.result as
    | { isError?: boolean; content?: Array<{ text?: string }> }
    | undefined;
  if (!result || result.isError) return null;

  const combined = (result.content ?? [])
    .map((c) => c.text ?? "")
    .filter(Boolean)
    .join("\n\n");
  const items = parseExaMcpSearchText(combined, limit);
  if (items.length === 0) return null;

  return {
    ok: true,
    query,
    engine: apiKey.trim() ? "exa-neural" : "exa-free",
    results: items,
  };
}

async function searchViaExaApi(
  query: string,
  limit: number,
  apiKey: string,
  signal?: AbortSignal,
): Promise<WebSearchResponse | null> {
  if (!apiKey.trim()) {
    return searchViaExaPublicMcp(query, limit, "", signal);
  }
  const resp = await fetchWithTimeout(
    "https://api.exa.ai/search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey.trim(),
      },
      body: JSON.stringify({
        query,
        numResults: limit,
        type: "auto",
        contents: { highlights: { numSentences: 3 } },
      }),
    },
    9_000,
    signal,
  );
  if (!resp.ok) return null;
  const data = (await resp.json()) as {
    results?: Array<{
      title?: string;
      url?: string;
      publishedDate?: string;
      highlights?: string[];
      text?: string;
    }>;
  };
  const results = (data.results ?? [])
    .slice(0, limit)
    .filter((r) => Boolean(r.url))
    .map((r) => ({
      title: String(r.title || r.url || "").trim(),
      url: String(r.url ?? "").trim(),
      snippet: (r.highlights?.join(" ") || r.text || "").replace(/\s+/g, " ").trim().slice(0, 600),
      publishedDate: r.publishedDate,
    }));
  if (results.length === 0) return null;
  return { ok: true, query, engine: "exa-api", results };
}

async function searchViaTavily(
  query: string,
  limit: number,
  apiKey: string,
  signal?: AbortSignal,
): Promise<WebSearchResponse | null> {
  if (!apiKey.trim()) return null;
  const resp = await fetchWithTimeout(
    "https://api.tavily.com/search",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey.trim(),
        query,
        max_results: limit,
        search_depth: "basic",
        include_answer: false,
      }),
    },
    9_000,
    signal,
  );
  if (!resp.ok) return null;
  const data = (await resp.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }>;
  };
  const results = (data.results ?? [])
    .slice(0, limit)
    .filter((r) => Boolean(r.url))
    .map((r) => ({
      title: String(r.title || r.url || "").trim(),
      url: String(r.url ?? "").trim(),
      snippet: String(r.content ?? "").replace(/\s+/g, " ").trim().slice(0, 600),
      publishedDate: r.published_date,
    }));
  if (results.length === 0) return null;
  return { ok: true, query, engine: "tavily", results };
}

async function searchViaBocha(
  query: string,
  limit: number,
  apiKey: string,
  signal?: AbortSignal,
): Promise<WebSearchResponse | null> {
  if (!apiKey.trim()) return null;
  const resp = await fetchWithTimeout(
    "https://api.bochaai.com/v1/web-search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify({
        query,
        count: limit,
        summary: true,
      }),
    },
    9_000,
    signal,
  );
  if (!resp.ok) return null;
  const data = (await resp.json()) as {
    data?: {
      webPages?: {
        value?: Array<{
          name?: string;
          url?: string;
          summary?: string;
          snippet?: string;
          datePublished?: string;
        }>;
      };
    };
  };
  const rows = data.data?.webPages?.value ?? [];
  const results = rows
    .slice(0, limit)
    .filter((r) => Boolean(r.url))
    .map((r) => ({
      title: String(r.name || r.url || "").trim(),
      url: String(r.url ?? "").trim(),
      snippet: String(r.summary || r.snippet || "").replace(/\s+/g, " ").trim().slice(0, 600),
      publishedDate: r.datePublished,
    }));
  if (results.length === 0) return null;
  return { ok: true, query, engine: "bocha", results };
}

async function searchViaSearxng(
  query: string,
  limit: number,
  endpoint: string,
  signal?: AbortSignal,
): Promise<WebSearchResponse | null> {
  const base = endpoint.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(base)) return null;
  const url = `${base}/search?q=${encodeURIComponent(query)}&format=json&language=auto`;
  const resp = await fetchWithTimeout(
    url,
    { headers: { Accept: "application/json" } },
    8_000,
    signal,
  );
  if (!resp.ok) return null;
  const data = (await resp.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string; publishedDate?: string }>;
  };
  const results = (data.results ?? [])
    .slice(0, limit)
    .filter((r) => Boolean(r.url))
    .map((r) => ({
      title: String(r.title || r.url || "").trim(),
      url: String(r.url ?? "").trim(),
      snippet: String(r.content ?? "").replace(/\s+/g, " ").trim().slice(0, 600),
      publishedDate: r.publishedDate,
    }));
  if (results.length === 0) return null;
  return { ok: true, query, engine: "searxng", results };
}

export async function webSearch(
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
): Promise<WebSearchResponse> {
  const cleanQuery = query.trim();
  const limit = Math.min(Math.max(Math.round(maxResults || 6), 1), 10);
  if (!cleanQuery) {
    return { ok: false, query: "", engine: "none", results: [], error: "搜索关键词不能为空" };
  }

  const s = settings();
  const preset = s.webSearchPreset ?? "auto";
  const apiKey = (s.webSearchApiKey ?? "").trim();
  const endpoint = (s.webSearchEndpoint ?? "").trim();
  let lastErr = "";

  // 1. Agent-specialized search engines first (according to user preset)
  if (!signal?.aborted && preset !== "builtin") {
    try {
      let agentRes: WebSearchResponse | null = null;
      if (preset === "tavily") {
        agentRes = await searchViaTavily(cleanQuery, limit, apiKey, signal);
      } else if (preset === "bocha") {
        agentRes = await searchViaBocha(cleanQuery, limit, apiKey, signal);
      } else if (preset === "searxng") {
        agentRes = await searchViaSearxng(cleanQuery, limit, endpoint, signal);
      } else if (preset === "exa") {
        agentRes = await searchViaExaApi(cleanQuery, limit, apiKey, signal);
      } else {
        // Default `auto`: free Exa neural search (with optional API key if provided)
        agentRes = apiKey
          ? await searchViaExaApi(cleanQuery, limit, apiKey, signal)
          : await searchViaExaPublicMcp(cleanQuery, limit, "", signal);
      }
      if (agentRes && agentRes.results.length > 0) {
        return agentRes;
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  // 2. Reliable zero-key fallback chain: Bing RSS -> DuckDuckGo Lite -> Wikipedia
  const encoded = encodeURIComponent(cleanQuery);
  const rssEndpoints = [
    { engine: "bing", url: `https://www.bing.com/search?format=rss&q=${encoded}` },
    { engine: "bing-cn", url: `https://cn.bing.com/search?format=rss&q=${encoded}` },
  ];

  for (const ep of rssEndpoints) {
    if (signal?.aborted) {
      return { ok: false, query: cleanQuery, engine: ep.engine, results: [], error: "已取消搜索" };
    }
    try {
      const resp = await fetchWithTimeout(ep.url, {}, 8_000, signal);
      if (!resp.ok) {
        lastErr = `${ep.engine} HTTP ${resp.status}`;
        continue;
      }
      const { text: xml } = await readResponseTextBounded(resp, 256 * 1024);
      const results = parseBingRssXml(xml, limit);
      if (results.length > 0) {
        return { ok: true, query: cleanQuery, engine: ep.engine, results };
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  // Fallback 1: DuckDuckGo Lite HTML search (works cleanly without JS)
  if (!signal?.aborted) {
    try {
      const ddgUrl = `https://lite.duckduckgo.com/lite/?q=${encoded}`;
      const resp = await fetchWithTimeout(ddgUrl, {}, 8_000, signal);
      if (resp.ok) {
        const { text: html } = await readResponseTextBounded(resp, 256 * 1024);
        const results = parseDuckDuckGoLiteHtml(html, limit);
        if (results.length > 0) {
          return { ok: true, query: cleanQuery, engine: "duckduckgo-lite", results };
        }
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  // Fallback 2: Wikipedia search API for factual/encyclopedic queries
  if (!signal?.aborted) {
    try {
      const isChinese = /[\u4e00-\u9fff]/.test(cleanQuery);
      const host = isChinese ? "zh.wikipedia.org" : "en.wikipedia.org";
      const wikiUrl = `https://${host}/w/api.php?action=query&list=search&srsearch=${encoded}&format=json&srlimit=${limit}`;
      const resp = await fetchWithTimeout(wikiUrl, {}, 8_000, signal);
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
  }

  return {
    ok: false,
    query: cleanQuery,
    engine: preset,
    results: [],
    error: lastErr || "未检索到相关网页结果",
  };
}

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
