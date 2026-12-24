import { signal } from "nsh";
import { isVoiceInteractionMode, settings } from "../llm/providers";
import {
  Native,
  type CapturedScreen,
  type LocalModelId,
  type VoiceModelState,
  type VoiceStatusResult,
} from "../native";
import { clearCursorActivity, CURSOR_PRIORITY, setCursorActivity } from "./cursor-status";

const DEFAULT_ASR_FAST_STATE: VoiceModelState = {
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
      label: pct > 0 ? `下载离线包 ${pct}%` : "下载离线包…",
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

export interface LocalVoiceModelMeta {
  id: LocalModelId;
  title: string;
  modelTag: string;
  required: boolean;
  badgeLabel: string;
  summary: string;
}

export const LOCAL_VOICE_MODEL_META: Record<LocalModelId, LocalVoiceModelMeta> = {
  asr_fast: {
    id: "asr_fast",
    title: "极速流式识别",
    modelTag: "SenseVoice-Small-int8",
    required: false,
    badgeLabel: "推荐 · 可选",
    summary: "约 228 MB，30–80ms 出字，支持按住说话实时上屏（中/英/日/韩/粤）",
  },
  asr: {
    id: "asr",
    title: "多语言高精度识别",
    modelTag: "Qwen3-ASR-0.6B",
    required: false,
    badgeLabel: "可选",
    summary: "约 1.75 GB，普通话、22 种方言与复杂中英混说（按需下载）",
  },
  tts: {
    id: "tts",
    title: "语音播报",
    modelTag: "Qwen3-TTS-1.7B-8bit",
    required: false,
    badgeLabel: "语音模式可选",
    summary: "约 2.87 GB，仅语音模式播报需要，执行模式完全不需要",
  },
};

export interface VoiceReadinessSummary {
  ready: boolean;
  readyRequiredCount: number;
  totalRequiredCount: number;
  downloading: boolean;
  indeterminate: boolean;
  progress: number;
  hasError: boolean;
  missingBytes: number;
  headline: string;
  actionLabel: string;
}

export function getVoiceReadinessSummary(
  status: VoiceStatusResult = voiceStatus(),
  opts?: { voiceMode?: boolean },
): VoiceReadinessSummary {
  const voiceMode = opts?.voiceMode ?? isVoiceInteractionMode();
  const asrFast = status.asrFast ?? DEFAULT_ASR_FAST_STATE;
  const asrReady = asrFast.status === "ready" || status.asr.status === "ready";
  const ttsReady = status.tts.status === "ready";
  const totalRequiredCount = voiceMode ? 2 : 1;
  const readyRequiredCount = voiceMode
    ? (asrReady ? 1 : 0) + (ttsReady ? 1 : 0)
    : asrReady
      ? 1
      : 0;
  const allModels = [asrFast, status.asr, status.tts].filter(
    (m): m is VoiceModelState => Boolean(m),
  );
  const activeDownloads = allModels.filter((m) => m.status === "downloading");
  const downloading = activeDownloads.length > 0;
  const progress = downloading
    ? activeDownloads.reduce((sum, m) => sum + Math.max(0, Math.min(1, m.progress)), 0) /
      activeDownloads.length
    : readyRequiredCount / totalRequiredCount;
  const indeterminate =
    downloading &&
    activeDownloads.every((m) => m.progress <= 0 || m.currentFile.startsWith("正在"));
  const relevantModels = voiceMode ? [asrFast, status.asr, status.tts] : [asrFast, status.asr];
  const hasError = !asrReady && relevantModels.some((m) => m.status === "error")
    || (voiceMode && !ttsReady && status.tts.status === "error");
  const missingAsrBytes = asrReady ? 0 : Math.max(0, asrFast.totalBytes);
  const missingTtsBytes = voiceMode && !ttsReady ? Math.max(0, status.tts.totalBytes) : 0;
  const missingBytes = missingAsrBytes + missingTtsBytes;

  if (downloading) {
    return {
      ready: readyRequiredCount === totalRequiredCount,
      readyRequiredCount,
      totalRequiredCount,
      downloading: true,
      indeterminate,
      progress,
      hasError: false,
      missingBytes,
      headline: "正在下载离线语音包",
      actionLabel: "查看",
    };
  }

  if (readyRequiredCount === totalRequiredCount) {
    return {
      ready: true,
      readyRequiredCount,
      totalRequiredCount,
      downloading: false,
      indeterminate: false,
      progress: 1,
      hasError: false,
      missingBytes: 0,
      headline: voiceMode
        ? "语音模式离线包已就绪"
        : asrFast.status === "ready"
          ? "极速语音识别已就绪（SenseVoice）"
          : "语音识别已就绪（Qwen3-ASR）",
      actionLabel: "查看",
    };
  }

  if (hasError) {
    return {
      ready: false,
      readyRequiredCount,
      totalRequiredCount,
      downloading: false,
      indeterminate: false,
      progress: 0,
      hasError: true,
      missingBytes,
      headline: "离线语音包下载中断",
      actionLabel: "去重试",
    };
  }

  const headline = !voiceMode
    ? "按住说话可选装 SenseVoice 极速识别（约 228 MB，文字直发无需下载）"
    : !asrReady && !ttsReady
      ? "语音模式需要下载语音识别（推荐 228 MB）与语音播报包"
      : !asrReady
        ? "语音模式还差语音识别包（推荐 228 MB SenseVoice）"
        : "语音模式还差「语音播报」离线包（执行模式无需下载）";

  return {
    ready: false,
    readyRequiredCount,
    totalRequiredCount,
    downloading: false,
    indeterminate: false,
    progress: 0,
    hasError: false,
    missingBytes,
    headline,
    actionLabel: "去下载",
  };
}

export async function downloadRequiredVoiceModels(): Promise<void> {
  voiceNotice.set(null);
  const cur = voiceStatus();
  const asrFast = cur.asrFast ?? DEFAULT_ASR_FAST_STATE;
  const hasAnyAsr = asrFast.status === "ready" || cur.asr.status === "ready";
  const targets: LocalModelId[] = [];
  if (!hasAnyAsr && asrFast.status !== "downloading" && cur.asr.status !== "downloading") {
    targets.push("asr_fast");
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
export const TTS_PREVIEW_STORY =
  "深秋的夜里，老钟表匠在阁楼修好了一只停摆三十年的 vintage pocket watch。当指针重新发出滴答声，窗外的风忽然停了，整条街的 neon lights 一盏接一盏亮了起来，仿佛在轻声说：welcome back, old friend.";
export const TTS_PREVIEW_INSTRUCT = "温柔沉静地讲故事，中英自然衔接，语速舒缓有画面感";

export interface LocalVoiceProfile {
  id: string;
  label: string;
  dialectLabel: string;
  isDialect: boolean;
  previewStory: string;
  previewInstruct: string;
  liveSpeechInstruct: string;
  systemStylePrompt: string;
}

export const LOCAL_VOICE_PROFILES: Record<string, LocalVoiceProfile> = {
  eric: {
    id: "Eric",
    label: "Eric",
    dialectLabel: "成都四川话 · 男声",
    isDialect: true,
    previewStory: TTS_PREVIEW_STORY,
    previewInstruct: TTS_PREVIEW_INSTRUCT,
    liveSpeechInstruct: "自然口语化，轻松利落，像身边的朋友聊天，中英自然衔接",
    systemStylePrompt: "",
  },
  dylan: {
    id: "Dylan",
    label: "Dylan",
    dialectLabel: "北京话 · 男声",
    isDialect: true,
    previewStory: TTS_PREVIEW_STORY,
    previewInstruct: TTS_PREVIEW_INSTRUCT,
    liveSpeechInstruct: "自然口语化，利落亲切，像身边的朋友聊天，中英自然衔接",
    systemStylePrompt: "",
  },
  vivian: {
    id: "Vivian",
    label: "Vivian",
    dialectLabel: "明亮普通话 · 女声",
    isDialect: false,
    previewStory: TTS_PREVIEW_STORY,
    previewInstruct: TTS_PREVIEW_INSTRUCT,
    liveSpeechInstruct: "自然口语化，明亮亲切，像身边的朋友聊天，中英自然衔接",
    systemStylePrompt: "",
  },
  serena: {
    id: "Serena",
    label: "Serena",
    dialectLabel: "温柔普通话 · 女声",
    isDialect: false,
    previewStory: TTS_PREVIEW_STORY,
    previewInstruct: TTS_PREVIEW_INSTRUCT,
    liveSpeechInstruct: "温柔平和，自然松弛，像朋友轻声交流，中英自然衔接",
    systemStylePrompt: "",
  },
  uncle_fu: {
    id: "Uncle_Fu",
    label: "Uncle Fu",
    dialectLabel: "沉稳普通话 · 男声",
    isDialect: false,
    previewStory: TTS_PREVIEW_STORY,
    previewInstruct: TTS_PREVIEW_INSTRUCT,
    liveSpeechInstruct: "沉稳从容，口语自然，像靠谱的老友帮忙，中英自然衔接",
    systemStylePrompt: "",
  },
};

export function getVoiceDialectProfile(voiceId?: string | null): LocalVoiceProfile {
  const key = (voiceId ?? "Vivian").trim().toLowerCase();
  return (
    LOCAL_VOICE_PROFILES[key] ?? {
      id: voiceId?.trim() || "Vivian",
      label: (voiceId?.trim() || "Vivian").replace(/_/g, " "),
      dialectLabel: "普通话 · 中英双语",
      isDialect: false,
      previewStory: TTS_PREVIEW_STORY,
      previewInstruct: TTS_PREVIEW_INSTRUCT,
      liveSpeechInstruct: "自然口语化，像身边的朋友聊天，中英自然衔接",
      systemStylePrompt: "",
    }
  );
}

export async function previewLocalVoice(voiceId: string): Promise<void> {
  voiceNotice.set(null);
  const cleanId = voiceId.trim() || "Vivian";
  if (previewingVoiceId() === cleanId && voiceStatus().speaking) {
    previewingVoiceId.set(null);
    await Native.voiceStopSpeak().catch(() => undefined);
    return;
  }
  if (!isTtsReady()) {
    await refreshVoiceStatus();
  }
  if (!isTtsReady()) {
    voiceNotice.set({ ok: false, text: "请先下载「语音播报」离线包后再试听" });
    return;
  }
  const profile = getVoiceDialectProfile(cleanId);
  previewingVoiceId.set(cleanId);
  outcomeSpeaking.set(false);
  try {
    await Native.voiceSpeak(profile.previewStory, cleanId, profile.previewInstruct, false);
    ensureSpeakingPolling();
  } catch (err) {
    previewingVoiceId.set(null);
    voiceNotice.set({
      ok: false,
      text: err instanceof Error ? err.message : String(err),
    });
  }
}

export type SpeechTimingMode = "speak_first" | "visual_first" | "concurrent" | "act_first";
export type SpeechPace = "snappy" | "steady" | "cautious";

export interface ParsedVoiceTone {
  cleanText: string;
  toneInstruct: string | null;
}

export interface ParsedTimingTag {
  cleanText: string;
  timingMode: SpeechTimingMode | null;
}

/**
 * Strips optional `[TIMING:speak_first|visual_first|concurrent|act_first]` directive emitted by the LLM
 * so spoken prose stays clean while signaling explicit speech-action synchronization intent.
 */
export function parseTimingTag(raw: string): ParsedTimingTag {
  const re = /\[TIMING:\s*(speak_first|visual_first|concurrent|act_first)\s*\]/gi;
  let timingMode: SpeechTimingMode | null = null;
  const cleanText = raw
    .replace(re, (_m, inner: string) => {
      const normalized = String(inner ?? "").trim().toLowerCase();
      if (
        normalized === "speak_first" ||
        normalized === "visual_first" ||
        normalized === "concurrent" ||
        normalized === "act_first"
      ) {
        timingMode = normalized;
      }
      return "";
    })
    .replace(/([^\n\r])[ \t]{2,}/g, "$1 ")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { cleanText, timingMode };
}

/**
 * Maps a turn-level SpeechPace from System One to a stable Qwen3-TTS CustomVoice `instruct`.
 * Keeping `instruct` constant across clauses within the same turn preserves `halo_qwen_tts.py`'s
 * clause-coalescing Metal KV cache optimization (eliminating ~450ms inter-clause prefills).
 */
export function resolvePaceVoiceInstruct(
  pace: SpeechPace | null | undefined,
  voiceId?: string,
): string | null {
  if (!pace) return null;
  const profile = getVoiceDialectProfile(voiceId ?? settings().localTtsVoice);
  if (pace === "snappy") {
    return "自然口语化，轻快干脆不拖沓，像身边的朋友利落聊天，中英自然衔接";
  }
  if (pace === "steady") {
    return "清晰从容，语速适中略缓，有自然的讲解停顿感，中英自然衔接";
  }
  if (pace === "cautious") {
    return "沉稳平和，语速放缓、重点清晰，像朋友耐心确认细节，中英自然衔接";
  }
  return profile.liveSpeechInstruct;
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
    // Collapse horizontal duplicate spaces left by stripped tags WITHOUT destroying Markdown newlines or list indentation!
    .replace(/([^\n\r])[ \t]{2,}/g, "$1 ")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { cleanText, toneInstruct };
}

export interface ParsedPointTag {
  spokenText: string;
  x: number | null;
  y: number | null;
  label: string | null;
  screenNumber: number | null;
}

/**
 * Parses `[POINT:x,y:label]` / `[POINT:x,y:label:screen2]` / `[POINT:none]`
 * so text can be spoken cleanly while coordinates fly the virtual cursor.
 */
export function parsePointTag(rawText: string): ParsedPointTag {
  const re =
    /\[POINT:(?:none|(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?::([^\]:\s][^\]:]*?))?(?::screen(\d+))?)\]/i;
  const match = re.exec(rawText);
  if (!match) {
    return {
      spokenText: rawText.replace(/\[POINT:[^\]]*$/i, "").trim(),
      x: null,
      y: null,
      label: null,
      screenNumber: null,
    };
  }
  const spokenText = `${rawText.slice(0, match.index)}${rawText.slice(match.index + match[0].length)}`
    .replace(/\[POINT:[^\]]*$/i, "")
    .replace(/([^\n\r])[ \t]{2,}/g, "$1 ")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!match[1] || !match[2]) {
    return {
      spokenText,
      x: null,
      y: null,
      label: "none",
      screenNumber: null,
    };
  }
  const x = Number(match[1]);
  const y = Number(match[2]);
  const label = match[3] ? match[3].trim() : null;
  const screenNumber = match[4] ? Number(match[4]) : null;
  return {
    spokenText,
    x: Number.isFinite(x) ? x : null,
    y: Number.isFinite(y) ? y : null,
    label,
    screenNumber: screenNumber && Number.isFinite(screenNumber) ? screenNumber : null,
  };
}

