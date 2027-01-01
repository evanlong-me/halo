/**
 * Standard MCP OAuth 2.1 Authorization (RFC 9728 Protected Resource Metadata +
 * RFC 8414 Authorization Server Metadata + RFC 7591 Dynamic Client Registration +
 * PKCE S256 loopback callback + Keychain-backed token storage & auto-refresh).
 */

import { openUrl } from "nsh";
import { L } from "../../../i18n";
import { haloFetch } from "../../../llm/auth/network";
import {
  Native,
  type OAuthLoopbackPollResult,
  type OAuthLoopbackStartResult,
  type OAuthPkcePair,
} from "../../../native";
import { sanitizeToolSegment } from "./schema";
import type { McpServerConfig } from "./types";

export interface McpOAuthChallenge {
  resourceMetadataUrl?: string;
  scope?: string;
  rawHeader?: string;
}

export interface McpOAuthMetadata {
  resource?: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scopesSupported?: string[];
}

export interface StoredMcpOAuthToken {
  serverId: string;
  url: string;
  clientId: string;
  clientSecret?: string;
  tokenEndpoint: string;
  issuer?: string;
  resource?: string;
  scope?: string;
  accessToken: string;
  refreshToken?: string;
  expiresAtMs?: number;
  updatedAtMs: number;
}

export interface McpOAuthAdapters {
  fetchFn: typeof fetch;
  openExternalUrl: (url: string) => Promise<void>;
  keychainGet: (account: string) => Promise<string | null>;
  keychainSet: (account: string, value: string) => Promise<void>;
  keychainDelete: (account: string) => Promise<void>;
  pkceGenerate: () => Promise<OAuthPkcePair>;
  loopbackStart: (args: {
    port?: number;
    path?: string;
    timeoutSecs?: number;
  }) => Promise<OAuthLoopbackStartResult>;
  loopbackPoll: (sessionId?: number) => Promise<OAuthLoopbackPollResult>;
  loopbackCancel: () => Promise<void>;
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

let mcpOAuthVaultIoEnabled = true;

function defaultAdapters(): McpOAuthAdapters {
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
      if (!mcpOAuthVaultIoEnabled) return null;
      try {
        return (await Native.securityKeychainGet(account)).value ?? null;
      } catch {
        return null;
      }
    },
    keychainSet: async (account, value) => {
      if (!mcpOAuthVaultIoEnabled) return;
      try {
        await Native.securityKeychainSet(account, value);
      } catch {
        // Ignore vault errors in headless test environments
      }
    },
    keychainDelete: async (account) => {
      if (!mcpOAuthVaultIoEnabled) return;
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
    nowMs: () => Date.now(),
    sleepMs: defaultSleep,
  };
}

let adapters: McpOAuthAdapters = defaultAdapters();
const tokenCache = new Map<string, StoredMcpOAuthToken | null>();
const inflightRefresh = new Map<string, Promise<StoredMcpOAuthToken | null>>();
const activeFlows = new Map<string, AbortController>();

export function mcpOAuthVaultKey(serverId: string): string {
  return `mcp.oauth.v1.${sanitizeToolSegment(serverId)}`;
}

export function setMcpOAuthVaultIoEnabledForTests(enabled: boolean): void {
  mcpOAuthVaultIoEnabled = enabled;
}

export function setMcpOAuthAdaptersForTest(patch: Partial<McpOAuthAdapters>): void {
  adapters = { ...adapters, ...patch };
}

export function resetMcpOAuthForTest(): void {
  for (const ctrl of activeFlows.values()) {
    ctrl.abort();
  }
  activeFlows.clear();
  tokenCache.clear();
  inflightRefresh.clear();
  adapters = defaultAdapters();
  mcpOAuthVaultIoEnabled = true;
}

/**
 * Parses an HTTP `WWW-Authenticate` header such as:
 * `Bearer realm="OAuth", resource_metadata="https://example.com/.well-known/oauth-protected-resource/mcp", scope="mcp:read mcp:write"`
 */
