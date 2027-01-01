import { openUrl } from "nsh";
import { playSfx } from "../../../agent/voice/sfx";
import { L, localizeLabel } from "../../../i18n";
import { fetchProviderModels, testConnection, warmUpProviderTls } from "../../../llm/protocol";
import {
  importCodexLocalAuth,
  resolveOAuthRequestAuth,
  signOutOAuthProvider,
  startGitHubCopilotDeviceLogin,
  startOpenAiOAuthLogin,
  type OAuthProviderId,
} from "../../../llm/auth/oauth";
import {
  catalogCacheKey,
  evaluateDecisionModelEligibility,
  evaluateModelForRole,
  evaluateProviderForRole,
  getActiveProvider,
  getControlProvider,
  getMergedCatalogForProvider,
  getProviderCreds,
  hasCredentialsAuth,
  hasProviderAuth,
  hasPublicModelsEndpoint,
  inferModelReleaseTimestamp,
  PROVIDERS,
  resolveEffectiveProtocol,
  setModelSlot,
  setProviderPlan,
  settings,
  syncOpenRouterCatalog,
  updateActiveCredentials,
  type ModelCatalogEntry,
  type ModelRoleId,
  type ProviderCredentials,
  type ProviderPreset,
} from "../../../llm/providers";
import { Native } from "../../../native";

export function isLocalEndpointUrl(url: string): boolean {
  const clean = url.trim().toLowerCase();
  return (
    clean.startsWith("http://127.0.0.1") ||
    clean.startsWith("http://localhost") ||
    clean.startsWith("http://[::1]")
  );
}

/** Accurate UI readiness for `custom` (avoids falsely showing "已配置" when completely empty). */
export function isCustomProviderReady(creds: ProviderCredentials | undefined): boolean {
  if (!creds) return false;
  const baseUrl = creds.baseUrl.trim();
  if (!baseUrl) return false;
  if (isLocalEndpointUrl(baseUrl)) return true;
  return Boolean(creds.apiKey.trim() || creds.model.trim());
}

export function isAgentProviderReady(providerId: string): boolean {
  if (providerId === "custom") {
    return isCustomProviderReady(settings().providers.custom);
  }
  return hasProviderAuth(providerId);
}

export function getSortedProvidersForRole(role: ModelRoleId): ProviderPreset[] {
  const supportedReady: ProviderPreset[] = [];
  const supportedUnauthed: ProviderPreset[] = [];
  const unsupported: ProviderPreset[] = [];
  for (const p of PROVIDERS) {
    if (evaluateProviderForRole(p, role).supported) {
      if (isAgentProviderReady(p.id)) {
        supportedReady.push(p);
      } else {
        supportedUnauthed.push(p);
      }
    } else {
      unsupported.push(p);
    }
  }
  return [...supportedReady, ...supportedUnauthed, ...unsupported];
}

export function getFilteredModelsForRole(
  providerId: string,
  role: ModelRoleId,
  rawQuery: string,
): Array<{ entry: ModelCatalogEntry; supported: boolean; reason?: string }> {
  const { preset, creds } = getProviderCreds(providerId);
  const effectiveProtocol = resolveEffectiveProtocol(preset, creds);
  const q = rawQuery.trim().toLowerCase();
  const merged = getMergedCatalogForProvider(providerId, creds.planId);
  const matched = q
    ? merged.filter(
        (m) =>
          m.id.toLowerCase().includes(q) ||
          (m.label?.toLowerCase().includes(q) ?? false) ||
          preset.shortName.toLowerCase().includes(q) ||
          preset.name.toLowerCase().includes(q),
      )
    : merged;

  const mapped = matched.map((entry) => {
    const evalRes = evaluateModelForRole(preset, entry, role, creds);
    const decisionTier =
      role === "decision"
        ? evaluateDecisionModelEligibility({
            providerId: preset.id,
            protocol: effectiveProtocol,
            modelId: entry.id,
          }).tier
        : 0;
    return { entry, supported: evalRes.supported, reason: evalRes.reason, decisionTier };
  });

  mapped.sort((a, b) => {
    if (a.supported !== b.supported) return a.supported ? -1 : 1;
    if (role === "decision" && b.decisionTier !== a.decisionTier) {
      return b.decisionTier - a.decisionTier;
    }
    const ta = a.entry.releasedAt ?? inferModelReleaseTimestamp(a.entry.id);
    const tb = b.entry.releasedAt ?? inferModelReleaseTimestamp(b.entry.id);
    if (tb !== ta) return tb - ta;
    return a.entry.id.localeCompare(b.entry.id);
  });
  return mapped;
}

