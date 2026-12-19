import { NextResponse } from "next/server";
import { evaluateBetaEligibility } from "@/lib/beta-auth";
import {
  buildSignedRouteUrl,
  detectRequestCountry,
  getAvailableDownloadRoutes,
  loadBetaInstallerManifest,
  recordBetaDownloadLog,
  type DownloadRouteId,
} from "@/lib/beta-download";
import {
  getBetaConfigAsync,
  getD1BindingAsync,
  getUpdatesBucketBindingAsync,
  runInBackground,
} from "@/lib/edge-cache";
import { extractWaitlistToken, getMemberByAuthToken } from "@/lib/waitlist-db";

export const dynamic = "force-dynamic";

const NO_INDEX_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
} as const;

export async function POST(request: Request): Promise<NextResponse> {
  const [db, bucket, betaConfig] = await Promise.all([
    getD1BindingAsync(),
    getUpdatesBucketBindingAsync(),
    getBetaConfigAsync(),
  ]);

  if (!db) {
    return NextResponse.json(
      { ok: false, error: "storage_unavailable" },
      { status: 503, headers: NO_INDEX_HEADERS },
    );
  }

  const token = extractWaitlistToken(request);
  if (!token) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: NO_INDEX_HEADERS },
    );
  }

  const member = await getMemberByAuthToken(db, token);
  if (!member) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: NO_INDEX_HEADERS },
    );
  }

  const eligibility = evaluateBetaEligibility(member, betaConfig.eligibleLimit);
  if (!eligibility.eligible) {
    return NextResponse.json(
      {
        ok: false,
        error: "not_beta_eligible",
        reason: eligibility.reason,
        position: eligibility.position,
        limit: eligibility.limit,
      },
      { status: 403, headers: NO_INDEX_HEADERS },
    );
  }

  let requestedRoute: "auto" | DownloadRouteId = "auto";
  try {
    const body = (await request.json()) as { route?: unknown };
    if (body.route === "global" || body.route === "cn") {
      requestedRoute = body.route;
    }
  } catch {
    // Allow empty body (defaults to auto)
  }

  const manifest = await loadBetaInstallerManifest(bucket);
  if (!manifest) {
    return NextResponse.json(
      { ok: false, error: "installer_unavailable" },
      { status: 503, headers: NO_INDEX_HEADERS },
    );
  }

  const country = detectRequestCountry(request);
  const { recommendedRoute } = getAvailableDownloadRoutes(country, betaConfig);
  const route: DownloadRouteId = requestedRoute === "auto" ? recommendedRoute : requestedRoute;

  let siteOrigin = "";
  try {
    siteOrigin = new URL(request.url).origin;
  } catch {
    siteOrigin = "";
  }

  try {
    const signed = await buildSignedRouteUrl({
      route,
      manifest,
      memberId: member.id,
      config: betaConfig,
      siteOrigin,
    });

    runInBackground(
      recordBetaDownloadLog(db, {
        memberId: member.id,
        version: manifest.version,
        artifactKey: manifest.artifactKey,
        route: signed.effectiveRoute,
        country,
      }),
    );

    return NextResponse.json(
      {
        ok: true,
        url: signed.url,
        route: signed.effectiveRoute,
        expiresAt: signed.expiresAt,
        installer: {
          version: manifest.version,
          build: manifest.build,
          filename: manifest.filename,
          format: manifest.format,
          sizeBytes: manifest.sizeBytes,
          sha256: manifest.sha256,
          notarized: manifest.notarized,
          minMacos: manifest.minMacos,
          arch: manifest.arch,
        },
      },
      { headers: NO_INDEX_HEADERS },
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "download_signing_unavailable" },
      { status: 503, headers: NO_INDEX_HEADERS },
    );
  }
}