/**
 * Infers a natural, human-sounding Qwen3-TTS `instruct` cue from reply content + selected voice.
 */
export function inferContextVoiceInstruct(
  text: string,
  contextHint = "",
  voiceId?: string,
): string {
  const profile = getVoiceDialectProfile(voiceId ?? settings().localTtsVoice);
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
  return profile.liveSpeechInstruct;
}

const STRONG_MOOD_ERROR_RE =
  /(?:报错|失败|错误|没找到|找不到|权限|注意|抱歉|不好意思|无法|异常|超时|\b(?:error|failed|sorry|warning)\b)/i;
const STRONG_MOOD_QUESTION_RE = /(?:[?？]\s*$|吗[?？]|呢[?？]|要不要|哪一个|哪种)/;
const STRONG_MOOD_DONE_RE =
  /(?:搞定|好了|完成|成功|太棒|没问题|可以了|已经打开|已发|\b(?:done|all set|nice|awesome)\b|[!！]\s*$)/i;

/**
 * Returns true if a clause carries a distinct emotional shift (error/apology, question, or upbeat
 * completion) that should naturally shift Qwen3-TTS prosody even within an ongoing beat.
 */
export function hasStrongMoodShift(clause: string): boolean {
  const clean = clause.trim();
  if (!clean) return false;
  return (
    STRONG_MOOD_ERROR_RE.test(clean) ||
    STRONG_MOOD_QUESTION_RE.test(clean) ||
    STRONG_MOOD_DONE_RE.test(clean)
  );
}

