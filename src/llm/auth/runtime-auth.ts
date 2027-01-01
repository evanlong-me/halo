/**
 * Unified Runtime Target & OAuth 401 Retry resolver shared across:
 *  - Main chat/tool client (`src/llm/client.ts`)
 *  - Live model catalog sync (`fetchProviderModels`)
 *  - Cloud Decision Model adapters (`src/llm/decision-adapters.ts`)
 *
 * Eliminates duplicated OAuth refresh, plan-header merging, and provider-specific protocol
 * headers (GitHub Copilot Vision / Initiator, OpenCode session/request tracking) so adding or
 * updating a provider subscription requires editing ONE declarative place.
 */

import { resolveOAuthRequestAuth, type OAuthProviderId } from "./oauth";
import {
  resolveHeaderProfile,
  type ProtocolHeaderProfile,
  type ProtocolKind,
  type ProviderPreset,
} from "../providers/registry";
import {
  isLocalModelEndpoint,
  isProviderUsingOAuth,
  resolveEffectiveBaseUrl,
  resolveEffectivePlanHeaders,
  resolveEffectiveProtocol,
  type ProviderCredentials,
} from "../providers";

const OPENCODE_SESSION_ID = `ses_halo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
let opencodeRequestSeq = 0;

export interface ResolvedRuntimeTarget {
  providerId: string;
  effectiveProtocol: ProtocolKind;
  useOAuth: boolean;
  isLocal: boolean;
  baseUrl: string;
  apiKey: string;
  headers: Record<string, string>;
  planId?: string;
}

/**
 * Injects provider-specific protocol headers declared via `preset.headerProfile`
 * (e.g. `Copilot-Vision-Request` on image turns, `x-opencode-*` session headers).
 */
export function applyProviderProtocolHeaders(
  profile: ProtocolHeaderProfile | undefined,
  headers: Record<string, string>,
  opts?: { hasImages?: boolean; isContinuation?: boolean; requestPrefix?: string },
): void {
  if (profile === "github_copilot") {
    if (opts?.hasImages) {
      headers["Copilot-Vision-Request"] = "true";
    }
    if (!headers["X-Initiator"]) {
      headers["X-Initiator"] = opts?.isContinuation ? "agent" : "user";
    }
    return;
  }
  if (profile === "opencode") {
    const prefix = opts?.requestPrefix ?? "req_halo";
    headers["x-opencode-session"] = headers["x-opencode-session"] || OPENCODE_SESSION_ID;
    headers["x-opencode-request"] =
      headers["x-opencode-request"] ||
      `${prefix}_${Date.now().toString(36)}_${++opencodeRequestSeq}`;
    headers["x-opencode-client"] = headers["x-opencode-client"] || "cli";
  }
}

export function isAuthFailureError(err: unknown): boolean {
  const rawMsg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  return (
    rawMsg.includes("401") ||
    rawMsg.includes("unauthorized") ||
    rawMsg.includes("token expired") ||
    rawMsg.includes("invalid_token") ||
    rawMsg.includes("sign-in expired") ||
    rawMsg.includes("invalid credentials") ||
    rawMsg.includes("credentials expired") ||
    rawMsg.includes("凭据无效") ||
    rawMsg.includes("登录已过期") ||
    rawMsg.includes("登录已失效")
  );
}

/**
 * Resolves the active endpoint URL, bearer/API token, effective wire protocol, and combined
 * plan + OAuth + protocol headers for a single outbound request.
 */
export async function resolveRuntimeTarget(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  opts?: {
    model?: string;
    forceRefreshOAuth?: boolean;
    hasImages?: boolean;
    isContinuation?: boolean;
    requestPrefix?: string;
  },
): Promise<ResolvedRuntimeTarget> {
  const effectiveProtocol = resolveEffectiveProtocol(preset, creds);
  const useOAuth = isProviderUsingOAuth(preset, creds);
  let baseUrl = resolveEffectiveBaseUrl(preset, creds);
  let apiKey = creds.apiKey.trim();
  let headers: Record<string, string> = resolveEffectivePlanHeaders(preset, creds);

  if (useOAuth) {
    const oauth = await resolveOAuthRequestAuth(preset.id as OAuthProviderId, {
      forceRefresh: Boolean(opts?.forceRefreshOAuth),
    });
    baseUrl = oauth.baseUrl.trim().replace(/\/+$/, "");
    apiKey = oauth.bearerToken;
    headers = { ...headers, ...oauth.extraHeaders };
  }

  applyProviderProtocolHeaders(resolveHeaderProfile(preset), headers, {
    hasImages: opts?.hasImages,
    isContinuation: opts?.isContinuation,
    requestPrefix: opts?.requestPrefix,
  });

  const isLocal =
    !useOAuth &&
    isLocalModelEndpoint({
      baseUrl,
      defaultBaseUrl: preset.defaultBaseUrl,
      providerId: preset.id,
      model: opts?.model ?? creds.model,
    });

  return {
    providerId: preset.id,
    effectiveProtocol,
    useOAuth,
    isLocal,
    baseUrl,
    apiKey,
    headers,
    planId: creds.planId,
  };
}

/**
 * Runs an outbound request executor against a resolved runtime target and automatically performs
 * ONE forced OAuth token refresh + retry on HTTP 401 / token-expired failures.
 */
export async function withOAuth401Retry<T>(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  opts: {
    model?: string;
    hasImages?: boolean;
    isContinuation?: boolean;
    requestPrefix?: string;
    signal?: AbortSignal;
  },
  executor: (target: ResolvedRuntimeTarget) => Promise<T>,
): Promise<T> {
  const firstTarget = await resolveRuntimeTarget(preset, creds, {
    ...opts,
    forceRefreshOAuth: false,
  });
  try {
    return await executor(firstTarget);
  } catch (err) {
    if (firstTarget.useOAuth && isAuthFailureError(err) && !opts.signal?.aborted) {
      const refreshedTarget = await resolveRuntimeTarget(preset, creds, {
        ...opts,
        forceRefreshOAuth: true,
      });
      return executor(refreshedTarget);
    }
    throw err;
  }
}
