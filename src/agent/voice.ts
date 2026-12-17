import { signal } from "nsh";
import { saveSettings, settings } from "../llm/providers";
import { Native, type VoiceStatusResult, type VoiceprintStatus } from "../native";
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

const DEFAULT_VOICEPRINT_STATUS: VoiceprintStatus = {
  enrolled: false,
  enrolledAtMs: 0,
  voicedFrames: 0,
  sampleDurationSec: 0,
  f0MeanHz: 0,
  lockEnabled: false,
  noiseSuppression: true,
  speakingMuteMic: false,
  strictness: "standard",
  lastSimilarity: 0,
  gateOpen: false,
  noiseFloor: 0.007,
  rejectedEvents: 0,
};

export const voiceStatus = signal<VoiceStatusResult>(DEFAULT_VOICE_STATUS);
export const voiceprintStatus = signal<VoiceprintStatus>(DEFAULT_VOICEPRINT_STATUS);
export const voiceprintEnrolling = signal(false);
export const voiceprintCountdown = signal(0);
export const voiceRecording = signal(false);
export const voiceTranscribing = signal(false);
export const voiceNotice = signal<{ ok: boolean; text: string } | null>(null);

export async function syncVoiceFrontEndConfig(): Promise<VoiceprintStatus> {
  const s = settings();
  try {
    // Optimal 6-layer acoustic shield is always integrated on; only voiceprint lock follows enrollment.
    const next = await Native.voiceFrontEndConfig({
      noiseSuppression: true,
      voiceprintLock: s.voiceprintLockEnabled,
      strictness: "standard",
      speakingMuteMic: false,
    });
    voiceprintStatus.set(next);
    return next;
  } catch {
    return voiceprintStatus();
  }
}

export async function refreshVoiceprintStatus(): Promise<VoiceprintStatus> {
  try {
    const next = await Native.voiceprintStatus();
    voiceprintStatus.set(next);
    return next;
  } catch {
    return voiceprintStatus();
  }
}

let enrollAutoTimer: ReturnType<typeof setTimeout> | null = null;
let enrollTickTimer: ReturnType<typeof setInterval> | null = null;

function clearEnrollTimers(): void {
  if (enrollAutoTimer) {
    clearTimeout(enrollAutoTimer);
    enrollAutoTimer = null;
  }
  if (enrollTickTimer) {
    clearInterval(enrollTickTimer);
    enrollTickTimer = null;
  }
  voiceprintCountdown.set(0);
}