/**
 * Builds a warm, natural continuation instruct when Halo smoothly pivots to a new beat right after
 * finishing an earlier short clause (preserving the speaker's character & conversational flow).
 */
export function buildContinuityVoiceInstruct(baseInstruct: string): string {
  const clean = baseInstruct.trim();
  if (!clean) {
    return "自然口语化，顺畅自然地接着往下说，轻松亲切，中英自然衔接";
  }
  if (clean.includes("接着") || clean.includes("衔接")) {
    return clean;
  }
  return `${clean}，语气温和连贯，自然顺畅地接着往下说`;
}

/**
 * Resolves the prosody instruct for a clause inside a beat:
 * - Explicit LLM `[TONE:...]` or turn-locked pace instruct always wins.
 * - Within the same beat, locks the inferred opening tone across consecutive clauses so Qwen3-TTS
 *   maintains cohesive energy & pitch (zero mid-sentence prosody whiplash), while still allowing
 *   expressive mood shifts on questions, errors, or upbeat wrap-ups.
 * - On the opening clause right after a natural self-cancellation (soft supersede), smoothly blends
 *   conversational continuity into the active speaker's natural voice tone.
 */
export function resolveBeatClauseInstruct(params: {
  clause: string;
  explicitToneInstruct?: string | null;
  turnPaceInstruct?: string | null;
  lockedBeatInstruct?: string | null;
  contextHint?: string;
  voiceId?: string;
  isPostSupersedeBridge?: boolean;
}): { instruct: string; nextLockedBeatInstruct: string } {
  const voice = params.voiceId ?? settings().localTtsVoice ?? "Vivian";
  if (params.explicitToneInstruct?.trim()) {
    const explicit = params.explicitToneInstruct.trim();
    return { instruct: explicit, nextLockedBeatInstruct: explicit };
  }
  if (params.turnPaceInstruct?.trim()) {
    const pace = params.turnPaceInstruct.trim();
    return { instruct: pace, nextLockedBeatInstruct: pace };
  }
  const inferred = inferContextVoiceInstruct(params.clause, params.contextHint ?? "", voice);
  if (params.lockedBeatInstruct && !hasStrongMoodShift(params.clause)) {
    return {
      instruct: params.lockedBeatInstruct,
      nextLockedBeatInstruct: params.lockedBeatInstruct,
    };
  }
  const resolved =
    params.isPostSupersedeBridge && !hasStrongMoodShift(params.clause)
      ? buildContinuityVoiceInstruct(inferred)
      : inferred;
  return {
    instruct: resolved,
    nextLockedBeatInstruct: inferred,
  };
}

