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
import {
  DEFAULT_QUICK_PROMPTS,
  getReactivePullSuggestions,
  pullSuggestions,
  refreshPullSuggestions,
  resetProactiveStateForTests,
} from "../../src/agent/memory/proactive";
import { formatFriendlyError } from "../../src/llm/protocol/errors";
import { describeDecisionAdapterMode } from "../../src/llm/decision/types";
import { buildAbnormalDisconnectNotice, friendlyToolStatus } from "../../src/agent/runtime/status-text";

const CJK_RE = /[\u4e00-\u9fff]/;

function assertNoChineseLeaks(texts: string[], screen: string, allow: string[] = []): void {
  const leaks = texts.filter((t) => CJK_RE.test(t) && !allow.includes(t.trim()));
  expect({ screen, leaks }).toEqual({ screen, leaks: [] });
}

test("re-localizes cached quick commands immediately on language switch", async () => {
  const prev = settings().language;
  try {
    resetProactiveStateForTests();
    syncAppLanguageSignal("zh-CN");
    await refreshPullSuggestions();
    const zhSuggestions = getReactivePullSuggestions();
    expect(zhSuggestions.length).toBeGreaterThan(0);
    expect(zhSuggestions.every((s) => CJK_RE.test(s.label))).toBe(true);
    expect(zhSuggestions.every((s) => CJK_RE.test(s.hint))).toBe(true);

    syncAppLanguageSignal("en");
    const enSuggestions = getReactivePullSuggestions();
    expect(enSuggestions.length).toBeGreaterThan(0);
    expect(enSuggestions.some((s) => CJK_RE.test(s.label))).toBe(false);
    expect(enSuggestions.some((s) => CJK_RE.test(s.hint))).toBe(false);

    // Also handles legacy static Chinese DEFAULT_QUICK_PROMPTS cached in pullSuggestions
    resetProactiveStateForTests();
    pullSuggestions.set(DEFAULT_QUICK_PROMPTS);
    expect(getReactivePullSuggestions()[0]?.label).toBe(
      "Inspect current CPU, memory, and battery usage",
    );
    expect(getReactivePullSuggestions()[0]?.hint).toBe("System");
  } finally {
    resetProactiveStateForTests();
    syncAppLanguageSignal(prev);
  }
});

test("localizes error messages, decision modes, disconnect notices, and tool statuses", () => {
  const prev = settings().language;
  try {
    syncAppLanguageSignal("en");
    expect(CJK_RE.test(formatFriendlyError(new Error("HTTP 401 unauthorized")))).toBe(false);
    expect(CJK_RE.test(formatFriendlyError(new Error("HTTP 429 rate limit exceeded")))).toBe(false);
    expect(CJK_RE.test(formatFriendlyError(new Error("network timeout")))).toBe(false);
    expect(CJK_RE.test(describeDecisionAdapterMode("gemini_decisions"))).toBe(false);
    expect(CJK_RE.test(describeDecisionAdapterMode("openai_logprobs"))).toBe(false);

    const notice = buildAbnormalDisconnectNotice(new Error("429 quota exceeded"));
    expect(CJK_RE.test(notice.spoken)).toBe(false);
    expect(CJK_RE.test(notice.visual)).toBe(false);
    expect(CJK_RE.test(friendlyToolStatus("mouse_click"))).toBe(false);
    expect(CJK_RE.test(friendlyToolStatus("web_search"))).toBe(false);
    expect(CJK_RE.test(friendlyToolStatus("mcp__demo__ping"))).toBe(false);

    syncAppLanguageSignal("zh-CN");
    expect(CJK_RE.test(formatFriendlyError(new Error("HTTP 401 unauthorized")))).toBe(true);
    expect(CJK_RE.test(describeDecisionAdapterMode("gemini_decisions"))).toBe(true);
    expect(CJK_RE.test(friendlyToolStatus("mouse_click"))).toBe(true);
  } finally {
    syncAppLanguageSignal(prev);
  }
});

test("audits all English screens for zero Chinese text leaks", async () => {
  const app = await open("./App.tsx", { locale: "en-US" });
  assertNoChineseLeaks(app.texts(), "Home");

  await app.press("History");
  assertNoChineseLeaks(app.texts(), "History");
  await app.press("Back");

  const permsLabel = app.texts().find((t) => /^Perms /.test(t));
  expect(permsLabel).toBeTruthy();
  await app.press(permsLabel!);
  assertNoChineseLeaks(app.texts(), "Permissions");
  await app.press("Back");

  await app.press("Agent");
  assertNoChineseLeaks(app.texts(), "Agent → Models");

  await app.press("Memory");
  // Ignore user-saved personal memory sentences loaded from disk; verify all UI chrome is English.
  assertNoChineseLeaks(
    app.texts().filter((t) => !t.startsWith("Evan ") && !/[。；]/.test(t)),
    "Agent → Memory",
  );

  await app.press("Capabilities");
  // Ignore user-installed local skill names & descriptions loaded from disk.
  assertNoChineseLeaks(
    app.texts().filter((t) => t.length <= 28 || !/[。；]/.test(t)),
    "Agent → Capabilities",
    ["macOS 录屏与自导自演规范"],
  );

  await app.press("Settings");
  assertNoChineseLeaks(app.texts(), "Settings → Controls");

  await app.press("Voice");
  assertNoChineseLeaks(app.texts(), "Settings → Voice");

  await app.press("System");
  assertNoChineseLeaks(app.texts(), "Settings → System", ["中文"]);
});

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
