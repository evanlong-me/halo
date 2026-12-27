import { withVoiceMode } from "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { sanitizeMessageHistory } from "../../src/agent/memory/context";
import { classifyRealtimeInterruption, isCriticalMidActionSpeech, isIncompleteTrailingUtterance, isLikelyNoiseTranscript, isLiveActionCancelIntent, isLivePivotOrInterruptIntent, LocalSpeechPipeline, waitForLocalSpeechIdle } from "../../src/agent/live";
import { isPrematureCompletionClaim } from "../../src/agent/voice";
import { formatOpenAIMessages, type ChatMessage } from "../../src/llm/protocol";

test("isLiveActionCancelIntent matches short stop/cancel commands and ignores longer task instructions", () => {
  expect(isLiveActionCancelIntent("停")).toBe(true);
  expect(isLiveActionCancelIntent("停一下！")).toBe(true);
  expect(isLiveActionCancelIntent("别点了")).toBe(true);
  expect(isLiveActionCancelIntent("先别动")).toBe(true);
  expect(isLiveActionCancelIntent("莫动")).toBe(true);
  expect(isLiveActionCancelIntent("算了吧")).toBe(true);
  expect(isLiveActionCancelIntent("stop it")).toBe(true);
  expect(isLiveActionCancelIntent("Cancel")).toBe(true);

  expect(isLiveActionCancelIntent("帮我取消订阅这个频道")).toBe(false);
  expect(isLiveActionCancelIntent("点击停止录制按钮")).toBe(false);
  expect(isLiveActionCancelIntent("把音乐暂停一下")).toBe(false);
  expect(isLiveActionCancelIntent("stop the background music app")).toBe(false);
});






test("Full-Duplex LocalSpeechPipeline allows fluent speech while operating tools and blocks premature completion claims", async () => {
  await withVoiceMode(async () => {
  expect(isPrematureCompletionClaim("已经帮你打开设置了！")).toBe(true);
  expect(isPrematureCompletionClaim("搞定了，已经切到深色模式。")).toBe(true);
  expect(isPrematureCompletionClaim("All done, switched to dark mode.")).toBe(true);
  expect(isPrematureCompletionClaim("好，我帮你打开设置看下")).toBe(false);

  const spoken: Array<{ turnGen: number; clause: string }> = [];
  const sink = async (turnGen: number, clause: string) => {
    spoken.push({ turnGen, clause });
  };

  // Case 1: Model prematurely claims "已经帮你点开设置了！" right before a tool call -> skipped!
  const step0 = new LocalSpeechPipeline({
    turnGen: 500,
    stepIndex: 0,
    deferPrematureCompletion: true,
    enqueueSink: sink,
  });
  step0.pushDelta("已经帮你点开设置了！");
  step0.markToolCallStarted("mouse_click");
  await step0.finish(true);
  expect(spoken.length).toBe(0);

  // Case 2: Full-duplex live narration WHILE executing tools flows naturally (not locked at 24 chars!)
  const step0Good = new LocalSpeechPipeline({
    turnGen: 501,
    stepIndex: 0,
    deferPrematureCompletion: true,
    enqueueSink: sink,
  });
  step0Good.pushDelta("好嘞，我先把系统设置拉起来。");
  step0Good.markToolCallStarted("open_app");
  step0Good.pushDelta("顺便帮你看一眼外观设置在哪里。");
  await step0Good.finish(true);
  expect(spoken.length).toBe(2);
  expect(spoken[0]).toEqual({ turnGen: 501, clause: "好嘞，我先把系统设置拉起来。" });
  expect(spoken[1]).toEqual({ turnGen: 501, clause: "顺便帮你看一眼外观设置在哪里。" });

  // Case 3: Intermediate step 1 while previous step is still speaking STILL speaks live updates on the same turnGen!
  const step1Live = new LocalSpeechPipeline({
    turnGen: 501,
    stepIndex: 1,
    deferPrematureCompletion: true,
    isSpeakerActive: () => true,
    enqueueSink: sink,
  });
  step1Live.pushDelta("我点开外观菜单给你切深色。");
  step1Live.markToolCallStarted("mouse_click");
  await step1Live.finish(true);
  expect(spoken.length).toBe(3);
  expect(spoken[2]).toEqual({ turnGen: 501, clause: "我点开外观菜单给你切深色。" });

  // Case 4: Final step 2 (zero tool calls) releases the completion summary on the SAME shared turnGen!
  const step2Final = new LocalSpeechPipeline({
    turnGen: 501,
    stepIndex: 2,
    deferPrematureCompletion: true,
    enqueueSink: sink,
  });
  step2Final.pushDelta("搞定了，已经给你切到深色模式啦！");
  await step2Final.finish(false);
  expect(spoken.length).toBe(4);
  expect(spoken[3]).toEqual({ turnGen: 501, clause: "搞定了，已经给你切到深色模式啦！" });
  });
});




