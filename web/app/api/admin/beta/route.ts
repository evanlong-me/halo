import { NextResponse } from "next/server";
import {
  adminSetBetaOverrideByEmail,
  adminUnbindDeviceByEmail,
  constantTimeEqual,
  evaluateBetaEligibility,
  extractBearerToken,
  getBoundDeviceForMember,
  listEligibleBetaMembersForNotification,
  recordBetaInviteSent,
} from "@/lib/beta-auth";
import { loadBetaInstallerManifest } from "@/lib/beta-download";
import {
  getBetaConfigAsync,
  getD1BindingAsync,
  getEmailBindingAsync,
  getUpdatesBucketBindingAsync,
} from "@/lib/edge-cache";
import { renderBetaLaunchEmail, renderOpenSourceNoticeEmail } from "@/lib/email-templates";
import { hasLocale, localePath, SITE_URL, type Locale } from "@/lib/i18n";
import { sendSiteEmail } from "@/lib/mail";
import { getMemberByEmail, normalizeEmail } from "@/lib/waitlist-db";

export const dynamic = "force-dynamic";

const NO_INDEX_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
} as const;

export async function POST(request: Request): Promise<NextResponse> {
  const [db, betaConfig] = await Promise.all([getD1BindingAsync(), getBetaConfigAsync()]);

  if (!betaConfig.adminSecret) {
    return NextResponse.json(
      { ok: false, error: "admin_secret_not_configured" },
      { status: 503, headers: NO_INDEX_HEADERS },
    );
  }

  const token = extractBearerToken(request);
  if (!token || !constantTimeEqual(token, betaConfig.adminSecret)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: NO_INDEX_HEADERS },
    );
  }

  if (!db) {
    return NextResponse.json(
      { ok: false, error: "storage_unavailable" },
      { status: 503, headers: NO_INDEX_HEADERS },
    );
  }

  let body: {
    action?: unknown;
    email?: unknown;
    override?: unknown;
    dryRun?: unknown;
    testEmail?: unknown;
    force?: unknown;
    version?: unknown;
    notes?: unknown;
    locale?: unknown;
    limit?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json" },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  if (body.action === "notify_open_source") {
    const emailBinding = await getEmailBindingAsync();
    const repoUrl = "https://github.com/evanlong-me/halo";

    const testEmail = body.testEmail !== undefined ? normalizeEmail(body.testEmail) : null;
    if (body.testEmail !== undefined && !testEmail) {
      return NextResponse.json(
        { ok: false, error: "invalid_test_email" },
        { status: 400, headers: NO_INDEX_HEADERS },
      );
    }
    if (testEmail) {
      const previewLocale: Locale = hasLocale(body.locale) ? body.locale : "zh";
      const mail = renderOpenSourceNoticeEmail({
        email: testEmail,
        position: 1,
        locale: previewLocale,
        repoUrl,
      });
      const sent = await sendSiteEmail(
        {
          to: testEmail,
          subject: `[预览] ${mail.subject}`,
          text: mail.text,
          html: mail.html,
          scenario: "open-source-notice-preview",
        },
        emailBinding,
      );
      if (!sent.ok) {
        return NextResponse.json(
          { ok: false, error: "mail_delivery_failed", detail: sent.error },
          { status: 502, headers: NO_INDEX_HEADERS },
        );
      }
      return NextResponse.json(
        {
          ok: true,
          action: "notify_open_source",
          mode: "test_preview",
          to: testEmail,
          messageId: sent.messageId ?? null,
        },
        { headers: NO_INDEX_HEADERS },
      );
    }

    const dryRun = body.dryRun !== false;
    const targetEmail =
      body.email !== undefined && body.email !== null && String(body.email).trim() !== ""
        ? normalizeEmail(body.email)
        : null;
    if (
      body.email !== undefined &&
      body.email !== null &&
      String(body.email).trim() !== "" &&
      !targetEmail
    ) {
      return NextResponse.json(
        { ok: false, error: "invalid_email" },
        { status: 400, headers: NO_INDEX_HEADERS },
      );
    }

    const queryResult = await db
      .prepare(
        `SELECT
          ROW_NUMBER() OVER (ORDER BY id ASC) AS position,
          id,
          email,
          locale,
          unsubscribe_token
        FROM waitlist_signups
        WHERE active = 1
        ORDER BY id ASC`,
      )
      .all<{
        position: number;
        id: number;
        email: string;
        locale: string;
        unsubscribe_token: string;
      }>();

    const allRows = queryResult.results ?? [];
    const recipients = targetEmail
      ? allRows.filter((r) => String(r.email).toLowerCase() === targetEmail)
      : allRows;

    if (dryRun) {
      return NextResponse.json(
        {
          ok: true,
          action: "notify_open_source",
          dryRun: true,
          repoUrl,
          total: recipients.length,
          recipients: recipients.map((r) => ({
            memberId: Number(r.id),
            position: Number(r.position),
            email: String(r.email),
            locale: hasLocale(r.locale) ? r.locale : "zh",
          })),
        },
        { headers: NO_INDEX_HEADERS },
      );
    }

    const sentList: Array<{ memberId: number; position: number; email: string; messageId: string | null }> = [];
    const failedList: Array<{ memberId: number; position: number; email: string; error: string }> = [];

    for (const r of recipients) {
      const memberLocale: Locale = hasLocale(r.locale) ? r.locale : "zh";
      const unsubscribeUrl = `${SITE_URL}/api/waitlist/unsubscribe?token=${encodeURIComponent(String(r.unsubscribe_token))}&locale=${memberLocale}`;
      const mail = renderOpenSourceNoticeEmail({
        email: String(r.email),
        position: Number(r.position),
        locale: memberLocale,
        repoUrl,
        unsubscribeUrl,
      });

      const res = await sendSiteEmail(
        {
          to: String(r.email),
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          scenario: "open-source-notice",
          listUnsubscribeUrl: unsubscribeUrl,
        },
        emailBinding,
      );

      if (res.ok) {
        sentList.push({
          memberId: Number(r.id),
          position: Number(r.position),
          email: String(r.email),
          messageId: res.messageId ?? null,
        });
      } else {
        failedList.push({
          memberId: Number(r.id),
          position: Number(r.position),
          email: String(r.email),
          error: res.error,
        });
      }
    }

    return NextResponse.json(
      {
        ok: true,
        action: "notify_open_source",
        dryRun: false,
        repoUrl,
        total: recipients.length,
        sentCount: sentList.length,
        failedCount: failedList.length,
        sent: sentList,
        failed: failedList,
      },
      { headers: NO_INDEX_HEADERS },
    );
  }

  if (body.action === "notify_beta_launch") {
    const [emailBinding, bucket] = await Promise.all([
      getEmailBindingAsync(),
      getUpdatesBucketBindingAsync(),
    ]);
    const manifest = await loadBetaInstallerManifest(bucket);
    const version =
      typeof body.version === "string" && body.version.trim()
        ? body.version.trim()
        : manifest?.version || "0.1.0";
    const releaseNotes =
      typeof body.notes === "string" && body.notes.trim() ? body.notes.trim() : null;

    // 1. Optional single test preview email (never writes to beta_invite_notifications)
    const testEmail = body.testEmail !== undefined ? normalizeEmail(body.testEmail) : null;
    if (body.testEmail !== undefined && !testEmail) {
      return NextResponse.json(
        { ok: false, error: "invalid_test_email" },
        { status: 400, headers: NO_INDEX_HEADERS },
      );
    }
    if (testEmail) {
      const previewLocale: Locale = hasLocale(body.locale) ? body.locale : "zh";
      const downloadUrl = `${SITE_URL}${localePath(previewLocale)}?beta=download`;
      const mail = renderBetaLaunchEmail({
        email: testEmail,
        position: 1,
        locale: previewLocale,
        version,
        downloadUrl,
        releaseNotes,
      });
      const sent = await sendSiteEmail(
        {
          to: testEmail,
          subject: `[预览] ${mail.subject}`,
          text: mail.text,
          html: mail.html,
          scenario: "beta-launch-preview",
        },
        emailBinding,
      );
      if (!sent.ok) {
        return NextResponse.json(
          { ok: false, error: "mail_delivery_failed", detail: sent.error },
          { status: 502, headers: NO_INDEX_HEADERS },
        );
      }
      return NextResponse.json(
        {
          ok: true,
          action: "notify_beta_launch",
          mode: "test_preview",
          to: testEmail,
          version,
          messageId: sent.messageId ?? null,
        },
        { headers: NO_INDEX_HEADERS },
      );
    }

    // 2. Batch or targeted notification for eligible beta members (default dryRun=true for safety)
    const dryRun = body.dryRun !== false;
    const force = body.force === true;
    const targetEmail =
      body.email !== undefined && body.email !== null && String(body.email).trim() !== ""
        ? normalizeEmail(body.email)
        : null;
    if (body.email !== undefined && body.email !== null && String(body.email).trim() !== "" && !targetEmail) {
      return NextResponse.json(
        { ok: false, error: "invalid_email" },
        { status: 400, headers: NO_INDEX_HEADERS },
      );
    }
    const maxCount =
      typeof body.limit === "number" && Number.isFinite(body.limit)
        ? Math.max(1, Math.min(200, Math.floor(body.limit)))
        : 100;

    const { eligibleTotal, alreadySentCount, candidates } =
      await listEligibleBetaMembersForNotification(db, {
        eligibleLimit: betaConfig.eligibleLimit,
        targetEmail,
        includeAlreadySent: force,
        maxCount,
      });

    if (dryRun) {
      return NextResponse.json(
        {
          ok: true,
          action: "notify_beta_launch",
          dryRun: true,
          version,
          eligibleLimit: betaConfig.eligibleLimit,
          eligibleTotal,
          alreadySentCount,
          pendingCount: candidates.length,
          recipients: candidates.map((c) => ({
            memberId: c.memberId,
            position: c.position,
            email: c.email,
            locale: c.locale,
            betaReason: c.betaReason,
            alreadySentAt: c.alreadySentAt,
            alreadySentVersion: c.alreadySentVersion,
          })),
        },
        { headers: NO_INDEX_HEADERS },
      );
    }

    const sentList: Array<{ memberId: number; position: number; email: string; messageId: string | null }> = [];
    const failedList: Array<{ memberId: number; position: number; email: string; error: string }> = [];

    for (const c of candidates) {
      const downloadUrl = `${SITE_URL}${localePath(c.locale)}?beta=download`;
      const unsubscribeUrl = `${SITE_URL}/api/waitlist/unsubscribe?token=${encodeURIComponent(c.unsubscribeToken)}&locale=${c.locale}`;
      const mail = renderBetaLaunchEmail({
        email: c.email,
        position: c.position,
        locale: c.locale,
        version,
        downloadUrl,
        unsubscribeUrl,
        releaseNotes,
      });

      const res = await sendSiteEmail(
        {
          to: c.email,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          scenario: "beta-launch-invite",
          listUnsubscribeUrl: unsubscribeUrl,
        },
        emailBinding,
      );

      if (res.ok) {
        await recordBetaInviteSent(db, {
          memberId: c.memberId,
          email: c.email,
          version,
          messageId: res.messageId ?? null,
        });
        sentList.push({
          memberId: c.memberId,
          position: c.position,
          email: c.email,
          messageId: res.messageId ?? null,
        });
      } else {
        failedList.push({
          memberId: c.memberId,
          position: c.position,
          email: c.email,
          error: res.error,
        });
      }
    }

    return NextResponse.json(
      {
        ok: true,
        action: "notify_beta_launch",
        dryRun: false,
        version,
        eligibleTotal,
        alreadySentCount,
        sentCount: sentList.length,
        failedCount: failedList.length,
        sent: sentList,
        failed: failedList,
      },
      { headers: NO_INDEX_HEADERS },
    );
  }

  const email = normalizeEmail(body.email);
  if (!email) {
    return NextResponse.json(
      { ok: false, error: "invalid_email" },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  if (body.action === "unbind") {
    const res = await adminUnbindDeviceByEmail(db, email);
    if (!res.ok) {
      return NextResponse.json(
        { ok: false, error: res.error },
        { status: 404, headers: NO_INDEX_HEADERS },
      );
    }
    return NextResponse.json(
      { ok: true, action: "unbind", memberId: res.memberId, unbound: res.unbound },
      { headers: NO_INDEX_HEADERS },
    );
  }

  if (body.action === "set_override") {
    const raw = Number(body.override);
    if (raw !== -1 && raw !== 0 && raw !== 1) {
      return NextResponse.json(
        { ok: false, error: "invalid_override" },
        { status: 400, headers: NO_INDEX_HEADERS },
      );
    }
    const res = await adminSetBetaOverrideByEmail(db, email, raw as -1 | 0 | 1);
    if (!res.ok) {
      return NextResponse.json(
        { ok: false, error: res.error },
        { status: 404, headers: NO_INDEX_HEADERS },
      );
    }
    const eligibility = evaluateBetaEligibility(res.member, betaConfig.eligibleLimit);
    return NextResponse.json(
      {
        ok: true,
        action: "set_override",
        member: {
          id: res.member.id,
          email: res.member.email,
          position: res.member.position,
          betaOverride: res.member.betaOverride,
          eligibility,
        },
      },
      { headers: NO_INDEX_HEADERS },
    );
  }

  if (body.action === "inspect") {
    const member = await getMemberByEmail(db, email);
    if (!member) {
      return NextResponse.json(
        { ok: false, error: "not_found" },
        { status: 404, headers: NO_INDEX_HEADERS },
      );
    }
    const eligibility = evaluateBetaEligibility(member, betaConfig.eligibleLimit);
    const boundDevice = await getBoundDeviceForMember(db, member.id);
    return NextResponse.json(
      {
        ok: true,
        action: "inspect",
        member: {
          id: member.id,
          email: member.email,
          position: member.position,
          active: member.active,
          betaOverride: member.betaOverride,
          eligibility,
        },
        boundDevice,
      },
      { headers: NO_INDEX_HEADERS },
    );
  }

  return NextResponse.json(
    { ok: false, error: "invalid_action" },
    { status: 400, headers: NO_INDEX_HEADERS },
  );
}