export async function finishVoiceprintEnrollment(): Promise<void> {
  if (!voiceprintEnrolling()) return;
  clearEnrollTimers();
  voiceprintEnrolling.set(false);
  playSfx("ptt_stop");
  try {
    const res = await Native.voiceprintEnrollFinish();
    voiceprintStatus.set(res);
    if (res.enrolled) {
      await saveSettings({ ...settings(), voiceprintLockEnabled: true });
      await syncVoiceFrontEndConfig();
      playSfx("done");
      const hzNote = res.f0MeanHz > 60 ? ` · 基频 ${Math.round(res.f0MeanHz)}Hz` : "";
      voiceNotice.set({
        ok: true,
        text: `声纹已锁定（采样 ${res.sampleDurationSec.toFixed(1)}s，${res.voicedFrames} 帧人声${hzNote}）`,
      });
    }
  } catch (err) {
    playSfx("error");
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function toggleVoiceprintEnrollment(): Promise<void> {
  voiceNotice.set(null);
  if (voiceprintEnrolling()) {
    await finishVoiceprintEnrollment();
    return;
  }
  try {
    await Native.voiceprintEnrollStart();
    voiceprintEnrolling.set(true);
    voiceprintCountdown.set(4);
    playSfx("ptt_start");
    voiceNotice.set({
      ok: true,
      text: "请清晰朗读：「你好 Halo，请记住我的声音，以后只听我的指令」",
    });
    enrollTickTimer = setInterval(() => {
      const cur = voiceprintCountdown();
      if (cur > 1) {
        voiceprintCountdown.set(cur - 1);
      }
    }, 1000);
    enrollAutoTimer = setTimeout(() => {
      void finishVoiceprintEnrollment();
    }, 4200);
  } catch (err) {
    clearEnrollTimers();
    voiceprintEnrolling.set(false);
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function removeVoiceprint(): Promise<void> {
  try {
    const res = await Native.voiceprintDelete();
    voiceprintStatus.set(res);
    await saveSettings({ ...settings(), voiceprintLockEnabled: false });
    playSfx("confirm");
    voiceNotice.set({ ok: true, text: "已清除本地声纹数据" });
  } catch (err) {
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
  }
}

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

/** Fixed vivid Chinese-English mixed mini-story used by the local TTS preview button in Settings. */
export const TTS_PREVIEW_STORY =
  "深秋的夜里，老钟表匠在阁楼修好了一只停摆三十年的 vintage pocket watch。当指针重新发出滴答声，窗外的风忽然停了，整条街的 neon lights 一盏接一盏亮了起来，仿佛在轻声说：welcome back, old friend.";
export const TTS_PREVIEW_INSTRUCT = "温柔沉静地讲故事，中英自然衔接，语速舒缓有画面感";

export interface ParsedVoiceTone {
  cleanText: string;
  toneInstruct: string | null;
}

/**
 * Strips optional `[TONE:xxx]` directive emitted by the LLM so spoken prose stays clean
 * while feeding the requested emotional style directly into Qwen3-TTS CustomVoice.
 */
export function parseVoiceToneTag(raw: string): ParsedVoiceTone {
  const re = /\[TONE:([^\]]+)\]/gi;
  let toneInstruct: string | null = null;
  const cleanText = raw
    .replace(re, (_m, inner: string) => {
      const t = String(inner ?? "").trim();
      if (t) toneInstruct = t;
      return "";
    })
    .replace(/\s{2,}/g, " ")
    .trim();
  return { cleanText, toneInstruct };
}

/**
 * Infers a natural, human-sounding Qwen3-TTS `instruct` cue from reply content + user context
 * so local speech never sounds flat, stiff, or overly formal.
 */
export function inferContextVoiceInstruct(text: string, contextHint = ""): string {
  const combined = `${contextHint}\n${text}`.toLowerCase();
  const reply = text.trim();

  if (/(故事|从前|那天|夜里|忽然|怀表|传说|森林|月光|story|once upon)/.test(combined)) {
    return "温柔沉静地讲故事，自然有画面感，语速舒缓";
  }
  if (/(报错|失败|错误|没找到|权限|注意|抱歉|不好意思|无法|异常|超时|error|failed|sorry|warning)/.test(reply.toLowerCase())) {
    return "沉稳平和，带一点安抚感，像朋友耐心帮忙排查，语速自然";
  }
  if (/(点这里|点这个|这边|这里|右上角|左上角|右下角|左下角|圈出来|按一下|第一步|先点|看屏幕)/.test(reply)) {
    return "清晰干脆，像朋友在旁边顺手指路，轻快自然";
  }
  if (/(搞定|好了|完成|成功|太棒|没问题|可以了|已经打开|已发|done|all set|nice|awesome|!|！)/.test(reply.toLowerCase())) {
    return "轻松明快，带一点笑意，像熟人聊天一样自然";
  }
  if (/[?？]$/.test(reply) || /(吗[?？]|呢[?？]|要不要|哪一个|哪种)/.test(reply)) {
    return "温和自然，语尾轻轻上扬，像朋友随口确认一样亲切";
  }
  if (/(哈哈|笑死|有趣|好玩|不错|赞|cool|haha|lol)/.test(combined)) {
    return "轻松幽默，语调活泼自然，像好朋友闲聊";
  }
  return "自然口语化，像身边的朋友聊天，简短利落不端着";
}

/**
 * Speaks text via local Qwen3-TTS 1.7B CustomVoice 8-bit streaming daemon with automatic
 * context-aware vocal prosody (`instruct`). When `allowSystemFallback` is true (e.g. one-click
 * trajectory replay), refreshes TTS readiness once and falls back to macOS native speech if
 * the local Qwen3-TTS model has not been downloaded yet.
 * Returns true if speech playback started (caller lets playback watcher hide virtual cursor).
 */
export async function speakTextIfReady(
  text: string,
  force = false,
  voiceOverride?: string,
  instructOverride?: string,
  contextHint?: string,
  allowSystemFallback = false,
): Promise<boolean> {
  const { cleanText, toneInstruct } = parseVoiceToneTag(text);
  if (!cleanText) return false;
  if (!force && !settings().voiceAutoSpeak) return false;
  if (!isTtsReady()) {
    await refreshVoiceStatus();
  }
  if (!isTtsReady() && !allowSystemFallback) return false;

  const voice = voiceOverride || settings().ttsVoice || "Vivian";
  const instruct =
    instructOverride?.trim() ||
    toneInstruct ||
    inferContextVoiceInstruct(cleanText, contextHint ?? "");

  try {
    await Native.voiceSpeak(cleanText, voice, instruct, allowSystemFallback);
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
