import { Storage, signal } from "nsh";
import { Native, type NetworkProxyConfig, type NetworkProxyMode, type PttHotkeyConfig } from "../native";
import {
  evaluateDecisionModelEligibility,
  MEDIA_OR_NON_DECISION_MODEL_RE,
} from "./decision-eligibility";
import {
  DEFAULT_DECISION_MIN_CONFIDENCE,
  DEFAULT_DECISION_MODEL_ID,
  DEFAULT_DECISION_PROVIDER_ID,
  DEFAULT_DECISION_TIMEOUT_MS,
  describeDecisionAdapterMode,
  isDecisionOnlyModel,
  normalizeDecisionConfidence,
  normalizeDecisionTimeoutMs,
  resolveDecisionAdapterMode,
  type DecisionAdapterMode,
  type DecisionSlotConfig,
} from "./decision-types";
import {
  isOAuthProviderConnected,
  loadOAuthSessions,
} from "./oauth";
import {
  hydrateOpenRouterCatalogCache,
  lookupOpenRouterMetadata,
  openRouterCatalogState,
  syncOpenRouterCatalog,
} from "./openrouter-catalog";
import {
  DEFAULT_BACKGROUND_MODEL_ID,
  DEFAULT_CONTROL_MODEL_ID,
  getProviderPreset,
  hasAuthoritativeFetchedCatalog,
  hasPublicModelsEndpoint,
  PROVIDER_BY_ID,
  PROVIDERS,
  resolveHeaderProfile,
  resolveThinkingDialect,
  utcDateMs,
  type ModelCapabilities,
  type ModelCatalogEntry,
  type ProtocolHeaderProfile,
  type ProtocolKind,
  type ProviderAuthKind,
  type ProviderGroup,
  type ProviderPlanOption,
  type ProviderPreset,
  type ProviderRegion,
  type ThinkingDialect,
} from "./provider-registry";

export {
  DEFAULT_BACKGROUND_MODEL_ID,
  DEFAULT_CONTROL_MODEL_ID,
  getProviderPreset,
  hasAuthoritativeFetchedCatalog,
  hasPublicModelsEndpoint,
  PROVIDER_BY_ID,
  PROVIDERS,
  resolveHeaderProfile,
  resolveThinkingDialect,
} from "./provider-registry";
export type {
  ModelCapabilities,
  ModelCatalogEntry,
  ProtocolHeaderProfile,
  ProtocolKind,
  ProviderAuthKind,
  ProviderGroup,
  ProviderPlanOption,
  ProviderPreset,
  ProviderRegion,
  ThinkingDialect,
} from "./provider-registry";

export {
  hydrateOpenRouterCatalogCache,
  lookupOpenRouterMetadata,
  openRouterCatalogState,
  syncOpenRouterCatalog,
} from "./openrouter-catalog";

export type { DecisionAdapterMode, DecisionSlotConfig } from "./decision-types";
export {
  evaluateDecisionModelEligibility,
  isDedicatedDecisionModel,
  MEDIA_OR_NON_DECISION_MODEL_RE,
} from "./decision-eligibility";
export {
  DEFAULT_DECISION_MIN_CONFIDENCE,
  DEFAULT_DECISION_MODEL_ID,
  DEFAULT_DECISION_PROVIDER_ID,
  DEFAULT_DECISION_TIMEOUT_MS,
  describeDecisionAdapterMode,
  isDecisionOnlyModel,
  normalizeDecisionConfidence,
  normalizeDecisionTimeoutMs,
  resolveDecisionAdapterMode,
} from "./decision-types";

export type ModelRoleId = "control" | "decision" | "background";
export type WebSearchPresetId = "auto" | "exa" | "tavily" | "bocha" | "searxng" | "builtin";
export type InteractionMode = "execution" | "voice";
export type LocalAsrEngine = "sensevoice" | "qwen";
export type MouseSpeed = "instant" | "fast" | "balanced" | "cinematic";
export type ThinkingLevel = "minimal" | "low" | "medium" | "high";

export interface ModelSlotSelection {
  providerId: string;
  model: string;
  thinkingLevel?: ThinkingLevel;
  /** Execution Mode fast-action burst thinking level (System 1, configurable in Agent Settings panel). */
  fastThinkingLevel?: ThinkingLevel;
}

export interface ModelSlotsConfig {
  control: ModelSlotSelection;
  decision?: DecisionSlotConfig;
  background: ModelSlotSelection;
}

export const DEFAULT_CONTROL_FAST_THINKING_LEVEL: ThinkingLevel = "minimal";

export const DEFAULT_SLOT_THINKING_LEVELS: Record<ModelRoleId, ThinkingLevel> = {
  control: "low",
  decision: "minimal",
  background: "medium",
};

