export interface FsReadTextResult {
  ok: boolean;
  exists: boolean;
  path: string;
  content: string;
  error?: string | null;
}

export interface DiscoveredSkillFile {
  id: string;
  name: string;
  description: string;
  source: string;
  rootDir: string;
  skillDir: string;
  skillMdPath: string;
  hasScripts: boolean;
  hasReferences: boolean;
}

export interface ReadSkillContentResult {
  ok: boolean;
  path: string;
  content: string;
  relatedFiles: string[];
  error?: string | null;
}

export interface ImportedMcpSource {
  source: string;
  path: string;
  servers: Record<string, Record<string, unknown>>;
}

export interface McpStdioConfig {
  id: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
}

export interface NativeMcpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpListToolsResult {
  ok: boolean;
  serverName?: string | null;
  serverVersion?: string | null;
  tools: NativeMcpToolInfo[];
  error?: string | null;
}

export interface McpCallToolResult {
  ok: boolean;
  isError: boolean;
  content: string;
  error?: string | null;
}

export type WorkspaceWatchDomain = "skills" | "mcp" | "agent";

export type WorkspaceWatchSource =
  | "skills"
  | "mcp_halo"
  | "mcp_external"
  | "agent_memory"
  | "agent_knowledge"
  | "agent_knowledge_external";

export interface WorkspaceWatchStartResult {
  ok: boolean;
  seq: number;
  watchedRoots: string[];
}

export interface WorkspaceWatchEvent {
  stopped: boolean;
  seq: number;
  domains: WorkspaceWatchDomain[];
  sources: WorkspaceWatchSource[];
  paths: string[];
}