const HANGING_STANDALONE_CONNECTOR_RE =
  /^(?:因为|如果|虽然|但是|不过|而且|并且|然后|所以|或者|另外|比如|就是|其实|总之|不仅|不但|只要|既然|接着|顺便|同时|还有|那|那么|好吧|嗯)[，、；,;：:\s]*$/;

const HANGING_TRAILING_PARTICLE_RE =
  /(?:把|给|向|往|从|对|和|与|跟|被|让|将|以及|或者|并且|而且|但是|不过|然后|因为|如果|虽然|所以|的|地|得)[，、；,;：:\s]*$/;

/**
 * Returns true if cutting at a soft pause (comma/colon) would leave an unnatural hanging fragment
 * (e.g. "如果，", "我先把，", "因为我刚才把，") that would sound cut off if naturally superseded.
 */
export function isHangingClauseFragment(piece: string): boolean {
  const clean = piece.trim();
  if (!clean) return true;
  if (HANGING_STANDALONE_CONNECTOR_RE.test(clean)) return true;
  const noPunct = clean.replace(/[，、；,;：:\s]+$/g, "").trim();
  if (!noPunct || noPunct.length < 4) return true;
  return HANGING_TRAILING_PARTICLE_RE.test(clean);
}

const PREMATURE_COMPLETION_CN_RE =
  /(?:已经(?:帮你|给你|为你|把)?[^\s，。！？!?,.;；]{0,12}(?:打开|点开|点击|切换|切到|改好|设置好|保存|发送|输入|关闭|弄好|搞定|完成|操作|处理|找到|填好|启动)[^\s，。！？!?,.;；]{0,10}了|搞定了|完成了|都弄好了|已经好了|切过去了|发过去了|保存好了|点好了)/;

