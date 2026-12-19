import { NextResponse } from "next/server";
import {
  extractBearerToken,
  normalizeDeviceFingerprint,
  sanitizeField,
  verifyAndRefreshDesktopSession,
} from "@/lib/beta-auth";
import { getBetaConfigAsync, getD1BindingAsync } from "@/lib/edge-cache";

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

  const sessionToken = extractBearerToken(request);
  if (!sessionToken) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: NO_INDEX_HEADERS },
    );
  }

  let body: {
    deviceFingerprint?: unknown;
    osVersion?: unknown;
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

  const deviceFingerprint = normalizeDeviceFingerprint(body.deviceFingerprint);
  if (!deviceFingerprint) {
    return NextResponse.json(
      { ok: false, error: "invalid_device_fingerprint" },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  const result = await verifyAndRefreshDesktopSession(
    db,
    sessionToken,
    {
      deviceFingerprint,
      osVersion: sanitizeField(body.osVersion, "", 32),
      appVersion: sanitizeField(body.appVersion, "", 32),
    },
    {
      eligibleLimit: betaConfig.eligibleLimit,
      licensePrivateKey: betaConfig.licensePrivateKey,
    },
  );

  if (!result.ok) {
    const status =
      result.error === "signing_unavailable"
        ? 503
        : result.error === "unauthorized"
          ? 401
          : 403;
    return NextResponse.json(
      { ok: false, error: result.error },
      { status, headers: NO_INDEX_HEADERS },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      license: result.license,
      member: {
        id: result.member.id,
        position: result.member.position,
        email: result.member.email,
        maskedEmail: result.member.maskedEmail,
        betaReason: result.eligibility.reason,
      },
      device: {
        deviceName: result.device.deviceName,
        osVersion: result.device.osVersion,
        arch: result.device.arch,
        appVersion: result.device.appVersion,
        boundAt: result.device.boundAt,
        lastSeenAt: result.device.lastSeenAt,
      },
    },
    { headers: NO_INDEX_HEADERS },
  );
}
