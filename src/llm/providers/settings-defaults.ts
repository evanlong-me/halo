import {
  DEFAULT_DECISION_MIN_CONFIDENCE,
  DEFAULT_DECISION_MODEL_ID,
  DEFAULT_DECISION_PROVIDER_ID,
  DEFAULT_DECISION_TIMEOUT_MS,
  normalizeDecisionConfidence,
  normalizeDecisionTimeoutMs,
  type DecisionSlotConfig,
} from "../decision/types";
import { evaluateDecisionModelEligibility } from "../decision/eligibility";
import { DEFAULT_BACKGROUND_MODEL_ID, DEFAULT_CONTROL_MODEL_ID, getProviderPreset, PROVIDERS, type ProviderPreset } from "./registry";
import { DEFAULT_LIVE_TOGGLE_HOTKEY, DEFAULT_PTT_HOTKEY, DEFAULT_STOP_BACK_HOTKEY, DEFAULT_WINDOW_TOGGLE_HOTKEY } from "../../app/hotkeys";
import { normalizeThinkingLevel } from "./capabilities";
import { hasCredentialsAuth, resolveEffectiveProtocol } from "./credentials";
import {
  DEFAULT_CONTROL_FAST_THINKING_LEVEL,
  DEFAULT_NETWORK_CONFIG,
  DEFAULT_SLOT_THINKING_LEVELS,
  DEFAULT_WEBDAV_CONFIG,
  type HaloSettings,
  type ModelRoleId,
  type ModelSlotSelection,
  type ModelSlotsConfig,
  type ProviderCredentials,
} from "./types";

export function buildDefaultDecisionSlot(preferredProviderId?: string): DecisionSlotConfig {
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

export function buildDefaultModelSlots(): ModelSlotsConfig {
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

export function buildDefaultSettings(): HaloSettings {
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
    language: "system",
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
    webdav: { ...DEFAULT_WEBDAV_CONFIG },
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


export function sanitizeSlot(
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

export function sanitizeDecisionSlot(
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

export function migrateLegacyModelSlots(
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

