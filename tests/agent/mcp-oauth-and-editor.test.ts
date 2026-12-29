import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import {
  authorizeMcpServer,
  clearMcpOAuthToken,
  discoverMcpOAuthMetadata,
  getValidMcpOAuthAccessToken,
  parseWwwAuthenticateHeader,
  resetMcpOAuthForTest,
  setMcpOAuthAdaptersForTest,
  setMcpOAuthVaultIoEnabledForTests,
  syncMcpServer,
  mcpRuntimeStates,
} from "../../src/agent/tools/mcp";
import {
  formatKeyValueLines,
  parseKeyValueLines,
} from "../../src/ui/settings/assistant/McpServerEditor";

test("parseWwwAuthenticateHeader extracts RFC 9728 resource_metadata and scope", () => {
  const ch = parseWwwAuthenticateHeader(
    'Bearer realm="OAuth", resource_metadata="https://mind.evanlong.me/.well-known/oauth-protected-resource/mcp", scope="mcp:read mcp:write"',
  );
  expect(ch).toEqual({
    resourceMetadataUrl: "https://mind.evanlong.me/.well-known/oauth-protected-resource/mcp",
    scope: "mcp:read mcp:write",
    rawHeader:
      'Bearer realm="OAuth", resource_metadata="https://mind.evanlong.me/.well-known/oauth-protected-resource/mcp", scope="mcp:read mcp:write"',
  });
  expect(parseWwwAuthenticateHeader("")).toBeUndefined();
  expect(parseWwwAuthenticateHeader(null)).toBeUndefined();
});

