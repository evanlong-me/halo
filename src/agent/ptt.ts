import { signal } from "nsh";
import {
  formatHotkeySymbol,
  isSameHotkey,
  setLiveToggleHotkey,
  setPttHotkey,
  settings,
} from "../llm/providers";
import { Native, type PttHotkeyConfig, type VoiceHotkeyTarget } from "../native";
import { playSfx } from "./sfx";
import { voiceNotice } from "./voice";

/**
 * Unified Global Voice Hotkey Controller backed by Halo's listen-only CGEventTap (`ptt_daemon`).
 * Hosts BOTH voice ergonomics on the SAME Realtime Voice engine:
 * 1. Live Call Toggle (`liveToggleHotkey`, default Option + Space): tap once to start live voice call, tap again to end.
 * 2. Hold-to-Talk (`pttHotkey`, default Right Option): hold continuously to speak into the Realtime engine, release to send (or instant barge-in during live call).
 */

export const pttActive = signal(false);
export const pttPressed = signal(false);
export const pttCapturing = signal(false);
export const pttCapturingTarget = signal<VoiceHotkeyTarget | null>(null);

const MIN_SINGLE_MODIFIER_HOLD_MS = 220;

let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollBusy = false;
let retryCounter = 0;
let pressedAtMs = 0;
let handlers: {
  onPttPress: () => void;
  onPttRelease: (heldMs: number, cancelledShortTap: boolean) => void;
  onToggleLiveCall: () => void;
  onCaptured?: (spec: PttHotkeyConfig, target: VoiceHotkeyTarget) => void;
} | null = null;

export async function syncPttConfig(override?: {
  pttHotkey?: PttHotkeyConfig;
  pttEnabled?: boolean;
  liveToggleHotkey?: PttHotkeyConfig;
  liveToggleEnabled?: boolean;
}): Promise<boolean> {
  const s = settings();
  try {
    const res = await Native.pttStart({
      config: override?.pttHotkey ?? s.pttHotkey,
      pttEnabled: override?.pttEnabled ?? s.pttEnabled,
      liveToggleConfig: override?.liveToggleHotkey ?? s.liveToggleHotkey,
      liveToggleEnabled: override?.liveToggleEnabled ?? s.liveToggleEnabled,
    });
    pttActive.set(res.active);
    return res.active;
  } catch {
    pttActive.set(false);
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

        pttActive.set(res.active);
        if (!res.active) {
          retryCounter += 1;
          if (retryCounter >= 50) {
            retryCounter = 0;
            void syncPttConfig();
          }
          return;
        }
        retryCounter = 0;

        for (const ev of res.events) {
          if (ev.event === "live_toggle") {
            handleLiveToggle();
          } else if (ev.event === "pressed") {
            handlePttPressed();
          } else if (ev.event === "released") {
            handlePttReleased(ev.durationMs);
          } else if (ev.event === "captured" && ev.spec) {
            const target: VoiceHotkeyTarget =
              ev.target === "live_toggle" ? "live_toggle" : "ptt";
            pttCapturingTarget.set(null);
            pttCapturing.set(false);

            const normalizedSpec: PttHotkeyConfig = {
              ...ev.spec,
              label: formatHotkeySymbol(ev.spec.label) || ev.spec.label,
            };
            const other =
              target === "live_toggle" ? settings().pttHotkey : settings().liveToggleHotkey;
            if (isSameHotkey(normalizedSpec, other)) {
              playSfx("error");
              voiceNotice.set({
                ok: false,
                text: `「${normalizedSpec.label}」已被另一项快捷键占用`,
              });
              void syncPttConfig();
              continue;
            }

            if (target === "live_toggle") {
              setLiveToggleHotkey(normalizedSpec);
            } else {
              setPttHotkey(normalizedSpec);
            }
            playSfx("confirm");
            void syncPttConfig();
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
  }, 50);

  return () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
}
