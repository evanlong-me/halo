import { effect, keymap } from "nsh";
import { GlobalShortcut, isAvailable as desktopAvailable, Window } from "nsh/desktop";
import {
  agentStatus,
  handleRealtimePttPress,
  handleRealtimePttRelease,
  realtimeLiveActive,
  realtimeLiveConnecting,
  toggleRealtimeLiveCall,
} from "../agent/runtime";
import {
  cancelPttKeyCapture,
  initGlobalPtt,
  pttCapturing,
  setWindowToggleHandledByGlobalShortcut,
  syncPttConfig,
} from "../agent/voice/ptt";
import {
  DEFAULT_STOP_BACK_HOTKEY,
  DEFAULT_WINDOW_TOGGLE_HOTKEY,
  hotkeyConfigToGlobalShortcutString,
  isSameHotkey,
} from "./hotkeys";
import { settings } from "../llm/providers";
import type { PttHotkeyConfig } from "../native";

export function shouldHandleStopBackFromTap(params: {
  isDefaultEsc: boolean;
  winFocused: boolean;
  pttCapturing: boolean;
  liveActive: boolean;
  liveConnecting: boolean;
  agentStatus: string;
}): boolean {
  if (params.isDefaultEsc) {
    if (params.winFocused) {
      // Let `keymap.bind("escape")` handle focused window Escape once without double-firing
      return false;
    }
    return (
      params.liveActive ||
      params.liveConnecting ||
      params.agentStatus === "running" ||
      params.agentStatus === "paused"
    );
  }
  return (
    params.winFocused ||
    params.pttCapturing ||
    params.liveActive ||
    params.liveConnecting ||
    params.agentStatus === "running" ||
    params.agentStatus === "paused"
  );
}

export function createWindowShortcutCoordinator(deps: {
  register: (shortcut: string, onPress: () => void) => Promise<boolean>;
  unregister: (shortcut: string) => void;
  onPress: () => void;
  onResolved: (params: {
    cfg: PttHotkeyConfig;
    label: string;
    handledByGlobalShortcut: boolean;
    registeredShortcut: string | null;
  }) => void;
}) {
  let registeredGlobalShortcut: string | null = null;
  let lastRequestedSig: string | null = null;
  let lastAppliedSig: string | null = null;
  let syncSeq = 0;
  let syncChain: Promise<void> = Promise.resolve();

  const apply = (cfg: PttHotkeyConfig): Promise<void> => {
    const sig = `${cfg.mode}:${cfg.keyCode}:${cfg.modifiers}:${cfg.label}`;
    if (sig === lastRequestedSig) {
      return syncChain;
    }
    lastRequestedSig = sig;
    const mySeq = ++syncSeq;

    syncChain = syncChain
      .then(async () => {
        if (mySeq !== syncSeq) return;
        if (registeredGlobalShortcut) {
          deps.unregister(registeredGlobalShortcut);
          registeredGlobalShortcut = null;
        }
        const shortcutStr = hotkeyConfigToGlobalShortcutString(cfg);
        if (shortcutStr) {
          const ok = await deps.register(shortcutStr, deps.onPress);
          if (mySeq !== syncSeq) {
            if (ok) deps.unregister(shortcutStr);
            return;
          }
          if (ok) {
            registeredGlobalShortcut = shortcutStr;
            lastAppliedSig = sig;
            deps.onResolved({
              cfg,
              label: cfg.label,
              handledByGlobalShortcut: true,
              registeredShortcut: shortcutStr,
            });
            return;
          }
          if (isSameHotkey(cfg, DEFAULT_WINDOW_TOGGLE_HOTKEY)) {
            const okShift = await deps.register("ctrl+shift+space", deps.onPress);
            if (mySeq !== syncSeq) {
              if (okShift) deps.unregister("ctrl+shift+space");
              return;
            }
            if (okShift) {
              registeredGlobalShortcut = "ctrl+shift+space";
              lastAppliedSig = sig;
              deps.onResolved({
                cfg,
                label: "⌃ ⇧ Space",
                handledByGlobalShortcut: true,
                registeredShortcut: "ctrl+shift+space",
              });
              return;
            }
          }
        }
        lastAppliedSig = sig;
        deps.onResolved({
          cfg,
          label: cfg.label,
          handledByGlobalShortcut: false,
          registeredShortcut: null,
        });
      })
      .catch(() => {
        if (mySeq === syncSeq) {
          lastAppliedSig = sig;
          deps.onResolved({
            cfg,
            label: cfg.label,
            handledByGlobalShortcut: false,
            registeredShortcut: null,
          });
        }
      });

    return syncChain;
  };

  return {
    apply,
    getRegisteredShortcut: () => registeredGlobalShortcut,
    getLastAppliedSignature: () => lastAppliedSig,
  };
}

export function setupGlobalShortcuts(params: {
  shortcutLabel: { set: (v: string) => void };
  ensureVoiceEntryReady: () => boolean;
  toggleMainWindow: (fromTray?: boolean) => void;
  handleStopOrBack: () => void;
}): void {
  if (desktopAvailable) {
    initGlobalPtt({
      onPttPress: () => {
        if (!params.ensureVoiceEntryReady()) return;
        handleRealtimePttPress();
      },
      onPttRelease: (heldMs, cancelledShortTap) => {
        handleRealtimePttRelease(heldMs, cancelledShortTap);
      },
      onToggleLiveCall: () => {
        if (!params.ensureVoiceEntryReady()) return;
        void toggleRealtimeLiveCall();
      },
      onWindowToggle: () => {
        params.toggleMainWindow(false);
      },
      onStopBack: () => {
        const winFocused = Boolean(Window.get("main")?.state()?.focused);
        const isDefaultEsc = isSameHotkey(settings().stopBackHotkey, DEFAULT_STOP_BACK_HOTKEY);
        if (
          shouldHandleStopBackFromTap({
            isDefaultEsc,
            winFocused,
            pttCapturing: pttCapturing(),
            liveActive: realtimeLiveActive(),
            liveConnecting: realtimeLiveConnecting(),
            agentStatus: agentStatus(),
          })
        ) {
          params.handleStopOrBack();
        }
      },
    });

    const coordinator = createWindowShortcutCoordinator({
      register: (shortcut, onPress) => GlobalShortcut.register(shortcut, onPress),
      unregister: (shortcut) => GlobalShortcut.unregister(shortcut),
      onPress: () => params.toggleMainWindow(false),
      onResolved: ({ cfg, label, handledByGlobalShortcut }) => {
        params.shortcutLabel.set(label);
        setWindowToggleHandledByGlobalShortcut(handledByGlobalShortcut);
        void syncPttConfig({
          windowToggleHotkey: cfg,
          windowToggleEnabled: !handledByGlobalShortcut,
        });
      },
    });

    effect(() => {
      const cfg = settings().windowToggleHotkey;
      void coordinator.apply(cfg);
    });
  }

  keymap.bind(
    "escape",
    () => {
      if (pttCapturing()) {
        void cancelPttKeyCapture();
        return;
      }
      if (!isSameHotkey(settings().stopBackHotkey, DEFAULT_STOP_BACK_HOTKEY)) {
        return;
      }
      params.handleStopOrBack();
    },
    { when: "always" },
  );
}
