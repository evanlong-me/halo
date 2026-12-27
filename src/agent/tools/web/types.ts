import type { WebSearchPresetId } from "../../../llm/providers";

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
    name: "智能搜索",
    badge: "默认",
    needsKey: false,
    description: "无需配置，自动选择可用的免费搜索与网页读取服务。",
  },
  {
    id: "exa",
    name: "Exa",
    badge: "可选密钥",
    needsKey: false,
    keyHint: "可选，留空使用免费额度",
    description: "语义搜索与网页内容提取。",
  },
  {
    id: "tavily",
    name: "Tavily",
    badge: "需密钥",
    needsKey: true,
    keyHint: "tvly-...",
    description: "每月提供免费额度的联网检索服务。",
  },
  {
    id: "bocha",
    name: "博查搜索",
    badge: "需密钥",
    needsKey: true,
    keyHint: "sk-...",
    description: "针对中文网页与国内资讯优化的搜索服务。",
  },
  {
    id: "searxng",
    name: "SearXNG",
    badge: "自定义",
    needsKey: false,
    needsEndpoint: true,
    endpointHint: "例如 http://127.0.0.1:8080",
    description: "连接自建或公共聚合搜索地址。",
  },
  {
    id: "builtin",
    name: "基础直连",
    badge: "免配置",
    needsKey: false,
    description: "仅使用内置基础搜索，不连接第三方搜索服务。",
  },
];

export const DEFAULT_UA = "HaloDesktop/1.0 (macOS; +https://halo.evanlong.me)";
export const EXA_PUBLIC_MCP_URL = "https://mcp.exa.ai/mcp";
export const JINA_READER_PREFIX = "https://r.jina.ai/";
export const MAX_RESPONSE_BYTES = 512 * 1024;
export const BINARY_CONTENT_TYPE_RE =
  /^(image|audio|video)\/|^application\/(pdf|octet-stream|zip|gzip|x-tar|x-7z-compressed|vnd\.|wasm)/i;
