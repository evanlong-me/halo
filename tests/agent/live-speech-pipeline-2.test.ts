import { withVoiceMode } from "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { annotateInterruptedAssistantHistory, decidePreToolSpeechGate, isExplicitScreenQuery, isVisualTeardownToolCall, shouldDedupeLiveScreenFrame, resolveScreenAnnotationStyle } from "../../src/agent/runtime";
import { LocalSpeechPipeline, parseSemanticVoiceDirective } from "../../src/agent/live";
import { beginSpatialCursorAction, clearCursorActivity, CURSOR_PRIORITY, endSpatialCursorAction, resetCursorCoordinatorForTests, setCursorActivity, setCursorDispatchSinkForTests } from "../../src/agent/cursor/status";
import { getToolsForMode } from "../../src/agent/tools/catalog";
import { parseTimingTag, resolvePaceVoiceInstruct } from "../../src/agent/voice";
import { type ChatMessage } from "../../src/llm/protocol";

test("full-duplex interruption history annotation and live real-time frame deduplication work cleanly", () => {
  // 1. Annotating an already-committed assistant reply replaces the unspoken tail with an explicit interruption marker
  const historyWithCommitted: ChatMessage[] = [
    { role: "user", text: "给我介绍一下 Rust 生命周期" },
    {
      role: "assistant",
      text: "生命周期是 Rust 用来保证引用有效的机制。第一部分讲借用检查器，第二部分讲静态生命周期，第三部分讲高阶生命周期。",
    },
  ];
  const marked = annotateInterruptedAssistantHistory(
    historyWithCommitted,
    "生命周期是 Rust 用来保证引用有效的机制。",
  );
  expect(marked.length).toBe(2);
  expect(marked[1].role).toBe("assistant");
  expect((marked[1] as { text: string }).text).toContain("生命周期是 Rust 用来保证引用有效的机制。");
  expect((marked[1] as { text: string }).text).toContain("被用户插话打断");
  expect((marked[1] as { text: string }).text).not.toContain("第三部分讲高阶生命周期");

  // Re-annotating the same already-marked reply is idempotent
  const markedAgain = annotateInterruptedAssistantHistory(marked, "重复调用");
  expect(markedAgain).toEqual(marked);

  // When interrupted mid-stream before assistant message was pushed, appends the interrupted partial turn
  const midStreamHistory: ChatMessage[] = [{ role: "user", text: "讲个故事" }];
  const appended = annotateInterruptedAssistantHistory(midStreamHistory, "从前有座山");
  expect(appended.length).toBe(2);
  expect(appended[1].role).toBe("assistant");
  expect((appended[1] as { text: string }).text).toContain("从前有座山");
  expect((appended[1] as { text: string }).text).toContain("被用户插话打断");

  // 2. Explicit screen query detection
  expect(isExplicitScreenQuery("你看屏幕上这个按钮怎么点")).toBe(true);
  expect(isExplicitScreenQuery("帮我看一眼现在的报错")).toBe(true);
  expect(isExplicitScreenQuery("What's on my screen right now?")).toBe(true);
  expect(isExplicitScreenQuery("明天北京天气怎么样")).toBe(false);

  // 3. Static-screen live frame dedup saves visual tokens during chitchat, never hides real changes
  expect(
    shouldDedupeLiveScreenFrame({
      prevFrameHash: "12345",
      prevFrontmostApp: "Chrome",
      nextFrameHash: "12345",
      nextFrontmostApp: "Chrome",
      forceIncludeImage: false,
      historyHasImage: true,
    }),
  ).toBe(true);
  expect(
    shouldDedupeLiveScreenFrame({
      prevFrameHash: "12345",
      prevFrontmostApp: "Chrome",
      nextFrameHash: "99999",
      nextFrontmostApp: "Chrome",
      forceIncludeImage: false,
      historyHasImage: true,
    }),
  ).toBe(false);
  expect(
    shouldDedupeLiveScreenFrame({
      prevFrameHash: "12345",
      prevFrontmostApp: "Chrome",
      nextFrameHash: "12345",
      nextFrontmostApp: "Cursor",
      forceIncludeImage: false,
      historyHasImage: true,
    }),
  ).toBe(false);
  expect(
    shouldDedupeLiveScreenFrame({
      prevFrameHash: "12345",
      prevFrontmostApp: "Chrome",
      nextFrameHash: "12345",
      nextFrontmostApp: "Chrome",
      forceIncludeImage: true,
      historyHasImage: true,
    }),
  ).toBe(false);
  expect(
    shouldDedupeLiveScreenFrame({
      prevFrameHash: "12345",
      prevFrontmostApp: "Chrome",
      nextFrameHash: "12345",
      nextFrontmostApp: "Chrome",
      forceIncludeImage: false,
      historyHasImage: false,
    }),
  ).toBe(false);
});




