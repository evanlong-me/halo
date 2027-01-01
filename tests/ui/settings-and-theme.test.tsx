import "../helpers/test-utils";
import { setColorScheme } from "nsh";
import { expect, open, test } from "nsh/test";
import { Native } from "../../src/native";
import { showSilentVisualFallbackNote } from "../../src/agent/runtime";
import { resetCursorCoordinatorForTests, setCursorDispatchSinkForTests } from "../../src/agent/cursor/status";
import { getToolsForMode } from "../../src/agent/tools/catalog";
import { DEFAULT_BACKGROUND_MODEL_ID, DEFAULT_CONTROL_MODEL_ID, DEFAULT_SLOT_THINKING_LEVELS, PROVIDERS, evaluateModelForRole, evaluateProviderForRole, getBackgroundProvider, getControlProvider, saveSettings, setAutoSpeakOutcome, setModelSlot, setModelSlotThinkingLevel, settings } from "../../src/llm/providers";
import { DARK_THEME, LIGHT_THEME, theme } from "../../src/ui/theme";

test("adapts frosted window theme reactively between Light and Dark appearance", () => {
  setColorScheme("light");
  expect(theme().bgWindow).toBe(LIGHT_THEME.bgWindow);
  expect(theme().textPrimary).toBe(LIGHT_THEME.textPrimary);
  expect(theme().borderWindow).toBe(LIGHT_THEME.borderWindow);

  setColorScheme("dark");
  expect(theme().bgWindow).toBe(DARK_THEME.bgWindow);
  expect(theme().textPrimary).toBe(DARK_THEME.textPrimary);
  expect(theme().borderWindow).toBe(DARK_THEME.borderWindow);

  setColorScheme("system");
});




test("defaults modelSlots to 2 unified slots (control + background) with local dialect voice settings", async () => {
  const prev = settings();
  try {
    expect(DEFAULT_CONTROL_MODEL_ID).toBe("gpt-6.1-terra");
    expect(DEFAULT_BACKGROUND_MODEL_ID).toBe("gpt-6-luna");

    expect(prev.modelSlots.control).toEqual({
      providerId: "openai",
      model: "gpt-6.1-terra",
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.control,
      fastThinkingLevel: "minimal",
    });
    expect(prev.modelSlots.background).toEqual({
      providerId: "openai",
      model: "gpt-6-luna",
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.background,
    });
    expect(DEFAULT_SLOT_THINKING_LEVELS).toEqual({
      control: "low",
      decision: "minimal",
      background: "medium",
    });
    expect(prev.localTtsVoice).toBe("Vivian");
    expect(prev.localDialectStyleEnabled).toBe(true);

    const openai = PROVIDERS.find((p) => p.id === "openai")!;
    const anthropic = PROVIDERS.find((p) => p.id === "anthropic")!;
    const qwen = PROVIDERS.find((p) => p.id === "qwen")!;

    expect(evaluateProviderForRole(openai, "control")).toEqual({ supported: true });
    expect(evaluateProviderForRole(anthropic, "control")).toEqual({ supported: true });

    const ctrlModel = openai.catalogModels.find((m) => m.id === "gpt-6.1-terra")!;
    const qwenTurbo = qwen.catalogModels.find((m) => m.id === "qwen-turbo")!;

    expect(evaluateModelForRole(openai, ctrlModel, "control").supported).toBe(true);
    expect(evaluateModelForRole(qwen, qwenTurbo, "control")).toEqual({
      supported: false,
      reason: "无视觉能力",
    });
    expect(evaluateModelForRole(qwen, qwenTurbo, "background").supported).toBe(true);

    // Cross-provider slot assignment works independently
    setModelSlot("control", { providerId: "anthropic", model: "claude-sonnet-5-5" });
    setModelSlot("background", { providerId: "openai", model: "gpt-6-luna" });

    expect(getControlProvider().preset.id).toBe("anthropic");
    expect(getControlProvider().model).toBe("claude-sonnet-5-5");
    expect(getControlProvider().thinkingLevel).toBe("low");
    expect(getBackgroundProvider().preset.id).toBe("openai");
    expect(getBackgroundProvider().creds.model).toBe("gpt-6-luna");
    expect(getBackgroundProvider().creds.visionEnabled).toBe(false);
    expect(getBackgroundProvider().creds.thinkingLevel).toBe("medium");

    // Independent per-slot thinking levels
    setModelSlotThinkingLevel("control", "high");
    setModelSlotThinkingLevel("background", "minimal");
    expect(getControlProvider().thinkingLevel).toBe("high");
    expect(getBackgroundProvider().creds.thinkingLevel).toBe("minimal");
  } finally {
    await saveSettings(prev);
  }
});




