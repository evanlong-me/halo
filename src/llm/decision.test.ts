import { expect, test } from "nsh/test";
import { AsyncSlowBrainCoordinator, parseAsyncPlanJson } from "../agent/async-brain";
import {
  extractSpeculativeTargetPoint,
  SpeculativeCursorController,
  type SpeculativeCursorTarget,
} from "../agent/speculative-cursor";
import {
  callDecisionModel,
  computeRestrictedSoftmaxFromLogprobs,
  resolveChoiceFromLetterOrText,
} from "./decision-client";
import {
  evaluateModelForRole,
  evaluateProviderForRole,
  getControlProvider,
  getDecisionProvider,
  PROVIDERS,
  setDecisionSlotEnabled,
  setDecisionSlotOptions,
  setModelSlot,
  settings,
} from "./providers";

const CHOICES = [
  { id: "progress_ok", label: "Action progressed cleanly" },
  { id: "stalled_retry", label: "No visual change, retry" },
  { id: "escalate_to_brain", label: "Escalate to full planner" },
] as const;

test("restricted softmax computes exact normalized probabilities over valid option letters only", () => {
  const res = computeRestrictedSoftmaxFromLogprobs(CHOICES, [
    { token: "noise", logprob: -0.01 },
    { token: "A", logprob: -0.1 },
    { token: "B", logprob: -2.4 },
    { token: "C", logprob: -4.0 },
  ]);
  expect(res).not.toBeNull();
  expect(res!.choiceId).toBe("progress_ok");
  expect(res!.confidence).toBeGreaterThan(0.88);
  const sum =
    res!.probabilities.progress_ok +
    res!.probabilities.stalled_retry +
    res!.probabilities.escalate_to_brain;
  expect(Math.abs(sum - 1)).toBeLessThan(0.01);
});

test("resolveChoiceFromLetterOrText parses leading letters, JSON objects, and direct IDs", () => {
  expect(resolveChoiceFromLetterOrText(CHOICES, "B")?.choiceId).toBe("stalled_retry");
  expect(resolveChoiceFromLetterOrText(CHOICES, '{"choice":"C"}')?.choiceId).toBe(
    "escalate_to_brain",
  );
  expect(resolveChoiceFromLetterOrText(CHOICES, "progress_ok")?.choiceId).toBe("progress_ok");
  expect(resolveChoiceFromLetterOrText(CHOICES, "unrelated prose")).toBeNull();
});

test("callDecisionModel dispatches native Jev protocol with image danger-zone header and calibrated probabilities", async () => {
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
            value: "progress_ok",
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
          model: "jev-1.14",
          backgroundModel: "",
          baseUrl: typesafe.defaultBaseUrl,
          visionEnabled: true,
          thinkingLevel: "minimal",
        },
        model: "jev-1.14",
      },
      {
        stateText: "GOAL: open settings",
        frameBase64: "AAAA",
        question: "Did it open?",
        choices: CHOICES,
      },
    );

    expect(capturedUrl).toBe("https://api.typesafe.ai/v1/decisions");
    expect(capturedHeaders["TypeSafe-Danger-Zone-Images"]).toBe("true");
    expect(capturedBody.model).toBe("jev-1.14");
    expect(res.fallbackUsed).toBe(false);
    expect(res.protocol).toBe("jev");
    expect(res.choiceId).toBe("progress_ok");
    expect(res.confidence).toBe(0.91);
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

