import { L } from "../../../i18n";
import {
  DEFAULT_GITHUB_COPILOT_API_BASE,
  GITHUB_COPILOT_CLIENT_HEADERS,
  OPENAI_CODEX_CLIENT_VERSION,
  OPENAI_CODEX_RESPONSES_URL,
  VAULT_KEYS,
  type OAuthProviderId,
  type OAuthResolvedAuth,
} from "./types";
import {
  adapters,
  cancelOAuthLogin,
  inflightRefresh,
  loadOAuthSessions,
  tokenStore,
  updateSnapshot,
} from "./storage";
import { refreshOpenAiToken } from "./chatgpt";
import { exchangeCopilotSessionToken } from "./copilot";

export * from "./types";
export {
  codexLocalAuthAvailable,
  oauthSessions,
  setOAuthVaultIoEnabledForTests,
  setOAuthAdaptersForTest,
  resetOAuthAdaptersForTest,
  maskAccountEmail,
  parseOpenAiJwtClaims,
  isOAuthProviderConnected,
  getOAuthSession,
  isOAuthFlowActive,
  probeCodexLocalAuth,
  loadOAuthSessions,
  cancelOAuthLogin,
  cancelAllOAuthFlows,
} from "./storage";
export { startOpenAiOAuthLogin, importCodexLocalAuth } from "./chatgpt";
export { startGitHubCopilotDeviceLogin } from "./copilot";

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


export async function resolveOAuthRequestAuth(
  providerId: OAuthProviderId,
  opts?: { forceRefresh?: boolean },
): Promise<OAuthResolvedAuth> {
  await loadOAuthSessions();
  let bundle = tokenStore.get(providerId);
  if (!bundle) {
    throw new Error(
      providerId === "openai"
        ? L(
            "请先在 Agent 设置中登录 ChatGPT 订阅账号",
            "Please sign in to your ChatGPT subscription in Agent Settings first",
          )
        : L(
            "请先在 Agent 设置中登录 GitHub Copilot 订阅账号",
            "Please sign in to your GitHub Copilot subscription in Agent Settings first",
          ),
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
        const errMsg = L(
          "ChatGPT 订阅登录已失效且缺少刷新令牌，请重新登录",
          "ChatGPT sign-in expired and no refresh token is available. Please sign in again.",
        );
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