export const THINKING_LEVEL_OPTIONS: Array<{ value: ThinkingLevel; label: string }> = [
  { value: "minimal", label: "极速" },
  { value: "low", label: "轻度" },
  { value: "medium", label: "均衡" },
  { value: "high", label: "深度" },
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

export const TEXT_ONLY_MODELS = new Set([
  "deepseek-v4-pro",
  "deepseek-v4-pro-0813",
  "deepseek-chat",
  "deepseek-reasoner",
  "deepseek/deepseek-v4-pro-0813",
  "deepseek/deepseek-v4-pro",
  "deepseek/deepseek-chat",
  "qwen-turbo",
  "qwen3.7-max",
  "qwen/qwen3.7-max",
  "glm-5.3",
  "glm-5.3-prime",
  "glm-5.2",
  "glm-5.1",
  "glm-5",
  "glm-4.7",
  "glm-4.7-flash",
  "glm-4.6",
  "glm-4-flash",
  "z-ai/glm-5.3",
  "z-ai/glm-5.3-prime",
  "z-ai/glm-5.2",
  "kimi-k2-turbo-preview",
  "doubao-1-5-lite",
  "MiniMax-M2.7",
  "MiniMax-M2.5",
  "MiniMax-Text-01",
  "minimax/minimax-m2.7",
  "minimax/minimax-m2.5",
]);

export function isVisionModel(model: string, providerId?: string): boolean {
  const clean = model.trim();
  if (!clean) return true;
  // 1. Prefer live authoritative OpenRouter `input_modalities` metadata when available
  const liveMeta = lookupOpenRouterMetadata(clean, providerId);
  if (liveMeta) return liveMeta.vision;
  // 2. Check provider-fetched catalog entry if available (plan-scoped first, then provider-level)
  if (providerId) {
    const planId = settings().providers[providerId]?.planId;
    const map = fetchedProviderModels();
    const fetched =
      (planId ? map[catalogCacheKey(providerId, planId)] : undefined) ?? map[providerId];
    const hit = fetched?.find((m) => m.id.toLowerCase() === clean.toLowerCase());
    if (hit) return hit.capabilities.vision;
  }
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

/**
 * Normalizes an API-supplied model creation timestamp or infers an approximate
 * release timestamp (Unix ms) from a model identifier so model pickers can sort
 * consistently from newest to oldest.
 */
export function inferModelReleaseTimestamp(
  modelId: string,
  apiCreated?: number | string | null,
): number {
  if (typeof apiCreated === "number" && Number.isFinite(apiCreated) && apiCreated > 0) {
    // OpenAI-compatible `/v1/models` returns Unix seconds; handle ms defensively.
    return apiCreated > 1e12 ? Math.trunc(apiCreated) : Math.trunc(apiCreated * 1000);
  }
  if (typeof apiCreated === "string" && apiCreated.trim()) {
    const parsed = Date.parse(apiCreated.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  const clean = modelId.trim().toLowerCase();
  if (!clean) return 0;

  // 1. Explicit full date in model id: YYYY-MM-DD or YYYYMMDD (2020..2035)
  const dashDate = /(?:^|[^0-9])(20[23]\d)-([01]\d)-([0-3]\d)(?:[^0-9]|$)/.exec(clean);
  if (dashDate) {
    const y = Number(dashDate[1]);
    const m = Number(dashDate[2]);
    const d = Number(dashDate[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return utcDateMs(y, m, d);
  }
  const compactDate = /(?:^|[^0-9])(20[23]\d)([01]\d)([0-3]\d)(?:[^0-9]|$)/.exec(clean);
  if (compactDate) {
    const y = Number(compactDate[1]);
    const m = Number(compactDate[2]);
    const d = Number(compactDate[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return utcDateMs(y, m, d);
  }
  const yearMonth = /(?:^|[^0-9])(20[23]\d)-([01]\d)(?:[^0-9]|$)/.exec(clean);
  if (yearMonth) {
    const y = Number(yearMonth[1]);
    const m = Number(yearMonth[2]);
    if (m >= 1 && m <= 12) return utcDateMs(y, m, 1);
  }

  // 2. Known model families & version heuristics (newest -> oldest)
  const familyRules: Array<[RegExp, number]> = [
    // OpenAI
    [/^gpt-6\.3\b/, utcDateMs(2026, 11, 1)],
    [/^gpt-6\.2\b/, utcDateMs(2026, 9, 1)],
    [/^gpt-6\.1\b/, utcDateMs(2026, 7, 1)],
    [/^gpt-6(?:\b|-)/, utcDateMs(2026, 5, 1)],
    [/^gpt-5\.4\b/, utcDateMs(2026, 3, 1)],
    [/^gpt-5\.3\b/, utcDateMs(2026, 1, 15)],
    [/^gpt-5\.2\b/, utcDateMs(2025, 12, 1)],
    [/^gpt-5\.1\b/, utcDateMs(2025, 10, 1)],
    [/^gpt-5(?:\b|-)/, utcDateMs(2025, 8, 7)],
    [/^o4(?:\b|-)/, utcDateMs(2025, 4, 16)],
    [/^gpt-4\.1(?:\b|-)/, utcDateMs(2025, 4, 14)],
    [/^o3(?:\b|-)/, utcDateMs(2025, 4, 16)],
    [/^gpt-4\.5\b/, utcDateMs(2025, 2, 27)],
    [/^o1(?:\b|-)/, utcDateMs(2024, 12, 5)],
    [/^gpt-4o-mini\b/, utcDateMs(2024, 7, 18)],
    [/^gpt-4o\b/, utcDateMs(2024, 5, 13)],
    [/^gpt-4-turbo\b/, utcDateMs(2024, 4, 9)],
    [/^gpt-4\b/, utcDateMs(2023, 3, 14)],
    [/^gpt-3\.5\b/, utcDateMs(2023, 3, 1)],

    // Anthropic Claude
    [/^claude-opus-5[.-]6\b/, utcDateMs(2026, 12, 21)],
    [/^claude-sonnet-5[.-]6\b/, utcDateMs(2026, 12, 21)],
    [/^claude-fable-5[.-]2\b/, utcDateMs(2026, 11, 9)],
    [/^claude-mythos-5[.-]2\b/, utcDateMs(2026, 11, 9)],
    [/^claude-opus-5[.-]5\b/, utcDateMs(2026, 10, 15)],
    [/^claude-sonnet-5[.-]5\b/, utcDateMs(2026, 10, 10)],
    [/^claude-haiku-5[.-]5\b/, utcDateMs(2026, 10, 7)],
    [/^claude-.*5[.-]6\b/, utcDateMs(2026, 12, 21)],
    [/^claude-.*5[.-]5\b/, utcDateMs(2026, 10, 1)],
    [/^claude-.*5[.-]2\b/, utcDateMs(2026, 6, 1)],
    [/^claude-.*5(?:\b|-)/, utcDateMs(2026, 4, 1)],
    [/^claude-.*4[.-]8\b/, utcDateMs(2026, 5, 28)],
    [/^claude-.*4[.-]6\b/, utcDateMs(2026, 2, 1)],
    [/^claude-.*4[.-]5\b/, utcDateMs(2025, 10, 1)],
    [/^claude-.*4[.-]1\b/, utcDateMs(2025, 8, 5)],
    [/^claude-.*4(?:\b|-)/, utcDateMs(2025, 5, 22)],
    [/^claude-3[.-]7\b/, utcDateMs(2025, 2, 24)],
    [/^claude-3[.-]5-haiku\b/, utcDateMs(2024, 10, 22)],
    [/^claude-3[.-]5-sonnet\b/, utcDateMs(2024, 10, 22)],
    [/^claude-3-/, utcDateMs(2024, 3, 4)],

    // Google Gemini
    [/^gemini-(?:4-)?helium\b/, utcDateMs(2026, 12, 18)],
    [/^gemini-4-neon\b/, utcDateMs(2026, 11, 18)],
    [/^gemini-4-hydrogen\b/, utcDateMs(2026, 11, 12)],
    [/^gemini-4-carbon\b/, utcDateMs(2026, 11, 10)],
    [/^gemini-4-argon\b/, utcDateMs(2026, 10, 13)],
    [/^gemini-4(?:\b|-)/, utcDateMs(2026, 9, 1)],
    [/^gemini-3\.8\b/, utcDateMs(2026, 9, 2)],
    [/^gemini-3\.7\b/, utcDateMs(2026, 8, 13)],
    [/^gemini-3\.6\b/, utcDateMs(2026, 7, 21)],
    [/^gemini-3\.5\b/, utcDateMs(2026, 3, 1)],
    [/^gemini-3(?:\b|-|\.)/, utcDateMs(2025, 11, 18)],
    [/^gemini-2\.5-flash-lite\b/, utcDateMs(2025, 6, 17)],
    [/^gemini-2\.5\b/, utcDateMs(2025, 5, 1)],
    [/^gemini-2\.0\b/, utcDateMs(2025, 2, 5)],
    [/^gemini-1\.5\b/, utcDateMs(2024, 5, 14)],

    // Qwen
    [/^qwen4-35b\b/, utcDateMs(2026, 12, 3)],
    [/^qwen4(?:\b|-|\.)/, utcDateMs(2026, 11, 15)],
    [/^qwen3\.8\b/, utcDateMs(2026, 9, 23)],
    [/^qwen3\.7\b/, utcDateMs(2026, 7, 27)],
    [/^qwen3\.6\b/, utcDateMs(2026, 6, 1)],
    [/^qwen3\.5\b/, utcDateMs(2026, 2, 1)],
    [/^qwen3-vl\b/, utcDateMs(2025, 10, 1)],
    [/^qwen3(?:\b|-|\.)/, utcDateMs(2025, 4, 29)],
    [/^qwen2\.5\b/, utcDateMs(2024, 9, 19)],
    [/^qwen-max\b/, utcDateMs(2025, 1, 28)],
    [/^qwen-plus\b/, utcDateMs(2025, 1, 25)],
    [/^qwen-turbo\b/, utcDateMs(2024, 9, 1)],

    // DeepSeek
    [/^deepseek-v4\.1-flash-1214\b/, utcDateMs(2026, 12, 14)],
    [/^deepseek-v4\.1-flash\b|^deepseek-flash\b/, utcDateMs(2026, 12, 14)],
    [/^deepseek-v4-pro\b/, utcDateMs(2026, 8, 13)],
    [/^deepseek-v4\b/, utcDateMs(2026, 8, 1)],
    [/^deepseek-v3\.2\b/, utcDateMs(2025, 12, 1)],
    [/^deepseek-v3\.1\b/, utcDateMs(2025, 8, 21)],
    [/^deepseek-r1\b/, utcDateMs(2025, 1, 20)],
    [/^deepseek-reasoner\b/, utcDateMs(2025, 1, 20)],
    [/^deepseek-v3\b/, utcDateMs(2024, 12, 26)],
    [/^deepseek-chat\b/, utcDateMs(2024, 12, 26)],

    // Zhipu GLM
    [/^glm-5\.4\b/, utcDateMs(2026, 12, 2)],
    [/^glm-5\.3\b/, utcDateMs(2026, 9, 21)],
    [/^glm-5\.2\b/, utcDateMs(2026, 6, 16)],
    [/^glm-5(?:\b|-|\.)/, utcDateMs(2026, 4, 1)],
    [/^glm-4\.7\b/, utcDateMs(2026, 1, 19)],
    [/^glm-4\.6v\b/, utcDateMs(2025, 12, 8)],
    [/^glm-4\.6\b/, utcDateMs(2025, 9, 30)],
    [/^glm-4\.5\b/, utcDateMs(2025, 7, 28)],
    [/^glm-4-flash\b/, utcDateMs(2024, 8, 29)],
    [/^glm-4\b/, utcDateMs(2024, 6, 5)],

    // Kimi
    [/^kimi-k3\.1\b/, utcDateMs(2026, 10, 23)],
    [/^kimi-k3\b/, utcDateMs(2026, 7, 15)],
    [/^kimi-k2\.7\b/, utcDateMs(2026, 6, 12)],
    [/^kimi-k2\.6\b/, utcDateMs(2026, 4, 20)],
    [/^kimi-k2\.5\b/, utcDateMs(2026, 1, 27)],
    [/^kimi-k2\b/, utcDateMs(2025, 7, 11)],

    // Doubao
    [/^doubao-seed-2-2\b/, utcDateMs(2026, 12, 15)],
    [/^doubao-seed-2-1\b|^seed-2-1\b/, utcDateMs(2026, 9, 15)],
    [/^doubao-seed-2-0\b|^seed-2\.0\b/, utcDateMs(2026, 3, 9)],
    [/^doubao-1-5-ui-tars\b/, utcDateMs(2025, 4, 15)],
    [/^doubao-1-5-vision-pro\b/, utcDateMs(2025, 1, 22)],
    [/^doubao-1-5-lite\b/, utcDateMs(2025, 1, 15)],

    // MiniMax
    [/^minimax-m4\b/, utcDateMs(2026, 12, 3)],
    [/^minimax-m3\.1\b/, utcDateMs(2026, 10, 19)],
    [/^minimax-m3\b/, utcDateMs(2026, 5, 31)],
    [/^minimax-m2\.7\b/, utcDateMs(2026, 3, 18)],
    [/^minimax-m2\.5\b/, utcDateMs(2026, 2, 12)],
    [/^minimax-m2\b/, utcDateMs(2025, 10, 27)],
    [/^minimax-m1\b/, utcDateMs(2025, 6, 16)],
    [/^minimax-text-01\b/, utcDateMs(2025, 1, 15)],
  ];

  for (const [re, ts] of familyRules) {
    if (re.test(clean)) return ts;
  }

  return 0;
}

export function sortCatalogByReleaseDate<T extends { id: string; releasedAt?: number }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const ta = a.releasedAt ?? inferModelReleaseTimestamp(a.id);
    const tb = b.releasedAt ?? inferModelReleaseTimestamp(b.id);
    if (tb !== ta) return tb - ta;
    return a.id.localeCompare(b.id);
  });
}

export interface ProviderCredentials {
  apiKey: string;
  model: string;
  backgroundModel: string;
  baseUrl: string;
  visionEnabled: boolean;
  thinkingLevel: ThinkingLevel;
  /** Selected plan or auth mode ID when the provider exposes `preset.plans`. */
  planId?: string;
}

export function getProviderPlan(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): ProviderPlanOption | undefined {
  if (!preset.plans || preset.plans.length === 0) return undefined;
  const targetId = creds?.planId?.trim();
  if (targetId) {
    const found = preset.plans.find((p) => p.id === targetId);
    if (found) return found;
  }
  return preset.plans[0];
}

export function inferPlanIdFromBaseUrl(
  preset: ProviderPreset,
  rawBaseUrl: string | undefined,
): string | undefined {
  if (!preset.plans || preset.plans.length === 0) return undefined;
  const clean = (rawBaseUrl ?? "").trim().replace(/\/+$/, "").toLowerCase();
  if (clean) {
    const hit = preset.plans.find(
      (p) => p.baseUrl.trim().replace(/\/+$/, "").toLowerCase() === clean,
    );
    if (hit) return hit.id;
  }
  return preset.plans[0].id;
}

export function isProviderUsingOAuth(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): boolean {
  if (preset.authKind === "oauth") return true;
  const plan = getProviderPlan(preset, creds);
  return plan?.authKind === "oauth";
}

export function resolveEffectiveProtocol(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): ProtocolKind {
  const plan = getProviderPlan(preset, creds);
  return plan?.protocol ?? preset.protocol;
}

export function resolveEffectiveBaseUrl(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): string {
  const plan = getProviderPlan(preset, creds);
  if (isProviderUsingOAuth(preset, creds)) {
    return (plan?.baseUrl || preset.defaultBaseUrl).trim().replace(/\/+$/, "");
  }
  const raw = (creds?.baseUrl ?? "").trim();
  return (raw || plan?.baseUrl || preset.defaultBaseUrl).trim().replace(/\/+$/, "");
}

export function resolveEffectiveKeyHint(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): string {
  const plan = getProviderPlan(preset, creds);
  return plan?.keyHint ?? preset.keyHint;
}

export function resolveEffectivePlanHeaders(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): Record<string, string> {
  const plan = getProviderPlan(preset, creds);
  return plan?.extraHeaders ? { ...plan.extraHeaders } : {};
}

export function hasCredentialsAuth(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): boolean {
  if (preset.id === "custom") return true;
  if (isProviderUsingOAuth(preset, creds)) {
    return isOAuthProviderConnected(preset.id);
  }
  return Boolean(creds?.apiKey?.trim());
}

export function hasProviderAuth(providerId: string): boolean {
  const { preset, creds } = getProviderCreds(providerId);
  return hasCredentialsAuth(preset, creds);
}

export type { NetworkProxyConfig, NetworkProxyMode };

export const DEFAULT_NETWORK_CONFIG: NetworkProxyConfig = {
  mode: "system",
  proxyUrl: "",
  noProxy: "localhost, 127.0.0.1, ::1, *.local",
};

export interface HaloSettings {
  activeProviderId: string;
  providers: Record<string, ProviderCredentials>;
  modelSlots: ModelSlotsConfig;
  localTtsVoice: string;
  localAsrEngine: LocalAsrEngine;
  localDialectStyleEnabled: boolean;
  /** Primary operating mode: `"execution"` (default fast desktop execution, no TTS wait) vs `"voice"` (eye-hand-mouth spoken narration). */
  interactionMode: InteractionMode;
  interactionModeMigrated?: boolean;
  /** Backwards-compatible mirror of `interactionMode === "voice"`. */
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
  network: NetworkProxyConfig;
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

export function catalogCacheKey(providerId: string, planId?: string): string {
  const cleanPlan = planId?.trim();
  return cleanPlan ? `${providerId}:${cleanPlan}` : providerId;
}

export function setFetchedProviderModels(
  providerId: string,
  models: ModelCatalogEntry[],
  planId?: string,
): void {
  const key = catalogCacheKey(providerId, planId);
  fetchedProviderModels.update((prev) => ({
    ...prev,
    [key]: models,
    // Keep bare providerId mirrored when no planId is supplied for backward compatibility
    ...(!planId ? { [providerId]: models } : {}),
  }));
}

export function getFetchedModelsForProvider(
  providerId: string,
  planId?: string,
): ModelCatalogEntry[] {
  const map = fetchedProviderModels();
  const effectivePlan = planId ?? settings().providers[providerId]?.planId;
  if (effectivePlan && map[catalogCacheKey(providerId, effectivePlan)]) {
    return map[catalogCacheKey(providerId, effectivePlan)]!;
  }
  return map[providerId] ?? [];
}

export function inferModelCapabilities(
  providerId: string,
  modelId: string,
  _supportedMethods?: string[],
  apiCreated?: number | string | null,
): ModelCatalogEntry {
  const clean = modelId.trim();
  const low = clean.toLowerCase();
  const liveMeta = lookupOpenRouterMetadata(clean, providerId);

  const isTextOnly =
    liveMeta !== null
      ? !liveMeta.vision
      : TEXT_ONLY_MODELS.has(clean) ||
        low.includes("deepseek-chat") ||
        low.includes("deepseek-reasoner") ||
        low.includes("deepseek-v4-pro") ||
        low.includes("text-01") ||
        low.includes("qwen-turbo") ||
        low.includes("glm-4-flash") ||
        (providerId === "zhipu" && low === "glm-4.6") ||
        (low.includes("-lite") && !low.includes("seed-2") && !low.includes("gemini-"));

  const isVision = !isTextOnly;
  const isTools = liveMeta ? liveMeta.tools : true;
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

  const decisionOnly = isDecisionOnlyModel(providerId, clean);
  const preset = PROVIDERS.find((p) => p.id === providerId);
  const effectiveProtocol = preset
    ? resolveEffectiveProtocol(preset, settings().providers[providerId])
    : "openai";
  const decEval = evaluateDecisionModelEligibility({
    providerId,
    protocol: effectiveProtocol,
    modelId: clean,
  });
  const isMediaOnly = MEDIA_OR_NON_DECISION_MODEL_RE.test(clean);
  const releasedAt =
    liveMeta && liveMeta.createdMs > 0
      ? liveMeta.createdMs
      : inferModelReleaseTimestamp(clean, apiCreated);
  return {
    id: clean,
    releasedAt,
    capabilities: {
      vision: decisionOnly || isMediaOnly ? false : isVision,
      tools: !decisionOnly && !isMediaOnly && isTools,
      background: decisionOnly || isMediaOnly ? false : isBackground,
      decision: decEval.supported,
      decisionVision: decisionOnly ? !low.includes("1.13") : !isMediaOnly && isVision,
    },
    source: "fetched",
  };
}

export function getMergedCatalogForProvider(
  providerId: string,
  planId?: string,
): ModelCatalogEntry[] {
  const preset = PROVIDERS.find((p) => p.id === providerId);
  const activePlanId = planId ?? settings().providers[providerId]?.planId;
  const builtin = preset?.catalogModels ?? [];
  const fetched = getFetchedModelsForProvider(providerId, activePlanId);
  const liveOpenRouter = openRouterCatalogState().byProvider[providerId] ?? [];

  if (fetched.length === 0 && liveOpenRouter.length === 0) {
    return sortCatalogByReleaseDate(builtin);
  }

  // Authoritative plan/subscription/gateway catalog mode:
  // When a subscription (`openai:chatgpt_oauth`, `github_copilot`), coding plan, or gateway has
  // fetched its real live `/models` list, treat THAT list as authoritative (enriched with real
  // OpenRouter vision/tools/release metadata) so users never see API-only models that the active
  // subscription or plan will reject.
  if (fetched.length > 0 && hasAuthoritativeFetchedCatalog(preset, activePlanId)) {
    const orById = new Map<string, ModelCatalogEntry>();
    for (const orItem of liveOpenRouter) {
      orById.set(orItem.id.toLowerCase(), orItem);
    }
    const enriched = fetched.map((f) => {
      const orHit = orById.get(f.id.toLowerCase());
      const meta = lookupOpenRouterMetadata(f.id, providerId);
      if (!orHit && !meta) return f;
      return {
        ...f,
        label: f.label ?? orHit?.label,
        releasedAt:
          f.releasedAt && f.releasedAt > 0
            ? f.releasedAt
            : (orHit?.releasedAt ?? meta?.createdMs ?? f.releasedAt),
        capabilities: {
          ...f.capabilities,
          vision: f.capabilities.vision ?? orHit?.capabilities.vision ?? meta?.vision ?? true,
          tools: orHit?.capabilities.tools ?? meta?.tools ?? f.capabilities.tools,
          decisionVision:
            orHit?.capabilities.decisionVision ?? meta?.vision ?? f.capabilities.decisionVision,
        },
      };
    });
    return sortCatalogByReleaseDate(enriched);
  }

  // When OpenRouter's live registry has synced for this provider, treat live data (direct `/models`
  // enriched with OpenRouter metadata + OpenRouter mapped entries) as the dynamic source of truth,
  // while preserving dedicated native decision-only models (`gemini-decision-*`, `jev-*`) and
  // any built-in fallback IDs for providers whose direct APIs use custom date-pinned slugs (Doubao).
  if (liveOpenRouter.length > 0) {
    const byId = new Map<string, ModelCatalogEntry>();

    // 1. Base layer: live OpenRouter entries mapped safely to this provider
    for (const orItem of liveOpenRouter) {
      byId.set(orItem.id.toLowerCase(), orItem);
    }

    // 2. Direct provider `/models` (fetched with user's API key): authoritative IDs, enriched with
    //    real OpenRouter vision/tools/timestamp metadata where matched
    for (const f of fetched) {
      const key = f.id.toLowerCase();
      const existing = byId.get(key);
      if (existing) {
        byId.set(key, {
          ...f,
          label: f.label ?? existing.label,
          releasedAt:
            f.releasedAt && f.releasedAt > 0 ? f.releasedAt : existing.releasedAt,
          capabilities: {
            ...f.capabilities,
            vision: existing.capabilities.vision,
            tools: existing.capabilities.tools,
            decisionVision: existing.capabilities.decisionVision ?? f.capabilities.decisionVision,
          },
        });
      } else {
        byId.set(key, f);
      }
    }

    // 3. Preserve dedicated native decision-only models (`gemini-decision-*`, `typesafe/jev-latest`)
    //    and Ark date-pinned fallback slugs not present on OpenRouter's public chat list.
    for (const b of builtin) {
      const key = b.id.toLowerCase();
      if (byId.has(key)) continue;
      if (isDecisionOnlyModel(providerId, b.id) || providerId === "doubao") {
        byId.set(key, b);
      }
    }

    return sortCatalogByReleaseDate([...byId.values()]);
  }

  // Offline / pre-sync fallback: merge builtin + direct fetched
  const fetchedById = new Map<string, ModelCatalogEntry>();
  for (const item of fetched) {
    fetchedById.set(item.id.toLowerCase(), item);
  }

  const seen = new Set<string>();
  const merged: ModelCatalogEntry[] = [];
  for (const b of builtin) {
    const key = b.id.toLowerCase();
    seen.add(key);
    const f = fetchedById.get(key);
    merged.push({
      ...b,
      releasedAt:
        f?.releasedAt && f.releasedAt > 0
          ? f.releasedAt
          : (b.releasedAt ?? inferModelReleaseTimestamp(b.id)),
    });
  }
  for (const f of fetched) {
    const key = f.id.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(f);
    }
  }
  return sortCatalogByReleaseDate(merged);
}

export function evaluateProviderForRole(
  preset: ProviderPreset,
  role: ModelRoleId,
): { supported: boolean; reason?: string } {
  if (preset.protocol === "jev" && role !== "decision") {
    return { supported: false, reason: "仅用于快速决策" };
  }
  return { supported: true };
}

export function evaluateModelForRole(
  preset: ProviderPreset,
  entry: ModelCatalogEntry,
  role: ModelRoleId,
  creds?: Partial<ProviderCredentials>,
): { supported: boolean; reason?: string } {
  const effectiveProtocol = resolveEffectiveProtocol(
    preset,
    creds ?? settings().providers[preset.id],
  );
  if (role === "decision") {
    const evalRes = evaluateDecisionModelEligibility({
      providerId: preset.id,
      protocol: effectiveProtocol,
      modelId: entry.id,
    });
    if (!evalRes.supported) {
      return { supported: false, reason: evalRes.reason ?? "不适合快速决策" };
    }
    if (entry.capabilities.decision === false) {
      return { supported: false, reason: "不适合快速决策" };
    }
    return { supported: true };
  }

  if (preset.protocol === "jev" || isDecisionOnlyModel(preset.id, entry.id)) {
    return { supported: false, reason: "仅用于快速决策" };
  }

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

function buildDefaultDecisionSlot(preferredProviderId?: string): DecisionSlotConfig {
  const preferred = preferredProviderId
    ? PROVIDERS.find((p) => p.id === preferredProviderId)
    : undefined;
  const providerId = preferred?.id ?? DEFAULT_DECISION_PROVIDER_ID;
  const model =
    preferred?.defaultDecisionModel ||
    preferred?.defaultBackgroundModel ||
    preferred?.defaultModel ||
    DEFAULT_DECISION_MODEL_ID;
  return {
    enabled: false,
    providerId,
    model,
    minConfidence: DEFAULT_DECISION_MIN_CONFIDENCE,
    timeoutMs: DEFAULT_DECISION_TIMEOUT_MS,
  };
}

function buildDefaultModelSlots(): ModelSlotsConfig {
  return {
    control: {
      providerId: "openai",
      model: DEFAULT_CONTROL_MODEL_ID,
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.control,
      fastThinkingLevel: DEFAULT_CONTROL_FAST_THINKING_LEVEL,
    },
    decision: buildDefaultDecisionSlot(),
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
      ...(p.plans?.[0]?.id ? { planId: p.plans[0].id } : {}),
    };
  }
  return {
    activeProviderId: "openai",
    providers,
    modelSlots: buildDefaultModelSlots(),
    localTtsVoice: "Vivian",
    localAsrEngine: "sensevoice",
    localDialectStyleEnabled: true,
    interactionMode: "execution",
    interactionModeMigrated: true,
    autoSpeakOutcome: false,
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
    network: { ...DEFAULT_NETWORK_CONFIG },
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
  const providerKnown = Boolean(raw?.providerId && PROVIDERS.some((p) => p.id === raw.providerId));
  const providerId = providerKnown ? raw!.providerId! : fallback.providerId;
  const preset = PROVIDERS.find((p) => p.id === providerId) ?? PROVIDERS[0];
  // When a saved provider was removed (e.g. rolled back from `local_mlx`), NEVER keep its
  // foreign model ID (like `Qwen3.5-4B-MLX-4bit`) against the fallback cloud provider.
  const rawModel =
    providerKnown && typeof raw?.model === "string" && raw.model.trim()
      ? raw.model.trim()
      : fallback.model;
  // Auto-migrate deprecated `deepseek-v4` alias to official DeepSeek V4.1 Flash ID `deepseek-flash`
  const model =
    preset.id === "deepseek" && rawModel.toLowerCase() === "deepseek-v4"
      ? "deepseek-flash"
      : rawModel;
  const thinkingLevel = raw?.thinkingLevel
    ? normalizeThinkingLevel(raw.thinkingLevel)
    : (fallback.thinkingLevel ?? DEFAULT_SLOT_THINKING_LEVELS[role]);
  if (role === "control") {
    const fastThinkingLevel = raw?.fastThinkingLevel
      ? normalizeThinkingLevel(raw.fastThinkingLevel)
      : (fallback.fastThinkingLevel ?? DEFAULT_CONTROL_FAST_THINKING_LEVEL);
    return { providerId: preset.id, model, thinkingLevel, fastThinkingLevel };
  }
  return { providerId: preset.id, model, thinkingLevel };
}

function sanitizeDecisionSlot(
  raw: Partial<DecisionSlotConfig> | undefined,
  fallback: DecisionSlotConfig,
  providersMap?: Record<string, ProviderCredentials>,
): DecisionSlotConfig {
  const providerKnown = Boolean(raw?.providerId && PROVIDERS.some((p) => p.id === raw.providerId));
  const providerId = providerKnown ? raw!.providerId! : fallback.providerId;
  const preset = PROVIDERS.find((p) => p.id === providerId) ?? PROVIDERS[0];
  const effectiveProtocol = resolveEffectiveProtocol(preset, providersMap?.[preset.id]);
  const candidateModel =
    providerKnown && typeof raw?.model === "string" && raw.model.trim()
      ? raw.model.trim()
      : "";
  const candidateEligible = candidateModel
    ? evaluateDecisionModelEligibility({
        providerId: preset.id,
        protocol: effectiveProtocol,
        modelId: candidateModel,
      }).supported
    : false;
  const model = candidateEligible
    ? candidateModel
    : preset.defaultDecisionModel || preset.defaultBackgroundModel || preset.defaultModel || fallback.model;
  return {
    enabled: typeof raw?.enabled === "boolean" ? raw.enabled : fallback.enabled,
    providerId: preset.id,
    model,
    minConfidence: normalizeDecisionConfidence(raw?.minConfidence ?? fallback.minConfidence),
    timeoutMs: normalizeDecisionTimeoutMs(raw?.timeoutMs ?? fallback.timeoutMs),
  };
}

function migrateLegacyModelSlots(
  activeId: string,
  providers: Record<string, ProviderCredentials>,
): ModelSlotsConfig {
  const defaults = buildDefaultModelSlots();
  const activePreset = PROVIDERS.find((p) => p.id === activeId);
  const activeCreds = providers[activeId];
  const hasActiveAuth = Boolean(activePreset && hasCredentialsAuth(activePreset, activeCreds));

  let control = defaults.control;
  if (activePreset && activePreset.protocol !== "jev" && hasActiveAuth && activeCreds?.model.trim()) {
    control = { providerId: activeId, model: activeCreds.model.trim() };
  }

  let background = defaults.background;
  if (activePreset && activePreset.protocol !== "jev" && hasActiveAuth) {
    const bgModel =
      activeCreds?.backgroundModel.trim() ||
      activePreset.defaultBackgroundModel ||
      activeCreds?.model.trim() ||
      DEFAULT_BACKGROUND_MODEL_ID;
    background = { providerId: activeId, model: bgModel };
  }

  return { control, decision: buildDefaultDecisionSlot(), background };
}

export async function loadSettings(): Promise<void> {
  void hydrateOpenRouterCatalogCache();
  await loadOAuthSessions();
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
            const rawModel =
              typeof creds.model === "string" && creds.model.trim()
                ? creds.model.trim()
                : preset?.defaultModel ?? "";
            // Auto-migrate deprecated `deepseek-v4` alias to official DeepSeek V4.1 Flash ID `deepseek-flash`
            const migratedModel =
              id === "deepseek" && rawModel.toLowerCase() === "deepseek-v4"
                ? "deepseek-flash"
                : rawModel;
            const migratedBg =
              typeof creds.backgroundModel === "string" && creds.backgroundModel.trim()
                ? creds.backgroundModel.trim()
                : preset?.defaultBackgroundModel ?? "";
            const resolvedPlanId =
              preset?.plans && preset.plans.length > 0
                ? typeof creds.planId === "string" &&
                  preset.plans.some((pl) => pl.id === creds.planId)
                  ? creds.planId
                  : inferPlanIdFromBaseUrl(preset, migratedUrl)
                : undefined;
            mergedProviders[id] = {
              ...mergedProviders[id],
              ...creds,
              model: migratedModel,
              backgroundModel: migratedBg,
              baseUrl: migratedUrl,
              visionEnabled: isVisionModel(migratedModel, id),
              thinkingLevel: normalizeThinkingLevel(creds.thinkingLevel),
              ...(resolvedPlanId ? { planId: resolvedPlanId } : {}),
            };
          }
        }
      }

      const firstConfiguredProviderId =
        PROVIDERS.find(
          (p) =>
            p.id !== "custom" &&
            p.protocol !== "jev" &&
            hasCredentialsAuth(p, mergedProviders[p.id]),
        )?.id ?? defaults.activeProviderId;
      const fallbackActivePreset =
        PROVIDERS.find((p) => p.id === firstConfiguredProviderId) ?? PROVIDERS[0];
      const fallbackActiveCreds = mergedProviders[fallbackActivePreset.id];
      const slotFallbacks: ModelSlotsConfig =
        firstConfiguredProviderId !== defaults.activeProviderId && fallbackActiveCreds
          ? {
              control: {
                providerId: fallbackActivePreset.id,
                model: fallbackActiveCreds.model.trim() || fallbackActivePreset.defaultModel,
                thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.control,
              },
              decision: buildDefaultDecisionSlot(fallbackActivePreset.id),
              background: {
                providerId: fallbackActivePreset.id,
                model:
                  fallbackActiveCreds.backgroundModel.trim() ||
                  fallbackActivePreset.defaultBackgroundModel ||
                  fallbackActiveCreds.model.trim() ||
                  fallbackActivePreset.defaultModel,
                thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.background,
              },
            }
          : defaults.modelSlots;

      const hadRemovedProvider =
        Boolean(parsed.activeProviderId && !mergedProviders[parsed.activeProviderId]) ||
        Boolean(
          parsed.modelSlots?.control?.providerId &&
            !PROVIDERS.some((p) => p.id === parsed.modelSlots?.control?.providerId),
        ) ||
        Boolean(
          parsed.modelSlots?.decision?.providerId &&
            !PROVIDERS.some((p) => p.id === parsed.modelSlots?.decision?.providerId),
        ) ||
        Boolean(
          parsed.modelSlots?.background?.providerId &&
            !PROVIDERS.some((p) => p.id === parsed.modelSlots?.background?.providerId),
        );

      const activeProviderId =
        parsed.activeProviderId && mergedProviders[parsed.activeProviderId]
          ? parsed.activeProviderId
          : firstConfiguredProviderId;

      const modelSlots: ModelSlotsConfig = parsed.modelSlots
        ? {
            control: sanitizeSlot(parsed.modelSlots.control, slotFallbacks.control, "control"),
            decision: sanitizeDecisionSlot(
              parsed.modelSlots.decision,
              slotFallbacks.decision ?? buildDefaultDecisionSlot(),
              mergedProviders,
            ),
            background: sanitizeSlot(
              parsed.modelSlots.background,
              slotFallbacks.background,
              "background",
            ),
          }
        : migrateLegacyModelSlots(activeProviderId, mergedProviders);

      const localTtsVoice =
        typeof parsed.localTtsVoice === "string" && parsed.localTtsVoice.trim()
          ? parsed.localTtsVoice.trim()
          : defaults.localTtsVoice;
      const interactionMode: InteractionMode =
        parsed.interactionMode === "voice" || parsed.interactionMode === "execution"
          ? parsed.interactionMode
          : "execution";

      settings.set({
        activeProviderId,
        providers: mergedProviders,
        modelSlots,
        localTtsVoice,
        localAsrEngine:
          parsed.localAsrEngine === "qwen" || parsed.localAsrEngine === "sensevoice"
            ? parsed.localAsrEngine
            : defaults.localAsrEngine,
        localDialectStyleEnabled:
          typeof parsed.localDialectStyleEnabled === "boolean"
            ? parsed.localDialectStyleEnabled
            : defaults.localDialectStyleEnabled,
        interactionMode,
        interactionModeMigrated: true,
        autoSpeakOutcome: interactionMode === "voice",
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
        network:
          parsed.network && typeof parsed.network === "object"
            ? {
                mode:
                  parsed.network.mode === "direct" || parsed.network.mode === "custom"
                    ? parsed.network.mode
                    : "system",
                proxyUrl:
                  typeof parsed.network.proxyUrl === "string" ? parsed.network.proxyUrl.trim() : "",
                noProxy:
                  typeof parsed.network.noProxy === "string"
                    ? parsed.network.noProxy.trim()
                    : DEFAULT_NETWORK_CONFIG.noProxy,
              }
            : { ...DEFAULT_NETWORK_CONFIG },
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
      if (hadRemovedProvider) {
        void Storage.setItem(STORAGE_KEY, JSON.stringify(settings())).catch(() => undefined);
      }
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
    ...(preset.plans?.[0]?.id ? { planId: preset.plans[0].id } : {}),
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
  fastThinkingLevel: ThinkingLevel;
} {
  const s = settings();
  if (role === "decision") {
    const dec = getDecisionProvider();
    return {
      preset: dec.preset,
      creds: dec.creds,
      model: dec.model,
      thinkingLevel: "minimal",
      fastThinkingLevel: "minimal",
    };
  }
  const slot = s.modelSlots?.[role];
  const fallbackPreset = PROVIDERS[0];
  const targetProviderId = slot?.providerId || s.activeProviderId || fallbackPreset.id;
  const { preset, creds } = getProviderCreds(targetProviderId);
  const slotThinkingLevel = normalizeThinkingLevel(
    slot?.thinkingLevel ?? DEFAULT_SLOT_THINKING_LEVELS[role],
  );
  const slotFastThinkingLevel = normalizeThinkingLevel(
    slot?.fastThinkingLevel ?? DEFAULT_CONTROL_FAST_THINKING_LEVEL,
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
      fastThinkingLevel: slotThinkingLevel,
    };
  }

  const model = (slot?.model || creds.model || preset.defaultModel).trim();
  return {
    preset,
    creds: {
      ...creds,
      model,
      visionEnabled: isVisionModel(model, preset.id),
      thinkingLevel: slotThinkingLevel,
    },
    model,
    thinkingLevel: slotThinkingLevel,
    fastThinkingLevel: slotFastThinkingLevel,
  };
}

export function getDecisionProvider(): {
  enabled: boolean;
  configured: boolean;
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  adapterMode: DecisionAdapterMode;
  minConfidence: number;
  timeoutMs: number;
  supportsVision: boolean;
} {
  const s = settings();
  const rawSlot = s.modelSlots?.decision ?? buildDefaultDecisionSlot();
  const { preset, creds } = getProviderCreds(rawSlot.providerId || DEFAULT_DECISION_PROVIDER_ID);
  const model = (
    rawSlot.model ||
    preset.defaultDecisionModel ||
    preset.defaultModel ||
    DEFAULT_DECISION_MODEL_ID
  ).trim();
  const hasAuth = hasCredentialsAuth(preset, creds);
  const catalogEntry = getMergedCatalogForProvider(preset.id).find(
    (m) => m.id.toLowerCase() === model.toLowerCase(),
  );
  const adapterMode = resolveDecisionAdapterMode({
    providerId: preset.id,
    protocol: resolveEffectiveProtocol(preset, creds),
    model,
  });
  const supportsVision =
    catalogEntry?.capabilities.decisionVision ??
    (adapterMode === "gemini_decisions"
      ? true
      : adapterMode === "jev_decisions"
        ? !model.toLowerCase().includes("1.13")
        : isVisionModel(model));
  return {
    enabled: Boolean(rawSlot.enabled),
    configured: Boolean(rawSlot.enabled && hasAuth && model),
    preset,
    creds: {
      ...creds,
      model,
      visionEnabled: supportsVision,
      thinkingLevel: "minimal",
    },
    model,
    adapterMode,
    minConfidence: normalizeDecisionConfidence(rawSlot.minConfidence),
    timeoutMs: normalizeDecisionTimeoutMs(rawSlot.timeoutMs),
    supportsVision,
  };
}

export function setDecisionSlotEnabled(enabled: boolean): void {
  const s = settings();
  const cur = s.modelSlots?.decision ?? buildDefaultDecisionSlot();
  void saveSettings({
    ...s,
    modelSlots: {
      ...s.modelSlots,
      decision: {
        ...cur,
        enabled: Boolean(enabled),
      },
    },
  });
}

export function setDecisionSlotOptions(patch: {
  minConfidence?: number;
  timeoutMs?: number;
}): void {
  const s = settings();
  const cur = s.modelSlots?.decision ?? buildDefaultDecisionSlot();
  void saveSettings({
    ...s,
    modelSlots: {
      ...s.modelSlots,
      decision: {
        ...cur,
        minConfidence:
          patch.minConfidence !== undefined
            ? normalizeDecisionConfidence(patch.minConfidence)
            : cur.minConfidence,
        timeoutMs:
          patch.timeoutMs !== undefined
            ? normalizeDecisionTimeoutMs(patch.timeoutMs)
            : cur.timeoutMs,
      },
    },
  });
}

export function getControlProvider(): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  thinkingLevel: ThinkingLevel;
  fastThinkingLevel: ThinkingLevel;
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

  if (role === "decision") {
    const curDecision = s.modelSlots?.decision ?? buildDefaultDecisionSlot();
    const curCreds = s.providers[preset.id] ?? getProviderCreds(preset.id).creds;
    void saveSettings({
      ...s,
      modelSlots: {
        ...s.modelSlots,
        decision: {
          ...curDecision,
          enabled: true,
          providerId: preset.id,
          model: cleanModel,
        },
      },
      // Never clobber a general provider's main control model when picking it as a decision slot;
      // only mirror `creds.model` for dedicated `jev` providers.
      providers:
        preset.protocol === "jev"
          ? {
              ...s.providers,
              [preset.id]: { ...curCreds, model: cleanModel },
            }
          : s.providers,
    });
    return;
  }

  const thinkingLevel = normalizeThinkingLevel(
    selection.thinkingLevel ?? s.modelSlots?.[role]?.thinkingLevel ?? DEFAULT_SLOT_THINKING_LEVELS[role],
  );
  const curCreds = s.providers[preset.id] ?? getProviderCreds(preset.id).creds;
  const credPatch: Partial<ProviderCredentials> =
    role === "background"
      ? { backgroundModel: cleanModel }
      : { model: cleanModel, visionEnabled: isVisionModel(cleanModel, preset.id) };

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
  if (role === "decision") return;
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

export function setControlFastThinkingLevel(fastThinkingLevel: ThinkingLevel): void {
  const s = settings();
  const normalized = normalizeThinkingLevel(fastThinkingLevel);
  const currentSlot = s.modelSlots?.control ?? buildDefaultModelSlots().control;
  void saveSettings({
    ...s,
    modelSlots: {
      ...s.modelSlots,
      control: {
        ...currentSlot,
        fastThinkingLevel: normalized,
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

export function setProviderPlan(providerId: string, planId: string): void {
  const s = settings();
  const preset = PROVIDERS.find((p) => p.id === providerId);
  if (!preset?.plans || preset.plans.length === 0) return;
  const target = preset.plans.find((p) => p.id === planId);
  if (!target) return;

  const current = s.providers[providerId] ?? getProviderCreds(providerId).creds;
  const curBase = current.baseUrl.trim().replace(/\/+$/, "").toLowerCase();
  const matchesKnownPlan =
    !curBase ||
    curBase === preset.defaultBaseUrl.trim().replace(/\/+$/, "").toLowerCase() ||
    preset.plans.some((p) => p.baseUrl.trim().replace(/\/+$/, "").toLowerCase() === curBase);

  const patch: Partial<ProviderCredentials> = {
    planId: target.id,
    ...(matchesKnownPlan && target.authKind === "api_key" ? { baseUrl: target.baseUrl } : {}),
  };
  updateProviderCredentials(providerId, patch);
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

export function setLocalAsrEngine(localAsrEngine: LocalAsrEngine): void {
  const s = settings();
  void saveSettings({ ...s, localAsrEngine });
}

export function setLocalDialectStyleEnabled(localDialectStyleEnabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, localDialectStyleEnabled });
}

export function isVoiceInteractionMode(s: HaloSettings = settings()): boolean {
  return s.interactionMode === "voice";
}

export function setInteractionMode(interactionMode: InteractionMode): void {
  const s = settings();
  void saveSettings({
    ...s,
    interactionMode,
    interactionModeMigrated: true,
    autoSpeakOutcome: interactionMode === "voice",
  });
}

export function setAutoSpeakOutcome(autoSpeakOutcome: boolean): void {
  setInteractionMode(autoSpeakOutcome ? "voice" : "execution");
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

export function setNetworkConfig(patch: Partial<NetworkProxyConfig>): void {
  const s = settings();
  const prev = s.network ?? DEFAULT_NETWORK_CONFIG;
  const next: NetworkProxyConfig = {
    mode:
      patch.mode === "direct" || patch.mode === "custom" || patch.mode === "system"
        ? patch.mode
        : prev.mode,
    proxyUrl: typeof patch.proxyUrl === "string" ? patch.proxyUrl.trim() : prev.proxyUrl,
    noProxy: typeof patch.noProxy === "string" ? patch.noProxy.trim() : prev.noProxy,
  };
  void saveSettings({ ...s, network: next });
  void Native.setNetworkConfig(next).catch(() => undefined);
}
