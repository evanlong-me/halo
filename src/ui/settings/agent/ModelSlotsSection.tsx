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
                  title="模型分工"
                  icon={cpuIcon}
                  right="配好主脑即可使用"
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
                        看屏幕 · 理解对话 · 操作电脑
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
                        常规操作步 · 建议极速
                      </Text>
                    </View>
                    <SegmentedControl<ThinkingLevel>
                      size="md"
                      width={204}
                      value={() => controlSlot().fastThinkingLevel}
                      onChange={(lvl) => setControlFastThinkingLevel(lvl)}
                      options={THINKING_LEVEL_OPTIONS}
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
                        思考深度
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textFaint }}>
                        复杂推理 · 纠偏与语音模式
                      </Text>
                    </View>
                    <SegmentedControl<ThinkingLevel>
                      size="md"
                      width={204}
                      value={() => controlSlot().thinkingLevel}
                      onChange={(lvl) => setModelSlotThinkingLevel("control", lvl)}
                      options={THINKING_LEVEL_OPTIONS}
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
                        {`${controlSlot().preset.shortName} 未配置 · 请在下方登录或填写密钥`}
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
                          ? "快速分流快慢脑 · 校验界面进度"
                          : "可选加速 · 默认由主脑自动切换"}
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
                            {`${decisionSlot().preset.shortName} 未配置 · 自动回退主脑`}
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
                        后台提炼记忆与笔记 · 建议轻量模型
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
                    <SegmentedControl<ThinkingLevel>
                      size="md"
                      width={204}
                      value={() => backgroundSlot().thinkingLevel}
                      onChange={(lvl) => setModelSlotThinkingLevel("background", lvl)}
                      options={THINKING_LEVEL_OPTIONS}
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
                        {`${backgroundSlot().preset.shortName} 未配置 · 暂未生效`}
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
  );
}