test("live interruption pivot detection, noise transcript filtering, speech sync, and long-dialog OpenAI hygiene", async () => {
  await withVoiceMode(async () => {
  // 1. Topic pivot vs pure cancel vs minor refinement
  expect(isLivePivotOrInterruptIntent("先别弄这个了，帮我看看日历")).toBe(true);
  expect(isLivePivotOrInterruptIntent("换个话题，我想问一下明天的天气")).toBe(true);
  expect(isLivePivotOrInterruptIntent("等等，我是想搜 React 文档")).toBe(true);
  expect(isLivePivotOrInterruptIntent("Wait, actually check my emails instead")).toBe(true);
  expect(isLivePivotOrInterruptIntent("停一下")).toBe(false); // pure cancel handled separately
  expect(isLivePivotOrInterruptIntent("再往下滚一点")).toBe(false); // mid-action refinement

  // 2. Ambient noise / ASR hallucination filtering preserves real short commands
  expect(isLikelyNoiseTranscript("")).toBe(true);
  expect(isLikelyNoiseTranscript("。。。")).toBe(true);
  expect(isLikelyNoiseTranscript("[音乐]")).toBe(true);
  expect(isLikelyNoiseTranscript("嗯。")).toBe(true);
  expect(isLikelyNoiseTranscript("谢谢观看")).toBe(true);
  expect(isLikelyNoiseTranscript("停")).toBe(false);
  expect(isLikelyNoiseTranscript("好")).toBe(false);
  expect(isLikelyNoiseTranscript("继续")).toBe(false);
  expect(isLikelyNoiseTranscript("打开系统设置")).toBe(false);

  // 3. LocalSpeechPipeline tracks spoken text on interruption & caps redundant intermediate backlog
  const emitted: string[] = [];
  let speakingNow = false;
  const pipe = new LocalSpeechPipeline({
    turnGen: 601,
    stepIndex: 0,
    isSpeakerActive: () => speakingNow,
    enqueueSink: async (_gen, clause) => {
      emitted.push(clause);
      speakingNow = true;
    },
  });
  pipe.pushDelta("好嘞，我先帮你打开系统设置。");
  const started = await pipe.waitForAudioStart(200);
  expect(started).toBe(true);
  expect(pipe.getSpokenText()).toBe("好嘞，我先帮你打开系统设置。");
  pipe.cancel();
  expect(pipe.wasInterrupted()).toBe(true);

  const step1Backlog: string[] = [];
  const step1Pipe = new LocalSpeechPipeline({
    turnGen: 601,
    stepIndex: 1,
    isSpeakerActive: () => true,
    enqueueSink: async (_gen, clause) => {
      step1Backlog.push(clause);
    },
  });
  step1Pipe.markToolCallStarted("mouse_click");
  step1Pipe.pushDelta("第一句边聊边操作。第二句也能顺畅接上。第三句同样自然播完不截断。");
  await step1Pipe.finish(true);
  expect(step1Backlog.join("")).toBe("第一句边聊边操作。第二句也能顺畅接上。第三句同样自然播完不截断。");

  // 4. Long-conversation sanitization strips empty assistant turns & merges consecutive OpenAI user turns
  const messyHistory: ChatMessage[] = [
    { role: "user", text: "第一句" },
    { role: "assistant", text: "   " },
    { role: "user", text: "第二句补充" },
    { role: "assistant", text: "收到，我来帮你处理。" },
  ];
  const cleaned = sanitizeMessageHistory(messyHistory);
  expect(cleaned.length).toBe(3);
  const oai = formatOpenAIMessages("SYS", cleaned);
  expect(oai.map((m) => m.role)).toEqual(["system", "user", "assistant"]);
  expect(String(oai[1].content)).toContain("第一句");
  expect(String(oai[1].content)).toContain("第二句补充");
  });
});




