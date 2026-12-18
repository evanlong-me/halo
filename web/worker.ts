import openNextHandler from "./.open-next/worker.js";

// Re-export OpenNext Durable Objects alongside our custom UpdateBroadcastHub DO.
export { BucketCachePurge, DOQueueHandler, DOShardedTagCache } from "./.open-next/worker.js";
export { UpdateBroadcastHub } from "./lib/update-hub.ts";

const DEFAULT_UPDATE_HUB_NAME = "halo-stable";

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

    return openNextHandler.fetch(request, env, ctx);
  },
};

export default worker;
