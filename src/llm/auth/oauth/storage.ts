import { openUrl, signal } from "nsh";
import { Native } from "../../../native";
import { haloFetch } from "../network";
import {
  VAULT_KEYS,
  type OAuthAdapters,
  type OAuthProviderId,
  type OAuthSessionSnapshot,
  type ParsedOpenAiJwtClaims,
  type StoredOAuthTokenBundle,
} from "./types";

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


export {
  adapters,
  tokenStore,
  inflightRefresh,
  activeFlowControllers,
  updateSnapshot,
  snapshotFromBundle,
  persistBundle,
  formatPlanLabel,
  decodeBase64UrlToUtf8,
};
