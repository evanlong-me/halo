import { signal, Storage } from "nsh";
import { normalizeAppLanguage, syncAppLanguageSignal } from "../../i18n";
import { Native } from "../../native";
import { isOAuthProviderConnected, loadOAuthSessions } from "../auth/oauth";
import { DEFAULT_DECISION_MODEL_ID, normalizeDecisionConfidence, normalizeDecisionTimeoutMs } from "../decision/types";
import { hydrateOpenRouterCatalogCache } from "./openrouter";
import { getProviderPreset, PROVIDERS } from "./registry";
import { DEFAULT_LIVE_TOGGLE_HOTKEY, DEFAULT_PTT_HOTKEY, DEFAULT_STOP_BACK_HOTKEY, DEFAULT_WINDOW_TOGGLE_HOTKEY, formatHotkeySymbol } from "../../app/hotkeys";
import { isVisionModel, normalizeThinkingLevel } from "./capabilities";
import { getProviderPlan, hasCredentialsAuth, inferPlanIdFromBaseUrl } from "./credentials";
import {
  buildDefaultDecisionSlot,
  buildDefaultModelSlots,
  buildDefaultSettings,
  migrateLegacyModelSlots,
  sanitizeDecisionSlot,
  sanitizeSlot,
} from "./settings-defaults";
import {
  DEFAULT_CONTROL_FAST_THINKING_LEVEL,
  DEFAULT_NETWORK_CONFIG,
  DEFAULT_SLOT_THINKING_LEVELS,
  DEFAULT_WEBDAV_CONFIG,
  STORAGE_KEY,
  type HaloSettings,
  type InteractionMode,
  type ModelRoleId,
  type ModelSlotsConfig,
} from "./types";

export const settings = signal<HaloSettings>(buildDefaultSettings());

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
      const language = normalizeAppLanguage(parsed.language);
      syncAppLanguageSignal(language);

      settings.set({
        language,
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
                http3Enabled: parsed.network.http3Enabled === true,
              }
            : { ...DEFAULT_NETWORK_CONFIG },
        webdav:
          parsed.webdav && typeof parsed.webdav === "object"
            ? {
                enabled:
                  typeof parsed.webdav.enabled === "boolean"
                    ? parsed.webdav.enabled
                    : DEFAULT_WEBDAV_CONFIG.enabled,
                serverUrl:
                  typeof parsed.webdav.serverUrl === "string"
                    ? parsed.webdav.serverUrl.trim()
                    : DEFAULT_WEBDAV_CONFIG.serverUrl,
                username:
                  typeof parsed.webdav.username === "string"
                    ? parsed.webdav.username.trim()
                    : DEFAULT_WEBDAV_CONFIG.username,
                remotePath:
                  typeof parsed.webdav.remotePath === "string" && parsed.webdav.remotePath.trim()
                    ? parsed.webdav.remotePath.trim()
                    : DEFAULT_WEBDAV_CONFIG.remotePath,
                autoSync:
                  typeof parsed.webdav.autoSync === "boolean"
                    ? parsed.webdav.autoSync
                    : DEFAULT_WEBDAV_CONFIG.autoSync,
                includeSecrets:
                  typeof parsed.webdav.includeSecrets === "boolean"
                    ? parsed.webdav.includeSecrets
                    : DEFAULT_WEBDAV_CONFIG.includeSecrets,
                syncMcp:
                  typeof parsed.webdav.syncMcp === "boolean"
                    ? parsed.webdav.syncMcp
                    : DEFAULT_WEBDAV_CONFIG.syncMcp,
                syncMemory:
                  typeof parsed.webdav.syncMemory === "boolean"
                    ? parsed.webdav.syncMemory
                    : DEFAULT_WEBDAV_CONFIG.syncMemory,
                ...(typeof parsed.webdav.lastSyncAt === "number" &&
                Number.isFinite(parsed.webdav.lastSyncAt)
                  ? { lastSyncAt: parsed.webdav.lastSyncAt }
                  : {}),
                ...(parsed.webdav.lastSyncAction === "push" ||
                parsed.webdav.lastSyncAction === "pull" ||
                parsed.webdav.lastSyncAction === "auto"
                  ? { lastSyncAction: parsed.webdav.lastSyncAction }
                  : {}),
                ...(typeof parsed.webdav.lastSyncRevision === "string" &&
                parsed.webdav.lastSyncRevision
                  ? { lastSyncRevision: parsed.webdav.lastSyncRevision }
                  : {}),
                ...(typeof parsed.webdav.lastSyncError === "string" &&
                parsed.webdav.lastSyncError
                  ? { lastSyncError: parsed.webdav.lastSyncError }
                  : {}),
              }
            : { ...DEFAULT_WEBDAV_CONFIG },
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
const settingsSavedListeners = new Set<(next: HaloSettings, prev: HaloSettings) => void>();

export function onSettingsPersisted(
  fn: (next: HaloSettings, prev: HaloSettings) => void,
): () => void {
  settingsSavedListeners.add(fn);
  return () => {
    settingsSavedListeners.delete(fn);
  };
}

export function saveSettings(next: HaloSettings): Promise<void> {
  const prev = settings();
  const normalizedLang = normalizeAppLanguage(next.language);
  const normalizedNext =
    normalizedLang === next.language ? next : { ...next, language: normalizedLang };
  settings.set(normalizedNext);
  syncAppLanguageSignal(normalizedLang);
  for (const fn of settingsSavedListeners) {
    try {
      fn(normalizedNext, prev);
    } catch {
      // Non-fatal listener failure
    }
  }
  const serialized = JSON.stringify(normalizedNext);
  settingsPersistChain = settingsPersistChain
    .then(async () => {
      await Storage.setItem(STORAGE_KEY, serialized);
    })
    .catch((err) => {
      console.warn("Failed to save settings:", err);
    });
  return settingsPersistChain;
}

export { buildDefaultDecisionSlot, buildDefaultModelSlots, buildDefaultSettings, sanitizeSlot, sanitizeDecisionSlot };
