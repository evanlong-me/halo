import { chevronLeftIcon, clockIcon, shieldIcon, slidersIcon, sparkIcon, trayIcon as pointerIcon, volumeIcon, zapIcon } from "../icons";
import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import { L, localizeLabel } from "../../i18n";
import { recentMemoryHint } from "../../agent/memory";
import {
  acceptAmbientCard,
  ambientCard,
  dismissAmbientCard,
  pullSuggestions,
} from "../../agent/memory/proactive";
import { pttPressed } from "../../agent/voice/ptt";
import {
  agentStatus,
  agentStatusText,
  extractSpokenSummary,
  injectRealtimeTextTurn,
  liveTimeline,
  realtimeActionRunning,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLiveStatus,
  realtimePttHolding,
  realtimePttStandby,
  realtimeSessionMode,
  resumeTask,
  retryLastTask,
  startTask,
  steerTask,
  stopRealtimeActionOnly,
  stopRealtimeLiveCall,
  stopTask,
  toggleRealtimeMute,
} from "../../agent/runtime";
import { activeAgent, agents } from "../../agent/memory/sessions";
import { playSfx } from "../../agent/voice/sfx";
import { lastSkillLoadedHint } from "../../agent/tools/skills";
import {
  applyPreparedUpdateNow,
  downloadAndPrepareUpdate,
  openManualDownloadPage,
  openUpdatePrompt,
  updateState,
} from "../../agent/system/updater";
import {
  getVoiceDialectProfile,
  getVoiceReadinessSummary,
  isLocalVoiceReady,
  outcomeSpeaking,
  stopVoiceAll,
  toggleSpeakOutcome,
  voiceNotice,
  voiceStatus,
} from "../../agent/voice";
import {
  formatHotkeySymbol,
  getControlProvider,
  hasCredentialsAuth,
  isVoiceInteractionMode,
  setInteractionMode,
  settings,
  type InteractionMode,
} from "../../llm/providers";
import type { PermissionItem } from "../../native";
import type { AgentSettingsTab } from "../settings/agent";
import type { AppSettingsTab } from "../settings/app";
import {
  DownloadProgressBar,
  footerBarStyle,
  HairlineProgress,
  Keycap,
  SectionTitle,
  SegmentedControl,
  settingsCardStyle,
  StatusDot,
  SvgIcon,
  UIButton,
  VerticalDivider,
} from "../primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "../theme";
import type { HomeViewProps } from "./HomeView";

export interface OnboardingGuideCardProps {
  props: HomeViewProps;
  setupStepPermsDone: () => boolean;
  setupStepKeyDone: () => boolean;
  setupStepVoiceDone: () => boolean;
  setupCompletedCount: () => number;
  needsOnboarding: () => boolean;
  nextOnboardingStep: () => "perms" | "key" | "voice" | null;
  coreGranted: () => number;
  coreTotal: () => number;
  voiceReadiness: () => ReturnType<typeof getVoiceReadinessSummary>;
  bothVoiceHotkeysDisabled: () => boolean;
  executionFeatureTags: () => string[];
  controlSlot: () => ReturnType<typeof getControlProvider>;
}