export interface AgentSettingsActionDeps {
  autoFetchedProviders: Set<string>;
  pickerProviderId: () => string;
  testing: { set: (v: boolean) => void };
  testResult: { set: (v: { ok: boolean; text: string } | null) => void };
  fetchingModels: { set: (v: boolean) => void };
  fetchingCustomModels: { set: (v: boolean) => void };
  oauthBusy: { set: (v: boolean) => void };
  copiedDeviceCode: { set: (v: boolean) => void };
}

export function createAgentSettingsActions(deps: AgentSettingsActionDeps) {
  const {
    autoFetchedProviders,
    pickerProviderId,
    testing,
    testResult,
    fetchingModels,
    fetchingCustomModels,
    oauthBusy,
    copiedDeviceCode,
  } = deps;

  const maybeAutoFetchProvider = (providerId: string) => {
    if (!autoFetchedProviders.has("__openrouter_catalog__")) {
      autoFetchedProviders.add("__openrouter_catalog__");
      void syncOpenRouterCatalog().catch(() => {
        autoFetchedProviders.delete("__openrouter_catalog__");
      });
    }
    const { preset, creds } = getProviderCreds(providerId);
    const cacheKey = catalogCacheKey(providerId, creds.planId);
    if (autoFetchedProviders.has(cacheKey)) return;
    const canFetchDirect =
      providerId !== "custom" &&
      (hasCredentialsAuth(preset, creds) || hasPublicModelsEndpoint(preset, creds.planId));
    if (!canFetchDirect) return;
    autoFetchedProviders.add(cacheKey);
    void fetchProviderModels(preset, creds).catch(() => {
      autoFetchedProviders.delete(cacheKey);
    });
  };

  const clearAutoFetchForProvider = (providerId: string) => {
    for (const key of [...autoFetchedProviders]) {
      if (key === providerId || key.startsWith(`${providerId}:`)) {
        autoFetchedProviders.delete(key);
      }
    }
  };

  const refreshModelsForPicker = async () => {
    const pid = pickerProviderId();
    const { preset, creds } = getProviderCreds(pid);
    fetchingModels.set(true);
    testResult.set(null);
    try {
      const list = await fetchProviderModels(preset, creds, undefined, { forceOpenRouter: true });
      playSfx("done");
      const viaOpenRouter =
        pid === "openrouter" ||
        (!hasCredentialsAuth(preset, creds) && !hasPublicModelsEndpoint(preset, creds.planId));
      testResult.set({
        ok: true,
        text: viaOpenRouter
          ? L(
              `已从 OpenRouter 同步 ${preset.shortName} 的 ${list.length} 个模型`,
              `Synced ${list.length} ${localizeLabel(preset.shortName)} models from OpenRouter`,
            )
          : L(
              `已同步 ${preset.shortName} 的 ${list.length} 个可用模型`,
              `Synced ${list.length} available ${localizeLabel(preset.shortName)} models`,
            ),
      });
    } catch (err) {
      playSfx("error");
      testResult.set({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      fetchingModels.set(false);
    }
  };

  const fetchCustomModelsList = async () => {
    const { preset, creds } = getProviderCreds("custom");
    if (!creds.baseUrl.trim()) {
      testResult.set({
        ok: false,
        text: L(
          "请先填写自定义接口地址（以 https:// 或 http:// 开头）",
          "Enter a custom base URL starting with https:// or http://",
        ),
      });
      playSfx("error");
      return;
    }
    fetchingCustomModels.set(true);
    testResult.set(null);
    try {
      const list = await fetchProviderModels(preset, creds);
      if (list.length > 0 && !creds.model.trim()) {
        updateActiveCredentials({ model: list[0].id });
        if (settings().modelSlots.control.providerId === "custom") {
          setModelSlot("control", { providerId: "custom", model: list[0].id });
        }
      }
      playSfx("done");
      testResult.set({
        ok: true,
        text:
          list.length > 0
            ? L(`已拉取 ${list.length} 个可用模型`, `Fetched ${list.length} available models`)
            : L(
                "接口未返回模型列表，可直接手动填写模型名称",
                "Endpoint returned no model list — enter a model name manually",
              ),
      });
    } catch (err) {
      playSfx("error");
      testResult.set({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      fetchingCustomModels.set(false);
    }
  };

  const selectPlanForActive = (planId: string) => {
    const pid = getActiveProvider().preset.id;
    setProviderPlan(pid, planId);
    clearAutoFetchForProvider(pid);
    const { preset, creds } = getActiveProvider();
    warmUpProviderTls(preset, creds);
    maybeAutoFetchProvider(pid);
    testResult.set(null);
    playSfx("confirm");
  };

  const runOAuthSignIn = async (providerId: OAuthProviderId) => {
    oauthBusy.set(true);
    testResult.set(null);
    copiedDeviceCode.set(false);
    playSfx("send");
    try {
      const res =
        providerId === "openai"
          ? await startOpenAiOAuthLogin()
          : await startGitHubCopilotDeviceLogin();
      playSfx(res.ok ? "done" : "error");
      testResult.set({ ok: res.ok, text: res.message });
      if (res.ok) {
        clearAutoFetchForProvider(providerId);
        maybeAutoFetchProvider(providerId);
      }
    } finally {
      oauthBusy.set(false);
    }
  };

  const runImportCodexAuth = async () => {
    oauthBusy.set(true);
    testResult.set(null);
    playSfx("send");
    try {
      const res = await importCodexLocalAuth();
      playSfx(res.ok ? "done" : "error");
      testResult.set({ ok: res.ok, text: res.message });
      if (res.ok) {
        clearAutoFetchForProvider("openai");
        maybeAutoFetchProvider("openai");
      }
    } finally {
      oauthBusy.set(false);
    }
  };

  const runOAuthRefresh = async (providerId: OAuthProviderId) => {
    oauthBusy.set(true);
    testResult.set(null);
    playSfx("send");
    try {
      await resolveOAuthRequestAuth(providerId, { forceRefresh: true });
      const { preset, creds } = getProviderCreds(providerId);
      const list = await fetchProviderModels(preset, creds).catch(() => []);
      playSfx("done");
      testResult.set({
        ok: true,
        text:
          list.length > 0
            ? L(
                `登录态已刷新 · 已同步 ${list.length} 个模型`,
                `Session refreshed · synced ${list.length} models`,
              )
            : L("登录态已刷新", "Session refreshed"),
      });
    } catch (err) {
      playSfx("error");
      testResult.set({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      oauthBusy.set(false);
    }
  };

  const runOAuthSignOut = async (providerId: OAuthProviderId) => {
    await signOutOAuthProvider(providerId);
    clearAutoFetchForProvider(providerId);
    testResult.set({ ok: true, text: L("已退出订阅账号", "Signed out of subscription") });
    playSfx("confirm");
  };

  const copyAndOpenDeviceFlow = async (code: string, url: string) => {
    try {
      await Native.clipboardWrite(code);
      copiedDeviceCode.set(true);
    } catch {
      // Clipboard best-effort
    }
    try {
      await Native.openTarget({ url });
    } catch {
      openUrl(url);
    }
    playSfx("confirm");
  };

  const runTest = async () => {
    const { preset, creds } = getActiveProvider();
    if (preset.id === "custom" && !creds.baseUrl.trim()) {
      testResult.set({
        ok: false,
        text: L(
          "请先填写接口地址（例如 https://your-relay.com/v1）",
          "Enter a base URL first (e.g. https://your-relay.com/v1)",
        ),
      });
      playSfx("error");
      return;
    }
    testing.set(true);
    testResult.set(null);
    playSfx("send");
    try {
      const ctrl = getControlProvider();
      const modelToTest =
        preset.id === "custom"
          ? creds.model.trim() ||
            (ctrl.preset.id === "custom" ? ctrl.model.trim() : "") ||
            undefined
          : ctrl.preset.id === preset.id && ctrl.model.trim()
            ? ctrl.model.trim()
            : undefined;
      const res = await testConnection(preset, creds, modelToTest);
      playSfx(res.ok ? "done" : "error");
      if (res.ok) {
        clearAutoFetchForProvider(preset.id);
        maybeAutoFetchProvider(preset.id);
      }
      testResult.set({
        ok: res.ok,
        text: res.ok
          ? L(`连接成功 · ${res.latencyMs}ms`, `Connected · ${res.latencyMs}ms`)
          : res.message,
      });
    } finally {
      testing.set(false);
    }
  };

  return {
    maybeAutoFetchProvider,
    clearAutoFetchForProvider,
    refreshModelsForPicker,
    fetchCustomModelsList,
    selectPlanForActive,
    runOAuthSignIn,
    runImportCodexAuth,
    runOAuthRefresh,
    runOAuthSignOut,
    copyAndOpenDeviceFlow,
    runTest,
  };
}
