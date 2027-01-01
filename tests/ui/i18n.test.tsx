import "../helpers/test-utils";
import { expect, open, test } from "nsh/test";
import {
  appLanguage,
  isEnglish,
  L,
  normalizeAppLanguage,
  resolvedLanguage,
  syncAppLanguageSignal,
} from "../../src/i18n";
import { saveSettings, setLanguage, settings } from "../../src/llm/providers";
import { formatHotkeySymbol, splitHotkeyTokens } from "../../src/app/hotkeys";

test("normalizes language codes and resolves zh-CN / en reactively", () => {
  const prev = settings().language;
  try {
    expect(normalizeAppLanguage("zh-CN")).toBe("zh-CN");
    expect(normalizeAppLanguage("zh-Hans-CN")).toBe("zh-CN");
    expect(normalizeAppLanguage("zh")).toBe("zh-CN");
    expect(normalizeAppLanguage("en")).toBe("en");
    expect(normalizeAppLanguage("en-US")).toBe("en");
    expect(normalizeAppLanguage("fr-FR")).toBe("system");
    expect(normalizeAppLanguage(undefined)).toBe("system");

    syncAppLanguageSignal("en");
    expect(appLanguage()).toBe("en");
    expect(resolvedLanguage()).toBe("en");
    expect(isEnglish()).toBe(true);
    expect(L("快捷指令", "Quick Commands")).toBe("Quick Commands");
    expect(formatHotkeySymbol("右 ⌥")).toBe("Right ⌥");
    expect(splitHotkeyTokens("右 ⌥")).toEqual(["Right ⌥"]);

    syncAppLanguageSignal("zh-CN");
    expect(appLanguage()).toBe("zh-CN");
    expect(resolvedLanguage()).toBe("zh-CN");
    expect(isEnglish()).toBe(false);
    expect(L("快捷指令", "Quick Commands")).toBe("快捷指令");
    expect(formatHotkeySymbol("Right ⌥")).toBe("右 ⌥");
    expect(splitHotkeyTokens("Right ⌥")).toEqual(["右 ⌥"]);
  } finally {
    syncAppLanguageSignal(prev);
  }
});

test("renders English HUD when following an en-US system locale", async () => {
  const app = await open("./App.tsx", { locale: "en-US" });
  expect(app.texts()).toContain("Halo");
  expect(app.texts()).toContain("Run");
  expect(app.texts()).toContain("Voice");
  expect(app.texts()).toContain("Push to Talk");
  expect(app.texts()).toContain("Right ⌥");
  expect(app.texts()).toContain("Live Voice");
  expect(app.texts()).toContain("Quick Commands");
  expect(app.texts()).toContain("History");
  expect(app.texts()).toContain("Settings");
  expect(app.texts()).not.toContain("快捷指令");
  expect(app.texts()).not.toContain("软件设置");
});

test("switches language live between Chinese and English in Settings → System", async () => {
  const app = await open("./App.tsx", { locale: "zh-CN" });
  expect(app.texts()).toContain("软件设置");
  expect(app.texts()).toContain("快捷指令");

  await app.press("软件设置");
  await app.press("系统");
  expect(app.texts()).toContain("界面语言");
  expect(app.texts()).toContain("显示语言");
  expect(app.texts()).toContain("跟随系统");
  expect(app.texts()).toContain("中文");
  expect(app.texts()).toContain("English");

  await app.press("English");
  expect(app.texts()).toContain("Language");
  expect(app.texts()).toContain("Display Language");
  expect(app.texts()).toContain("System");
  expect(app.texts()).toContain("Settings");
  expect(app.texts()).toContain("Agent Settings");

  // Navigate to Agent Settings & Home to confirm reactive propagation
  await app.press("Agent Settings");
  expect(app.texts()).toContain("Model Roles");
  expect(app.texts()).toContain("Primary");
  expect(app.texts()).toContain("Accounts & API Providers");
  expect(app.texts()).toContain("Qwen");
  expect(app.texts()).toContain("Custom API");

  await app.press("Back");
  expect(app.texts()).toContain("Quick Commands");
  expect(app.texts()).toContain("Push to Talk");
  expect(app.texts()).toContain("Right ⌥");
  expect(app.texts()).toContain("Settings");

  // Switch back to Chinese live
  await app.press("Settings");
  await app.press("System");
  await app.press("中文");
  expect(app.texts()).toContain("界面语言");
  expect(app.texts()).toContain("软件设置");
});