export function OnboardingGuideCard(p: OnboardingGuideCardProps) {
  const { props, setupStepPermsDone, setupStepKeyDone, setupStepVoiceDone, setupCompletedCount, needsOnboarding, nextOnboardingStep, coreGranted, coreTotal, voiceReadiness, bothVoiceHotkeysDisabled, executionFeatureTags, controlSlot } = p;
  return (
    <View>
            <If when={needsOnboarding()}>
              <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 4 }}>
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingTop: 11,
                      paddingBottom: 9,
                      gap: 7,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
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
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 12,
                          fontWeight: "600",
                          color: theme().textPrimary,
                        }}
                      >
                        {L("开始前准备", "Setup Checklist")}
                      </Text>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          fontVariant: ["tabular-nums"],
                          color: theme().textMuted,
                        }}
                      >
                        {`${setupCompletedCount()}/3`}
                      </Text>
                    </View>
                    <HairlineProgress
                      total={3}
                      filled={setupCompletedCount()}
                      color={theme().emerald}
                    />
                  </View>

                  {/* Step 1: System Permissions */}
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
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                      <StatusDot
                        color={setupStepPermsDone() ? theme().emerald : theme().amber}
                        size={3.5}
                      />
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 12,
                            color: setupStepPermsDone() ? theme().textMuted : theme().textPrimary,
                            numberOfLines: 1,
                          }}
                        >
                          {setupStepPermsDone()
                            ? L("系统权限已开启", "System permissions granted")
                            : L(
                                `开启系统权限（还差 ${coreTotal() - coreGranted()} 项）`,
                                `Grant system permissions (${coreTotal() - coreGranted()} left)`,
                              )}
                        </Text>
                      </View>
                    </View>
                    <If when={!setupStepPermsDone()}>
                      <UIButton
                        label={L("去开启", "Grant")}
                        variant={nextOnboardingStep() === "perms" ? "primary" : "secondary"}
                        size="sm"
                        onPress={() => {
                          playSfx("confirm");
                          props.onOpenPermissions();
                        }}
                      />
                    </If>
                    <If when={setupStepPermsDone()}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().emerald }}>
                        {L("已就绪", "Ready")}
                      </Text>
                    </If>
                  </View>

                  {/* Step 2: Model API Key */}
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
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                      <StatusDot
                        color={setupStepKeyDone() ? theme().emerald : theme().amber}
                        size={3.5}
                      />
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 12,
                            color: setupStepKeyDone() ? theme().textMuted : theme().textPrimary,
                            numberOfLines: 1,
                          }}
                        >
                          {setupStepKeyDone()
                            ? L(
                                `已配置主力模型 · ${controlSlot().preset.shortName}`,
                                `Primary model ready · ${localizeLabel(controlSlot().preset.shortName)}`,
                              )
                            : L("配置主力模型密钥", "Configure primary model API key")}
                        </Text>
                      </View>
                    </View>
                    <If when={!setupStepKeyDone()}>
                      <UIButton
                        label={L("去设置", "Configure")}
                        variant={nextOnboardingStep() === "key" ? "primary" : "secondary"}
                        size="sm"
                        onPress={() => {
                          playSfx("confirm");
                          props.onOpenAgentSettings("model");
                        }}
                      />
                    </If>
                    <If when={setupStepKeyDone()}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().emerald }}>
                        {L("已就绪", "Ready")}
                      </Text>
                    </If>
                  </View>

                  {/* Step 3: Offline Voice Packs */}
                  <View
                    style={{
                      minHeight: 42,
                      paddingHorizontal: 14,
                      paddingVertical: 7,
                      justifyContent: "center",
                      gap: 6,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                        <StatusDot
                          color={
                            setupStepVoiceDone()
                              ? theme().emerald
                              : voiceReadiness().hasError
                                ? theme().rose
                                : theme().amber
                          }
                          size={3.5}
                          pulse={voiceReadiness().downloading}
                        />
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 12,
                            color: setupStepVoiceDone()
                              ? theme().textMuted
                              : voiceReadiness().hasError
                                ? theme().rose
                                : theme().textPrimary,
                            numberOfLines: 1,
                          }}
                        >
                          {setupStepVoiceDone()
                            ? L("离线语音包已就绪", "Offline voice packs ready")
                            : voiceReadiness().headline}
                        </Text>
                      </View>
                      <If when={!setupStepVoiceDone()}>
                        <UIButton
                          label={voiceReadiness().actionLabel}
                          variant={
                            nextOnboardingStep() === "voice" && !voiceReadiness().downloading
                              ? "primary"
                              : "secondary"
                          }
                          size="sm"
                          onPress={() => {
                            playSfx("confirm");
                            props.onOpenAppSettings("audio");
                          }}
                        />
                      </If>
                      <If when={setupStepVoiceDone()}>
                        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().emerald }}>
                          {L("已就绪", "Ready")}
                        </Text>
                      </If>
                    </View>
                    <If when={voiceReadiness().downloading}>
                      <DownloadProgressBar
                        progress={voiceReadiness().progress}
                        indeterminate={voiceReadiness().indeterminate}
                        compact
                      />
                    </If>
                  </View>
                </View>
              </View>
            </If>
    </View>
  );
}
