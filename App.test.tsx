import { setColorScheme } from "nsh";
import { expect, open, test } from "nsh/test";
import {
  buildEffectiveSystemPrompt,
  buildLocalFallbackSummary,
  findSafeSplitIndex,
  isContextOverflowError,
  pruneEphemeralPayloads,
} from "./src/agent/context";
import {
  getReplayableCachedSteps,
  isForbiddenGuiShellCommand,
  resolveReplaySpokenOutcome,
} from "./src/agent/runner";
import {
  appendSessionPrompt,
  buildReplayPrompt,
  TRAJECTORY_TOOLS,
  type AgentSession,
} from "./src/agent/sessions";
import { getToolsForMode } from "./src/agent/tools";
import { parseBingRssXml, stripHtmlToText } from "./src/agent/web";
import {
  TTS_PREVIEW_INSTRUCT,
  TTS_PREVIEW_STORY,
  inferContextVoiceInstruct,
  parseVoiceToneTag,
} from "./src/agent/voice";
import { detectImageMimeType, type ChatMessage } from "./src/llm/client";
import { DEFAULT_PTT_HOTKEY, settings } from "./src/llm/providers";
import { parsePointTag } from "./src/llm/realtime";
import { DARK_THEME, LIGHT_THEME, theme } from "./src/ui/theme";

test("renders simplified Halo HUD exclusively and toggles control/realtime mode", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Halo");
  expect(app.texts()).toContain("操控");
  expect(app.texts()).toContain("快捷指令");
  expect(app.texts()).not.toContain("引导");
  expect(app.texts()).not.toContain("macOS 权限中心");
  expect(app.texts()).not.toContain("画面流 1 FPS");
  expect(app.texts()).not.toContain("零像素 UI 树");

  await app.press("操控");
  expect(app.texts()).toContain("实时");
  expect(app.texts()).toContain("实时通话");
  expect(app.texts()).not.toContain("画面流 1 FPS");
  expect(app.texts()).not.toContain("零像素 UI 树");

  await app.press("实时");
  expect(app.texts()).toContain("操控");
});

test("opens settings exclusively and switches overseas/domestic providers", async () => {
  const app = await open("./App.tsx");
  await app.press("设置");
  expect(app.texts()).toContain("本地语音模型（中英混合）");
  expect(app.texts()).toContain("Qwen3-ASR 0.6B");
  expect(app.texts()).toContain("Qwen3-TTS 1.7B CustomVoice 8-bit");
  expect(app.texts()).toContain("gpt-realtime-2.1");
  expect(app.texts()).toContain("全局按住说话 (Push-to-Talk)");
  expect(app.texts()).toContain("右侧 Option");
  expect(app.texts()).toContain("录制自定义按键");
  expect(app.texts()).not.toContain("无感画面流 (1 FPS)");
  expect(app.texts()).not.toContain("严格零像素 UI 树");
  expect(app.texts()).toContain("交互与操作音效");
  expect(app.texts()).not.toContain("最大步数");
  expect(app.texts()).not.toContain("快捷指令");
  expect(app.texts()).toContain("海外主流厂家");
  expect(app.texts()).toContain("OpenAI");
  expect(app.texts()).toContain("Claude");
  expect(app.texts()).toContain("Gemini");
  expect(app.texts()).toContain("千问");
  expect(app.texts()).toContain("DeepSeek");
  expect(app.texts()).toContain("智谱 GLM");
  expect(app.texts()).toContain("Kimi");
  expect(app.texts()).toContain("豆包");
  expect(app.texts()).toContain("MiniMax");

  await app.press("OpenAI");
  expect(app.texts()).toContain("gpt-6.2-sol");

  await app.press("Claude");
  expect(app.texts()).toContain("Anthropic (Claude)");
  expect(app.texts()).toContain("claude-sonnet-5-5");

  await app.press("千问");
  expect(app.texts()).toContain("通义千问 (Qwen)");
  expect(app.texts()).toContain("qwen3.6-plus");

  await app.press("DeepSeek");
  expect(app.texts()).toContain("deepseek-flash");
});

