import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { buildSystemPromptParts, canStreamExecuteVoiceTool, decidePreToolSpeechGate, splitScreenNoteCards, computeAdaptiveNoteHoldSeconds, shouldShowExecutionVisualReply } from "../../src/agent/runtime";
import { buildLiveCursorPayload, LocalSpeechPipeline } from "../../src/agent/live";
import { getToolsForMode } from "../../src/agent/tools/catalog";
import { getControlProvider, setAutoSpeakOutcome, setInteractionMode, settings } from "../../src/llm/providers";
import { resolveMainHeaderStatus } from "../../src/ui/home";

test("execution mode (default) silences LocalSpeechPipeline, unlocks fast execution streaming/instant speed, and voice mode restores eye-hand-mouth narration", async () => {
  const { LocalSpeechPipeline } = await import("../../src/agent/live");
  const {
    buildSystemPromptParts,
    canStreamExecuteVoiceTool,
    decidePreToolSpeechGate,
    formatSilentVisualFallbackText,
    resolveEffectiveActionSpeed,
  } = await import("../../src/agent/runtime");
  const { setInteractionMode, settings } = await import("../../src/llm/providers");

  const prevMode = settings().interactionMode;
  try {
    setInteractionMode("execution");
    expect(settings().interactionMode).toBe("execution");
    expect(settings().autoSpeakOutcome).toBe(false);
    expect(resolveEffectiveActionSpeed()).toBe("instant");

    // 1. LocalSpeechPipeline must still emit display text, yet enqueue ZERO TTS clauses in execution mode
    const enqueued: string[] = [];
    const displayed: string[] = [];
    const pipe = new LocalSpeechPipeline({
      turnGen: 99,
      enqueueSink: async (_gen, clause) => {
        enqueued.push(clause);
        return true;
      },
      onDisplayText: (txt) => displayed.push(txt),
    });
    pipe.pushDelta("我已经帮你把文件整理好了。");
    const finalDisplay = await pipe.finish(false);
    expect(finalDisplay).toContain("我已经帮你把文件整理好了");
    expect(displayed.length).toBeGreaterThan(0);
    expect(enqueued).toEqual([]);
    expect(pipe.hasEnqueuedSpeech()).toBe(false);

    const immediateSpoke = await pipe.speakImmediate("这条工具播报也必须保持静默。");
    expect(immediateSpoke).toBe(false);
    expect(enqueued).toEqual([]);

    // 2. Execution Mode unlocks immediate SSE streaming for visible desktop actions and bypasses speech gates
    expect(
      canStreamExecuteVoiceTool({
        toolCall: { name: "mouse_click", arguments: { x: 500, y: 500 } },
        sawReadOnlyInStream: false,
        hasLiveTurnSteers: false,
        requiresConfirmation: false,
        executionMode: true,
      }),
    ).toBe(true);
    expect(
      decidePreToolSpeechGate({
        timingMode: "speak_first",
        toolCalls: [{ name: "mouse_click", arguments: { x: 500, y: 500 } }],
        hasEnqueuedSpeechInThisStep: true,
        hasHeldVisualSpeechInThisStep: false,
        priorOrCurrentSpeechBusy: true,
        executionMode: true,
      }),
    ).toBe("none");

    // 3. System prompt injects EXECUTION MODE directly into immutable staticPrefix with EMPTY dynamicSections (pure append-only KV-cache)
    const execPrompt = buildSystemPromptParts(true, true, "帮我打开设置");
    expect(execPrompt.staticPrefix).toContain("EXECUTION MODE");
    expect(execPrompt.staticPrefix).not.toContain("LIVE VOICE (知行合一)");
    expect(execPrompt.dynamicSections).toEqual([]);

    // 4. Dual-speed panel-configurable fastThinkingLevel + Decision Model escalation + slim Execution Mode toolsets
    const { classifyExecutionPromptLane, DualSpeedExecutionController } = await import("../../src/agent/decision/dual-speed");
    const { getToolsForMode, inferExecutionToolGroups } = await import("../../src/agent/tools/catalog");
    const { getControlProvider, setControlFastThinkingLevel } = await import("../../src/llm/providers");
    const prevFastLevel = getControlProvider().fastThinkingLevel;
    try {
      setControlFastThinkingLevel("minimal");
      expect(getControlProvider().fastThinkingLevel).toBe("minimal");
      expect(classifyExecutionPromptLane("打开DeepSeek GitHub仓库并点开论文")).toBe("fast");
      expect(classifyExecutionPromptLane("详细分析一下这个项目的架构设计方案")).toBe("deep");

      const ctrl = new DualSpeedExecutionController({ initialLane: "fast" });
      expect(
        ctrl.resolveThinkingLevel({
          executionMode: true,
          fastThinkingLevel: "minimal",
          deepThinkingLevel: "medium",
        }),
      ).toEqual({ level: "minimal", lane: "fast" });

      // Decision Model unexpected popup / stall escalates transparently to panel's deepThinkingLevel
      ctrl.applyDecisionVisualVerdict("unexpected_popup");
      expect(
        ctrl.resolveThinkingLevel({
          executionMode: true,
          fastThinkingLevel: "minimal",
          deepThinkingLevel: "medium",
        }),
      ).toEqual({ level: "medium", lane: "deep" });
      expect(ctrl.consumeEscalationNote()).toContain("意外弹窗");

      // Progress returns cleanly to fast lane
      ctrl.applyDecisionVisualVerdict("progress_ok");
      ctrl.recordStepOutcome({
        ranGuiMutation: true,
        screenChanged: true,
        hadToolError: false,
        toolSignature: "mouse_click:1",
      });
      expect(
        ctrl.resolveThinkingLevel({
          executionMode: true,
          fastThinkingLevel: "minimal",
          deepThinkingLevel: "medium",
        }),
      ).toEqual({ level: "minimal", lane: "fast" });

      // Slim Execution Mode toolset keeps full visual/4D tools (annotate_screen, mouse_sketch, sweep) while dropping unused heavy groups
      const slimPlain = getToolsForMode(true, {
        liveScreenShare: true,
        executionMode: true,
        slimExecutionTools: true,
        promptHint: "点开右上角的设置按钮",
      });
      expect(slimPlain.some((t) => t.name === "mouse_click")).toBe(true);
      expect(slimPlain.some((t) => t.name === "annotate_screen")).toBe(true);
      expect(slimPlain.some((t) => t.name === "mouse_sketch")).toBe(true);
      expect(slimPlain.some((t) => t.name === "enable_toolset")).toBe(true);
      expect(slimPlain.some((t) => t.name === "web_search")).toBe(false);
      expect(slimPlain.some((t) => t.name === "memory_save")).toBe(false);
      expect(slimPlain.length).toBeLessThanOrEqual(17);

      expect(inferExecutionToolGroups("打开DeepSeek GitHub仓库看论文")).toContain("web");
      const slimWeb = getToolsForMode(true, {
        liveScreenShare: true,
        executionMode: true,
        slimExecutionTools: true,
        promptHint: "打开DeepSeek GitHub仓库看论文",
      });
      expect(slimWeb.some((t) => t.name === "web_search")).toBe(true);
      expect(slimWeb.some((t) => t.name === "web_fetch")).toBe(true);
    } finally {
      setControlFastThinkingLevel(prevFastLevel);
    }

    // 5. Switching to Voice Mode restores LIVE VOICE narration and smooth mouse speed
    setInteractionMode("voice");
    expect(settings().interactionMode).toBe("voice");
    expect(settings().autoSpeakOutcome).toBe(true);
    expect(resolveEffectiveActionSpeed()).toBe(settings().mouseSpeed);
    const voicePrompt = buildSystemPromptParts(true, true, "帮我看看这里");
    expect(voicePrompt.staticPrefix).not.toContain("EXECUTION MODE");
    expect(voicePrompt.staticPrefix).toContain("LIVE VOICE (知行合一)");

    // 6. Visual fallback text formatter strips tags/markdown cleanly & splits long notes across multiple cards without truncation
    expect(formatSilentVisualFallbackText("[TONE:warm] **已完成**：点击了右上角按钮。")).toBe(
      "已完成：点击了右上角按钮。",
    );
    const longVisualReply = [
      "第一部分：我已经检查完当前仓库的所有配置文件、依赖版本与原生桥接模块，基础校验全部通过。",
      "第二部分：接下来会把屏幕上的文字卡片升级成与主面板一致的原生毛玻璃浮窗，去掉左侧竖条并消除末尾裁切。",
      "第三部分：当内容较多时会自动按段落和句读拆成多张互不重叠的卡片，完整展示每一句话，不再截断成省略号。",
      "第四部分：卡片停留时间会随字数自动延长，鼠标悬停在任意卡片上会立刻暂停倒计时，并可随时点击右上角关闭按钮。",
    ].join("\n");
    const splitCards = splitScreenNoteCards(longVisualReply, { maxWeightedChars: 100, maxLines: 3 });
    expect(splitCards.length).toBeGreaterThanOrEqual(2);
    expect(splitCards.join("\n")).toContain("第一部分");
    expect(splitCards.join("\n")).toContain("第四部分");
    expect(splitCards.join("\n")).not.toContain("…");
    expect(computeAdaptiveNoteHoldSeconds("已完成操作", 1)).toBeGreaterThanOrEqual(8);
    expect(computeAdaptiveNoteHoldSeconds(longVisualReply, splitCards.length)).toBeGreaterThanOrEqual(20);

    // 7. shouldShowExecutionVisualReply decides cleanly across voice mode, non-text annotations, and duplicate notes
    expect(
      shouldShowExecutionVisualReply({
        voiceMode: true,
        replyText: "已完成操作。",
      }),
    ).toBe(false);
    expect(
      shouldShowExecutionVisualReply({
        voiceMode: false,
        replyText: "已完成操作。",
      }),
    ).toBe(true);
    expect(
      shouldShowExecutionVisualReply({
        voiceMode: false,
        replyText: "[TONE:warm] [POINT:100,200:这里]",
      }),
    ).toBe(false);
    // Earlier circle/arrow annotation with no text note MUST NOT suppress final text reply
    expect(
      shouldShowExecutionVisualReply({
        voiceMode: false,
        replyText: "我已经帮你圈出设置按钮了。",
        lastWrittenNoteText: "",
      }),
    ).toBe(true);
    // Earlier unrelated text note MUST NOT suppress final text reply
    expect(
      shouldShowExecutionVisualReply({
        voiceMode: false,
        replyText: "三个冲突开关均已确认关闭。",
        lastWrittenNoteText: "第一阶段：检查配置",
      }),
    ).toBe(true);
    // Identical or substantially covered text note suppresses duplicate card
    expect(
      shouldShowExecutionVisualReply({
        voiceMode: false,
        replyText: "三个冲突开关均已确认关闭。",
        lastWrittenNoteText: "三个冲突开关均已确认关闭",
      }),
    ).toBe(false);
    expect(
      shouldShowExecutionVisualReply({
        voiceMode: false,
        replyText: "三个冲突开关均已确认关闭。",
        lastWrittenNoteText: "三个冲突开关均已确认关闭，原始文件已保留。",
      }),
    ).toBe(false);
    expect(
      shouldShowExecutionVisualReply({
        voiceMode: false,
        replyText: "三个冲突开关均已确认关闭，已完成。",
        lastWrittenNoteText: "三个冲突开关均已确认关闭",
      }),
    ).toBe(false);
  } finally {
    setInteractionMode(prevMode);
  }
});




