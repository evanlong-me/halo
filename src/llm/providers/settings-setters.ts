import { normalizeAppLanguage, syncAppLanguageSignal, type AppLanguage } from "../../i18n";
import { Native, type NetworkProxyConfig, type PttHotkeyConfig } from "../../native";
import { isVisionModel } from "./capabilities";
import { getProviderPlan } from "./credentials";
import { getProviderPreset, PROVIDERS } from "./registry";
import { saveSettings, settings } from "./settings-store";
import { getProviderCreds } from "./slots";
import {
  DEFAULT_NETWORK_CONFIG,
  DEFAULT_WEBDAV_CONFIG,
  type HaloSettings,
  type InteractionMode,
  type LocalAsrEngine,
  type ProviderCredentials,
  type WebDavSyncConfig,
} from "./types";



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

export function setLanguage(language: AppLanguage): void {
  const next = normalizeAppLanguage(language);
  syncAppLanguageSignal(next);
  const s = settings();
  void saveSettings({ ...s, language: next });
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
    proxyUrl: typeof patch.proxyUrl === "string" ? patch.proxyUrl : prev.proxyUrl,
    noProxy: typeof patch.noProxy === "string" ? patch.noProxy : prev.noProxy,
    http3Enabled:
      typeof patch.http3Enabled === "boolean" ? patch.http3Enabled : Boolean(prev.http3Enabled),
  };
  void saveSettings({ ...s, network: next });
  void Native.setNetworkConfig({
    ...next,
    proxyUrl: next.proxyUrl.trim(),
    noProxy: next.noProxy.trim(),
    http3Enabled: Boolean(next.http3Enabled),
  }).catch(() => undefined);
}

export function setWebDavConfig(patch: Partial<WebDavSyncConfig>): void {
  const s = settings();
  const prev = s.webdav ?? DEFAULT_WEBDAV_CONFIG;
  const next: WebDavSyncConfig = {
    ...prev,
    ...patch,
    serverUrl: typeof patch.serverUrl === "string" ? patch.serverUrl : prev.serverUrl,
    username: typeof patch.username === "string" ? patch.username : prev.username,
    remotePath: typeof patch.remotePath === "string" ? patch.remotePath : prev.remotePath,
  };
  void saveSettings({ ...s, webdav: next });
}

