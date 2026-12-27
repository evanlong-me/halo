import type { WebSearchResultItem } from "./types";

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
