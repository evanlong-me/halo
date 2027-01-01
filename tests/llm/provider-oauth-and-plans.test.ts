import "../helpers/test-utils";
import { expect, open, test } from "nsh/test";
import { callModel } from "../../src/llm/protocol";
import { formatOpenAIResponsesInput } from "../../src/llm/protocol";
import { importCodexLocalAuth, isOAuthProviderConnected, oauthSessions, parseOpenAiJwtClaims, resetOAuthAdaptersForTest, resolveOAuthRequestAuth, setOAuthAdaptersForTest, signOutOAuthProvider, startGitHubCopilotDeviceLogin, startOpenAiOAuthLogin } from "../../src/llm/auth/oauth";
import { PROVIDERS, getProviderCreds, hasProviderAuth, isProviderUsingOAuth, resolveEffectiveBaseUrl, resolveEffectivePlanHeaders, resolveEffectiveProtocol, setProviderPlan } from "../../src/llm/providers";

test("supports ChatGPT OAuth + OpenAI Responses API, GitHub Copilot Device Flow, OpenCode, and domestic Token/Coding Plans while excluding Claude & Gemini subscriptions", async () => {
  resetOAuthAdaptersForTest();
  const vault = new Map<string, string>();

  const makeJwt = (payload: Record<string, unknown>) => {
    const enc = (obj: Record<string, unknown>) =>
      btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    return `${enc({ alg: "none", typ: "JWT" })}.${enc(payload)}.sig`;
  };

  // 1. Claude & Gemini strictly remain API-key-only (no OAuth subscription modes)
  const anthropicPreset = PROVIDERS.find((p) => p.id === "anthropic")!;
  const geminiPreset = PROVIDERS.find((p) => p.id === "gemini")!;
  expect(anthropicPreset.authKind).toBeUndefined();
  expect(anthropicPreset.plans).toBeUndefined();
  expect(geminiPreset.authKind).toBeUndefined();
  expect(geminiPreset.plans).toBeUndefined();

  // 2. Domestic Token/Coding Plan & OpenCode plan switching updates baseUrl and plan headers cleanly
  setProviderPlan("qwen", "token_plan");
  expect(resolveEffectiveBaseUrl(getProviderCreds("qwen").preset, getProviderCreds("qwen").creds)).toBe(
    "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
  );
  setProviderPlan("qwen", "coding_cn");
  expect(resolveEffectiveBaseUrl(getProviderCreds("qwen").preset, getProviderCreds("qwen").creds)).toBe(
    "https://coding.dashscope.aliyuncs.com/v1",
  );
  setProviderPlan("zhipu", "coding_cn");
  expect(resolveEffectiveBaseUrl(getProviderCreds("zhipu").preset, getProviderCreds("zhipu").creds)).toBe(
    "https://open.bigmodel.cn/api/coding/paas/v4",
  );
  setProviderPlan("kimi", "coding_cn");
  expect(resolveEffectiveBaseUrl(getProviderCreds("kimi").preset, getProviderCreds("kimi").creds)).toBe(
    "https://api.kimi.com/coding/v1",
  );
  expect(
    resolveEffectivePlanHeaders(getProviderCreds("kimi").preset, getProviderCreds("kimi").creds)[
      "X-Client-Name"
    ],
  ).toBe("claude-code");
  setProviderPlan("doubao", "coding");
  expect(resolveEffectiveBaseUrl(getProviderCreds("doubao").preset, getProviderCreds("doubao").creds)).toBe(
    "https://ark.cn-beijing.volces.com/api/coding/v3",
  );
  setProviderPlan("opencode", "go");
  expect(resolveEffectiveBaseUrl(getProviderCreds("opencode").preset, getProviderCreds("opencode").creds)).toBe(
    "https://opencode.ai/zen/go/v1",
  );
  setProviderPlan("opencode", "zen");
  expect(resolveEffectiveBaseUrl(getProviderCreds("opencode").preset, getProviderCreds("opencode").creds)).toBe(
    "https://opencode.ai/inference/openai/v1",
  );

  // 3. OpenAI ChatGPT OAuth PKCE flow + JWT claim parsing + Responses API SSE streaming
  const sampleAccessJwt = makeJwt({
    email: "alice@example.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
    "https://api.openai.com/auth": {
      chatgpt_account_id: "acct_chatgpt_99",
      chatgpt_plan_type: "pro",
    },
  });
  const parsedClaims = parseOpenAiJwtClaims(sampleAccessJwt);
  expect(parsedClaims.email).toBe("alice@example.com");
  expect(parsedClaims.accountId).toBe("acct_chatgpt_99");
  expect(parsedClaims.planLabel).toBe("Pro");

  let openedAuthUrl = "";
  setOAuthAdaptersForTest({
    openExternalUrl: async (url) => {
      openedAuthUrl = url;
    },
    keychainGet: async (k) => vault.get(k) ?? null,
    keychainSet: async (k, v) => {
      vault.set(k, v);
    },
    keychainDelete: async (k) => {
      vault.delete(k);
    },
    pkceGenerate: async () => ({
      verifier: "test_verifier_1234567890",
      challenge: "test_challenge_s256",
      state: "test_state_xyz",
    }),
    loopbackStart: async () => ({
      ok: true,
      sessionId: 7,
      port: 1455,
      redirectUri: "http://localhost:1455/auth/callback",
    }),
    loopbackPoll: async () => ({
      status: "done",
      sessionId: 7,
      code: "code_from_chatgpt",
      state: "test_state_xyz",
    }),
    loopbackCancel: async () => undefined,
    readCodexAuth: async () => ({
      exists: true,
      path: "/Users/test/.codex/auth.json",
      accessToken: sampleAccessJwt,
      refreshToken: "rt_codex_local",
      accountId: "acct_chatgpt_99",
    }),
    sleepMs: async () => undefined,
    fetchFn: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("auth.openai.com/oauth/token")) {
        return new Response(
          JSON.stringify({
            access_token: sampleAccessJwt,
            refresh_token: "rt_openai_1",
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("github.com/login/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "dev_code_1",
            user_code: "ABCD-1234",
            verification_uri: "https://github.com/login/device",
            expires_in: 600,
            interval: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("github.com/login/oauth/access_token")) {
        return new Response(
          JSON.stringify({ access_token: "ghu_test_copilot_token" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("api.github.com/user")) {
        return new Response(JSON.stringify({ login: "halo-dev" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("api.github.com/copilot_internal/v2/token")) {
        return new Response(
          JSON.stringify({
            token: "tid=copilot_session_abc",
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

  const loginRes = await startOpenAiOAuthLogin();
  expect(loginRes.ok).toBe(true);
  expect(openedAuthUrl).toContain("auth.openai.com/oauth/authorize");
  expect(openedAuthUrl).toContain("code_challenge=test_challenge_s256");
  expect(isOAuthProviderConnected("openai")).toBe(true);
  expect(oauthSessions().openai.planLabel).toBe("Pro");
  expect(oauthSessions().openai.accountLabel).toBe("al***e@example.com");

  setProviderPlan("openai", "chatgpt_oauth");
  expect(isProviderUsingOAuth(getProviderCreds("openai").preset, getProviderCreds("openai").creds)).toBe(
    true,
  );
  expect(
    resolveEffectiveProtocol(getProviderCreds("openai").preset, getProviderCreds("openai").creds),
  ).toBe("openai-responses");
  expect(hasProviderAuth("openai")).toBe(true);

  // Verify Responses API input serialization preserves images + function calls + outputs
  const respInput = formatOpenAIResponsesInput(
    [
      {
        role: "user",
        text: "看看截图",
        images: [{ base64: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" }],
      },
      {
        role: "assistant",
        text: "我点击一下",
        toolCalls: [{ id: "call_1", name: "mouse_click", arguments: { x: 100, y: 200 } }],
      },
      { role: "tool", toolCallId: "call_1", toolName: "mouse_click", content: '{"ok":true}' },
    ],
    "Frontmost: Safari",
  );
  expect(respInput.some((i) => i.type === "function_call" && i.call_id === "call_1")).toBe(true);
  expect(respInput.some((i) => i.type === "function_call_output" && i.call_id === "call_1")).toBe(
    true,
  );

  // Verify live SSE execution through callModel -> chatgpt.com/backend-api/codex/responses
  const origFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  try {
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      const ssePayload = [
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "好的，" })}\n\n`,
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "马上点。" })}\n\n`,
        `event: response.output_item.added\ndata: ${JSON.stringify({ type: "response.output_item.added", output_index: 1, item: { type: "function_call", id: "fc_1", call_id: "call_r1", name: "mouse_click", arguments: "" } })}\n\n`,
        `event: response.function_call_arguments.delta\ndata: ${JSON.stringify({ type: "response.function_call_arguments.delta", output_index: 1, item_id: "fc_1", delta: '{"x":42,"y":84}' })}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 120, output_tokens: 18, total_tokens: 138, input_tokens_details: { cached_tokens: 40 } } } })}\n\n`,
      ].join("");
      return new Response(ssePayload, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    const streamedDeltas: string[] = [];
    const readyTools: string[] = [];
    const { preset: oaPreset, creds: oaCreds } = getProviderCreds("openai");
    const modelRes = await callModel({
      preset: oaPreset,
      creds: oaCreds,
      systemPrompt: "You are Halo.",
      messages: [{ role: "user", text: "点一下按钮" }],
      tools: [
        {
          name: "mouse_click",
          description: "click",
          parameters: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } } },
        },
      ],
      onTextDelta: (d) => streamedDeltas.push(d),
      onToolCallReady: (tc) => readyTools.push(tc.name),
    });
    expect(capturedUrl).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(capturedHeaders["chatgpt-account-id"]).toBe("acct_chatgpt_99");
    expect(capturedHeaders.Authorization).toBe(`Bearer ${sampleAccessJwt}`);
    expect(capturedHeaders.originator).toBe("codex_cli_rs");
    expect(capturedHeaders.version).toBe("0.179.0");
    expect(capturedHeaders["User-Agent"]).toBe("codex_cli_rs/0.179.0");
    expect(modelRes.text).toBe("好的，马上点。");
    expect(streamedDeltas.join("")).toBe("好的，马上点。");
    expect(readyTools).toEqual(["mouse_click"]);
    expect(modelRes.toolCalls[0]?.arguments).toEqual({ x: 42, y: 84 });
    expect(modelRes.usage?.cachedTokens).toBe(40);
  } finally {
    globalThis.fetch = origFetch;
  }

  // 4. Codex CLI local import works cleanly
  await signOutOAuthProvider("openai");
  expect(hasProviderAuth("openai")).toBe(false);
  const imported = await importCodexLocalAuth();
  expect(imported.ok).toBe(true);
  expect(hasProviderAuth("openai")).toBe(true);

  // 5. GitHub Copilot OAuth Device Flow + session token exchange
  const copilotLogin = await startGitHubCopilotDeviceLogin({ autoOpenBrowser: false });
  expect(copilotLogin.ok).toBe(true);
  expect(hasProviderAuth("github_copilot")).toBe(true);
  expect(oauthSessions().github_copilot.accountLabel).toBe("@halo-dev");
  const copilotAuth = await resolveOAuthRequestAuth("github_copilot");
  expect(copilotAuth.bearerToken).toBe("tid=copilot_session_abc");
  expect(copilotAuth.extraHeaders["Copilot-Integration-Id"]).toBe("vscode-chat");

  // 6. Minimalist AgentSettingsView progressive disclosure UI verification
  setProviderPlan("openai", "api");
  await signOutOAuthProvider("openai");
  await signOutOAuthProvider("github_copilot");
  const app = await open("./App.tsx", { locale: "zh-CN" });
  await app.press("Agent");

  // OpenAI shows 接入方式 (API 密钥 / ChatGPT 订阅); switching to ChatGPT 订阅 hides API 密钥 input
  expect(app.texts()).toContain("Copilot");
  expect(app.texts()).toContain("OpenCode");
  expect(app.texts()).toContain("接入方式");
  expect(app.texts()).toContain("ChatGPT 订阅");
  await app.press("ChatGPT 订阅");
  const openaiSubTexts = app.texts();
  expect(
    openaiSubTexts.includes("登录 ChatGPT") ||
      (openaiSubTexts.includes("刷新") && openaiSubTexts.includes("退出")),
  ).toBe(true);
  expect(openaiSubTexts).not.toContain("服务地址");

  // GitHub Copilot shows direct 登录 GitHub (or connected 刷新/退出) with zero redundant plan strip
  await app.press("Copilot");
  const copilotTexts = app.texts();
  expect(copilotTexts).toContain("GitHub Copilot");
  expect(
    copilotTexts.includes("登录 GitHub") ||
      (copilotTexts.includes("刷新") && copilotTexts.includes("退出")),
  ).toBe(true);
  expect(copilotTexts).not.toContain("套餐线路");

  // OpenCode & OpenCode-tier peer gateways (Kilo, Synthetic, NanoGPT + progressive disclosure +4)
  expect(app.texts()).toContain("订阅与聚合网关");
  expect(app.texts()).toContain("Kilo");
  expect(app.texts()).toContain("Synthetic");
  expect(app.texts()).toContain("NanoGPT");
  expect(app.texts()).toContain("+4");
  expect(app.texts()).not.toContain("Chutes");

  await app.press("+4");
  expect(app.texts()).toContain("Chutes");
  expect(app.texts()).toContain("Ollama Cloud");
  expect(app.texts()).toContain("Requesty");
  expect(app.texts()).toContain("Vercel");
  expect(app.texts()).toContain("收起");

  await app.press("NanoGPT");
  expect(app.texts()).toContain("包月订阅");
  expect(app.texts()).toContain("按量余额");
  setProviderPlan("nanogpt", "payg");
  expect(resolveEffectiveBaseUrl(getProviderCreds("nanogpt").preset, getProviderCreds("nanogpt").creds)).toBe(
    "https://api.nano-gpt.com/api/v1",
  );
  setProviderPlan("nanogpt", "subscription");
  expect(resolveEffectiveBaseUrl(getProviderCreds("nanogpt").preset, getProviderCreds("nanogpt").creds)).toBe(
    "https://api.nano-gpt.com/api/subscription/v1",
  );

  // Domestic SiliconFlow dual region
  await app.press("硅基流动");
  expect(app.texts()).toContain("硅基流动 (SiliconFlow)");
  setProviderPlan("siliconflow", "intl");
  expect(
    resolveEffectiveBaseUrl(getProviderCreds("siliconflow").preset, getProviderCreds("siliconflow").creds),
  ).toBe("https://api.siliconflow.com/v1");
  setProviderPlan("siliconflow", "cn");

  await app.press("OpenCode");
  expect(app.texts()).toContain("Go 订阅");
  expect(app.texts()).toContain("Zen 按量");

  // Qwen shows 按量 / Coding 国内 / Coding 国际 / Token Plan
  await app.press("千问");
  expect(app.texts()).toContain("Coding 国内");
  expect(app.texts()).toContain("Token Plan");

  // Claude & Gemini strictly exclude subscription OAuth UI
  await app.press("Claude");
  expect(app.texts()).not.toContain("接入方式");
  expect(app.texts()).not.toContain("套餐线路");
  expect(app.texts()).not.toContain("登录 ChatGPT");

  await app.press("Gemini");
  expect(app.texts()).not.toContain("接入方式");
  expect(app.texts()).not.toContain("套餐线路");

  // Restore clean default state
  setProviderPlan("openai", "api");
  setProviderPlan("qwen", "payg");
  setProviderPlan("zhipu", "payg");
  setProviderPlan("kimi", "payg");
  setProviderPlan("doubao", "payg");
  setProviderPlan("opencode", "go");
  resetOAuthAdaptersForTest();
});
