import { NextResponse } from "next/server";
import { evaluateBetaEligibility, getBoundDeviceForMember } from "@/lib/beta-auth";
import {
  getBetaConfigAsync,
  getCacheKvBindingAsync,
  getD1BindingAsync,
  getEmailBindingAsync,
  getStripeConfigAsync,
  runInBackground,
} from "@/lib/edge-cache";
import {
  renderAdminNewMemberEmail,
  renderOtpEmail,
  renderWelcomeEmail,
} from "@/lib/email-templates";
import { hasLocale, SITE_URL, TIMEZONE_HEADER_NAME, type Locale } from "@/lib/i18n";
import { ADMIN_NOTIFY_EMAIL, sendSiteEmail } from "@/lib/mail";
import { createSingleUseStripePromoCode, EARLY_BIRD_PROMO_CAP } from "@/lib/stripe-promo";
import {
  buildWaitlistCookie,
  claimPooledPromoCode,
  clearEmailOtp,
  getWaitlistCount,
  invalidateWaitlistCountCache,
  normalizeEmail,
  normalizePreferredProvider,
  normalizeWorkflow,
  prepareEmailOtp,
  setMemberPromoCode,
  verifyEmailOtp,
} from "@/lib/waitlist-db";

export const dynamic = "force-dynamic";

const NO_INDEX_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
} as const;

export async function POST(request: Request): Promise<NextResponse> {
  const [db, kv, emailBinding] = await Promise.all([
    getD1BindingAsync(),
    getCacheKvBindingAsync(),
    getEmailBindingAsync(),
  ]);

  if (!db) {
    return NextResponse.json(
      { ok: false, error: "storage_unavailable" },
      { status: 503, headers: NO_INDEX_HEADERS },
    );
  }

  let body: {
    action?: unknown;
    email?: unknown;
    code?: unknown;
    locale?: unknown;
    workflow?: unknown;
    preferredProvider?: unknown;
  };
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

  const locale: Locale = hasLocale(body.locale) ? body.locale : "zh";
  const timeZone = request.headers.get(TIMEZONE_HEADER_NAME);
  const action = body.action === "verify" ? "verify" : body.action === "request" ? "request" : "";

  if (action === "request") {
    const prepared = await prepareEmailOtp(db, email);
    if (!prepared.ok) {
      return NextResponse.json(
        { ok: false, error: prepared.error, retryAfterSec: prepared.retryAfterSec },
        { status: 429, headers: NO_INDEX_HEADERS },
      );
    }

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
        scenario: "waitlist-otp",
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
      { ok: true, sent: true, cooldownSec: 60 },
      { headers: NO_INDEX_HEADERS },
    );
  }

  if (action === "verify") {
    const code = typeof body.code === "string" ? body.code : "";
    const verified = await verifyEmailOtp(db, email, code, {
      locale,
      workflow: normalizeWorkflow(body.workflow),
      preferredProvider: normalizePreferredProvider(body.preferredProvider),
    });

    if (!verified.ok) {
      return NextResponse.json(
        { ok: false, error: verified.error },
        { status: 400, headers: NO_INDEX_HEADERS },
      );
    }

    await invalidateWaitlistCountCache(kv);
    const [totalCount, stripeConfig] = await Promise.all([
      getWaitlistCount(db, kv),
      getStripeConfigAsync(),
    ]);

    let promoCode = verified.member.promoCode;
    if (!promoCode && verified.member.position <= EARLY_BIRD_PROMO_CAP) {
      if (stripeConfig.secretKey && stripeConfig.couponId) {
        const created = await createSingleUseStripePromoCode({
          secretKey: stripeConfig.secretKey,
          couponId: stripeConfig.couponId,
          memberId: verified.member.id,
          position: verified.member.position,
          email: verified.member.email,
        });
        if (created.ok) {
          promoCode = created.code;
          await setMemberPromoCode(db, verified.member.id, created.code, created.id);
        } else {
          console.warn("[waitlist-stripe-promo] SDK issuance failed:", created.error);
        }
      }

      if (!promoCode) {
        try {
          const pooled = await claimPooledPromoCode(db, verified.member.id);
          if (pooled) {
            promoCode = pooled.code;
          }
        } catch (err) {
          console.warn(
            "[waitlist-stripe-promo] pool claim failed:",
            err instanceof Error ? err.message : String(err),
          );
        }
      }
    }

    const unsubscribeUrl = `${SITE_URL}/api/waitlist/unsubscribe?token=${encodeURIComponent(verified.member.unsubscribeToken)}&locale=${locale}`;
    const welcomeMail = renderWelcomeEmail({
      email: verified.member.email,
      position: verified.member.position,
      locale,
      unsubscribeUrl,
      promoCode,
      timeZone,
    });

    const backgroundTasks: Promise<unknown>[] = [
      sendSiteEmail(
        {
          to: verified.member.email,
          subject: welcomeMail.subject,
          text: welcomeMail.text,
          html: welcomeMail.html,
          scenario: "waitlist-welcome",
          listUnsubscribeUrl: unsubscribeUrl,
        },
        emailBinding,
      ),
    ];

    if (verified.isNewMember && verified.member.email !== ADMIN_NOTIFY_EMAIL) {
      const adminMail = renderAdminNewMemberEmail({
        email: verified.member.email,
        position: verified.member.position,
        locale,
        totalCount,
        workflow: verified.member.workflow,
        preferredProvider: verified.member.preferredProvider,
        promoCode,
        timeZone: "Asia/Shanghai",
      });
      backgroundTasks.push(
        sendSiteEmail(
          {
            to: ADMIN_NOTIFY_EMAIL,
            subject: adminMail.subject,
            text: adminMail.text,
            html: adminMail.html,
            scenario: "admin-new-waitlist-member",
          },
          emailBinding,
        ),
      );
    }

    runInBackground(Promise.allSettled(backgroundTasks));

    const [betaConfig, boundDevice] = await Promise.all([
      getBetaConfigAsync(),
      getBoundDeviceForMember(db, verified.member.id).catch(() => null),
    ]);
    const eligibility = evaluateBetaEligibility(verified.member, betaConfig.eligibleLimit);

    return NextResponse.json(
      {
        ok: true,
        verified: true,
        isNewMember: verified.isNewMember,
        totalCount,
        member: {
          position: verified.member.position,
          maskedEmail: verified.member.maskedEmail,
          workflow: verified.member.workflow,
          preferredProvider: verified.member.preferredProvider,
          promoCode,
          verifiedAt: verified.member.verifiedAt,
          betaEligible: eligibility.eligible,
          betaReason: eligibility.reason,
          betaLimit: eligibility.limit,
          boundDevice: boundDevice
            ? {
                deviceName: boundDevice.deviceName,
                boundAt: boundDevice.boundAt,
                lastSeenAt: boundDevice.lastSeenAt,
              }
            : null,
        },
      },
      {
        headers: {
          ...NO_INDEX_HEADERS,
          "set-cookie": buildWaitlistCookie(request, verified.member.authToken),
        },
      },
    );
  }

  return NextResponse.json(
    { ok: false, error: "invalid_action" },
    { status: 400, headers: NO_INDEX_HEADERS },
  );
}
