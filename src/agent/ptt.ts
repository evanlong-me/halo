import { signal } from "nsh";
import {
  formatHotkeySymbol,
  isSameHotkey,
  setLiveToggleHotkey,
  setPttHotkey,
  settings,
} from "../llm/providers";
import { interruptRealtimeSpeech, realtimeLiveActive } from "../llm/realtime";
import { Native, type PttHotkeyConfig, type VoiceHotkeyTarget } from "../native";
import { playSfx } from "./sfx";
import {
  isAsrReady,
  refreshVoiceStatus,
  stopVoiceAll,
  voiceNotice,
  voiceRecording,
  voiceTranscribing,
} from "./voice";

/**
 * Unified Global Voice Hotkey Controller backed by Halo's listen-only CGEventTap (`ptt_daemon`).
 * Hosts BOTH voice ergonomics on the same unified conversation engine:
 * 1. Live Call Toggle (`liveToggleHotkey`, default Option + Space): tap once to start live voice call, tap again to end.
 * 2. Hold-to-Talk (`pttHotkey`, default Right Option): hold continuously to speak, release to run (or instant barge-in during live call).
 */

export const pttActive = signal(false);
export const pttPressed = signal(false);
export const pttCapturing = signal(false);
export const pttCapturingTarget = signal<VoiceHotkeyTarget | null>(null);

const MIN_SINGLE_MODIFIER_HOLD_MS = 220;

let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollBusy = false;
let retryCounter = 0;
let pressSeq = 0;
let pressedAtMs = 0;
let recordingStartedForSeq = 0;
let handlers: {
  onTranscript: (text: string) => void;
  onBargeIn: () => void;
  onToggleLiveCall?: () => void;
  onNeedVoiceSetup: () => void;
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

async function cancelInFlightPttQuietly(): Promise<void> {
  if (!pttPressed() && !voiceRecording()) return;
  pressSeq += 1;
  pttPressed.set(false);
  voiceRecording.set(false);
  await Native.voiceRecordCancel().catch(() => undefined);
}

async function handleLiveToggle(): Promise<void> {
  if (!settings().liveToggleEnabled) return;
  // Cancel any brief accidental PTT press (e.g. pressing Right Option + Space)
  await cancelInFlightPttQuietly();
  handlers?.onToggleLiveCall?.();
}

async function handlePttPressed(): Promise<void> {
  if (!settings().pttEnabled) return;

  // In an active Full-Duplex Realtime Live call, pressing Hold-to-Talk triggers instant Barge-in
  if (realtimeLiveActive()) {
    interruptRealtimeSpeech();
    return;
  }

  const seq = ++pressSeq;
  pressedAtMs = Date.now();
  pttPressed.set(true);
  voiceNotice.set(null);

  // Instant Barge-in: stop running agent turn & TTS immediately
  handlers?.onBargeIn();

  // Fast-path: skip IPC status probe when ASR is already known ready in memory
  if (!isAsrReady()) {
    const st = await refreshVoiceStatus();
    if (pressSeq !== seq || !pttPressed()) {
      return;
    }

    if (st.asr.status !== "ready" && !isAsrReady()) {
      pttPressed.set(false);
      voiceNotice.set({
        ok: false,
        text: "请先在软件设置中下载「语音听写」离线语音包",
      });
      handlers?.onNeedVoiceSetup();
      return;
    }
  }

  try {
    await Native.voiceRecordStart();
    if (pressSeq !== seq || !pttPressed()) {
      await Native.voiceRecordCancel().catch(() => undefined);
      return;
    }
    recordingStartedForSeq = seq;
    voiceRecording.set(true);
    playSfx("ptt_start");
  } catch (err) {
    if (pressSeq === seq) {
      pttPressed.set(false);
      voiceRecording.set(false);
      voiceNotice.set({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

async function handlePttReleased(durationMs?: number): Promise<void> {
  if (!pttPressed()) return;
  const seq = pressSeq;
  const heldMs = typeof durationMs === "number" ? durationMs : Date.now() - pressedAtMs;
  pttPressed.set(false);

  if (recordingStartedForSeq !== seq) {
    pressSeq += 1;
    await Native.voiceRecordCancel().catch(() => undefined);
    voiceRecording.set(false);
    return;
  }

  voiceRecording.set(false);

  // Guard against accidental brief taps when using a single modifier key (e.g. Right Option)
  const isSingleMod = settings().pttHotkey.mode === "single_modifier";
  if (isSingleMod && heldMs < MIN_SINGLE_MODIFIER_HOLD_MS) {
    await Native.voiceRecordCancel().catch(() => undefined);
    return;
  }

  voiceTranscribing.set(true);
  playSfx("ptt_stop");
  try {
    const res = await Native.voiceRecordStop();
    const text = (res.text ?? "").trim();
    if (text) {
      handlers?.onTranscript(text);
    } else {
      await Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
    }
  } catch (err) {
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
    await Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
  } finally {
    voiceTranscribing.set(false);
  }
}

export function initGlobalPtt(opts: {
  onTranscript: (text: string) => void;
  onBargeIn: () => void;
  onToggleLiveCall?: () => void;
  onNeedVoiceSetup: () => void;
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
            await handleLiveToggle();
          } else if (ev.event === "pressed") {
            await handlePttPressed();
          } else if (ev.event === "released") {
            await handlePttReleased(ev.durationMs);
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
    stopVoiceAll();
  };
}
