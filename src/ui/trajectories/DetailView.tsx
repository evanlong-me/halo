import { activityIcon, clockIcon, copyIcon, cpuIcon, eyeIcon, keyboardIcon, layersIcon, linkIcon, mousePointerIcon, refreshIcon, scrollIcon, sparkIcon, trashIcon, typeTextIcon, volumeIcon, zapIcon } from "../icons";
import { cleanup, signal, Text, View, type ImageAsset } from "nsh";
import { Button, TextView } from "nsh/base";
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
import { DetailMetricsCard } from "./DetailMetricsCard";
import { StepTimelineCard } from "./StepTimelineCard";


export interface TrajectoryDetailViewProps {
  onReplay?: (id: string) => void;
}

export function TrajectoryDetailView(props: TrajectoryDetailViewProps = {}) {
  const copied = signal(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (copyTimer) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }
  });

  const currentSession = () => activeAgent();
  const latestLiveOutcome = () => {
    const items = liveTimeline();
    return [...items].reverse().find((i) => i.kind === "assistant")?.title ?? "";
  };
  const liveSystemAlerts = () => liveTimeline().filter((i) => i.kind === "system");
  const liveToolLogs = () => liveTimeline().filter((i) => i.kind === "tool");

  const usage = () => getCloudSessionTokenUsage(currentSession()?.tokenUsage);
  const breakdown = () => (usage() ? computeTokenBreakdown(usage()!) : null);
  const steps = () => currentSession()?.recordedSteps ?? [];
  const stepKindChips = () => summarizeStepKindChips(steps());
  const sessionApps = () => extractSessionApps(steps());
  const donePlanCount = () =>
    liveTaskPlan().filter((s) => s.status === "done" || s.status === "skipped").length;

  const avgCallDurationText = () => {
    const dur = currentSession()?.lastDurationMs ?? 0;
    const calls = usage()?.calls ?? 0;
    if (dur <= 0 || calls <= 1) return "";
    return `均 ${formatDurationMs(dur / calls)}/次`;
  };

  const displayOutcome = () => {
    const live = latestLiveOutcome().trim();
    if (live) return live;
    if (agentStatus() === "error" || agentStatus() === "running") return "";
    const s = currentSession();
    if (!s) return "";
    if (s.lastOutcome.trim()) return s.lastOutcome.trim();
    if (s.recordedSteps.length > 0 || replayStage() === "speak") {
      return resolveReplaySpokenOutcome(s, s.recordedSteps.length);
    }
    return "";
  };

  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 16, gap: 16 }}>
      {/* Hero Task Card */}
      <View
        style={{
          ...settingsCardStyle(),
          paddingHorizontal: 16,
          paddingVertical: 14,
          gap: 12,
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
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 7,
              flex: 1,
              minWidth: 0,
            }}
          >
            <If when={Boolean(currentSession())}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 7,
                  paddingVertical: 2.5,
                  borderRadius: 5,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgPillSubtle,
                }}
              >
                <StatusDot
                  color={replayStage() === "intent" ? theme().emerald : theme().textSecondary}
                  size={3.5}
                  pulse={replayStage() === "intent"}
                />
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10.5,
                    fontWeight: "500",
                    color: theme().textSecondary,
                  }}
                >
                  {currentSession() ? sessionModeLabel(currentSession()!) : ""}
                </Text>
              </View>
            </If>
            <If when={Boolean(currentSession())}>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 10.5,
                  fontVariant: ["tabular-nums"],
                  color: theme().textMuted,
                }}
              >
                {currentSession() ? formatRelativeTime(currentSession()!.updatedAt) : ""}
              </Text>
            </If>
            <If when={Boolean(usage()?.model)}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                  borderRadius: 5,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgSubtleSurface,
                  borderWidth: 0.5,
                  borderColor: theme().dividerSoft,
                }}
              >
                <SvgIcon src={cpuIcon} size={10} color={theme().textMuted} />
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10,
                    color: theme().textMuted,
                    numberOfLines: 1,
                  }}
                >
                  {usage()?.model ?? ""}
                </Text>
              </View>
            </If>
          </View>

          <If when={agentStatus() !== "running"}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <If when={steps().length === 0 && Boolean(displayOutcome())}>
                <UIButton
                  label={copied() ? "已复制" : "复制结果"}
                  icon={copyIcon}
                  variant="secondary"
                  size="md"
                  tone={() => (copied() ? "emerald" : "default")}
                  onPress={() => {
                    const text = displayOutcome();
                    if (!text) return;
                    void Native.clipboardWrite(text).catch(() => undefined);
                    playSfx("confirm");
                    copied.set(true);
                    if (copyTimer) clearTimeout(copyTimer);
                    copyTimer = setTimeout(() => {
                      copied.set(false);
                      copyTimer = null;
                    }, 1800);
                  }}
                />
              </If>
              <UIButton
                label={steps().length > 0 ? "一键复用" : "重新执行"}
                icon={refreshIcon}
                variant={steps().length > 0 ? "primary" : "secondary"}
                size="md"
                onPress={() => {
                  const id = currentSession()?.id;
                  if (!id) return;
                  if (props.onReplay) {
                    props.onReplay(id);
                  } else {
                    void replayAgentSteps(id);
                  }
                }}
              />
            </View>
          </If>
        </View>

        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 15,
            fontWeight: "600",
            lineHeight: 22,
            color: replayStage() === "intent" ? theme().emerald : theme().textPrimary,
          }}
        >
          {currentSession()?.prompt || currentSession()?.title || ""}
        </Text>

        <If when={sessionApps().length > 0 || (currentSession()?.replayCount ?? 0) > 0}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
              paddingTop: 2,
            }}
          >
            <Each of={sessionApps().slice(0, 4)} key={(app) => app}>
              {(app) => (
                <View
                  style={{
                    paddingHorizontal: 7,
                    paddingVertical: 2.5,
                    borderRadius: 5,
                    borderCurve: "continuous",
                    backgroundColor: theme().bgSubtleSurface,
                    borderWidth: 0.5,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textSecondary }}>
                    {app()}
                  </Text>
                </View>
              )}
            </Each>
            <If when={sessionApps().length > 4}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                {`+${sessionApps().length - 4}`}
              </Text>
            </If>
            <If when={(currentSession()?.replayCount ?? 0) > 0}>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 10.5,
                  fontVariant: ["tabular-nums"],
                  color: theme().textMuted,
                }}
              >
                {`· 已复用 ${currentSession()?.replayCount ?? 0} 次`}
              </Text>
            </If>
          </View>
        </If>
      </View>

      {/* Spacious Bento Telemetry Grid */}
      
      <DetailMetricsCard
        usage={usage}
        breakdown={breakdown}
        stepKindChips={stepKindChips}
        avgCallDurationText={avgCallDurationText}
      />

      {/* System Alerts (shown immediately when an error happens) */}
      <If when={liveSystemAlerts().length > 0}>
        <View style={settingsCardStyle()}>
          <Each of={liveSystemAlerts()} key={(item) => item.id}>
            {(item, idx) => (
              <View
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  gap: 2.5,
                  backgroundColor: item().ok === false ? theme().roseSurface : "transparent",
                  borderBottomWidth: idx() < liveSystemAlerts().length - 1 ? 1 : 0,
                  borderColor: theme().dividerSoft,
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11.5,
                    fontWeight: "500",
                    color: item().ok === false ? theme().rose : theme().amber,
                  }}
                >
                  {item().title}
                </Text>
                <If when={Boolean(item().detail)}>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      lineHeight: 16,
                      color: theme().textSecondary,
                    }}
                  >
                    {item().detail ?? ""}
                  </Text>
                </If>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Live Multi-Step Plan */}
      <If when={liveTaskPlan().length > 0}>
        <View>
          <SettingsGroupHeader
            title="执行计划"
            icon={layersIcon}
            right={`${donePlanCount()}/${liveTaskPlan().length}`}
          />
          <View style={{ ...settingsCardStyle(), paddingHorizontal: 14, paddingVertical: 10, gap: 8 }}>
            <HairlineProgress
              total={liveTaskPlan().length}
              filled={donePlanCount()}
              color={theme().emerald}
            />
            <View style={{ gap: 5 }}>
              <Each of={liveTaskPlan()} key={(s, i) => `${i}_${s.title}`}>
                {(step, idx) => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <If when={step().status === "in_progress"}>
                      <StatusDot color={theme().emerald} size={3.5} pulse />
                    </If>
                    <If when={step().status === "done"}>
                      <StatusDot color={theme().emerald} size={3.5} />
                    </If>
                    <If when={step().status === "pending" || step().status === "skipped"}>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          fontVariant: ["tabular-nums"],
                          color: theme().textFaint,
                          width: 14,
                        }}
                      >
                        {step().status === "skipped" ? "–" : `${idx() + 1}.`}
                      </Text>
                    </If>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        flex: 1,
                        fontSize: 11.5,
                        numberOfLines: 1,
                        color:
                          step().status === "in_progress"
                            ? theme().textPrimary
                            : step().status === "done" || step().status === "skipped"
                              ? theme().textMuted
                              : theme().textSecondary,
                      }}
                    >
                      {step().title}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </View>
        </View>
      </If>

      {/* Visual Connected Step Timeline (Zero Redundancy) */}
      <StepTimelineCard steps={steps} liveToolLogs={liveToolLogs} />

      {/* Action Outcome & Voice Readout */}
      <View>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 4,
            marginBottom: 6,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <If when={replayStage() === "speak" || outcomeSpeaking() || voiceStatus().speaking}>
              <StatusDot color={theme().emerald} size={3.5} pulse />
            </If>
            <If when={!(replayStage() === "speak" || outcomeSpeaking() || voiceStatus().speaking)}>
              <SvgIcon src={volumeIcon} size={11.5} color={theme().textMuted} />
            </If>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                fontWeight: "500",
                color: theme().textMuted,
              }}
            >
              执行结果
            </Text>
          </View>
          <If when={Boolean(displayOutcome()) && agentStatus() !== "running"}>
            <UIButton
              label={
                replayStage() === "speak" || outcomeSpeaking() || voiceStatus().speaking
                  ? "停止播报"
                  : "播报"
              }
              icon={volumeIcon}
              variant="secondary"
              size="sm"
              tone={() =>
                replayStage() === "speak" || outcomeSpeaking() || voiceStatus().speaking
                  ? "emerald"
                  : "default"
              }
              onPress={() => {
                const text = displayOutcome();
                if (!text) return;
                playSfx("confirm");
                const spoken = extractSpokenSummary(text) || text;
                void toggleSpeakOutcome(spoken, currentSession()?.prompt ?? "");
              }}
            />
          </If>
        </View>
        <View
          style={{
            ...settingsCardStyle(),
            paddingHorizontal: 14,
            paddingVertical: 11,
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 10,
          }}
        >
          <View style={{ flex: 1 }}>
            <If when={Boolean(displayOutcome())}>
              <TextView
                markdown={normalizeMarkdownForDisplay(displayOutcome())}
                selectable
                links="open"
                options={{ streaming: agentStatus() === "running" }}
                codeBlockActions={[{ id: "copy" }]}
                onCodeBlockAction={() => playSfx("confirm")}
                styles={{
                  root: {
                    ...TEXT_BASE,
                    fontSize: 12.5,
                    lineHeight: 19,
                    color: replayStage() === "speak" ? theme().emerald : theme().textBody,
                  },
                  paragraph: {
                    ...TEXT_BASE,
                    fontSize: 12.5,
                    lineHeight: 19,
                    marginBottom: 6,
                    color: replayStage() === "speak" ? theme().emerald : theme().textBody,
                  },
                  heading1: {
                    ...TEXT_BASE,
                    fontSize: 13.5,
                    fontWeight: "600",
                    marginTop: 6,
                    marginBottom: 4,
                    color: theme().textPrimary,
                  },
                  heading2: {
                    ...TEXT_BASE,
                    fontSize: 13,
                    fontWeight: "600",
                    marginTop: 6,
                    marginBottom: 4,
                    color: theme().textPrimary,
                  },
                  heading3: {
                    ...TEXT_BASE,
                    fontSize: 12.5,
                    fontWeight: "600",
                    marginTop: 6,
                    marginBottom: 3,
                    color: theme().textPrimary,
                  },
                  listItem: {
                    ...TEXT_BASE,
                    fontSize: 12.5,
                    lineHeight: 19,
                    marginBottom: 3,
                    color: replayStage() === "speak" ? theme().emerald : theme().textBody,
                  },
                }}
              />
            </If>
            <If when={!displayOutcome()}>
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                {agentStatus() === "running"
                  ? "等待执行完成…"
                  : agentStatus() === "error"
                    ? "任务未完成，暂无播报"
                    : "暂无播报内容"}
              </Text>
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}
