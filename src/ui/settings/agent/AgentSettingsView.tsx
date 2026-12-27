import { chevronDownIcon, cpuIcon } from "../../icons";
import { openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { playSfx } from "../../../agent/voice/sfx";
import { fetchProviderModels, testConnection, warmUpProviderTls } from "../../../llm/protocol";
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
} from "../../../llm/auth/oauth";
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
  type ThinkingLevel,
} from "../../../llm/providers";
import { Native } from "../../../native";
import { DecisionSlotControls } from "./DecisionSlotControls";
import {
  KnowledgeAndProactiveSettingsSection,
  MemoryCompanionSettingsSection,
  SkillsAndMcpSettingsSection,
  WebSearchSettingsSection,
} from "../assistant";
import {
  ChoiceChip,
  footerBarStyle,
  PageHeader,
  PillToggle,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
  SmoothTabTransition,
  StatusDot,
  SvgIcon,
  UIButton,
} from "../../primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "../../theme";

export type AgentSettingsTab = "model" | "memory" | "capabilities";

import { ProviderAuthBranches } from "./ProviderAuthBranches";
import { createRoleModelPickerRenderer } from "./RoleModelPicker";
import { ModelSlotsSection } from "./ModelSlotsSection";
import { ProviderConfigSection } from "./ProviderConfigSection";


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

  const renderRolePicker = createRoleModelPickerRenderer({
    pickerProviderId, searchQuery, fetchingModels, expandedRole, isProviderReady,
    getFilteredProviders, getFilteredModels, countMatchingSupported,
    refreshModelsForPicker, maybeAutoFetchProvider, jumpToConfigureProvider,
    renderRoleBadge, inlineInputStyle,
  });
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
        <View
          style={{
            transform: [{ rotate: expanded() ? "180deg" : "0deg" }],
            transitionProperty: "transform",
            transitionDuration: "180ms",
            transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        >
          <SvgIcon src={chevronDownIcon} size={12} color={theme().textMuted} />
        </View>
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
        <View style={{ paddingHorizontal: 14, paddingVertical: 14 }}>
          <SmoothTabTransition<AgentSettingsTab>
            activeKey={props.activeTab}
            order={["model", "memory", "capabilities"]}
            gap={16}
          >
          <If when={props.activeTab() === "model"}>
            <View style={{ gap: 16 }}>
              {/* Section 1: Three Clear Role Cards (主脑 · 决策 · 记忆整理) */}
              <ModelSlotsSection
                controlSlot={controlSlot}
                decisionSlot={decisionSlot}
                decisionState={decisionState}
                backgroundSlot={backgroundSlot}
                expandedRole={expandedRole}
                isProviderReady={isProviderReady}
                jumpToConfigureProvider={jumpToConfigureProvider}
                followControlForBackground={followControlForBackground}
                renderModelSelectPill={renderModelSelectPill}
                renderRolePicker={renderRolePicker}
                renderRoleBadge={renderRoleBadge}
              />
              <ProviderConfigSection
                active={active}
                activePlan={activePlan}
                activeUsesOAuth={activeUsesOAuth}
                activeOAuthSession={activeOAuthSession}
                activeStatusBadge={activeStatusBadge}
                activeHeaderSubtitle={activeHeaderSubtitle}
                canSetActiveAsBrain={canSetActiveAsBrain}
                overseas={overseas}
                visibleGateways={visibleGateways}
                hiddenGatewayCount={hiddenGatewayCount}
                showAllGateways={showAllGateways}
                domesticOfficial={domesticOfficial}
                customPreset={customPreset}
                oauthBusy={oauthBusy}
                copiedDeviceCode={copiedDeviceCode}
                fetchingCustomModels={fetchingCustomModels}
                customFetchedModels={customFetchedModels}
                testResult={testResult}
                isProviderReady={isProviderReady}
                renderProviderChip={renderProviderChip}
                applyActiveAsControlBrain={applyActiveAsControlBrain}
                selectPlanForActive={selectPlanForActive}
                runOAuthSignIn={runOAuthSignIn}
                runImportCodexAuth={runImportCodexAuth}
                runOAuthRefresh={runOAuthRefresh}
                runOAuthSignOut={runOAuthSignOut}
                copyAndOpenDeviceFlow={copyAndOpenDeviceFlow}
                fetchCustomModelsList={fetchCustomModelsList}
                clearAutoFetchForProvider={clearAutoFetchForProvider}
                inlineInputStyle={inlineInputStyle}
              />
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
          </SmoothTabTransition>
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
