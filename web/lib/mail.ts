import { getEmailBindingAsync, type EmailBindingLike } from "./edge-cache.ts";
import { logEmailSend } from "./email-log.ts";

export const MAIL_FROM_ADDRESS = "halo@evanlong.me";
export const MAIL_FROM_NAME = "Halo";
export const MAIL_REPLY_TO_ADDRESS = "mail@evanlong.me";
export const ADMIN_NOTIFY_EMAIL = "mail@evanlong.me";

const NON_RETRYABLE_ERROR_CODES = new Set([
  "E_RECIPIENT_NOT_ALLOWED",
  "E_RECIPIENT_SUPPRESSED",
]);
const RETRY_DELAYS_MS = [400, 800];

export interface SendSiteEmailOptions {
  to: string;
  subject: string;
  text: string;
  html: string;
  scenario: string;
  replyTo?: string;
  listUnsubscribeUrl?: string;
  headers?: Record<string, string>;
}

function buildHeaders(opts: SendSiteEmailOptions): Record<string, string> | undefined {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.listUnsubscribeUrl) {
    headers["List-Unsubscribe"] = `<${opts.listUnsubscribeUrl}>`;
    if (opts.listUnsubscribeUrl.startsWith("https://")) {
      headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
    }
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

function extractErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code ? code : undefined;
}

/**
 * Send transactional email via Cloudflare Workers Email Service (`env.EMAIL`).
 */
export async function sendSiteEmail(
  opts: SendSiteEmailOptions,
  emailBinding?: EmailBindingLike | null,
): Promise<{ ok: true; messageId?: string } | { ok: false; error: string; code?: string }> {
  const email = emailBinding ?? (await getEmailBindingAsync());
  if (!email) {
    return { ok: false, error: "no_binding" };
  }

  const headers = buildHeaders(opts);
  const payload = {
    to: opts.to,
    from: { email: MAIL_FROM_ADDRESS, name: MAIL_FROM_NAME },
    replyTo: opts.replyTo ?? MAIL_REPLY_TO_ADDRESS,
    ...(headers ? { headers } : {}),
    subject: opts.subject.slice(0, 160),
    text: opts.text,
    html: opts.html,
  };

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const result = await email.send(payload);
      const messageId = result && typeof result === "object" ? result.messageId : undefined;
      logEmailSend({ scenario: opts.scenario, ok: true, messageId });
      return { ok: true, messageId };
    } catch (error) {
      const code = extractErrorCode(error);
      const retryDelay = RETRY_DELAYS_MS[attempt];
      if (retryDelay !== undefined && !(code && NON_RETRYABLE_ERROR_CODES.has(code))) {
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
        continue;
      }
      logEmailSend({ scenario: opts.scenario, ok: false, error });
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: message, code };
    }
  }

  return { ok: false, error: "delivery_failed" };
}
