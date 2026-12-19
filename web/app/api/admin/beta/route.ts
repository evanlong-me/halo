import { NextResponse } from "next/server";
import {
  adminSetBetaOverrideByEmail,
  adminUnbindDeviceByEmail,
  constantTimeEqual,
  evaluateBetaEligibility,
  extractBearerToken,
  getBoundDeviceForMember,
} from "@/lib/beta-auth";
import { getBetaConfigAsync, getD1BindingAsync } from "@/lib/edge-cache";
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

  let body: { action?: unknown; email?: unknown; override?: unknown };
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
