import { Storage, signal } from "nsh";
import type { PttHotkeyConfig } from "../native";

export type ProtocolKind = "openai" | "anthropic" | "gemini";
export type ProviderRegion = "overseas" | "domestic" | "custom";
export type ModelRoleId = "control" | "background";
export type WebSearchPresetId = "auto" | "exa" | "tavily" | "bocha" | "searxng" | "builtin";
export type MouseSpeed = "fast" | "balanced" | "cinematic";
export type ThinkingLevel = "minimal" | "low" | "medium" | "high";

export interface ModelCapabilities {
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
  control: ModelSlotSelection;
  background: ModelSlotSelection;
}

export const DEFAULT_CONTROL_MODEL_ID = "gpt-6.1-terra";
export const DEFAULT_BACKGROUND_MODEL_ID = "gpt-6-luna";

export const DEFAULT_SLOT_THINKING_LEVELS: Record<ModelRoleId, ThinkingLevel> = {
  control: "low",
  background: "medium",
};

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
const CG_FLAG_CMD = 0x0010_0000;
const CG_FLAG_FN = 0x0080_0000;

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

export function splitHotkeyTokens(raw: string): string[] {
  const formatted = formatHotkeySymbol(raw);
  if (!formatted) return [];

  const parts = formatted.split(/\s+/).filter(Boolean);
  const tokens: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const cur = parts[i] ?? "";
    const next = parts[i + 1] ?? "";
    if (
      (cur === "右" || cur === "左") &&
      (next === "⌥" || next === "⌘" || next === "⇧" || next === "⌃")
    ) {
      tokens.push(`${cur} ${next}`);
      i += 1;
    } else {
      tokens.push(cur);
    }
  }
  return tokens;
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

export const DEFAULT_WINDOW_TOGGLE_HOTKEY: PttHotkeyConfig = {
  mode: "key_combo",
  keyCode: 49, // Space
  modifiers: CG_FLAG_CTRL,
  label: "⌃ Space",
};

export const DEFAULT_STOP_BACK_HOTKEY: PttHotkeyConfig = {
  mode: "key_combo",
  keyCode: 53, // Esc
  modifiers: 0,
  label: "Esc",
};

const MAC_KEYCODE_TO_SHORTCUT_KEY: Record<number, string> = {
  0: "a",
  1: "s",
  2: "d",
  3: "f",
  4: "h",
  5: "g",
  6: "z",
  7: "x",
  8: "c",
  9: "v",
  11: "b",
  12: "q",
  13: "w",
  14: "e",
  15: "r",
  16: "y",
  17: "t",
  18: "1",
  19: "2",
  20: "3",
  21: "4",
  22: "6",
  23: "5",
  24: "=",
  25: "9",
  26: "7",
  27: "-",
  28: "8",
  29: "0",
  30: "]",
  31: "o",
  32: "u",
  33: "[",
  34: "i",
  35: "p",
  36: "enter",
  37: "l",
  38: "j",
  39: "'",
  40: "k",
  41: ";",
  42: "\\",
  43: ",",
  44: "/",
  45: "n",
  46: "m",
  47: ".",
  48: "tab",
  49: "space",
  50: "`",
  51: "backspace",
  53: "escape",
  96: "f5",
  97: "f6",
  98: "f7",
  99: "f3",
  100: "f8",
  101: "f9",
  103: "f11",
  109: "f10",
  111: "f12",
  118: "f4",
  120: "f2",
  122: "f1",
};

/**
 * Converts a `key_combo` hotkey config into an NSH `GlobalShortcut` / `keymap` string
 * (e.g. `"ctrl+space"`, `"cmd+shift+h"`), or returns `null` if it requires `CGEventTap`
 * (single modifiers, modifier combos, Fn combos, or unmapped key codes).
 */