test("opens macOS permissions center exclusively and shows core permissions", async () => {
  const app = await open("./App.tsx");
  const permLabel = app.texts().find((t) => /^权限 \d+\/\d+$/.test(t));
  expect(permLabel).toBeDefined();
  await app.press(permLabel!);
  await app.waitFor("辅助功能 (Accessibility)", { timeout: 5000 });
  expect(app.texts()).toContain("macOS 权限中心");
  expect(app.texts()).not.toContain("快捷指令");
  expect(app.texts()).toContain("一键依次授权");
  expect(app.texts()).toContain("在 Finder 中显示");
  expect(app.texts()).toContain("复制路径");
  expect(app.texts()).toContain("辅助功能 (Accessibility)");
  expect(app.texts()).toContain("屏幕录制 (Screen Recording)");
  expect(app.texts()).toContain("麦克风 (Microphone)");
  expect(app.texts()).toContain("自动化 (Automation / AppleEvents)");
  expect(app.texts()).not.toContain("完全磁盘访问 (Full Disk Access)");
  expect(app.texts()).not.toContain("输入监控 (Input Monitoring)");
  expect(app.texts()).not.toContain("扩展权限");
});

test("creates a persistent Agent trajectory and returns to history list", async () => {
  const app = await open("./App.tsx");
  await app.press("查看当前系统资源占用与最耗电应用");
  await app.waitFor("列表", { timeout: 3000 });
  expect(app.texts()).toContain("列表");
  expect(app.texts()).toContain("查看当前系统资源占用与最耗电应用");
  expect(app.texts()).toContain("操作轨迹");
  expect(app.texts()).toContain("语音播报");
  expect(app.texts()).toContain("一键复用");

  await app.press("列表");
  await app.waitFor("任务轨迹", { timeout: 3000 });
  expect(app.texts()).toContain("任务轨迹");
  expect(app.texts()).toContain("查看当前系统资源占用与最耗电应用");
});

test("rolling context compaction keeps tool pairs intact and detects overflow", () => {
  const msgs: ChatMessage[] = [
    { role: "user", text: "整理桌面文件", images: [{ base64: "AAA", mimeType: "image/jpeg" }] },
    {
      role: "assistant",
      text: "先看一下桌面",
      toolCalls: [{ id: "tc1", name: "run_shell", arguments: { command: "ls ~/Desktop" } }],
    },
    { role: "tool", toolCallId: "tc1", toolName: "run_shell", content: "a".repeat(3000) },
    { role: "user", text: "继续", images: [{ base64: "BBB", mimeType: "image/jpeg" }] },
    {
      role: "assistant",
      text: "截屏确认",
      toolCalls: [{ id: "tc2", name: "capture_screen", arguments: {} }],
    },
    {
      role: "tool",
      toolCallId: "tc2",
      toolName: "capture_screen",
      content: "{}",
      images: [{ base64: "CCC", mimeType: "image/jpeg" }],
    },
    { role: "user", text: "最新一步", images: [{ base64: "DDD", mimeType: "image/jpeg" }] },
  ];

  // Prune keeps latest 2 screenshots raw and drops older ones
  const pruned = pruneEphemeralPayloads(msgs);
  const imgCount = pruned.filter(
    (m) => (m.role === "user" || m.role === "tool") && m.images && m.images.length > 0,
  ).length;
  expect(imgCount).toBe(2);

  // Split never starts on a tool message
  const split = findSafeSplitIndex(msgs, 3);
  expect(split).toBeGreaterThan(0);
  expect(msgs[split].role).not.toBe("tool");

  // Fallback summary + system prompt preserves earlier user intent
  const summary = buildLocalFallbackSummary("", msgs.slice(0, split));
  expect(summary).toContain("整理桌面文件");
  const sys = buildEffectiveSystemPrompt("Base", summary);
  expect(sys).toContain("Rolling Conversation Memory");

  // Overflow error matcher covers major providers
  expect(isContextOverflowError(new Error("This model's maximum context length is 128000 tokens"))).toBe(true);
  expect(isContextOverflowError(new Error("prompt is too long: 205000 tokens > 200000"))).toBe(true);
  expect(isContextOverflowError(new Error("Network timeout"))).toBe(false);
});

