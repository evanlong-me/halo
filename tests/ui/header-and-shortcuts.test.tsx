import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { DEFAULT_PTT_HOTKEY, DEFAULT_STOP_BACK_HOTKEY, DEFAULT_WINDOW_TOGGLE_HOTKEY, hotkeyConfigToGlobalShortcutString } from "../../src/llm/providers";
import { createWindowShortcutCoordinator, shouldHandleStopBackFromTap } from "../../src/app/shortcuts";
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
  };

  // Clean idle (Home) -> ALWAYS shows right-side shortcuts
  expect(resolveMainHeaderStatus(base).showShortcuts).toBe(true);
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

test("window shortcut coordinator deduplicates unchanged configs and serializes rapid changes without dropping the latest registration", async () => {
  const events: string[] = [];
  let resolveFirst!: (v: boolean) => void;
  let markFirstStarted!: () => void;
  const firstStarted = new Promise<void>((res) => {
    markFirstStarted = res;
  });
  const active = new Set<string>();

  const coord = createWindowShortcutCoordinator({
    register: (shortcut) => {
      events.push(`reg:${shortcut}`);
      if (shortcut === "ctrl+space") {
        markFirstStarted();
        return new Promise<boolean>((res) => {
          resolveFirst = (ok) => {
            if (ok) active.add(shortcut);
            res(ok);
          };
        });
      }
      active.add(shortcut);
      return Promise.resolve(true);
    },
    unregister: (shortcut) => {
      events.push(`unreg:${shortcut}`);
      active.delete(shortcut);
    },
    onPress: () => undefined,
    onResolved: ({ label, handledByGlobalShortcut, registeredShortcut }) => {
      events.push(`resolved:${label}:${handledByGlobalShortcut}:${registeredShortcut ?? "none"}`);
    },
  });

  const p1 = coord.apply(DEFAULT_WINDOW_TOGGLE_HOTKEY);
  // Wait for the serialized promise chain to invoke `register("ctrl+space")`
  await firstStarted;
  // Identical config re-trigger is deduplicated (no unregister/register churn)
  void coord.apply({ ...DEFAULT_WINDOW_TOGGLE_HOTKEY });

  const customCfg = {
    mode: "key_combo" as const,
    keyCode: 4, // H
    modifiers: 0x0010_0000 | 0x0002_0000, // Cmd + Shift
    label: "⌘ ⇧ H",
  };
  const p2 = coord.apply(customCfg);

  resolveFirst(true);
  await Promise.all([p1, p2]);

  expect(coord.getRegisteredShortcut()).toBe("shift+cmd+h");
  expect(active.has("shift+cmd+h")).toBe(true);
  expect(active.has("ctrl+space")).toBe(false);
  expect(events.filter((e) => e === "reg:ctrl+space").length).toBe(1);
  expect(events[events.length - 1]).toBe("resolved:⌘ ⇧ H:true:shift+cmd+h");

  // Re-applying same active config does nothing
  const lenBefore = events.length;
  await coord.apply({ ...customCfg });
  expect(events.length).toBe(lenBefore);

  // Single-modifier hotkey hands control back to CGEventTap
  await coord.apply({
    mode: "single_modifier",
    keyCode: 62, // Right Control
    modifiers: 0,
    label: "右 ⌃",
  });
  expect(coord.getRegisteredShortcut()).toBeNull();
  expect(active.size).toBe(0);
  expect(events[events.length - 1]).toBe("resolved:右 ⌃:false:none");
});

test("window shortcut coordinator falls back to ctrl+shift+space when default ctrl+space is taken and tap is inactive", async () => {
  const registered: string[] = [];
  let resolvedLabel = "";
  let resolvedHandled = false;
  const coord = createWindowShortcutCoordinator({
    register: async (shortcut) => {
      registered.push(shortcut);
      return shortcut === "ctrl+shift+space";
    },
    unregister: () => undefined,
    isTapActive: () => false,
    onPress: () => undefined,
    onResolved: ({ label, handledByGlobalShortcut }) => {
      resolvedLabel = label;
      resolvedHandled = handledByGlobalShortcut;
    },
  });

  await coord.apply(DEFAULT_WINDOW_TOGGLE_HOTKEY);
  expect(registered).toEqual(["ctrl+space", "ctrl+shift+space"]);
  expect(resolvedLabel).toBe("⌃ ⇧ Space");
  expect(resolvedHandled).toBe(true);
  expect(coord.getRegisteredShortcut()).toBe("ctrl+shift+space");
});

