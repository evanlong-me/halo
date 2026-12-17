import { getUpdatesBucketBindingAsync } from "@/lib/edge-cache";
import {
  inferUpdateCacheControl,
  inferUpdateContentType,
  parseByteRangeHeader,
  sanitizeUpdateKey,
} from "@/lib/updates";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ path?: string[] }>;
}

function buildCommonHeaders(
  key: string,
  size: number,
  etag?: string,
  contentTypeOverride?: string,
): Headers {
  const headers = new Headers();
  headers.set("Content-Type", contentTypeOverride || inferUpdateContentType(key));
  headers.set("Cache-Control", inferUpdateCacheControl(key));
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(size));
  headers.set("X-Robots-Tag", "noindex, nofollow");
  if (etag) {
    headers.set("ETag", etag);
  }
  return headers;
}

export async function HEAD(_request: Request, context: RouteContext): Promise<Response> {
  const { path } = await context.params;
  const key = sanitizeUpdateKey(path);
  if (!key) {
    return new Response(null, { status: 400 });
  }

  const bucket = await getUpdatesBucketBindingAsync();
  if (!bucket) {
    return new Response(null, { status: 503 });
  }

  const meta = await bucket.head(key);
  if (!meta) {
    return new Response(null, { status: 404 });
  }

  const headers = buildCommonHeaders(
    key,
    meta.size,
    meta.httpEtag ?? meta.etag,
    meta.httpMetadata?.contentType,
  );
  return new Response(null, { status: 200, headers });
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const { path } = await context.params;
  const key = sanitizeUpdateKey(path);
  if (!key) {
    return new Response("Invalid update artifact path", { status: 400 });
  }

  const bucket = await getUpdatesBucketBindingAsync();
  if (!bucket) {
    return new Response("Updates storage unavailable", { status: 503 });
  }

  const rangeHeader = request.headers.get("range");
  if (rangeHeader) {
    const meta = await bucket.head(key);
    if (!meta) {
      return new Response("Not Found", { status: 404 });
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
      const headers = buildCommonHeaders(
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
    return new Response("Not Found", { status: 404 });
  }

  const headers = buildCommonHeaders(
    key,
    obj.size,
    obj.httpEtag ?? obj.etag,
    obj.httpMetadata?.contentType,
  );
  return new Response(obj.body, { status: 200, headers });
}