export function parseWwwAuthenticateHeader(
  raw: string | null | undefined,
): McpOAuthChallenge | undefined {
  const header = (raw ?? "").trim();
  if (!header) return undefined;

  const params: Record<string, string> = {};
  const pairRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^\s,]+))/g;
  let match: RegExpExecArray | null;
  while ((match = pairRe.exec(header)) !== null) {
    const key = match[1].toLowerCase();
    const val = (match[2] ?? match[3] ?? "").trim();
    if (val) params[key] = val;
  }

  return {
    ...(params.resource_metadata ? { resourceMetadataUrl: params.resource_metadata } : {}),
    ...(params.scope ? { scope: params.scope } : {}),
    rawHeader: header,
  };
}

function isHttpUrl(raw: string | undefined): raw is string {
  return Boolean(raw && /^https?:\/\/[^/\s]+/i.test(raw.trim()));
}

async function fetchJsonOk(
  url: string,
  signal?: AbortSignal,
): Promise<Record<string, unknown> | null> {
  try {
    const resp = await adapters.fetchFn(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal,
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function discoverMcpOAuthMetadata(
  serverUrl: string,
  challenge?: McpOAuthChallenge,
  signal?: AbortSignal,
): Promise<McpOAuthMetadata> {
  const target = new URL(serverUrl);
  const cleanPath = target.pathname === "/" ? "" : target.pathname.replace(/\/+$/, "");

  const prmCandidates: string[] = [];
  if (isHttpUrl(challenge?.resourceMetadataUrl)) {
    prmCandidates.push(challenge!.resourceMetadataUrl.trim());
  }
  if (cleanPath) {
    prmCandidates.push(`${target.origin}/.well-known/oauth-protected-resource${cleanPath}`);
  }
  prmCandidates.push(`${target.origin}/.well-known/oauth-protected-resource`);

  let resource: string | undefined;
  let authServerBase: string | undefined;
  let scopesSupported: string[] | undefined;

  for (const url of Array.from(new Set(prmCandidates))) {
    if (signal?.aborted) throw new Error(L("已取消授权", "Authorization cancelled"));
    const prm = await fetchJsonOk(url, signal);
    if (!prm) continue;
    if (typeof prm.resource === "string" && prm.resource.trim()) {
      resource = prm.resource.trim();
    }
    if (Array.isArray(prm.authorization_servers)) {
      const first = prm.authorization_servers.find((x): x is string => isHttpUrl(String(x)));
      if (first) authServerBase = first.trim();
    }
    if (Array.isArray(prm.scopes_supported)) {
      scopesSupported = prm.scopes_supported.map(String).filter(Boolean);
    }
    if (authServerBase || resource) break;
  }

  const authUrl = new URL(authServerBase || target.origin);
  const authPath = authUrl.pathname === "/" ? "" : authUrl.pathname.replace(/\/+$/, "");
  const asCandidates: string[] = [];
  if (authPath) {
    asCandidates.push(`${authUrl.origin}/.well-known/oauth-authorization-server${authPath}`);
    asCandidates.push(`${authUrl.origin}/.well-known/openid-configuration${authPath}`);
  }
  asCandidates.push(`${authUrl.origin}/.well-known/oauth-authorization-server`);
  asCandidates.push(`${authUrl.origin}/.well-known/openid-configuration`);

  for (const url of Array.from(new Set(asCandidates))) {
    if (signal?.aborted) throw new Error(L("已取消授权", "Authorization cancelled"));
    const asMeta = await fetchJsonOk(url, signal);
    if (!asMeta) continue;
    const authorizationEndpoint =
      typeof asMeta.authorization_endpoint === "string" ? asMeta.authorization_endpoint.trim() : "";
    const tokenEndpoint =
      typeof asMeta.token_endpoint === "string" ? asMeta.token_endpoint.trim() : "";
    if (!isHttpUrl(authorizationEndpoint) || !isHttpUrl(tokenEndpoint)) continue;

    const registrationEndpoint =
      typeof asMeta.registration_endpoint === "string" && isHttpUrl(asMeta.registration_endpoint)
        ? asMeta.registration_endpoint.trim()
        : undefined;
    const asScopes = Array.isArray(asMeta.scopes_supported)
      ? asMeta.scopes_supported.map(String).filter(Boolean)
      : undefined;

    return {
      resource: resource || serverUrl,
      issuer:
        typeof asMeta.issuer === "string" && asMeta.issuer.trim()
          ? asMeta.issuer.trim()
          : authUrl.origin,
      authorizationEndpoint,
      tokenEndpoint,
      registrationEndpoint,
      scopesSupported: asScopes ?? scopesSupported,
    };
  }

  throw new Error(
    L(
      "该 MCP 服务未提供 OAuth 元数据，请点击「编辑」手动配置访问令牌或请求头",
      "This MCP server does not expose OAuth metadata. Click Edit to configure a token or headers manually.",
    ),
  );
}

export async function loadMcpOAuthToken(serverId: string): Promise<StoredMcpOAuthToken | null> {
  const key = sanitizeToolSegment(serverId);
  if (tokenCache.has(key)) {
    return tokenCache.get(key) ?? null;
  }
  const raw = await adapters.keychainGet(mcpOAuthVaultKey(key));
  if (!raw) {
    tokenCache.set(key, null);
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredMcpOAuthToken>;
    if (
      parsed &&
      typeof parsed.accessToken === "string" &&
      parsed.accessToken.trim() &&
      typeof parsed.tokenEndpoint === "string" &&
      typeof parsed.clientId === "string"
    ) {
      const bundle: StoredMcpOAuthToken = {
        serverId: key,
        url: typeof parsed.url === "string" ? parsed.url : "",
        clientId: parsed.clientId,
        clientSecret: typeof parsed.clientSecret === "string" ? parsed.clientSecret : undefined,
        tokenEndpoint: parsed.tokenEndpoint,
        issuer: typeof parsed.issuer === "string" ? parsed.issuer : undefined,
        resource: typeof parsed.resource === "string" ? parsed.resource : undefined,
        scope: typeof parsed.scope === "string" ? parsed.scope : undefined,
        accessToken: parsed.accessToken.trim(),
        refreshToken:
          typeof parsed.refreshToken === "string" && parsed.refreshToken.trim()
            ? parsed.refreshToken.trim()
            : undefined,
        expiresAtMs: typeof parsed.expiresAtMs === "number" ? parsed.expiresAtMs : undefined,
        updatedAtMs:
          typeof parsed.updatedAtMs === "number" ? parsed.updatedAtMs : adapters.nowMs(),
      };
      tokenCache.set(key, bundle);
      return bundle;
    }
  } catch {
    // Ignore malformed vault record
  }
  tokenCache.set(key, null);
  return null;
}

export function hasMcpOAuthToken(serverId: string): boolean {
  const key = sanitizeToolSegment(serverId);
  return Boolean(tokenCache.get(key)?.accessToken);
}

export async function saveMcpOAuthToken(bundle: StoredMcpOAuthToken): Promise<void> {
  const key = sanitizeToolSegment(bundle.serverId);
  const normalized: StoredMcpOAuthToken = { ...bundle, serverId: key };
  tokenCache.set(key, normalized);
  await adapters.keychainSet(mcpOAuthVaultKey(key), JSON.stringify(normalized));
}

export async function clearMcpOAuthToken(serverId: string): Promise<void> {
  const key = sanitizeToolSegment(serverId);
  tokenCache.set(key, null);
  inflightRefresh.delete(key);
  await adapters.keychainDelete(mcpOAuthVaultKey(key));
}

async function refreshMcpOAuthBundle(
  bundle: StoredMcpOAuthToken,
): Promise<StoredMcpOAuthToken | null> {
  const key = sanitizeToolSegment(bundle.serverId);
  if (!bundle.refreshToken) return null;
  const inflight = inflightRefresh.get(key);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const form = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: bundle.refreshToken!,
        client_id: bundle.clientId,
      });
      if (bundle.clientSecret) {
        form.set("client_secret", bundle.clientSecret);
      }
      if (bundle.resource) {
        form.set("resource", bundle.resource);
      }
      const resp = await adapters.fetchFn(bundle.tokenEndpoint, {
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
        expires_in?: number;
        scope?: string;
        error?: string;
      };
      if (!resp.ok || !data.access_token) {
        const errCode = (data.error ?? "").toLowerCase();
        if (
          resp.status === 401 ||
          errCode === "invalid_grant" ||
          errCode === "invalid_token" ||
          errCode === "refresh_token_reused"
        ) {
          await clearMcpOAuthToken(key);
        }
        return null;
      }
      const now = adapters.nowMs();
      const next: StoredMcpOAuthToken = {
        ...bundle,
        accessToken: data.access_token.trim(),
        refreshToken: data.refresh_token?.trim() || bundle.refreshToken,
        scope: data.scope?.trim() || bundle.scope,
        expiresAtMs:
          typeof data.expires_in === "number" && data.expires_in > 0
            ? now + Math.trunc(data.expires_in * 1000)
            : bundle.expiresAtMs,
        updatedAtMs: now,
      };
      await saveMcpOAuthToken(next);
      return next;
    } catch {
      return null;
    }
  })();

  inflightRefresh.set(key, task);
  try {
    return await task;
  } finally {
    if (inflightRefresh.get(key) === task) {
      inflightRefresh.delete(key);
    }
  }
}

