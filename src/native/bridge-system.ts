import { callBridge } from "./call-bridge";
import type {
  CodexLocalAuthResult,
  DeviceHardwareIdentity,
  NativeHttpPollResult,
  NativeHttpStartResult,
  NetworkProxyConfig,
  NetworkProxyMode,
  OAuthLoopbackPollResult,
  OAuthLoopbackStartResult,
  OAuthPkcePair,
  PermissionItem,
  RuntimeIdentity,
  RuntimeIntegrityReport,
  SystemProxyInfo,
  VerifiedLicenseResult,
} from "./types/system";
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

export const systemAndWorkspaceBridge = {
  runtimeIdentity: () => callBridge<RuntimeIdentity>("runtime_identity"),
  checkPermissions: () => callBridge<PermissionItem[]>("check_permissions"),
  requestPermission: (id: string) => callBridge<PermissionItem[]>("request_permission", { id }),
  requestAllCorePermissions: () => callBridge<PermissionItem[]>("request_all_core_permissions"),
  openSystemSettings: (url: string) => callBridge<{ ok: boolean }>("open_system_settings", { url }),
  revealAppInFinder: () => callBridge<{ ok: boolean }>("reveal_app_in_finder"),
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
  securityDeviceIdentity: () =>
    callBridge<DeviceHardwareIdentity>("security_device_identity"),
  securityRuntimeIntegrity: () =>
    callBridge<RuntimeIntegrityReport>("security_runtime_integrity"),
  securityVerifyLicense: (canonical: string, signature: string) =>
    callBridge<VerifiedLicenseResult>("security_verify_license", { canonical, signature }),
  securityKeychainGet: (account: string) =>
    callBridge<{ value: string | null }>("security_keychain_get", { account }),
  securityKeychainSet: (account: string, value: string) =>
    callBridge<{ ok: boolean }>("security_keychain_set", { account, value }),
  securityKeychainDelete: (account: string) =>
    callBridge<{ ok: boolean }>("security_keychain_delete", { account }),
  oauthPkceGenerate: () => callBridge<OAuthPkcePair>("oauth_pkce_generate"),
  oauthLoopbackStart: (args?: { port?: number; path?: string; timeoutSecs?: number }) =>
    callBridge<OAuthLoopbackStartResult>("oauth_loopback_start", args ?? {}),
  oauthLoopbackPoll: (sessionId?: number) =>
    callBridge<OAuthLoopbackPollResult>("oauth_loopback_poll", { sessionId }),
  oauthLoopbackCancel: () => callBridge<{ ok: boolean }>("oauth_loopback_cancel"),
  oauthReadCodexAuth: () => callBridge<CodexLocalAuthResult>("oauth_read_codex_auth"),
  setNetworkConfig: (cfg: NetworkProxyConfig) =>
    callBridge<NetworkProxyConfig>("network_set_config", {
      mode: cfg.mode,
      proxyUrl: cfg.proxyUrl,
      noProxy: cfg.noProxy,
    }),
  getSystemProxy: () => callBridge<SystemProxyInfo>("network_get_system_proxy"),
  httpRequestStart: (args: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    bodyBase64?: string;
    timeoutMs?: number;
    proxyMode?: NetworkProxyMode;
    proxyUrl?: string;
    noProxy?: string;
  }) => callBridge<NativeHttpStartResult>("http_request_start", args),
  httpRequestPoll: (requestId: number, waitMs = 400) =>
    callBridge<NativeHttpPollResult>("http_request_poll", { requestId, waitMs }),
  httpRequestAbort: (requestId: number) =>
    callBridge<{ ok: boolean }>("http_request_abort", { requestId }),
};