const PREMATURE_COMPLETION_EN_RE =
  /\b(?:i(?:'ve| have)\s+(?:already\s+)?(?:opened|clicked|switched|changed|saved|sent|typed|closed|updated|done|completed|finished)|all\s+done|all\s+set|it(?:'s| is)\s+(?:all\s+)?done)\b/i;

/**
 * Returns true if a spoken clause claims a desktop action is ALREADY finished.
 * Used by the Action-Synced Speech Pipeline to hold back premature "already done!"
 * claims until we confirm the LLM step actually has no pending tool calls.
 */
export function isPrematureCompletionClaim(clause: string): boolean {
  const clean = clause.trim();
  if (!clean) return false;
  return PREMATURE_COMPLETION_CN_RE.test(clean) || PREMATURE_COMPLETION_EN_RE.test(clean);
}

/**
 * Incrementally consumes streamed LLM text deltas:
 *  - Extracts `[POINT:...]` tags for live cursor flight
 *  - Strips `[TONE:...]`, `[POINT:...]`, Markdown & code blocks
 *  - Emits speakable clauses early (aggressive first clause at >=6 chars on pause punctuation)
 */
export class StreamingSpeechChunker {
  private rawBuf = "";
  private spokenPending = "";
  private fenceCarry = "";
  private emittedFirst = false;
  private pointFired = false;
  private inCodeFence = false;
  private latestTone: string | null = null;
  private latestTiming: SpeechTimingMode | null = null;
  private onClause: (clause: string, toneInstruct: string | null) => void;
  private onPoint?: (point: ParsedPointTag) => void;
  private onTimingTag?: (mode: SpeechTimingMode) => void;

