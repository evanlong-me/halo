import { NextResponse } from "next/server";
import {
  getCacheKvBindingAsync,
  getD1BindingAsync,
  getUpdatesBucketBindingAsync,
} from "@/lib/edge-cache";
import {
  checkFeedbackRateLimit,
  MAX_FEEDBACK_BODY_BYTES,
  parseAndSanitizeFeedbackPayload,
  saveFeedbackReport,
} from "@/lib/feedback";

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

  const [db, bucket, kv] = await Promise.all([
    getD1BindingAsync(),
    getUpdatesBucketBindingAsync(),
    getCacheKvBindingAsync(),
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
