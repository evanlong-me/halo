import type { NativeMcpToolInfo } from "../../../native";

export type McpTransport = "http" | "stdio";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  enabled: boolean;
  /** True for pinned built-in MCP servers that cannot be deleted. */
  builtin?: boolean;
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

export const BUILTIN_MCP_SERVERS: readonly McpServerConfig[] = [
  {
    id: "context7",
    name: "Context7 文档",
    transport: "http",
    enabled: false,
    builtin: true,
    url: "https://mcp.context7.com/mcp",
    description: "查询常用工具与框架的最新文档",
  },
  {
    id: "filesystem",
    name: "本地文件",
    transport: "stdio",
    enabled: false,
    builtin: true,
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Desktop", "~/Documents", "~/Downloads"],
    description: "读取和整理常用目录文件",
  },
  {
    id: "fetch",
    name: "网页读取",
    transport: "stdio",
    enabled: false,
    builtin: true,
    command: "uvx",
    args: ["mcp-server-fetch"],
    description: "提取网页正文内容",
  },
];

export const BUILTIN_MCP_IDS: ReadonlySet<string> = new Set(
  BUILTIN_MCP_SERVERS.map((s) => s.id),
);

export function isBuiltinMcpServer(id: string): boolean {
  return BUILTIN_MCP_IDS.has(id);
}

export const STORAGE_KEY = "halo.mcp.servers.v1";
export const HALO_MCP_JSON_PATH = "~/.halo/mcp.json";
export const MAX_EXPOSED_MCP_TOOLS = 48;
