import { chevronLeftIcon, clockIcon, shieldIcon, slidersIcon, sparkIcon, trayIcon as pointerIcon, volumeIcon, zapIcon } from "../icons";
import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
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
  backToAgentsHome,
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
import { OnboardingGuideCard } from "./OnboardingGuideCard";
import type { MainViewProps } from "./MainView";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "../theme";
import {
  HOME_TRAJECTORY_LIMIT,
  TrajectoryDetailView,
  TrajectoryListSection,
} from "../trajectories";

import { resolveMainHeaderStatus, type HeaderStatusInput, type ResolvedHeaderStatus } from "./header-status";


export interface HomeEmptySectionProps {
  props: MainViewProps;
  controlSlot: () => ReturnType<typeof getControlProvider>;
  coreGranted: () => number;
  coreTotal: () => number;
  voiceReadiness: () => ReturnType<typeof getVoiceReadinessSummary>;
  bothVoiceHotkeysDisabled: () => boolean;
  setupStepPermsDone: () => boolean;
  setupStepKeyDone: () => boolean;
  setupStepVoiceDone: () => boolean;
  setupCompletedCount: () => number;
  needsOnboarding: () => boolean;
  nextOnboardingStep: () => "perms" | "key" | "voice" | null;
  executionFeatureTags: () => string[];
  submitVoicePrompt: (text: string) => void;
}

