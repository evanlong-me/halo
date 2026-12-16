import { setColorScheme } from "nsh";
import { expect, open, test } from "nsh/test";
import {
  buildEffectiveSystemPrompt,
  buildLocalFallbackSummary,
  findSafeSplitIndex,
  isContextOverflowError,
  pruneEphemeralPayloads,
} from "./src/agent/context";
import { buildReplayPrompt, type AgentSession } from "./src/agent/sessions";
import { getToolsForMode } from "./src/agent/tools";
import type { ChatMessage } from "./src/llm/client";
import { DARK_THEME, LIGHT_THEME, theme } from "./src/ui/theme";

test("renders main Halo HUD exclusively and toggles control/guide mode", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Halo");
  expect(app.texts()).toContain("接管");
  expect(app.texts()).not.toContain("macOS 权限中心");
  expect(app.texts()).not.toContain("模型与 BYOK 设置");

  await app.press("接管");
  expect(app.texts()).toContain("引导");

  await app.press("引导");
  expect(app.texts()).toContain("实时");
});

test("opens BYOK settings exclusively and switches overseas/domestic providers", async () => {
  const app = await open("./App.tsx");
  await app.press("设置");
  expect(app.texts()).toContain("模型与 BYOK 设置");
  expect(app.texts()).toContain("本地语音模型（中英混合）");
  expect(app.texts()).toContain("Qwen3-ASR 0.6B");
  expect(app.texts()).toContain("Qwen3-TTS 1.7B CustomVoice 8-bit");
  expect(app.texts()).toContain("gpt-realtime-2.1");
  expect(app.texts()).toContain("无限步数 · 自动滚动压缩");
  expect(app.texts()).not.toContain("最大步数");
  expect(app.texts()).not.toContain("极简 Mac 桌面操控助手");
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
  expect(app.texts()).not.toContain("极简 Mac 桌面操控助手");
  expect(app.texts()).toContain("一键拉满核心权限");
  expect(app.texts()).toContain("复制路径");
  expect(app.texts()).toContain("辅助功能 (Accessibility)");
  expect(app.texts()).toContain("屏幕录制 (Screen Recording)");
});

test("creates a persistent Agent trajectory and returns to history list", async () => {
  const app = await open("./App.tsx");
  await app.press("查看当前系统资源占用与最耗电应用");
  await app.waitFor("列表", { timeout: 3000 });
  expect(app.texts()).toContain("列表");
  expect(app.texts()).toContain("查看当前系统资源占用与最耗电应用");

  await app.press("列表");
  await app.waitFor("Agent 轨迹", { timeout: 3000 });
  expect(app.texts()).toContain("Agent 轨迹");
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

test("realtime mode excludes screenshots and replay playbook formats recorded steps", () => {
  const rtTools = getToolsForMode("realtime", true);
  expect(rtTools.some((t) => t.name === "capture_screen")).toBe(false);
  expect(rtTools.some((t) => t.name === "mouse_click")).toBe(true);
  expect(rtTools.some((t) => t.name === "get_ui_tree")).toBe(true);

  const mockSession: AgentSession = {
    id: "agent_tax_1",
    title: "电子税务局季度申报",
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
    timeline: [],
    messages: [],
    memorySummary: "",
    compactedCount: 0,
  };

  const playbook = buildReplayPrompt(mockSession);
  expect(playbook).toContain("电子税务局季度申报");
  expect(playbook).toContain("点击 提交申报");
  expect(playbook).toContain("920, 640");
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
