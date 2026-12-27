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


test("decision model eligibility blocks image/media and heavy models while prioritizing native decision models", () => {
  // Image / media generation models like Nano Banana must NEVER be eligible for decision slot
  const nanoBanana = evaluateDecisionModelEligibility({
    providerId: "gemini",
    protocol: "gemini",
    modelId: "nano-banana-pro-preview",
  });
  expect(nanoBanana.supported).toBe(false);
  expect(nanoBanana.tier).toBe(0);

  const fetchedNanoBanana = inferModelCapabilities("gemini", "nano-banana-pro-preview");
  expect(fetchedNanoBanana.capabilities.decision).toBe(false);
  expect(fetchedNanoBanana.capabilities.tools).toBe(false);

  // Heavy flagship / reasoning models must be rejected from fast decision slot
  expect(
    evaluateDecisionModelEligibility({
      providerId: "gemini",
      protocol: "gemini",
      modelId: "gemini-4-helium",
    }).supported,
  ).toBe(false);
  expect(
    evaluateDecisionModelEligibility({
      providerId: "anthropic",
      protocol: "anthropic",
      modelId: "claude-opus-5-5",
    }).supported,
  ).toBe(false);
  expect(
    evaluateDecisionModelEligibility({
      providerId: "deepseek",
      protocol: "openai",
      modelId: "deepseek-reasoner",
    }).supported,
  ).toBe(false);
  expect(
    evaluateDecisionModelEligibility({
      providerId: "openai",
      protocol: "openai",
      modelId: "gpt-6.3-astra",
    }).supported,
  ).toBe(false);

  // Dedicated native decision models rank Tier 2 (above Tier 1 fast lightweight models)
  const geminiDec2 = evaluateDecisionModelEligibility({
    providerId: "gemini",
    protocol: "gemini",
    modelId: "gemini-decision-2",
  });
  const openaiLuna = evaluateDecisionModelEligibility({
    providerId: "openai",
    protocol: "openai",
    modelId: "gpt-6-luna",
  });
  const jev114 = evaluateDecisionModelEligibility({
    providerId: "typesafe",
    protocol: "jev",
    modelId: "jev-1.14",
  });
  const geminiFlashLite = evaluateDecisionModelEligibility({
    providerId: "gemini",
    protocol: "gemini",
    modelId: "gemini-2.5-flash-lite",
  });
  const deepseekChat = evaluateDecisionModelEligibility({
    providerId: "deepseek",
    protocol: "openai",
    modelId: "deepseek-chat",
  });

  expect(geminiDec2).toEqual({ supported: true, tier: 2 });
  expect(openaiLuna).toEqual({ supported: true, tier: 2 });
  expect(jev114).toEqual({ supported: true, tier: 2 });
  expect(geminiFlashLite).toEqual({ supported: true, tier: 1 });
  expect(deepseekChat).toEqual({ supported: true, tier: 1 });
});


test("decision token usage is extracted across native protocols and accumulated into session token details", () => {
  const req = {
    stateText: "GOAL: open settings",
    question: "Did it open?",
    choices: CHOICES,
  };

  // Google Gemini Decisions API usage (`total_input_tokens`, `total_output_tokens: 0`)
  const geminiUsage = extractDecisionUsage(
    { usage: { total_input_tokens: 420, total_output_tokens: 0, cached_tokens: 120 } },
    req,
  );
  expect(geminiUsage).toEqual({
    inputTokens: 420,
    outputTokens: 0,
    totalTokens: 420,
    cachedTokens: 120,
    estimated: false,
  });

  // OpenAI / Jev Decisions API usage (`input_tokens`, `output_tokens`)
  const jevUsage = extractDecisionUsage(
    { usage: { input_tokens: 180, output_tokens: 0 } },
    req,
  );
  expect(jevUsage.totalTokens).toBe(180);
  expect(jevUsage.estimated).toBe(false);

  // Accumulates into totalTokens AND tracks decisionTokens/decisionCalls without overwriting control model
  const session = createAgent("测试决策 token 统计", "control");
  try {
    recordSessionTokenUsage(
      session.id,
      { inputTokens: 1000, outputTokens: 200, totalTokens: 1200, cachedTokens: 0, estimated: false },
      "gemini-4-helium",
      { providerId: "gemini" },
    );
    recordSessionTokenUsage(session.id, geminiUsage, "gemini-decision-2", {
      providerId: "gemini",
      isDecision: true,
    });
    const updated = agents().find((a) => a.id === session.id);
    expect(updated?.tokenUsage?.totalTokens).toBe(1620);
    expect(updated?.tokenUsage?.inputTokens).toBe(1420);
    expect(updated?.tokenUsage?.calls).toBe(2);
    expect(updated?.tokenUsage?.model).toBe("gemini-4-helium");
    expect(updated?.tokenUsage?.decisionTokens).toBe(420);
    expect(updated?.tokenUsage?.decisionCalls).toBe(1);
    expect(updated?.tokenUsage?.decisionModel).toBe("gemini-decision-2");
  } finally {
    deleteAgent(session.id);
  }
});
