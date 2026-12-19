import { NextResponse } from "next/server";
import { evaluateBetaEligibility, getBoundDeviceForMember } from "@/lib/beta-auth";
import {
  detectRequestCountry,
  getAvailableDownloadRoutes,
  loadBetaInstallerManifest,
} from "@/lib/beta-download";
import {
  getBetaConfigAsync,
  getD1BindingAsync,
  getUpdatesBucketBindingAsync,
} from "@/lib/edge-cache";
import { extractWaitlistToken, getMemberByAuthToken } from "@/lib/waitlist-db";

export const dynamic = "force-dynamic";

const NO_INDEX_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
} as const;

export async function GET(request: Request): Promise<NextResponse> {
  const [db, bucket, betaConfig] = await Promise.all([
    getD1BindingAsync(),
    getUpdatesBucketBindingAsync(),
    getBetaConfigAsync(),
  ]);

  const country = detectRequestCountry(request);
  const { recommendedRoute, routes } = getAvailableDownloadRoutes(country, betaConfig);
  const manifest = await loadBetaInstallerManifest(bucket);

  const token = extractWaitlistToken(request);
  const member = db && token ? await getMemberByAuthToken(db, token) : null;
  const eligibility = member
    ? evaluateBetaEligibility(member, betaConfig.eligibleLimit)
    : null;
  const boundDevice =
    db && member ? await getBoundDeviceForMember(db, member.id).catch(() => null) : null;

  return NextResponse.json(
    {
      ok: true,
      authenticated: Boolean(member),
      betaLimit: betaConfig.eligibleLimit,
      country,
      recommendedRoute,
      routes,
      installer: manifest
        ? {
            version: manifest.version,
            build: manifest.build,
            publishedAt: manifest.publishedAt,
            filename: manifest.filename,
            format: manifest.format,
            sizeBytes: manifest.sizeBytes,
            sha256: manifest.sha256,
            minMacos: manifest.minMacos,
            arch: manifest.arch,
            notarized: manifest.notarized,
            notes: manifest.notes,
          }
        : null,
      member: member && eligibility
        ? {
            position: member.position,
            maskedEmail: member.maskedEmail,
            betaEligible: eligibility.eligible,
            betaReason: eligibility.reason,
            boundDevice: boundDevice
              ? {
                  deviceName: boundDevice.deviceName,
                  boundAt: boundDevice.boundAt,
                  lastSeenAt: boundDevice.lastSeenAt,
                }
              : null,
          }
        : null,
    },
    { headers: NO_INDEX_HEADERS },
  );
}