export function HomeEmptySection(p: HomeEmptySectionProps) {
  const { props, controlSlot, coreGranted, coreTotal, voiceReadiness, bothVoiceHotkeysDisabled, setupStepPermsDone, setupStepKeyDone, setupStepVoiceDone, setupCompletedCount, needsOnboarding, nextOnboardingStep, executionFeatureTags, submitVoicePrompt } = p;
  return (
          <View style={{ paddingBottom: 14 }}>
            <If when={liveTimeline().length > 0}>
              <View
                style={{
                  marginHorizontal: 12,
                  marginTop: 10,
                  marginBottom: 6,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderRadius: THEME.radiusCard,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgSubtleSurface,
                  borderWidth: 0.5,
                  borderColor: theme().divider,
                  gap: 6,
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
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                    <StatusDot
                      color={theme().emerald}
                      size={3.5}
                      pulse={realtimeLiveActive() || realtimeLiveConnecting() || agentStatus() === "running"}
                    />
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11,
                        fontWeight: "600",
                        color: theme().textMuted,
                      }}
                    >
                      {realtimeLiveActive() || realtimeLiveConnecting()
                        ? isVoiceInteractionMode()
                          ? "实时对话与同步操控"
                          : "极速执行中"
                        : "执行结果与视觉呈现"}
                    </Text>
                    <Each of={executionFeatureTags()} key={(tag) => tag}>
                      {(tag) => (
                        <View
                          style={{
                            paddingHorizontal: 5,
                            paddingVertical: 1,
                            borderRadius: 4,
                            borderCurve: "continuous",
                            backgroundColor: theme().bgPillSubtle,
                            borderWidth: 0.5,
                            borderColor: theme().dividerSoft,
                          }}
                        >
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 9.5,
                              color: theme().textSecondary,
                            }}
                          >
                            {tag()}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    <If
                      when={Boolean(
                        [...liveTimeline()].reverse().find((i) => i.kind === "assistant")?.title,
                      )}
                    >
                      <UIButton
                        label={outcomeSpeaking() || voiceStatus().speaking ? "停止播报" : "播报"}
                        icon={volumeIcon}
                        variant="secondary"
                        size="sm"
                        tone={() =>
                          outcomeSpeaking() || voiceStatus().speaking ? "emerald" : "default"
                        }
                        onPress={() => {
                          const latestReply =
                            [...liveTimeline()]
                              .reverse()
                              .find((i) => i.kind === "assistant")
                              ?.title?.trim() ?? "";
                          if (!latestReply) return;
                          playSfx("confirm");
                          void toggleSpeakOutcome(extractSpokenSummary(latestReply) || latestReply);
                        }}
                      />
                    </If>
                    <If
                      when={
                        !realtimeLiveActive() &&
                        !realtimeLiveConnecting() &&
                        agentStatus() !== "running"
                      }
                    >
                      <UIButton
                        label="清除"
                        variant="ghost"
                        size="sm"
                        onPress={() => {
                          playSfx("back");
                          liveTimeline.set([]);
                        }}
                      />
                    </If>
                  </View>
                </View>
                <Each of={liveTimeline().slice(-6)} key={(item) => item.id}>
                  {(item) => (
                    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          fontWeight: "600",
                          color:
                            item().kind === "user"
                              ? theme().textMuted
                              : item().kind === "tool"
                                ? theme().emerald
                                : item().ok === false
                                  ? theme().rose
                                  : theme().textPrimary,
                          flexShrink: 0,
                        }}
                      >
                        {item().kind === "user"
                          ? "你"
                          : item().kind === "tool"
                            ? "操控"
                            : item().kind === "system"
                              ? "提示"
                              : "Halo"}
                      </Text>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          flex: 1,
                          fontSize: 11.5,
                          lineHeight: 16,
                          numberOfLines: 3,
                          color:
                            item().kind === "tool"
                              ? theme().textMuted
                              : item().ok === false
                                ? theme().rose
                                : theme().textBody,
                        }}
                      >
                        {item().title}
                      </Text>
                    </View>
                  )}
                </Each>
                <If when={realtimeLiveActive() && realtimeSessionMode() === "live"}>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 10,
                      color: theme().textFaint,
                      marginTop: 2,
                    }}
                  >
                    说「拜拜」结束对话 · 说「提交反馈」反馈问题
                  </Text>
                </If>
              </View>
            </If>

            <If when={ambientCard() !== null}>
              <View
                style={{
                  marginHorizontal: 12,
                  marginTop: 10,
                  marginBottom: 4,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderRadius: THEME.radiusCard,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgSubtleSurface,
                  borderWidth: 0.5,
                  borderColor: theme().divider,
                  gap: 6,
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
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                    <StatusDot color={theme().emerald} size={3.5} />
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11.5,
                        fontWeight: "600",
                        color: theme().textPrimary,
                        numberOfLines: 1,
                      }}
                    >
                      {ambientCard()?.title ?? ""}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <UIButton
                      label="交给我办"
                      variant="primary"
                      size="sm"
                      onPress={() => {
                        const card = acceptAmbientCard();
                        if (card) {
                          submitVoicePrompt(card.actionPrompt);
                        }
                      }}
                    />
                    <UIButton
                      label="忽略"
                      variant="ghost"
                      size="sm"
                      onPress={() => {
                        playSfx("back");
                        dismissAmbientCard(true);
                      }}
                    />
                  </View>
                </View>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11.5,
                    color: theme().textSecondary,
                    numberOfLines: 2,
                  }}
                >
                  {ambientCard()?.draft ?? ""}
                </Text>
              </View>
            </If>

            {/* First-run / Setup Readiness Guide (auto-hides cleanly once all 3 steps are ready) */}
            <OnboardingGuideCard
              props={props}
              setupStepPermsDone={setupStepPermsDone}
              setupStepKeyDone={setupStepKeyDone}
              setupStepVoiceDone={setupStepVoiceDone}
              setupCompletedCount={setupCompletedCount}
              needsOnboarding={needsOnboarding}
              nextOnboardingStep={nextOnboardingStep}
              coreGranted={coreGranted}
              coreTotal={coreTotal}
              voiceReadiness={voiceReadiness}
              bothVoiceHotkeysDisabled={bothVoiceHotkeysDisabled}
              executionFeatureTags={executionFeatureTags}
              controlSlot={controlSlot}
            />

            <SectionTitle text="快捷指令" icon={zapIcon} />

            <View style={{ paddingHorizontal: 10, gap: 2 }}>
              <Each of={pullSuggestions()} key={(p) => p.label}>
                {(p) => (
                  <Button
                    onPress={() => submitVoicePrompt(p().prompt ?? p().label)}
                    style={{
                      height: 36,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 10,
                      borderRadius: THEME.radiusRow,
                      borderCurve: "continuous",
                      gap: 12,
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <Text
                      style={{
                        ...TEXT_BASE,
                        flex: 1,
                        fontSize: 12.5,
                        numberOfLines: 1,
                        color: theme().textPrimary,
                      }}
                    >
                      {p().label}
                    </Text>
                    <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textFaint }}>
                      {p().hint}
                    </Text>
                  </Button>
                )}
              </Each>
            </View>

            <If when={agents().some((a) => a.stepCount > 0)}>
              <TrajectoryListSection
                reusableOnly
                maxItems={HOME_TRAJECTORY_LIMIT}
                onOpenAll={props.onOpenTrajectories}
              />
            </If>

            <If when={bothVoiceHotkeysDisabled() || (setupStepVoiceDone() && voiceReadiness().downloading)}>
              <View
                style={{
                  marginTop: 10,
                  paddingTop: 8,
                  paddingHorizontal: 10,
                  gap: 2,
                  borderTopWidth: 1,
                  borderColor: theme().dividerSoft,
                }}
              >
                <If when={setupStepVoiceDone() && voiceReadiness().downloading}>
                  <Button
                    onPress={() => {
                      playSfx("confirm");
                      props.onOpenAppSettings("audio");
                    }}
                    style={{
                      minHeight: 34,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: THEME.radiusRow,
                      borderCurve: "continuous",
                      justifyContent: "center",
                      gap: 6,
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                        <StatusDot color={theme().amber} size={3.5} pulse />
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 12,
                            color: theme().textSecondary,
                            numberOfLines: 1,
                          }}
                        >
                          正在下载可选离线包
                        </Text>
                      </View>
                      <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textFaint, flexShrink: 0 }}>
                        查看
                      </Text>
                    </View>
                    <DownloadProgressBar
                      progress={voiceReadiness().progress}
                      indeterminate={voiceReadiness().indeterminate}
                      compact
                    />
                  </Button>
                </If>
                <If when={bothVoiceHotkeysDisabled()}>
                  <Button
                    onPress={() => {
                      playSfx("confirm");
                      props.onOpenAppSettings("controls");
                    }}
                    style={{
                      height: 34,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 10,
                      borderRadius: THEME.radiusRow,
                      borderCurve: "continuous",
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                      <StatusDot color={theme().amber} size={3.5} />
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                        语音唤醒快捷键均已关闭
                      </Text>
                    </View>
                    <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textFaint }}>
                      去开启
                    </Text>
                  </Button>
                </If>
              </View>
            </If>
          </View>
  );
}