test("full-duplex talk-while-acting speaks freely across tool steps while holding premature completion claims and supporting step-paced waitForLocalSpeechIdle", async () => {
  await withVoiceMode(async () => {
  expect(isCriticalMidActionSpeech("这里需要你先扫码登录一下。")).toBe(true);
  expect(isCriticalMidActionSpeech("没找到目标按钮，请问要点哪一个？")).toBe(true);
  expect(isCriticalMidActionSpeech("我再帮你点开设置看看。")).toBe(false);

  const spoken: string[] = [];
  const sink = async (_gen: number, clause: string) => {
    spoken.push(clause);
  };

  // Explicit maxToolStepClauses is still honored if a caller sets it
  const step0 = new LocalSpeechPipeline({
    turnGen: 700,
    stepIndex: 0,
    deferPrematureCompletion: true,
    maxToolStepClauses: 1,
    enqueueSink: sink,
  });
  step0.pushDelta("好，我来帮你弄。");
  step0.markToolCallStarted("open_app");
  step0.pushDelta("我先点一下这里再看看。");
  await step0.finish(true);
  expect(spoken).toEqual(["好，我来帮你弄。"]);

  // Default proactive full-duplex mode speaks naturally on intermediate tool steps (no legacy quiet-step lock)
  const step1Narration = new LocalSpeechPipeline({
    turnGen: 700,
    stepIndex: 1,
    deferPrematureCompletion: true,
    enqueueSink: sink,
  });
  step1Narration.pushDelta("我先把鼠标移到输入框这里，准备粘贴内容。");
  step1Narration.markToolCallStarted("mouse_click");
  await step1Narration.finish(true);
  expect(spoken).toEqual([
    "好，我来帮你弄。",
    "我先把鼠标移到输入框这里，准备粘贴内容。",
  ]);

  // Step-paced synchronization (`waitForLocalSpeechIdle`) waits cleanly until busy probe turns idle
  let checks = 0;
  const drained = await waitForLocalSpeechIdle(600, undefined, {
    minGraceMs: 0,
    probeBusy: () => {
      checks += 1;
      return checks < 3;
    },
  });
  expect(drained).toBe(true);
  expect(checks).toBeGreaterThanOrEqual(3);
  });
});




