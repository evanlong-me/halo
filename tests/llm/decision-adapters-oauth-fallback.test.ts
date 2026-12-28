import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { callDecisionModel } from "../../src/llm/decision/client";

const CHOICES = [
  { id: "progress_ok", label: "Action progressed cleanly" },
  { id: "stalled_retry", label: "No visual change, retry" },
  { id: "escalate_to_brain", label: "Escalate to full planner" },
] as const;

test("decision adapters handle ChatGPT OAuth 401 refresh + empty Content-Type SSE, Copilot 401 refresh, and Gemini/OpenAI parameter fallbacks", async () => {
  const {
    importCodexLocalAuth,
    resetOAuthAdaptersForTest,
    setOAuthAdaptersForTest,
    setOAuthVaultIoEnabledForTests,
    startGitHubCopilotDeviceLogin,
  } = await import("../../src/llm/auth/oauth");
  const { getProviderCreds, setProviderPlan } = await import("../../src/llm/providers");

  setOAuthVaultIoEnabledForTests(false);
  resetOAuthAdaptersForTest();

  const b64u = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  const makeJwt = (tag: string) =>
    `${b64u({ alg: "RS256" })}.${b64u({
      email: "dec@example.com",
      exp: Math.floor(Date.now() / 1000) + 3600,
      "https://api.openai.com/auth": {
        chatgpt_account_id: `acct_${tag}`,
        chatgpt_plan_type: "plus",
      },
    })}.sig`;

  const oldJwt = makeJwt("old");
  const freshJwt = makeJwt("fresh");
  let copilotExchangeCount = 0;

  setOAuthAdaptersForTest({
    openExternalUrl: async () => undefined,
    keychainGet: async () => null,
    keychainSet: async () => undefined,
    keychainDelete: async () => undefined,
    sleepMs: async () => undefined,
    readCodexAuth: async () => ({
      exists: true,
      path: "/tmp/codex.json",
      accessToken: oldJwt,
      refreshToken: "rt_dec_1",
      accountId: "acct_old",
    }),
    fetchFn: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("auth.openai.com/oauth/token")) {
        return new Response(
          JSON.stringify({ access_token: freshJwt, refresh_token: "rt_dec_2", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("github.com/login/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "dc_dec",
            user_code: "DEC-1234",
            verification_uri: "https://github.com/login/device",
            expires_in: 600,
            interval: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("github.com/login/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "ghu_dec" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("api.github.com/user")) {
        return new Response(JSON.stringify({ login: "dec-tester" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("api.github.com/copilot_internal/v2/token")) {
        copilotExchangeCount += 1;
        return new Response(
          JSON.stringify({
            token: `tid=copilot_sess_${copilotExchangeCount}`,
            expires_at: Math.floor(Date.now() / 1000) + 1800,
            sku: "copilot_for_individuals",
            endpoints: { api: "https://api.githubcopilot.com" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch,
  });

  await importCodexLocalAuth();
  await startGitHubCopilotDeviceLogin({ autoOpenBrowser: false });
  setProviderPlan("openai", "chatgpt_oauth");

  const origFetch = globalThis.fetch;
  try {
    // 1. ChatGPT OAuth Responses decision: 401 -> refreshes token -> parses empty-Content-Type SSE cleanly
    const seenAuths: string[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      seenAuths.push(hdrs.Authorization ?? "");
      if (seenAuths.length === 1) {
        return new Response(JSON.stringify({ detail: "token expired" }), { status: 401 });
      }
      const sse = [
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "A" })}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 30, output_tokens: 1, total_tokens: 31 } } })}\n\n`,
      ].join("");
      return new Response(sse, { status: 200 });
    }) as typeof fetch;

    const oa = getProviderCreds("openai");
    const codexDec = await callDecisionModel(
      { preset: oa.preset, creds: oa.creds, model: "gpt-6-luna" },
      { stateText: "state", question: "choose", choices: CHOICES },
    );
    expect(codexDec.fallbackUsed).toBe(false);
    expect(codexDec.choiceId).toBe("progress_ok");
    expect(codexDec.protocol).toBe("openai-responses");
    expect(seenAuths[0]).toBe(`Bearer ${oldJwt}`);
    expect(seenAuths[1]).toBe(`Bearer ${freshJwt}`);

    // 2. Copilot OAuth decision: 401 -> refreshes session token -> injects vision header & falls back to max_completion_tokens
    let copilotCalls = 0;
    let lastCopilotHeaders: Record<string, string> = {};
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      copilotCalls += 1;
      lastCopilotHeaders = (init?.headers ?? {}) as Record<string, string>;
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (copilotCalls === 1) {
        return new Response("unauthorized", { status: 401 });
      }
      if ("logprobs" in payload || "temperature" in payload) {
        return new Response(JSON.stringify({ error: { message: "Unsupported parameter" } }), { status: 400 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "B" } }],
          usage: { prompt_tokens: 20, completion_tokens: 1, total_tokens: 21 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const cop = getProviderCreds("github_copilot");
    const copDec = await callDecisionModel(
      { preset: cop.preset, creds: cop.creds, model: "gpt-6-luna" },
      { stateText: "state", frameBase64: "AAAA", question: "choose", choices: CHOICES },
    );
    expect(copDec.fallbackUsed).toBe(false);
    expect(copDec.choiceId).toBe("stalled_retry");
    expect(lastCopilotHeaders.Authorization).toBe("Bearer tid=copilot_sess_2");
    expect(lastCopilotHeaders["Copilot-Vision-Request"]).toBe("true");

    // 3. Gemini Enum fallback drops thinkingConfig cleanly on HTTP 400
    const seenGeminiBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenGeminiBodies.push(body);
      if (seenGeminiBodies.length === 1) {
        return new Response(JSON.stringify({ error: { message: "thinkingConfig not supported" } }), { status: 400 });
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "progress_ok" }] } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const gem = getProviderCreds("gemini");
    const gemDec = await callDecisionModel(
      { preset: gem.preset, creds: { ...gem.creds, apiKey: "AIza_test" }, model: "gemini-3.8-flash" },
      { stateText: "state", question: "choose", choices: CHOICES },
    );
    expect(gemDec.fallbackUsed).toBe(false);
    expect(gemDec.choiceId).toBe("progress_ok");
    const retryGenCfg = seenGeminiBodies[1]?.generationConfig as Record<string, unknown> | undefined;
    expect(retryGenCfg && "thinkingConfig" in retryGenCfg).toBe(false);
  } finally {
    globalThis.fetch = origFetch;
    setProviderPlan("openai", "api");
    resetOAuthAdaptersForTest();
  }
});