test("control mode includes pure mouse/keyboard + circle tools, excludes GUI scripting", () => {
  const controlTools = getToolsForMode("control", true);
  expect(controlTools.some((t) => t.name === "web_search")).toBe(true);
  expect(controlTools.some((t) => t.name === "web_fetch")).toBe(true);
  const annotateTool = controlTools.find((t) => t.name === "annotate_screen");
  expect(Boolean(annotateTool)).toBe(true);
  expect(Object.keys((annotateTool?.parameters.properties ?? {}) as Record<string, unknown>)).toContain(
    "spoken_text",
  );
  expect(controlTools.some((t) => t.name === "mouse_move")).toBe(true);
  expect(controlTools.some((t) => t.name === "mouse_click")).toBe(true);
  expect(controlTools.some((t) => t.name === "mouse_drag")).toBe(true);
  expect(controlTools.some((t) => t.name === "run_applescript")).toBe(false);

  const rtTools = getToolsForMode("realtime", true);
  expect(rtTools.some((t) => t.name === "web_search")).toBe(true);
  expect(rtTools.some((t) => t.name === "web_fetch")).toBe(true);
  expect(rtTools.some((t) => t.name === "capture_screen")).toBe(true);
  expect(rtTools.some((t) => t.name === "annotate_screen")).toBe(true);
  expect(rtTools.some((t) => t.name === "mouse_move")).toBe(true);
  expect(rtTools.some((t) => t.name === "mouse_click")).toBe(true);
  expect(rtTools.some((t) => t.name === "get_ui_tree")).toBe(true);
  expect(rtTools.some((t) => t.name === "run_applescript")).toBe(false);

  // Research & observation tools are never recorded as replayable desktop trajectory steps
  expect(TRAJECTORY_TOOLS.has("web_search")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("web_fetch")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("capture_screen")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("get_ui_tree")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("run_shell")).toBe(false);

  const parsedRss = parseBingRssXml(
    `<rss><channel><item><title>Halo &amp; Docs</title><link>https://example.com</link><description>Fast &lt;b&gt;macOS&lt;/b&gt; assistant</description></item></channel></rss>`,
    5,
  );
  expect(parsedRss.length).toBe(1);
  expect(parsedRss[0].title).toBe("Halo & Docs");
  expect(parsedRss[0].snippet).toBe("Fast macOS assistant");

  const parsedHtml = stripHtmlToText(
    `<html><head><title>Test Page</title><style>body{}</style></head><body><h1>Hello</h1><script>alert(1)</script><p>World &amp; Halo</p></body></html>`,
  );
  expect(parsedHtml.title).toBe("Test Page");
  expect(parsedHtml.text).toContain("Hello");
  expect(parsedHtml.text).toContain("World & Halo");
  expect(parsedHtml.text).not.toContain("alert");

  expect(isForbiddenGuiShellCommand('osascript -e \'tell application "System Events" to click\'')).toBe(true);
  expect(isForbiddenGuiShellCommand("cliclick m:100,200 c:100,200")).toBe(true);
  expect(isForbiddenGuiShellCommand("ps aux | head -n 5")).toBe(false);

  const mockSession: AgentSession = {
    id: "agent_tax_1",
    title: "电子税务局季度申报",
    prompt: "帮我完成电子税务局季度申报",
    mode: "control",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    stepCount: 2,
    recordedSteps: [
      {
        id: "s1",
        kind: "open",
        label: "打开链接 https://etax.example.gov.cn",
        tool: "open_url",
        args: { url: "https://etax.example.gov.cn" },
        timestamp: Date.now(),
      },
      {
        id: "s2",
        kind: "click",
        label: "点击 提交申报",
        tool: "mouse_click",
        args: { label: "点击 提交申报" },
        logicalX: 920,
        logicalY: 640,
        timestamp: Date.now(),
      },
    ],
    lastOutcome: "已提交申报",
  };

  const playbook = buildReplayPrompt(mockSession);
  expect(playbook).toContain("电子税务局季度申报");
  expect(playbook).toContain("点击 提交申报");
  // Pure semantic SOP replay never hardcodes brittle pixel coordinates
  expect(playbook).not.toContain("920, 640");
  expect(playbook).toContain("不要依赖历史鼠标坐标");
});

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

