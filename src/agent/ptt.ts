import { signal } from "nsh";
import { setPttHotkey, settings } from "../llm/providers";
import { interruptRealtimeSpeech, realtimeLiveActive } from "../llm/realtime";
import { Native, type PttHotkeyConfig } from "../native";
import { playSfx } from "./sfx";
import { isAsrReady, refreshVoiceStatus, stopVoiceAll, voiceNotice, voiceRecording, voiceTranscribing } from "./voice";

/**
 * Global Push-to-Talk (PTT) controller backed by Halo's listen-only CGEventTap daemon (`halo-ptt`).
 * - Default hotkey: Right Option (customizable to any single modifier, combo, or key in Settings).
 * - Instant Barge-in: pressing PTT immediately stops any running task / TTS / pointing animation.
 * - Anti-accidental-tap guard: single-modifier holds shorter than 220ms are quietly ignored.
 * - Rapid press-release race protection: releasing before mic READY cancels cleanly without stuck UI.
 */

export const pttActive = signal(false);
export const pttPressed = signal(false);
export const pttCapturing = signal(false);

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
  onNeedVoiceSetup: () => void;
  onCaptured?: (spec: PttHotkeyConfig) => void;
} | null = null;

export async function syncPttConfig(cfg?: PttHotkeyConfig): Promise<boolean> {
  const target = cfg ?? settings().pttHotkey;
  try {
    const res = await Native.pttStart(target);
    pttActive.set(res.active);
    return res.active;
  } catch {
    pttActive.set(false);
    return false;
  }
}

export async function startPttKeyCapture(
  onCaptured?: (spec: PttHotkeyConfig) => void,
): Promise<boolean> {
  if (handlers) {
    handlers.onCaptured = onCaptured;
  }
  try {
    const res = await Native.pttCaptureStart();
    if (res.ok) {
      pttCapturing.set(true);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function cancelPttKeyCapture(): Promise<void> {
  pttCapturing.set(false);
  await Native.pttCaptureCancel().catch(() => undefined);
}

async function handlePttPressed(): Promise<void> {
  if (!settings().pttEnabled) return;

  // In an active Full-Duplex Realtime Live call, pressing PTT triggers instant Barge-in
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
      // User already released while probing status
      return;
    }

    if (st.asr.status !== "ready" && !isAsrReady()) {
      pttPressed.set(false);
      voiceNotice.set({
        ok: false,
        text: "请先在设置中下载 Qwen3-ASR 0.6B 后使用全局按住说话（或切到实时语音通话）",
      });
      handlers?.onNeedVoiceSetup();
      return;
    }
  }

  try {
    await Native.voiceRecordStart();
    if (pressSeq !== seq || !pttPressed()) {
      // User released before AVAudioRecorder finished starting -> cancel cleanly!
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

  // If recording hasn't started yet (fast press & release), pressSeq mismatch will cancel it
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
          // Retry starting tap every ~2.5s so once user grants Accessibility/Input Monitoring it activates live
          retryCounter += 1;
          if (retryCounter >= 50) {
            retryCounter = 0;
            void syncPttConfig();
          }
          return;
        }
        retryCounter = 0;

        for (const ev of res.events) {
          if (ev.event === "pressed") {
            await handlePttPressed();
          } else if (ev.event === "released") {
            await handlePttReleased(ev.durationMs);
          } else if (ev.event === "captured" && ev.spec) {
            pttCapturing.set(false);
            setPttHotkey(ev.spec);
            playSfx("confirm");
            handlers?.onCaptured?.(ev.spec);
          } else if (ev.event === "capture_cancelled") {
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
