import type { NetworkProxyConfig, NetworkProxyMode, PttHotkeyConfig } from "../../native";
import { L, type AppLanguage } from "../../i18n";
import type { DecisionAdapterMode, DecisionSlotConfig } from "../decision/types";
import type { ModelCatalogEntry, ProviderPlanOption, ProviderPreset, ProtocolKind } from "./registry";

export type { NetworkProxyConfig, NetworkProxyMode, DecisionAdapterMode, DecisionSlotConfig, AppLanguage };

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

export function getThinkingLevelLabel(level: ThinkingLevel): string {
  switch (level) {
    case "minimal":
      return L("极速", "Minimal");
    case "low":
      return L("轻度", "Low");
    case "medium":
      return L("均衡", "Medium");
    case "high":
      return L("深度", "High");
  }
}

export function getThinkingLevelOptions(): Array<{ value: ThinkingLevel; label: string }> {
  return [
    { value: "minimal", label: L("极速", "Minimal") },
    { value: "low", label: L("轻度", "Low") },
    { value: "medium", label: L("均衡", "Medium") },
    { value: "high", label: L("深度", "High") },
  ];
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


export interface WebDavSyncConfig {
  enabled: boolean;
  serverUrl: string;
  username: string;
  remotePath: string;
  autoSync: boolean;
  includeSecrets: boolean;
  syncMcp: boolean;
  syncMemory: boolean;
  lastSyncAt?: number;
  lastSyncAction?: "push" | "pull" | "auto";
  lastSyncRevision?: string;
  lastSyncError?: string;
}

export const DEFAULT_WEBDAV_CONFIG: WebDavSyncConfig = {
  enabled: false,
  serverUrl: "",
  username: "",
  remotePath: "/Halo",
  autoSync: false,
  includeSecrets: true,
  syncMcp: true,
  syncMemory: true,
};

export const DEFAULT_NETWORK_CONFIG: NetworkProxyConfig = {
  mode: "system",
  proxyUrl: "",
  noProxy: "localhost, 127.0.0.1, ::1, *.local",
  http3Enabled: false,
};

export interface HaloSettings {
  language: AppLanguage;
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
  webdav: WebDavSyncConfig;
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

export const STORAGE_KEY = "halo.settings.v1";