test("parses inline [POINT:x,y:label:screenN] tags, detects image MIME, and defaults PTT to Right Option", () => {
  const p1 = parsePointTag("点击右上角的发送按钮即可。 [POINT:1120,48:发送按钮]");
  expect(p1.spokenText).toBe("点击右上角的发送按钮即可。");
  expect(p1.x).toBe(1120);
  expect(p1.y).toBe(48);
  expect(p1.label).toBe("发送按钮");
  expect(p1.screenNumber).toBeNull();

  const p2 = parsePointTag("在副屏终端里执行命令 [POINT:420,310:终端窗口:screen2]");
  expect(p2.spokenText).toBe("在副屏终端里执行命令");
  expect(p2.x).toBe(420);
  expect(p2.y).toBe(310);
  expect(p2.label).toBe("终端窗口");
  expect(p2.screenNumber).toBe(2);

  const pNone = parsePointTag("这是一个概念性问题。 [POINT:none]");
  expect(pNone.spokenText).toBe("这是一个概念性问题。");
  expect(pNone.x).toBeNull();
  expect(pNone.y).toBeNull();

  // Handles trailing punctuation after [POINT:...] and strips incomplete streaming tag cleanly
  const pPunct = parsePointTag("微信就在底部程序坞 [POINT:748,982:微信]。");
  expect(pPunct.x).toBe(748);
  expect(pPunct.y).toBe(982);
  expect(pPunct.label).toBe("微信");
  expect(pPunct.spokenText).toBe("微信就在底部程序坞 。");

  const pPartial = parsePointTag("微信就在底部程序坞 [POINT:748,");
  expect(pPartial.x).toBeNull();
  expect(pPartial.spokenText).toBe("微信就在底部程序坞");

  expect(detectImageMimeType("iVBORw0KGgoAAAANSUhEUg==")).toBe("image/png");
  expect(detectImageMimeType("/9j/4AAQSkZJRgABAQ==")).toBe("image/jpeg");

  expect(DEFAULT_PTT_HOTKEY.mode).toBe("single_modifier");
  expect(DEFAULT_PTT_HOTKEY.keyCode).toBe(61);
  expect(DEFAULT_PTT_HOTKEY.label).toBe("右侧 Option");
  expect(settings().pttHotkey.keyCode).toBe(61);
});

test("supports story TTS preview, context-aware voice tone, and cache-first trajectory replay", () => {
  expect(TTS_PREVIEW_STORY).toContain("vintage pocket watch");
  expect(TTS_PREVIEW_STORY).toContain("welcome back");
  expect(TTS_PREVIEW_INSTRUCT).toContain("讲故事");

  const parsed = parseVoiceToneTag("搞定，已经帮你打开了。[TONE:轻松带点笑意]");
  expect(parsed.cleanText).toBe("搞定，已经帮你打开了。");
  expect(parsed.toneInstruct).toBe("轻松带点笑意");

  expect(inferContextVoiceInstruct("报错了，没找到对应文件")).toContain("沉稳");
  expect(inferContextVoiceInstruct("点右上角那个按钮就行")).toContain("指路");
  expect(inferContextVoiceInstruct("搞定，发过去了！")).toContain("轻松");
  expect(inferContextVoiceInstruct("从前有座山，山里有个老钟表匠")).toContain("讲故事");

  const cached = getReplayableCachedSteps([
    {
      id: "o1",
      kind: "open",
      label: "打开应用 Safari",
      tool: "open_app",
      args: { name: "Safari" },
      timestamp: 2,
    },
    {
      id: "c1",
      kind: "click",
      label: "点击提交",
      tool: "mouse_click",
      args: { button: "left", clicks: 1 },
      logicalX: 600,
      logicalY: 400,
      timestamp: 3,
    },
    {
      id: "a1",
      kind: "annotate",
      label: '画圈引导 "微信"',
      tool: "annotate_screen",
      args: { label: "微信" },
      logicalX: 716,
      logicalY: 390,
      timestamp: 4,
    },
  ]);
  expect(cached.length).toBe(3);
  expect(cached.map((s) => s.tool)).toEqual(["open_app", "mouse_click", "annotate_screen"]);

  expect(
    resolveReplaySpokenOutcome(
      {
        title: "帮我看一下我微信在哪。",
        prompt: "帮我看一下我微信在哪。",
        lastOutcome: "微信就在屏幕底部的程序坞里，已经给你圈出来了。",
      },
      2,
    ),
  ).toBe("微信就在屏幕底部的程序坞里，已经给你圈出来了。");

  expect(
    resolveReplaySpokenOutcome(
      {
        title: "你打开我的微信吧。",
        prompt: "你打开我的微信吧。",
        lastOutcome: "",
      },
      1,
    ),
  ).toContain("你打开我的微信吧");

  // Single-session long trajectory prompt chaining (deduplicates & replaces placeholder)
  expect(appendSessionPrompt("实时语音任务", "打开微信")).toBe("打开微信");
  expect(appendSessionPrompt("打开微信", "搜索 OpenAI")).toBe("打开微信 → 搜索 OpenAI");
  expect(appendSessionPrompt("打开微信 → 搜索 OpenAI", "搜索 OpenAI")).toBe("打开微信 → 搜索 OpenAI");
});
