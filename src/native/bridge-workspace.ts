import { callBridge } from "./call-bridge";
import type {
  DiscoveredSkillFile,
  FsReadTextResult,
  ImportedMcpSource,
  McpCallToolResult,
  McpListToolsResult,
  McpStdioConfig,
  ReadSkillContentResult,
  WorkspaceWatchEvent,
  WorkspaceWatchStartResult,
} from "./types/workspace";

export const workspaceBridge = {
  fsHomeDir: () => callBridge<{ homeDir: string; haloDir: string }>("fs_home_dir"),
  fsReadText: (path: string, maxBytes = 512 * 1024) =>
    callBridge<FsReadTextResult>("fs_read_text", { path, maxBytes }),
  fsWriteText: (path: string, content: string) =>
    callBridge<{ ok: boolean; path: string }>("fs_write_text", { path, content }),
  fsAppendJsonl: (path: string, line: string, maxBytes?: number) =>
    callBridge<{ ok: boolean; path: string }>("fs_append_jsonl", { path, line, maxBytes }),
  skillsDiscover: (extraDirs?: string[]) =>
    callBridge<DiscoveredSkillFile[]>("skills_discover", { extraDirs: extraDirs ?? [] }),
  skillsRead: (skillMdPath: string, relativeFile?: string) =>
    callBridge<ReadSkillContentResult>("skills_read", { skillMdPath, relativeFile }),
  mcpDiscoverExternal: () => callBridge<ImportedMcpSource[]>("mcp_discover_external"),
  mcpStdioListTools: (config: McpStdioConfig) =>
    callBridge<McpListToolsResult>(
      "mcp_stdio_list_tools",
      config as unknown as Record<string, unknown>,
    ),
  mcpStdioCallTool: (
    config: McpStdioConfig,
    toolName: string,
    argumentsObj: Record<string, unknown>,
  ) =>
    callBridge<McpCallToolResult>("mcp_stdio_call_tool", {
      config,
      toolName,
      arguments: argumentsObj,
    }),
  mcpStdioStop: (id: string) => callBridge<{ ok: boolean }>("mcp_stdio_stop", { id }),
  mcpStdioStopAll: () => callBridge<{ ok: boolean }>("mcp_stdio_stop_all"),
  workspaceWatchStart: (opts?: {
    extraSkillDirs?: string[];
    knowledgeExternalDirs?: string[];
  }) =>
    callBridge<WorkspaceWatchStartResult>("workspace_watch_start", {
      extraSkillDirs: opts?.extraSkillDirs ?? [],
      knowledgeExternalDirs: opts?.knowledgeExternalDirs ?? [],
    }),
  workspaceWatchNext: (afterSeq: number) =>
    callBridge<WorkspaceWatchEvent>("workspace_watch_next", { afterSeq }),
  workspaceWatchStop: () => callBridge<{ ok: boolean }>("workspace_watch_stop"),
};
