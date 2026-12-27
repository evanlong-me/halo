import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { AsyncSlowBrainCoordinator, parseAsyncPlanJson } from "../../src/agent/decision/async-brain";
import {
  agents,
  createAgent,
  deleteAgent,
  recordSessionTokenUsage,
} from "../../src/agent/memory/sessions";
import {
  extractSpeculativeTargetPoint,
  SpeculativeCursorController,
  type SpeculativeCursorTarget,
} from "../../src/agent/cursor/speculative";
import {
  callDecisionModel,
  computeRestrictedSoftmaxFromLogprobs,
  resolveChoiceFromLetterOrText,
  testDecisionConnection,
} from "../../src/llm/decision/client";
import { extractDecisionUsage } from "../../src/llm/decision/parsers";
import {
  evaluateDecisionModelEligibility,
  evaluateModelForRole,
  evaluateProviderForRole,
  getControlProvider,
  getDecisionProvider,
  inferModelCapabilities,
  PROVIDERS,
  resolveDecisionAdapterMode,
  setDecisionSlotEnabled,
  setDecisionSlotOptions,
  setModelSlot,
  settings,
} from "../../src/llm/providers";

const CHOICES = [
  { id: "progress_ok", label: "Action progressed cleanly" },
  { id: "stalled_retry", label: "No visual change, retry" },
  { id: "escalate_to_brain", label: "Escalate to full planner" },
] as const;