test("paused takeover cursor phase, header status, and live talk-while-acting narration helpers work", async () => {
  const { realtimeLivePausedInfo } = await import("../../src/agent/live");
  const { buildNaturalToolLeadIn, buildSystemPromptParts } = await import("../../src/agent/runtime");
  const { resolveMainHeaderStatus } = await import("../../src/ui/home");
  const { setAutoSpeakOutcome, settings } = await import("../../src/llm/providers");

  const prevAutoSpeak = settings().autoSpeakOutcome;
  try {
    // 1. Paused takeover cursor payload & header badge
    realtimeLivePausedInfo.set({
      statusLabel: "已暂停（剩余 2 步）· 说「继续」恢复",
      cursorLabel: "已暂停(2步待续)·说继续",
      remainingSteps: ["点击发送GIF", "输入补充消息"],
    });
    const pausedCursor = buildLiveCursorPayload("paused");
    expect(pausedCursor.cmd).toBe("mode");
    expect(pausedCursor.label).toBe("已暂停(2步待续)·说继续");

    const hdr = resolveMainHeaderStatus({
      realtimeLiveConnecting: false,
      realtimeLiveActive: true,
      realtimeLiveStatus: "已暂停（剩余 2 步）· 说「继续」恢复",
      realtimeLiveMuted: false,
      realtimeSessionMode: "live",
      pttPressed: false,
      pttHotkeyLabel: "Fn",
      agentStatus: "idle",
      agentStatusText: "",
      voiceNotice: null,
      recentMemoryHint: null,
      lastSkillLoadedHint: null,
    });
    expect(hdr.primary).toBe("已暂停");
    expect(hdr.dotTone).toBe("amber");
    expect(hdr.pulse).toBe(false);

    // 2. Talk-while-acting prompt guidance & silent-tool bridge cues
    setAutoSpeakOutcome(true);
    const livePrompt = buildSystemPromptParts(true, true, "帮我给微信发张图");
    expect(livePrompt.staticPrefix).toContain("TALK WHILE ACTING");
    expect(livePrompt.staticPrefix).toContain("logs_query");
    expect(buildNaturalToolLeadIn("mouse_click", { label: "发送GIF" })).toBe("好，我先点一下发送GIF");
    expect(buildNaturalToolLeadIn("mcp_image_relay__image_generate", {})).toContain("生成图片");
  } finally {
    realtimeLivePausedInfo.set(null);
    setAutoSpeakOutcome(prevAutoSpeak);
  }
});
