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
        if (
          winFocused ||
          pttCapturing() ||
          realtimeLiveActive() ||
          realtimeLiveConnecting() ||
          agentStatus() === "running"
        ) {
          params.handleStopOrBack();
        }
      },
    });

    let registeredGlobalShortcut: string | null = null;
    let windowShortcutSyncSeq = 0;
    effect(() => {
      const cfg = settings().windowToggleHotkey;
      const mySeq = ++windowShortcutSyncSeq;
      void (async () => {
        if (registeredGlobalShortcut) {
          GlobalShortcut.unregister(registeredGlobalShortcut);
          registeredGlobalShortcut = null;
        }
        const shortcutStr = hotkeyConfigToGlobalShortcutString(cfg);
        if (shortcutStr) {
          const ok = await GlobalShortcut.register(shortcutStr, () =>
            params.toggleMainWindow(false),
          );
          if (mySeq !== windowShortcutSyncSeq) {
            if (ok) GlobalShortcut.unregister(shortcutStr);
            return;
          }
          if (ok) {
            registeredGlobalShortcut = shortcutStr;
            params.shortcutLabel.set(cfg.label);
            setWindowToggleHandledByGlobalShortcut(true);
            void syncPttConfig({ windowToggleHotkey: cfg, windowToggleEnabled: false });
            return;
          }
          if (isSameHotkey(cfg, DEFAULT_WINDOW_TOGGLE_HOTKEY)) {
            const okShift = await GlobalShortcut.register("ctrl+shift+space", () =>
              params.toggleMainWindow(false),
            );
            if (mySeq !== windowShortcutSyncSeq) {
              if (okShift) GlobalShortcut.unregister("ctrl+shift+space");
              return;
            }
            if (okShift) {
              registeredGlobalShortcut = "ctrl+shift+space";
              params.shortcutLabel.set("⌃ ⇧ Space");
              setWindowToggleHandledByGlobalShortcut(true);
              void syncPttConfig({ windowToggleHotkey: cfg, windowToggleEnabled: false });
              return;
            }
          }
        }
        params.shortcutLabel.set(cfg.label);
        setWindowToggleHandledByGlobalShortcut(false);
        void syncPttConfig({ windowToggleHotkey: cfg, windowToggleEnabled: true });
      })();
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
