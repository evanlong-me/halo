import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { callDecisionModel, testDecisionConnection } from "../../src/llm/decision/client";
import { evaluateModelForRole, PROVIDERS, resolveDecisionAdapterMode } from "../../src/llm/providers";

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
