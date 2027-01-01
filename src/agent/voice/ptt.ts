import { signal } from "nsh";
import { L } from "../../i18n";
import {
  formatHotkeySymbol,
  isSameHotkey,
  setLiveToggleHotkey,
  setPttHotkey,
  setStopBackHotkey,
  setWindowToggleHotkey,
  settings,
} from "../../llm/providers";
import { Native, type PttHotkeyConfig, type VoiceHotkeyTarget } from "../../native";
import { logEvent } from "../system/logger";
import { playSfx } from "./sfx";
import { voiceNotice } from "./index";

/**
 * Unified Global Voice Hotkey Controller backed by Halo's listen-only CGEventTap (`ptt_daemon`).
 * Hosts BOTH voice ergonomics on the SAME Realtime Voice engine:
 * 1. Live Call Toggle (`liveToggleHotkey`, default Option + Space): tap once to start live voice call, tap again to end.
 * 2. Hold-to-Talk (`pttHotkey`, default Right Option): hold continuously to speak into the Realtime engine, release to send (or instant barge-in during live call).
 */

export const pttPressed = signal(false);
export const pttCapturing = signal(false);
export const pttCapturingTarget = signal<VoiceHotkeyTarget | null>(null);
export const pttTapActive = signal(true);
export const pttTapMode = signal<"hid_active" | "session_active" | "session_listen_only" | null>(null);

const MIN_SINGLE_MODIFIER_HOLD_MS = 220;

let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollBusy = false;
let retryCounter = 0;
let pressedAtMs = 0;
let windowToggleHandledByGlobalShortcut = false;
let lastLoggedTapState = "";

function recordTapState(active: boolean, tapMode: "hid_active" | "session_active" | "session_listen_only" | null): void {
  pttTapActive.set(active);
  pttTapMode.set(tapMode);
  const sig = `${active}:${tapMode ?? "none"}`;
  if (sig === lastLoggedTapState) return;
  lastLoggedTapState = sig;
  logEvent({
    level: "info",
    module: "system",
    event: "ptt.tap_state",
    ok: active,
    msg: active
      ? `Global event tap active (${tapMode ?? "unknown"})`
      : "Global event tap inactive",
    data: { active, tapMode },
  });
}

let handlers: {
  onPttPress: () => void;
  onPttRelease: (heldMs: number, cancelledShortTap: boolean) => void;
  onToggleLiveCall: () => void;
  onWindowToggle?: () => void;
  onStopBack?: () => void;
  onCaptured?: (spec: PttHotkeyConfig, target: VoiceHotkeyTarget) => void;
} | null = null;

export function setWindowToggleHandledByGlobalShortcut(handled: boolean): void {
  windowToggleHandledByGlobalShortcut = handled;
}

export async function syncPttConfig(override?: {
  pttHotkey?: PttHotkeyConfig;
  pttEnabled?: boolean;
  liveToggleHotkey?: PttHotkeyConfig;
  liveToggleEnabled?: boolean;
  windowToggleHotkey?: PttHotkeyConfig;
  windowToggleEnabled?: boolean;
  stopBackHotkey?: PttHotkeyConfig;
  stopBackEnabled?: boolean;
}): Promise<boolean> {
  const s = settings();
  const pttEnabled = override?.pttEnabled ?? s.pttEnabled;
  if (!pttEnabled && pttPressed()) {
    pttPressed.set(false);
    handlers?.onPttRelease(0, true);
  }
  const stopCfg = override?.stopBackHotkey ?? s.stopBackHotkey;
  const stopTapEnabled = override?.stopBackEnabled ?? true;
  const winTapEnabled =
    override?.windowToggleEnabled ?? !windowToggleHandledByGlobalShortcut;
  try {
    const res = await Native.pttStart({
      config: override?.pttHotkey ?? s.pttHotkey,
      pttEnabled,
      liveToggleConfig: override?.liveToggleHotkey ?? s.liveToggleHotkey,
      liveToggleEnabled: override?.liveToggleEnabled ?? s.liveToggleEnabled,
      windowToggleConfig: override?.windowToggleHotkey ?? s.windowToggleHotkey,
      windowToggleEnabled: winTapEnabled,
      stopBackConfig: stopCfg,
      stopBackEnabled: stopTapEnabled,
    });
    recordTapState(Boolean(res.active), res.tapMode ?? null);
    return res.active;
  } catch {
    recordTapState(false, null);
    return false;
  }
}

