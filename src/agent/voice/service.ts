import { signal } from "nsh";
import { L } from "../../i18n";
import { isVoiceInteractionMode, settings } from "../../llm/providers";
import { Native, type LocalModelId, type VoiceModelState, type VoiceStatusResult } from "../../native";
import { clearCursorActivity, CURSOR_PRIORITY, setCursorActivity } from "../cursor/status";
import { logEvent } from "../system/logger";
import { getVoiceDialectProfile, TTS_PREVIEW_INSTRUCT, TTS_PREVIEW_STORY } from "./profiles";
import { inferContextVoiceInstruct, parseTimingTag, parseVoiceToneTag } from "./tags";


export const DEFAULT_ASR_FAST_STATE: VoiceModelState = {
  id: "asr_fast",
  name: "极速流式识别",
  status: "not_downloaded",
  downloadedBytes: 0,
  totalBytes: 239_200_000,
  progress: 0,
  speedBytesPerSec: 0,
  sourceLabel: "",
  currentFile: "",
  error: null,
};

const DEFAULT_VOICE_STATUS: VoiceStatusResult = {
  asrFast: DEFAULT_ASR_FAST_STATE,
  asr: {
    id: "asr",
    name: "语音识别",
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
    name: "语音播报",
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
export const voiceNotice = signal<{ ok: boolean; text: string } | null>(null);
export const previewingVoiceId = signal<string | null>(null);
export const outcomeSpeaking = signal<boolean>(false);

let liveCursorOwnedCheck: () => boolean = () => false;

/** Lets local-live declare ownership of virtualCursor during live calls so standalone speak never conflicts. */
export function registerLiveCursorOwnerCheck(fn: () => boolean): void {
  liveCursorOwnedCheck = fn;
}

let downloadPollTimer: ReturnType<typeof setInterval> | null = null;
let previewPollTimer: ReturnType<typeof setInterval> | null = null;
let showingStandaloneSpeakLabel = false;
let speakRequestGen = 0;
let speakStartedAtMs = 0;

function setLocalSpeaking(speaking: boolean): void {
  voiceStatus.update((prev) => (prev.speaking === speaking ? prev : { ...prev, speaking }));
}

function ensureSpeakingPolling(): void {
  if (!previewPollTimer) {
    previewPollTimer = setInterval(() => {
      void refreshVoiceStatus();
    }, 350);
  }
}

function stopSpeakingPolling(): void {
  if (previewPollTimer) {
    clearInterval(previewPollTimer);
    previewPollTimer = null;
  }
}

function stopDownloadPolling(): void {
  if (downloadPollTimer) {
    clearInterval(downloadPollTimer);
    downloadPollTimer = null;
  }
}

function applyVoiceStatus(next: VoiceStatusResult): void {
  const normalized: VoiceStatusResult = {
    ...next,
    asrFast: next.asrFast ?? DEFAULT_ASR_FAST_STATE,
    voices: Array.isArray(next.voices) ? next.voices : [],
  };
  if (JSON.stringify(normalized) !== JSON.stringify(voiceStatus())) {
    voiceStatus.set(normalized);
  }
  const activeDownloads = [normalized.asrFast, normalized.asr, normalized.tts].filter(
    (m): m is VoiceModelState => Boolean(m && m.status === "downloading"),
  );
  if (activeDownloads.length > 0) {
    const pct = Math.round(
      (activeDownloads.reduce((sum, m) => sum + m.progress, 0) / activeDownloads.length) * 100,
    );
    setCursorActivity({
      id: "bg_voice_download",
      label:
        pct > 0
          ? L(`下载离线包 ${pct}%`, `Downloading voice pack ${pct}%`)
          : L("下载离线包…", "Downloading voice pack…"),
      mode: "spinner",
      priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
      isWork: true,
    });
    if (!downloadPollTimer) {
      downloadPollTimer = setInterval(() => {
        void refreshVoiceStatus();
      }, 650);
    }
  } else {
    clearCursorActivity("bg_voice_download");
    stopDownloadPolling();
  }
  if (!normalized.speaking) {
    const withinStartGrace = speakStartedAtMs > 0 && Date.now() - speakStartedAtMs < 600;
    if (!withinStartGrace) {
      speakStartedAtMs = 0;
      if (previewingVoiceId()) {
        previewingVoiceId.set(null);
      }
      if (outcomeSpeaking()) {
        outcomeSpeaking.set(false);
      }
      if (showingStandaloneSpeakLabel) {
        showingStandaloneSpeakLabel = false;
        clearCursorActivity("standalone_speak");
      }
      stopSpeakingPolling();
    }
  } else {
    speakStartedAtMs = 0;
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


export function canDownloadRequiredVoiceModels(cur: VoiceStatusResult = voiceStatus()): boolean {
  const asrFast = cur.asrFast ?? DEFAULT_ASR_FAST_STATE;
  const hasAnyAsr = asrFast.status === "ready" || cur.asr.status === "ready";
  const asrDownloading = asrFast.status === "downloading" || cur.asr.status === "downloading";
  const needsAsr = !hasAnyAsr && !asrDownloading;
  const needsTts =
    isVoiceInteractionMode() && cur.tts.status !== "ready" && cur.tts.status !== "downloading";
  return !isLocalVoiceReady() && (needsAsr || needsTts);
}

export async function downloadRequiredVoiceModels(): Promise<void> {
  voiceNotice.set(null);
  const cur = voiceStatus();
  const asrFast = cur.asrFast ?? DEFAULT_ASR_FAST_STATE;
  const hasAnyAsr = asrFast.status === "ready" || cur.asr.status === "ready";
  const asrDownloading = asrFast.status === "downloading" || cur.asr.status === "downloading";
  const targets: LocalModelId[] = [];
  if (!hasAnyAsr && !asrDownloading) {
    targets.push(settings().localAsrEngine === "qwen" ? "asr" : "asr_fast");
  }
  if (isVoiceInteractionMode() && cur.tts.status !== "ready" && cur.tts.status !== "downloading") {
    targets.push("tts");
  }
  if (targets.length === 0) return;
  for (const id of targets) {
    await downloadVoiceModel(id);
  }
}

export function isFastSenseVoiceReady(): boolean {
  return (voiceStatus().asrFast ?? DEFAULT_ASR_FAST_STATE).status === "ready";
}

export function isQwenAsrReady(): boolean {
  return voiceStatus().asr.status === "ready";
}

export function isAsrReady(): boolean {
  return isFastSenseVoiceReady() || isQwenAsrReady();
}

export function isTtsReady(): boolean {
  return voiceStatus().tts.status === "ready";
}

export function isLocalVoiceReady(): boolean {
  return isVoiceInteractionMode() ? isAsrReady() && isTtsReady() : isAsrReady();
}

export async function downloadVoiceModel(model: LocalModelId): Promise<void> {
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

export async function cancelVoiceDownload(model: LocalModelId): Promise<void> {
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

export async function deleteVoiceModel(model: LocalModelId): Promise<void> {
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

/** Fixed vivid Chinese-English mixed mini-story used by the local TTS preview button in Settings. */

export async function previewLocalVoice(voiceId: string): Promise<void> {
  voiceNotice.set(null);
  const cleanId = voiceId.trim() || "Vivian";
  if (previewingVoiceId() === cleanId && (voiceStatus().speaking || outcomeSpeaking())) {
    stopVoiceAll();
    return;
  }
  const myGen = ++speakRequestGen;
  if (!isTtsReady()) {
    await refreshVoiceStatus();
  }
  if (myGen !== speakRequestGen) return;
  if (!isTtsReady()) {
    voiceNotice.set({
      ok: false,
      text: L(
        "请先下载「语音播报」离线包后再试听",
        "Download the TTS voice pack before previewing voices",
      ),
    });
    return;
  }
  const profile = getVoiceDialectProfile(cleanId);
  previewingVoiceId.set(cleanId);
  outcomeSpeaking.set(false);
  speakStartedAtMs = Date.now();
  logEvent({
    level: "info",
    module: "tts",
    event: "tts.preview_start",
    ok: true,
    msg: `TTS preview started (${cleanId}, ${profile.previewStory.length} chars)`,
    data: { voice: cleanId, chars: profile.previewStory.length },
  });
  try {
    await Native.voiceSpeak(profile.previewStory, cleanId, profile.previewInstruct, false);
    if (myGen !== speakRequestGen) {
      void Native.voiceStopSpeak().catch(() => undefined);
      return;
    }
    setLocalSpeaking(true);
    ensureSpeakingPolling();
  } catch (err) {
    if (myGen !== speakRequestGen) return;
    speakStartedAtMs = 0;
    previewingVoiceId.set(null);
    setLocalSpeaking(false);
    logEvent({
      level: "error",
      module: "tts",
      event: "tts.preview_error",
      ok: false,
      msg: `TTS preview failed (${cleanId})`,
      data: { voice: cleanId },
      error: err,
    });
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
  }
}


export async function speakTextIfReady(
  text: string,
  force = false,
  voiceOverride?: string,
  instructOverride?: string,
  contextHint?: string,
  allowSystemFallback = false,
): Promise<boolean> {
  const { cleanText, toneInstruct } = parseVoiceToneTag(parseTimingTag(text).cleanText);
  if (!cleanText) return false;
  if (!force && !settings().autoSpeakOutcome) return false;
  const myGen = ++speakRequestGen;
  if (!isTtsReady()) {
    await refreshVoiceStatus();
  }
  if (myGen !== speakRequestGen) return false;
  // Re-check after async status refresh in case user toggled "自动播报语音" off mid-flight
  if (!force && !settings().autoSpeakOutcome) return false;
  if (!isTtsReady() && !allowSystemFallback) return false;

  const voice = voiceOverride || settings().localTtsVoice || "Vivian";
  const instruct =
    instructOverride?.trim() ||
    toneInstruct ||
    inferContextVoiceInstruct(cleanText, contextHint ?? "", voice);

  previewingVoiceId.set(null);
  outcomeSpeaking.set(true);
  speakStartedAtMs = Date.now();
  logEvent({
    level: "info",
    module: "tts",
    event: "tts.speak_start",
    ok: true,
    msg: `TTS standalone speak (${voice}, ${cleanText.length} chars, fallback=${allowSystemFallback})`,
    data: { voice, chars: cleanText.length, allowSystemFallback, force },
  });
  try {
    await Native.voiceSpeak(cleanText, voice, instruct, allowSystemFallback);
    if (myGen !== speakRequestGen) {
      void Native.voiceStopSpeak().catch(() => undefined);
      return false;
    }
    setLocalSpeaking(true);
    if (!liveCursorOwnedCheck()) {
      showingStandaloneSpeakLabel = true;
      setCursorActivity({
        id: "standalone_speak",
        label: "正在说话…",
        mode: "live",
        priority: CURSOR_PRIORITY.STANDALONE_SPEAK,
        keepDetached: false,
        isWork: true,
      });
    }
    ensureSpeakingPolling();
    return true;
  } catch (err) {
    if (myGen !== speakRequestGen) return false;
    speakStartedAtMs = 0;
    outcomeSpeaking.set(false);
    setLocalSpeaking(false);
    if (showingStandaloneSpeakLabel) {
      showingStandaloneSpeakLabel = false;
      clearCursorActivity("standalone_speak");
    }
    logEvent({
      level: "error",
      module: "tts",
      event: "tts.speak_error",
      ok: false,
      msg: `TTS standalone speak failed (${voice})`,
      data: { voice, chars: cleanText.length, allowSystemFallback },
      error: err,
    });
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Normalizes Markdown text before rendering in `<TextView markdown={...}>`:
 * - Preserves fenced code blocks verbatim
 * - Restores line breaks before inline headings (`### 1. ...`) or flattened bullet items (`： - ...`)
 *   so both fresh responses and legacy flattened trajectory records render cleanly.
 */
export function normalizeMarkdownForDisplay(raw: string): string {
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) return "";

  const segments = text.split(/(```[\s\S]*?```)/g);
  const repaired = segments.map((seg, idx) => {
    // Keep fenced code blocks untouched
    if (idx % 2 === 1) return seg;
    return seg
      // Restore headings accidentally glued onto the same line ("如下： ### 1. 主窗口" -> "\n\n### 1. 主窗口")
      .replace(/([^\n])[ \t]+(#{1,6}[ \t]+\S)/g, "$1\n\n$2")
      // Restore flattened bullets glued right after sentence/colon punctuation ("说话： - local-live.ts:")
      .replace(/([：:。！？!?])[ \t]+(-[ \t]+[^\s-])/g, "$1\n$2")
      .replace(/\n{3,}/g, "\n\n");
  });
  return repaired.join("").trim();
}

export async function toggleSpeakOutcome(text: string, contextHint?: string): Promise<void> {
  if (outcomeSpeaking() || voiceStatus().speaking) {
    stopVoiceAll();
    return;
  }
  await speakTextIfReady(text, true, undefined, undefined, contextHint, true);
}

const voiceStopHooks = new Set<() => void>();

/** Allows speech schedulers (e.g. LiveSpeechBeatScheduler) to flush pending queues on global stop. */
export function registerVoiceStopHook(fn: () => void): () => void {
  voiceStopHooks.add(fn);
  return () => {
    voiceStopHooks.delete(fn);
  };
}

export function stopVoiceAll(): void {
  const stopGen = ++speakRequestGen;
  speakStartedAtMs = 0;
  previewingVoiceId.set(null);
  outcomeSpeaking.set(false);
  setLocalSpeaking(false);
  if (showingStandaloneSpeakLabel) {
    showingStandaloneSpeakLabel = false;
    clearCursorActivity("standalone_speak");
  }
  stopSpeakingPolling();
  for (const hook of voiceStopHooks) {
    try {
      hook();
    } catch {
      // Ignore hook errors during cleanup
    }
  }
  void Native.voiceStopSpeak()
    .catch(() => undefined)
    .finally(() => {
      if (speakRequestGen === stopGen) {
        void refreshVoiceStatus();
      }
    });
}

/**
 * Waits until standalone TTS playback (`speakTextIfReady`, used in Control Mode) finishes
 * speaking before advancing to the next visual annotation, board flip, or board hide.
 * Immediately aborts if `signal` aborts.
 */
export async function waitForStandaloneSpeechIdle(
  maxMs = 120_000,
  signal?: AbortSignal,
  opts?: { probeSpeaking?: () => Promise<boolean>; minGraceMs?: number; settleQuietMs?: number },
): Promise<boolean> {
  if (signal?.aborted) return false;
  const probe =
    opts?.probeSpeaking ??
    (async () => {
      if (outcomeSpeaking()) {
        const st = await refreshVoiceStatus().catch(() => voiceStatus());
        return Boolean(st.speaking);
      }
      return Boolean(voiceStatus().speaking);
    });
  const minGrace = Math.max(0, opts?.minGraceMs ?? 120);
  const settleQuietMs = Math.max(0, opts?.settleQuietMs ?? (opts?.probeSpeaking ? 0 : 220));
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(120, Math.min(300_000, maxMs));
  let sawBusy = outcomeSpeaking() || voiceStatus().speaking;
  let quietSince = 0;
  if (!sawBusy && minGrace === 0) return true;
  while (!signal?.aborted && Date.now() < deadline) {
    const now = Date.now();
    const busy = await probe();
    if (busy) {
      sawBusy = true;
      quietSince = 0;
    } else if (sawBusy) {
      if (settleQuietMs === 0) return true;
      if (quietSince === 0) {
        quietSince = now;
      } else if (now - quietSince >= settleQuietMs) {
        return true;
      }
    } else if (now - startedAt >= minGrace) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 85));
  }
  return !(await probe().catch(() => false));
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