test("window shortcut coordinator keeps ctrl+space on CGEventTap when tap is active and transitions cleanly from fallback", async () => {
  const registered: string[] = [];
  const unregistered: string[] = [];
  const resolved: Array<{ label: string; handled: boolean; shortcut: string | null }> = [];
  let tapActive = true;

  const coord = createWindowShortcutCoordinator({
    register: async (shortcut) => {
      registered.push(shortcut);
      return shortcut === "ctrl+shift+space";
    },
    unregister: (shortcut) => {
      unregistered.push(shortcut);
    },
    isTapActive: () => tapActive,
    onPress: () => undefined,
    onResolved: ({ label, handledByGlobalShortcut, registeredShortcut }) => {
      resolved.push({
        label,
        handled: handledByGlobalShortcut,
        shortcut: registeredShortcut,
      });
    },
  });

  await coord.apply(DEFAULT_WINDOW_TOGGLE_HOTKEY, true);
  expect(registered).toEqual(["ctrl+space"]);
  expect(coord.getRegisteredShortcut()).toBeNull();
  expect(resolved[resolved.length - 1]).toEqual({
    label: "⌃ Space",
    handled: false,
    shortcut: null,
  });

  // Transition tap off -> uses ctrl+shift+space fallback
  tapActive = false;
  await coord.apply(DEFAULT_WINDOW_TOGGLE_HOTKEY, false);
  expect(coord.getRegisteredShortcut()).toBe("ctrl+shift+space");
  expect(resolved[resolved.length - 1]).toEqual({
    label: "⌃ ⇧ Space",
    handled: true,
    shortcut: "ctrl+shift+space",
  });

  // Transition tap back on -> unregisters temporary fallback and hands ⌃ Space back to CGEventTap
  tapActive = true;
  await coord.apply(DEFAULT_WINDOW_TOGGLE_HOTKEY, true);
  expect(unregistered).toContain("ctrl+shift+space");
  expect(coord.getRegisteredShortcut()).toBeNull();
  expect(resolved[resolved.length - 1]).toEqual({
    label: "⌃ Space",
    handled: false,
    shortcut: null,
  });
});

test("window shortcut coordinator times out stalled GlobalShortcut.register and cleans up late registrations", async () => {
  const unregistered: string[] = [];
  let resolveLate!: (ok: boolean) => void;
  let resolvedHandled = true;
  let resolvedShortcut: string | null = "pending";

  const coord = createWindowShortcutCoordinator({
    register: () =>
      new Promise<boolean>((resolve) => {
        resolveLate = resolve;
      }),
    unregister: (shortcut) => {
      unregistered.push(shortcut);
    },
    isTapActive: () => true,
    registerTimeoutMs: 25,
    onPress: () => undefined,
    onResolved: ({ handledByGlobalShortcut, registeredShortcut }) => {
      resolvedHandled = handledByGlobalShortcut;
      resolvedShortcut = registeredShortcut;
    },
  });

  await coord.apply(DEFAULT_WINDOW_TOGGLE_HOTKEY, true);
  expect(resolvedHandled).toBe(false);
  expect(resolvedShortcut).toBeNull();
  expect(coord.getRegisteredShortcut()).toBeNull();

  // When the hung promise eventually resolves true, it must immediately unregister
  resolveLate(true);
  await new Promise((r) => setTimeout(r, 15));
  expect(unregistered).toEqual(["ctrl+space"]);
});

test("shouldHandleStopBackFromTap handles unfocused default Esc cleanly without double-firing focused Esc", () => {
  const idle = {
    winFocused: false,
    pttCapturing: false,
    liveActive: false,
    liveConnecting: false,
    agentStatus: "idle",
  };
  expect(shouldHandleStopBackFromTap({ ...idle, isDefaultEsc: true })).toBe(false);
  expect(shouldHandleStopBackFromTap({ ...idle, isDefaultEsc: true, winFocused: true })).toBe(false);
  expect(shouldHandleStopBackFromTap({ ...idle, isDefaultEsc: true, agentStatus: "running" })).toBe(true);
  expect(shouldHandleStopBackFromTap({ ...idle, isDefaultEsc: true, agentStatus: "paused" })).toBe(true);
  expect(shouldHandleStopBackFromTap({ ...idle, isDefaultEsc: true, liveActive: true })).toBe(true);
  expect(shouldHandleStopBackFromTap({ ...idle, isDefaultEsc: true, liveConnecting: true })).toBe(true);

  expect(shouldHandleStopBackFromTap({ ...idle, isDefaultEsc: false, winFocused: true })).toBe(true);
  expect(shouldHandleStopBackFromTap({ ...idle, isDefaultEsc: false, agentStatus: "paused" })).toBe(true);
  expect(shouldHandleStopBackFromTap({ ...idle, isDefaultEsc: false })).toBe(false);
});
