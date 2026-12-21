import { NextResponse } from "next/server";
import { evaluateBetaEligibility } from "@/lib/beta-auth";
import {
  getBetaConfigAsync,
  getD1BindingAsync,
  getEmailBindingAsync,
} from "@/lib/edge-cache";
import { renderOtpEmail } from "@/lib/email-templates";
import { hasLocale, TIMEZONE_HEADER_NAME, type Locale } from "@/lib/i18n";
import { sendSiteEmail } from "@/lib/mail";
import {
  clearEmailOtp,
  getMemberByEmail,
  normalizeEmail,
  prepareEmailOtp,
} from "@/lib/waitlist-db";

export const dynamic = "force-dynamic";

const NO_INDEX_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
} as const;

export async function POST(request: Request): Promise<NextResponse> {
  const [db, emailBinding, betaConfig] = await Promise.all([
    getD1BindingAsync(),
    getEmailBindingAsync(),
    getBetaConfigAsync(),
  ]);

  if (!db) {
    return NextResponse.json(
      { ok: false, error: "storage_unavailable" },
      { status: 503, headers: NO_INDEX_HEADERS },
    );
  }

  let body: { email?: unknown; locale?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json" },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  const email = normalizeEmail(body.email);
  if (!email) {
    return NextResponse.json(
      { ok: false, error: "invalid_email" },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  const member = await getMemberByEmail(db, email);
  if (!member || !member.active) {
    return NextResponse.json(
      {
        ok: false,
        error: "not_in_waitlist",
        limit: betaConfig.eligibleLimit,
      },
      { status: 403, headers: NO_INDEX_HEADERS },
    );
  }

  const eligibility = evaluateBetaEligibility(member, betaConfig.eligibleLimit);
  if (!eligibility.eligible) {
    return NextResponse.json(
      {
        ok: false,
        error: eligibility.reason === "revoked" ? "beta_revoked" : "not_beta_eligible",
        reason: eligibility.reason,
        position: eligibility.position,
        limit: eligibility.limit,
      },
      { status: 403, headers: NO_INDEX_HEADERS },
    );
  }

  const prepared = await prepareEmailOtp(db, email);
  if (!prepared.ok) {
    return NextResponse.json(
      { ok: false, error: prepared.error, retryAfterSec: prepared.retryAfterSec },
      { status: 429, headers: NO_INDEX_HEADERS },
    );
  }

  const locale: Locale = hasLocale(body.locale) ? body.locale : member.locale;
  const timeZone = request.headers.get(TIMEZONE_HEADER_NAME) ?? "Asia/Shanghai";
  const otpMail = renderOtpEmail({
    email,
    code: prepared.code,
    locale,
    timeZone,
  });

  const sent = await sendSiteEmail(
    {
      to: email,
      subject: otpMail.subject,
      text: otpMail.text,
      html: otpMail.html,
      scenario: "desktop-auth-otp",
    },
    emailBinding,
  );

  if (!sent.ok) {
    await clearEmailOtp(db, email);
    if (sent.code === "E_RECIPIENT_SUPPRESSED") {
      return NextResponse.json(
        { ok: false, error: "recipient_suppressed" },
        { status: 422, headers: NO_INDEX_HEADERS },
      );
    }
    return NextResponse.json(
      { ok: false, error: "mail_unavailable" },
      { status: 503, headers: NO_INDEX_HEADERS },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      sent: true,
      cooldownSec: 60,
      position: member.position,
      maskedEmail: member.maskedEmail,
    },
    { headers: NO_INDEX_HEADERS },
  );
}