export function hotkeyConfigToGlobalShortcutString(cfg: PttHotkeyConfig): string | null {
  if (cfg.mode !== "key_combo") return null;
  if ((cfg.modifiers & CG_FLAG_FN) !== 0) return null;
  const key = MAC_KEYCODE_TO_SHORTCUT_KEY[cfg.keyCode];
  if (!key) return null;
  const parts: string[] = [];
  if ((cfg.modifiers & CG_FLAG_CTRL) !== 0) parts.push("ctrl");
  if ((cfg.modifiers & CG_FLAG_ALT) !== 0) parts.push("alt");
  if ((cfg.modifiers & CG_FLAG_SHIFT) !== 0) parts.push("shift");
  if ((cfg.modifiers & CG_FLAG_CMD) !== 0) parts.push("cmd");
  // GlobalShortcut requires at least one modifier (except function keys)
  if (parts.length === 0 && !/^f\d+$/i.test(key)) return null;
  parts.push(key);
  return parts.join("+");
}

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

const LOCAL_MODEL_EXACT_RE =
  /^(?:system[-_]?one|qwen3-0\.6b-gguf|qwen3-(?:asr|tts)(?:-[a-z0-9._-]+)?|halo-qwen-(?:asr|tts)|local-whisper|whisper-local)$/i;
const LOCAL_MODEL_PREFIX_RE =
  /^(?:local|ollama|lmstudio|lm-studio|mlx|mlx-community|llamacpp|llama\.cpp|vllm-local)\//i;
const LOCAL_MODEL_WEIGHT_SUFFIX_RE =
  /(?:\.gguf|-gguf|-mlx|-4bit|-8bit|-q\d+_[a-z0-9_]+)$/i;
const OLLAMA_MODEL_TAG_RE =
  /^[a-z0-9][a-z0-9._-]*:(?:latest|\d+(?:\.\d+)?[bm](?:-[a-z0-9._-]+)?|q\d+_[a-z0-9_]+|fp16|bf16|f16|int4|int8)$/i;

/**
 * Returns true when `rawUrl` points to a local machine, loopback, mDNS `.local`,
 * or private LAN host (e.g. Ollama `127.0.0.1:11434`, LM Studio `localhost:1234`,
 * MLX / vLLM / llama.cpp on local or LAN hosts).
 */
export function isLocalBaseUrl(rawUrl: string | undefined | null): boolean {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol === "file:" || parsed.protocol === "unix:") return true;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".lan") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (/^(?:fc|fd)[0-9a-f]{2}:/i.test(host) || /^fe[89ab][0-9a-f]:/i.test(host)) {
    return true;
  }
  return false;
}

/**
 * Returns true when a model identifier unmistakably refers to an on-device / local
 * runtime model (built-in System One / ASR / TTS, Ollama tags, GGUF / MLX weights).
 * Cloud API models such as `qwen3.6-plus` or `deepseek-v4` return false.
 */
export function isLocalModelName(rawModel: string | undefined | null): boolean {
  const clean = (rawModel ?? "").trim();
  if (!clean) return false;
  return (
    LOCAL_MODEL_EXACT_RE.test(clean) ||
    LOCAL_MODEL_PREFIX_RE.test(clean) ||
    LOCAL_MODEL_WEIGHT_SUFFIX_RE.test(clean) ||
    OLLAMA_MODEL_TAG_RE.test(clean)
  );
}

/**
 * Unified check for whether an LLM call targets a local / on-device model rather than
 * a metered cloud API, used to keep task token statistics strictly cloud-only.
 */