test("LocalSpeechPipeline skips onSpeakingStart when TTS enqueue is dropped/rejected and exposes probe & wait_for_speech schemas", async () => {
  await withVoiceMode(async () => {
  let speakingStarted = 0;
  const dropped = new LocalSpeechPipeline({
    turnGen: 777,
    stepIndex: 0,
    onSpeakingStart: () => {
      speakingStarted += 1;
    },
    enqueueSink: async () => false,
  });
  dropped.pushDelta("这句已经被打断丢弃了。");
  await dropped.finish(false);
  expect(speakingStarted).toBe(0);

  const accepted = new LocalSpeechPipeline({
    turnGen: 778,
    stepIndex: 0,
    onSpeakingStart: () => {
      speakingStarted += 1;
    },
    enqueueSink: async () => true,
  });
  accepted.pushDelta("这句正常入队播报。");
  await accepted.finish(false);
  expect(speakingStarted).toBe(1);

  const tools = getToolsForMode(true, { liveScreenShare: true });
  const sweep = tools.find((t) => t.name === "screen_sweep_sample");
  const modeEnum = ((sweep?.parameters.properties as Record<string, Record<string, unknown>>)?.mode?.enum ??
    []) as string[];
  expect(modeEnum).toContain("probe");
  expect(Object.keys((sweep?.parameters.properties ?? {}) as Record<string, unknown>)).toContain("points");
  expect(Object.keys((sweep?.parameters.properties ?? {}) as Record<string, unknown>)).toContain("wake_hover");

  // Step-paced narration controls: dedicated `wait_for_speech` tool + optional `wait_for_speech` param on real mouse tools
  const waitSpeech = tools.find((t) => t.name === "wait_for_speech");
  expect(waitSpeech).toBeDefined();
  const mouseMove = tools.find((t) => t.name === "mouse_move");
  const mouseClick = tools.find((t) => t.name === "mouse_click");
  expect(Object.keys((mouseMove?.parameters.properties ?? {}) as Record<string, unknown>)).toContain("wait_for_speech");
  expect(Object.keys((mouseClick?.parameters.properties ?? {}) as Record<string, unknown>)).toContain("wait_for_speech");

  // Semantic farewell `end_voice_session` tool is exposed in live voice mode (with or without vision) and hidden in text mode
  expect(tools.find((t) => t.name === "end_voice_session")).toBeDefined();
  expect(getToolsForMode(false, { liveVoiceMode: true }).find((t) => t.name === "end_voice_session")).toBeDefined();
  expect(getToolsForMode(true).find((t) => t.name === "end_voice_session")).toBeUndefined();

  // Semantic voice directive stream parser cleanly handles partial prefixes, guard decisions, farewell, and plain speech
  expect(parseSemanticVoiceDirective("[GUARD_", false)).toEqual({
    pending: true,
    directive: null,
    spokenText: "",
  });
  expect(parseSemanticVoiceDirective("[GUARD_APPROVE] 好，这就帮你执行。", false)).toEqual({
    pending: false,
    directive: "guard_approve",
    spokenText: "好，这就帮你执行。",
  });
  expect(parseSemanticVoiceDirective("[GUARD_REJECT] 好的，已取消这步。", false)).toEqual({
    pending: false,
    directive: "guard_reject",
    spokenText: "好的，已取消这步。",
  });
  expect(parseSemanticVoiceDirective("[END_SESSION] 好嘞，有事随时叫我，拜拜！", false)).toEqual({
    pending: false,
    directive: "end_session",
    spokenText: "好嘞，有事随时叫我，拜拜！",
  });
  expect(parseSemanticVoiceDirective("这条命令只会清理缓存目录，确认要继续吗？", false)).toEqual({
    pending: false,
    directive: null,
    spokenText: "这条命令只会清理缓存目录，确认要继续吗？",
  });
  });
});




