import { Storage, signal } from "nsh";
import type { PttHotkeyConfig } from "../native";

export type ProtocolKind = "openai" | "anthropic" | "gemini";
export type RealtimeProtocolKind = "openai-realtime" | "gemini-live" | "qwen-realtime";
export type ProviderRegion = "overseas" | "domestic" | "custom";
export type AgentMode = "control" | "realtime";
export type WebSearchPresetId = "auto" | "exa" | "tavily" | "bocha" | "searxng" | "builtin";
export type CompanionStyle = "warm" | "balanced" | "concise";
export type ProactiveLevel = "off" | "pull" | "ambient";
export type MouseSpeed = "fast" | "balanced" | "cinematic";
export type ThinkingLevel = "minimal" | "low" | "medium" | "high";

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
  supportsVision: boolean;
  keyHint: string;
  realtimeProtocol?: RealtimeProtocolKind;
  defaultRealtimeModel?: string;
  realtimeModels?: string[];
  realtimeWsUrl?: string;
}

export const TEXT_ONLY_MODELS = new Set(["deepseek-v4-pro"]);

export function isVisionModel(model: string): boolean {
  return !TEXT_ONLY_MODELS.has(model.trim());
}

export const PROVIDERS: ProviderPreset[] = [
  // 海外 3 大主流厂家
  {
    id: "openai",
    name: "OpenAI",
    shortName: "OpenAI",
    region: "overseas",
    protocol: "openai",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "",
    defaultBackgroundModel: "gpt-4.1-mini",
    models: [],
    supportsVision: true,
    keyHint: "sk-...",
    realtimeProtocol: "openai-realtime",
    defaultRealtimeModel: "",
    realtimeModels: [],
    realtimeWsUrl: "wss://api.openai.com/v1/realtime",
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    shortName: "Claude",
    region: "overseas",
    protocol: "anthropic",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultModel: "",
    defaultBackgroundModel: "claude-haiku-4-5",
    models: [],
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
    defaultModel: "",
    defaultBackgroundModel: "gemini-2.5-flash-lite",
    models: [],
    supportsVision: true,
    keyHint: "AIza...",
    realtimeProtocol: "gemini-live",
    defaultRealtimeModel: "gemini-live-duplex-1",
    realtimeModels: [],
    realtimeWsUrl:
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
  },
  // 国内主流厂家
  {
    id: "qwen",
    name: "通义千问 (Qwen)",
    shortName: "千问",
    region: "domestic",
    protocol: "openai",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "",
    defaultBackgroundModel: "qwen-turbo",
    models: [],
    supportsVision: true,
    keyHint: "sk-...",
    realtimeProtocol: "qwen-realtime",
    defaultRealtimeModel: "",
    realtimeModels: [],
    realtimeWsUrl: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    shortName: "DeepSeek",
    region: "domestic",
    protocol: "openai",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "",
    defaultBackgroundModel: "deepseek-chat",
    models: [],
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
    defaultModel: "",
    defaultBackgroundModel: "glm-4-flash",
    models: [],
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
    defaultModel: "",
    models: [],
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
    defaultModel: "",
    models: [],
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
    defaultModel: "",
    models: [],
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
  voiceNoiseSuppression: boolean;
  voiceSpeakingMuteMic: boolean;
  voiceprintLockEnabled: boolean;
  voiceStrictness: "standard" | "strict";
  voiceAutoSpeak: boolean;
  soundEffectsEnabled: boolean;
  ttsVoice: string;
  webSearchPreset: WebSearchPresetId;
  webSearchApiKey: string;
  webSearchEndpoint: string;
  memoryEnabled: boolean;
  memoryAutoExtract: boolean;
  companionStyle: CompanionStyle;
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
  "gemini-4-live": "gemini-live-duplex-1",
  "gemini-3.8-live": "gemini-live-duplex-1",
};

function buildDefaultSettings(): HaloSettings {
  const providers: Record<string, ProviderCredentials> = {};
  for (const p of PROVIDERS) {
    providers[p.id] = {
      apiKey: "",
      model: p.defaultModel,
      backgroundModel: "",
      realtimeModel: p.defaultRealtimeModel ?? "",
      baseUrl: p.defaultBaseUrl,
      visionEnabled: p.supportsVision,
      thinkingLevel: "minimal",
    };
  }
  return {
    activeProviderId: "openai",
    providers,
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
    voiceNoiseSuppression: true,
    voiceSpeakingMuteMic: false,
    voiceprintLockEnabled: false,
    voiceStrictness: "standard",
    voiceAutoSpeak: true,
    soundEffectsEnabled: true,
    ttsVoice: "Vivian",
    webSearchPreset: "auto",
    webSearchApiKey: "",
    webSearchEndpoint: "",
    memoryEnabled: true,
    memoryAutoExtract: true,
    companionStyle: "warm",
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
            const migratedRealtime =
              id === "gemini"
                ? (LEGACY_REALTIME_MODEL_MIGRATIONS[creds.realtimeModel] ??
                  (creds.realtimeModel || "gemini-live-duplex-1"))
                : creds.realtimeModel;
            const migratedUrl =
              id === "minimax" && creds.baseUrl === "https://api.minimax.chat/v1"
                ? "https://api.minimaxi.com/v1"
                : creds.baseUrl;
            mergedProviders[id] = {
              ...mergedProviders[id],
              ...creds,
              backgroundModel:
                typeof creds.backgroundModel === "string" ? creds.backgroundModel : "",
              realtimeModel: migratedRealtime,
              baseUrl: migratedUrl,
              visionEnabled: isVisionModel(creds.model || ""),
              thinkingLevel: normalizeThinkingLevel(creds.thinkingLevel),
            };
          }
        }
      }
      settings.set({
        activeProviderId:
          parsed.activeProviderId && mergedProviders[parsed.activeProviderId]
            ? parsed.activeProviderId
            : defaults.activeProviderId,
        providers: mergedProviders,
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
        voiceNoiseSuppression:
          typeof parsed.voiceNoiseSuppression === "boolean"
            ? parsed.voiceNoiseSuppression
            : defaults.voiceNoiseSuppression,
        voiceSpeakingMuteMic:
          typeof parsed.voiceSpeakingMuteMic === "boolean"
            ? parsed.voiceSpeakingMuteMic
            : defaults.voiceSpeakingMuteMic,
        voiceprintLockEnabled:
          typeof parsed.voiceprintLockEnabled === "boolean"
            ? parsed.voiceprintLockEnabled
            : defaults.voiceprintLockEnabled,
        voiceStrictness: parsed.voiceStrictness === "strict" ? "strict" : "standard",
        voiceAutoSpeak:
          typeof parsed.voiceAutoSpeak === "boolean"
            ? parsed.voiceAutoSpeak
            : defaults.voiceAutoSpeak,
        soundEffectsEnabled:
          typeof parsed.soundEffectsEnabled === "boolean"
            ? parsed.soundEffectsEnabled
            : defaults.soundEffectsEnabled,
        ttsVoice:
          typeof parsed.ttsVoice === "string" && parsed.ttsVoice.trim()
            ? parsed.ttsVoice.trim()
            : defaults.ttsVoice,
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
        companionStyle:
          parsed.companionStyle === "balanced" || parsed.companionStyle === "concise"
            ? parsed.companionStyle
            : "warm",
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

export function getActiveProvider(): { preset: ProviderPreset; creds: ProviderCredentials } {
  const s = settings();
  const preset = PROVIDERS.find((p) => p.id === s.activeProviderId) ?? PROVIDERS[0];
  const creds = s.providers[preset.id] ?? {
    apiKey: "",
    model: preset.defaultModel,
    backgroundModel: "",
    realtimeModel: preset.defaultRealtimeModel ?? "",
    baseUrl: preset.defaultBaseUrl,
    visionEnabled: preset.supportsVision,
    thinkingLevel: "minimal",
  };
  return { preset, creds };
}

/**
 * Returns credentials for lightweight silent background tasks (memory consolidation,
 * Auto-Dream distillation, knowledge compilation, skill crystallization, and L2 silent prep).
 * Uses `creds.backgroundModel` when explicitly configured, falling back safely to the main model.
 */
export function getBackgroundProvider(): { preset: ProviderPreset; creds: ProviderCredentials } {
  const { preset, creds } = getActiveProvider();
  const bgModel = creds.backgroundModel.trim() || creds.model.trim() || preset.defaultModel;
  return {
    preset,
    creds: {
      ...creds,
      model: bgModel,
      visionEnabled: false,
      thinkingLevel: "minimal",
    },
  };
}

export function updateActiveCredentials(patch: Partial<ProviderCredentials>): void {
  const s = settings();
  const id = s.activeProviderId;
  const current = s.providers[id] ?? getActiveProvider().creds;
  void saveSettings({
    ...s,
    providers: {
      ...s.providers,
      [id]: { ...current, ...patch },
    },
  });
}

export function setActiveProviderId(id: string): void {
  const s = settings();
  if (!PROVIDERS.some((p) => p.id === id)) return;
  void saveSettings({ ...s, activeProviderId: id });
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
