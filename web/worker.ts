import openNextHandler from "./.open-next/worker.js";

// Re-export OpenNext Durable Objects alongside our custom UpdateBroadcastHub DO.
export { BucketCachePurge, DOQueueHandler, DOShardedTagCache } from "./.open-next/worker.js";
export { UpdateBroadcastHub } from "./lib/update-hub.ts";

const DEFAULT_UPDATE_HUB_NAME = "halo-stable";
const CACHEABLE_HTML_PATHS = new Set([
  "/zh",
  "/en",
  "/zh/privacy",
  "/en/privacy",
  "/zh/terms",
  "/en/terms",
]);
const NEXT_DYNAMIC_HEADERS = [
  "rsc",
  "next-router-prefetch",
  "next-router-state-tree",
  "next-router-segment-prefetch",
  "next-action",
];

function isCacheablePublicHtmlRequest(request: Request, url: URL): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (url.search !== "") return false;
  if (!CACHEABLE_HTML_PATHS.has(url.pathname)) return false;
  for (const header of NEXT_DYNAMIC_HEADERS) {
    if (request.headers.has(header)) return false;
  }
  return true;
}

const worker: ExportedHandler<CloudflareEnv> = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/updates/events") {
      const hubNs = env.UPDATE_HUB;
      if (!hubNs) {
        return Response.json(
          { ok: false, error: "update_hub_unavailable" },
          { status: 503, headers: { "Cache-Control": "no-store" } },
        );
      }
      const stub = hubNs.getByName(DEFAULT_UPDATE_HUB_NAME);
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        return stub.fetch(request);
      }
      if (request.method === "GET") {
        return stub.fetch(new Request("https://hub.internal/status", { method: "GET" }));
      }
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { Allow: "GET" },
      });
    }

    if (isCacheablePublicHtmlRequest(request, url)) {
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheKey = new Request(url.origin + url.pathname, { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set("X-Halo-Edge-Cache", "HIT");
        return new Response(request.method === "HEAD" ? null : cached.body, {
          status: cached.status,
          headers: hitHeaders,
        });
      }

      const res = await openNextHandler.fetch(request, env, ctx);
      const contentType = res.headers.get("content-type") ?? "";
      if (res.status === 200 && contentType.includes("text/html")) {
        const headers = new Headers(res.headers);
        headers.set("Cache-Control", "public, max-age=300, stale-while-revalidate=86400");
        headers.set("CDN-Cache-Control", "public, max-age=3600, stale-while-revalidate=604800");
        headers.set("X-Halo-Edge-Cache", "MISS");

        if (request.method === "GET") {
          const body = await res.arrayBuffer();
          const toCache = new Response(body, { status: res.status, headers });
          ctx.waitUntil(cache.put(cacheKey, toCache.clone()));
          return new Response(body, { status: res.status, headers });
        }

        return new Response(null, { status: res.status, headers });
      }
      return res;
    }

    return openNextHandler.fetch(request, env, ctx);
  },
};

export default worker;
