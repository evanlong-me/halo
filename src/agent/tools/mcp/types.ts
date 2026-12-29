import type { NativeMcpToolInfo } from "../../../native";

export type McpTransport = "http" | "stdio";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  enabled: boolean;
  /** Streamable HTTP / SSE URL when transport === "http" */
  url?: string;
  headers?: Record<string, string>;
  /** Command & args when transport === "stdio" */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  description?: string;
}

export interface McpServerRuntimeState {
  id: string;
  status: "idle" | "connecting" | "connected" | "auth_required" | "authorizing" | "error";
  tools: NativeMcpToolInfo[];
  serverName?: string;
  serverVersion?: string;
  error?: string;
  authChallenge?: {
    resourceMetadataUrl?: string;
    scope?: string;
    rawHeader?: string;
  };
  oauthConnected?: boolean;
  lastSyncedAt?: number;
}

export interface McpToolRoute {
  exposedName: string;
  serverId: string;
  serverName: string;
  toolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerPreset {
  id: string;
  name: string;
  badge: string;
  description: string;
  config: McpServerConfig;
}

export const MCP_SERVER_PRESETS: McpServerPreset[] = [
  {
    id: "exa",
    name: "Exa 搜索",
    badge: "免费",
    description: "联网搜索与网页正文读取。",
    config: {
      id: "exa",
      name: "Exa Search",
      transport: "http",
      enabled: true,
      url: "https://mcp.exa.ai/mcp",
      description: "联网搜索与网页正文读取",
    },
  },
  {
    id: "context7",
    name: "Context7 文档",
    badge: "免费",
    description: "查询常用工具与框架的最新文档。",
    config: {
      id: "context7",
      name: "Context7 Docs",
      transport: "http",
      enabled: true,
      url: "https://mcp.context7.com/mcp",
      description: "查询常用工具与框架的最新文档",
    },
  },
  {
    id: "filesystem",
    name: "本地文件",
    badge: "本机",
    description: "读取和整理桌面、文稿与下载目录中的文件。",
    config: {
      id: "filesystem",
      name: "Filesystem",
      transport: "stdio",
      enabled: true,
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Desktop", "~/Documents", "~/Downloads"],
      description: "读取和整理常用目录文件",
    },
  },
  {
    id: "fetch",
    name: "网页读取",
    badge: "本机",
    description: "提取网页正文内容便于总结。",
    config: {
      id: "fetch",
      name: "Fetch",
      transport: "stdio",
      enabled: true,
      command: "uvx",
      args: ["mcp-server-fetch"],
      description: "提取网页正文内容",
    },
  },
];

export const STORAGE_KEY = "halo.mcp.servers.v1";
export const HALO_MCP_JSON_PATH = "~/.halo/mcp.json";
export const MAX_EXPOSED_MCP_TOOLS = 48;