test("unified decision provider slot isolates Jev from control/background and allows any cloud provider without clobbering control", () => {
  const typesafe = PROVIDERS.find((p) => p.id === "typesafe")!;
  const openai = PROVIDERS.find((p) => p.id === "openai")!;
  const deepseek = PROVIDERS.find((p) => p.id === "deepseek")!;

  expect(typesafe.protocol).toBe("jev");
  expect(evaluateProviderForRole(typesafe, "decision").supported).toBe(true);
  expect(evaluateProviderForRole(typesafe, "control").supported).toBe(false);
  expect(evaluateProviderForRole(typesafe, "background").supported).toBe(false);
  expect(evaluateProviderForRole(openai, "decision").supported).toBe(true);
  expect(evaluateProviderForRole(deepseek, "decision").supported).toBe(true);
  expect(
    evaluateModelForRole(typesafe, typesafe.catalogModels[0], "decision").supported,
  ).toBe(true);
  expect(
    evaluateModelForRole(typesafe, typesafe.catalogModels[0], "control").supported,
  ).toBe(false);

  const snapshot = settings();
  try {
    const beforeControl = getControlProvider();
    setModelSlot("decision", { providerId: "deepseek", model: "deepseek-chat" });
    const dec = getDecisionProvider();
    expect(dec.enabled).toBe(true);
    expect(dec.preset.id).toBe("deepseek");
    expect(dec.model).toBe("deepseek-chat");
    // Picking DeepSeek for decision must NOT clobber the user's active control slot
    expect(getControlProvider().model).toBe(beforeControl.model);
    expect(getControlProvider().preset.id).toBe(beforeControl.preset.id);

    setDecisionSlotOptions({ minConfidence: 0.92, timeoutMs: 450 });
    expect(getDecisionProvider().minConfidence).toBe(0.92);
    expect(getDecisionProvider().timeoutMs).toBe(450);

    setDecisionSlotEnabled(false);
    expect(getDecisionProvider().enabled).toBe(false);
    expect(getDecisionProvider().configured).toBe(false);
  } finally {
    settings.set(snapshot);
  }
});

test("speculative cursor extractor waits for delimited numeric tokens and deduplicates per tool index", () => {
  // Incomplete trailing digit must NOT trigger premature move
  expect(extractSpeculativeTargetPoint("mouse_click", '{"x": 5')).toBeNull();
  expect(
    extractSpeculativeTargetPoint("mouse_click", '{"x": 520, "y": 3'),
  ).toBeNull();
  // Missing coordinate_space on incomplete JSON must wait
  expect(
    extractSpeculativeTargetPoint("mouse_click", '{"x": 520, "y": 310, "button":'),
  ).toBeNull();
  // Delimited coordinates + explicit coordinate_space triggers immediately before closing `}`
  const hit = extractSpeculativeTargetPoint(
    "mouse_click",
    '{"x": 520, "y": 310, "coordinate_space": "normalized", "label": "发',
  );
  expect(hit).toEqual({
    toolName: "mouse_click",
    x: 520,
    y: 310,
    coordinateSpace: "normalized",
    screen: undefined,
  });
  // Non-cursor tools are ignored
  expect(
    extractSpeculativeTargetPoint(
      "keyboard_type",
      '{"x": 520, "y": 310, "coordinate_space": "normalized"}',
    ),
  ).toBeNull();

  const moved: SpeculativeCursorTarget[] = [];
  const ctrl = new SpeculativeCursorController({
    canPreMove: () => true,
    performPreMove: async (target) => {
      moved.push(target);
    },
  });
  ctrl.onToolCallDelta(
    "mouse_click",
    '{"x": 400, "y": 250, "coordinate_space": "normalized",',
    0,
  );
  // Subsequent deltas on same index must not re-fire
  ctrl.onToolCallDelta(
    "mouse_click",
    '{"x": 400, "y": 250, "coordinate_space": "normalized", "button": "left"}',
    0,
  );
  expect(moved.length).toBe(1);
  expect(moved[0].x).toBe(400);
});

test("AsyncSlowBrainCoordinator parses directives and escalates after two consecutive visual stalls", () => {
  const parsed = parseAsyncPlanJson(
    '```json\n{"summary":"先点搜索框再输入 Halo","staged_text":"Halo 官网"}\n```',
  );
  expect(parsed).toEqual({
    summary: "先点搜索框再输入 Halo",
    stagedText: "Halo 官网",
  });

  const brain = new AsyncSlowBrainCoordinator();
  expect(brain.resolveForegroundThinkingLevel("low", 0, true)).toBe("minimal");
  expect(brain.recordVisualStepOutcome("stalled")).toBe(false);
  expect(brain.isEscalated).toBe(false);
  expect(brain.recordVisualStepOutcome("stalled")).toBe(true);
  expect(brain.isEscalated).toBe(true);
  // Once escalated, foreground restores full base thinking level
  expect(brain.resolveForegroundThinkingLevel("medium", 2, true)).toBe("medium");

  brain.reset();
  expect(brain.isEscalated).toBe(false);
  expect(brain.stallStreak).toBe(0);
});
