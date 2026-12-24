import { openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import cpuIcon from "../../assets/icons/cpu.svg";
import { playSfx } from "../agent/sfx";
import { fetchProviderModels, testConnection, warmUpProviderTls } from "../llm/client";
import {
  cancelOAuthLogin,
  codexLocalAuthAvailable,
  importCodexLocalAuth,
  loadOAuthSessions,
  oauthSessions,
  resolveOAuthRequestAuth,
  signOutOAuthProvider,
  startGitHubCopilotDeviceLogin,
  startOpenAiOAuthLogin,
  type OAuthProviderId,
} from "../llm/oauth";
import {
  catalogCacheKey,
  evaluateDecisionModelEligibility,
  evaluateModelForRole,
  evaluateProviderForRole,
  getActiveProvider,
  getControlProvider,
  getDecisionProvider,
  getFetchedModelsForProvider,
  getMergedCatalogForProvider,
  getProviderCreds,
  getProviderForRole,
  getProviderPlan,
  hasCredentialsAuth,
  hasProviderAuth,
  hasPublicModelsEndpoint,
  inferModelReleaseTimestamp,
  isProviderUsingOAuth,
  PROVIDERS,
  resolveEffectiveKeyHint,
  resolveEffectiveProtocol,
  setActiveProviderId,
  setControlFastThinkingLevel,
  setDecisionSlotEnabled,
  setModelSlot,
  setModelSlotThinkingLevel,
  setProviderPlan,
  settings,
  syncOpenRouterCatalog,
  THINKING_LEVEL_OPTIONS,
  updateActiveCredentials,
  type ModelCatalogEntry,
  type ModelRoleId,
  type ProviderCredentials,
  type ProviderPreset,
} from "../llm/providers";
import { Native } from "../native";
import { DecisionSlotControls } from "./DecisionSlotControls";
import {
  KnowledgeAndProactiveSettingsSection,
  MemoryCompanionSettingsSection,
  SkillsAndMcpSettingsSection,
  WebSearchSettingsSection,
} from "./AssistantSettingsSections";
import {
  ChoiceChip,
  footerBarStyle,
  PageHeader,
  PillToggle,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  UIButton,
} from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

export type AgentSettingsTab = "model" | "memory" | "capabilities";

export interface AgentSettingsViewProps {
  activeTab: () => AgentSettingsTab;
  onChangeTab: (tab: AgentSettingsTab) => void;
  onBack: () => void;
  onSwitchToAppSettings: () => void;
}

const inlineInputStyle = () => ({
  ...TEXT_BASE,
  flex: 1,
  height: THEME.controlHeight,
  fontSize: 12,
  color: theme().textPrimary,
  placeholderColor: theme().textFaint,
  caretColor: theme().textPrimary,
  paddingVertical: 0,
  backgroundColor: "transparent",
});

function isLocalEndpointUrl(url: string): boolean {
  const clean = url.trim().toLowerCase();
  return (
    clean.startsWith("http://127.0.0.1") ||
    clean.startsWith("http://localhost") ||
    clean.startsWith("http://[::1]")
  );
}

/** Accurate UI readiness for `custom` (avoids falsely showing "已配置" when completely empty). */
function isCustomProviderReady(creds: ProviderCredentials | undefined): boolean {
  if (!creds) return false;
  const baseUrl = creds.baseUrl.trim();
  if (!baseUrl) return false;
  if (isLocalEndpointUrl(baseUrl)) return true;
  return Boolean(creds.apiKey.trim() || creds.model.trim());
}

export function AgentSettingsView(props: AgentSettingsViewProps) {
  const testing = signal(false);
  const testResult = signal<{ ok: boolean; text: string } | null>(null);
  const expandedRole = signal<ModelRoleId | null>(null);
  const pickerProviderId = signal<string>("openai");
  const searchQuery = signal<string>("");
  const fetchingModels = signal(false);
  const fetchingCustomModels = signal(false);
  const oauthBusy = signal(false);
  const copiedDeviceCode = signal(false);
  const showAllGateways = signal(false);
  const autoFetchedProviders = new Set<string>();
  void loadOAuthSessions();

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

  const isProviderReady = (providerId: string): boolean => {
    if (providerId === "custom") {
      return isCustomProviderReady(settings().providers.custom);
    }
    return hasProviderAuth(providerId);
  };

  const overseas = () => PROVIDERS.filter((p) => p.group === "overseas");
  const allGateways = () => PROVIDERS.filter((p) => p.group === "gateway");
  const visibleGateways = () => {
    const list = allGateways();
    if (showAllGateways()) return list;
    const curId = settings().activeProviderId;
    return list.filter((p) => p.featured || p.id === curId || isProviderReady(p.id));
  };
  const hiddenGatewayCount = () => Math.max(0, allGateways().length - visibleGateways().length);
  const domesticOfficial = () =>
    PROVIDERS.filter((p) => p.group === "domestic" && p.id !== "custom");
  const customPreset = () => PROVIDERS.find((p) => p.id === "custom")!;

  const active = () => getActiveProvider();
  const activePlan = () => getProviderPlan(active().preset, active().creds);
  const activeUsesOAuth = () => isProviderUsingOAuth(active().preset, active().creds);
  const activeOAuthSession = () => {
    const id = active().preset.id;
    if (id === "openai" || id === "github_copilot") {
      return oauthSessions()[id];
    }
    return null;
  };
  const customFetchedModels = () => getFetchedModelsForProvider("custom");

  const toggleRolePicker = (role: ModelRoleId) => {
    if (expandedRole() === role) {
      expandedRole.set(null);
      return;
    }
    const slot = getProviderForRole(role);
    pickerProviderId.set(slot.preset.id);
    searchQuery.set("");
    expandedRole.set(role);
    maybeAutoFetchProvider(slot.preset.id);
    playSfx("confirm");
  };

  const jumpToConfigureProvider = (providerId: string) => {
    setActiveProviderId(providerId);
    expandedRole.set(null);
    testResult.set(null);
    copiedDeviceCode.set(false);
    const { preset, creds } = getActiveProvider();
    warmUpProviderTls(preset, creds);
    playSfx("confirm");
  };

  const applyActiveAsControlBrain = () => {
    const { preset, creds } = active();
    if (!evaluateProviderForRole(preset, "control").supported) return;
    const model =
      preset.id === "custom"
        ? creds.model.trim() || customFetchedModels()[0]?.id || ""
        : creds.model.trim() || preset.defaultModel;
    if (!model) {
      testResult.set({ ok: false, text: "请先填写自定义接口的默认模型名称" });
      playSfx("error");
      return;
    }
    setModelSlot("control", { providerId: preset.id, model });
    testResult.set({ ok: true, text: `已将主脑切换为 ${preset.shortName} · ${model}` });
    playSfx("done");
  };

  const followControlForBackground = () => {
    const ctrl = getControlProvider();
    const bgModel =
      ctrl.preset.defaultBackgroundModel || ctrl.model || ctrl.preset.defaultModel;
    setModelSlot("background", { providerId: ctrl.preset.id, model: bgModel });
    testResult.set({
      ok: true,
      text: `记忆整理已跟随 ${ctrl.preset.shortName} · ${bgModel}`,
    });
    playSfx("done");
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
          ? `已从 OpenRouter 同步 ${preset.shortName} 的 ${list.length} 个模型`
          : `已同步 ${preset.shortName} 的 ${list.length} 个可用模型`,
      });
    } catch (err) {
      playSfx("error");
      testResult.set({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      fetchingModels.set(false);
    }
  };

  const fetchCustomModelsList = async () => {
    const { preset, creds } = getProviderCreds("custom");
    if (!creds.baseUrl.trim()) {
      testResult.set({ ok: false, text: "请先填写自定义接口地址（以 https:// 或 http:// 开头）" });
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
        text: list.length > 0 ? `已拉取 ${list.length} 个可用模型` : "接口未返回模型列表，可直接手动填写模型名称",
      });
    } catch (err) {
      playSfx("error");
      testResult.set({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      fetchingCustomModels.set(false);
    }
  };

  const selectProviderForCreds = (p: ProviderPreset) => {
    setActiveProviderId(p.id);
    const { preset, creds } = getActiveProvider();
    warmUpProviderTls(preset, creds);
    testResult.set(null);
    copiedDeviceCode.set(false);
    playSfx("confirm");
  };

  const clearAutoFetchForProvider = (providerId: string) => {
    for (const key of [...autoFetchedProviders]) {
      if (key === providerId || key.startsWith(`${providerId}:`)) {
        autoFetchedProviders.delete(key);
      }
    }
  };

  const selectPlanForActive = (planId: string) => {
    const pid = active().preset.id;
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
        text: list.length > 0 ? `登录态已刷新 · 已同步 ${list.length} 个模型` : "登录态已刷新",
      });
    } catch (err) {
      playSfx("error");
      testResult.set({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      oauthBusy.set(false);
    }
  };

  const runOAuthSignOut = async (providerId: OAuthProviderId) => {
    await signOutOAuthProvider(providerId);
    clearAutoFetchForProvider(providerId);
    testResult.set({ ok: true, text: "已退出订阅账号" });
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
    const { preset, creds } = active();
    if (preset.id === "custom" && !creds.baseUrl.trim()) {
      testResult.set({ ok: false, text: "请先填写接口地址（例如 https://your-relay.com/v1）" });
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
        text: res.ok ? `连接成功 · ${res.latencyMs}ms` : res.message,
      });
    } finally {
      testing.set(false);
    }
  };

  const renderProviderChip = (p: () => ProviderPreset) => (
    <ChoiceChip
      label={p().shortName}
      selected={() => settings().activeProviderId === p().id}
      dotColor={() => (isProviderReady(p().id) ? theme().emerald : null)}
      onPress={() => selectProviderForCreds(p())}
    />
  );

  /** Sorts supported providers with ready/authenticated ones first so users find configured accounts immediately. */
  const getFilteredProviders = (role: ModelRoleId): ProviderPreset[] => {
    const supportedReady: ProviderPreset[] = [];
    const supportedUnauthed: ProviderPreset[] = [];
    const unsupported: ProviderPreset[] = [];
    for (const p of PROVIDERS) {
      if (evaluateProviderForRole(p, role).supported) {
        if (isProviderReady(p.id)) {
          supportedReady.push(p);
        } else {
          supportedUnauthed.push(p);
        }
      } else {
        unsupported.push(p);
      }
    }
    return [...supportedReady, ...supportedUnauthed, ...unsupported];
  };

  const getFilteredModels = (
    providerId: string,
    role: ModelRoleId,
  ): Array<{ entry: ModelCatalogEntry; supported: boolean; reason?: string }> => {
    const { preset, creds } = getProviderCreds(providerId);
    const effectiveProtocol = resolveEffectiveProtocol(preset, creds);
    const q = searchQuery().trim().toLowerCase();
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
  };

  const countMatchingSupported = (providerId: string, role: ModelRoleId): number => {
    const q = searchQuery().trim().toLowerCase();
    if (!q) return 0;
    return getFilteredModels(providerId, role).filter((m) => m.supported).length;
  };

  const renderRoleBadge = (label: string, accent?: "emerald" | "subtle") => (
    <View
      style={{
        paddingHorizontal: 6,
        paddingVertical: 1.5,
        borderRadius: 5,
        borderCurve: "continuous",
        backgroundColor:
          accent === "emerald" ? theme().bgPillActive : theme().bgPillSubtle,
        borderWidth: 0.5,
        borderColor: theme().dividerSoft,
      }}
    >
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 9.5,
          fontWeight: "500",
          color: accent === "emerald" ? theme().emerald : theme().textMuted,
          numberOfLines: 1,
        }}
      >
        {label}
      </Text>
    </View>
  );

  const renderRolePicker = (role: ModelRoleId) => {
    const currentSlot = () => getProviderForRole(role);
    const currentPid = () => pickerProviderId();
    const currentPreset = () => PROVIDERS.find((p) => p.id === currentPid()) ?? PROVIDERS[0];
    const providerList = () => getFilteredProviders(role);
    const modelRows = () => getFilteredModels(currentPid(), role);
    const customQuery = () => searchQuery().trim();
    const showCustomAdd = () => {
      const q = customQuery();
      if (!q || currentPreset().protocol === "jev") return false;
      if (q.includes(" ")) return false;
      return !modelRows().some((r) => r.entry.id.toLowerCase() === q.toLowerCase());
    };

    return (
      <View
        style={{
          backgroundColor: theme().bgSubtleSurface,
          borderTopWidth: 1,
          borderColor: theme().dividerSoft,
          padding: 10,
          gap: 8,
        }}
      >
        {/* Top Search + Sync Bar */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View
            style={{
              flex: 1,
              height: 30,
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 9,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: theme().bgPillSubtle,
              borderWidth: 0.5,
              borderColor: theme().dividerSoft,
            }}
          >
            <Input
              value={searchQuery()}
              onChange={({ value }) => searchQuery.set(value)}
              placeholder={`搜索模型，或直接输入 ${currentPreset().shortName} 模型名…`}
              style={{
                ...TEXT_BASE,
                flex: 1,
                height: 28,
                fontSize: 11.5,
                color: theme().textPrimary,
                placeholderColor: theme().textFaint,
                caretColor: theme().textPrimary,
                backgroundColor: "transparent",
                paddingVertical: 0,
              }}
            />
          </View>
          <UIButton
            label={fetchingModels() ? "同步中…" : "刷新模型"}
            variant="secondary"
            size="sm"
            disabled={() => fetchingModels()}
            onPress={() => void refreshModelsForPicker()}
          />
        </View>

        {/* Two-Pane Picker: Ready-First Providers (Left) | Models (Right) */}
        <View
          style={{
            height: 212,
            flexDirection: "row",
            borderRadius: THEME.radiusControl,
            borderCurve: "continuous",
            borderWidth: 0.5,
            borderColor: theme().dividerSoft,
            backgroundColor: theme().bgCard,
            overflow: "hidden",
          }}
        >
          {/* Left: Provider List (configured providers pinned to top) */}
          <View
            style={{
              width: 138,
              borderRightWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <Scroll style={{ flex: 1 }}>
              <View style={{ padding: 4, gap: 2 }}>
                <Each of={providerList()} key={(p) => p.id}>
                  {(p) => {
                    const evalProv = () => evaluateProviderForRole(p(), role);
                    const selected = () => currentPid() === p().id;
                    const ready = () => isProviderReady(p().id);
                    const matchCount = () =>
                      evalProv().supported ? countMatchingSupported(p().id, role) : 0;
                    return (
                      <Button
                        disabled={!evalProv().supported}
                        onPress={() => {
                          if (!evalProv().supported) return;
                          pickerProviderId.set(p().id);
                          maybeAutoFetchProvider(p().id);
                          playSfx("confirm");
                        }}
                        style={{
                          height: 30,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingHorizontal: 8,
                          borderRadius: THEME.radiusControl,
                          borderCurve: "continuous",
                          gap: 6,
                          opacity: evalProv().supported ? 1 : 0.42,
                          backgroundColor: selected()
                            ? theme().bgPillActive
                            : "transparent",
                          ...TRANSITION_FAST,
                        }}
                        hoverStyle={
                          evalProv().supported
                            ? { backgroundColor: theme().bgRowHover }
                            : undefined
                        }
                      >
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          <StatusDot
                            color={ready() ? theme().emerald : theme().textFaint}
                            size={3.5}
                          />
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 11.5,
                              fontWeight: selected() ? "600" : "400",
                              numberOfLines: 1,
                              color: selected()
                                ? theme().textPrimary
                                : ready()
                                  ? theme().textBody
                                  : theme().textMuted,
                            }}
                          >
                            {p().shortName}
                          </Text>
                        </View>
                        <If when={!evalProv().supported}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 9.5,
                              color: theme().textFaint,
                            }}
                          >
                            不适用
                          </Text>
                        </If>
                        <If when={evalProv().supported && matchCount() > 0}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10,
                              fontVariant: ["tabular-nums"],
                              color: theme().textMuted,
                            }}
                          >
                            {String(matchCount())}
                          </Text>
                        </If>
                      </Button>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          </View>

          {/* Right: Models for Highlighted Provider */}
          <View style={{ flex: 1 }}>
            <Scroll style={{ flex: 1 }}>
              <View style={{ padding: 4, gap: 2 }}>
                <If when={showCustomAdd()}>
                  <Button
                    onPress={() => {
                      setModelSlot(role, { providerId: currentPid(), model: customQuery() });
                      expandedRole.set(null);
                      playSfx("confirm");
                    }}
                    style={{
                      minHeight: 34,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 9,
                      paddingVertical: 6,
                      borderRadius: THEME.radiusControl,
                      borderCurve: "continuous",
                      backgroundColor: theme().bgPillSubtle,
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11.5,
                        color: theme().textPrimary,
                        numberOfLines: 1,
                      }}
                    >
                      {`使用该模型名：${customQuery()}`}
                    </Text>
                  </Button>
                </If>

                <Each of={modelRows()} key={(r) => `${currentPid()}_${r.entry.id}`}>
                  {(row) => {
                    const isPicked = () =>
                      currentSlot().preset.id === currentPid() &&
                      currentSlot().model === row().entry.id;
                    return (
                      <Button
                        disabled={!row().supported}
                        onPress={() => {
                          if (!row().supported) return;
                          setModelSlot(role, {
                            providerId: currentPid(),
                            model: row().entry.id,
                          });
                          expandedRole.set(null);
                          playSfx("confirm");
                        }}
                        style={{
                          height: 30,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingHorizontal: 9,
                          borderRadius: THEME.radiusControl,
                          borderCurve: "continuous",
                          gap: 8,
                          opacity: row().supported ? 1 : 0.42,
                          backgroundColor: isPicked()
                            ? theme().bgPillActive
                            : "transparent",
                          ...TRANSITION_FAST,
                        }}
                        hoverStyle={
                          row().supported
                            ? { backgroundColor: theme().bgRowHover }
                            : undefined
                        }
                      >
                        <View
                          style={{
                            flex: 1,
                            minWidth: 0,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                          }}
                        >
                          <If when={isPicked()}>
                            <StatusDot color={theme().emerald} size={3.5} />
                          </If>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 11.5,
                              fontWeight: isPicked() ? "600" : "400",
                              numberOfLines: 1,
                              color: isPicked() ? theme().textPrimary : theme().textBody,
                            }}
                          >
                            {row().entry.id}
                          </Text>
                          <If
                            when={
                              Boolean(row().entry.label) &&
                              row().entry.label!.toLowerCase() !== row().entry.id.toLowerCase()
                            }
                          >
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 10,
                                numberOfLines: 1,
                                color: theme().textFaint,
                                flexShrink: 1,
                              }}
                            >
                              {row().entry.label ?? ""}
                            </Text>
                          </If>
                        </View>

                        <If when={!row().supported && Boolean(row().reason)}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 9.5,
                              color: theme().textFaint,
                              flexShrink: 0,
                            }}
                          >
                            {row().reason ?? "不适用"}
                          </Text>
                        </If>
                      </Button>
                    );
                  }}
                </Each>

                <If when={modelRows().length === 0 && !showCustomAdd()}>
                  <View
                    style={{
                      paddingVertical: 28,
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 4,
                    }}
                  >
                    <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                      {currentPid() === "custom"
                        ? "在上方输入模型名称，或在下方点「拉取列表」"
                        : "未找到匹配的模型"}
                    </Text>
                  </View>
                </If>
              </View>
            </Scroll>
          </View>
        </View>

        <If when={!isProviderReady(currentPid())}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 2,
            }}
          >
            <Text style={{ ...TEXT_BASE, flex: 1, fontSize: 10.5, color: theme().amber }}>
              {`${currentPreset().shortName} 尚未完成接入，选好模型后请在下方配置`}
            </Text>
            <UIButton
              label={`去配置 ${currentPreset().shortName}`}
              variant="ghost"
              size="sm"
              tone={() => "amber"}
              onPress={() => jumpToConfigureProvider(currentPid())}
            />
          </View>
        </If>
      </View>
    );
  };

  const controlSlot = () => getProviderForRole("control");
  const decisionSlot = () => getProviderForRole("decision");
  const decisionState = () => getDecisionProvider();
  const backgroundSlot = () => getProviderForRole("background");

  const activeStatusBadge = () => {
    const id = active().preset.id;
    const ready = isProviderReady(id);
    if (activeUsesOAuth()) {
      return ready ? "已登录" : "未登录";
    }
    if (id === "custom") {
      return ready ? "已配置" : "待填写接口";
    }
    return ready ? "已配置" : "未配置密钥";
  };

  const activeHeaderSubtitle = () => {
    const p = active().preset;
    if (activeUsesOAuth()) {
      if (activeOAuthSession()?.connected) {
        return (
          [activeOAuthSession()?.planLabel, activeOAuthSession()?.accountLabel]
            .filter(Boolean)
            .join(" · ") || "订阅已连接"
        );
      }
      return p.id === "openai" ? "直接登录 ChatGPT 账号" : "直接登录 GitHub Copilot 账号";
    }
    if (p.id === "custom") {
      return "支持中转站、NewAPI 或本地 Ollama / LM Studio";
    }
    return (
      activePlan()?.subtitle ||
      (p.id === "typesafe"
        ? "仅用于快速决策加速"
        : p.isGateway
          ? "聚合多模型订阅 / 网关"
          : "官方直连 API")
    );
  };

  const canSetActiveAsBrain = () => {
    const { preset, creds } = active();
    if (!evaluateProviderForRole(preset, "control").supported) return false;
    if (!isProviderReady(preset.id)) return false;
    if (preset.id === "custom" && !creds.model.trim() && customFetchedModels().length === 0) {
      return false;
    }
    return controlSlot().preset.id !== preset.id;
  };

  const renderModelSelectPill = (role: ModelRoleId, slot: () => ReturnType<typeof getProviderForRole>) => {
    const expanded = () => expandedRole() === role;
    const ready = () => isProviderReady(slot().preset.id);
    const labelText = () => {
      const m = slot().model.trim();
      return m ? `${slot().preset.shortName} · ${m}` : `${slot().preset.shortName} · 选择模型`;
    };
    return (
      <Button
        onPress={() => toggleRolePicker(role)}
        style={{
          height: THEME.controlHeight,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          borderRadius: THEME.radiusControl,
          borderCurve: "continuous",
          backgroundColor: expanded() ? theme().bgPillActive : theme().bgPillSubtle,
          borderWidth: 0.5,
          borderColor: expanded() ? theme().divider : theme().dividerSoft,
          maxWidth: 256,
          flexShrink: 0,
          ...TRANSITION_FAST,
        }}
        hoverStyle={{ backgroundColor: theme().bgPillActive }}
      >
        <StatusDot color={ready() ? theme().emerald : theme().amber} size={3.5} />
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 11.5,
            fontWeight: "500",
            numberOfLines: 1,
            color: theme().textPrimary,
          }}
        >
          {labelText()}
        </Text>
        <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textMuted }}>
          {expanded() ? "▴" : "▾"}
        </Text>
      </Button>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <PageHeader
        title="Agent 设置"
        onBack={props.onBack}
        switchLabel="软件设置"
        onSwitch={props.onSwitchToAppSettings}
      />

      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 9,
          borderBottomWidth: 1,
          borderColor: theme().dividerSoft,
        }}
      >
        <SegmentedControl<AgentSettingsTab>
          value={props.activeTab}
          onChange={props.onChangeTab}
          options={[
            {
              value: "model",
              label: "模型",
              dotColor: () => (isProviderReady(controlSlot().preset.id) ? null : theme().amber),
            },
            { value: "memory", label: "记忆" },
            { value: "capabilities", label: "能力" },
          ]}
        />
      </View>

      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
          <If when={props.activeTab() === "model"}>
            <View style={{ gap: 16 }}>
              {/* Section 1: Three Clear Role Cards (主脑 · 决策 · 记忆整理) */}
              <View style={{ gap: 8 }}>
                <SettingsGroupHeader
                  title="模型分工"
                  icon={cpuIcon}
                  right="配好「主脑」即可直接用"
                />

                {/* Card 1: 主脑 (Primary Brain — Required) */}
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 12.5,
                            fontWeight: "600",
                            color: theme().textPrimary,
                          }}
                        >
                          主脑
                        </Text>
                        {renderRoleBadge("核心", "emerald")}
                      </View>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          color: theme().textMuted,
                          numberOfLines: 1,
                        }}
                      >
                        负责看屏幕、对话理解与操作电脑
                      </Text>
                    </View>
                    {renderModelSelectPill("control", controlSlot)}
                  </View>

                  <View
                    style={{
                      minHeight: 36,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 6,
                      gap: 10,
                      borderTopWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ gap: 1 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                        执行步思考
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textFaint }}>
                        执行模式高频操作步（建议极速）
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                      <Each of={THINKING_LEVEL_OPTIONS} key={(opt) => opt.value}>
                        {(opt) => (
                          <ChoiceChip
                            label={opt().label}
                            selected={() => controlSlot().fastThinkingLevel === opt().value}
                            onPress={() => {
                              setControlFastThinkingLevel(opt().value);
                              playSfx("confirm");
                            }}
                          />
                        )}
                      </Each>
                    </View>
                  </View>

                  <View
                    style={{
                      minHeight: 36,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 6,
                      gap: 10,
                      borderTopWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ gap: 1 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                        思考深度
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textFaint }}>
                        复杂推理、卡顿纠偏与语音模式
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                      <Each of={THINKING_LEVEL_OPTIONS} key={(opt) => opt.value}>
                        {(opt) => (
                          <ChoiceChip
                            label={opt().label}
                            selected={() => controlSlot().thinkingLevel === opt().value}
                            onPress={() => {
                              setModelSlotThinkingLevel("control", opt().value);
                              playSfx("confirm");
                            }}
                          />
                        )}
                      </Each>
                    </View>
                  </View>

                  <If when={!isProviderReady(controlSlot().preset.id)}>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingHorizontal: 14,
                        paddingVertical: 8,
                        gap: 8,
                        borderTopWidth: 1,
                        borderColor: theme().dividerSoft,
                        backgroundColor: theme().bgSubtleSurface,
                      }}
                    >
                      <Text style={{ ...TEXT_BASE, flex: 1, fontSize: 10.5, color: theme().amber }}>
                        {`${controlSlot().preset.shortName} 尚未完成接入，请先在下方登录或填写密钥`}
                      </Text>
                      <UIButton
                        label="去配置"
                        variant="ghost"
                        size="sm"
                        tone={() => "amber"}
                        onPress={() => jumpToConfigureProvider(controlSlot().preset.id)}
                      />
                    </View>
                  </If>

                  <If when={expandedRole() === "control"}>{renderRolePicker("control")}</If>
                </View>

                {/* Card 2: 快速决策 (Optional Accelerator — collapsed cleanly when OFF) */}
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 12.5,
                            fontWeight: "600",
                            color: theme().textPrimary,
                          }}
                        >
                          快速决策
                        </Text>
                        {renderRoleBadge("可选加速", "subtle")}
                      </View>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          color: theme().textMuted,
                          numberOfLines: 1,
                        }}
                      >
                        {decisionState().enabled
                          ? "执行模式毫秒级分流快慢脑、验收界面进度与判断插话"
                          : "不开启也可以，默认由主脑自动完成快慢切换"}
                      </Text>
                    </View>
                    <PillToggle
                      enabled={() => decisionState().enabled}
                      onLabel="开启"
                      offLabel="关闭"
                      onPress={() => {
                        const next = !decisionState().enabled;
                        setDecisionSlotEnabled(next);
                        if (!next && expandedRole() === "decision") {
                          expandedRole.set(null);
                        }
                        playSfx("confirm");
                      }}
                    />
                  </View>

                  <If when={decisionState().enabled}>
                    <View>
                      <View
                        style={{
                          minHeight: 40,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingHorizontal: 14,
                          paddingVertical: 6,
                          gap: 10,
                          borderTopWidth: 1,
                          borderColor: theme().dividerSoft,
                        }}
                      >
                        <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                          决策模型
                        </Text>
                        {renderModelSelectPill("decision", decisionSlot)}
                      </View>

                      <If when={!isProviderReady(decisionSlot().preset.id)}>
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingHorizontal: 14,
                            paddingVertical: 7,
                            gap: 8,
                            borderTopWidth: 1,
                            borderColor: theme().dividerSoft,
                            backgroundColor: theme().bgSubtleSurface,
                          }}
                        >
                          <Text style={{ ...TEXT_BASE, flex: 1, fontSize: 10.5, color: theme().amber }}>
                            {`${decisionSlot().preset.shortName} 未配置，当前将自动回退给主脑`}
                          </Text>
                          <UIButton
                            label="去配置"
                            variant="ghost"
                            size="sm"
                            tone={() => "amber"}
                            onPress={() => jumpToConfigureProvider(decisionSlot().preset.id)}
                          />
                        </View>
                      </If>

                      <DecisionSlotControls />

                      <If when={expandedRole() === "decision"}>{renderRolePicker("decision")}</If>
                    </View>
                  </If>
                </View>

                {/* Card 3: 记忆整理 (Background Memory & Knowledge Compiler) */}
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 12.5,
                            fontWeight: "600",
                            color: theme().textPrimary,
                          }}
                        >
                          记忆整理
                        </Text>
                        {renderRoleBadge("后台", "subtle")}
                      </View>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          color: theme().textMuted,
                          numberOfLines: 1,
                        }}
                      >
                        后台提炼长期记忆与知识笔记，建议选便宜快速的模型
                      </Text>
                    </View>
                    {renderModelSelectPill("background", backgroundSlot)}
                  </View>

                  <View
                    style={{
                      minHeight: 36,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 6,
                      gap: 10,
                      borderTopWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                      思考深度
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                      <Each of={THINKING_LEVEL_OPTIONS} key={(opt) => opt.value}>
                        {(opt) => (
                          <ChoiceChip
                            label={opt().label}
                            selected={() => backgroundSlot().thinkingLevel === opt().value}
                            onPress={() => {
                              setModelSlotThinkingLevel("background", opt().value);
                              playSfx("confirm");
                            }}
                          />
                        )}
                      </Each>
                    </View>
                  </View>

                  <If when={!isProviderReady(backgroundSlot().preset.id)}>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingHorizontal: 14,
                        paddingVertical: 7,
                        gap: 8,
                        borderTopWidth: 1,
                        borderColor: theme().dividerSoft,
                        backgroundColor: theme().bgSubtleSurface,
                      }}
                    >
                      <Text style={{ ...TEXT_BASE, flex: 1, fontSize: 10.5, color: theme().amber }}>
                        {`${backgroundSlot().preset.shortName} 未配置，记忆整理暂未生效`}
                      </Text>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        <If when={isProviderReady(controlSlot().preset.id)}>
                          <UIButton
                            label="跟随主脑"
                            variant="secondary"
                            size="sm"
                            onPress={followControlForBackground}
                          />
                        </If>
                        <UIButton
                          label="去配置"
                          variant="ghost"
                          size="sm"
                          tone={() => "amber"}
                          onPress={() => jumpToConfigureProvider(backgroundSlot().preset.id)}
                        />
                      </View>
                    </View>
                  </If>

                  <If when={expandedRole() === "background"}>{renderRolePicker("background")}</If>
                </View>
              </View>

              {/* Section 2: Unified Subscriptions, Official APIs, Gateways & Custom API */}
              <View>
                <SettingsGroupHeader
                  title="账号与接口配置"
                  dotColor={isProviderReady(active().preset.id) ? theme().emerald : theme().amber}
                  right={activeStatusBadge()}
                />
                <View style={settingsCardStyle()}>
                  {/* Clean 4-Group Provider Matrix */}
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      gap: 10,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ gap: 6 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                        账号订阅与海外官方
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Each of={overseas()} key={(p) => p.id}>
                          {(p) => renderProviderChip(p)}
                        </Each>
                      </View>
                    </View>

                    <View style={{ gap: 6 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                        订阅与聚合网关
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Each of={visibleGateways()} key={(p) => p.id}>
                          {(p) => renderProviderChip(p)}
                        </Each>
                        <If when={hiddenGatewayCount() > 0 || showAllGateways()}>
                          <ChoiceChip
                            label={showAllGateways() ? "收起" : `+${hiddenGatewayCount()}`}
                            selected={() => false}
                            onPress={() => {
                              showAllGateways.set(!showAllGateways());
                              playSfx("confirm");
                            }}
                          />
                        </If>
                      </View>
                    </View>

                    <View style={{ gap: 6 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                        国内官方
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Each of={domesticOfficial()} key={(p) => p.id}>
                          {(p) => renderProviderChip(p)}
                        </Each>
                      </View>
                    </View>

                    <View style={{ gap: 6 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                        自定义接口（中转站 / 本地模型）
                      </Text>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        {renderProviderChip(customPreset)}
                        <Text
                          style={{
                            ...TEXT_BASE,
                            flex: 1,
                            fontSize: 10.5,
                            color: theme().textFaint,
                            numberOfLines: 1,
                          }}
                        >
                          任意 OpenAI 兼容中转站、NewAPI 或本机 Ollama
                        </Text>
                      </View>
                    </View>
                  </View>

                  {/* Selected Provider Header + 1-click "设为主脑" */}
                  <View
                    style={{
                      minHeight: 42,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 7,
                      gap: 10,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 12,
                          fontWeight: "600",
                          numberOfLines: 1,
                          color: theme().textPrimary,
                        }}
                      >
                        {active().preset.name}
                      </Text>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          numberOfLines: 1,
                          color: theme().textFaint,
                        }}
                      >
                        {activeHeaderSubtitle()}
                      </Text>
                    </View>
                    <If when={canSetActiveAsBrain()}>
                      <UIButton
                        label="设为主脑"
                        variant="secondary"
                        size="sm"
                        onPress={applyActiveAsControlBrain}
                      />
                    </If>
                  </View>

                  {/* Progressive Disclosure: Auth Mode / Plan Strip */}
                  <If when={(active().preset.plans?.length ?? 0) > 1}>
                    <View
                      style={{
                        minHeight: 42,
                        flexDirection: "row",
                        alignItems: "center",
                        paddingHorizontal: 14,
                        paddingVertical: 7,
                        gap: 10,
                        borderBottomWidth: 1,
                        borderColor: theme().dividerSoft,
                      }}
                    >
                      <Text
                        style={{
                          ...TEXT_BASE,
                          width: 68,
                          fontSize: 11.5,
                          color: theme().textMuted,
                          flexShrink: 0,
                        }}
                      >
                        {active().preset.planLabel ?? "套餐线路"}
                      </Text>
                      <View
                        style={{
                          flex: 1,
                          flexDirection: "row",
                          flexWrap: "wrap",
                          gap: 5,
                        }}
                      >
                        <Each of={active().preset.plans ?? []} key={(pl) => pl.id}>
                          {(pl) => (
                            <ChoiceChip
                              label={pl().label}
                              selected={() => activePlan()?.id === pl().id}
                              onPress={() => selectPlanForActive(pl().id)}
                            />
                          )}
                        </Each>
                      </View>
                    </View>
                  </If>

                  {/* Branch A: OAuth Subscription Sign-In (ChatGPT / GitHub Copilot) */}
                  <If when={activeUsesOAuth()}>
                    <View>
                      <If when={Boolean(activeOAuthSession()?.connected)}>
                        <View
                          style={{
                            minHeight: 46,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingHorizontal: 14,
                            paddingVertical: 8,
                            gap: 10,
                          }}
                        >
                          <View
                            style={{
                              flex: 1,
                              minWidth: 0,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 7,
                            }}
                          >
                            <StatusDot color={theme().emerald} size={4} />
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 12,
                                fontWeight: "500",
                                numberOfLines: 1,
                                color: theme().textPrimary,
                              }}
                            >
                              {activeOAuthSession()?.accountLabel ?? "订阅已连接"}
                            </Text>
                            <If when={Boolean(activeOAuthSession()?.planLabel)}>
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 10,
                                  color: theme().textMuted,
                                  flexShrink: 0,
                                }}
                              >
                                {activeOAuthSession()?.planLabel ?? ""}
                              </Text>
                            </If>
                          </View>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                            <UIButton
                              label={oauthBusy() ? "刷新中…" : "刷新"}
                              variant="ghost"
                              size="sm"
                              disabled={() => oauthBusy()}
                              onPress={() =>
                                void runOAuthRefresh(active().preset.id as OAuthProviderId)
                              }
                            />
                            <UIButton
                              label="退出"
                              variant="ghost"
                              size="sm"
                              tone={() => "rose"}
                              disabled={() => oauthBusy()}
                              onPress={() =>
                                void runOAuthSignOut(active().preset.id as OAuthProviderId)
                              }
                            />
                          </View>
                        </View>
                      </If>

                      <If
                        when={
                          !activeOAuthSession()?.connected &&
                          activeOAuthSession()?.status === "polling_device" &&
                          Boolean(activeOAuthSession()?.deviceFlow)
                        }
                      >
                        <View
                          style={{
                            paddingHorizontal: 14,
                            paddingVertical: 11,
                            gap: 8,
                            backgroundColor: theme().bgSubtleSurface,
                          }}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                            }}
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                              <StatusDot color={theme().amber} size={4} pulse />
                              <View
                                style={{
                                  paddingHorizontal: 10,
                                  paddingVertical: 4,
                                  borderRadius: THEME.radiusControl,
                                  borderCurve: "continuous",
                                  backgroundColor: theme().bgKeycap,
                                  borderWidth: 0.5,
                                  borderColor: theme().divider,
                                }}
                              >
                                <Text
                                  style={{
                                    ...TEXT_BASE,
                                    fontSize: 13,
                                    fontWeight: "600",
                                    letterSpacing: 1.4,
                                    color: theme().textPrimary,
                                  }}
                                >
                                  {activeOAuthSession()?.deviceFlow?.userCode ?? ""}
                                </Text>
                              </View>
                            </View>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                              <UIButton
                                label={copiedDeviceCode() ? "已复制 · 打开" : "复制并打开"}
                                variant="primary"
                                size="sm"
                                onPress={() => {
                                  const df = activeOAuthSession()?.deviceFlow;
                                  if (df) void copyAndOpenDeviceFlow(df.userCode, df.verificationUri);
                                }}
                              />
                              <UIButton
                                label="取消"
                                variant="ghost"
                                size="sm"
                                onPress={() => {
                                  cancelOAuthLogin(active().preset.id as OAuthProviderId);
                                  playSfx("confirm");
                                }}
                              />
                            </View>
                          </View>
                          <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                            在 GitHub 页面输入上方配对码，完成授权后会自动连接
                          </Text>
                        </View>
                      </If>

                      <If
                        when={
                          !activeOAuthSession()?.connected &&
                          (activeOAuthSession()?.status === "authorizing" ||
                            activeOAuthSession()?.status === "exchanging")
                        }
                      >
                        <View
                          style={{
                            minHeight: 46,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingHorizontal: 14,
                            paddingVertical: 8,
                            gap: 10,
                            backgroundColor: theme().bgSubtleSurface,
                          }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                            <StatusDot color={theme().amber} size={4} pulse />
                            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>
                              {activeOAuthSession()?.status === "exchanging"
                                ? "正在完成订阅授权…"
                                : active().preset.id === "openai"
                                  ? "请在浏览器中完成 ChatGPT 登录…"
                                  : "正在获取 GitHub 授权码…"}
                            </Text>
                          </View>
                          <UIButton
                            label="取消"
                            variant="ghost"
                            size="sm"
                            onPress={() => {
                              cancelOAuthLogin(active().preset.id as OAuthProviderId);
                              playSfx("confirm");
                            }}
                          />
                        </View>
                      </If>

                      <If
                        when={
                          !activeOAuthSession()?.connected &&
                          activeOAuthSession()?.status !== "authorizing" &&
                          activeOAuthSession()?.status !== "polling_device" &&
                          activeOAuthSession()?.status !== "exchanging"
                        }
                      >
                        <View
                          style={{
                            minHeight: 48,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingHorizontal: 14,
                            paddingVertical: 9,
                            gap: 10,
                          }}
                        >
                          <Text
                            style={{
                              ...TEXT_BASE,
                              flex: 1,
                              minWidth: 0,
                              fontSize: 11.5,
                              numberOfLines: 2,
                              color: activeOAuthSession()?.error ? theme().rose : theme().textMuted,
                            }}
                          >
                            {activeOAuthSession()?.error ||
                              (active().preset.id === "openai"
                                ? "直接登录现有 ChatGPT Plus / Pro / Team 订阅，无需额外购买 API"
                                : "通过 GitHub 设备授权连接现有 Copilot 订阅")}
                          </Text>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                            <If
                              when={
                                active().preset.id === "openai" && codexLocalAuthAvailable()
                              }
                            >
                              <UIButton
                                label="导入 Codex"
                                variant="secondary"
                                size="sm"
                                disabled={() => oauthBusy()}
                                onPress={() => void runImportCodexAuth()}
                              />
                            </If>
                            <UIButton
                              label={
                                active().preset.id === "openai"
                                  ? "登录 ChatGPT"
                                  : "登录 GitHub"
                              }
                              variant="primary"
                              size="sm"
                              disabled={() => oauthBusy()}
                              onPress={() =>
                                void runOAuthSignIn(active().preset.id as OAuthProviderId)
                              }
                            />
                          </View>
                        </View>
                      </If>
                    </View>
                  </If>

                  {/* Branch B: Dedicated Custom API Form (Relay / OneAPI / Local Ollama / LM Studio) */}
                  <If when={!activeUsesOAuth() && active().preset.id === "custom"}>
                    <View>
                      <View
                        style={{
                          minHeight: 38,
                          flexDirection: "row",
                          alignItems: "center",
                          paddingHorizontal: 14,
                          paddingVertical: 6,
                          gap: 10,
                          borderBottomWidth: 1,
                          borderColor: theme().dividerSoft,
                        }}
                      >
                        <Text
                          style={{
                            ...TEXT_BASE,
                            width: 68,
                            fontSize: 11,
                            color: theme().textMuted,
                            flexShrink: 0,
                          }}
                        >
                          常用预设
                        </Text>
                        <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                          <ChoiceChip
                            label="本地 Ollama"
                            selected={() =>
                              active().creds.baseUrl.trim() === "http://127.0.0.1:11434/v1"
                            }
                            onPress={() => {
                              updateActiveCredentials({
                                baseUrl: "http://127.0.0.1:11434/v1",
                                apiKey: active().creds.apiKey || "ollama",
                              });
                              playSfx("confirm");
                            }}
                          />
                          <ChoiceChip
                            label="LM Studio"
                            selected={() =>
                              active().creds.baseUrl.trim() === "http://127.0.0.1:1234/v1"
                            }
                            onPress={() => {
                              updateActiveCredentials({
                                baseUrl: "http://127.0.0.1:1234/v1",
                                apiKey: active().creds.apiKey || "lm-studio",
                              });
                              playSfx("confirm");
                            }}
                          />
                          <ChoiceChip
                            label="清空重填"
                            selected={() => false}
                            onPress={() => {
                              updateActiveCredentials({ baseUrl: "", apiKey: "", model: "" });
                              testResult.set(null);
                              playSfx("back");
                            }}
                          />
                        </View>
                      </View>

                      <View
                        style={{
                          minHeight: 42,
                          flexDirection: "row",
                          alignItems: "center",
                          paddingHorizontal: 14,
                          gap: 10,
                          borderBottomWidth: 1,
                          borderColor: theme().dividerSoft,
                        }}
                      >
                        <Text
                          style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}
                        >
                          接口地址
                        </Text>
                        <Input
                          value={active().creds.baseUrl}
                          onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
                          placeholder="https://your-relay.com/v1（必填）"
                          style={{ ...inlineInputStyle(), fontSize: 11.5, color: theme().textSecondary }}
                        />
                      </View>

                      <View
                        style={{
                          minHeight: 42,
                          flexDirection: "row",
                          alignItems: "center",
                          paddingHorizontal: 14,
                          gap: 10,
                          borderBottomWidth: 1,
                          borderColor: theme().dividerSoft,
                        }}
                      >
                        <Text
                          style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}
                        >
                          API 密钥
                        </Text>
                        <Input
                          masked
                          value={active().creds.apiKey}
                          onChange={({ value }) => updateActiveCredentials({ apiKey: value })}
                          placeholder="sk-...（中转站必填，本地模型可留空）"
                          style={inlineInputStyle()}
                        />
                      </View>

                      <View
                        style={{
                          minHeight: 42,
                          flexDirection: "row",
                          alignItems: "center",
                          paddingHorizontal: 14,
                          gap: 10,
                        }}
                      >
                        <Text
                          style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}
                        >
                          模型名称
                        </Text>
                        <Input
                          value={active().creds.model}
                          onChange={({ value }) => {
                            updateActiveCredentials({ model: value });
                            if (settings().modelSlots.control.providerId === "custom" && value.trim()) {
                              setModelSlot("control", { providerId: "custom", model: value.trim() });
                            }
                          }}
                          placeholder="例如 gpt-4o / claude-sonnet-4 / qwen2.5"
                          style={inlineInputStyle()}
                        />
                        <UIButton
                          label={fetchingCustomModels() ? "拉取中…" : "拉取列表"}
                          variant="secondary"
                          size="sm"
                          disabled={() => fetchingCustomModels()}
                          onPress={() => void fetchCustomModelsList()}
                        />
                      </View>

                      <If when={customFetchedModels().length > 0}>
                        <View
                          style={{
                            paddingHorizontal: 14,
                            paddingBottom: 10,
                            paddingTop: 6,
                            gap: 6,
                            borderTopWidth: 0.5,
                            borderColor: theme().dividerSoft,
                          }}
                        >
                          <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                            点选已拉取的模型（共 {customFetchedModels().length} 个）：
                          </Text>
                          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                            <Each of={customFetchedModels().slice(0, 12)} key={(m) => m.id}>
                              {(m) => (
                                <ChoiceChip
                                  label={m().id}
                                  selected={() => active().creds.model.trim() === m().id}
                                  onPress={() => {
                                    updateActiveCredentials({ model: m().id });
                                    if (settings().modelSlots.control.providerId === "custom") {
                                      setModelSlot("control", { providerId: "custom", model: m().id });
                                    }
                                    playSfx("confirm");
                                  }}
                                />
                              )}
                            </Each>
                          </View>
                        </View>
                      </If>
                    </View>
                  </If>

                  {/* Branch C: Standard API Key & Optional Custom Endpoint */}
                  <If when={!activeUsesOAuth() && active().preset.id !== "custom"}>
                    <View>
                      <View
                        style={{
                          minHeight: 42,
                          flexDirection: "row",
                          alignItems: "center",
                          paddingHorizontal: 14,
                          gap: 10,
                          borderBottomWidth: 1,
                          borderColor: theme().dividerSoft,
                        }}
                      >
                        <Text
                          style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}
                        >
                          API 密钥
                        </Text>
                        <Input
                          masked
                          value={active().creds.apiKey}
                          onChange={({ value }) => updateActiveCredentials({ apiKey: value })}
                          placeholder={resolveEffectiveKeyHint(active().preset, active().creds)}
                          style={inlineInputStyle()}
                        />
                      </View>

                      <View
                        style={{
                          minHeight: 42,
                          flexDirection: "row",
                          alignItems: "center",
                          paddingHorizontal: 14,
                          gap: 10,
                        }}
                      >
                        <Text
                          style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}
                        >
                          接口地址
                        </Text>
                        <Input
                          value={active().creds.baseUrl}
                          onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
                          placeholder={`${activePlan()?.baseUrl ?? active().preset.defaultBaseUrl}（留空用默认）`}
                          style={{ ...inlineInputStyle(), fontSize: 11.5, color: theme().textSecondary }}
                        />
                      </View>
                    </View>
                  </If>
                </View>
              </View>
            </View>
          </If>

          <If when={props.activeTab() === "memory"}>
            <View style={{ gap: 16 }}>
              <MemoryCompanionSettingsSection />
              <KnowledgeAndProactiveSettingsSection />
            </View>
          </If>

          <If when={props.activeTab() === "capabilities"}>
            <View style={{ gap: 16 }}>
              <WebSearchSettingsSection />
              <SkillsAndMcpSettingsSection />
            </View>
          </If>
        </View>
      </Scroll>

      <View style={footerBarStyle()}>
        <Text
          style={{
            ...TEXT_BASE,
            flex: 1,
            fontSize: 11,
            paddingLeft: 4,
            numberOfLines: 1,
            color: testResult()
              ? testResult()?.ok
                ? theme().emerald
                : theme().rose
              : theme().textMuted,
          }}
        >
          {testResult()?.text ?? ""}
        </Text>
        <If when={activeUsesOAuth() && !activeOAuthSession()?.connected}>
          <UIButton
            label={active().preset.id === "openai" ? "登录 ChatGPT" : "登录 GitHub"}
            variant="primary"
            size="md"
            disabled={() => oauthBusy()}
            onPress={() => void runOAuthSignIn(active().preset.id as OAuthProviderId)}
          />
        </If>
        <If when={!activeUsesOAuth() || Boolean(activeOAuthSession()?.connected)}>
          <UIButton
            label={testing() ? "测试中…" : `测试 ${active().preset.shortName}`}
            variant="primary"
            size="md"
            disabled={() => testing()}
            onPress={() => void runTest()}
          />
        </If>
      </View>
    </View>
  );
}