  constructor(opts: {
    onClause: (clause: string, toneInstruct: string | null) => void;
    onPoint?: (point: ParsedPointTag) => void;
    onTimingTag?: (mode: SpeechTimingMode) => void;
  }) {
    this.onClause = opts.onClause;
    this.onPoint = opts.onPoint;
    this.onTimingTag = opts.onTimingTag;
  }

  getTimingTag(): SpeechTimingMode | null {
    return this.latestTiming;
  }

  push(delta: string): string {
    if (!delta) return this.displayText();
    this.rawBuf += delta;

    if (!this.pointFired && this.onPoint) {
      const parsed = parsePointTag(this.rawBuf);
      if (parsed.x !== null && parsed.y !== null) {
        this.pointFired = true;
        this.onPoint(parsed);
      }
    }

    const cleaned = this.stripForSpeech(delta, false);
    if (cleaned) {
      this.spokenPending += cleaned;
      this.drainClauses(false);
    }
    return this.displayText();
  }

  flush(): string {
    const trailing = this.stripForSpeech("", true);
    if (trailing) {
      this.spokenPending += trailing;
    }
    this.drainClauses(true);
    return this.displayText();
  }

  displayText(): string {
    const noIncompleteTag = this.rawBuf.replace(/\[(?:POINT|TONE|TIMING):[^\]]*$/i, "");
    const noTiming = parseTimingTag(noIncompleteTag).cleanText;
    const noTone = parseVoiceToneTag(noTiming).cleanText;
    return parsePointTag(noTone).spokenText;
  }

