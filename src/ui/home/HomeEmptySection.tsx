import { volumeIcon, zapIcon } from "../icons";
import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { L } from "../../i18n";
import { isLocalSpeechBusy } from "../../agent/live";
import {
  acceptAmbientCard,
  ambientCard,
  dismissAmbientCard,
  getDefaultQuickPrompts,
  pullSuggestions,
} from "../../agent/memory/proactive";
import {
  agentStatus,
  extractSpokenSummary,
  liveTimeline,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeSessionMode,
} from "../../agent/runtime";
import { agents } from "../../agent/memory/sessions";
import { playSfx } from "../../agent/voice/sfx";
import {
  getVoiceReadinessSummary,
  outcomeSpeaking,
  stopVoiceAll,
  toggleSpeakOutcome,
  voiceStatus,
} from "../../agent/voice";
import { getControlProvider, isVoiceInteractionMode } from "../../llm/providers";
import {
  SectionTitle,
  StatusDot,
  UIButton,
} from "../primitives";
import { OnboardingGuideCard } from "./OnboardingGuideCard";
import { HomeStatusNotices } from "./HomeStatusNotices";
import type { HomeViewProps } from "./HomeView";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "../theme";
import { HOME_TRAJECTORY_LIMIT, TrajectoryListSection } from "../trajectories";


export interface HomeEmptySectionProps {
  props: HomeViewProps;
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
                          ? L("实时对话与同步操控", "Live Voice & Control")
                          : L("极速执行中", "Fast Execution")
                        : L("执行结果与视觉呈现", "Results & Visual Output")}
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
                        label={
                          outcomeSpeaking() || voiceStatus().speaking || isLocalSpeechBusy()
                            ? L("停止播报", "Stop")
                            : L("播报", "Speak")
                        }
                        icon={volumeIcon}
                        variant="secondary"
                        size="sm"
                        tone={() =>
                          outcomeSpeaking() || voiceStatus().speaking || isLocalSpeechBusy() ? "emerald" : "default"
                        }
                        onPress={() => {
                          if (outcomeSpeaking() || voiceStatus().speaking || isLocalSpeechBusy()) {
                            if (!realtimeLiveActive()) playSfx("back");
                            stopVoiceAll();
                            return;
                          }
                          const latestReply =
                            [...liveTimeline()]
                              .reverse()
                              .find((i) => i.kind === "assistant")
                              ?.title?.trim() ?? "";
                          if (!latestReply) return;
                          if (!realtimeLiveActive()) playSfx("confirm");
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
                        label={L("清除", "Clear")}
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
                          ? L("你", "You")
                          : item().kind === "tool"
                            ? L("操控", "Action")
                            : item().kind === "system"
                              ? L("提示", "Note")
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
                    {L(
                      "说「拜拜」结束对话 · 说「提交反馈」反馈问题",
                      'Say "bye" to end · Say "send feedback" to report an issue',
                    )}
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
                      label={L("交给我办", "Run")}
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
                      label={L("忽略", "Dismiss")}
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

            <SectionTitle text={L("快捷指令", "Quick Commands")} icon={zapIcon} />

            <View style={{ paddingHorizontal: 10, gap: 2 }}>
              <Each
                of={(() => {
                  const raw = pullSuggestions();
                  return raw.length > 0 ? raw : getDefaultQuickPrompts();
                })()}
                key={(p) => p.label}
              >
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
                onOpenDetail={props.onOpenTrajectoryDetail}
              />
            </If>

            <HomeStatusNotices
              showDownloading={() => setupStepVoiceDone() && voiceReadiness().downloading}
              showHotkeysDisabled={bothVoiceHotkeysDisabled}
              progress={() => voiceReadiness().progress}
              indeterminate={() => voiceReadiness().indeterminate}
              onOpenAppSettings={props.onOpenAppSettings}
            />
          </View>
  );
}
