import type { LocalModelId, VoiceStatusResult } from "../../native";
import { isVoiceInteractionMode, settings, type InteractionMode } from "../../llm/providers";
import type { VoiceModelState } from "../../native";
import { DEFAULT_ASR_FAST_STATE, voiceStatus } from "./service";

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
    summary: "228 MB · 30–80 ms 出字 · 边说边转",
  },
  asr: {
    id: "asr",
    title: "多语言高精度识别",
    modelTag: "Qwen3-ASR-0.6B",
    required: false,
    badgeLabel: "可选",
    summary: "1.75 GB · 22 种方言与中英混说",
  },
  tts: {
    id: "tts",
    title: "语音播报",
    modelTag: "Qwen3-TTS-1.7B-8bit",
    required: false,
    badgeLabel: "语音模式可选",
    summary: "2.87 GB · 仅语音模式播报使用",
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
  const preferredAsrBytes =
    settings().localAsrEngine === "qwen" ? status.asr.totalBytes : asrFast.totalBytes;
  const missingAsrBytes = asrReady ? 0 : Math.max(0, preferredAsrBytes);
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
        ? "离线语音包已就绪"
        : asrFast.status === "ready"
          ? "极速识别已就绪 · SenseVoice"
          : "语音识别已就绪 · Qwen3-ASR",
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
    ? "按住说话可下载极速识别 · 228 MB"
    : !asrReady && !ttsReady
      ? "语音模式需下载识别与播报包"
      : !asrReady
        ? "语音模式还差识别包 · 228 MB"
        : "语音模式还差语音播报包";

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
