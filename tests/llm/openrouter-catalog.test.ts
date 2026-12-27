import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { buildOpenRouterSyncState, mapOpenRouterModelToDirectProvider, openRouterCatalogState, parseRawOpenRouterModels, resetOpenRouterCatalogForTest } from "../../src/llm/providers";
import { PROVIDERS, evaluateModelForRole, getMergedCatalogForProvider, isVisionModel } from "../../src/llm/providers";

test("unified OpenRouter catalog sync maps all providers safely with real vision/tools capabilities and filters incompatible models", () => {
  const sampleRaw = [
    {
      id: "deepseek/deepseek-v4.1-flash-1214",
      name: "DeepSeek: DeepSeek V4.1 Flash (1214)",
      created: 1797250980,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning", "max_tokens"],
    },
    {
      id: "deepseek/deepseek-v4.1-flash-1214:batch",
      name: "DeepSeek: DeepSeek V4.1 Flash (1214) (batch)",
      created: 1797250980,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "deepseek/deepseek-v4-pro-0813",
      name: "DeepSeek: DeepSeek V4 Pro",
      created: 1786549364,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning"],
    },
    {
      id: "anthropic/claude-sonnet-5.6",
      name: "Anthropic: Claude Sonnet 5.6",
      created: 1797877358,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning"],
    },
    {
      id: "anthropic/claude-mythos-5.2",
      name: "Anthropic: Claude Mythos 5.2",
      created: 1794189415,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "~google/gemini-helium-latest",
      name: "Internal Alias",
      created: 1797612339,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "google/gemini-helium",
      name: "Google: Gemini Helium",
      created: 1797612338,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning"],
    },
    {
      id: "google/gemini-nano-banana-3",
      name: "Google: Nano Banana 3",
      created: 1796749366,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["image", "text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "google/lyria-4",
      name: "Google: Lyria 4",
      created: 1797376078,
      architecture: { input_modalities: ["text"], output_modalities: ["text", "audio"] },
      supported_parameters: [],
    },
    {
      id: "openai/gpt-6.3-astra",
      name: "OpenAI: GPT-6.3 Astra",
      created: 1796996550,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning"],
    },
    {
      id: "openai/gpt-6.2-cyber",
      name: "OpenAI: GPT-6.2 Cyber",
      created: 1797888342,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["reasoning"],
    },
    {
      id: "qwen/qwen4-max",
      name: "Qwen: Qwen4 Max",
      created: 1794795526,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "qwen/qwen3.8-max-0902",
      name: "Qwen: Qwen3.8 Max",
      created: 1788469704,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "z-ai/glm-5.4",
      name: "Z.AI: GLM 5.4",
      created: 1796186836,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "z-ai/glm-5.3",
      name: "Z.AI: GLM 5.3",
      created: 1787086655,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "moonshotai/kimi-k3.1-pro",
      name: "MoonshotAI: Kimi K3.1 Pro",
      created: 1792778188,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "minimax/minimax-m4",
      name: "MiniMax: MiniMax M4",
      created: 1796311489,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
    {
      id: "bytedance-seed/seed-2-1-turbo",
      name: "ByteDance Seed: Seed 2.1 Turbo",
      created: 1786552176,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools"],
    },
  ];

  const parsed = parseRawOpenRouterModels(sampleRaw);
  const parsedIds = parsed.map((m) => m.id);
  // Filters out `:batch`, `~` internal aliases, image-gen (`gemini-nano-banana-3`), audio-gen (`lyria-4`)
  expect(parsedIds).not.toContain("deepseek/deepseek-v4.1-flash-1214:batch");
  expect(parsedIds).not.toContain("~google/gemini-helium-latest");
  expect(parsedIds).not.toContain("google/gemini-nano-banana-3");
  expect(parsedIds).not.toContain("google/lyria-4");
  expect(parsedIds).toContain("deepseek/deepseek-v4.1-flash-1214");

  try {
    openRouterCatalogState.set(buildOpenRouterSyncState(parsed, Date.now()));

    // 1. OpenRouter keeps verbatim slugs
    const orCatalog = getMergedCatalogForProvider("openrouter");
    expect(orCatalog.some((m) => m.id === "deepseek/deepseek-v4.1-flash-1214")).toBe(true);
    expect(orCatalog.some((m) => m.id === "anthropic/claude-sonnet-5.6")).toBe(true);
    // Dedicated native decision models remain preserved
    expect(orCatalog.some((m) => m.id === "google/gemini-decision-2")).toBe(true);

    // 2. Direct providers receive 100% official direct-API-compatible IDs
    const dsCatalog = getMergedCatalogForProvider("deepseek");
    const dsFlash = dsCatalog.find((m) => m.id === "deepseek-flash");
    const dsPro = dsCatalog.find((m) => m.id === "deepseek-v4-pro");
    expect(dsFlash?.label).toContain("V4.1 Flash");
    expect(dsFlash?.capabilities.vision).toBe(true);
    expect(dsFlash?.capabilities.decision).toBe(true);
    expect(dsPro?.capabilities.vision).toBe(false);
    expect(dsPro?.capabilities.decision).toBe(false);
    // Must NEVER emit raw OpenRouter dated snapshot to direct api.deepseek.com
    expect(dsCatalog.some((m) => m.id === "deepseek-v4.1-flash-1214")).toBe(false);

    const claudeCatalog = getMergedCatalogForProvider("anthropic");
    expect(claudeCatalog.some((m) => m.id === "claude-sonnet-5-6")).toBe(true);
    expect(claudeCatalog.some((m) => m.id === "claude-sonnet-5.6")).toBe(false);

    const geminiCatalog = getMergedCatalogForProvider("gemini");
    expect(geminiCatalog.some((m) => m.id === "gemini-helium")).toBe(true);
    expect(geminiCatalog.some((m) => m.id === "gemini-decision-2")).toBe(true);

    const qwenCatalog = getMergedCatalogForProvider("qwen");
    expect(qwenCatalog.some((m) => m.id === "qwen4-max")).toBe(true);
    expect(qwenCatalog.some((m) => m.id === "qwen3.8-max")).toBe(true);

    const zhipuCatalog = getMergedCatalogForProvider("zhipu");
    expect(zhipuCatalog.find((m) => m.id === "glm-5.4")?.capabilities.vision).toBe(true);
    expect(zhipuCatalog.find((m) => m.id === "glm-5.3")?.capabilities.vision).toBe(false);

    const kimiCatalog = getMergedCatalogForProvider("kimi");
    expect(kimiCatalog.some((m) => m.id === "kimi-k3.1-pro")).toBe(true);

    const minimaxCatalog = getMergedCatalogForProvider("minimax");
    expect(minimaxCatalog.some((m) => m.id === "MiniMax-M4")).toBe(true);

    const doubaoCatalog = getMergedCatalogForProvider("doubao");
    expect(doubaoCatalog.some((m) => m.id === "doubao-seed-2-1-turbo")).toBe(true);

    // 3. Real vision & role compatibility enforcement
    expect(isVisionModel("deepseek-flash", "deepseek")).toBe(true);
    expect(isVisionModel("deepseek-v4-pro", "deepseek")).toBe(false);
    expect(isVisionModel("glm-5.3", "zhipu")).toBe(false);
    expect(isVisionModel("glm-5.4", "zhipu")).toBe(true);

    const openaiPreset = PROVIDERS.find((p) => p.id === "openai")!;
    const cyberEntry = getMergedCatalogForProvider("openai").find((m) => m.id === "gpt-6.2-cyber")!;
    expect(evaluateModelForRole(openaiPreset, cyberEntry, "control").supported).toBe(false);
    expect(evaluateModelForRole(openaiPreset, cyberEntry, "decision").supported).toBe(false);

    const anthropicPreset = PROVIDERS.find((p) => p.id === "anthropic")!;
    const mythosEntry = claudeCatalog.find((m) => m.id === "claude-mythos-5-2")!;
    expect(evaluateModelForRole(anthropicPreset, mythosEntry, "decision").supported).toBe(false);

    // 4. Direct mapping helper spot-check
    expect(
      mapOpenRouterModelToDirectProvider({
        id: "anthropic/claude-opus-5.6",
        createdMs: 1797877359000,
        vision: true,
        tools: true,
      })?.modelId,
    ).toBe("claude-opus-5-6");
  } finally {
    resetOpenRouterCatalogForTest();
  }
});
