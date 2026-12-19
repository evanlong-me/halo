import { NextResponse } from "next/server";
import { extractBearerToken, logoutDesktopSession } from "@/lib/beta-auth";
import { getD1BindingAsync } from "@/lib/edge-cache";

export const dynamic = "force-dynamic";

const NO_INDEX_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
} as const;

export async function POST(request: Request): Promise<NextResponse> {
  const db = await getD1BindingAsync();
  if (!db) {
    return NextResponse.json(
      { ok: false, error: "storage_unavailable" },
      { status: 503, headers: NO_INDEX_HEADERS },
    );
  }

  const sessionToken = extractBearerToken(request);
  if (sessionToken) {
    await logoutDesktopSession(db, sessionToken);
  }

  return NextResponse.json({ ok: true, signedOut: true }, { headers: NO_INDEX_HEADERS });
}