test("three-state LocalSpeechPipeline handles act_first buffering, pure Q&A release, speak_first override, and turn-locked pace instruct", async () => {
  await withVoiceMode(async () => {
  // 1. Tag parser cleanly strips [TIMING:...] without touching spoken prose
  expect(parseTimingTag("[TIMING:speak_first] 大家好，这一步演示结束后再停录屏。")).toEqual({
    cleanText: "大家好，这一步演示结束后再停录屏。",
    timingMode: "speak_first",
  });
  expect(parseTimingTag("[TIMING:act_first] 好，马上静音。")).toEqual({
    cleanText: "好，马上静音。",
    timingMode: "act_first",
  });

  // 2. `act_first` + pending tool calls: silently drops pre-action filler (zero TTS enqueued!)
  const actFirstDropped: string[] = [];
  const pActTool = new LocalSpeechPipeline({
    turnGen: 801,
    stepIndex: 0,
    initialTimingMode: "act_first",
    enqueueSink: async (_gen, clause) => {
      actFirstDropped.push(clause);
      return true;
    },
  });
  pActTool.pushDelta("好的，我马上帮你点一下静音按钮。");
  pActTool.markToolCallStarted("mouse_click");
  await pActTool.finish(true);
  expect(actFirstDropped).toEqual([]);
  expect(pActTool.hasEnqueuedSpeech()).toBe(false);

  // 3. `act_first` + NO tool calls (pure Q&A): releases ALL held clauses in exact sentence order
  const actFirstChat: string[] = [];
  const pActChat = new LocalSpeechPipeline({
    turnGen: 802,
    stepIndex: 0,
    initialTimingMode: "act_first",
    enqueueSink: async (_gen, clause) => {
      actFirstChat.push(clause);
      return true;
    },
  });
  pActChat.pushDelta("今天北京晴天，最高温度二十度。");
  pActChat.pushDelta("晚上稍微有点凉，记得带件外套。");
  await pActChat.finish(false);
  expect(actFirstChat.join("")).toBe("今天北京晴天，最高温度二十度。晚上稍微有点凉，记得带件外套。");

  // 4. Concurrent System One promise resolves before finish + locks turn pace instruct for clause coalescing
  const seenInstructs: string[] = [];
  const pConcurrent = new LocalSpeechPipeline({
    turnGen: 803,
    stepIndex: 0,
    initialTimingMode: "concurrent",
    timingDecisionPromise: Promise.resolve({ timingMode: "speak_first", pace: "steady" }),
    timingWaitBudgetMs: 120,
    enqueueSink: async (_gen, _clause, _voice, instruct) => {
      seenInstructs.push(instruct);
      return true;
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  pConcurrent.pushDelta("先介绍一下这里的功能。");
  pConcurrent.pushDelta("介绍完我再帮你点进去。");
  await pConcurrent.finish(true);
  expect(pConcurrent.getEffectiveTimingMode()).toBe("speak_first");
  expect(seenInstructs.length).toBe(2);
  expect(seenInstructs[0]).toBe(resolvePaceVoiceInstruct("steady"));
  expect(seenInstructs[1]).toBe(seenInstructs[0]);

  // 5. Explicit LLM `[TIMING:speak_first]` tag overrides initial `act_first` immediately
  const explicitClauses: string[] = [];
  const pExplicit = new LocalSpeechPipeline({
    turnGen: 804,
    stepIndex: 0,
    initialTimingMode: "act_first",
    enqueueSink: async (_gen, clause) => {
      explicitClauses.push(clause);
      return true;
    },
  });
  pExplicit.pushDelta("[TIMING:speak_first] 这一段讲完之后，我们再停止录屏。");
  pExplicit.markToolCallStarted("mouse_click");
  await pExplicit.finish(true);
  expect(pExplicit.getEffectiveTimingMode()).toBe("speak_first");
  expect(explicitClauses.join("")).toBe("这一段讲完之后，我们再停止录屏。");
  });
});




test("multi-style progressive on-screen drawing/writing, tool spoken_text playback, and visual speech sync", async () => {
  await withVoiceMode(async () => {
  // 1. Multi-style screen annotation trajectory selection (including new shapes & progressive writing)
  expect(resolveScreenAnnotationStyle("auto", 310, 48, "B站搜索框")).toBe("underline");
  expect(resolveScreenAnnotationStyle(undefined, 120, 340, "侧边栏")).toBe("bracket");
  expect(resolveScreenAnnotationStyle("auto", 280, 190, "视频画面")).toBe("box");
  expect(resolveScreenAnnotationStyle("auto", 36, 36, "关闭图标")).toBe("arrow");
  expect(resolveScreenAnnotationStyle("auto", 110, 42, "换一换按钮")).toBe("circle");
  expect(resolveScreenAnnotationStyle("box", 36, 36, "小图标")).toBe("box");
  expect(resolveScreenAnnotationStyle("arrow", 300, 40, "标题")).toBe("arrow");
  expect(resolveScreenAnnotationStyle("text", 300, 40, "")).toBe("text");
  expect(resolveScreenAnnotationStyle("highlight", 200, 30, "")).toBe("highlight");
  expect(resolveScreenAnnotationStyle("check", 48, 48, "")).toBe("check");
  expect(resolveScreenAnnotationStyle("cross", 48, 48, "")).toBe("cross");
  expect(resolveScreenAnnotationStyle("star", 60, 60, "")).toBe("star");
  expect(resolveScreenAnnotationStyle("freehand", 100, 100, "")).toBe("freehand");
  expect(resolveScreenAnnotationStyle("clear", 0, 0, "")).toBe("clear");

  // 2. annotate_screen tool exposes full on-screen drawing & progressive writing schema
  const tools = getToolsForMode(true, { liveScreenShare: true, liveVoiceMode: true });
  const annotateTool = tools.find((t) => t.name === "annotate_screen");
  const annotateProps = (
    annotateTool?.parameters as { properties?: Record<string, { enum?: string[] }> }
  )?.properties;
  expect(annotateProps?.style?.enum).toEqual([
    "auto",
    "circle",
    "box",
    "underline",
    "arrow",
    "line",
    "highlight",
    "bracket",
    "check",
    "cross",
    "star",
    "freehand",
    "text",
    "clear",
  ]);
  expect(annotateProps?.text).toBeDefined();
  expect(annotateProps?.points).toBeDefined();
  expect(annotateProps?.to_x).toBeDefined();
  expect(annotateProps?.to_y).toBeDefined();
  expect(annotateProps?.keep_existing).toBeDefined();
  expect(annotateProps?.color).toBeDefined();
  expect(annotateProps?.wait_for_speech).toBeDefined();

  // 3. LocalSpeechPipeline.speakImmediate actually speaks tool spoken_text & deduplicates
  const enqueued: Array<{ turnGen: number; clause: string }> = [];
  const pipe = new LocalSpeechPipeline({
    turnGen: 77,
    stepIndex: 0,
    initialTimingMode: "speak_first",
    enqueueSink: async (turnGen, clause) => {
      enqueued.push({ turnGen, clause });
      return true;
    },
  });
  const spoke = await pipe.speakImmediate("大家好，我是 Halo。先看看上面的搜索框。");
  expect(spoke).toBe(true);
  expect(pipe.hasEnqueuedSpeech()).toBe(true);
  expect(enqueued.length).toBeGreaterThanOrEqual(1);
  expect(enqueued[0].turnGen).toBe(77);
  const dupCountBefore = enqueued.length;
  const dupSpoke = await pipe.speakImmediate("大家好，我是 Halo。先看看上面的搜索框。");
  expect(dupSpoke).toBe(false);
  expect(enqueued.length).toBe(dupCountBefore);

  // 4. LocalSpeechPipeline holds narration under visual_first until on-screen drawing finishes
  expect(parseTimingTag("[TIMING:visual_first] 你看这里就是设置按钮。")).toEqual({
    cleanText: "你看这里就是设置按钮。",
    timingMode: "visual_first",
  });
  const spokenOrder: string[] = [];
  const pVisual = new LocalSpeechPipeline({
    turnGen: 901,
    stepIndex: 0,
    initialTimingMode: "visual_first",
    enqueueSink: async (_gen, clause) => {
      spokenOrder.push(clause);
      return true;
    },
  });
  pVisual.pushDelta("你看右上角这个齿轮图标，点进去就能改快捷键。");
  pVisual.markToolCallStarted("annotate_screen");
  await pVisual.finish(true, ["annotate_screen"]);
  expect(spokenOrder).toEqual([]);
  expect(pVisual.hasHeldVisualSpeech()).toBe(true);
  const released = await pVisual.releaseHeldVisualSpeech();
  expect(released).toBe(true);
  expect(spokenOrder.join("")).toBe("你看右上角这个齿轮图标，点进去就能改快捷键。");

  // 5. Teardown speech protection applies to annotate_screen(clear) and end_voice_session
  expect(isVisualTeardownToolCall("annotate_screen", { style: "clear" })).toBe(true);
  expect(isVisualTeardownToolCall("annotate_screen", { style: "circle" })).toBe(false);
  expect(isVisualTeardownToolCall("end_voice_session")).toBe(true);

  expect(
    decidePreToolSpeechGate({
      timingMode: "concurrent",
      toolCalls: [{ name: "annotate_screen", arguments: { style: "clear" } }],
      hasEnqueuedSpeechInThisStep: false,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
    }),
  ).toBe("wait_idle");

  expect(
    decidePreToolSpeechGate({
      timingMode: "concurrent",
      toolCalls: [{ name: "annotate_screen", arguments: { x: 500, y: 300, label: "按钮" } }],
      hasEnqueuedSpeechInThisStep: false,
      hasHeldVisualSpeechInThisStep: true,
      priorOrCurrentSpeechBusy: true,
    }),
  ).toBe("wait_idle");

  expect(
    decidePreToolSpeechGate({
      timingMode: "act_first",
      toolCalls: [{ name: "mouse_click", arguments: { x: 500, y: 300 } }],
      hasEnqueuedSpeechInThisStep: false,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
    }),
  ).toBe("none");

  for (const name of ["annotate_screen", "open_app", "keyboard_hotkey"]) {
    const props = (
      tools.find((t) => t.name === name)?.parameters as {
        properties?: Record<string, unknown>;
      }
    )?.properties;
    expect(props?.wait_for_speech).toBeDefined();
  }

  // 6. Clearing all cursor activities always emits `hide` even after spatial actions (never leaves stale labels)
  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });
  try {
    const tok = beginSpatialCursorAction("点击按钮");
    setCursorActivity({
      id: "live_voice",
      label: "聆听中…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      isWork: false,
    });
    endSpatialCursorAction(tok);
    clearCursorActivity("live_voice");
    expect(dispatched.at(-1)).toEqual({ cmd: "hide" });
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
  });
});
