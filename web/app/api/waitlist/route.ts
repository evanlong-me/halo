import { NextResponse } from "next/server";
import { evaluateBetaEligibility, getBoundDeviceForMember } from "@/lib/beta-auth";
import { getBetaConfigAsync, getCacheKvBindingAsync, getD1BindingAsync } from "@/lib/edge-cache";
import {
  buildWaitlistCookie,
  deactivateMemberByAuthToken,
  extractWaitlistToken,
  getMemberByAuthToken,
  getWaitlistCount,
  invalidateWaitlistCountCache,
  normalizePreferredProvider,
  normalizeWorkflow,
  updateMemberProfile,
} from "@/lib/waitlist-db";

export const dynamic = "force-dynamic";

const NO_INDEX_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
} as const;

export async function GET(request: Request): Promise<NextResponse> {
  const [db, kv] = await Promise.all([getD1BindingAsync(), getCacheKvBindingAsync()]);
  const totalCount = await getWaitlistCount(db, kv);
  const token = extractWaitlistToken(request);

  if (!db || !token) {
    return NextResponse.json(
      { ok: true, joined: false, totalCount },
      { headers: NO_INDEX_HEADERS },
    );
  }

  const member = await getMemberByAuthToken(db, token);
  if (!member) {
    return NextResponse.json(
      { ok: true, joined: false, totalCount },
      {
        headers: {
          ...NO_INDEX_HEADERS,
          "set-cookie": buildWaitlistCookie(request, "", true),
        },
      },
    );
  }

  const [betaConfig, boundDevice] = await Promise.all([
    getBetaConfigAsync(),
    getBoundDeviceForMember(db, member.id).catch(() => null),
  ]);
  const eligibility = evaluateBetaEligibility(member, betaConfig.eligibleLimit);

  return NextResponse.json(
    {
      ok: true,
      joined: true,
      totalCount,
      member: {
        position: member.position,
        maskedEmail: member.maskedEmail,
        workflow: member.workflow,
        preferredProvider: member.preferredProvider,
        promoCode: member.promoCode,
        verifiedAt: member.verifiedAt,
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
    { headers: NO_INDEX_HEADERS },
  );
}

export async function PATCH(request: Request): Promise<NextResponse> {
  const db = await getD1BindingAsync();
  const token = extractWaitlistToken(request);
  if (!db || !token) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: NO_INDEX_HEADERS },
    );
  }

  let body: { workflow?: unknown; preferredProvider?: unknown } = {};
  try {
    body = (await request.json()) as { workflow?: unknown; preferredProvider?: unknown };
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json" },
      { status: 400, headers: NO_INDEX_HEADERS },
    );
  }

  const updated = await updateMemberProfile(db, token, {
    ...(body.workflow !== undefined ? { workflow: normalizeWorkflow(body.workflow) } : {}),
    ...(body.preferredProvider !== undefined
      ? { preferredProvider: normalizePreferredProvider(body.preferredProvider) }
      : {}),
  });

  if (!updated) {
    return NextResponse.json(
      { ok: false, error: "not_found" },
      { status: 404, headers: NO_INDEX_HEADERS },
    );
  }

  const [betaConfig, boundDevice] = await Promise.all([
    getBetaConfigAsync(),
    getBoundDeviceForMember(db, updated.id).catch(() => null),
  ]);
  const eligibility = evaluateBetaEligibility(updated, betaConfig.eligibleLimit);

  return NextResponse.json(
    {
      ok: true,
      member: {
        position: updated.position,
        maskedEmail: updated.maskedEmail,
        workflow: updated.workflow,
        preferredProvider: updated.preferredProvider,
        promoCode: updated.promoCode,
        verifiedAt: updated.verifiedAt,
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
    { headers: NO_INDEX_HEADERS },
  );
}

export async function DELETE(request: Request): Promise<NextResponse> {
  const [db, kv] = await Promise.all([getD1BindingAsync(), getCacheKvBindingAsync()]);
  const token = extractWaitlistToken(request);
  if (db && token) {
    await deactivateMemberByAuthToken(db, token);
    await invalidateWaitlistCountCache(kv);
  }
  const totalCount = await getWaitlistCount(db, kv);
  return NextResponse.json(
    { ok: true, joined: false, totalCount },
    {
      headers: {
        ...NO_INDEX_HEADERS,
        "set-cookie": buildWaitlistCookie(request, "", true),
      },
    },
  );
}
