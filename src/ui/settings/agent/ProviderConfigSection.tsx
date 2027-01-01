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

export type AgentSettingsTab = "model" | "memory" | "capabilities";

import { ProviderAuthBranches } from "./ProviderAuthBranches";
import { createRoleModelPickerRenderer } from "./RoleModelPicker";

export interface ProviderConfigSectionProps {
  active: () => ReturnType<typeof getActiveProvider>;
  activePlan: () => ReturnType<typeof getProviderPlan>;
  activeUsesOAuth: () => boolean;
  activeOAuthSession: () => ReturnType<typeof oauthSessions>["openai"] | null;
  activeStatusBadge: () => string;
  activeHeaderSubtitle: () => string;
  canSetActiveAsBrain: () => boolean;
  overseas: () => ProviderPreset[];
  visibleGateways: () => ProviderPreset[];
  hiddenGatewayCount: () => number;
  showAllGateways: { (): boolean; set: (v: boolean) => void };
  domesticOfficial: () => ProviderPreset[];
  customPreset: () => ProviderPreset;
  oauthBusy: { (): boolean; set: (v: boolean) => void };
  copiedDeviceCode: { (): boolean; set: (v: boolean) => void };
  fetchingCustomModels: { (): boolean; set: (v: boolean) => void };
  customFetchedModels: () => ReturnType<typeof getFetchedModelsForProvider>;
  testResult: { (): { ok: boolean; text: string } | null; set: (v: { ok: boolean; text: string } | null) => void };
  isProviderReady: (id: string) => boolean;
  renderProviderChip: (p: () => ProviderPreset) => any;
  applyActiveAsControlBrain: () => void;
  selectPlanForActive: (planId: string) => void;
  runOAuthSignIn: (id: OAuthProviderId) => Promise<void>;
  runImportCodexAuth: () => Promise<void>;
  runOAuthRefresh: (id: OAuthProviderId) => Promise<void>;
  runOAuthSignOut: (id: OAuthProviderId) => Promise<void>;
  copyAndOpenDeviceFlow: (code: string, url: string) => Promise<void>;
  fetchCustomModelsList: () => Promise<void>;
  clearAutoFetchForProvider: (id: string) => void;
  inlineInputStyle: () => Record<string, unknown>;
}

export function ProviderConfigSection(p: ProviderConfigSectionProps) {
  const { active, activePlan, activeUsesOAuth, activeOAuthSession, activeStatusBadge, activeHeaderSubtitle, canSetActiveAsBrain, overseas, visibleGateways, hiddenGatewayCount, showAllGateways, domesticOfficial, customPreset, oauthBusy, copiedDeviceCode, fetchingCustomModels, customFetchedModels, testResult, isProviderReady, renderProviderChip, applyActiveAsControlBrain, selectPlanForActive, runOAuthSignIn, runImportCodexAuth, runOAuthRefresh, runOAuthSignOut, copyAndOpenDeviceFlow, fetchCustomModelsList, clearAutoFetchForProvider, inlineInputStyle } = p;
  return (
              <View>
                <SettingsGroupHeader
                  title={L("账号与接口配置", "Accounts & API Providers")}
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
                        {L("账号订阅与海外官方", "Global & Subscription")}
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Each of={overseas()} key={(p) => p.id}>
                          {(p) => renderProviderChip(p)}
                        </Each>
                      </View>
                    </View>

                    <View style={{ gap: 6 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                        {L("订阅与聚合网关", "Gateways & Aggregators")}
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Each of={visibleGateways()} key={(p) => p.id}>
                          {(p) => renderProviderChip(p)}
                        </Each>
                        <If when={hiddenGatewayCount() > 0 || showAllGateways()}>
                          <ChoiceChip
                            label={showAllGateways() ? L("收起", "Less") : `+${hiddenGatewayCount()}`}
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
                        {L("国内官方", "China Official")}
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Each of={domesticOfficial()} key={(p) => p.id}>
                          {(p) => renderProviderChip(p)}
                        </Each>
                      </View>
                    </View>

                    <View style={{ gap: 6 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                        {L("自定义接口（中转站 / 本地模型）", "Custom API (Relay / Local)")}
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
                          {L(
                            "任意 OpenAI 兼容中转站、NewAPI 或本机 Ollama",
                            "Any OpenAI-compatible relay, NewAPI, or local Ollama",
                          )}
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
                        {localizeLabel(active().preset.name)}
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
                        label={L("设为主脑", "Use as Primary")}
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
                        {active().preset.planLabel
                          ? localizeLabel(active().preset.planLabel!)
                          : L("套餐线路", "Plan / Endpoint")}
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
                              label={localizeLabel(pl().label)}
                              selected={() => activePlan()?.id === pl().id}
                              onPress={() => selectPlanForActive(pl().id)}
                            />
                          )}
                        </Each>
                      </View>
                    </View>
                  </If>

                  {/* Branch A: OAuth Subscription Sign-In (ChatGPT / GitHub Copilot) */}
                  <ProviderAuthBranches
                    active={active}
                    activePlan={activePlan}
                    activeUsesOAuth={activeUsesOAuth}
                    activeOAuthSession={activeOAuthSession}
                    oauthBusy={oauthBusy}
                    copiedDeviceCode={copiedDeviceCode}
                    fetchingCustomModels={fetchingCustomModels}
                    customFetchedModels={customFetchedModels}
                    testResult={testResult}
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
              </View>
  );
}
