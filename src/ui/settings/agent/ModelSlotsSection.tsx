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
  getThinkingLevelOptions,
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

export interface ModelSlotsSectionProps {
  controlSlot: () => ReturnType<typeof getProviderForRole>;
  decisionSlot: () => ReturnType<typeof getProviderForRole>;
  decisionState: () => ReturnType<typeof getDecisionProvider>;
  backgroundSlot: () => ReturnType<typeof getProviderForRole>;
  expandedRole: { (): ModelRoleId | null; set: (v: ModelRoleId | null) => void };
  isProviderReady: (id: string) => boolean;
  jumpToConfigureProvider: (id: string) => void;
  followControlForBackground: () => void;
  renderModelSelectPill: (role: ModelRoleId, slot: () => ReturnType<typeof getProviderForRole>) => any;
  renderRolePicker: (role: ModelRoleId) => any;
  renderRoleBadge: (label: string, accent?: "emerald" | "subtle") => any;
}

export function ModelSlotsSection(p: ModelSlotsSectionProps) {
  const { controlSlot, decisionSlot, decisionState, backgroundSlot, expandedRole, isProviderReady, jumpToConfigureProvider, followControlForBackground, renderModelSelectPill, renderRolePicker, renderRoleBadge } = p;
  return (
              <View style={{ gap: 8 }}>
                <SettingsGroupHeader
                  title={L("模型分工", "Model Roles")}
                  icon={cpuIcon}
                  right={L("配好主脑即可使用", "Only Primary is required")}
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
                          {L("主脑", "Primary")}
                        </Text>
                        {renderRoleBadge(L("核心", "Core"), "emerald")}
                      </View>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          color: theme().textMuted,
                          numberOfLines: 1,
                        }}
                      >
                        {L("看屏幕 · 理解对话 · 操作电脑", "Screen vision · dialogue · desktop control")}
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
                        {L("执行步思考", "Action Thinking")}
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textFaint }}>
                        {L("常规操作步 · 建议极速", "Routine steps · Minimal recommended")}
                      </Text>
                    </View>
                    <SegmentedControl<ThinkingLevel>
                      size="md"
                      width={204}
                      value={() => controlSlot().fastThinkingLevel}
                      onChange={(lvl) => setControlFastThinkingLevel(lvl)}
                      options={getThinkingLevelOptions()}
                    />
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
                        {L("思考深度", "Reasoning Depth")}
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textFaint }}>
                        {L("复杂推理 · 纠偏与语音模式", "Complex reasoning · recovery & voice")}
                      </Text>
                    </View>
                    <SegmentedControl<ThinkingLevel>
                      size="md"
                      width={204}
                      value={() => controlSlot().thinkingLevel}
                      onChange={(lvl) => setModelSlotThinkingLevel("control", lvl)}
                      options={getThinkingLevelOptions()}
                    />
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
                        {L(
                          `${controlSlot().preset.shortName} 未配置 · 请在下方登录或填写密钥`,
                          `${localizeLabel(controlSlot().preset.shortName)} not configured · sign in or add a key below`,
                        )}
                      </Text>
                      <UIButton
                        label={L("去配置", "Configure")}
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
                          {L("快速决策", "Fast Decision")}
                        </Text>
                        {renderRoleBadge(L("可选加速", "Optional"), "subtle")}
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
                          ? L("快速分流快慢脑 · 校验界面进度", "Routes fast/slow steps & verifies UI progress")
                          : L("可选加速 · 默认由主脑自动切换", "Optional accelerator · handled by Primary by default")}
                      </Text>
                    </View>
                    <PillToggle
                      enabled={() => decisionState().enabled}
                      onLabel={L("开启", "On")}
                      offLabel={L("关闭", "Off")}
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
                          {L("决策模型", "Decision Model")}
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
                            {L(
                              `${decisionSlot().preset.shortName} 未配置 · 自动回退主脑`,
                              `${localizeLabel(decisionSlot().preset.shortName)} not configured · falling back to Primary`,
                            )}
                          </Text>
                          <UIButton
                            label={L("去配置", "Configure")}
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
                          {L("记忆整理", "Memory Worker")}
                        </Text>
                        {renderRoleBadge(L("后台", "Background"), "subtle")}
                      </View>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          color: theme().textMuted,
                          numberOfLines: 1,
                        }}
                      >
                        {L(
                          "后台提炼记忆与笔记 · 建议轻量模型",
                          "Distills memories & notes · lightweight model recommended",
                        )}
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
                      {L("思考深度", "Reasoning Depth")}
                    </Text>
                    <SegmentedControl<ThinkingLevel>
                      size="md"
                      width={204}
                      value={() => backgroundSlot().thinkingLevel}
                      onChange={(lvl) => setModelSlotThinkingLevel("background", lvl)}
                      options={getThinkingLevelOptions()}
                    />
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
                        {L(
                          `${backgroundSlot().preset.shortName} 未配置 · 暂未生效`,
                          `${localizeLabel(backgroundSlot().preset.shortName)} not configured · inactive`,
                        )}
                      </Text>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        <If when={isProviderReady(controlSlot().preset.id)}>
                          <UIButton
                            label={L("跟随主脑", "Match Primary")}
                            variant="secondary"
                            size="sm"
                            onPress={followControlForBackground}
                          />
                        </If>
                        <UIButton
                          label={L("去配置", "Configure")}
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
  );
}