test("panel toggles for memoryEnabled, knowledgeEnabled, skillsEnabled, and slot thinkingLevel take full effect", async () => {
  const { getToolsForMode } = await import("../../src/agent/tools/catalog");
  const { setMemoryEnabled } = await import("../../src/agent/memory");
  const { setSkillsMasterEnabled } = await import("../../src/agent/tools/skills");
  const {
    getControlProvider,
    getBackgroundProvider,
    setKnowledgeEnabled,
    setModelSlotThinkingLevel,
    settings,
  } = await import("../../src/llm/providers");

  const prev = settings();
  try {
    // 1. Disabling memoryEnabled removes all memory_* tools
    setMemoryEnabled(false);
    const noMemTools = getToolsForMode(true).map((t) => t.name);
    expect(noMemTools).not.toContain("memory_save");
    expect(noMemTools).not.toContain("memory_search");
    expect(noMemTools).not.toContain("memory_forget");
    expect(noMemTools).not.toContain("memory_update_profile");

    // 2. Disabling knowledgeEnabled removes all kb_* tools
    setKnowledgeEnabled(false);
    const noKbTools = getToolsForMode(true).map((t) => t.name);
    expect(noKbTools).not.toContain("kb_search");
    expect(noKbTools).not.toContain("kb_read");
    expect(noKbTools).not.toContain("kb_save");

    // 3. Disabling skillsEnabled removes load_skill tool
    setSkillsMasterEnabled(false);
    const noSkillTools = getToolsForMode(true).map((t) => t.name);
    expect(noSkillTools).not.toContain("load_skill");

    // 4. Re-enabling restores all tools
    setMemoryEnabled(true);
    setKnowledgeEnabled(true);
    setSkillsMasterEnabled(true);
    const restored = getToolsForMode(true).map((t) => t.name);
    expect(restored).toContain("memory_save");
    expect(restored).toContain("kb_search");
    expect(restored).toContain("load_skill");

    // 5. Independent thinkingLevel persists and propagates to both control and background providers
    setModelSlotThinkingLevel("control", "high");
    setModelSlotThinkingLevel("background", "medium");
    expect(getControlProvider().thinkingLevel).toBe("high");
    expect(getControlProvider().creds.thinkingLevel).toBe("high");
    expect(getBackgroundProvider().thinkingLevel).toBe("medium");
    expect(getBackgroundProvider().creds.thinkingLevel).toBe("medium");
  } finally {
    setMemoryEnabled(prev.memoryEnabled);
    setKnowledgeEnabled(prev.knowledgeEnabled);
    setSkillsMasterEnabled(prev.skillsEnabled);
    setModelSlotThinkingLevel("control", prev.modelSlots.control.thinkingLevel ?? "minimal");
    setModelSlotThinkingLevel("background", prev.modelSlots.background.thinkingLevel ?? "minimal");
  }
});




test("rollback cleanly removes local_mlx and migrates saved local_mlx slots back to configured cloud provider", async () => {
  expect(PROVIDERS.some((p) => p.id === "local_mlx")).toBe(false);

  const app = await open("./App.tsx", {
    locale: "zh-CN",
    storage: {
      "halo.settings.v1": JSON.stringify({
        activeProviderId: "local_mlx",
        providers: {
          local_mlx: {
            apiKey: "",
            model: "Qwen3.5-4B-MLX-4bit",
            backgroundModel: "Qwen3.5-4B-MLX-4bit",
            baseUrl: "http://127.0.0.1:18357/v1",
            visionEnabled: true,
            thinkingLevel: "minimal",
          },
          qwen: {
            apiKey: "sk-qwen-test",
            model: "qwen3.6-plus",
            backgroundModel: "qwen-turbo",
            baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
            visionEnabled: true,
            thinkingLevel: "minimal",
          },
        },
        modelSlots: {
          control: {
            providerId: "local_mlx",
            model: "Qwen3.5-4B-MLX-4bit",
            thinkingLevel: "minimal",
          },
          background: {
            providerId: "local_mlx",
            model: "Qwen3.5-4B-MLX-4bit",
            thinkingLevel: "minimal",
          },
        },
      }),
    },
  });
  await app.waitFor("qwen3.6-plus · 执行模式", { timeout: 3000 });
  expect(app.texts()).not.toContain("Qwen3.5-4B-MLX-4bit");
  expect(app.texts()).toContain("qwen3.6-plus · 执行模式");
});