export async function getValidMcpOAuthAccessToken(
  serverId: string,
  opts?: { forceRefresh?: boolean },
): Promise<string | null> {
  const bundle = await loadMcpOAuthToken(serverId);
  if (!bundle) return null;
  const now = adapters.nowMs();
  const isExpiring =
    typeof bundle.expiresAtMs === "number" && bundle.expiresAtMs - now < 60_000;

  if (!opts?.forceRefresh && !isExpiring) {
    return bundle.accessToken;
  }

  if (bundle.refreshToken) {
    const refreshed = await refreshMcpOAuthBundle(bundle);
    if (refreshed) return refreshed.accessToken;
  }

  return null;
}

export function cancelMcpOAuthFlow(serverId: string): void {
  const key = sanitizeToolSegment(serverId);
  const ctrl = activeFlows.get(key);
  if (ctrl) {
    ctrl.abort();
    activeFlows.delete(key);
    void adapters.loopbackCancel();
  }
}

function buildScopeString(
  challengeScope?: string,
  supportedScopes?: string[],
): string | undefined {
  const parts = new Set<string>();
  for (const s of (challengeScope ?? "").split(/\s+/)) {
    if (s.trim()) parts.add(s.trim());
  }
  if (parts.size === 0 && supportedScopes) {
    for (const s of supportedScopes) {
      if (s.trim()) parts.add(s.trim());
    }
  }
  if (supportedScopes?.includes("offline_access")) {
    parts.add("offline_access");
  }
  return parts.size > 0 ? Array.from(parts).join(" ") : undefined;
}

