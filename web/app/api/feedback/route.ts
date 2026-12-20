import { NextResponse } from "next/server";
import {
  getCacheKvBindingAsync,
  getD1BindingAsync,
  getEmailBindingAsync,
  getUpdatesBucketBindingAsync,
  runInBackground,
} from "@/lib/edge-cache";
import { renderAdminFeedbackEmail } from "@/lib/email-templates";
import {
  checkFeedbackRateLimit,
  MAX_FEEDBACK_BODY_BYTES,
  parseAndSanitizeFeedbackPayload,
  saveFeedbackReport,
} from "@/lib/feedback";
import { ADMIN_NOTIFY_EMAIL, sendSiteEmail } from "@/lib/mail";

export const dynamic = "force-dynamic";

const NO_INDEX_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
} as const;

function getClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return xff || "unknown";
}

export async function POST(request: Request): Promise<NextResponse> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLen = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_FEEDBACK_BODY_BYTES) {
      return NextResponse.json(
        { ok: false, error: "payload_too_large" },
        { status: 413, headers: NO_INDEX_HEADERS },
      );
    }
  }

  let rawText = "";
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_body" },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  if (new TextEncoder().encode(rawText).byteLength > MAX_FEEDBACK_BODY_BYTES) {
    return NextResponse.json(
      { ok: false, error: "payload_too_large" },
      { status: 413, headers: NO_INDEX_HEADERS },
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json" },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  const sanitized = parseAndSanitizeFeedbackPayload(
    parsedJson,
    request.headers.get("x-idempotency-key"),
  );
  if (!sanitized.ok) {
    return NextResponse.json(
      { ok: false, error: sanitized.error },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  const [db, bucket, kv, emailBinding] = await Promise.all([
    getD1BindingAsync(),
    getUpdatesBucketBindingAsync(),
    getCacheKvBindingAsync(),
    getEmailBindingAsync(),
  ]);

  const allowed = await checkFeedbackRateLimit(kv, getClientIp(request));
  if (!allowed) {
    return NextResponse.json(
      { ok: false, error: "rate_limited" },
      { status: 429, headers: NO_INDEX_HEADERS },
    );
  }

  try {
    const saved = await saveFeedbackReport({
      db,
      bucket,
      payload: sanitized.payload,
    });
    if (!saved.deduplicated) {
      const p = sanitized.payload;
      const adminMail = renderAdminFeedbackEmail({
        ticketId: saved.ticketId,
        category: p.category,
        source: p.source,
        title: p.title,
        description: p.description,
        contact: p.contact,
        appVersion: p.environment.appVersion,
        appBuild: p.environment.appBuild,
        packageBuild: p.environment.packageBuild,
        osVersion: p.environment.osVersion,
        arch: p.environment.arch,
        controlProvider: p.modelConfig.controlProvider,
        controlModel: p.modelConfig.controlModel,
        controlThinkingLevel: p.modelConfig.controlThinkingLevel,
        logCount: p.logs.entries.length,
        timeZone: "Asia/Shanghai",
      });
      await runInBackground(
        sendSiteEmail(
          {
            to: ADMIN_NOTIFY_EMAIL,
            subject: adminMail.subject,
            text: adminMail.text,
            html: adminMail.html,
            scenario: "feedback-admin-notify",
          },
          emailBinding,
        ),
      );
    }
    return NextResponse.json(
      {
        ok: true,
        ticketId: saved.ticketId,
        receivedAt: saved.receivedAt,
        ...(saved.deduplicated ? { deduplicated: true } : {}),
      },
      { status: saved.deduplicated ? 200 : 201, headers: NO_INDEX_HEADERS },
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "internal_error" },
      { status: 500, headers: NO_INDEX_HEADERS },
    );
  }
}
