export type OAuthProviderId = "openai" | "github_copilot";

export const OPENAI_OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const OPENAI_OAUTH_AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize";
export const OPENAI_OAUTH_TOKEN_URL = "https://auth.openai.com/oauth/token";
export const OPENAI_OAUTH_LOOPBACK_PORT = 1455;
export const OPENAI_OAUTH_CALLBACK_PATH = "/auth/callback";
export const OPENAI_CODEX_RESPONSES_URL = "https://chatgpt.com/backend-api/codex/responses";
export const OPENAI_CODEX_MODELS_URL = "https://chatgpt.com/backend-api/codex/models";
export const OPENAI_CODEX_CLIENT_VERSION = "0.179.0";

export const GITHUB_COPILOT_CLIENT_ID = "Iv1.b507a08c87ecfe98";
export const GITHUB_DEVICE_CODE_URL = "https://github.com/login/device/code";
export const GITHUB_OAUTH_TOKEN_URL = "https://github.com/login/oauth/access_token";
export const GITHUB_COPILOT_TOKEN_URL = "https://api.github.com/copilot_internal/v2/token";
export const GITHUB_USER_URL = "https://api.github.com/user";
export const DEFAULT_GITHUB_COPILOT_API_BASE = "https://api.githubcopilot.com";

export const GITHUB_COPILOT_CLIENT_HEADERS: Record<string, string> = {
  "Copilot-Integration-Id": "vscode-chat",
  "Editor-Version": "vscode/1.105.1",
  "Editor-Plugin-Version": "copilot-chat/0.32.4",
  "User-Agent": "GitHubCopilotChat/0.32.4",
  "Openai-Intent": "conversation-panel",
  "X-GitHub-Api-Version": "2025-04-01",
};

import type { CodexLocalAuthResult, OAuthLoopbackPollResult, OAuthLoopbackStartResult, OAuthPkcePair } from "../../../native";

export const VAULT_KEYS: Record<OAuthProviderId, string> = {
  openai: "llm_oauth_openai_v1",
  github_copilot: "llm_oauth_github_copilot_v1",
};


export interface StoredOAuthTokenBundle {
  providerId: OAuthProviderId;
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresAtMs?: number;
  /** ChatGPT workspace/account ID extracted from OAuth JWT claims. */
  accountId?: string;
  /** Human-readable account identifier (email or @github_login). */
  accountLabel?: string;
  /** Plan tier badge (e.g. "Plus", "Pro", "Team", "Copilot"). */
  planLabel?: string;
  /** For GitHub Copilot: short-lived exchanged API session token (`tid=...`). */
  sessionToken?: string;
  sessionExpiresAtMs?: number;
  apiBaseUrl?: string;
  updatedAtMs: number;
}

export interface DeviceFlowPendingInfo {
  userCode: string;
  verificationUri: string;
  expiresAtMs: number;
}

export interface OAuthSessionSnapshot {
  providerId: OAuthProviderId;
  status: "idle" | "authorizing" | "polling_device" | "exchanging" | "connected" | "error";
  connected: boolean;
  accountLabel?: string;
  planLabel?: string;
  expiresAtMs?: number;
  apiBaseUrl?: string;
  deviceFlow?: DeviceFlowPendingInfo | null;
  error?: string | null;
}

export interface OAuthResolvedAuth {
  bearerToken: string;
  baseUrl: string;
  extraHeaders: Record<string, string>;
  accountId?: string;
}

export interface OAuthAdapters {
  fetchFn: typeof fetch;
  openExternalUrl: (url: string) => Promise<void>;
  keychainGet: (account: string) => Promise<string | null>;
  keychainSet: (account: string, value: string) => Promise<void>;
  keychainDelete: (account: string) => Promise<void>;
  pkceGenerate: () => Promise<OAuthPkcePair>;
  loopbackStart: (args?: {
    port?: number;
    path?: string;
    timeoutSecs?: number;
  }) => Promise<OAuthLoopbackStartResult>;
  loopbackPoll: (sessionId?: number) => Promise<OAuthLoopbackPollResult>;
  loopbackCancel: () => Promise<void>;
  readCodexAuth: () => Promise<CodexLocalAuthResult>;
  nowMs: () => number;
  sleepMs: (ms: number, signal?: AbortSignal) => Promise<void>;
}


export interface ParsedOpenAiJwtClaims {
  email?: string;
  accountId?: string;
  planLabel?: string;
  expiresAtMs?: number;
}
