/**
 * Subscription OAuth manager for Halo.
 *
 * Supports:
 *  - OpenAI / ChatGPT Subscription (Codex OAuth PKCE loopback + ~/.codex/auth.json import)
 *  - GitHub Copilot Subscription (OAuth Device Code RFC 8628 + Copilot internal session exchange)
 *
 * Explicitly excludes Claude and Gemini consumer OAuth subscriptions.
 * All OAuth tokens are persisted exclusively in Halo's hardware-bound encrypted local vault
 * (`Native.securityKeychain*`) and are NEVER serialized into plain settings storage.
 */

import { openUrl, signal } from "nsh";
import {
  Native,
  type CodexLocalAuthResult,
  type OAuthLoopbackPollResult,
  type OAuthLoopbackStartResult,
  type OAuthPkcePair,
} from "../native";

import { haloFetch } from "./network";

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

const VAULT_KEYS: Record<OAuthProviderId, string> = {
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

function defaultSleep(ms: number, abortSignal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (abortSignal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

function defaultAdapters(): OAuthAdapters {
  return {
    fetchFn: haloFetch,
    openExternalUrl: async (url: string) => {
      try {
        await Native.openTarget({ url });
      } catch {
        openUrl(url);
      }
    },
    keychainGet: async (account) => {
      if (!oauthVaultIoEnabled) return null;
      try {
        return (await Native.securityKeychainGet(account)).value ?? null;
      } catch {
        return null;
      }
    },
    keychainSet: async (account, value) => {
      if (!oauthVaultIoEnabled) return;
      try {
        await Native.securityKeychainSet(account, value);
      } catch {
        // Ignore vault errors in headless test environments
      }
    },
    keychainDelete: async (account) => {
      if (!oauthVaultIoEnabled) return;
      try {
        await Native.securityKeychainDelete(account);
      } catch {
        // Ignore vault errors in headless test environments
      }
    },
    pkceGenerate: () => Native.oauthPkceGenerate(),
    loopbackStart: (args) => Native.oauthLoopbackStart(args),
    loopbackPoll: (sessionId) => Native.oauthLoopbackPoll(sessionId),
    loopbackCancel: async () => {
      try {
        await Native.oauthLoopbackCancel();
      } catch {
        // Best-effort cancel
      }
    },
    readCodexAuth: () =>
      oauthVaultIoEnabled
        ? Native.oauthReadCodexAuth()
        : Promise.resolve({ exists: false, path: "" }),
    nowMs: () => Date.now(),
    sleepMs: defaultSleep,
  };
}

let adapters: OAuthAdapters = defaultAdapters();
let oauthVaultIoEnabled = true;

export function setOAuthVaultIoEnabledForTests(enabled: boolean): void {
  oauthVaultIoEnabled = enabled;
}

export function setOAuthAdaptersForTest(patch: Partial<OAuthAdapters>): void {
  adapters = { ...adapters, ...patch };
}

export function resetOAuthAdaptersForTest(): void {
  cancelAllOAuthFlows();
  tokenStore.clear();
  inflightRefresh.clear();
  hydrated = false;
  hydratePromise = null;
  codexLocalAuthAvailable.set(false);
  oauthSessions.set(buildInitialSnapshots());
  adapters = defaultAdapters();
}

function buildInitialSnapshots(): Record<OAuthProviderId, OAuthSessionSnapshot> {
  return {
    openai: {
      providerId: "openai",
      status: "idle",
      connected: false,
      deviceFlow: null,
      error: null,
    },
    github_copilot: {
      providerId: "github_copilot",
      status: "idle",
      connected: false,
      deviceFlow: null,
      error: null,
    },
  };
}

const tokenStore = new Map<OAuthProviderId, StoredOAuthTokenBundle>();
const inflightRefresh = new Map<OAuthProviderId, Promise<StoredOAuthTokenBundle>>();
const activeFlowControllers = new Map<OAuthProviderId, AbortController>();
let hydrated = false;
let hydratePromise: Promise<void> | null = null;

export const oauthSessions = signal<Record<OAuthProviderId, OAuthSessionSnapshot>>(
  buildInitialSnapshots(),
);

export const codexLocalAuthAvailable = signal<boolean>(false);

function updateSnapshot(
  providerId: OAuthProviderId,
  patch: Partial<OAuthSessionSnapshot>,
): void {
  oauthSessions.update((prev) => ({
    ...prev,
    [providerId]: {
      ...prev[providerId],
      ...patch,
      providerId,
    },
  }));
}

function snapshotFromBundle(bundle: StoredOAuthTokenBundle): OAuthSessionSnapshot {
  return {
    providerId: bundle.providerId,
    status: "connected",
    connected: true,
    accountLabel: bundle.accountLabel,
    planLabel: bundle.planLabel,
    expiresAtMs: bundle.expiresAtMs,
    apiBaseUrl: bundle.apiBaseUrl,
    deviceFlow: null,
    error: null,
  };
}

function decodeBase64UrlToUtf8(input: string): string | null {
  try {
    const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + "=".repeat(padLen);
    if (typeof atob === "function") {
      const bin = atob(padded);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      if (typeof TextDecoder !== "undefined") {
        return new TextDecoder().decode(bytes);
      }
      return bin;
    }
    return null;
  } catch {
    return null;
  }
}

export interface ParsedOpenAiJwtClaims {
  email?: string;
  accountId?: string;
  planLabel?: string;
  expiresAtMs?: number;
}

export function maskAccountEmail(raw: string | undefined | null): string | undefined {
  const clean = (raw ?? "").trim();
  if (!clean) return undefined;
  const at = clean.indexOf("@");
  if (at <= 1) return clean;
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  if (local.length <= 3) return `${local[0]}***@${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}

function formatPlanLabel(raw: string | undefined): string | undefined {
  const clean = (raw ?? "").trim().toLowerCase();
  if (!clean) return undefined;
  if (clean === "plus") return "Plus";
  if (clean === "pro") return "Pro";
  if (clean === "team") return "Team";
  if (clean === "business") return "Business";
  if (clean === "enterprise") return "Enterprise";
  if (clean === "go") return "Go";
  if (clean === "free") return "Free";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Decodes non-sensitive metadata claims (email, plan type, chatgpt_account_id, exp) from
 * OpenAI OAuth JWT access/id tokens.
 */
export function parseOpenAiJwtClaims(token: string | undefined | null): ParsedOpenAiJwtClaims {
  const raw = (token ?? "").trim();
  if (!raw) return {};
  const parts = raw.split(".");
  if (parts.length < 2) return {};
  const jsonStr = decodeBase64UrlToUtf8(parts[1]);
  if (!jsonStr) return {};
  try {
    const payload = JSON.parse(jsonStr) as Record<string, unknown>;
    const authClaim =
      payload["https://api.openai.com/auth"] &&
      typeof payload["https://api.openai.com/auth"] === "object"
        ? (payload["https://api.openai.com/auth"] as Record<string, unknown>)
        : undefined;
    const profileClaim =
      payload["https://api.openai.com/profile"] &&
      typeof payload["https://api.openai.com/profile"] === "object"
        ? (payload["https://api.openai.com/profile"] as Record<string, unknown>)
        : undefined;

    const email =
      (typeof payload.email === "string" && payload.email.trim()) ||
      (typeof profileClaim?.email === "string" && profileClaim.email.trim()) ||
      undefined;
    const accountId =
      (typeof authClaim?.chatgpt_account_id === "string" && authClaim.chatgpt_account_id.trim()) ||
      (typeof payload.chatgpt_account_id === "string" && payload.chatgpt_account_id.trim()) ||
      undefined;
    const planRaw =
      (typeof authClaim?.chatgpt_plan_type === "string" && authClaim.chatgpt_plan_type.trim()) ||
      undefined;
    const exp =
      typeof payload.exp === "number" && Number.isFinite(payload.exp) && payload.exp > 0
        ? Math.trunc(payload.exp * 1000)
        : undefined;
    return {
      email,
      accountId,
      planLabel: formatPlanLabel(planRaw),
      expiresAtMs: exp,
    };
  } catch {
    return {};
  }
}

async function persistBundle(bundle: StoredOAuthTokenBundle): Promise<void> {
  tokenStore.set(bundle.providerId, bundle);
  updateSnapshot(bundle.providerId, snapshotFromBundle(bundle));
  await adapters.keychainSet(VAULT_KEYS[bundle.providerId], JSON.stringify(bundle));
}

export function isOAuthProviderConnected(providerId: string): boolean {
  if (providerId !== "openai" && providerId !== "github_copilot") return false;
  return Boolean(oauthSessions()[providerId]?.connected && tokenStore.has(providerId));
}

export function getOAuthSession(providerId: OAuthProviderId): OAuthSessionSnapshot {
  return oauthSessions()[providerId];
}

export function isOAuthFlowActive(providerId: OAuthProviderId): boolean {
  const st = oauthSessions()[providerId].status;
  return st === "authorizing" || st === "polling_device" || st === "exchanging";
}

export async function probeCodexLocalAuth(): Promise<boolean> {
  try {
    const res = await adapters.readCodexAuth();
    const ok = Boolean(res.exists && (res.accessToken || res.refreshToken));
    codexLocalAuthAvailable.set(ok);
    return ok;
  } catch {
    codexLocalAuthAvailable.set(false);
    return false;
  }
}

/**
 * Hydrates saved OAuth subscription bundles from Halo's hardware-bound encrypted vault.
 * Safe to call concurrently: all callers await the same in-flight hydration promise so
 * `resolveOAuthRequestAuth()` never races ahead of cold-start vault loading.
 */
export async function loadOAuthSessions(force = false): Promise<void> {
  if (hydrated && !force) return;
  if (hydratePromise && !force) return hydratePromise;

  const task = (async () => {
    const ids: OAuthProviderId[] = ["openai", "github_copilot"];
    await Promise.all(
      ids.map(async (id) => {
        try {
          const raw = await adapters.keychainGet(VAULT_KEYS[id]);
          if (!raw) return;
          const parsed = JSON.parse(raw) as Partial<StoredOAuthTokenBundle>;
          if (!parsed || typeof parsed.accessToken !== "string" || !parsed.accessToken.trim()) {
            return;
          }
          const bundle: StoredOAuthTokenBundle = {
            providerId: id,
            accessToken: parsed.accessToken.trim(),
            refreshToken:
              typeof parsed.refreshToken === "string" && parsed.refreshToken.trim()
                ? parsed.refreshToken.trim()
                : undefined,
            idToken:
              typeof parsed.idToken === "string" && parsed.idToken.trim()
                ? parsed.idToken.trim()
                : undefined,
            expiresAtMs: typeof parsed.expiresAtMs === "number" ? parsed.expiresAtMs : undefined,
            accountId: typeof parsed.accountId === "string" ? parsed.accountId : undefined,
            accountLabel: typeof parsed.accountLabel === "string" ? parsed.accountLabel : undefined,
            planLabel: typeof parsed.planLabel === "string" ? parsed.planLabel : undefined,
            sessionToken:
              typeof parsed.sessionToken === "string" && parsed.sessionToken.trim()
                ? parsed.sessionToken.trim()
                : undefined,
            sessionExpiresAtMs:
              typeof parsed.sessionExpiresAtMs === "number" ? parsed.sessionExpiresAtMs : undefined,
            apiBaseUrl: typeof parsed.apiBaseUrl === "string" ? parsed.apiBaseUrl : undefined,
            updatedAtMs: typeof parsed.updatedAtMs === "number" ? parsed.updatedAtMs : adapters.nowMs(),
          };
          tokenStore.set(id, bundle);
          updateSnapshot(id, snapshotFromBundle(bundle));
        } catch {
          // Ignore malformed legacy vault records
        }
      }),
    );
    hydrated = true;
    void probeCodexLocalAuth();
  })();

  hydratePromise = task;
  try {
    await task;
  } finally {
    if (hydratePromise === task) {
      hydratePromise = null;
    }
  }
}

export function cancelOAuthLogin(providerId: OAuthProviderId): void {
  const ctrl = activeFlowControllers.get(providerId);
  if (ctrl) {
    ctrl.abort();
    activeFlowControllers.delete(providerId);
  }
  if (providerId === "openai") {
    void adapters.loopbackCancel();
  }
  const existing = tokenStore.get(providerId);
  if (existing) {
    updateSnapshot(providerId, snapshotFromBundle(existing));
  } else {
    updateSnapshot(providerId, {
      status: "idle",
      connected: false,
      deviceFlow: null,
      error: null,
    });
  }
}

export function cancelAllOAuthFlows(): void {
  cancelOAuthLogin("openai");
  cancelOAuthLogin("github_copilot");
}

export async function signOutOAuthProvider(providerId: OAuthProviderId): Promise<void> {
  cancelOAuthLogin(providerId);
  tokenStore.delete(providerId);
  inflightRefresh.delete(providerId);
  await adapters.keychainDelete(VAULT_KEYS[providerId]);
  updateSnapshot(providerId, {
    status: "idle",
    connected: false,
    accountLabel: undefined,
    planLabel: undefined,
    expiresAtMs: undefined,
    apiBaseUrl: undefined,
    deviceFlow: null,
    error: null,
  });
}

function buildOpenAiBundleFromTokens(params: {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresInSec?: number;
  accountId?: string;
  previous?: StoredOAuthTokenBundle;
}): StoredOAuthTokenBundle {
  const idClaims = parseOpenAiJwtClaims(params.idToken);
  const accessClaims = parseOpenAiJwtClaims(params.accessToken);
  const now = adapters.nowMs();
  const expiresAtMs =
    typeof params.expiresInSec === "number" && Number.isFinite(params.expiresInSec) && params.expiresInSec > 0
      ? now + Math.trunc(params.expiresInSec * 1000)
      : (accessClaims.expiresAtMs ?? params.previous?.expiresAtMs ?? now + 55 * 60 * 1000);
  const email = idClaims.email ?? accessClaims.email;
  const accountId =
    params.accountId?.trim() ||
    idClaims.accountId ||
    accessClaims.accountId ||
    params.previous?.accountId;
  const planLabel = idClaims.planLabel ?? accessClaims.planLabel ?? params.previous?.planLabel ?? "ChatGPT";
  const accountLabel =
    maskAccountEmail(email) ?? params.previous?.accountLabel ?? "ChatGPT 账号";

  return {
    providerId: "openai",
    accessToken: params.accessToken.trim(),
    refreshToken: params.refreshToken?.trim() || params.previous?.refreshToken,
    idToken: params.idToken?.trim() || params.previous?.idToken,
    expiresAtMs,
    accountId,
    accountLabel,
    planLabel,
    apiBaseUrl: OPENAI_CODEX_RESPONSES_URL,
    updatedAtMs: now,
  };
}

/**
 * Starts the browser-based ChatGPT / Codex OAuth 2.0 PKCE flow using a local loopback callback
 * on `http://localhost:1455/auth/callback`.
 */
export async function startOpenAiOAuthLogin(): Promise<{
  ok: boolean;
  message: string;
}> {
  cancelOAuthLogin("openai");
  const ctrl = new AbortController();
  activeFlowControllers.set("openai", ctrl);

  updateSnapshot("openai", {
    status: "authorizing",
    deviceFlow: null,
    error: null,
  });

  try {
    const pkce = await adapters.pkceGenerate();
    const started = await adapters.loopbackStart({
      port: OPENAI_OAUTH_LOOPBACK_PORT,
      path: OPENAI_OAUTH_CALLBACK_PATH,
      timeoutSecs: 300,
    });
    if (!started.ok) {
      throw new Error(started.error || "无法启动本地 OAuth 回调端口 1455");
    }

    const query = new URLSearchParams({
      response_type: "code",
      client_id: OPENAI_OAUTH_CLIENT_ID,
      redirect_uri: started.redirectUri,
      scope: "openid profile email offline_access",
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
      state: pkce.state,
      id_token_add_organizations: "true",
      codex_cli_simplified_flow: "true",
      originator: "codex_cli_rs",
    });
    const authorizeUrl = `${OPENAI_OAUTH_AUTHORIZE_URL}?${query.toString()}`;
    await adapters.openExternalUrl(authorizeUrl);

    let authCode = "";
    while (!ctrl.signal.aborted) {
      const polled = await adapters.loopbackPoll(started.sessionId);
      if (polled.status === "done" && polled.code) {
        if (polled.state && polled.state !== pkce.state) {
          throw new Error("OAuth 状态校验失败（state 不匹配），请重试");
        }
        authCode = polled.code;
        break;
      }
      if (polled.status === "cancelled" || polled.status === "idle") {
        return { ok: false, message: "已取消登录" };
      }
      if (polled.status === "error") {
        throw new Error(polled.errorDescription || polled.error || "ChatGPT 授权失败");
      }
      await adapters.sleepMs(250, ctrl.signal);
    }

    if (ctrl.signal.aborted || !authCode) {
      return { ok: false, message: "已取消登录" };
    }

    updateSnapshot("openai", { status: "exchanging" });

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code: authCode,
      redirect_uri: started.redirectUri,
      client_id: OPENAI_OAUTH_CLIENT_ID,
      code_verifier: pkce.verifier,
    });
    const resp = await adapters.fetchFn(OPENAI_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
      signal: ctrl.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      id_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!resp.ok || !data.access_token) {
      throw new Error(
        data.error_description || data.error || `令牌交换失败 (HTTP ${resp.status})`,
      );
    }

    const bundle = buildOpenAiBundleFromTokens({
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      idToken: data.id_token,
      expiresInSec: data.expires_in,
      previous: tokenStore.get("openai"),
    });
    await persistBundle(bundle);
    activeFlowControllers.delete("openai");
    return {
      ok: true,
      message: `已连接 ${bundle.planLabel ? `${bundle.planLabel} · ` : ""}${bundle.accountLabel ?? "ChatGPT"}`,
    };
  } catch (err) {
    activeFlowControllers.delete("openai");
    void adapters.loopbackCancel();
    if (ctrl.signal.aborted) {
      return { ok: false, message: "已取消登录" };
    }
    const msg = err instanceof Error ? err.message : String(err);
    const existing = tokenStore.get("openai");
    if (existing) {
      updateSnapshot("openai", { ...snapshotFromBundle(existing), error: msg });
    } else {
      updateSnapshot("openai", {
        status: "error",
        connected: false,
        deviceFlow: null,
        error: msg,
      });
    }
    return { ok: false, message: msg };
  }
}

/**
 * Imports existing Codex CLI sign-in tokens from `~/.codex/auth.json` into Halo's encrypted vault.
 */
export async function importCodexLocalAuth(): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await adapters.readCodexAuth();
    if (!res.exists) {
      return { ok: false, message: "未检测到本机 ~/.codex/auth.json" };
    }
    if (res.error) {
      return { ok: false, message: res.error };
    }
    if (!res.accessToken && !res.refreshToken) {
      return { ok: false, message: "本机 Codex 登录文件不包含有效令牌" };
    }

    const initial = buildOpenAiBundleFromTokens({
      accessToken: res.accessToken || "",
      refreshToken: res.refreshToken || undefined,
      idToken: res.idToken || undefined,
      accountId: res.accountId || undefined,
      previous: tokenStore.get("openai"),
    });

    const now = adapters.nowMs();
    const needsRefresh =
      !initial.accessToken ||
      (typeof initial.expiresAtMs === "number" && initial.expiresAtMs - now < 60_000);
    if (needsRefresh && initial.refreshToken) {
      tokenStore.set("openai", initial);
      const refreshed = await refreshOpenAiToken(initial);
      return {
        ok: true,
        message: `已导入 ${refreshed.planLabel ? `${refreshed.planLabel} · ` : ""}${refreshed.accountLabel ?? "ChatGPT"}`,
      };
    }

    await persistBundle(initial);
    return {
      ok: true,
      message: `已导入 ${initial.planLabel ? `${initial.planLabel} · ` : ""}${initial.accountLabel ?? "ChatGPT"}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: msg };
  }
}

async function refreshOpenAiToken(bundle: StoredOAuthTokenBundle): Promise<StoredOAuthTokenBundle> {
  if (!bundle.refreshToken) {
    throw new Error("ChatGPT 登录已过期，请重新登录");
  }
  const existingPromise = inflightRefresh.get("openai");
  if (existingPromise) return existingPromise;

  const task = (async () => {
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: bundle.refreshToken!,
      client_id: OPENAI_OAUTH_CLIENT_ID,
    });
    const resp = await adapters.fetchFn(OPENAI_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      id_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!resp.ok || !data.access_token) {
      const errCode = (data.error ?? "").toLowerCase();
      const permanentRevoke =
        resp.status === 401 ||
        errCode === "invalid_grant" ||
        errCode === "invalid_token" ||
        errCode === "refresh_token_reused";
      const errMsg = permanentRevoke
        ? "ChatGPT 订阅登录已失效，请重新登录"
        : data.error_description || data.error || `ChatGPT 令牌刷新失败 (HTTP ${resp.status})，请重新登录`;
      if (permanentRevoke) {
        tokenStore.delete("openai");
        await adapters.keychainDelete(VAULT_KEYS.openai);
        updateSnapshot("openai", {
          status: "error",
          connected: false,
          accountLabel: undefined,
          planLabel: undefined,
          expiresAtMs: undefined,
          deviceFlow: null,
          error: errMsg,
        });
      }
      throw new Error(errMsg);
    }
    const next = buildOpenAiBundleFromTokens({
      accessToken: data.access_token,
      refreshToken: data.refresh_token || bundle.refreshToken,
      idToken: data.id_token || bundle.idToken,
      expiresInSec: data.expires_in,
      accountId: bundle.accountId,
      previous: bundle,
    });
    await persistBundle(next);
    return next;
  })();

  inflightRefresh.set("openai", task);
  try {
    return await task;
  } finally {
    inflightRefresh.delete("openai");
  }
}

async function fetchGitHubLoginHandle(githubAccessToken: string): Promise<string | undefined> {
  try {
    const resp = await adapters.fetchFn(GITHUB_USER_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${githubAccessToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": GITHUB_COPILOT_CLIENT_HEADERS["User-Agent"],
      },
    });
    if (!resp.ok) return undefined;
    const data = (await resp.json().catch(() => ({}))) as { login?: string };
    return typeof data.login === "string" && data.login.trim() ? `@${data.login.trim()}` : undefined;
  } catch {
    return undefined;
  }
}

function normalizeCopilotSkuLabel(sku: string | undefined): string {
  const low = (sku ?? "").trim().toLowerCase();
  if (!low) return "Copilot";
  if (low.includes("enterprise")) return "Enterprise";
  if (low.includes("business")) return "Business";
  if (low.includes("pro_plus") || low.includes("pro+")) return "Pro+";
  if (low.includes("free")) return "Free";
  if (low.includes("individual") || low.includes("pro")) return "Pro";
  return "Copilot";
}

async function exchangeCopilotSessionToken(
  bundle: StoredOAuthTokenBundle,
): Promise<StoredOAuthTokenBundle> {
  const existingPromise = inflightRefresh.get("github_copilot");
  if (existingPromise) return existingPromise;

  const task = (async () => {
    const resp = await adapters.fetchFn(GITHUB_COPILOT_TOKEN_URL, {
      method: "GET",
      headers: {
        Authorization: `token ${bundle.accessToken}`,
        Accept: "application/json",
        "User-Agent": GITHUB_COPILOT_CLIENT_HEADERS["User-Agent"],
        "Editor-Version": GITHUB_COPILOT_CLIENT_HEADERS["Editor-Version"],
        "Editor-Plugin-Version": GITHUB_COPILOT_CLIENT_HEADERS["Editor-Plugin-Version"],
      },
    });
    const data = (await resp.json().catch(() => ({}))) as {
      token?: string;
      expires_at?: number;
      sku?: string;
      endpoints?: { api?: string };
      message?: string;
      error_details?: { message?: string };
    };
    if (!resp.ok || !data.token) {
      const rawMsg =
        resp.status === 401
          ? "GitHub Copilot 登录已失效，请重新登录"
          : data.error_details?.message ||
            data.message ||
            (resp.status === 403
              ? "当前 GitHub 账号尚未开通 Copilot 订阅"
              : `Copilot 会话令牌获取失败 (HTTP ${resp.status})`);
      if (resp.status === 401) {
        tokenStore.delete("github_copilot");
        await adapters.keychainDelete(VAULT_KEYS.github_copilot);
        updateSnapshot("github_copilot", {
          status: "error",
          connected: false,
          accountLabel: undefined,
          planLabel: undefined,
          expiresAtMs: undefined,
          deviceFlow: null,
          error: rawMsg,
        });
      }
      throw new Error(rawMsg);
    }

    const now = adapters.nowMs();
    const sessionExpiresAtMs =
      typeof data.expires_at === "number" && data.expires_at > 0
        ? data.expires_at > 1e12
          ? Math.trunc(data.expires_at)
          : Math.trunc(data.expires_at * 1000)
        : now + 25 * 60 * 1000;
    const apiBaseUrl =
      typeof data.endpoints?.api === "string" && data.endpoints.api.trim()
        ? data.endpoints.api.trim().replace(/\/+$/, "")
        : bundle.apiBaseUrl || DEFAULT_GITHUB_COPILOT_API_BASE;

    const next: StoredOAuthTokenBundle = {
      ...bundle,
      sessionToken: data.token.trim(),
      sessionExpiresAtMs,
      apiBaseUrl,
      planLabel: data.sku ? normalizeCopilotSkuLabel(data.sku) : (bundle.planLabel ?? "Copilot"),
      updatedAtMs: now,
    };
    await persistBundle(next);
    return next;
  })();

  inflightRefresh.set("github_copilot", task);
  try {
    return await task;
  } finally {
    inflightRefresh.delete("github_copilot");
  }
}

/**
 * Starts GitHub Copilot OAuth Device Flow (RFC 8628):
 *  1. Requests a one-time pairing code (`user_code`) and exposes it in `oauthSessions().github_copilot.deviceFlow`.
 *  2. Polls GitHub until authorized, then exchanges for the Copilot API session token.
 */
export async function startGitHubCopilotDeviceLogin(opts?: {
  autoOpenBrowser?: boolean;
}): Promise<{ ok: boolean; message: string }> {
  cancelOAuthLogin("github_copilot");
  const ctrl = new AbortController();
  activeFlowControllers.set("github_copilot", ctrl);

  updateSnapshot("github_copilot", {
    status: "authorizing",
    deviceFlow: null,
    error: null,
  });

  try {
    const initResp = await adapters.fetchFn(GITHUB_DEVICE_CODE_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": GITHUB_COPILOT_CLIENT_HEADERS["User-Agent"],
      },
      body: JSON.stringify({
        client_id: GITHUB_COPILOT_CLIENT_ID,
        scope: "read:user",
      }),
      signal: ctrl.signal,
    });
    const initData = (await initResp.json().catch(() => ({}))) as {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      expires_in?: number;
      interval?: number;
      error?: string;
      error_description?: string;
    };
    if (!initResp.ok || !initData.device_code || !initData.user_code) {
      throw new Error(
        initData.error_description ||
          initData.error ||
          `无法获取 GitHub 设备授权码 (HTTP ${initResp.status})`,
      );
    }

    const verificationUri = initData.verification_uri || "https://github.com/login/device";
    const expiresAtMs = adapters.nowMs() + Math.max(60, initData.expires_in ?? 900) * 1000;
    let intervalSec = Math.max(2, initData.interval ?? 5);

    updateSnapshot("github_copilot", {
      status: "polling_device",
      deviceFlow: {
        userCode: initData.user_code,
        verificationUri,
        expiresAtMs,
      },
      error: null,
    });

    if (opts?.autoOpenBrowser !== false) {
      void adapters.openExternalUrl(verificationUri).catch(() => undefined);
    }

    let githubAccessToken = "";
    while (!ctrl.signal.aborted && adapters.nowMs() < expiresAtMs) {
      await adapters.sleepMs(intervalSec * 1000, ctrl.signal);
      if (ctrl.signal.aborted) break;

      const pollResp = await adapters.fetchFn(GITHUB_OAUTH_TOKEN_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": GITHUB_COPILOT_CLIENT_HEADERS["User-Agent"],
        },
        body: JSON.stringify({
          client_id: GITHUB_COPILOT_CLIENT_ID,
          device_code: initData.device_code,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        }),
        signal: ctrl.signal,
      });
      const pollData = (await pollResp.json().catch(() => ({}))) as {
        access_token?: string;
        error?: string;
        error_description?: string;
        interval?: number;
      };
      if (pollData.access_token) {
        githubAccessToken = pollData.access_token.trim();
        break;
      }
      if (pollData.error === "authorization_pending") {
        continue;
      }
      if (pollData.error === "slow_down") {
        intervalSec = typeof pollData.interval === "number" ? pollData.interval : intervalSec + 5;
        continue;
      }
      if (pollData.error === "expired_token") {
        throw new Error("设备授权码已过期，请重新获取");
      }
      if (pollData.error === "access_denied") {
        throw new Error("已拒绝 GitHub 授权");
      }
      if (pollData.error) {
        throw new Error(pollData.error_description || pollData.error);
      }
    }

    if (ctrl.signal.aborted) {
      return { ok: false, message: "已取消登录" };
    }
    if (!githubAccessToken) {
      throw new Error("等待 GitHub 授权超时，请重试");
    }

    updateSnapshot("github_copilot", {
      status: "exchanging",
      deviceFlow: null,
    });

    const handle = await fetchGitHubLoginHandle(githubAccessToken);
    const seedBundle: StoredOAuthTokenBundle = {
      providerId: "github_copilot",
      accessToken: githubAccessToken,
      accountLabel: handle ?? "GitHub 账号",
      planLabel: "Copilot",
      apiBaseUrl: DEFAULT_GITHUB_COPILOT_API_BASE,
      updatedAtMs: adapters.nowMs(),
    };

    const exchanged = await exchangeCopilotSessionToken(seedBundle);
    activeFlowControllers.delete("github_copilot");
    return {
      ok: true,
      message: `已连接 ${exchanged.planLabel ?? "Copilot"} · ${exchanged.accountLabel ?? "GitHub"}`,
    };
  } catch (err) {
    activeFlowControllers.delete("github_copilot");
    if (ctrl.signal.aborted) {
      return { ok: false, message: "已取消登录" };
    }
    const msg = err instanceof Error ? err.message : String(err);
    const existing = tokenStore.get("github_copilot");
    if (existing) {
      updateSnapshot("github_copilot", { ...snapshotFromBundle(existing), error: msg });
    } else {
      updateSnapshot("github_copilot", {
        status: "error",
        connected: false,
        deviceFlow: null,
        error: msg,
      });
    }
    return { ok: false, message: msg };
  }
}

/**
 * Resolves a fresh, ready-to-use Bearer token, endpoint base URL, and required integration headers
 * for an OAuth subscription provider. Automatically refreshes expiring tokens.
 */
export async function resolveOAuthRequestAuth(
  providerId: OAuthProviderId,
  opts?: { forceRefresh?: boolean },
): Promise<OAuthResolvedAuth> {
  await loadOAuthSessions();
  let bundle = tokenStore.get(providerId);
  if (!bundle) {
    throw new Error(
      providerId === "openai"
        ? "请先在 Agent 设置中登录 ChatGPT 订阅账号"
        : "请先在 Agent 设置中登录 GitHub Copilot 订阅账号",
    );
  }

  const now = adapters.nowMs();
  if (providerId === "openai") {
    const expiring =
      Boolean(opts?.forceRefresh) ||
      (typeof bundle.expiresAtMs === "number" && bundle.expiresAtMs - now < 120_000);
    if (expiring) {
      if (bundle.refreshToken) {
        bundle = await refreshOpenAiToken(bundle);
      } else if (opts?.forceRefresh) {
        const errMsg = "ChatGPT 订阅登录已失效且缺少刷新令牌，请重新登录";
        tokenStore.delete("openai");
        await adapters.keychainDelete(VAULT_KEYS.openai);
        updateSnapshot("openai", {
          status: "error",
          connected: false,
          accountLabel: undefined,
          planLabel: undefined,
          expiresAtMs: undefined,
          deviceFlow: null,
          error: errMsg,
        });
        throw new Error(errMsg);
      }
    }
    const extraHeaders: Record<string, string> = {
      originator: "codex_cli_rs",
      version: OPENAI_CODEX_CLIENT_VERSION,
      "User-Agent": `codex_cli_rs/${OPENAI_CODEX_CLIENT_VERSION}`,
    };
    if (bundle.accountId) {
      extraHeaders["chatgpt-account-id"] = bundle.accountId;
    }
    return {
      bearerToken: bundle.accessToken,
      baseUrl: bundle.apiBaseUrl || OPENAI_CODEX_RESPONSES_URL,
      extraHeaders,
      accountId: bundle.accountId,
    };
  }

  // GitHub Copilot: ensure fresh short-lived Copilot session token
  const sessionExpired =
    Boolean(opts?.forceRefresh) ||
    !bundle.sessionToken ||
    (typeof bundle.sessionExpiresAtMs === "number" && bundle.sessionExpiresAtMs - now < 120_000);
  if (sessionExpired) {
    bundle = await exchangeCopilotSessionToken(bundle);
  }
  return {
    bearerToken: bundle.sessionToken || bundle.accessToken,
    baseUrl: bundle.apiBaseUrl || DEFAULT_GITHUB_COPILOT_API_BASE,
    extraHeaders: { ...GITHUB_COPILOT_CLIENT_HEADERS },
  };
}