test("cursor status syncs cleanly after silent visual note and tabs switch smoothly across App & Settings", async () => {
  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });
  const origAnnotate = Native.annotateScreen;
  const prevAutoSpeak = settings().autoSpeakOutcome;
  try {
    setAutoSpeakOutcome(false);
    const annotateCalls: Array<{ text?: string; keepExisting?: boolean; holdSeconds?: number; speed?: string }> = [];
    (Native as { annotateScreen: typeof Native.annotateScreen }).annotateScreen = async (args) => {
      annotateCalls.push({
        text: args.text,
        keepExisting: args.keepExisting,
        holdSeconds: args.holdSeconds,
        speed: args.speed,
      });
      return {
        ok: true,
        logicalX: args.x,
        logicalY: args.y,
        endX: args.x + 60,
        endY: args.y,
        style: "text",
        drawnMs: 120,
        cancelled: false,
      };
    };
    const { runtimeState } = await import("../../src/agent/runtime/state");
    const ok = await showSilentVisualFallbackNote("已完成操作");
    expect(ok).toBe(true);
    expect(annotateCalls.length).toBe(1);
    expect(annotateCalls[0].keepExisting).toBe(false);
    expect(annotateCalls[0].speed).toBe("instant");
    expect((annotateCalls[0].holdSeconds ?? 0) >= 8).toBe(true);
    expect(runtimeState.activeAnnotateScreenDepth).toBe(0);

    // Explicit keepExisting forwarding preserves existing non-text annotations
    annotateCalls.length = 0;
    const keepOk = await showSilentVisualFallbackNote("补充说明", { keepExisting: true });
    expect(keepOk).toBe(true);
    expect(annotateCalls.length).toBe(1);
    expect(annotateCalls[0].keepExisting).toBe(true);
    expect(annotateCalls[0].speed).toBe("instant");
    expect(runtimeState.activeAnnotateScreenDepth).toBe(0);

    // Error path must still reset activeAnnotateScreenDepth cleanly
    (Native as { annotateScreen: typeof Native.annotateScreen }).annotateScreen = async () => {
      throw new Error("boom");
    };
    const errOk = await showSilentVisualFallbackNote("错误回退");
    expect(errOk).toBe(false);
    expect(runtimeState.activeAnnotateScreenDepth).toBe(0);

    // Restore mock for multi-card check
    (Native as { annotateScreen: typeof Native.annotateScreen }).annotateScreen = async (args) => {
      annotateCalls.push({
        text: args.text,
        keepExisting: args.keepExisting,
        holdSeconds: args.holdSeconds,
        speed: args.speed,
      });
      return {
        ok: true,
        logicalX: args.x,
        logicalY: args.y,
        endX: args.x + 60,
        endY: args.y,
        style: "text",
        drawnMs: 120,
        cancelled: false,
      };
    };

    // Long reply MUST split across multiple non-truncated cards (`keepExisting: true` for cards 2..N)
    annotateCalls.length = 0;
    const multiOk = await showSilentVisualFallbackNote(
      [
        "第一点：我们已经排查了整个项目的前端组件、路由结构以及原生扩展接口，定位到了全部问题所在。",
        "第二点：新的屏幕文字框采用了与 Halo 主面板完全一致的原生毛玻璃效果，彻底移除了左侧竖条并且不再截断末尾文字。",
        "第三点：当要展示的说明比较长时，系统会自动把文字拆分成多个干净的毛玻璃框排布在屏幕上，确保所有信息都能完整看到。",
        "第四点：停留时间会根据总字数自动拉长，阅读时把鼠标移到文字框上就会自动暂停倒计时，看完也可以直接点右上角关闭。",
      ].join("\n"),
    );
    expect(multiOk).toBe(true);
    expect(annotateCalls.length).toBeGreaterThanOrEqual(2);
    expect(annotateCalls[0].keepExisting).toBe(false);
    expect(annotateCalls.slice(1).every((c) => c.keepExisting === true)).toBe(true);
    expect(annotateCalls.map((c) => c.text ?? "").join("\n")).toContain("第四点");
    expect((annotateCalls[0].holdSeconds ?? 0) >= 20).toBe(true);
    // After silent visual note finishes writing, cursor coordinator MUST flush a clean `hide`
    // so the cursor HUD never stays stuck on "写字中".
    expect(dispatched.some((p) => p.cmd === "hide")).toBe(true);
  } finally {
    setAutoSpeakOutcome(prevAutoSpeak);
    (Native as { annotateScreen: typeof Native.annotateScreen }).annotateScreen = origAnnotate;
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }

  // Smooth SegmentedControl & SmoothTabTransition switches across Main / App Settings / Agent Settings
  const app = await open("./App.tsx", { locale: "zh-CN" });
  await app.waitFor("执行", { timeout: 3000 });
  await app.press("语音");
  await app.waitFor("语音", { timeout: 1500 });
  await app.press("执行");
  await app.press("软件设置");
  await app.waitFor("操控", { timeout: 3000 });
  await app.press("语音");
  await app.waitFor("语音识别引擎", { timeout: 3000 });
  await app.press("系统");
  await app.waitFor("版本更新", { timeout: 3000 });
  await app.press("Agent 设置");
  await app.waitFor("模型分工", { timeout: 3000 });
  await app.press("记忆");
  await app.waitFor("能力", { timeout: 3000 });
  await app.press("能力");
  await app.waitFor("联网搜索", { timeout: 3000 });
});

