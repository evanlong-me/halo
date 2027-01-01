import { L } from "../../i18n";

export const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

const NON_RETRYABLE_QUOTA_RE =
  /(?:monthly spending cap|spend cap|insufficient[_\s-]?quota|exceeded your current quota|billing[_\s-]?hard[_\s-]?limit|credit balance is too low|out of credits|account is not active|payment required)/i;

const HTML_RESPONSE_RE = /^\s*<(?:!doctype\s+html|html|head|body)\b/i;

/**
 * Identifies HTTP 429/402/403 errors caused by hard billing/spending-cap/quota exhaustion
 * where transient retries only waste 10-15s and hit the same cap again.
 */
export function isNonRetryableQuotaError(
  status: number,
  data: Record<string, unknown>,
  rawText = "",
): boolean {
  if (status !== 429 && status !== 402 && status !== 403) return false;
  const rawErr = data.error;
  const errObj =
    rawErr && typeof rawErr === "object" && !Array.isArray(rawErr)
      ? (rawErr as Record<string, unknown>)
      : undefined;
  const combined = [
    typeof rawErr === "string" ? rawErr : "",
    typeof errObj?.message === "string" ? errObj.message : "",
    typeof errObj?.type === "string" ? errObj.type : "",
    typeof errObj?.code === "string" ? errObj.code : "",
    typeof data.message === "string" ? data.message : "",
    rawText.slice(0, 400),
  ].join(" ");
  return NON_RETRYABLE_QUOTA_RE.test(combined);
}

export function extractApiErrorMessage(data: Record<string, unknown>, status: number): string {
  const rawErr = data.error;
  const errStr = typeof rawErr === "string" && rawErr.trim() ? rawErr.trim() : "";
  const errObj =
    rawErr && typeof rawErr === "object" && !Array.isArray(rawErr)
      ? (rawErr as Record<string, unknown>)
      : undefined;
  const detail = typeof data.detail === "string" && data.detail.trim() ? data.detail.trim() : "";
  const msg =
    (typeof errObj?.message === "string" && errObj.message.trim()) ||
    errStr ||
    (typeof data.message === "string" && data.message.trim()) ||
    detail ||
    (typeof errObj?.code === "string" && errObj.code.trim()) ||
    "";
  if (msg && HTML_RESPONSE_RE.test(msg)) {
    return L(
      `HTTP ${status} (上游返回 HTML 错误页，可能是网关/代理拦截或服务暂不可用)`,
      `HTTP ${status} (upstream returned an HTML error page — gateway/proxy issue or service unavailable)`,
    );
  }
  return msg || `HTTP ${status}`;
}

export function hasEmbeddedApiError(data: Record<string, unknown>): boolean {
  if (typeof data.error === "string" && data.error.trim().length > 0) return true;
  if (data.error && typeof data.error === "object" && !Array.isArray(data.error)) {
    return Object.keys(data.error as Record<string, unknown>).length > 0;
  }
  return false;
}

/** Translates raw model/network/API errors into concise, user-friendly Chinese messages. */
export function formatFriendlyError(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err ?? "")).trim();
  const lower = raw.toLowerCase();
  if (!raw) return L("请求未能完成，请稍后重试。", "Request failed — please try again.");
  if (lower.includes("accessibility permission")) {
    return L(
      "请先在系统权限中开启「辅助功能」。",
      "Please grant Accessibility permission first.",
    );
  }
  if (
    lower.includes("api key not valid") ||
    lower.includes("invalid api key") ||
    lower.includes("incorrect api key") ||
    lower.includes("authentication_error") ||
    lower.includes("http 401") ||
    lower.includes("unauthorized") ||
    lower.includes("invalid_token")
  ) {
    return L(
      "API 密钥或订阅登录已过期，请在 Agent 设置中检查或重新登录。",
      "API key or sign-in session expired — check or sign in again in Agent Settings.",
    );
  }
  if (
    lower.includes("not supported when using codex") ||
    (lower.includes("not supported") && lower.includes("chatgpt account")) ||
    (lower.includes("model") && lower.includes("not supported") && lower.includes("subscription"))
  ) {
    return L(
      "当前所选模型不被该订阅支持，请在 Agent 设置中刷新并切换可用模型。",
      "Selected model is not supported by this subscription — refresh and choose another model.",
    );
  }
  if (
    lower.includes("http 403") ||
    lower.includes("permission_denied") ||
    lower.includes("forbidden")
  ) {
    return L(
      "当前账号无权访问该模型或接口，请检查密钥与模型设置。",
      "Your account lacks permission for this model or endpoint — check your key and model settings.",
    );
  }
  if (
    lower.includes("http 404") ||
    lower.includes("model_not_found") ||
    (lower.includes("not found") && lower.includes("model"))
  ) {
    return L(
      "未找到所选模型，请在 Agent 设置中更换模型名称。",
      "Model not found — update the model name in Agent Settings.",
    );
  }
  if (
    lower.includes("http 429") ||
    lower.includes("rate limit") ||
    lower.includes("quota") ||
    lower.includes("resource_exhausted") ||
    lower.includes("too many requests")
  ) {
    return L(
      "请求过于频繁或额度不足，请稍后再试。",
      "Rate limit or quota reached — please try again later.",
    );
  }
  if (
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("超时")
  ) {
    return L(
      "模型响应超时，请检查网络或稍后重试。",
      "Model request timed out — check your network and retry.",
    );
  }
  if (
    lower.includes("tls") ||
    lower.includes("ssl") ||
    lower.includes("certificate") ||
    lower.includes("secure connection")
  ) {
    return L(
      "安全连接（TLS）失败，请检查网络或代理设置后重试。",
      "Secure connection (TLS) failed — check your network or proxy settings.",
    );
  }
  if (
    lower.includes("network request failed") ||
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("econnrefused") ||
    lower.includes("econnreset") ||
    lower.includes("enotfound") ||
    lower.includes("connection refused") ||
    lower.includes("socket") ||
    lower.includes("dns")
  ) {
    return L(
      "网络连接失败，请检查网络或代理设置。",
      "Network connection failed — check your network or proxy settings.",
    );
  }
  if (
    lower.includes("http 500") ||
    lower.includes("http 502") ||
    lower.includes("http 503") ||
    lower.includes("http 504") ||
    lower.includes("overloaded")
  ) {
    return L(
      "模型服务暂时繁忙，请稍后重试。",
      "Model service is temporarily overloaded — please try again shortly.",
    );
  }
  return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;
}

export function formatFriendlyHttpError(status: number, rawMessage: string): string {
  const clean = rawMessage.trim() || `HTTP ${status}`;
  if (NON_RETRYABLE_QUOTA_RE.test(clean)) {
    return L(
      `当前模型 API 已触发消费上限或额度限流，请前往服务商控制台调高限额或切换其他模型后重试（${clean}）`,
      `API spending cap or quota reached — raise your limit in the provider console or switch models (${clean})`,
    );
  }
  if (status === 401 && !/\b401\b|unauthorized/i.test(clean)) {
    return `HTTP 401: ${clean}`;
  }
  return clean;
}