export function isLocalModelEndpoint(params: {
  baseUrl?: string | null;
  defaultBaseUrl?: string | null;
  model?: string | null;
  providerId?: string | null;
}): boolean {
  const effectiveUrl = (params.baseUrl ?? "").trim() || (params.defaultBaseUrl ?? "").trim();
  if (effectiveUrl && isLocalBaseUrl(effectiveUrl)) {
    return true;
  }
  return isLocalModelName(params.model);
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
        id: "gpt-6.1-terra",
        note: "超高速桌面操控 · 推荐",
        recommended: true,
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gpt-6.3-astra",
        note: "旗舰推理 · 复杂多步任务",
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gpt-6.2-sol",
        note: "均衡主力 · 速度与精度兼顾",
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gpt-6-luna",
        note: "高速轻量 · 后台记忆默认",
        recommended: true,
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gpt-4.1-mini",
        note: "经典轻量",
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "sk-...",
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
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "claude-opus-5-5",
        note: "旗舰深度推理",
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "claude-fable-5-2",
        note: "长程多步任务专精",
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "claude-haiku-5-5",
        note: "超低延迟轻量后台",
        recommended: true,
        capabilities: { vision: true, tools: true, background: true },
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
        id: "gemini-4-hydrogen",
        note: "日常桌面操控主力",
        recommended: true,
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gemini-4-neon",
        note: "高速高精度分析与代码",
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gemini-4-carbon",
        note: "旗舰深度推理",
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gemini-3.8-flash",
        note: "高速轻量 · 后台推荐",
        recommended: true,
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "gemini-2.5-flash-lite",
        note: "极速低成本文本整理",
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "AIza...",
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
        id: "qwen3.6-plus",
        note: "多模态均衡操控",
        recommended: true,
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "qwen3.7-max",
        note: "旗舰多模态推理",
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "qwen3-vl-max",
        note: "视觉定位专精",
        capabilities: { vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "qwen-turbo",
        note: "纯文本轻量 · 后台推荐",
        recommended: true,
        capabilities: { vision: false, tools: true, background: true },
        source: "builtin",
      },
    ],
    supportsVision: true,
    keyHint: "sk-...",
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
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "deepseek-v4-pro",
        note: "纯文本高阶推理",
        capabilities: { vision: false, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "deepseek-chat",
        note: "高性价比轻量 · 后台推荐",
        recommended: true,
        capabilities: { vision: false, tools: true, background: true },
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
        capabilities: { vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "glm-4.6",
        note: "纯文本通用推理",
        capabilities: { vision: false, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "glm-4-flash",
        note: "免费高速 · 后台推荐",
        recommended: true,
        capabilities: { vision: false, tools: true, background: true },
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
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "kimi-k2-turbo-preview",
        note: "纯文本高速 · 后台推荐",
        recommended: true,
        capabilities: { vision: false, tools: true, background: true },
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
        capabilities: { vision: true, tools: true, background: false },
        source: "builtin",
      },
      {
        id: "doubao-1-5-vision-pro",
        note: "通用多模态视觉",
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "doubao-1-5-lite",
        note: "纯文本轻量 · 后台推荐",
        recommended: true,
        capabilities: { vision: false, tools: true, background: true },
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
        capabilities: { vision: true, tools: true, background: true },
        source: "builtin",
      },
      {
        id: "MiniMax-Text-01",
        note: "纯文本长上下文 · 后台推荐",
        recommended: true,
        capabilities: { vision: false, tools: true, background: true },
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
  },
];

export interface ProviderCredentials {
  apiKey: string;
  model: string;
  backgroundModel: string;
  baseUrl: string;
  visionEnabled: boolean;
  thinkingLevel: ThinkingLevel;
}

export interface HaloSettings {
  activeProviderId: string;
  providers: Record<string, ProviderCredentials>;
  modelSlots: ModelSlotsConfig;
  localTtsVoice: string;
  localDialectStyleEnabled: boolean;
  autoSpeakOutcome: boolean;
  pttEnabled: boolean;
  pttHotkey: PttHotkeyConfig;
  liveToggleEnabled: boolean;
  liveToggleHotkey: PttHotkeyConfig;
  windowToggleHotkey: PttHotkeyConfig;
  stopBackHotkey: PttHotkeyConfig;
  maxSteps: number;
  mouseSpeed: MouseSpeed;
  keyboardUseActiveIme: boolean;
  mouseTakeoverGuard: boolean;
  mouseTakeoverOptInMigrated?: boolean;
  mouseTakeoverSmartPauseMigrated?: boolean;
  soundEffectsEnabled: boolean;
  webSearchPreset: WebSearchPresetId;
  webSearchApiKey: string;
  webSearchEndpoint: string;
  memoryEnabled: boolean;
  memoryAutoExtract: boolean;
  knowledgeEnabled: boolean;
  knowledgeExternalDirs: string[];
  autoEvolutionEnabled: boolean;
  skillsEnabled: boolean;
  disabledSkillIds: string[];
  extraSkillDirs: string[];
  mcpEnabled: boolean;
  autoUpdateEnabled: boolean;
}

const STORAGE_KEY = "halo.settings.v1";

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
  _supportedMethods?: string[],
): ModelCatalogEntry {
  const clean = modelId.trim();
  const low = clean.toLowerCase();

  const isTextOnly =
    TEXT_ONLY_MODELS.has(clean) ||
    low.includes("deepseek-chat") ||
    low.includes("deepseek-reasoner") ||
    low.includes("text-01") ||
    low.includes("qwen-turbo") ||
    low.includes("glm-4-flash") ||
    (providerId === "zhipu" && low === "glm-4.6") ||
    low.includes("-lite");

  const isVision = !isTextOnly;
  const isBackground =
    low.includes("mini") ||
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
    !low.includes("vl-max");

  return {
    id: clean,
    capabilities: {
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
  _preset: ProviderPreset,
  _role: ModelRoleId,
): { supported: boolean; reason?: string } {
  return { supported: true };
}

export function evaluateModelForRole(
  _preset: ProviderPreset,
  entry: ModelCatalogEntry,
  role: ModelRoleId,
): { supported: boolean; reason?: string } {
  if (role === "control") {
    if (!entry.capabilities.vision) {
      return { supported: false, reason: "无视觉能力" };
    }
    if (!entry.capabilities.tools) {
      return { supported: false, reason: "不支持工具调用" };
    }
    return { supported: true };
  }

  // background
  if (!entry.capabilities.background) {
    return { supported: false, reason: "不适合后台任务" };
  }
  return { supported: true };
}

function buildDefaultModelSlots(): ModelSlotsConfig {
  return {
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
      baseUrl: p.defaultBaseUrl,
      visionEnabled: p.supportsVision,
      thinkingLevel: "minimal",
    };
  }
  return {
    activeProviderId: "openai",
    providers,
    modelSlots: buildDefaultModelSlots(),
    localTtsVoice: "Vivian",
    localDialectStyleEnabled: true,
    autoSpeakOutcome: true,
    pttEnabled: true,
    pttHotkey: { ...DEFAULT_PTT_HOTKEY },
    liveToggleEnabled: true,
    liveToggleHotkey: { ...DEFAULT_LIVE_TOGGLE_HOTKEY },
    windowToggleHotkey: { ...DEFAULT_WINDOW_TOGGLE_HOTKEY },
    stopBackHotkey: { ...DEFAULT_STOP_BACK_HOTKEY },
    maxSteps: 20,
    mouseSpeed: "fast",
    keyboardUseActiveIme: true,
    mouseTakeoverGuard: true,
    mouseTakeoverOptInMigrated: true,
    mouseTakeoverSmartPauseMigrated: true,
    soundEffectsEnabled: true,
    webSearchPreset: "auto",
    webSearchApiKey: "",
    webSearchEndpoint: "",
    memoryEnabled: true,
    memoryAutoExtract: true,
    knowledgeEnabled: true,
    knowledgeExternalDirs: [],
    autoEvolutionEnabled: true,
    skillsEnabled: true,
    disabledSkillIds: [],
    extraSkillDirs: [],
    mcpEnabled: true,
    autoUpdateEnabled: true,
  };
}

export const settings = signal<HaloSettings>(buildDefaultSettings());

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
  const model =
    typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : fallback.model;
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

  let background = defaults.background;
  if (activePreset && hasActiveAuth) {
    const bgModel =
      activeCreds?.backgroundModel.trim() ||
      activePreset.defaultBackgroundModel ||
      activeCreds?.model.trim() ||
      DEFAULT_BACKGROUND_MODEL_ID;
    background = { providerId: activeId, model: bgModel };
  }

  return { control, background };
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
            control: sanitizeSlot(parsed.modelSlots.control, defaults.modelSlots.control, "control"),
            background: sanitizeSlot(
              parsed.modelSlots.background,
              defaults.modelSlots.background,
              "background",
            ),
          }
        : migrateLegacyModelSlots(activeProviderId, mergedProviders);

      const localTtsVoice =
        typeof parsed.localTtsVoice === "string" && parsed.localTtsVoice.trim()
          ? parsed.localTtsVoice.trim()
          : defaults.localTtsVoice;

      settings.set({
        activeProviderId,
        providers: mergedProviders,
        modelSlots,
        localTtsVoice,
        localDialectStyleEnabled:
          typeof parsed.localDialectStyleEnabled === "boolean"
            ? parsed.localDialectStyleEnabled
            : defaults.localDialectStyleEnabled,
        autoSpeakOutcome:
          typeof parsed.autoSpeakOutcome === "boolean"
            ? parsed.autoSpeakOutcome
            : defaults.autoSpeakOutcome,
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
        windowToggleHotkey:
          parsed.windowToggleHotkey &&
          typeof parsed.windowToggleHotkey.label === "string" &&
          typeof parsed.windowToggleHotkey.keyCode === "number"
            ? {
                mode:
                  parsed.windowToggleHotkey.mode === "modifier_combo"
                    ? "modifier_combo"
                    : parsed.windowToggleHotkey.mode === "key_combo"
                      ? "key_combo"
                      : "single_modifier",
                keyCode: parsed.windowToggleHotkey.keyCode,
                modifiers: Number(parsed.windowToggleHotkey.modifiers ?? 0),
                label:
                  formatHotkeySymbol(parsed.windowToggleHotkey.label) ||
                  DEFAULT_WINDOW_TOGGLE_HOTKEY.label,
              }
            : { ...DEFAULT_WINDOW_TOGGLE_HOTKEY },
        stopBackHotkey:
          parsed.stopBackHotkey &&
          typeof parsed.stopBackHotkey.label === "string" &&
          typeof parsed.stopBackHotkey.keyCode === "number"
            ? {
                mode:
                  parsed.stopBackHotkey.mode === "modifier_combo"
                    ? "modifier_combo"
                    : parsed.stopBackHotkey.mode === "key_combo"
                      ? "key_combo"
                      : "single_modifier",
                keyCode: parsed.stopBackHotkey.keyCode,
                modifiers: Number(parsed.stopBackHotkey.modifiers ?? 0),
                label:
                  formatHotkeySymbol(parsed.stopBackHotkey.label) ||
                  DEFAULT_STOP_BACK_HOTKEY.label,
              }
            : { ...DEFAULT_STOP_BACK_HOTKEY },
        maxSteps:
          typeof parsed.maxSteps === "number" && parsed.maxSteps >= 3 && parsed.maxSteps <= 60
            ? parsed.maxSteps
            : defaults.maxSteps,
        mouseSpeed: "fast",
        keyboardUseActiveIme: true,
        mouseTakeoverGuard:
          parsed.mouseTakeoverSmartPauseMigrated === true &&
          typeof parsed.mouseTakeoverGuard === "boolean"
            ? parsed.mouseTakeoverGuard
            : true,
        mouseTakeoverOptInMigrated: true,
        mouseTakeoverSmartPauseMigrated: true,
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

export function getControlProvider(): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  thinkingLevel: ThinkingLevel;
} {
  return getProviderForRole("control");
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

  const cleanModel = selection.model.trim();
  if (!cleanModel) return;

  const thinkingLevel = normalizeThinkingLevel(
    selection.thinkingLevel ?? s.modelSlots?.[role]?.thinkingLevel ?? DEFAULT_SLOT_THINKING_LEVELS[role],
  );
  const curCreds = s.providers[preset.id] ?? getProviderCreds(preset.id).creds;
  const credPatch: Partial<ProviderCredentials> =
    role === "background"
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

function updateProviderCredentials(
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

export function setLocalTtsVoice(localTtsVoice: string): void {
  const s = settings();
  const clean = localTtsVoice.trim();
  if (!clean) return;
  void saveSettings({ ...s, localTtsVoice: clean });
}

export function setLocalDialectStyleEnabled(localDialectStyleEnabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, localDialectStyleEnabled });
}

export function setAutoSpeakOutcome(autoSpeakOutcome: boolean): void {
  const s = settings();
  void saveSettings({ ...s, autoSpeakOutcome });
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

export function setWindowToggleHotkey(windowToggleHotkey: PttHotkeyConfig): void {
  const s = settings();
  void saveSettings({ ...s, windowToggleHotkey });
}

export function setStopBackHotkey(stopBackHotkey: PttHotkeyConfig): void {
  const s = settings();
  void saveSettings({ ...s, stopBackHotkey });
}

export function setSoundEffectsEnabled(soundEffectsEnabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, soundEffectsEnabled });
}

export function setMouseTakeoverGuard(mouseTakeoverGuard: boolean): void {
  const s = settings();
  void saveSettings({
    ...s,
    mouseTakeoverGuard,
    mouseTakeoverSmartPauseMigrated: true,
  });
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

export function setAutoEvolutionEnabled(autoEvolutionEnabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, autoEvolutionEnabled });
}
