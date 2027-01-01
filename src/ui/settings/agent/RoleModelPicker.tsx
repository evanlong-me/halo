import { chevronDownIcon, cpuIcon } from "../../icons";
import { openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { L, localizeLabel } from "../../../i18n";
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


export interface RoleModelPickerProps {
  pickerProviderId: { (): string; set: (v: string) => void };
  searchQuery: { (): string; set: (v: string) => void };
  fetchingModels: { (): boolean; set: (v: boolean) => void };
  expandedRole: { (): ModelRoleId | null; set: (v: ModelRoleId | null) => void };
  isProviderReady: (id: string) => boolean;
  getFilteredProviders: (role: ModelRoleId) => ProviderPreset[];
  getFilteredModels: (providerId: string, role: ModelRoleId) => Array<{ entry: ModelCatalogEntry; supported: boolean; reason?: string }>;
  countMatchingSupported: (providerId: string, role: ModelRoleId) => number;
  refreshModelsForPicker: () => Promise<void>;
  maybeAutoFetchProvider: (id: string) => void;
  jumpToConfigureProvider: (id: string) => void;
  renderRoleBadge: (label: string, accent?: "emerald" | "subtle") => unknown;
  inlineInputStyle: () => Record<string, unknown>;
}

export function createRoleModelPickerRenderer(p: RoleModelPickerProps) {
  const { pickerProviderId, searchQuery, fetchingModels, expandedRole, isProviderReady, getFilteredProviders, getFilteredModels, countMatchingSupported, refreshModelsForPicker, maybeAutoFetchProvider, jumpToConfigureProvider, renderRoleBadge, inlineInputStyle } = p;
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
              placeholder={L(
                `搜索模型，或直接输入 ${currentPreset().shortName} 模型名…`,
                `Search models or enter a ${localizeLabel(currentPreset().shortName)} model ID…`,
              )}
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
            label={fetchingModels() ? L("同步中…", "Syncing…") : L("刷新模型", "Refresh Models")}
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
                            {localizeLabel(p().shortName)}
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
                            {L("不适用", "N/A")}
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
                      {L(`使用该模型名：${customQuery()}`, `Use model: ${customQuery()}`)}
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
                            {row().reason ?? L("不适用", "N/A")}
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
                        ? L(
                            "在上方输入模型名称，或在下方点「拉取列表」",
                            'Enter a model name above or click "Fetch Models" below',
                          )
                        : L("未找到匹配的模型", "No matching models")}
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
              {L(
                `${currentPreset().shortName} 尚未完成接入，选好模型后请在下方配置`,
                `${localizeLabel(currentPreset().shortName)} is not configured yet — add credentials below`,
              )}
            </Text>
            <UIButton
              label={L(
                `去配置 ${currentPreset().shortName}`,
                `Configure ${localizeLabel(currentPreset().shortName)}`,
              )}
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

  return renderRolePicker;
}
