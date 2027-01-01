import { activityIcon, clockIcon, copyIcon, cpuIcon, eyeIcon, keyboardIcon, layersIcon, linkIcon, mousePointerIcon, refreshIcon, scrollIcon, sparkIcon, trashIcon, typeTextIcon, volumeIcon, zapIcon } from "../icons";
import { cleanup, signal, Text, View, type ImageAsset } from "nsh";
import { Button, TextView } from "nsh/base";
import { L } from "../../i18n";
import {
  activeReplayStepIndex,
  agentStatus,
  completedReplaySteps,
  extractSpokenSummary,
  liveTaskPlan,
  liveTimeline,
  openAgent,
  removeAgent,
  replayAgentSteps,
  replayStage,
  resolveReplaySpokenOutcome,
  selectHomeReusableWorkflows,
} from "../../agent/runtime";
import { Native } from "../../native";
import {
  activeAgent,
  agents,
  formatDurationMs,
  formatRelativeTime,
  formatTokenCount,
  getCloudSessionTokenUsage,
  getTotalHistoryTokens,
  type AgentSession,
  type RecordedStep,
  type SessionTokenUsage,
} from "../../agent/memory/sessions";
import { playSfx } from "../../agent/voice/sfx";
import {
  normalizeMarkdownForDisplay,
  outcomeSpeaking,
  toggleSpeakOutcome,
  voiceStatus,
} from "../../agent/voice";
import { formatHotkeySymbol } from "../../llm/providers";
import {
  HairlineProgress,
  Keycap,
  SectionTitle,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  SvgIcon,
  UIButton,
} from "../primitives";
import { TEXT_BASE, theme, TRANSITION_FAST } from "../theme";

import { computeTokenBreakdown, extractSessionApps, formatTokenBadge, presentTrajectoryStep, sessionModeLabel, stepAccentColor, stepActionIcon, stepKindLabel, summarizeStepKindChips } from "./presenter";

export interface StepTimelineCardProps {
  steps: () => NonNullable<ReturnType<typeof activeAgent>>["recordedSteps"];
  liveToolLogs: () => ReturnType<typeof liveTimeline>;
}

export function StepTimelineCard(props: StepTimelineCardProps) {
  const steps = props.steps;
  const liveToolLogs = props.liveToolLogs;
  return (
    <View style={{ gap: 10 }}>
      <If when={steps().length > 0 || agentStatus() === "running"}>
        <View>
          <SettingsGroupHeader
            title={L("操作轨迹", "Action Timeline")}
            icon={activityIcon}
            right={
              steps().length > 0 && agentStatus() !== "running"
                ? L(`${steps().length} 步 · 可复现`, `${steps().length} steps · replayable`)
                : L(`${steps().length} 步`, `${steps().length} steps`)
            }
          />
          <If when={steps().length > 0}>
            <View style={{ ...settingsCardStyle(), paddingVertical: 4 }}>
              <Each of={steps()} key={(s) => s.id}>
                {(step, idx) => {
                  const isActive = () => activeReplayStepIndex() === idx();
                  const isDone = () =>
                    replayStage() !== "idle" && !isActive() && idx() < completedReplaySteps();
                  const isLast = () => idx() === steps().length - 1;
                  const presented = () => presentTrajectoryStep(step());

                  return (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        gap: 10,
                        backgroundColor: isActive() ? theme().bgRowHover : "transparent",
                        borderBottomWidth: isLast() ? 0 : 0.5,
                        borderColor: theme().dividerSoft,
                      }}
                    >
                      {/* Step index */}
                      <View style={{ width: 20, alignItems: "flex-end", flexShrink: 0 }}>
                        <If when={isActive()}>
                          <StatusDot color={theme().emerald} size={4} pulse />
                        </If>
                        <If when={!isActive()}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              fontVariant: ["tabular-nums"],
                              color: isDone() ? theme().emerald : theme().textFaint,
                            }}
                          >
                            {String(idx() + 1)}
                          </Text>
                        </If>
                      </View>

                      {/* Semantic action icon badge */}
                      <View
                        style={{
                          width: 26,
                          height: 26,
                          borderRadius: 7,
                          borderCurve: "continuous",
                          alignItems: "center",
                          justifyContent: "center",
                          backgroundColor: theme().bgPillSubtle,
                          borderWidth: 0.5,
                          borderColor: isActive() ? theme().emerald : theme().dividerSoft,
                          flexShrink: 0,
                        }}
                      >
                        <SvgIcon
                          src={stepActionIcon(step())}
                          size={12.5}
                          color={
                            isActive() || isDone()
                              ? theme().emerald
                              : stepAccentColor(step().kind)
                          }
                        />
                      </View>

                      {/* Primary content (single source of truth, zero duplicate copy) */}
                      <View
                        style={{
                          flex: 1,
                          minWidth: 0,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <If when={Boolean(presented().keycaps) && !presented().primaryText}>
                          <Keycap label={presented().keycaps} />
                        </If>

                        <If when={Boolean(presented().primaryText)}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              flexShrink: 1,
                              minWidth: 0,
                              fontSize: 12.5,
                              fontWeight: isActive() ? "600" : "400",
                              numberOfLines: 1,
                              color: isActive()
                                ? theme().emerald
                                : isDone()
                                  ? theme().textSecondary
                                  : presented().isValueText
                                    ? theme().textBody
                                    : theme().textPrimary,
                            }}
                          >
                            {presented().primaryText}
                          </Text>
                        </If>

                        <If when={Boolean(presented().primaryText) && Boolean(presented().keycaps)}>
                          <Keycap label={presented().keycaps} />
                        </If>

                        <If when={Boolean(presented().qualifier)}>
                          <View
                            style={{
                              paddingHorizontal: 5.5,
                              paddingVertical: 1.5,
                              borderRadius: 4,
                              backgroundColor: theme().bgPillSubtle,
                              flexShrink: 0,
                            }}
                          >
                            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textMuted }}>
                              {presented().qualifier}
                            </Text>
                          </View>
                        </If>
                      </View>

                      {/* App context pill (only when non-redundant) */}
                      <If when={Boolean(presented().appBadge)}>
                        <View
                          style={{
                            paddingHorizontal: 7,
                            paddingVertical: 2.5,
                            borderRadius: 5,
                            borderCurve: "continuous",
                            backgroundColor: theme().bgSubtleSurface,
                            borderWidth: 0.5,
                            borderColor: theme().dividerSoft,
                            flexShrink: 0,
                          }}
                        >
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              color: theme().textMuted,
                              numberOfLines: 1,
                            }}
                          >
                            {presented().appBadge}
                          </Text>
                        </View>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
          <If when={steps().length === 0}>
            <View style={{ ...settingsCardStyle(), paddingHorizontal: 15, paddingVertical: 12 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                {L("正在执行并记录步骤…", "Running and recording steps…")}
              </Text>
            </View>
          </If>
        </View>
      </If>

      {/* Live Tool Activity (only while running) */}
      <If when={agentStatus() === "running" && liveToolLogs().length > 0}>
        <View style={{ ...settingsCardStyle(), paddingHorizontal: 14, paddingVertical: 9, gap: 5 }}>
          <Each of={liveToolLogs().slice(-4)} key={(t) => t.id}>
            {(t) => (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                <StatusDot
                  color={t().ok === false ? theme().rose : theme().emerald}
                  size={3.5}
                />
                <Text
                  style={{
                    ...TEXT_BASE,
                    flex: 1,
                    fontSize: 11,
                    numberOfLines: 1,
                    color: t().ok === false ? theme().rose : theme().textMuted,
                  }}
                >
                  {t().title}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