test("classifyRealtimeInterruption cleanly separates normal side interruptions from explicit task steering, pivot, cancel, and Action Guard voice replies", () => {
  // 1. Normal interruptions while a background task is running MUST NOT steer or abort the task
  expect(
    classifyRealtimeInterruption("现在几点了？", { hasActiveTask: true }),
  ).toBe("normal_interrupt");
  expect(
    classifyRealtimeInterruption("顺便问一下明天北京天气怎么样", { hasActiveTask: true }),
  ).toBe("normal_interrupt");
  expect(
    classifyRealtimeInterruption("Rust 的 Pin 是干什么用的", { hasActiveTask: true }),
  ).toBe("normal_interrupt");
  expect(
    classifyRealtimeInterruption("换个话题，明天星期几？", { hasActiveTask: true }),
  ).toBe("normal_interrupt");
  expect(
    classifyRealtimeInterruption("Quick question, what day is tomorrow?", { hasActiveTask: true }),
  ).toBe("normal_interrupt");

  // 2. Explicit task steering commands reliably steer the ongoing task
  expect(
    classifyRealtimeInterruption("改用 Chrome 打开", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("不对，点左边那个按钮", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("再往下滚一点", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("顺便把标题也改一下", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("把输出改成中文表格", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("跳过这步", { hasActiveTask: true }),
  ).toBe("steer");
  expect(
    classifyRealtimeInterruption("switch to Safari instead", { hasActiveTask: true }),
  ).toBe("steer");

  // 3. Explicit abandon / natural topic pivot cleanly switches tasks
  expect(
    classifyRealtimeInterruption("先别弄这个了，帮我看看日历", { hasActiveTask: true }),
  ).toBe("pivot");
  expect(
    classifyRealtimeInterruption("算了，帮我查一下明天的机票", { hasActiveTask: true }),
  ).toBe("pivot");
  expect(
    classifyRealtimeInterruption("换个话题，帮我打开备忘录", { hasActiveTask: true }),
  ).toBe("pivot");
  expect(
    classifyRealtimeInterruption("先放一放，帮我看下邮件", { hasActiveTask: true }),
  ).toBe("pivot");
  expect(
    classifyRealtimeInterruption("Forget that, open Slack", { hasActiveTask: true }),
  ).toBe("pivot");
  expect(
    classifyRealtimeInterruption("Switch topic, open Calendar", { hasActiveTask: true }),
  ).toBe("pivot");

  // 4. Short stop / cancel commands including newly covered interjections
  for (const phrase of ["停", "等等", "等一下", "暂停", "取消", "别打了", "stop", "hold on"]) {
    expect(classifyRealtimeInterruption(phrase, { hasActiveTask: true })).toBe("cancel");
  }

  // 5. Action Guard voice replies ALWAYS route to pure LLM semantic interpretation (no hardcoded keywords!)
  for (const utterance of [
    "没事那个缓存本来就要删，放手干吧",
    "算了太危险了先别动",
    "这条命令会影响我桌面上的文件吗？",
    "go ahead and run it",
  ]) {
    expect(
      classifyRealtimeInterruption(utterance, { hasActiveTask: true, hasPendingActionGuard: true }),
    ).toBe("action_guard_semantic");
  }
  expect(
    classifyRealtimeInterruption("嗯", { hasActiveTask: true, hasPendingActionGuard: true }),
  ).toBe("noise");

  // 6. Soft reset takes precedence over cancel/pivot, and noise is always filtered
  expect(
    classifyRealtimeInterruption("算了，重新开始", { hasActiveTask: true, isSoftReset: true }),
  ).toBe("soft_reset");
  expect(classifyRealtimeInterruption("嗯", { hasActiveTask: true })).toBe("noise");
  expect(classifyRealtimeInterruption("[音乐]", { hasActiveTask: true })).toBe("noise");

  // 7. When no background task is running, regular speech starts a normal foreground turn
  expect(
    classifyRealtimeInterruption("帮我看看今天的新闻", { hasActiveTask: false }),
  ).toBe("new_turn");
});




test("isIncompleteTrailingUtterance holds unfinished half-sentences while passing complete commands with 0ms delay, and actionable mid-task directives steer instead of dropping to side-channel", () => {
  // Incomplete half-sentences (including ASR-appended trailing "。") -> hold briefly to stitch continuation
  for (const frag of [
    "帮我把",
    "打开那个",
    "点一下那个",
    "把刚才",
    "然后",
    "那个",
    "兄弟，把你所有记忆和。",
    "还有我们之前的。",
    "open the",
    "can you",
  ]) {
    expect(isIncompleteTrailingUtterance(frag)).toBe(true);
  }
  // Complete commands & short stops -> 0ms wait
  for (const full of [
    "停",
    "停。",
    "确认",
    "打开微信",
    "打开微信。",
    "播放周杰伦的稻香",
    "点一下发送",
    "帮我把窗口关掉",
    "open Safari",
  ]) {
    expect(isIncompleteTrailingUtterance(full)).toBe(false);
  }

  // Mid-task actionable continuations & corrections route to `steer` instead of toolless side-channel
  for (const directive of [
    "播放周杰伦的稻香",
    "我让你点的是搜索框",
    "点那个红色的",
    "搜一下周杰伦",
    "输入你好",
    "点偏了",
    "play the next song",
  ]) {
    expect(classifyRealtimeInterruption(directive, { hasActiveTask: true })).toBe("steer");
  }

  // Pure unrelated questions remain on concurrent side-channel
  expect(classifyRealtimeInterruption("现在几点了？", { hasActiveTask: true })).toBe("normal_interrupt");
  expect(classifyRealtimeInterruption("Rust 的 Pin 是干什么用的", { hasActiveTask: true })).toBe(
    "normal_interrupt",
  );
});
