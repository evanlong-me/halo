import { signal } from "nsh";
import { settings } from "../llm/providers";
import { Native, type VoiceStatusResult } from "../native";
import { playSfx } from "./sfx";

const DEFAULT_VOICE_STATUS: VoiceStatusResult = {
  asr: {
    id: "asr",
    name: "Qwen3-ASR 0.6B",
    status: "not_downloaded",
    downloadedBytes: 0,
    totalBytes: 1_880_546_725,
    progress: 0,
    speedBytesPerSec: 0,
    sourceLabel: "",
    currentFile: "",
    error: null,
  },
  tts: {
    id: "tts",
    name: "Qwen3-TTS 1.7B CustomVoice 8-bit",
    status: "not_downloaded",
    downloadedBytes: 0,
    totalBytes: 3_080_141_659,
    progress: 0,
    speedBytesPerSec: 0,
    sourceLabel: "",
    currentFile: "",
    error: null,
  },
  recording: false,
  speaking: false,
  voices: [],
};

export const voiceStatus = signal<VoiceStatusResult>(DEFAULT_VOICE_STATUS);
export const voiceRecording = signal(false);
export const voiceTranscribing = signal(false);
export const voiceNotice = signal<{ ok: boolean; text: string } | null>(null);

let downloadPollTimer: ReturnType<typeof setInterval> | null = null;

function stopDownloadPolling(): void {
  if (downloadPollTimer) {
    clearInterval(downloadPollTimer);
    downloadPollTimer = null;
  }
}

function applyVoiceStatus(next: VoiceStatusResult): void {
  const normalized: VoiceStatusResult = {
    ...next,
    voices: Array.isArray(next.voices) ? next.voices : [],
  };
  if (JSON.stringify(normalized) !== JSON.stringify(voiceStatus())) {
    voiceStatus.set(normalized);
  }
  const anyDownloading =
    normalized.asr.status === "downloading" || normalized.tts.status === "downloading";
  if (anyDownloading && !downloadPollTimer) {
    downloadPollTimer = setInterval(() => {
      void refreshVoiceStatus();
    }, 650);
  } else if (!anyDownloading) {
    stopDownloadPolling();
  }
}

export async function refreshVoiceStatus(): Promise<VoiceStatusResult> {
  try {
    const next = await Native.voiceStatus();
    applyVoiceStatus(next);
    return next;
  } catch {
    return voiceStatus();
  }
}

export function isAsrReady(): boolean {
  return voiceStatus().asr.status === "ready";
}

export function isTtsReady(): boolean {
  return voiceStatus().tts.status === "ready";
}

export async function downloadVoiceModel(model: "asr" | "tts"): Promise<void> {
  voiceNotice.set(null);
  try {
    const next = await Native.voiceDownload(model);
    applyVoiceStatus(next);
  } catch (err) {
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function cancelVoiceDownload(model: "asr" | "tts"): Promise<void> {
  try {
    const next = await Native.voiceCancelDownload(model);
    applyVoiceStatus(next);
  } catch (err) {
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function deleteVoiceModel(model: "asr" | "tts"): Promise<void> {
  try {
    const next = await Native.voiceDeleteModel(model);
    applyVoiceStatus(next);
  } catch (err) {
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Toggles voice recording using Qwen3-ASR 0.6B.
 * Strictly gated: never auto-downloads if Qwen3-ASR 0.6B is not yet installed.
 */
export async function toggleVoiceInput(
  onTranscript: (text: string) => void,
  onNeedDownload?: () => void,
): Promise<void> {
  voiceNotice.set(null);

  if (voiceTranscribing()) return;

  if (!voiceRecording()) {
    const st = await refreshVoiceStatus();
    if (st.asr.status !== "ready") {
      voiceNotice.set({
        ok: false,
        text: "请先在设置中下载 Qwen3-ASR 0.6B 后开启语音听写",
      });
      onNeedDownload?.();
      return;
    }

    try {
      await Native.voiceRecordStart();
      voiceRecording.set(true);
      playSfx("ptt_start");
    } catch (err) {
      voiceRecording.set(false);
      voiceNotice.set({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  voiceRecording.set(false);
  voiceTranscribing.set(true);
  playSfx("ptt_stop");
  try {
    const res = await Native.voiceRecordStop();
    const text = (res.text ?? "").trim();
    if (text) {
      onTranscript(text);
    } else {
      voiceNotice.set({ ok: false, text: "未检测到清晰语音" });
    }
  } catch (err) {
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
  } finally {
    voiceTranscribing.set(false);
  }
}

/**
 * Speaks text at highest quality via local Qwen3-TTS 1.7B CustomVoice 8-bit using selected preset speaker.
 * Returns true if speech playback started (caller lets playback watcher hide virtual cursor).
 */
export async function speakTextIfReady(
  text: string,
  force = false,
  voiceOverride?: string,
): Promise<boolean> {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (!force && !settings().voiceAutoSpeak) return false;
  if (!isTtsReady()) return false;

  const voice = voiceOverride || settings().ttsVoice || "Vivian";
  try {
    await Native.voiceSpeak(trimmed, voice);
    return true;
  } catch (err) {
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export function stopVoiceAll(): void {
  if (voiceRecording()) {
    voiceRecording.set(false);
    void Native.voiceRecordCancel().catch(() => undefined);
  }
  void Native.voiceStopSpeak().catch(() => undefined);
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (bytesPerSec <= 0) return "";
  const mb = bytesPerSec / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
  const kb = bytesPerSec / 1024;
  return `${Math.max(1, Math.round(kb))} KB/s`;
}
