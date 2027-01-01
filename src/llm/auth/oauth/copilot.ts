import { L } from "../../../i18n";
import {
  DEFAULT_GITHUB_COPILOT_API_BASE,
  GITHUB_COPILOT_CLIENT_HEADERS,
  GITHUB_COPILOT_CLIENT_ID,
  GITHUB_COPILOT_TOKEN_URL,
  GITHUB_DEVICE_CODE_URL,
  GITHUB_OAUTH_TOKEN_URL,
  GITHUB_USER_URL,
  VAULT_KEYS,
  type StoredOAuthTokenBundle,
} from "./types";
import {
  activeFlowControllers,
  cancelOAuthLogin,
  inflightRefresh,
  snapshotFromBundle,
  adapters,
  persistBundle,
  tokenStore,
  updateSnapshot,
} from "./storage";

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
          ? L("GitHub Copilot 登录已失效，请重新登录", "GitHub Copilot sign-in expired. Please sign in again.")
          : data.error_details?.message ||
            data.message ||
            (resp.status === 403
              ? L(
                  "当前 GitHub 账号尚未开通 Copilot 订阅",
                  "This GitHub account does not have an active Copilot subscription",
                )
              : L(
                  `Copilot 会话令牌获取失败 (HTTP ${resp.status})`,
                  `Failed to fetch Copilot session token (HTTP ${resp.status})`,
                ));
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
          L(
            `无法获取 GitHub 设备授权码 (HTTP ${initResp.status})`,
            `Unable to obtain GitHub device code (HTTP ${initResp.status})`,
          ),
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
        throw new Error(L("设备授权码已过期，请重新获取", "Device code expired. Please request a new code."));
      }
      if (pollData.error === "access_denied") {
        throw new Error(L("已拒绝 GitHub 授权", "GitHub authorization denied"));
      }
      if (pollData.error) {
        throw new Error(pollData.error_description || pollData.error);
      }
    }

    if (ctrl.signal.aborted) {
      return { ok: false, message: L("已取消登录", "Sign-in cancelled") };
    }
    if (!githubAccessToken) {
      throw new Error(L("等待 GitHub 授权超时，请重试", "Timed out waiting for GitHub authorization. Please retry."));
    }

    updateSnapshot("github_copilot", {
      status: "exchanging",
      deviceFlow: null,
    });

    const handle = await fetchGitHubLoginHandle(githubAccessToken);
    const seedBundle: StoredOAuthTokenBundle = {
      providerId: "github_copilot",
      accessToken: githubAccessToken,
      accountLabel: handle ?? L("GitHub 账号", "GitHub Account"),
      planLabel: "Copilot",
      apiBaseUrl: DEFAULT_GITHUB_COPILOT_API_BASE,
      updatedAtMs: adapters.nowMs(),
    };

    const exchanged = await exchangeCopilotSessionToken(seedBundle);
    activeFlowControllers.delete("github_copilot");
    return {
      ok: true,
      message: L(
        `已连接 ${exchanged.planLabel ?? "Copilot"} · ${exchanged.accountLabel ?? "GitHub"}`,
        `Connected ${exchanged.planLabel ?? "Copilot"} · ${exchanged.accountLabel ?? "GitHub"}`,
      ),
    };
  } catch (err) {
    activeFlowControllers.delete("github_copilot");
    if (ctrl.signal.aborted) {
      return { ok: false, message: L("已取消登录", "Sign-in cancelled") };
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

export { exchangeCopilotSessionToken };
