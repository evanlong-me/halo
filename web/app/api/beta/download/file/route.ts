import { verifySignedDownloadToken } from "@/lib/beta-download";
import { getBetaConfigAsync, getUpdatesBucketBindingAsync } from "@/lib/edge-cache";
import { inferUpdateContentType, parseByteRangeHeader } from "@/lib/updates";

export const dynamic = "force-dynamic";

function buildDownloadHeaders(
  filename: string,
  key: string,
  size: number,
  etag?: string,
  contentTypeOverride?: string,
): Headers {
  const safeFilename = filename.replace(/[^A-Za-z0-9._-]/g, "_");
  const headers = new Headers();
  headers.set("Content-Type", contentTypeOverride || inferUpdateContentType(key));
  headers.set("Content-Disposition", `attachment; filename="${safeFilename}"`);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(size));
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  if (etag) {
    headers.set("ETag", etag);
  }
  return headers;
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (!token) {
    return new Response("Missing download token", { status: 401 });
  }

  const [betaConfig, bucket] = await Promise.all([
    getBetaConfigAsync(),
    getUpdatesBucketBindingAsync(),
  ]);

  if (!betaConfig.downloadSecret) {
    return new Response("Download service not configured", { status: 503 });
  }
  if (!bucket) {
    return new Response("Download storage unavailable", { status: 503 });
  }

  const verified = await verifySignedDownloadToken(token, betaConfig.downloadSecret);
  if (!verified) {
    return new Response("Invalid or expired download link. Please request a new link from Halo.", {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const key = verified.artifactKey;
  const rangeHeader = request.headers.get("range");
  if (rangeHeader) {
    const meta = await bucket.head(key);
    if (!meta) {
      return new Response("Installer artifact not found", { status: 404 });
    }
    const parsed = parseByteRangeHeader(rangeHeader, meta.size);
    if (parsed === "invalid") {
      return new Response("Range Not Satisfiable", {
        status: 416,
        headers: {
          "Content-Range": `bytes */${meta.size}`,
          "Accept-Ranges": "bytes",
        },
      });
    }
    if (parsed) {
      const length = parsed.end - parsed.start + 1;
      const obj = await bucket.get(key, {
        range: { offset: parsed.start, length },
      });
      if (!obj || !obj.body) {
        return new Response("Not Found", { status: 404 });
      }
      const headers = buildDownloadHeaders(
        verified.filename,
        key,
        length,
        obj.httpEtag ?? obj.etag,
        obj.httpMetadata?.contentType,
      );
      headers.set("Content-Range", `bytes ${parsed.start}-${parsed.end}/${meta.size}`);
      return new Response(obj.body, { status: 206, headers });
    }
  }

  const obj = await bucket.get(key);
  if (!obj || !obj.body) {
    return new Response("Installer artifact not found", { status: 404 });
  }

  const headers = buildDownloadHeaders(
    verified.filename,
    key,
    obj.size,
    obj.httpEtag ?? obj.etag,
    obj.httpMetadata?.contentType,
  );
  return new Response(obj.body, { status: 200, headers });
}