export async function startPttKeyCapture(
  target: VoiceHotkeyTarget = "ptt",
  onCaptured?: (spec: PttHotkeyConfig, target: VoiceHotkeyTarget) => void,
): Promise<boolean> {
  if (handlers) {
    handlers.onCaptured = onCaptured;
  }
  try {
    const res = await Native.pttCaptureStart(target);
    if (res.ok) {
      pttCapturingTarget.set(target);
      pttCapturing.set(true);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function cancelPttKeyCapture(): Promise<void> {
  pttCapturingTarget.set(null);
  pttCapturing.set(false);
  await Native.pttCaptureCancel().catch(() => undefined);
}

function handleLiveToggle(): void {
  if (!settings().liveToggleEnabled) return;
  if (pttPressed()) {
    pttPressed.set(false);
    handlers?.onPttRelease(0, true);
  }
  handlers?.onToggleLiveCall();
}

function handlePttPressed(): void {
  if (!settings().pttEnabled) return;
  pressedAtMs = Date.now();
  pttPressed.set(true);
  voiceNotice.set(null);
  playSfx("ptt_start");
  handlers?.onPttPress();
}

function handlePttReleased(durationMs?: number): void {
  if (!pttPressed()) return;
  const heldMs = typeof durationMs === "number" ? durationMs : Date.now() - pressedAtMs;
  pttPressed.set(false);

  const isSingleMod = settings().pttHotkey.mode === "single_modifier";
  const cancelledShortTap = isSingleMod && heldMs < MIN_SINGLE_MODIFIER_HOLD_MS;
  if (!cancelledShortTap) {
    playSfx("ptt_stop");
  }
  handlers?.onPttRelease(heldMs, cancelledShortTap);
}

export function initGlobalPtt(opts: {
  onPttPress: () => void;
  onPttRelease: (heldMs: number, cancelledShortTap: boolean) => void;
  onToggleLiveCall: () => void;
  onWindowToggle?: () => void;
  onStopBack?: () => void;
}): () => void {
  handlers = opts;
  void syncPttConfig();

  if (pollTimer) {
    clearInterval(pollTimer);
  }

  pollTimer = setInterval(() => {
    if (pollBusy) return;
    pollBusy = true;
    void (async () => {
      try {
        const res = await Native.pttPoll().catch(() => null);
        if (!res) return;

        recordTapState(Boolean(res.active), res.tapMode ?? null);
        if (!res.active) {
          retryCounter += 1;
          if (retryCounter >= 80) {
            retryCounter = 0;
            void syncPttConfig();
          }
          return;
        }
        retryCounter = 0;

        for (const ev of res.events) {
          if (ev.event === "live_toggle") {
            handleLiveToggle();
          } else if (ev.event === "window_toggle") {
            if (pttPressed()) {
              pttPressed.set(false);
              handlers?.onPttRelease(0, true);
            }
            handlers?.onWindowToggle?.();
          } else if (ev.event === "stop_back") {
            if (pttPressed()) {
              pttPressed.set(false);
              handlers?.onPttRelease(0, true);
            }
            handlers?.onStopBack?.();
          } else if (ev.event === "pressed") {
            handlePttPressed();
          } else if (ev.event === "released") {
            handlePttReleased(ev.durationMs);
          } else if (ev.event === "captured" && ev.spec) {
            const target: VoiceHotkeyTarget =
              ev.target === "live_toggle" ||
              ev.target === "window_toggle" ||
              ev.target === "stop_back"
                ? ev.target
                : "ptt";
            pttCapturingTarget.set(null);
            pttCapturing.set(false);

            const normalizedSpec: PttHotkeyConfig = {
              ...ev.spec,
              label: formatHotkeySymbol(ev.spec.label) || ev.spec.label,
            };
            const cur = settings();
            const slots: Array<{ id: VoiceHotkeyTarget; name: string; spec: PttHotkeyConfig }> = [
              { id: "live_toggle", name: L("实时对话", "Live Voice"), spec: cur.liveToggleHotkey },
              { id: "ptt", name: L("按住说话", "Push to Talk"), spec: cur.pttHotkey },
              { id: "window_toggle", name: L("显示或隐藏窗口", "Show / Hide Window"), spec: cur.windowToggleHotkey },
              { id: "stop_back", name: L("停止或返回", "Stop / Back"), spec: cur.stopBackHotkey },
            ];
            const conflict = slots.find(
              (slot) => slot.id !== target && isSameHotkey(normalizedSpec, slot.spec),
            );
            if (conflict) {
              playSfx("error");
              voiceNotice.set({
                ok: false,
                text: L(
                  `「${normalizedSpec.label}」已被「${conflict.name}」占用`,
                  `"${formatHotkeySymbol(normalizedSpec.label)}" is already used by "${conflict.name}"`,
                ),
              });
              void syncPttConfig();
              continue;
            }

            if (target === "live_toggle") {
              setLiveToggleHotkey(normalizedSpec);
              void syncPttConfig();
            } else if (target === "window_toggle") {
              // Let `shortcuts.ts` coordinator update GlobalShortcut & sync `windowToggleEnabled`
              setWindowToggleHotkey(normalizedSpec);
            } else if (target === "stop_back") {
              setStopBackHotkey(normalizedSpec);
              void syncPttConfig();
            } else {
              setPttHotkey(normalizedSpec);
              void syncPttConfig();
            }
            playSfx("confirm");
            handlers?.onCaptured?.(normalizedSpec, target);
          } else if (ev.event === "capture_cancelled") {
            pttCapturingTarget.set(null);
            pttCapturing.set(false);
            playSfx("back");
          }
        }
      } finally {
        pollBusy = false;
      }
    })();
  }, 30);

  return () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
}