test("MCP OAuth 2.1 discovers metadata, registers client, exchanges PKCE code, refreshes tokens, and surfaces auth_required", async () => {
  resetMcpOAuthForTest();
  setMcpOAuthVaultIoEnabledForTests(false);
  const vault = new Map<string, string>();
  const origFetch = globalThis.fetch;

  let openedUrl = "";
  let tokenCallCount = 0;
  let mcpAuthHeaders: string[] = [];
  let forceMcp401 = false;

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://mind.example/mcp") {
      const hdrs = new Headers(init?.headers);
      const auth = hdrs.get("Authorization") ?? "";
      mcpAuthHeaders.push(auth);
      if (forceMcp401 || !auth.startsWith("Bearer ")) {
        return new Response("", {
          status: 401,
          headers: {
            "WWW-Authenticate":
              'Bearer realm="OAuth", resource_metadata="https://mind.example/.well-known/oauth-protected-resource/mcp", scope="mcp:read mcp:write"',
          },
        });
      }
      if (auth === "Bearer expired-tok") {
        return new Response("", {
          status: 401,
          headers: {
            "WWW-Authenticate":
              'Bearer realm="OAuth", resource_metadata="https://mind.example/.well-known/oauth-protected-resource/mcp", scope="mcp:read mcp:write"',
          },
        });
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: number };
      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { serverInfo: { name: "Mind", version: "1.0.0" } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            tools: [{ name: "brain_search", description: "Search mind", inputSchema: { type: "object" } }],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url === "https://mind.example/.well-known/oauth-protected-resource/mcp") {
      return new Response(
        JSON.stringify({
          resource: "https://mind.example/mcp",
          authorization_servers: ["https://mind.example"],
          scopes_supported: ["mcp:read", "mcp:write"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url === "https://mind.example/.well-known/oauth-authorization-server") {
      return new Response(
        JSON.stringify({
          issuer: "https://mind.example",
          authorization_endpoint: "https://mind.example/authorize",
          token_endpoint: "https://mind.example/oauth/token",
          registration_endpoint: "https://mind.example/oauth/register",
          scopes_supported: ["mcp:read", "mcp:write", "offline_access"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url === "https://mind.example/oauth/register") {
      return new Response(JSON.stringify({ client_id: "halo-dyn-123" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url === "https://mind.example/oauth/token") {
      tokenCallCount += 1;
      const bodyStr = String(init?.body ?? "");
      if (bodyStr.includes("grant_type=refresh_token")) {
        if (forceMcp401) {
          return new Response(JSON.stringify({ error: "invalid_grant" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            access_token: "fresh-tok-2",
            refresh_token: "refresh-2",
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          access_token: "tok-1",
          refresh_token: "refresh-1",
          expires_in: 3600,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  globalThis.fetch = mockFetch;
  setMcpOAuthAdaptersForTest({
    fetchFn: mockFetch,
    openExternalUrl: async (u) => {
      openedUrl = u;
    },
    keychainGet: async (k) => vault.get(k) ?? null,
    keychainSet: async (k, v) => {
      vault.set(k, v);
    },
    keychainDelete: async (k) => {
      vault.delete(k);
    },
    pkceGenerate: async () => ({
      verifier: "ver-123",
      challenge: "chal-123",
      state: "state-123",
    }),
    loopbackStart: async () => ({
      ok: true,
      sessionId: 99,
      port: 54321,
      redirectUri: "http://localhost:54321/mcp/oauth/callback",
    }),
    loopbackPoll: async () => ({
      status: "done",
      sessionId: 99,
      code: "auth-code-1",
      state: "state-123",
    }),
    loopbackCancel: async () => undefined,
    nowMs: () => 1_000_000,
    sleepMs: async () => undefined,
  });

  try {
    const server = {
      id: "mind_test",
      name: "mind-test",
      transport: "http" as const,
      enabled: true,
      url: "https://mind.example/mcp",
    };

    // 1. Unauthenticated sync transitions directly to auth_required with a single 401 probe
    const st1 = await syncMcpServer(server);
    expect(st1.status).toBe("auth_required");
    expect(st1.authChallenge?.resourceMetadataUrl).toBe(
      "https://mind.example/.well-known/oauth-protected-resource/mcp",
    );
    expect(mcpAuthHeaders.length).toBe(1);

    // 2. Discover metadata & complete full browser OAuth flow
    const meta = await discoverMcpOAuthMetadata(server.url, st1.authChallenge);
    expect(meta.registrationEndpoint).toBe("https://mind.example/oauth/register");

    const authRes = await authorizeMcpServer(server, st1.authChallenge);
    expect(authRes.ok).toBe(true);
    expect(openedUrl).toContain("code_challenge=chal-123");
    expect(openedUrl).toContain("offline_access");
    expect(tokenCallCount).toBe(1);

    // 3. Re-sync now sends Bearer token and connects cleanly
    const st2 = await syncMcpServer(server);
    expect(st2.status).toBe("connected");
    expect(st2.oauthConnected).toBe(true);
    expect(st2.tools.length).toBe(1);
    expect(mcpRuntimeStates()[server.id].status).toBe("connected");

    // 4. Forced refresh swaps token seamlessly
    const refreshed = await getValidMcpOAuthAccessToken(server.id, { forceRefresh: true });
    expect(refreshed).toBe("fresh-tok-2");

    // 5. Permanent revoke clears token and falls back to auth_required
    forceMcp401 = true;
    const st3 = await syncMcpServer(server);
    expect(st3.status).toBe("auth_required");
    expect(await getValidMcpOAuthAccessToken(server.id)).toBeNull();

    await clearMcpOAuthToken(server.id);
  } finally {
    globalThis.fetch = origFetch;
    resetMcpOAuthForTest();
  }
});

test("McpServerEditor key-value helpers parse and format headers and env vars cleanly", () => {
  expect(parseKeyValueLines("X-API-Key: abc123, X-Org: acme\nX-Empty:", ":")).toEqual({
    "X-API-Key": "abc123",
    "X-Org": "acme",
  });
  expect(parseKeyValueLines("API_KEY=sk-1=2\nDEBUG=1", "=")).toEqual({
    API_KEY: "sk-1=2",
    DEBUG: "1",
  });
  expect(formatKeyValueLines({ "X-API-Key": "abc", "X-Org": "acme" }, ":")).toBe(
    "X-API-Key: abc, X-Org: acme",
  );
  expect(formatKeyValueLines({ API_KEY: "sk-1", DEBUG: "1" }, "=")).toBe("API_KEY=sk-1, DEBUG=1");
});
