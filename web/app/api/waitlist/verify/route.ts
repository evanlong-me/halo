import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const NO_INDEX_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
} as const;

export async function POST(): Promise<NextResponse> {
  return NextResponse.json(
    {
      ok: false,
      error: "waitlist_closed_open_sourced",
      repoUrl: "https://github.com/evanlong-me/halo",
    },
    { status: 410, headers: NO_INDEX_HEADERS },
  );
}
