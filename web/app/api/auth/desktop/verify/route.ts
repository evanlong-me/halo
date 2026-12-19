import { NextResponse } from "next/server";
import {
  bindOrVerifyDeviceSession,
  evaluateBetaEligibility,
  normalizeDeviceFingerprint,
  sanitizeField,
} from "@/lib/beta-auth";
import { getBetaConfigAsync, getD1BindingAsync } from "@/lib/edge-cache";
import {
  getMemberByEmail,
  normalizeEmail,
  verifyEmailOtp,
} from "@/lib/waitlist-db";

export const dynamic = "force-dynamic";

const NO_INDEX_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
} as const;

export async function POST(request: Request): Promise<NextResponse> {
  const [db, betaConfig] = await Promise.all([getD1BindingAsync(), getBetaConfigAsync()]);

  if (!db) {
    return NextResponse.json(
      { ok: false, error: "storage_unavailable" },
      { status: 503, headers: NO_INDEX_HEADERS },
    );
  }

  let body: {
    email?: unknown;
    code?: unknown;
    deviceFingerprint?: unknown;
    deviceName?: unknown;
    osVersion?: unknown;
    arch?: unknown;
    appVersion?: unknown;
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

  const deviceFingerprint = normalizeDeviceFingerprint(body.deviceFingerprint);
  if (!deviceFingerprint) {
    return NextResponse.json(
      { ok: false, error: "invalid_device_fingerprint" },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  // Must already exist in the waitlist and hold beta eligibility BEFORE verifying OTP.
  const preCheckMember = await getMemberByEmail(db, email);
  if (!preCheckMember || !preCheckMember.active) {
    return NextResponse.json(
      { ok: false, error: "not_in_waitlist", limit: betaConfig.eligibleLimit },
      { status: 403, headers: NO_INDEX_HEADERS },
    );
  }

  const preEligibility = evaluateBetaEligibility(preCheckMember, betaConfig.eligibleLimit);
  if (!preEligibility.eligible) {
    return NextResponse.json(
      {
        ok: false,
        error: preEligibility.reason === "revoked" ? "beta_revoked" : "not_beta_eligible",
        reason: preEligibility.reason,
        position: preEligibility.position,
        limit: preEligibility.limit,
      },
      { status: 403, headers: NO_INDEX_HEADERS },
    );
  }

  const code = typeof body.code === "string" ? body.code : "";
  const verified = await verifyEmailOtp(db, email, code, {
    locale: preCheckMember.locale,
    workflow: preCheckMember.workflow,
    preferredProvider: preCheckMember.preferredProvider,
  });

  if (!verified.ok) {
    return NextResponse.json(
      { ok: false, error: verified.error },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  const bound = await bindOrVerifyDeviceSession(
    db,
    verified.member,
    {
      deviceFingerprint,
      deviceName: sanitizeField(body.deviceName, "Mac", 80),
      osVersion: sanitizeField(body.osVersion, "", 32),
      arch: sanitizeField(body.arch, "arm64", 16),
      appVersion: sanitizeField(body.appVersion, "", 32),
    },
    {
      licensePrivateKey: betaConfig.licensePrivateKey,
    },
  );

  if (!bound.ok) {
    const status = bound.error === "signing_unavailable" ? 503 : 403;
    return NextResponse.json(
      {
        ok: false,
        error: bound.error,
        boundDevice: bound.boundDevice
          ? {
              deviceName: bound.boundDevice.deviceName,
              boundAt: bound.boundDevice.boundAt,
              lastSeenAt: bound.boundDevice.lastSeenAt,
            }
          : undefined,
      },
      { status, headers: NO_INDEX_HEADERS },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      sessionToken: bound.sessionToken,
      license: bound.license,
      newlyBound: bound.newlyBound,
      member: {
        id: verified.member.id,
        position: verified.member.position,
        email: verified.member.email,
        maskedEmail: verified.member.maskedEmail,
        betaReason: preEligibility.reason,
      },
      device: {
        deviceName: bound.device.deviceName,
        osVersion: bound.device.osVersion,
        arch: bound.device.arch,
        appVersion: bound.device.appVersion,
        boundAt: bound.device.boundAt,
        lastSeenAt: bound.device.lastSeenAt,
      },
    },
    { headers: NO_INDEX_HEADERS },
  );
}
