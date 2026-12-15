import { signal } from "nsh";
import { settings } from "../llm/providers";
import { Native, type VoiceStatusResult } from "../native";

const DEFAULT_VOICE_STATUS: VoiceStatusResult = {
  asr: {
    id: "asr",
    name: "Qwen3-ASR 0.6B",
    status: "not_downloaded",
    downloadedBytes: 0,
    totalBytes: 1_880_546_725,
    progress: 0,
    currentFile: "",
    error: null,
  },
  tts: {
    id: "tts",
    name: "Paradee-zh",
    status: "not_downloaded",
    downloadedBytes: 0,
    totalBytes: 15_965_468,
    progress: 0,
    currentFile: "",
    error: null,
  },
  recording: false,
  speaking: false,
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
  if (JSON.stringify(next) !== JSON.stringify(voiceStatus())) {
    voiceStatus.set(next);
  }
  const anyDownloading =
    next.asr.status === "downloading" || next.tts.status === "downloading";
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
    } catch (err) {
      voiceRecording.set(false);
      voiceNotice.set({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  // Stop recording & transcribe locally with Qwen3-ASR 0.6B
  voiceRecording.set(false);
  voiceTranscribing.set(true);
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
 * Speaks text via local Paradee-zh (Mandarin + English code-switching).
 * Returns true if speech playback was started (caller should let speech watcher hide virtual cursor).
 */
export async function speakTextIfReady(text: string, force = false): Promise<boolean> {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (!force && !settings().voiceAutoSpeak) return false;
  if (!isTtsReady()) return false;

  try {
    await Native.voiceSpeak(trimmed, 1.05);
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
