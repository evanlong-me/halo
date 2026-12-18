import { Storage, signal } from "nsh";
import type { PttHotkeyConfig } from "../native";

export type ProtocolKind = "openai" | "anthropic" | "gemini";
export type RealtimeProtocolKind = "openai-realtime" | "gemini-live" | "qwen-realtime";
export type ProviderRegion = "overseas" | "domestic" | "custom";
export type AgentMode = "control" | "realtime";
export type ModelRoleId = "realtime" | "control" | "background";
export type WebSearchPresetId = "auto" | "exa" | "tavily" | "bocha" | "searxng" | "builtin";
export type ProactiveLevel = "off" | "pull" | "ambient";
export type MouseSpeed = "fast" | "balanced" | "cinematic";
export type ThinkingLevel = "minimal" | "low" | "medium" | "high";

export interface ModelCapabilities {
  realtime: boolean;
  fullDuplex: boolean;
  vision: boolean;
  tools: boolean;
  background: boolean;
}

export interface ModelCatalogEntry {
  id: string;
  label?: string;
  note?: string;
  recommended?: boolean;
  capabilities: ModelCapabilities;
  source?: "builtin" | "fetched";
}

export interface ModelSlotSelection {
  providerId: string;
  model: string;
  thinkingLevel?: ThinkingLevel;
}

export interface ModelSlotsConfig {
  realtime: ModelSlotSelection;
  control: ModelSlotSelection;
  background: ModelSlotSelection;
}

export const DEFAULT_REALTIME_MODEL_ID = "gpt-live-1.1";
export const DEFAULT_CONTROL_MODEL_ID = "gpt-6.1-terra";
export const DEFAULT_BACKGROUND_MODEL_ID = "gpt-6-luna";

export const DEFAULT_SLOT_THINKING_LEVELS: Record<ModelRoleId, ThinkingLevel> = {
  realtime: "minimal",
  control: "low",
  background: "medium",
};

export const REALTIME_VOICE_OPTIONS: Array<{ id: string; label: string; note: string }> = [
  { id: "coral", label: "Coral", note: "温暖自然 · 默认" },
  { id: "marin", label: "Marin", note: "清晰松弛 · 女声" },
  { id: "cedar", label: "Cedar", note: "沉稳温和 · 男声" },
  { id: "alloy", label: "Alloy", note: "中性平衡" },
  { id: "ash", label: "Ash", note: "干脆利落" },
  { id: "ballad", label: "Ballad", note: "柔和故事感" },
  { id: "echo", label: "Echo", note: "清朗男声" },
  { id: "sage", label: "Sage", note: "知性舒缓" },
  { id: "shimmer", label: "Shimmer", note: "轻快明朗" },
  { id: "verse", label: "Verse", note: "富有表现力" },
];

