import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { callModel, resetThinkingCompatibilityCachesForTest } from "../../src/llm/protocol";
import { importCodexLocalAuth, resetOAuthAdaptersForTest, setOAuthAdaptersForTest, setOAuthVaultIoEnabledForTests, startGitHubCopilotDeviceLogin } from "../../src/llm/auth/oauth";
import { getProviderCreds, setProviderPlan } from "../../src/llm/providers";

test("hardens Codex Responses fallbacks, Copilot vision & OpenCode session headers, and gateway empty/200 errors", async () => {
  const {
    callModel,
    fetchProviderModels,
    resetThinkingCompatibilityCachesForTest,
  } = await import("../../src/llm/protocol");
  const {
    importCodexLocalAuth,
    resetOAuthAdaptersForTest,
    setOAuthAdaptersForTest,
    setOAuthVaultIoEnabledForTests,
    startGitHubCopilotDeviceLogin,
  } = await import("../../src/llm/auth/oauth");
  const {
    getProviderCreds,
    setProviderPlan,
  } = await import("../../src/llm/providers");

  setOAuthVaultIoEnabledForTests(false);
  resetOAuthAdaptersForTest();
  resetThinkingCompatibilityCachesForTest();

  const b64u = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  const sampleAccessJwt = `${b64u({ alg: "RS256" })}.${b64u({
    email: "tester@example.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
    "https://api.openai.com/auth": {
      chatgpt_account_id: "acct_codex_test",
      chatgpt_plan_type: "plus",
    },
  })}.sig`;

  setOAuthAdaptersForTest({
    openExternalUrl: async () => undefined,
    keychainGet: async () => null,
    keychainSet: async () => undefined,
    keychainDelete: async () => undefined,
    readCodexAuth: async () => ({
      exists: true,
      path: "/tmp/codex-auth.json",
      accessToken: sampleAccessJwt,
      refreshToken: "rt_test",
      accountId: "acct_codex_test",
    }),
    sleepMs: async () => undefined,
    fetchFn: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("github.com/login/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "dc_1",
            user_code: "TEST-9999",
            verification_uri: "https://github.com/login/device",
            expires_in: 600,
            interval: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("github.com/login/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "ghu_copilot_test" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("api.github.com/user")) {
        return new Response(JSON.stringify({ login: "copilot-tester" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("api.github.com/copilot_internal/v2/token")) {
        return new Response(
          JSON.stringify({
            token: "tid=copilot_sess_1",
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
    // 1. Codex Responses API: recovers text from response.completed.response.output and retries once without reasoning on response.incomplete
    const seenBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenBodies.push(parsed);
      if (seenBodies.length === 1) {
        const incompleteSse = `event: response.incomplete\ndata: ${JSON.stringify({
          type: "response.incomplete",
          response: { incomplete_details: { reason: "max_output_tokens" } },
        })}\n\n`;
        return new Response(incompleteSse, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      const completedOnlySse = `event: response.completed\ndata: ${JSON.stringify({
        type: "response.completed",
        response: {
          output: [
            { type: "message", content: [{ type: "output_text", text: "从 completed 恢复成功" }] },
          ],
          usage: { input_tokens: 50, output_tokens: 12, total_tokens: 62 },
        },
      })}\n\n`;
      return new Response(completedOnlySse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    const oa = getProviderCreds("openai");
    const oaCreds = { ...oa.creds, model: "gpt-6.1-terra" };
    const recovered = await callModel({
      preset: oa.preset,
      creds: oaCreds,
      systemPrompt: "You are Halo.",
      messages: [{ role: "user", text: "你好" }],
      tools: [],
      thinkingLevelOverride: "medium",
    });
    expect(seenBodies.length).toBe(2);
    expect(seenBodies[0].reasoning).toEqual({ effort: "medium" });
    expect("reasoning" in seenBodies[1]).toBe(false);
    expect(recovered.text).toBe("从 completed 恢复成功");
    expect(recovered.usage?.outputTokens).toBe(12);

    // 2. Codex Responses API: never silently returns empty text on HTTP 200 HTML/empty body
    globalThis.fetch = (async () =>
      new Response("<html>challenge</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      })) as typeof fetch;
    await expect(
      callModel({
        preset: oa.preset,
        creds: oaCreds,
        systemPrompt: "You are Halo.",
        messages: [{ role: "user", text: "你好" }],
        tools: [],
      }),
    ).rejects.toThrow("空响应");

    // 3. Codex OAuth live model catalog sync uses chatgpt.com/backend-api/codex/models
    let codexModelsUrl = "";
    globalThis.fetch = (async (url: string | URL | Request) => {
      codexModelsUrl = String(url);
      return new Response(
        JSON.stringify({
          models: [
            {
              slug: "gpt-6.1-terra",
              display_name: "GPT-6.1 Terra",
              visibility: "list",
              supported_in_api: true,
              input_modalities: ["text", "image"],
            },
            {
              slug: "hidden-internal",
              visibility: "hide",
              supported_in_api: true,
              input_modalities: ["text"],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    const codexModels = await fetchProviderModels(oa.preset, oa.creds);
    expect(codexModelsUrl).toContain("https://chatgpt.com/backend-api/codex/models?client_version=0.179.0");
    expect(codexModels.map((m) => m.id)).toEqual(["gpt-6.1-terra"]);
    expect(codexModels[0]?.capabilities.vision).toBe(true);

    // 4. GitHub Copilot: auto-injects Copilot-Vision-Request header ONLY when images are present
    const copilotHeadersLog: Array<Record<string, string>> = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      copilotHeadersLog.push((init?.headers as Record<string, string>) ?? {});
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "收到" } }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    const cop = getProviderCreds("github_copilot");
    await callModel({
      preset: cop.preset,
      creds: cop.creds,
      systemPrompt: "You are Halo.",
      messages: [
        {
          role: "user",
          text: "看屏幕",
          images: [{ base64: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" }],
        },
      ],
      tools: [],
    });
    await callModel({
      preset: cop.preset,
      creds: cop.creds,
      systemPrompt: "You are Halo.",
      messages: [{ role: "user", text: "纯文本" }],
      tools: [],
    });
    expect(copilotHeadersLog[0]["Copilot-Vision-Request"]).toBe("true");
    expect(copilotHeadersLog[1]["Copilot-Vision-Request"]).toBeUndefined();

    // 5. OpenCode Go: auto-injects x-opencode-session / x-opencode-request / x-opencode-client and omits reasoning_effort on minimal for non-OpenAI models
    setProviderPlan("opencode", "go");
    let ocHeaders: Record<string, string> = {};
    let ocBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      ocHeaders = (init?.headers as Record<string, string>) ?? {};
      ocBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "OK" } }],
          usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    const oc = getProviderCreds("opencode");
    await callModel({
      preset: oc.preset,
      creds: { ...oc.creds, apiKey: "sk-opencode-test", model: "deepseek-v4.1-flash" },
      systemPrompt: "You are Halo.",
      messages: [{ role: "user", text: "hi" }],
      tools: [],
      thinkingLevelOverride: "minimal",
    });
    expect(ocHeaders["x-opencode-session"]).toMatch(/^ses_halo_/);
    expect(ocHeaders["x-opencode-request"]).toMatch(/^req_halo_/);
    expect(ocHeaders["x-opencode-client"]).toBe("cli");
    expect("reasoning_effort" in ocBody).toBe(false);

    // 6. Gateways: string `{"error":"..."}` (Synthetic/Chutes) and HTTP 200 `{ error }` & SSE `chunk.error` throw real errors
    const syn = getProviderCreds("synthetic");
    const synCreds = { ...syn.creds, apiKey: "syn_test_key" };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "Authorization header required." }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    await expect(
      callModel({
        preset: syn.preset,
        creds: synCreds,
        systemPrompt: "You are Halo.",
        messages: [{ role: "user", text: "hi" }],
        tools: [],
      }),
    ).rejects.toThrow("Authorization header required.");

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ error: { message: "Upstream model overloaded" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    await expect(
      callModel({
        preset: syn.preset,
        creds: synCreds,
        systemPrompt: "You are Halo.",
        messages: [{ role: "user", text: "hi" }],
        tools: [],
      }),
    ).rejects.toThrow("Upstream model overloaded");

    globalThis.fetch = (async () =>
      new Response(
        `data: ${JSON.stringify({ error: { message: "Provider rate limit hit" } })}\n\n`,
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      )) as typeof fetch;
    await expect(
      callModel({
        preset: syn.preset,
        creds: synCreds,
        systemPrompt: "You are Halo.",
        messages: [{ role: "user", text: "hi" }],
        tools: [],
        onTextDelta: () => undefined,
      }),
    ).rejects.toThrow("额度不足");
  } finally {
    globalThis.fetch = origFetch;
    setProviderPlan("openai", "api");
    resetThinkingCompatibilityCachesForTest();
    resetOAuthAdaptersForTest();
  }
});
