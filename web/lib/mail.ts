import { getEmailBindingAsync, type EmailBindingLike } from "./edge-cache.ts";
import { logEmailSend } from "./email-log.ts";

export const MAIL_FROM_ADDRESS = "halo@evanlong.me";
export const MAIL_FROM_NAME = "Halo";
export const ADMIN_NOTIFY_EMAIL = "mail@evanlong.me";

export interface SendSiteEmailOptions {
  to: string;
  subject: string;
  text: string;
  html: string;
  scenario: string;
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

  const payload = {
    to: opts.to,
    from: { email: MAIL_FROM_ADDRESS, name: MAIL_FROM_NAME },
    subject: opts.subject.slice(0, 160),
    text: opts.text,
    html: opts.html,
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await email.send(payload);
      const messageId = result && typeof result === "object" ? result.messageId : undefined;
      logEmailSend({ scenario: opts.scenario, ok: true, messageId });
      return { ok: true, messageId };
    } catch (error) {
      const code = extractErrorCode(error);
      if (attempt === 0 && code !== "E_RECIPIENT_NOT_ALLOWED") {
        await new Promise((resolve) => setTimeout(resolve, 400));
        continue;
      }
      logEmailSend({ scenario: opts.scenario, ok: false, error });
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: message, code };
    }
  }

  return { ok: false, error: "delivery_failed" };
}
