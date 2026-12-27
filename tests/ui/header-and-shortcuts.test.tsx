import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { DEFAULT_PTT_HOTKEY, DEFAULT_STOP_BACK_HOTKEY, DEFAULT_WINDOW_TOGGLE_HOTKEY, hotkeyConfigToGlobalShortcutString } from "../../src/llm/providers";
import { resolveMainHeaderStatus, type HeaderStatusInput } from "../../src/ui/home";

test("resolves all horizontal header statuses inline beside logo with accurate live state", () => {
  const base: HeaderStatusInput = {
    realtimeLiveConnecting: false,
    realtimeLiveActive: false,
    realtimeLiveStatus: "未连接",
    realtimeLiveMuted: false,
    realtimeSessionMode: "idle",
    realtimePttHolding: false,
    realtimePttStandby: false,
    pttPressed: false,
    pttHotkeyLabel: "右 ⌥",
    agentStatus: "idle",
    agentStatusText: "就绪",
    voiceNotice: null,
    recentMemoryHint: null,
    lastSkillLoadedHint: null,
    hasCurrentSession: false,
  };

  expect(resolveMainHeaderStatus(base)).toEqual({
    primary: "Halo",
    detail: "",
    dotTone: "none",
    pulse: false,
    detailTone: "default",
    showShortcuts: true,
  });

  expect(resolveMainHeaderStatus({ ...base, realtimeLiveConnecting: true, realtimeSessionMode: "live" })).toEqual({
    primary: "实时对话",
    detail: "连接中…",
    dotTone: "amber",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveStatus: "对话中",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "对话中",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveStatus: "说话中…",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "说话中…",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveStatus: "思考中…",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "思考中…",
    dotTone: "amber",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveMuted: true,
      realtimeLiveStatus: "已静音",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "已静音",
    dotTone: "amber",
    pulse: false,
    detailTone: "amber",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttHolding: true,
      pttPressed: true,
    }),
  ).toEqual({
    primary: "聆听中…",
    detail: "松开 右 ⌥ 发送",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttStandby: false,
      realtimeLiveStatus: "说话中…",
    }),
  ).toEqual({
    primary: "按住对话",
    detail: "说话中…",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttStandby: true,
      realtimeLiveStatus: "待命中",
    }),
  ).toEqual({
    primary: "Halo",
    detail: "",
    dotTone: "none",
    pulse: false,
    detailTone: "default",
    showShortcuts: true,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      agentStatus: "running",
      agentStatusText: "观察屏幕…",
    }),
  ).toEqual({
    primary: "执行中",
    detail: "观察屏幕…",
    dotTone: "primary",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      voiceNotice: { ok: true, text: "已重新开始" },
    }),
  ).toEqual({
    primary: "Halo",
    detail: "已重新开始",
    dotTone: "none",
    pulse: false,
    detailTone: "default",
    showShortcuts: false,
  });
});




test("keeps header shortcut hints consistent and predictable across all status states", () => {
  const base: HeaderStatusInput = {
    realtimeLiveConnecting: false,
    realtimeLiveActive: false,
    realtimeLiveStatus: "",
    realtimeLiveMuted: false,
    realtimeSessionMode: "idle",
    realtimePttHolding: false,
    realtimePttStandby: false,
    pttPressed: false,
    pttHotkeyLabel: "右 ⌥",
    agentStatus: "idle" as const,
    agentStatusText: "",
    voiceNotice: null as { ok: boolean; text: string } | null,
    recentMemoryHint: null as string | null,
    lastSkillLoadedHint: null as string | null,
    hasCurrentSession: false,
  };

  // Clean idle (Home & Task Detail) -> ALWAYS shows right-side shortcuts
  expect(resolveMainHeaderStatus(base).showShortcuts).toBe(true);
  expect(resolveMainHeaderStatus({ ...base, hasCurrentSession: true }).showShortcuts).toBe(true);
  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttStandby: true,
    }).showShortcuts,
  ).toBe(true);

  // Any active voice / realtime / agent / error / paused / notice state -> hides right-side shortcuts consistently
  expect(resolveMainHeaderStatus({ ...base, realtimePttHolding: true, pttPressed: true }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, realtimeLiveConnecting: true }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, realtimeLiveActive: true, realtimeSessionMode: "live", realtimeLiveStatus: "说话中…" }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, agentStatus: "running", agentStatusText: "点击按钮" }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, agentStatus: "paused", agentStatusText: "等待确认" }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, agentStatus: "error", voiceNotice: { ok: false, text: "网络超时" } }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, voiceNotice: { ok: true, text: "已重新开始" } }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, recentMemoryHint: "已记住偏好" }).showShortcuts).toBe(false);
});




test("window_toggle and stop_back defaults and GlobalShortcut string conversion work cleanly", () => {
  expect(DEFAULT_WINDOW_TOGGLE_HOTKEY.label).toBe("⌃ Space");
  expect(DEFAULT_STOP_BACK_HOTKEY.label).toBe("Esc");
  expect(hotkeyConfigToGlobalShortcutString(DEFAULT_WINDOW_TOGGLE_HOTKEY)).toBe("ctrl+space");
  expect(hotkeyConfigToGlobalShortcutString(DEFAULT_STOP_BACK_HOTKEY)).toBeNull();
  expect(hotkeyConfigToGlobalShortcutString(DEFAULT_PTT_HOTKEY)).toBeNull();
  expect(
    hotkeyConfigToGlobalShortcutString({
      mode: "key_combo",
      keyCode: 4, // H
      modifiers: 0x0010_0000 | 0x0002_0000, // Cmd + Shift
      label: "⌘ ⇧ H",
    }),
  ).toBe("shift+cmd+h");
  expect(
    hotkeyConfigToGlobalShortcutString({
      mode: "key_combo",
      keyCode: 97, // F6
      modifiers: 0,
      label: "F6",
    }),
  ).toBe("f6");
});