export const THINKING_LEVEL_OPTIONS: Array<{ value: ThinkingLevel; label: string }> = [
  { value: "minimal", label: "最低" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

export function normalizeThinkingLevel(raw: unknown): ThinkingLevel {
  if (raw === "low" || raw === "medium" || raw === "high" || raw === "minimal") {
    return raw;
  }
  return "minimal";
}

// CGEventFlags constants for preset combos
const CG_FLAG_SHIFT = 0x0002_0000;
const CG_FLAG_CTRL = 0x0004_0000;
const CG_FLAG_ALT = 0x0008_0000;

export function formatHotkeySymbol(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const sideMap: Array<[RegExp, string]> = [
    [/^(右侧|右|right)\s*(option|alt|⌥)$/i, "右 ⌥"],
    [/^(左侧|左|left)\s*(option|alt|⌥)$/i, "左 ⌥"],
    [/^(右侧|右|right)\s*(command|cmd|meta|super|⌘)$/i, "右 ⌘"],
    [/^(左侧|左|left)\s*(command|cmd|meta|super|⌘)$/i, "左 ⌘"],
    [/^(右侧|右|right)\s*(shift|⇧)$/i, "右 ⇧"],
    [/^(左侧|左|left)\s*(shift|⇧)$/i, "左 ⇧"],
    [/^(右侧|右|right)\s*(control|ctrl|⌃)$/i, "右 ⌃"],
    [/^(左侧|左|left)\s*(control|ctrl|⌃)$/i, "左 ⌃"],
  ];
  for (const [re, sym] of sideMap) {
    if (re.test(trimmed)) return sym;
  }

  const mapToken = (tok: string): string => {
    const clean = tok.trim();
    const low = clean.toLowerCase();
    if (low === "ctrl" || low === "control" || low === "⌃") return "⌃";
    if (low === "opt" || low === "option" || low === "alt" || low === "⌥") return "⌥";
    if (low === "shift" || low === "⇧") return "⇧";
    if (low === "cmd" || low === "command" || low === "meta" || low === "super" || low === "⌘") {
      return "⌘";
    }
    if (low === "fn" || low === "globe") return "fn";
    if (low === "space" || low === "spacebar") return "Space";
    if (low === "esc" || low === "escape") return "⎋";
    if (low === "return" || low === "enter") return "↵";
    if (low === "tab") return "⇥";
    if (low === "backspace" || low === "delete") return "⌫";
    if (low === "up" || low === "arrowup") return "↑";
    if (low === "down" || low === "arrowdown") return "↓";
    if (low === "left" || low === "arrowleft") return "←";
    if (low === "right" || low === "arrowright") return "→";
    return clean;
  };

  return trimmed
    .split(/\s*\+\s*/)
    .filter(Boolean)
    .map(mapToken)
    .join(" ");
}

export const DEFAULT_PTT_HOTKEY: PttHotkeyConfig = {
  mode: "single_modifier",
  keyCode: 61, // Right Option
  modifiers: 0,
  label: "右 ⌥",
};

export const DEFAULT_LIVE_TOGGLE_HOTKEY: PttHotkeyConfig = {
  mode: "key_combo",
  keyCode: 49, // Space
  modifiers: CG_FLAG_ALT,
  label: "⌥ Space",
};

export const PTT_HOTKEY_PRESETS: PttHotkeyConfig[] = [
  DEFAULT_PTT_HOTKEY,
  { mode: "single_modifier", keyCode: 63, modifiers: 0, label: "fn" },
  { mode: "modifier_combo", keyCode: -1, modifiers: CG_FLAG_CTRL | CG_FLAG_ALT, label: "⌃ ⌥" },
  { mode: "key_combo", keyCode: 96, modifiers: 0, label: "F5" },
];

export const LIVE_TOGGLE_HOTKEY_PRESETS: PttHotkeyConfig[] = [
  DEFAULT_LIVE_TOGGLE_HOTKEY,
  { mode: "key_combo", keyCode: 97, modifiers: 0, label: "F6" },
  { mode: "single_modifier", keyCode: 54, modifiers: 0, label: "右 ⌘" },
  {
    mode: "key_combo",
    keyCode: 49,
    modifiers: CG_FLAG_CTRL | CG_FLAG_SHIFT,
    label: "⌃ ⇧ Space",
  },
];

export function isSameHotkey(a: PttHotkeyConfig, b: PttHotkeyConfig): boolean {
  return a.mode === b.mode && a.keyCode === b.keyCode && a.modifiers === b.modifiers;
}

export interface ProviderPreset {
  id: string;
  name: string;
  shortName: string;
  region: ProviderRegion;
  protocol: ProtocolKind;
  defaultBaseUrl: string;
  defaultModel: string;
  defaultBackgroundModel?: string;
  models: string[];
  catalogModels: ModelCatalogEntry[];
  supportsVision: boolean;
  keyHint: string;
  realtimeProtocol?: RealtimeProtocolKind;
  defaultRealtimeModel?: string;
  realtimeModels?: string[];
  realtimeWsUrl?: string;
}

export const TEXT_ONLY_MODELS = new Set([
  "deepseek-v4-pro",
  "deepseek-chat",
  "qwen-turbo",
  "glm-4.6",
  "glm-4-flash",
  "kimi-k2-turbo-preview",
  "doubao-1-5-lite",
  "MiniMax-Text-01",
]);

export function isVisionModel(model: string): boolean {
  const clean = model.trim();
  if (!clean) return true;
  return !TEXT_ONLY_MODELS.has(clean);
}

export const PROVIDERS: ProviderPreset[] = [
  {
    id: "openai",
    name: "OpenAI",
    shortName: "OpenAI",
    region: "overseas",
    protocol: "openai",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: DEFAULT_CONTROL_MODEL_ID,
    defaultBackgroundModel: DEFAULT_BACKGROUND_MODEL_ID,
    models: [
      DEFAULT_CONTROL_MODEL_ID,
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      DEFAULT_BACKGROUND_MODEL_ID,
      "gpt-4.1-mini",
    ],
    catalogModels: [
      {
        id: "gpt-live-1.1",
        note: "OpenAI 真全双工 · 默认推荐",
        recommended: true,
        capabilities: { realtime: true, fullDuplex: true, vision: false, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "gpt-live-1",
        note: "OpenAI 全双工语音",
        capabilities: { realtime: true, fullDuplex: true, vision: false, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "gpt-realtime-2.1",
        note: "半双工实时接口",
        capabilities: { realtime: true, fullDuplex: false, vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "gpt-realtime-2.1-mini",
        note: "半双工轻量实时接口",
        capabilities: { realtime: true, fullDuplex: false, vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "gpt-6.1-terra",
        note: "Skydive 同源 · 超高速桌面操控",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gpt-6.3-astra",
        note: "旗舰推理 · 复杂多步任务",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gpt-6.2-sol",
        note: "均衡主力 · 速度与精度兼顾",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gpt-6-luna",
        note: "高速轻量 · 后台记忆默认",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gpt-4.1-mini",
        note: "经典轻量",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "sk-...",
    realtimeProtocol: "openai-realtime",
    defaultRealtimeModel: DEFAULT_REALTIME_MODEL_ID,
    realtimeModels: ["gpt-live-1.1", "gpt-live-1"],
    realtimeWsUrl: "wss://api.openai.com/v1/live/sessions",
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    shortName: "Claude",
    region: "overseas",
    protocol: "anthropic",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-5-5",
    defaultBackgroundModel: "claude-haiku-5-5",
    models: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2", "claude-haiku-5-5"],
    catalogModels: [
      {
        id: "claude-sonnet-5-5",
        note: "速度与桌面操控精度均衡",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "claude-opus-5-5",
        note: "旗舰深度推理",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "claude-fable-5-2",
        note: "长程多步任务专精",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "claude-haiku-5-5",
        note: "超低延迟轻量后台",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "sk-ant-...",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    shortName: "Gemini",
    region: "overseas",
    protocol: "gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-4-hydrogen",
    defaultBackgroundModel: "gemini-3.8-flash",
    models: [
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-3.8-flash",
      "gemini-2.5-flash-lite",
    ],
    catalogModels: [
      {
        id: "gemini-live-duplex-1",
        note: "原生音视频真全双工",
        recommended: true,
        capabilities: { realtime: true, fullDuplex: true, vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "gemini-live-1",
        note: "半双工实时语音",
        capabilities: { realtime: true, fullDuplex: false, vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "gemini-4-hydrogen",
        note: "日常桌面操控主力",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gemini-4-neon",
        note: "高速高精度分析与代码",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gemini-4-carbon",
        note: "旗舰深度推理",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gemini-3.8-flash",
        note: "高速轻量 · 后台推荐",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gemini-2.5-flash-lite",
        note: "极速低成本文本整理",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "AIza...",
    realtimeProtocol: "gemini-live",
    defaultRealtimeModel: "gemini-live-duplex-1",
    realtimeModels: ["gemini-live-duplex-1", "gemini-live-1"],
    realtimeWsUrl:
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
  },
  {
    id: "qwen",
    name: "通义千问 (Qwen)",
    shortName: "千问",
    region: "domestic",
    protocol: "openai",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen3.6-plus",
    defaultBackgroundModel: "qwen-turbo",
    models: ["qwen3.6-plus", "qwen3.7-max", "qwen3-vl-max", "qwen-turbo"],
    catalogModels: [
      {
        id: "qwen3.8-omni-flash-realtime",
        note: "千问全模态真全双工",
        recommended: true,
        capabilities: { realtime: true, fullDuplex: true, vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "qwen3.5-omni-flash-realtime",
        note: "早期半双工全模态",
        capabilities: { realtime: true, fullDuplex: false, vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "qwen3.6-plus",
        note: "多模态均衡操控",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "qwen3.7-max",
        note: "旗舰多模态推理",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "qwen3-vl-max",
        note: "视觉定位专精",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "qwen-turbo",
        note: "纯文本轻量 · 后台推荐",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: false, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "sk-...",
    realtimeProtocol: "qwen-realtime",
    defaultRealtimeModel: "qwen3.8-omni-flash-realtime",
    realtimeModels: ["qwen3.8-omni-flash-realtime", "qwen3.5-omni-flash-realtime"],
    realtimeWsUrl: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    shortName: "DeepSeek",
    region: "domestic",
    protocol: "openai",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-v4",
    defaultBackgroundModel: "deepseek-chat",
    models: ["deepseek-v4", "deepseek-v4-pro", "deepseek-chat"],
    catalogModels: [
      {
        id: "deepseek-v4",
        note: "原生多模态推理",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "deepseek-v4-pro",
        note: "纯文本高阶推理",
        capabilities: { realtime: false, fullDuplex: false, vision: false, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "deepseek-chat",
        note: "高性价比轻量 · 后台推荐",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: false, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "sk-...",
  },
  {
    id: "zhipu",
    name: "智谱 GLM",
    shortName: "智谱 GLM",
    region: "domestic",
    protocol: "openai",
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4.6v",
    defaultBackgroundModel: "glm-4-flash",
    models: ["glm-4.6v", "glm-4.6", "glm-4-flash"],
    catalogModels: [
      {
        id: "glm-4.6v",
        note: "视觉理解与桌面操控",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "glm-4.6",
        note: "纯文本通用推理",
        capabilities: { realtime: false, fullDuplex: false, vision: false, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "glm-4-flash",
        note: "免费高速 · 后台推荐",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: false, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "id.secret",
  },
  {
    id: "kimi",
    name: "Kimi (Moonshot)",
    shortName: "Kimi",
    region: "domestic",
    protocol: "openai",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "kimi-k2.5",
    defaultBackgroundModel: "kimi-k2-turbo-preview",
    models: ["kimi-k2.5", "kimi-k2-turbo-preview"],
    catalogModels: [
      {
        id: "kimi-k2.5",
        note: "长上下文多模态 Agent",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "kimi-k2-turbo-preview",
        note: "纯文本高速 · 后台推荐",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: false, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "sk-...",
  },
  {
    id: "doubao",
    name: "豆包 (火山引擎 Ark)",
    shortName: "豆包",
    region: "domestic",
    protocol: "openai",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "doubao-1-5-ui-tars",
    defaultBackgroundModel: "doubao-1-5-lite",
    models: ["doubao-1-5-ui-tars", "doubao-1-5-vision-pro", "doubao-1-5-lite"],
    catalogModels: [
      {
        id: "doubao-1-5-ui-tars",
        note: "GUI 桌面定位专精",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "doubao-1-5-vision-pro",
        note: "通用多模态视觉",
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "doubao-1-5-lite",
        note: "纯文本轻量 · 后台推荐",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: false, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "Ark API Key",
  },
  {
    id: "minimax",
    name: "MiniMax",
    shortName: "MiniMax",
    region: "domestic",
    protocol: "openai",
    defaultBaseUrl: "https://api.minimaxi.com/v1",
    defaultModel: "MiniMax-M2.5",
    defaultBackgroundModel: "MiniMax-Text-01",
    models: ["MiniMax-M2.5", "MiniMax-Text-01"],
    catalogModels: [
      {
        id: "MiniMax-M2.5",
        note: "多模态 Agent 旗舰",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "MiniMax-Text-01",
        note: "纯文本长上下文 · 后台推荐",
        recommended: true,
        capabilities: { realtime: false, fullDuplex: false, vision: false, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "eyJ...",
  },
  {
    id: "custom",
    name: "自定义 OpenAI 兼容",
    shortName: "自定义",
    region: "custom",
    protocol: "openai",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "",
    models: [],
    catalogModels: [],
    supportsVision: true,
    keyHint: "可选 / 本地模型留空或填 ollama",
    realtimeProtocol: "openai-realtime",
    defaultRealtimeModel: "",
    realtimeModels: [],
  },
];

export interface ProviderCredentials {
  apiKey: string;
  model: string;
  backgroundModel: string;
  realtimeModel: string;
  baseUrl: string;
  visionEnabled: boolean;
  thinkingLevel: ThinkingLevel;
}

export interface HaloSettings {
  activeProviderId: string;
  providers: Record<string, ProviderCredentials>;
  modelSlots: ModelSlotsConfig;
  realtimeVoice: string;
  mode: AgentMode;
  pttEnabled: boolean;
  pttHotkey: PttHotkeyConfig;
  liveToggleEnabled: boolean;
  liveToggleHotkey: PttHotkeyConfig;
  maxSteps: number;
  mouseSpeed: MouseSpeed;
  keyboardUseActiveIme: boolean;
  mouseTakeoverGuard: boolean;
  mouseTakeoverOptInMigrated?: boolean;
  hybridRealtimeControl: boolean;
  soundEffectsEnabled: boolean;
  webSearchPreset: WebSearchPresetId;
  webSearchApiKey: string;
  webSearchEndpoint: string;
  memoryEnabled: boolean;
  memoryAutoExtract: boolean;
  knowledgeEnabled: boolean;
  knowledgeExternalDirs: string[];
  proactiveLevel: ProactiveLevel;
  autoEvolutionEnabled: boolean;
  skillsEnabled: boolean;
  disabledSkillIds: string[];
  extraSkillDirs: string[];
  mcpEnabled: boolean;
  autoUpdateEnabled: boolean;
}

const STORAGE_KEY = "halo.settings.v1";

const LEGACY_REALTIME_MODEL_MIGRATIONS: Record<string, string> = {
  "gpt-realtime-2.1": "gpt-live-1.1",
  "gpt-realtime-2.1-mini": "gpt-live-1.1",
  "gpt-realtime": "gpt-live-1.1",
  "gemini-4-live": "gemini-live-duplex-1",
  "gemini-3.8-live": "gemini-live-duplex-1",
  "gemini-live-1": "gemini-live-duplex-1",
  "qwen3.5-omni-flash-realtime": "qwen3.8-omni-flash-realtime",
};

export const fetchedProviderModels = signal<Record<string, ModelCatalogEntry[]>>({});

export function setFetchedProviderModels(providerId: string, models: ModelCatalogEntry[]): void {
  fetchedProviderModels.update((prev) => ({
    ...prev,
    [providerId]: models,
  }));
}

export function inferModelCapabilities(
  providerId: string,
  modelId: string,
  supportedMethods?: string[],
): ModelCatalogEntry {
  const clean = modelId.trim();
  const low = clean.toLowerCase();
  const methods = (supportedMethods ?? []).map((m) => m.toLowerCase());

  const isGeminiDuplex = low.includes("duplex");
  const isGeminiBidi =
    methods.includes("bidigeneratecontent") ||
    low.includes("live") ||
    isGeminiDuplex;
  const isOpenAiLive = low.startsWith("gpt-live");
  const isOpenAiHalfDuplex = !isOpenAiLive && low.includes("realtime");
  const isQwenFullDuplex = /qwen(3\.8|4).*omni.*realtime/i.test(clean);
  const isQwenHalfDuplex = !isQwenFullDuplex && low.includes("omni") && low.includes("realtime");

  const isRealtime =
    isOpenAiLive ||
    isOpenAiHalfDuplex ||
    isGeminiBidi ||
    isQwenFullDuplex ||
    isQwenHalfDuplex ||
    (providerId === "custom" && (low.includes("live") || low.includes("duplex") || low.includes("realtime")));

  const isFullDuplex =
    isOpenAiLive ||
    isGeminiDuplex ||
    isQwenFullDuplex ||
    (providerId === "custom" && (low.includes("live") || low.includes("duplex") || low.includes("realtime")));

  const isTextOnly =
    TEXT_ONLY_MODELS.has(clean) ||
    low.includes("deepseek-chat") ||
    low.includes("deepseek-reasoner") ||
    low.includes("text-01") ||
    low.includes("qwen-turbo") ||
    low.includes("glm-4-flash") ||
    (providerId === "zhipu" && low === "glm-4.6") ||
    low.includes("-lite");

  const isVision = isRealtime || !isTextOnly;
  const isBackground =
    !isRealtime &&
    (low.includes("mini") ||
      low.includes("flash") ||
      low.includes("lite") ||
      low.includes("haiku") ||
      low.includes("luna") ||
      low.includes("turbo") ||
      low.includes("chat") ||
      low.includes("hydrogen") ||
      low.includes("terra") ||
      low.includes("sol") ||
      low.includes("sonnet") ||
      !low.includes("vl-max"));

  return {
    id: clean,
    capabilities: {
      realtime: isRealtime,
      fullDuplex: isFullDuplex,
      vision: isVision,
      tools: true,
      background: isBackground,
    },
    source: "fetched",
  };
}

export function getMergedCatalogForProvider(providerId: string): ModelCatalogEntry[] {
  const preset = PROVIDERS.find((p) => p.id === providerId);
  const builtin = preset?.catalogModels ?? [];
  const fetched = fetchedProviderModels()[providerId] ?? [];
  if (fetched.length === 0) return builtin;

  const seen = new Set(builtin.map((m) => m.id.toLowerCase()));
  const extra = fetched.filter((m) => !seen.has(m.id.toLowerCase()));
  return [...builtin, ...extra];
}

export function evaluateProviderForRole(
  preset: ProviderPreset,
  role: ModelRoleId,
): { supported: boolean; reason?: string } {
  if (role === "realtime") {
    return preset.realtimeProtocol
      ? { supported: true }
      : { supported: false, reason: "不支持全双工" };
  }
  return { supported: true };
}

export function evaluateModelForRole(
  preset: ProviderPreset,
  entry: ModelCatalogEntry,
  role: ModelRoleId,
): { supported: boolean; reason?: string } {
  if (role === "realtime") {
    if (!preset.realtimeProtocol) {
      return { supported: false, reason: "不支持全双工" };
    }
    if (!entry.capabilities.fullDuplex) {
      return { supported: false, reason: "非全双工" };
    }
    return { supported: true };
  }

  if (role === "control") {
    if (entry.capabilities.realtime) {
      return { supported: false, reason: "仅实时语音" };
    }
    if (!entry.capabilities.vision) {
      return { supported: false, reason: "无视觉能力" };
    }
    if (!entry.capabilities.tools) {
      return { supported: false, reason: "不支持工具调用" };
    }
    return { supported: true };
  }

  // background
  if (entry.capabilities.realtime) {
    return { supported: false, reason: "仅实时语音" };
  }
  if (!entry.capabilities.background) {
    return { supported: false, reason: "不适合后台任务" };
  }
  return { supported: true };
}

function buildDefaultModelSlots(): ModelSlotsConfig {
  return {
    realtime: {
      providerId: "openai",
      model: DEFAULT_REALTIME_MODEL_ID,
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.realtime,
    },
    control: {
      providerId: "openai",
      model: DEFAULT_CONTROL_MODEL_ID,
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.control,
    },
    background: {
      providerId: "openai",
      model: DEFAULT_BACKGROUND_MODEL_ID,
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.background,
    },
  };
}

function buildDefaultSettings(): HaloSettings {
  const providers: Record<string, ProviderCredentials> = {};
  for (const p of PROVIDERS) {
    providers[p.id] = {
      apiKey: "",
      model: p.defaultModel,
      backgroundModel: p.defaultBackgroundModel ?? "",
      realtimeModel: p.defaultRealtimeModel ?? "",
      baseUrl: p.defaultBaseUrl,
      visionEnabled: p.supportsVision,
      thinkingLevel: "minimal",
    };
  }
  return {
    activeProviderId: "openai",
    providers,
    modelSlots: buildDefaultModelSlots(),
    realtimeVoice: "coral",
    mode: "control",
    pttEnabled: true,
    pttHotkey: { ...DEFAULT_PTT_HOTKEY },
    liveToggleEnabled: true,
    liveToggleHotkey: { ...DEFAULT_LIVE_TOGGLE_HOTKEY },
    maxSteps: 20,
    mouseSpeed: "fast",
    keyboardUseActiveIme: true,
    mouseTakeoverGuard: false,
    mouseTakeoverOptInMigrated: true,
    hybridRealtimeControl: true,
    soundEffectsEnabled: true,
    webSearchPreset: "auto",
    webSearchApiKey: "",
    webSearchEndpoint: "",
    memoryEnabled: true,
    memoryAutoExtract: true,
    knowledgeEnabled: true,
    knowledgeExternalDirs: [],
    proactiveLevel: "ambient",
    autoEvolutionEnabled: true,
    skillsEnabled: true,
    disabledSkillIds: [],
    extraSkillDirs: [],
    mcpEnabled: true,
    autoUpdateEnabled: true,
  };
}

export const settings = signal<HaloSettings>(buildDefaultSettings());
export const settingsLoaded = signal(false);

function sanitizeSlot(
  raw: Partial<ModelSlotSelection> | undefined,
  fallback: ModelSlotSelection,
  role: ModelRoleId,
): ModelSlotSelection {
  const providerId =
    raw?.providerId && PROVIDERS.some((p) => p.id === raw.providerId)
      ? raw.providerId
      : fallback.providerId;
  const preset = PROVIDERS.find((p) => p.id === providerId) ?? PROVIDERS[0];
  if (role === "realtime" && !preset.realtimeProtocol) {
    return fallback;
  }
  const rawModel = typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : fallback.model;
  const model =
    role === "realtime"
      ? (LEGACY_REALTIME_MODEL_MIGRATIONS[rawModel] ?? rawModel)
      : rawModel;
  const thinkingLevel = raw?.thinkingLevel
    ? normalizeThinkingLevel(raw.thinkingLevel)
    : (fallback.thinkingLevel ?? DEFAULT_SLOT_THINKING_LEVELS[role]);
  return { providerId: preset.id, model, thinkingLevel };
}

function migrateLegacyModelSlots(
  activeId: string,
  providers: Record<string, ProviderCredentials>,
): ModelSlotsConfig {
  const defaults = buildDefaultModelSlots();
  const activePreset = PROVIDERS.find((p) => p.id === activeId);
  const activeCreds = providers[activeId];
  const hasActiveAuth = Boolean(activeCreds?.apiKey.trim()) || activeId === "custom";

  let control = defaults.control;
  if (activePreset && hasActiveAuth && activeCreds?.model.trim()) {
    control = { providerId: activeId, model: activeCreds.model.trim() };
  }

  let realtime = defaults.realtime;
  if (activePreset?.realtimeProtocol && hasActiveAuth) {
    const rtModel =
      activeCreds?.realtimeModel.trim() ||
      activePreset.defaultRealtimeModel ||
      DEFAULT_REALTIME_MODEL_ID;
    realtime = { providerId: activeId, model: rtModel };
  } else {
    const rtCandidate = PROVIDERS.find(
      (p) => p.realtimeProtocol && providers[p.id]?.apiKey.trim(),
    );
    if (rtCandidate) {
      const c = providers[rtCandidate.id];
      realtime = {
        providerId: rtCandidate.id,
        model: c.realtimeModel.trim() || rtCandidate.defaultRealtimeModel || DEFAULT_REALTIME_MODEL_ID,
      };
    }
  }

  let background = defaults.background;
  if (activePreset && hasActiveAuth) {
    const bgModel =
      activeCreds?.backgroundModel.trim() ||
      activePreset.defaultBackgroundModel ||
      activeCreds?.model.trim() ||
      DEFAULT_BACKGROUND_MODEL_ID;
    background = { providerId: activeId, model: bgModel };
  }

  return { realtime, control, background };
}

export async function loadSettings(): Promise<void> {
  try {
    const raw = await Storage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<HaloSettings>;
      const defaults = buildDefaultSettings();
      const mergedProviders = { ...defaults.providers };
      if (parsed.providers) {
        for (const [id, creds] of Object.entries(parsed.providers)) {
          if (mergedProviders[id]) {
            const preset = PROVIDERS.find((p) => p.id === id);
            const migratedRealtime =
              id === "gemini"
                ? (LEGACY_REALTIME_MODEL_MIGRATIONS[creds.realtimeModel] ??
                  (creds.realtimeModel || preset?.defaultRealtimeModel || "gemini-live-duplex-1"))
                : creds.realtimeModel || preset?.defaultRealtimeModel || "";
            const migratedUrl =
              id === "minimax" && creds.baseUrl === "https://api.minimax.chat/v1"
                ? "https://api.minimaxi.com/v1"
                : creds.baseUrl || preset?.defaultBaseUrl || "";
            const migratedModel =
              typeof creds.model === "string" && creds.model.trim()
                ? creds.model.trim()
                : preset?.defaultModel ?? "";
            const migratedBg =
              typeof creds.backgroundModel === "string" && creds.backgroundModel.trim()
                ? creds.backgroundModel.trim()
                : preset?.defaultBackgroundModel ?? "";
            mergedProviders[id] = {
              ...mergedProviders[id],
              ...creds,
              model: migratedModel,
              backgroundModel: migratedBg,
              realtimeModel: migratedRealtime,
              baseUrl: migratedUrl,
              visionEnabled: isVisionModel(migratedModel),
              thinkingLevel: normalizeThinkingLevel(creds.thinkingLevel),
            };
          }
        }
      }

      const activeProviderId =
        parsed.activeProviderId && mergedProviders[parsed.activeProviderId]
          ? parsed.activeProviderId
          : defaults.activeProviderId;

      const modelSlots: ModelSlotsConfig = parsed.modelSlots
        ? {
            realtime: sanitizeSlot(parsed.modelSlots.realtime, defaults.modelSlots.realtime, "realtime"),
            control: sanitizeSlot(parsed.modelSlots.control, defaults.modelSlots.control, "control"),
            background: sanitizeSlot(
              parsed.modelSlots.background,
              defaults.modelSlots.background,
              "background",
            ),
          }
        : migrateLegacyModelSlots(activeProviderId, mergedProviders);

      const validVoice =
        typeof parsed.realtimeVoice === "string" &&
        REALTIME_VOICE_OPTIONS.some((v) => v.id === parsed.realtimeVoice)
          ? parsed.realtimeVoice
          : defaults.realtimeVoice;

      settings.set({
        activeProviderId,
        providers: mergedProviders,
        modelSlots,
        realtimeVoice: validVoice,
        mode: parsed.mode === "realtime" ? "realtime" : "control",
        pttEnabled:
          typeof parsed.pttEnabled === "boolean" ? parsed.pttEnabled : defaults.pttEnabled,
        pttHotkey:
          parsed.pttHotkey &&
          typeof parsed.pttHotkey.label === "string" &&
          typeof parsed.pttHotkey.keyCode === "number"
            ? {
                mode:
                  parsed.pttHotkey.mode === "modifier_combo"
                    ? "modifier_combo"
                    : parsed.pttHotkey.mode === "key_combo"
                      ? "key_combo"
                      : "single_modifier",
                keyCode: parsed.pttHotkey.keyCode,
                modifiers: Number(parsed.pttHotkey.modifiers ?? 0),
                label: formatHotkeySymbol(parsed.pttHotkey.label) || DEFAULT_PTT_HOTKEY.label,
              }
            : { ...DEFAULT_PTT_HOTKEY },
        liveToggleEnabled:
          typeof parsed.liveToggleEnabled === "boolean"
            ? parsed.liveToggleEnabled
            : defaults.liveToggleEnabled,
        liveToggleHotkey:
          parsed.liveToggleHotkey &&
          typeof parsed.liveToggleHotkey.label === "string" &&
          typeof parsed.liveToggleHotkey.keyCode === "number"
            ? {
                mode:
                  parsed.liveToggleHotkey.mode === "modifier_combo"
                    ? "modifier_combo"
                    : parsed.liveToggleHotkey.mode === "key_combo"
                      ? "key_combo"
                      : "single_modifier",
                keyCode: parsed.liveToggleHotkey.keyCode,
                modifiers: Number(parsed.liveToggleHotkey.modifiers ?? 0),
                label:
                  formatHotkeySymbol(parsed.liveToggleHotkey.label) ||
                  DEFAULT_LIVE_TOGGLE_HOTKEY.label,
              }
            : { ...DEFAULT_LIVE_TOGGLE_HOTKEY },
        maxSteps:
          typeof parsed.maxSteps === "number" && parsed.maxSteps >= 3 && parsed.maxSteps <= 60
            ? parsed.maxSteps
            : defaults.maxSteps,
        mouseSpeed: "fast",
        keyboardUseActiveIme: true,
        mouseTakeoverGuard:
          parsed.mouseTakeoverOptInMigrated === true && typeof parsed.mouseTakeoverGuard === "boolean"
            ? parsed.mouseTakeoverGuard
            : false,
        mouseTakeoverOptInMigrated: true,
        hybridRealtimeControl: true,
        soundEffectsEnabled:
          typeof parsed.soundEffectsEnabled === "boolean"
            ? parsed.soundEffectsEnabled
            : defaults.soundEffectsEnabled,
        webSearchPreset:
          parsed.webSearchPreset === "exa" ||
          parsed.webSearchPreset === "tavily" ||
          parsed.webSearchPreset === "bocha" ||
          parsed.webSearchPreset === "searxng" ||
          parsed.webSearchPreset === "builtin"
            ? parsed.webSearchPreset
            : "auto",
        webSearchApiKey:
          typeof parsed.webSearchApiKey === "string" ? parsed.webSearchApiKey : "",
        webSearchEndpoint:
          typeof parsed.webSearchEndpoint === "string" ? parsed.webSearchEndpoint : "",
        memoryEnabled:
          typeof parsed.memoryEnabled === "boolean"
            ? parsed.memoryEnabled
            : defaults.memoryEnabled,
        memoryAutoExtract:
          typeof parsed.memoryAutoExtract === "boolean"
            ? parsed.memoryAutoExtract
            : defaults.memoryAutoExtract,
        knowledgeEnabled:
          typeof parsed.knowledgeEnabled === "boolean"
            ? parsed.knowledgeEnabled
            : defaults.knowledgeEnabled,
        knowledgeExternalDirs: Array.isArray(parsed.knowledgeExternalDirs)
          ? parsed.knowledgeExternalDirs.filter((x): x is string => typeof x === "string")
          : [],
        proactiveLevel:
          parsed.proactiveLevel === "off" ||
          parsed.proactiveLevel === "pull" ||
          parsed.proactiveLevel === "ambient"
            ? parsed.proactiveLevel
            : defaults.proactiveLevel,
        autoEvolutionEnabled:
          typeof parsed.autoEvolutionEnabled === "boolean"
            ? parsed.autoEvolutionEnabled
            : defaults.autoEvolutionEnabled,
        skillsEnabled:
          typeof parsed.skillsEnabled === "boolean"
            ? parsed.skillsEnabled
            : defaults.skillsEnabled,
        disabledSkillIds: Array.isArray(parsed.disabledSkillIds)
          ? parsed.disabledSkillIds.filter((x): x is string => typeof x === "string")
          : [],
        extraSkillDirs: Array.isArray(parsed.extraSkillDirs)
          ? parsed.extraSkillDirs.filter((x): x is string => typeof x === "string")
          : [],
        mcpEnabled:
          typeof parsed.mcpEnabled === "boolean" ? parsed.mcpEnabled : defaults.mcpEnabled,
        autoUpdateEnabled:
          typeof parsed.autoUpdateEnabled === "boolean"
            ? parsed.autoUpdateEnabled
            : defaults.autoUpdateEnabled,
      });
    }
  } catch (err) {
    console.warn("Failed to load settings:", err);
  } finally {
    settingsLoaded.set(true);
  }
}

let settingsPersistChain: Promise<void> = Promise.resolve();

export function saveSettings(next: HaloSettings): Promise<void> {
  settings.set(next);
  const serialized = JSON.stringify(next);
  settingsPersistChain = settingsPersistChain
    .then(async () => {
      await Storage.setItem(STORAGE_KEY, serialized);
    })
    .catch((err) => {
      console.warn("Failed to save settings:", err);
    });
  return settingsPersistChain;
}

export function getProviderCreds(providerId: string): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
} {
  const s = settings();
  const preset = PROVIDERS.find((p) => p.id === providerId) ?? PROVIDERS[0];
  const creds = s.providers[preset.id] ?? {
    apiKey: "",
    model: preset.defaultModel,
    backgroundModel: preset.defaultBackgroundModel ?? "",
    realtimeModel: preset.defaultRealtimeModel ?? "",
    baseUrl: preset.defaultBaseUrl,
    visionEnabled: preset.supportsVision,
    thinkingLevel: "minimal",
  };
  return { preset, creds };
}

export function getActiveProvider(): { preset: ProviderPreset; creds: ProviderCredentials } {
  return getProviderCreds(settings().activeProviderId);
}

export function getProviderForRole(role: ModelRoleId): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  thinkingLevel: ThinkingLevel;
} {
  const s = settings();
  const slot = s.modelSlots?.[role];
  const fallbackPreset = PROVIDERS[0];
  const targetProviderId = slot?.providerId || s.activeProviderId || fallbackPreset.id;
  const { preset, creds } = getProviderCreds(targetProviderId);
  const slotThinkingLevel = normalizeThinkingLevel(
    slot?.thinkingLevel ?? DEFAULT_SLOT_THINKING_LEVELS[role],
  );

  if (role === "realtime") {
    const model = (slot?.model || creds.realtimeModel || preset.defaultRealtimeModel || "").trim();
    return {
      preset,
      creds: { ...creds, realtimeModel: model, thinkingLevel: slotThinkingLevel },
      model,
      thinkingLevel: slotThinkingLevel,
    };
  }
  if (role === "background") {
    const model = (
      slot?.model ||
      creds.backgroundModel ||
      preset.defaultBackgroundModel ||
      creds.model ||
      preset.defaultModel
    ).trim();
    return {
      preset,
      creds: {
        ...creds,
        model,
        visionEnabled: false,
        thinkingLevel: slotThinkingLevel,
      },
      model,
      thinkingLevel: slotThinkingLevel,
    };
  }

  const model = (slot?.model || creds.model || preset.defaultModel).trim();
  return {
    preset,
    creds: {
      ...creds,
      model,
      visionEnabled: isVisionModel(model),
      thinkingLevel: slotThinkingLevel,
    },
    model,
    thinkingLevel: slotThinkingLevel,
  };
}

export function getRealtimeProvider(): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  thinkingLevel: ThinkingLevel;
} {
  return getProviderForRole("realtime");
}

export function getControlProvider(): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  thinkingLevel: ThinkingLevel;
} {
  return getProviderForRole("control");
}

/**
 * Resolves the Specialist Control Model for Realtime `delegate_desktop_task` handoffs.
 * Uses the configured Control slot when authenticated; if the user only configured the
 * Realtime provider's API key (e.g. Gemini-only or Qwen-only setup), automatically falls
 * back to that provider's default visual Control model so desktop control never silently disables.
 */
export function getEffectiveControlProviderForRealtime(): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  thinkingLevel: ThinkingLevel;
} {
  const control = getControlProvider();
  const controlHasAuth = Boolean(control.creds.apiKey.trim()) || control.preset.id === "custom";
  if (controlHasAuth && control.model.trim()) {
    return control;
  }
  const rt = getRealtimeProvider();
  const rtHasAuth = Boolean(rt.creds.apiKey.trim()) || rt.preset.id === "custom";
  if (rtHasAuth) {
    const fallbackModel = (rt.creds.model || rt.preset.defaultModel || "").trim();
    if (fallbackModel) {
      return {
        preset: rt.preset,
        creds: {
          ...rt.creds,
          model: fallbackModel,
          visionEnabled: isVisionModel(fallbackModel),
          thinkingLevel: control.thinkingLevel,
        },
        model: fallbackModel,
        thinkingLevel: control.thinkingLevel,
      };
    }
  }
  return control;
}

export function getBackgroundProvider(): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  thinkingLevel: ThinkingLevel;
} {
  const { preset, creds, thinkingLevel } = getProviderForRole("background");
  return { preset, creds, thinkingLevel };
}

export function setModelSlot(role: ModelRoleId, selection: ModelSlotSelection): void {
  const s = settings();
  const preset = PROVIDERS.find((p) => p.id === selection.providerId);
  if (!preset) return;
  if (role === "realtime" && !preset.realtimeProtocol) return;

  const cleanModel = selection.model.trim();
  if (!cleanModel) return;

  const thinkingLevel = normalizeThinkingLevel(
    selection.thinkingLevel ?? s.modelSlots?.[role]?.thinkingLevel ?? DEFAULT_SLOT_THINKING_LEVELS[role],
  );
  const curCreds = s.providers[preset.id] ?? getProviderCreds(preset.id).creds;
  const credPatch: Partial<ProviderCredentials> =
    role === "realtime"
      ? { realtimeModel: cleanModel }
      : role === "background"
        ? { backgroundModel: cleanModel }
        : { model: cleanModel, visionEnabled: isVisionModel(cleanModel) };

  void saveSettings({
    ...s,
    modelSlots: {
      ...s.modelSlots,
      [role]: { providerId: preset.id, model: cleanModel, thinkingLevel },
    },
    providers: {
      ...s.providers,
      [preset.id]: { ...curCreds, ...credPatch },
    },
  });
}

export function setModelSlotThinkingLevel(role: ModelRoleId, thinkingLevel: ThinkingLevel): void {
  const s = settings();
  const normalized = normalizeThinkingLevel(thinkingLevel);
  const currentSlot = s.modelSlots?.[role] ?? buildDefaultModelSlots()[role];
  void saveSettings({
    ...s,
    modelSlots: {
      ...s.modelSlots,
      [role]: {
        ...currentSlot,
        thinkingLevel: normalized,
      },
    },
  });
}

export function updateProviderCredentials(
  providerId: string,
  patch: Partial<ProviderCredentials>,
): void {
  const s = settings();
  const current = s.providers[providerId] ?? getProviderCreds(providerId).creds;
  void saveSettings({
    ...s,
    providers: {
      ...s.providers,
      [providerId]: { ...current, ...patch },
    },
  });
}

export function updateActiveCredentials(patch: Partial<ProviderCredentials>): void {
  updateProviderCredentials(settings().activeProviderId, patch);
}

export function setActiveProviderId(id: string): void {
  const s = settings();
  if (!PROVIDERS.some((p) => p.id === id)) return;
  void saveSettings({ ...s, activeProviderId: id });
}

export function setRealtimeVoice(realtimeVoice: string): void {
  const s = settings();
  if (!REALTIME_VOICE_OPTIONS.some((v) => v.id === realtimeVoice)) return;
  void saveSettings({ ...s, realtimeVoice });
}

export function setMouseSpeed(mouseSpeed: MouseSpeed): void {
  const s = settings();
  void saveSettings({ ...s, mouseSpeed });
}

export function setKeyboardUseActiveIme(keyboardUseActiveIme: boolean): void {
  const s = settings();
  void saveSettings({ ...s, keyboardUseActiveIme });
}

export function setPttHotkey(pttHotkey: PttHotkeyConfig): void {
  const s = settings();
  void saveSettings({ ...s, pttHotkey });
}

export function setPttEnabled(pttEnabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, pttEnabled });
}

export function setLiveToggleHotkey(liveToggleHotkey: PttHotkeyConfig): void {
  const s = settings();
  void saveSettings({ ...s, liveToggleHotkey });
}

export function setLiveToggleEnabled(liveToggleEnabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, liveToggleEnabled });
}

export function setSoundEffectsEnabled(soundEffectsEnabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, soundEffectsEnabled });
}

export function setKnowledgeEnabled(knowledgeEnabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, knowledgeEnabled });
}

export function setKnowledgeExternalDirs(knowledgeExternalDirs: string[]): void {
  const s = settings();
  const deduped = Array.from(
    new Set(knowledgeExternalDirs.map((d) => d.trim()).filter(Boolean)),
  ).slice(0, 12);
  void saveSettings({ ...s, knowledgeExternalDirs: deduped });
}

export function setProactiveLevel(proactiveLevel: ProactiveLevel): void {
  const s = settings();
  void saveSettings({ ...s, proactiveLevel });
}

export function setAutoEvolutionEnabled(autoEvolutionEnabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, autoEvolutionEnabled });
}
