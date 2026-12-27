import { haloFetch } from "../../../llm/auth/network";
import { settings } from "../../../llm/providers";
import { decodeEntities, parseBingRssXml, parseDuckDuckGoLiteHtml, parseExaMcpSearchText } from "./parsers";
import { BINARY_CONTENT_TYPE_RE, DEFAULT_UA, EXA_PUBLIC_MCP_URL, MAX_RESPONSE_BYTES, type WebSearchResponse, type WebSearchResultItem } from "./types";

export async function fetchWithTimeout(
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
    return await haloFetch(url, {
      ...init,
      headers,
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

export async function readResponseTextBounded(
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
