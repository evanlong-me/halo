import { createAgentSettingsActions, getFilteredModelsForRole, getSortedProvidersForRole, isAgentProviderReady } from "./actions";
import { chevronDownIcon, cpuIcon } from "../../icons";
import { Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { L, localizeLabel } from "../../../i18n";
import { playSfx } from "../../../agent/voice/sfx";
import { warmUpProviderTls } from "../../../llm/protocol";
import { loadOAuthSessions, oauthSessions, type OAuthProviderId } from "../../../llm/auth/oauth";
import {
  evaluateProviderForRole,
  getActiveProvider,
  getControlProvider,
  getDecisionProvider,
  getFetchedModelsForProvider,
  getProviderForRole,
  getProviderPlan,
  isProviderUsingOAuth,
  PROVIDERS,
  setActiveProviderId,
  setModelSlot,
  settings,
  type ModelRoleId,
  type ProviderPreset,
} from "../../../llm/providers";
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
  SegmentedControl,
  SmoothTabTransition,
  StatusDot,
  SvgIcon,
  UIButton,
} from "../../primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "../../theme";
import { createRoleModelPickerRenderer } from "./RoleModelPicker";
import { ModelSlotsSection } from "./ModelSlotsSection";
import { ProviderConfigSection } from "./ProviderConfigSection";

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

  const {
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
  } = createAgentSettingsActions({
    autoFetchedProviders,
    pickerProviderId,
    testing,
    testResult,
    fetchingModels,
    fetchingCustomModels,
    oauthBusy,
    copiedDeviceCode,
  });

  const isProviderReady = isAgentProviderReady;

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
      testResult.set({
        ok: false,
        text: L("请先填写自定义接口的默认模型名称", "Enter a default model name for the custom API"),
      });
      playSfx("error");
      return;
    }
    setModelSlot("control", { providerId: preset.id, model });
    testResult.set({
      ok: true,
      text: L(
        `已将主脑切换为 ${preset.shortName} · ${model}`,
        `Primary model set to ${preset.shortName} · ${model}`,
      ),
    });
    playSfx("done");
  };

  const followControlForBackground = () => {
    const ctrl = getControlProvider();
    const bgModel =
      ctrl.preset.defaultBackgroundModel || ctrl.model || ctrl.preset.defaultModel;
    setModelSlot("background", { providerId: ctrl.preset.id, model: bgModel });
    testResult.set({
      ok: true,
      text: L(
        `记忆整理已跟随 ${ctrl.preset.shortName} · ${bgModel}`,
        `Memory model now follows ${ctrl.preset.shortName} · ${bgModel}`,
      ),
    });
    playSfx("done");
  };

  const selectProviderForCreds = (p: ProviderPreset) => {
    setActiveProviderId(p.id);
    const { preset, creds } = getActiveProvider();
    warmUpProviderTls(preset, creds);
    testResult.set(null);
    copiedDeviceCode.set(false);
    playSfx("confirm");
  };

  const renderProviderChip = (p: () => ProviderPreset) => (
    <ChoiceChip
      label={localizeLabel(p().shortName)}
      selected={() => settings().activeProviderId === p().id}
      dotColor={() => (isProviderReady(p().id) ? theme().emerald : null)}
      onPress={() => selectProviderForCreds(p())}
    />
  );

  const getFilteredProviders = getSortedProvidersForRole;
  const getFilteredModels = (providerId: string, role: ModelRoleId) =>
    getFilteredModelsForRole(providerId, role, searchQuery());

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
      return ready ? L("已登录", "Signed in") : L("未登录", "Not signed in");
    }
    if (id === "custom") {
      return ready ? L("已配置", "Configured") : L("待填写接口", "Setup needed");
    }
    return ready ? L("已配置", "Configured") : L("未配置密钥", "Key needed");
  };

  const activeHeaderSubtitle = () => {
    const p = active().preset;
    if (activeUsesOAuth()) {
      if (activeOAuthSession()?.connected) {
        return (
          [activeOAuthSession()?.planLabel, activeOAuthSession()?.accountLabel]
            .filter(Boolean)
            .join(" · ") || L("订阅已连接", "Subscription connected")
        );
      }
      return p.id === "openai"
        ? L("直接登录 ChatGPT 账号", "Sign in with your ChatGPT account")
        : L("直接登录 GitHub Copilot 账号", "Sign in with your GitHub Copilot account");
    }
    if (p.id === "custom") {
      return L(
        "支持中转站、NewAPI 或本地 Ollama / LM Studio",
        "Supports OpenAI-compatible relays, NewAPI, or local Ollama / LM Studio",
      );
    }
    return (
      (activePlan()?.subtitle ? localizeLabel(activePlan()!.subtitle!) : undefined) ||
      (p.id === "typesafe"
        ? L("仅用于快速决策加速", "Fast decision acceleration only")
        : p.isGateway
          ? L("聚合多模型订阅 / 网关", "Multi-model gateway / subscription")
          : L("官方直连 API", "Official direct API"))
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
      const shortName = localizeLabel(slot().preset.shortName);
      return m ? `${shortName} · ${m}` : `${shortName} · ${L("选择模型", "Select model")}`;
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
        title={L("Agent 设置", "Agent Settings")}
        onBack={props.onBack}
        switchLabel={L("软件设置", "Settings")}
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
              label: L("模型", "Models"),
              dotColor: () => (isProviderReady(controlSlot().preset.id) ? null : theme().amber),
            },
            { value: "memory", label: L("记忆", "Memory") },
            { value: "capabilities", label: L("能力", "Capabilities") },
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
            label={
              active().preset.id === "openai"
                ? L("登录 ChatGPT", "Sign in to ChatGPT")
                : L("登录 GitHub", "Sign in to GitHub")
            }
            variant="primary"
            size="md"
            disabled={() => oauthBusy()}
            onPress={() => void runOAuthSignIn(active().preset.id as OAuthProviderId)}
          />
        </If>
        <If when={!activeUsesOAuth() || Boolean(activeOAuthSession()?.connected)}>
          <UIButton
            label={
              testing()
                ? L("测试中…", "Testing…")
                : L(
                    `测试 ${active().preset.shortName}`,
                    `Test ${localizeLabel(active().preset.shortName)}`,
                  )
            }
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
