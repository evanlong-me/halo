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
  setModelSlot,
  setModelSlotThinkingLevel,
  setProviderPlan,
  settings,
  syncOpenRouterCatalog,
  THINKING_LEVEL_OPTIONS,
  updateActiveCredentials,
  type ModelCatalogEntry,
  type ModelRoleId,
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

const ROLE_META: Array<{ id: ModelRoleId; title: string; subtitle: string }> = [
  { id: "control", title: "主力模型", subtitle: "实时对话、看屏理解与桌面操作" },
  { id: "decision", title: "快速决策", subtitle: "高频状态校验与极速意图裁决" },
  { id: "background", title: "后台整理", subtitle: "自动整理记忆与个人知识库" },
];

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

export function AgentSettingsView(props: AgentSettingsViewProps) {
  const testing = signal(false);
  const testResult = signal<{ ok: boolean; text: string } | null>(null);
  const expandedRole = signal<ModelRoleId | null>(null);
  const pickerProviderId = signal<string>("openai");
  const searchQuery = signal<string>("");
  const fetchingModels = signal(false);
  const oauthBusy = signal(false);
  const copiedDeviceCode = signal(false);
  const showAllGateways = signal(false);
  const autoFetchedProviders = new Set<string>();
  void loadOAuthSessions();

  const maybeAutoFetchProvider = (providerId: string) => {
    // Always keep the unified public OpenRouter registry fresh (zero API key required, 6h cache)
    // so every provider shows up-to-date models immediately when the picker opens.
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

  const overseas = () => PROVIDERS.filter((p) => p.group === "overseas");
  const allGateways = () => PROVIDERS.filter((p) => p.group === "gateway");
  const visibleGateways = () => {
    const list = allGateways();
    if (showAllGateways()) return list;
    const curId = settings().activeProviderId;
    return list.filter((p) => p.featured || p.id === curId || hasAuth(p.id));
  };
  const hiddenGatewayCount = () => Math.max(0, allGateways().length - visibleGateways().length);
  const domestic = () => PROVIDERS.filter((p) => p.group === "domestic");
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

  const hasAuth = (providerId: string) => hasProviderAuth(providerId);
  const hasChipDot = (providerId: string) => {
    if (providerId === "custom") {
      const c = settings().providers.custom;
      return Boolean(c?.apiKey.trim() || c?.model.trim());
    }
    return hasProviderAuth(providerId);
  };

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
          ? `已从 OpenRouter 同步 ${preset.shortName} 的 ${list.length} 个最新模型`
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
        text: list.length > 0 ? `令牌已刷新 · 已同步 ${list.length} 个模型` : "订阅令牌已刷新",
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
    testing.set(true);
    testResult.set(null);
    playSfx("send");
    try {
      const { preset, creds } = active();
      const ctrl = getControlProvider();
      const modelToTest =
        ctrl.preset.id === preset.id && ctrl.model.trim()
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
        text: res.ok ? `连接成功 · ${res.latencyMs} 毫秒` : res.message,
      });
    } finally {
      testing.set(false);
    }
  };

  const renderProviderChip = (p: () => ProviderPreset) => (
    <ChoiceChip
      label={p().shortName}
      selected={() => settings().activeProviderId === p().id}
      dotColor={() => (hasChipDot(p().id) ? theme().emerald : null)}
      onPress={() => selectProviderForCreds(p())}
    />
  );

  const getFilteredProviders = (role: ModelRoleId): ProviderPreset[] => {
    const supported: ProviderPreset[] = [];
    const unsupported: ProviderPreset[] = [];
    for (const p of PROVIDERS) {
      if (evaluateProviderForRole(p, role).supported) {
        supported.push(p);
      } else {
        unsupported.push(p);
      }
    }
    return [...supported, ...unsupported];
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
          borderBottomWidth: 1,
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
              placeholder={`搜索 ${currentPreset().shortName} 或其他厂家模型…`}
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

        {/* Two-Pane Picker: Unified Providers (Left) | Provider Models (Right) */}
        <View
          style={{
            height: 216,
            flexDirection: "row",
            borderRadius: THEME.radiusControl,
            borderCurve: "continuous",
            borderWidth: 0.5,
            borderColor: theme().dividerSoft,
            backgroundColor: theme().bgCard,
            overflow: "hidden",
          }}
        >
          {/* Left: Unified Provider List */}
          <View
            style={{
              width: 136,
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
                            color={
                              hasChipDot(p().id) ? theme().emerald : theme().textFaint
                            }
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
                                : theme().textSecondary,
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
                            不支持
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
                      {`使用自定义模型：${customQuery()}`}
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
                            {row().reason ?? "不支持"}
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
                        ? "在上方输入自定义模型名称或点击「刷新模型」"
                        : "未找到匹配的模型"}
                    </Text>
                  </View>
                </If>
              </View>
            </Scroll>
          </View>
        </View>
      </View>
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
              dotColor: () =>
                hasAuth(getProviderForRole("control").preset.id) ? null : theme().amber,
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
              {/* Section 1: Mode-First Model Slots */}
              <View>
                <SettingsGroupHeader
                  title="模型分配"
                  icon={cpuIcon}
                  right="按用途自由搭配"
                />
                <View style={settingsCardStyle()}>
                  <Each of={ROLE_META} key={(r) => r.id}>
                    {(roleMeta) => {
                      const isDecisionRole = () => roleMeta().id === "decision";
                      const slot = () => getProviderForRole(roleMeta().id);
                      const isExpanded = () => expandedRole() === roleMeta().id;
                      const slotAuthed = () => hasAuth(slot().preset.id);
                      const decisionEnabled = () => getDecisionProvider().enabled;
                      return (
                        <View>
                          <Button
                            onPress={() => toggleRolePicker(roleMeta().id)}
                            style={{
                              minHeight: 46,
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              paddingHorizontal: 14,
                              paddingVertical: 8,
                              gap: 10,
                              borderBottomWidth: 1,
                              borderColor: theme().dividerSoft,
                              backgroundColor: isExpanded()
                                ? theme().bgSubtleSurface
                                : "transparent",
                              ...TRANSITION_FAST,
                            }}
                            hoverStyle={{ backgroundColor: theme().bgRowHover }}
                          >
                            <View style={{ gap: 1, flex: 1, minWidth: 0 }}>
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 12,
                                  fontWeight: "500",
                                  numberOfLines: 1,
                                  color: theme().textPrimary,
                                }}
                              >
                                {roleMeta().title}
                              </Text>
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 10,
                                  numberOfLines: 1,
                                  color: theme().textFaint,
                                }}
                              >
                                {roleMeta().subtitle}
                              </Text>
                            </View>

                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 6,
                                flexShrink: 0,
                                maxWidth: "56%",
                                justifyContent: "flex-end",
                                minWidth: 0,
                              }}
                            >
                              <StatusDot
                                color={
                                  isDecisionRole() && !decisionEnabled()
                                    ? theme().textFaint
                                    : slotAuthed()
                                      ? theme().emerald
                                      : theme().amber
                                }
                                size={3.5}
                              />
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 11.5,
                                  numberOfLines: 1,
                                  color: theme().textSecondary,
                                }}
                              >
                                {isDecisionRole() && !decisionEnabled()
                                  ? `未启用 · ${slot().preset.shortName}`
                                  : `${slot().preset.shortName} · ${slot().model}`}
                              </Text>
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 10,
                                  color: theme().textFaint,
                                }}
                              >
                                {isExpanded() ? "▴" : "▾"}
                              </Text>
                            </View>
                          </Button>

                          {/* Decision role has its own compact toggle/confidence/timeout bar;
                              control & background slots keep independent Thinking Level chips. */}
                          <If when={isDecisionRole()}>
                            <DecisionSlotControls />
                          </If>
                          <If when={!isDecisionRole()}>
                            <View
                              style={{
                                minHeight: 34,
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                paddingHorizontal: 14,
                                paddingVertical: 5,
                                gap: 10,
                                borderBottomWidth: 1,
                                borderColor: theme().dividerSoft,
                                backgroundColor: theme().bgCard,
                              }}
                            >
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 10.5,
                                  color: theme().textFaint,
                                }}
                              >
                                思考等级
                              </Text>
                              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                                <Each of={THINKING_LEVEL_OPTIONS} key={(opt) => opt.value}>
                                  {(opt) => (
                                    <ChoiceChip
                                      label={opt().label}
                                      selected={() => slot().thinkingLevel === opt().value}
                                      onPress={() => {
                                        setModelSlotThinkingLevel(roleMeta().id, opt().value);
                                        playSfx("confirm");
                                      }}
                                    />
                                  )}
                                </Each>
                              </View>
                            </View>
                          </If>

                          <If when={isExpanded()}>{renderRolePicker(roleMeta().id)}</If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </View>

              {/* Section 2: Unified Provider Credentials & Subscriptions */}
              <View>
                <SettingsGroupHeader
                  title="服务商配置"
                  dotColor={hasAuth(active().preset.id) ? theme().emerald : theme().amber}
                  right={
                    hasAuth(active().preset.id)
                      ? activeUsesOAuth()
                        ? "已登录"
                        : "已配置"
                      : activeUsesOAuth()
                        ? "未登录"
                        : "未配置密钥"
                  }
                />
                <View style={settingsCardStyle()}>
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
                        海外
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
                        国内与自定义
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Each of={domestic()} key={(p) => p.id}>
                          {(p) => renderProviderChip(p)}
                        </Each>
                      </View>
                    </View>
                  </View>

                  {/* Selected Provider Header */}
                  <View
                    style={{
                      height: 38,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      gap: 10,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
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
                      {activeUsesOAuth()
                        ? activeOAuthSession()?.connected
                          ? [
                              activeOAuthSession()?.planLabel,
                              activeOAuthSession()?.accountLabel,
                            ]
                              .filter(Boolean)
                              .join(" · ") || "订阅已连接"
                          : active().preset.id === "openai"
                            ? "Plus / Pro / Team 订阅"
                            : "Copilot 订阅登录"
                        : activePlan()?.subtitle ||
                          (active().preset.id === "custom"
                            ? "本地 / 兼容接口"
                            : active().preset.isGateway
                              ? "订阅 / 聚合网关"
                              : "按量付费")}
                    </Text>
                  </View>

                  {/* Progressive Disclosure: Mode / Plan Strip (only when provider has multiple plans) */}
                  <If when={(active().preset.plans?.length ?? 0) > 1}>
                    <View
                      style={{
                        minHeight: 40,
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

                  {/* Branch A: OAuth Subscription Sign-In (OpenAI ChatGPT / GitHub Copilot) */}
                  <If when={activeUsesOAuth()}>
                    <View>
                      {/* Connected Account Row */}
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

                      {/* Device Code Flow Pending (GitHub Copilot) */}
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
                            在 GitHub 页面输入上方配对码，完成授权后将自动连接
                          </Text>
                        </View>
                      </If>

                      {/* Browser PKCE / Exchanging Pending */}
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

                      {/* Idle / Error Sign-In Action Row */}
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
                                ? "直接复用现有 ChatGPT 订阅额度，无需单独购买 API"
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

                  {/* Branch B: API Key & Plan Endpoint Inputs */}
                  <If when={!activeUsesOAuth()}>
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
                          服务地址
                        </Text>
                        <Input
                          value={active().creds.baseUrl}
                          onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
                          placeholder={activePlan()?.baseUrl ?? active().preset.defaultBaseUrl}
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
        <UIButton
          label={testing() ? "测试中…" : `测试 ${active().preset.shortName}`}
          variant="primary"
          size="md"
          disabled={() => testing()}
          onPress={() => void runTest()}
        />
      </View>
    </View>
  );
}
