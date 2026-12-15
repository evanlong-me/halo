import { expect, open, test } from "nsh/test";

test("renders main Halo HUD exclusively and toggles control/guide mode", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Halo");
  expect(app.texts()).toContain("接管");
  expect(app.texts()).not.toContain("macOS 权限中心");
  expect(app.texts()).not.toContain("模型与 BYOK 设置");

  await app.press("接管");
  expect(app.texts()).toContain("引导");
});

test("opens BYOK settings exclusively and switches overseas/domestic providers", async () => {
  const app = await open("./App.tsx");
  await app.press("设置");
  expect(app.texts()).toContain("模型与 BYOK 设置");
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