test("settings regressions: preserve fastThinkingLevel, preserve noProxy spaces, validate custom auth, and hide one-click download during asr_fast download", async () => {
  const {
    hasCredentialsAuth,
    setControlFastThinkingLevel,
    setNetworkConfig,
    setInteractionMode,
    getControlProvider,
  } = await import("../../src/llm/providers");
  const { canDownloadRequiredVoiceModels, voiceStatus } = await import("../../src/agent/voice");

  const prev = settings();
  const prevVoice = voiceStatus();
  try {
    // 1. Changing control model preserves fastThinkingLevel
    setControlFastThinkingLevel("medium");
    setModelSlot("control", { providerId: "anthropic", model: "claude-sonnet-5-5" });
    expect(getControlProvider().fastThinkingLevel).toBe("medium");

    // 2. Typing spaces in noProxy is preserved in UI state
    setNetworkConfig({ mode: "custom", noProxy: "localhost, 127.0.0.1, " });
    expect(settings().network.noProxy).toBe("localhost, 127.0.0.1, ");

    // 3. Custom provider auth readiness requires baseUrl (+ key/model for non-local endpoints)
    const customPreset = PROVIDERS.find((p) => p.id === "custom")!;
    expect(hasCredentialsAuth(customPreset, { baseUrl: "", apiKey: "", model: "" })).toBe(false);
    expect(
      hasCredentialsAuth(customPreset, { baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "" }),
    ).toBe(true);
    expect(
      hasCredentialsAuth(customPreset, { baseUrl: "https://relay.example.com/v1", apiKey: "", model: "" }),
    ).toBe(false);
    expect(
      hasCredentialsAuth(customPreset, {
        baseUrl: "https://relay.example.com/v1",
        apiKey: "sk-test",
        model: "",
      }),
    ).toBe(true);

    // 4. One-click download banner hides when asr_fast is actively downloading in execution mode
    setInteractionMode("execution");
    voiceStatus.set({
      ...prevVoice,
      asrFast: { ...prevVoice.asrFast!, status: "downloading", progress: 0.3 },
      asr: { ...prevVoice.asr, status: "not_downloaded" },
      tts: { ...prevVoice.tts, status: "not_downloaded" },
    });
    expect(canDownloadRequiredVoiceModels()).toBe(false);
    voiceStatus.set({
      ...prevVoice,
      asrFast: { ...prevVoice.asrFast!, status: "not_downloaded", progress: 0 },
      asr: { ...prevVoice.asr, status: "not_downloaded" },
      tts: { ...prevVoice.tts, status: "not_downloaded" },
    });
    expect(canDownloadRequiredVoiceModels()).toBe(true);
  } finally {
    voiceStatus.set(prevVoice);
    await saveSettings(prev);
  }
});
