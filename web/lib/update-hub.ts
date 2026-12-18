import { DurableObject } from "cloudflare:workers";
import {
  DEFAULT_MANIFEST_URL,
  parseManifestToReleaseEvent,
  type UpdateHubServerMessage,
  type UpdateReleaseEvent,
} from "./update-events";

interface UpdateHubEnv {
  UPDATES_BUCKET?: R2Bucket;
}

interface HubSocketAttachment {
  connectedAt: string;
  clientVersion: string | null;
  clientBuild: string | null;
  platform: string | null;
}

const LATEST_RELEASE_ROW_KEY = "latest_release";

export class UpdateBroadcastHub extends DurableObject<UpdateHubEnv> {
  private cachedLatest: UpdateReleaseEvent | null | undefined = undefined;

  constructor(ctx: DurableObjectState, env: UpdateHubEnv) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS hub_state (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
    });
    // Let Cloudflare's edge handle keepalive pings without waking the Durable Object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  private readPersistedLatest(): UpdateReleaseEvent | null {
    if (this.cachedLatest !== undefined) {
      return this.cachedLatest;
    }
    const rows = this.ctx.storage.sql
      .exec<{ value: string }>("SELECT value FROM hub_state WHERE key = ?", LATEST_RELEASE_ROW_KEY)
      .toArray();
    if (rows.length === 0) {
      this.cachedLatest = null;
      return null;
    }
    try {
      const parsed = JSON.parse(rows[0].value) as UpdateReleaseEvent;
      this.cachedLatest = parsed && parsed.type === "release" ? parsed : null;
      return this.cachedLatest;
    } catch {
      this.cachedLatest = null;
      return null;
    }
  }

  private persistLatest(event: UpdateReleaseEvent): void {
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      `INSERT INTO hub_state (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      LATEST_RELEASE_ROW_KEY,
      JSON.stringify(event),
      now,
    );
    this.cachedLatest = event;
  }

  private async loadLatestFromR2(): Promise<UpdateReleaseEvent | null> {
    const bucket = this.env.UPDATES_BUCKET;
    if (!bucket) return null;
    try {
      const obj = await bucket.get("latest.json");
      if (!obj) return null;
      const manifest = (await obj.json()) as unknown;
      const event = parseManifestToReleaseEvent(manifest, {
        source: "manifest_sync",
        etag: obj.httpEtag ?? obj.etag ?? null,
        publishedAt: obj.uploaded?.toISOString() ?? new Date().toISOString(),
        manifestUrl: DEFAULT_MANIFEST_URL,
      });
      if (event) {
        this.persistLatest(event);
      }
      return event;
    } catch {
      return null;
    }
  }

  private async ensureLatestRelease(): Promise<UpdateReleaseEvent | null> {
    const stored = this.readPersistedLatest();
    if (stored) return stored;
    return this.loadLatestFromR2();
  }

  private broadcastMessage(msg: UpdateHubServerMessage): {
    delivered: number;
    connectedClients: number;
  } {
    const payload = JSON.stringify(msg);
    const sockets = this.ctx.getWebSockets("updates");
    let delivered = 0;
    for (const ws of sockets) {
      try {
        ws.send(payload);
        delivered += 1;
      } catch {
        try {
          ws.close(1011, "send_failed");
        } catch {
          // Ignore already-closed sockets.
        }
      }
    }
    return { delivered, connectedClients: sockets.length };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const connectedAt = new Date().toISOString();

      this.ctx.acceptWebSocket(server, ["updates"]);
      const attachment: HubSocketAttachment = {
        connectedAt,
        clientVersion: url.searchParams.get("v"),
        clientBuild: url.searchParams.get("b"),
        platform: url.searchParams.get("platform"),
      };
      server.serializeAttachment(attachment);

      const latest = await this.ensureLatestRelease();
      const hello: UpdateHubServerMessage = {
        type: "hello",
        connectedAt,
        latest,
      };
      try {
        server.send(JSON.stringify(hello));
      } catch {
        // Ignore immediate disconnect.
      }

      return new Response(null, {
        status: 101,
        webSocket: client,
      });
    }

    if (request.method === "POST" && url.pathname === "/broadcast") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return Response.json({ ok: false, error: "invalid_json" }, { status: 400 });
      }
      const event = body as UpdateReleaseEvent | null;
      if (!event || event.type !== "release" || !event.releaseKey || !event.version) {
        return Response.json({ ok: false, error: "invalid_release_event" }, { status: 400 });
      }

      this.persistLatest(event);
      const stats = this.broadcastMessage({ type: "release", event });
      return Response.json({
        ok: true,
        event,
        delivered: stats.delivered,
        connectedClients: stats.connectedClients,
      });
    }

    if (request.method === "GET" && url.pathname === "/status") {
      const latest = await this.ensureLatestRelease();
      const connectedClients = this.ctx.getWebSockets("updates").length;
      return Response.json(
        {
          ok: true,
          protocol: "websocket",
          connectedClients,
          latest,
        },
        {
          headers: {
            "Cache-Control": "no-store",
          },
        },
      );
    }

    return new Response("Not Found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const text = typeof message === "string" ? message.trim() : "";
    if (!text) return;
    if (text === "ping") {
      try {
        ws.send("pong");
      } catch {
        // Ignore send errors.
      }
      return;
    }
    if (text === "sync") {
      const latest = await this.ensureLatestRelease();
      const msg: UpdateHubServerMessage = {
        type: "hello",
        connectedAt: new Date().toISOString(),
        latest,
      };
      try {
        ws.send(JSON.stringify(msg));
      } catch {
        // Ignore send errors.
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed by runtime.
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "socket_error");
    } catch {
      // Ignore already-closed sockets.
    }
  }
}
