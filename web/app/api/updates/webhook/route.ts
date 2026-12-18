import {
  getUpdateHubBindingAsync,
  getUpdatesBucketBindingAsync,
  getUpdateWebhookSecretAsync,
} from "@/lib/edge-cache";
import {
  DEFAULT_MANIFEST_URL,
  parseManifestToReleaseEvent,
  shouldTriggerBroadcastForGitHubEvent,
  verifyWebhookAuth,
} from "@/lib/update-events";

export const dynamic = "force-dynamic";

const DEFAULT_UPDATE_HUB_NAME = "halo-stable";

export async function POST(request: Request): Promise<Response> {
  const rawBody = await request.text();
  const secret = await getUpdateWebhookSecretAsync();

  const auth = await verifyWebhookAuth(request.headers, rawBody, secret);
  if (!auth.ok) {
    const status = auth.reason === "webhook_secret_not_configured" ? 503 : 401;
    return Response.json(
      { ok: false, error: auth.reason ?? "unauthorized" },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  }

  let payload: unknown = null;
  if (rawBody.trim().length > 0) {
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return Response.json(
        { ok: false, error: "invalid_json" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  const githubEvent = request.headers.get("x-github-event");
  const decision = shouldTriggerBroadcastForGitHubEvent(githubEvent, payload);
  if (decision.isPing) {
    return Response.json(
      { ok: true, pong: true },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!decision.trigger) {
    return Response.json(
      { ok: true, ignored: true, reason: decision.reason },
      { status: 202, headers: { "Cache-Control": "no-store" } },
    );
  }

  const bucket = await getUpdatesBucketBindingAsync();
  if (!bucket) {
    return Response.json(
      { ok: false, error: "updates_bucket_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const manifestObj = await bucket.get("latest.json");
  if (!manifestObj || !manifestObj.body) {
    return Response.json(
      { ok: false, error: "manifest_not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  let manifestJson: unknown;
  try {
    manifestJson = await new Response(manifestObj.body).json();
  } catch {
    return Response.json(
      { ok: false, error: "manifest_invalid_json" },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }

  const event = parseManifestToReleaseEvent(manifestJson, {
    source: githubEvent ? "github_webhook" : "release_script",
    etag: manifestObj.httpEtag ?? manifestObj.etag ?? null,
    publishedAt: new Date().toISOString(),
    manifestUrl: DEFAULT_MANIFEST_URL,
  });
  if (!event) {
    return Response.json(
      { ok: false, error: "manifest_missing_version" },
      { status: 422, headers: { "Cache-Control": "no-store" } },
    );
  }

  const hubNs = await getUpdateHubBindingAsync();
  if (!hubNs) {
    return Response.json(
      { ok: false, error: "update_hub_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const stub = hubNs.getByName(DEFAULT_UPDATE_HUB_NAME);
  const broadcastResp = await stub.fetch("https://hub.internal/broadcast", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
  });

  if (!broadcastResp.ok) {
    return Response.json(
      { ok: false, error: "broadcast_failed", status: broadcastResp.status },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }

  const broadcastResult = (await broadcastResp.json()) as {
    delivered?: number;
    connectedClients?: number;
  };

  return Response.json(
    {
      ok: true,
      reason: decision.reason,
      event,
      delivered: broadcastResult.delivered ?? 0,
      connectedClients: broadcastResult.connectedClients ?? 0,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