  private stripForSpeech(chunk: string, isFinal: boolean): string {
    let s = this.fenceCarry + chunk;
    this.fenceCarry = "";

    // Hold trailing 1-2 backticks in case a ``` code fence is split across SSE chunks
    if (!isFinal) {
      const m = /(`{1,2})$/.exec(s);
      if (m) {
        this.fenceCarry = m[1];
        s = s.slice(0, -m[1].length);
      }
    }

    if (s.includes("```")) {
      const parts = s.split("```");
      let kept = "";
      for (let i = 0; i < parts.length; i++) {
        if (!this.inCodeFence) {
          kept += parts[i];
        }
        if (i < parts.length - 1) {
          this.inCodeFence = !this.inCodeFence;
        }
      }
      s = kept;
    } else if (this.inCodeFence) {
      return "";
    }
    return s;
  }

  private sanitizeClause(raw: string): string {
    const timingParsed = parseTimingTag(raw);
    if (timingParsed.timingMode && timingParsed.timingMode !== this.latestTiming) {
      this.latestTiming = timingParsed.timingMode;
      this.onTimingTag?.(timingParsed.timingMode);
    }
    const toneParsed = parseVoiceToneTag(timingParsed.cleanText);
    if (toneParsed.toneInstruct) {
      this.latestTone = toneParsed.toneInstruct;
    }
    return parsePointTag(toneParsed.cleanText)
      .spokenText.replace(/^\s*[-*•>#]+\s*/gm, "")
      .replace(/[*_`~]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  private drainClauses(isFinal: boolean): void {
    // Never split while an unclosed `[POINT:`, `[TONE:`, or `[TIMING:` bracket is pending unless final
    if (!isFinal) {
      const openBracket = this.spokenPending.lastIndexOf("[");
      const closeBracket = this.spokenPending.lastIndexOf("]");
      if (openBracket !== -1 && openBracket > closeBracket) {
        return;
      }
    }

    // Strip any complete `[TIMING:...]`, `[TONE:...]` and `[POINT:...]` tags BEFORE punctuation matching
    // so colons inside directives never trigger premature splits.
    const timingParsed = parseTimingTag(this.spokenPending);
    if (timingParsed.timingMode && timingParsed.timingMode !== this.latestTiming) {
      this.latestTiming = timingParsed.timingMode;
      this.onTimingTag?.(timingParsed.timingMode);
    }
    const toneParsed = parseVoiceToneTag(timingParsed.cleanText);
    if (toneParsed.toneInstruct) {
      this.latestTone = toneParsed.toneInstruct;
    }
    this.spokenPending = parsePointTag(toneParsed.cleanText).spokenText;

    while (this.spokenPending.length > 0) {
      // Natural human breath-group chunking:
      // - First clause stays ultra-snappy (>=6 chars) for ~500ms TTFA.
      // - Subsequent clauses split cleanly at natural sentence boundaries (>=10 chars) or
      //   complete soft-pause breath groups (>=10 chars when pending >=26 chars), while refusing
      //   to slice hanging connector/particle fragments ("我先把，", "如果，") so every spoken clause
      //   sounds complete and natural even when a later beat smoothly supersedes remaining clauses.
      const minStrongLen = this.emittedFirst ? 10 : 6;
      const minSoftLen = this.emittedFirst ? 10 : 6;
      const strongMatch = /[。！？!?\n]/.exec(this.spokenPending);

      const findSafeSoftCut = (text: string, minLen: number): number => {
        const re = /[，、；,;：:]/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text)) !== null) {
          const idx = m.index + 1;
          if (idx >= minLen && !isHangingClauseFragment(text.slice(0, idx))) {
            return idx;
          }
        }
        return -1;
      };

      const strongIdx =
        strongMatch && strongMatch.index + 1 >= minStrongLen ? strongMatch.index + 1 : -1;
      const safeSoft = findSafeSoftCut(this.spokenPending, minSoftLen);

      let cutIdx = -1;
      if (strongIdx > 0 && strongIdx < 26) {
        // Short complete sentence (<26 chars): keep intact for cohesive prosody!
        cutIdx = strongIdx;
      } else if (safeSoft > 0 && (!this.emittedFirst || this.spokenPending.length >= 26)) {
        // Long sentence (>=26 chars) or snappy first clause: split cleanly at the first non-hanging breath pause
        cutIdx = safeSoft;
      } else if (strongIdx > 0) {
        cutIdx = strongIdx;
      } else if (!this.emittedFirst && this.spokenPending.length >= 26) {
        const sp = this.spokenPending.lastIndexOf(" ", 26);
        if (sp >= 10) cutIdx = sp + 1;
      }

      if (cutIdx > 0) {
        const piece = this.spokenPending.slice(0, cutIdx);
        this.spokenPending = this.spokenPending.slice(cutIdx);
        const clean = this.sanitizeClause(piece);
        if (clean) {
          this.emittedFirst = true;
          this.onClause(clean, this.latestTone);
        }
        continue;
      }

      if (isFinal) {
        const rest = this.sanitizeClause(this.spokenPending);
        this.spokenPending = "";
        if (rest) {
          this.emittedFirst = true;
          this.onClause(rest, this.latestTone);
        }
      }
      break;
    }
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
  if (!isTtsReady()) {
    await refreshVoiceStatus();
  }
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
  try {
    await Native.voiceSpeak(cleanText, voice, instruct, allowSystemFallback);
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
    outcomeSpeaking.set(false);
    if (showingStandaloneSpeakLabel) {
      showingStandaloneSpeakLabel = false;
      clearCursorActivity("standalone_speak");
    }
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
  previewingVoiceId.set(null);
  outcomeSpeaking.set(false);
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
  void Native.voiceStopSpeak().catch(() => undefined);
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
