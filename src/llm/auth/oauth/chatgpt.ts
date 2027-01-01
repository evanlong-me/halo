import { L } from "../../../i18n";
import {
  OPENAI_OAUTH_AUTHORIZE_URL,
  OPENAI_OAUTH_CALLBACK_PATH,
  OPENAI_OAUTH_CLIENT_ID,
  OPENAI_OAUTH_LOOPBACK_PORT,
  OPENAI_CODEX_RESPONSES_URL,
  OPENAI_OAUTH_TOKEN_URL,
  VAULT_KEYS,
  type StoredOAuthTokenBundle,
} from "./types";
import {
  activeFlowControllers,
  cancelOAuthLogin,
  inflightRefresh,
  maskAccountEmail,
  snapshotFromBundle,
  adapters,
  codexLocalAuthAvailable,
  parseOpenAiJwtClaims,
  persistBundle,
  tokenStore,
  updateSnapshot,
} from "./storage";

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
    maskAccountEmail(email) ?? params.previous?.accountLabel ?? L("ChatGPT 账号", "ChatGPT Account");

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
      throw new Error(
        started.error ||
          L("无法启动本地 OAuth 回调端口 1455", "Unable to start local OAuth callback port 1455"),
      );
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
        return { ok: false, message: L("已取消登录", "Sign-in cancelled") };
      }
      if (polled.status === "error") {
        throw new Error(
          polled.errorDescription || polled.error || L("ChatGPT 授权失败", "ChatGPT authorization failed"),
        );
      }
      await adapters.sleepMs(250, ctrl.signal);
    }

    if (ctrl.signal.aborted || !authCode) {
      return { ok: false, message: L("已取消登录", "Sign-in cancelled") };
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
        data.error_description ||
          data.error ||
          L(`令牌交换失败 (HTTP ${resp.status})`, `Token exchange failed (HTTP ${resp.status})`),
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
      message: L(
        `已连接 ${bundle.planLabel ? `${bundle.planLabel} · ` : ""}${bundle.accountLabel ?? "ChatGPT"}`,
        `Connected ${bundle.planLabel ? `${bundle.planLabel} · ` : ""}${bundle.accountLabel ?? "ChatGPT"}`,
      ),
    };
  } catch (err) {
    activeFlowControllers.delete("openai");
    void adapters.loopbackCancel();
    if (ctrl.signal.aborted) {
      return { ok: false, message: L("已取消登录", "Sign-in cancelled") };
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
      return { ok: false, message: L("未检测到本机 ~/.codex/auth.json", "Local ~/.codex/auth.json not found") };
    }
    if (res.error) {
      return { ok: false, message: res.error };
    }
    if (!res.accessToken && !res.refreshToken) {
      return {
        ok: false,
        message: L(
          "本机 Codex 登录文件不包含有效令牌",
          "Local Codex auth file does not contain valid tokens",
        ),
      };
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
        message: L(
          `已导入 ${refreshed.planLabel ? `${refreshed.planLabel} · ` : ""}${refreshed.accountLabel ?? "ChatGPT"}`,
          `Imported ${refreshed.planLabel ? `${refreshed.planLabel} · ` : ""}${refreshed.accountLabel ?? "ChatGPT"}`,
        ),
      };
    }

    await persistBundle(initial);
    return {
      ok: true,
      message: L(
        `已导入 ${initial.planLabel ? `${initial.planLabel} · ` : ""}${initial.accountLabel ?? "ChatGPT"}`,
        `Imported ${initial.planLabel ? `${initial.planLabel} · ` : ""}${initial.accountLabel ?? "ChatGPT"}`,
      ),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: msg };
  }
}

async function refreshOpenAiToken(bundle: StoredOAuthTokenBundle): Promise<StoredOAuthTokenBundle> {
  if (!bundle.refreshToken) {
    throw new Error(L("ChatGPT 登录已过期，请重新登录", "ChatGPT sign-in expired. Please sign in again."));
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
        ? L("ChatGPT 订阅登录已失效，请重新登录", "ChatGPT sign-in expired. Please sign in again.")
        : data.error_description ||
          data.error ||
          L(
            `ChatGPT 令牌刷新失败 (HTTP ${resp.status})，请重新登录`,
            `ChatGPT token refresh failed (HTTP ${resp.status}). Please sign in again.`,
          );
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


export { refreshOpenAiToken };