test("callDecisionModel dispatches native Jev /v1/systemone protocol with instructions/criteria and image header", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> = {};

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        answers: {
          decision: {
            type: "choice",
            choice: "progress_ok",
            confidence: 0.91,
            probabilities: {
              progress_ok: 0.91,
              stalled_retry: 0.06,
              escalate_to_brain: 0.03,
            },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const typesafe = PROVIDERS.find((p) => p.id === "typesafe")!;
    const res = await callDecisionModel(
      {
        preset: typesafe,
        creds: {
          apiKey: "ts_test_key",
          model: "jev-latest",
          backgroundModel: "",
          baseUrl: typesafe.defaultBaseUrl,
          visionEnabled: true,
          thinkingLevel: "minimal",
        },
        model: "jev-latest",
      },
      {
        stateText: "GOAL: open settings",
        frameBase64: "AAAA",
        question: "Did it open?",
        choices: CHOICES,
      },
    );

    expect(capturedUrl).toBe("https://api.typesafe.ai/v1/systemone");
    expect(capturedHeaders["TypeSafe-Danger-Zone-Images"]).toBe("true");
    expect(capturedBody.model).toBe("jev-latest");
    const q = (capturedBody.questions as Record<string, Record<string, unknown>>).decision;
    expect(q.instructions).toBe("Did it open?");
    expect((q.criteria as Record<string, string>).progress_ok).toBe("Action progressed cleanly");
    expect(res.fallbackUsed).toBe(false);
    expect(res.protocol).toBe("jev");
    expect(res.choiceId).toBe("progress_ok");
    expect(res.confidence).toBe(0.91);

    // Missing API key returns friendly Chinese hint without firing network request
    const missingKeyProbe = await testDecisionConnection(typesafe, {
      apiKey: "",
      model: "jev-latest",
      backgroundModel: "",
      baseUrl: typesafe.defaultBaseUrl,
      visionEnabled: true,
      thinkingLevel: "minimal",
    });
    expect(missingKeyProbe.ok).toBe(false);
    expect(missingKeyProbe.message).toContain("API Key");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("callDecisionModel handles OpenAI logprobs and gracefully retries without logprobs on HTTP 400", async () => {
  const originalFetch = globalThis.fetch;
  let attempts = 0;

  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    attempts += 1;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if (body.logprobs) {
      return new Response("logprobs unsupported", { status: 400 });
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: "B" } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const deepseek = PROVIDERS.find((p) => p.id === "deepseek")!;
    const res = await callDecisionModel(
      {
        preset: deepseek,
        creds: {
          apiKey: "sk-test",
          model: "deepseek-chat",
          backgroundModel: "deepseek-chat",
          baseUrl: deepseek.defaultBaseUrl,
          visionEnabled: false,
          thinkingLevel: "minimal",
        },
        model: "deepseek-chat",
      },
      {
        stateText: "GOAL: click send",
        question: "Outcome?",
        choices: CHOICES,
      },
    );

    expect(attempts).toBe(2);
    expect(res.fallbackUsed).toBe(false);
    expect(res.choiceId).toBe("stalled_retry");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("callDecisionModel supports Google Gemini Decisions API (gemini-decision-2) with multimodal image input", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> = {};

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        answers: {
          decision: {
            type: "choice",
            choice: "progress_ok",
            confidence: 0.96,
            probabilities: {
              progress_ok: 0.96,
              stalled_retry: 0.03,
              escalate_to_brain: 0.01,
            },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const gemini = PROVIDERS.find((p) => p.id === "gemini")!;
    const res = await callDecisionModel(
      {
        preset: gemini,
        creds: {
          apiKey: "AIza-test",
          model: "gemini-decision-2",
          backgroundModel: "gemini-3.8-flash",
          baseUrl: gemini.defaultBaseUrl,
          visionEnabled: true,
          thinkingLevel: "minimal",
        },
        model: "gemini-decision-2",
      },
      {
        stateText: "GOAL: open browser tab",
        frameBase64: "BBBB",
        question: "Did the tab open?",
        choices: CHOICES,
      },
    );

    expect(capturedUrl).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    expect(capturedHeaders["x-goog-api-key"]).toBe("AIza-test");
    expect(capturedBody.model).toBe("gemini-decision-2");
    expect(Array.isArray(capturedBody.input)).toBe(true);
    expect(res.fallbackUsed).toBe(false);
    expect(res.adapterMode).toBe("gemini_decisions");
    expect(res.choiceId).toBe("progress_ok");
    expect(res.confidence).toBe(0.96);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("callDecisionModel uses Gemini text/x.enum + responseLogprobs for standard Gemini Flash models", async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> = {};

  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: "progress_ok" }] },
            logprobsResult: {
              topCandidates: [
                {
                  candidates: [
                    { token: "progress_ok", logProbability: -0.05 },
                    { token: "stalled_retry", logProbability: -3.2 },
                  ],
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const gemini = PROVIDERS.find((p) => p.id === "gemini")!;
    const res = await callDecisionModel(
      {
        preset: gemini,
        creds: {
          apiKey: "AIza-test",
          model: "gemini-3.8-flash",
          backgroundModel: "gemini-3.8-flash",
          baseUrl: gemini.defaultBaseUrl,
          visionEnabled: true,
          thinkingLevel: "minimal",
        },
        model: "gemini-3.8-flash",
      },
      {
        stateText: "GOAL: save file",
        question: "Outcome?",
        choices: CHOICES,
      },
    );

    const genCfg = capturedBody.generationConfig as Record<string, unknown>;
    expect(genCfg.responseMimeType).toBe("text/x.enum");
    expect(genCfg.responseLogprobs).toBe(true);
    expect(res.adapterMode).toBe("gemini_enum");
    expect(res.choiceId).toBe("progress_ok");
    expect(res.confidence).toBeGreaterThan(0.9);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("callDecisionModel supports OpenAI native /decisions (gpt-6-luna) and falls back cleanly on 404 proxies", async () => {
  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calledUrls.push(url);
    if (url.endsWith("/decisions")) {
      return new Response("not found", { status: 404 });
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: { content: "A" },
            logprobs: {
              content: [
                {
                  top_logprobs: [
                    { token: "A", logprob: -0.08 },
                    { token: "B", logprob: -2.9 },
                  ],
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const openai = PROVIDERS.find((p) => p.id === "openai")!;
    const res = await callDecisionModel(
      {
        preset: openai,
        creds: {
          apiKey: "sk-test",
          model: "gpt-6-luna",
          backgroundModel: "gpt-6-luna",
          baseUrl: openai.defaultBaseUrl,
          visionEnabled: true,
          thinkingLevel: "minimal",
        },
        model: "gpt-6-luna",
      },
      {
        stateText: "GOAL: submit form",
        question: "Outcome?",
        choices: CHOICES,
      },
    );

    expect(calledUrls[0]).toBe("https://api.openai.com/v1/decisions");
    expect(calledUrls[1]).toBe("https://api.openai.com/v1/chat/completions");
    expect(res.fallbackUsed).toBe(false);
    expect(res.adapterMode).toBe("openai_logprobs");
    expect(res.choiceId).toBe("progress_ok");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("all mainstream providers resolve optimal decision adapters and isolate decision-only models from control", () => {
  const gemini = PROVIDERS.find((p) => p.id === "gemini")!;
  const openrouter = PROVIDERS.find((p) => p.id === "openrouter")!;
  expect(openrouter).toBeDefined();
  expect(gemini.defaultDecisionModel).toBe("gemini-decision-2");

  const geminiDecEntry = gemini.catalogModels.find((m) => m.id === "gemini-decision-2")!;
  expect(evaluateModelForRole(gemini, geminiDecEntry, "decision").supported).toBe(true);
  expect(evaluateModelForRole(gemini, geminiDecEntry, "control").supported).toBe(false);
  expect(evaluateModelForRole(gemini, geminiDecEntry, "background").supported).toBe(false);

  expect(
    resolveDecisionAdapterMode({ providerId: "gemini", protocol: "gemini", model: "gemini-decision-2" }),
  ).toBe("gemini_decisions");
  expect(
    resolveDecisionAdapterMode({ providerId: "gemini", protocol: "gemini", model: "gemini-3.8-flash" }),
  ).toBe("gemini_enum");
  expect(
    resolveDecisionAdapterMode({ providerId: "openai", protocol: "openai", model: "gpt-6-luna" }),
  ).toBe("openai_decisions");
  expect(
    resolveDecisionAdapterMode({ providerId: "typesafe", protocol: "jev", model: "jev-1.14" }),
  ).toBe("jev_decisions");
  expect(
    resolveDecisionAdapterMode({ providerId: "openrouter", protocol: "openai", model: "google/gemini-decision-2" }),
  ).toBe("openrouter_decisions");
  expect(
    resolveDecisionAdapterMode({ providerId: "openrouter", protocol: "openai", model: "typesafe/jev-latest" }),
  ).toBe("openrouter_decisions");
  expect(
    resolveDecisionAdapterMode({ providerId: "openrouter", protocol: "openai", model: "google/gemini-3.8-flash" }),
  ).toBe("openai_logprobs");
  expect(
    resolveDecisionAdapterMode({ providerId: "anthropic", protocol: "anthropic", model: "claude-haiku-5-5" }),
  ).toBe("anthropic_enum");
});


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