export async function authorizeMcpServer(
  server: McpServerConfig,
  initialChallenge?: McpOAuthChallenge,
): Promise<{ ok: boolean; message: string }> {
  const serverUrl = (server.url ?? "").trim();
  if (!isHttpUrl(serverUrl)) {
    return { ok: false, message: L("MCP HTTP 地址无效", "Invalid MCP HTTP URL") };
  }

  const key = sanitizeToolSegment(server.id);
  cancelMcpOAuthFlow(key);
  const ctrl = new AbortController();
  activeFlows.set(key, ctrl);

  try {
    let challenge = initialChallenge;
    if (!challenge) {
      try {
        const probe = await adapters.fetchFn(serverUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              clientInfo: { name: "Halo", version: "0.1.0" },
            },
          }),
          signal: ctrl.signal,
        });
        if (probe.status === 401 || probe.status === 403) {
          challenge = parseWwwAuthenticateHeader(probe.headers.get("www-authenticate"));
        }
      } catch {
        // Proceed with well-known discovery directly
      }
    }

    const meta = await discoverMcpOAuthMetadata(serverUrl, challenge, ctrl.signal);
    if (!meta.registrationEndpoint) {
      throw new Error(
        L(
          "该服务不支持动态 OAuth 注册，请点击「编辑」手动填写访问令牌",
          "This server does not support dynamic OAuth registration. Click Edit to enter an access token manually.",
        ),
      );
    }

    const pkce = await adapters.pkceGenerate();
    const started = await adapters.loopbackStart({
      port: 0,
      path: "/mcp/oauth/callback",
      timeoutSecs: 300,
    });
    if (!started.ok) {
      throw new Error(
        started.error || L("无法启动本地 OAuth 回调服务", "Unable to start local OAuth callback server"),
      );
    }

    const regResp = await adapters.fetchFn(meta.registrationEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        client_name: "Halo Desktop",
        redirect_uris: [started.redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
      signal: ctrl.signal,
    });
    const regData = (await regResp.json().catch(() => ({}))) as {
      client_id?: string;
      client_secret?: string;
      error?: string;
      error_description?: string;
    };
    if (!regResp.ok || !regData.client_id) {
      throw new Error(
        regData.error_description ||
          regData.error ||
          L(
            `OAuth 客户端注册失败 (HTTP ${regResp.status})`,
            `OAuth client registration failed (HTTP ${regResp.status})`,
          ),
      );
    }

    const scope = buildScopeString(challenge?.scope, meta.scopesSupported);
    const authParams = new URLSearchParams({
      response_type: "code",
      client_id: regData.client_id,
      redirect_uri: started.redirectUri,
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
      state: pkce.state,
      resource: meta.resource || serverUrl,
    });
    if (scope) {
      authParams.set("scope", scope);
    }

    const authorizeUrl = `${meta.authorizationEndpoint}${meta.authorizationEndpoint.includes("?") ? "&" : "?"}${authParams.toString()}`;
    await adapters.openExternalUrl(authorizeUrl);

    let authCode = "";
    while (!ctrl.signal.aborted) {
      const polled = await adapters.loopbackPoll(started.sessionId);
      if (polled.status === "done" && polled.code) {
        if (polled.state && polled.state !== pkce.state) {
          throw new Error(
            L(
              "OAuth 状态校验失败（state 不匹配），请重试",
              "OAuth state verification failed (state mismatch). Please try again.",
            ),
          );
        }
        authCode = polled.code;
        break;
      }
      if (polled.status === "cancelled" || polled.status === "idle") {
        return { ok: false, message: L("已取消授权", "Authorization cancelled") };
      }
      if (polled.status === "error") {
        throw new Error(
          polled.errorDescription || polled.error || L("OAuth 授权失败", "OAuth authorization failed"),
        );
      }
      await adapters.sleepMs(250, ctrl.signal);
    }

    if (ctrl.signal.aborted || !authCode) {
      return { ok: false, message: L("已取消授权", "Authorization cancelled") };
    }

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code: authCode,
      redirect_uri: started.redirectUri,
      client_id: regData.client_id,
      code_verifier: pkce.verifier,
      resource: meta.resource || serverUrl,
    });
    if (regData.client_secret) {
      form.set("client_secret", regData.client_secret);
    }
    const tokenResp = await adapters.fetchFn(meta.tokenEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
      signal: ctrl.signal,
    });
    const tokenData = (await tokenResp.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(
        tokenData.error_description ||
          tokenData.error ||
          L(`令牌交换失败 (HTTP ${tokenResp.status})`, `Token exchange failed (HTTP ${tokenResp.status})`),
      );
    }

    const now = adapters.nowMs();
    await saveMcpOAuthToken({
      serverId: key,
      url: serverUrl,
      clientId: regData.client_id,
      clientSecret: regData.client_secret,
      tokenEndpoint: meta.tokenEndpoint,
      issuer: meta.issuer,
      resource: meta.resource || serverUrl,
      scope: tokenData.scope?.trim() || scope,
      accessToken: tokenData.access_token.trim(),
      refreshToken: tokenData.refresh_token?.trim() || undefined,
      expiresAtMs:
        typeof tokenData.expires_in === "number" && tokenData.expires_in > 0
          ? now + Math.trunc(tokenData.expires_in * 1000)
          : undefined,
      updatedAtMs: now,
    });

    activeFlows.delete(key);
    return { ok: true, message: L("授权成功", "Authorization succeeded") };
  } catch (err) {
    activeFlows.delete(key);
    void adapters.loopbackCancel();
    if (ctrl.signal.aborted) {
      return { ok: false, message: L("已取消授权", "Authorization cancelled") };
    }
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
