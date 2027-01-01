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

export interface DetailMetricsCardProps {
  usage: () => ReturnType<typeof getCloudSessionTokenUsage>;
  breakdown: () => ReturnType<typeof computeTokenBreakdown> | null;
  stepKindChips: () => Array<{ label: string; count: number }>;
  avgCallDurationText: () => string;
}

export function DetailMetricsCard(props: DetailMetricsCardProps) {
  const usage = props.usage;
  const breakdown = props.breakdown;
  const stepKindChips = props.stepKindChips;
  const avgCallDurationText = props.avgCallDurationText;
  const currentSession = () => activeAgent();
  const steps = () => currentSession()?.recordedSteps ?? [];
  return (
      <View style={{ gap: 10 }}>
        {/* Dedicated Token Breakdown Card (Full Width, Zero Truncation) */}
        <If when={Boolean(breakdown())}>
          <View
            style={{
              ...settingsCardStyle(),
              paddingHorizontal: 16,
              paddingVertical: 13,
              gap: 10,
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
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <SvgIcon src={sparkIcon} size={12} color={theme().textMuted} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: theme().textMuted }}>
                  {L("Token 消耗", "Token Usage")}
                </Text>
                <If when={Boolean(usage()?.estimated)}>
                  <View
                    style={{
                      paddingHorizontal: 5,
                      paddingVertical: 1.5,
                      borderRadius: 4,
                      backgroundColor: theme().bgPillSubtle,
                    }}
                  >
                    <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textMuted }}>
                      {L("估算", "est.")}
                    </Text>
                  </View>
                </If>
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <If when={(breakdown()?.cacheHitPercent ?? 0) > 0}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 7,
                      paddingVertical: 2,
                      borderRadius: 5,
                      borderCurve: "continuous",
                      backgroundColor: theme().bgPillSubtle,
                    }}
                  >
                    <StatusDot color={theme().emerald} size={3.5} />
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 10.5,
                        fontWeight: "500",
                        fontVariant: ["tabular-nums"],
                        color: theme().emerald,
                      }}
                    >
                      {L(
                        `缓存命中 ${breakdown()?.cacheHitPercent ?? 0}%`,
                        `Cache hit ${breakdown()?.cacheHitPercent ?? 0}%`,
                      )}
                    </Text>
                  </View>
                </If>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 15,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                    color: theme().textPrimary,
                  }}
                >
                  {usage() ? formatTokenBadge(usage()!) : ""}
                </Text>
              </View>
            </View>

            {/* 3-Segment Proportional Bar: Uncached Input + Cached Input + Output = 100% */}
            <View
              style={{
                height: 6,
                borderRadius: 3,
                overflow: "hidden",
                flexDirection: "row",
                alignItems: "stretch",
                gap: 2,
                backgroundColor: theme().progressTrack,
              }}
            >
              <If when={(breakdown()?.uncachedInputTokens ?? 0) > 0}>
                <View
                  style={{
                    flex: Math.max(0.02, breakdown()?.uncachedRatio ?? 0),
                    minWidth: 4,
                    borderRadius: 3,
                    backgroundColor: theme().textPrimary,
                  }}
                />
              </If>
              <If when={(breakdown()?.cachedTokens ?? 0) > 0}>
                <View
                  style={{
                    flex: Math.max(0.02, breakdown()?.cachedRatio ?? 0),
                    minWidth: 4,
                    borderRadius: 3,
                    backgroundColor: theme().emerald,
                  }}
                />
              </If>
              <If when={(breakdown()?.outputTokens ?? 0) > 0}>
                <View
                  style={{
                    flex: Math.max(0.02, breakdown()?.outputRatio ?? 0),
                    minWidth: 4,
                    borderRadius: 3,
                    backgroundColor: theme().iconViolet,
                  }}
                />
              </If>
            </View>

            {/* Uncrowded Legend (All segments sum cleanly to totalTokens) */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 14,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <StatusDot color={theme().textPrimary} size={3.5} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                  {(breakdown()?.cachedTokens ?? 0) > 0
                    ? L("新增输入", "Uncached input")
                    : L("输入", "Input")}
                </Text>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                    color: theme().textBody,
                  }}
                >
                  {formatTokenCount(
                    (breakdown()?.cachedTokens ?? 0) > 0
                      ? (breakdown()?.uncachedInputTokens ?? 0)
                      : (breakdown()?.inputTokens ?? 0),
                  )}
                </Text>
              </View>

              <If when={(breakdown()?.cachedTokens ?? 0) > 0}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                  <StatusDot color={theme().emerald} size={3.5} />
                  <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                    {L("缓存读取", "Cached read")}
                  </Text>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      fontWeight: "600",
                      fontVariant: ["tabular-nums"],
                      color: theme().textBody,
                    }}
                  >
                    {formatTokenCount(breakdown()?.cachedTokens ?? 0)}
                  </Text>
                </View>
              </If>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <StatusDot color={theme().iconViolet} size={3.5} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                  {L("输出", "Output")}
                </Text>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                    color: theme().textBody,
                  }}
                >
                  {formatTokenCount(breakdown()?.outputTokens ?? 0)}
                </Text>
              </View>

              <If when={(usage()?.decisionTokens ?? 0) > 0}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                  <StatusDot color={theme().amber} size={3.5} />
                  <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                    {L("含快速决策", "Incl. fast decision")}
                  </Text>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      fontWeight: "600",
                      fontVariant: ["tabular-nums"],
                      color: theme().textBody,
                    }}
                  >
                    {`${formatTokenCount(usage()?.decisionTokens ?? 0)}${(usage()?.decisionCalls ?? 0) > 0 ? L(` (${usage()?.decisionCalls}次)`, ` (${usage()?.decisionCalls}×)`) : ""}`}
                  </Text>
                </View>
              </If>
            </View>
          </View>
        </If>

        {/* Two Equal Stat Cards: Operations & Duration */}
        <View style={{ flexDirection: "row", alignItems: "stretch", gap: 10 }}>
          <View
            style={{
              ...settingsCardStyle(),
              flex: 1,
              paddingHorizontal: 15,
              paddingVertical: 12,
              gap: 8,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <SvgIcon src={activityIcon} size={11.5} color={theme().textMuted} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: theme().textMuted }}>
                  {L("操作步数", "Steps")}
                </Text>
              </View>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 15,
                  fontWeight: "600",
                  fontVariant: ["tabular-nums"],
                  color: theme().textPrimary,
                }}
              >
                {L(`${steps().length} 步`, `${steps().length}`)}
              </Text>
            </View>

            <If when={stepKindChips().length > 0}>
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
                <Each of={stepKindChips()} key={(chip) => chip.label}>
                  {(chip) => (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingHorizontal: 6.5,
                        paddingVertical: 2,
                        borderRadius: 5,
                        borderCurve: "continuous",
                        backgroundColor: theme().bgPillSubtle,
                      }}
                    >
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textSecondary }}>
                        {chip().label}
                      </Text>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          fontWeight: "600",
                          fontVariant: ["tabular-nums"],
                          color: theme().textPrimary,
                        }}
                      >
                        {String(chip().count)}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
            <If when={stepKindChips().length === 0}>
              <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textFaint }}>
                {L("无键鼠操作", "No desktop actions")}
              </Text>
            </If>
          </View>

          <View
            style={{
              ...settingsCardStyle(),
              flex: 1,
              paddingHorizontal: 15,
              paddingVertical: 12,
              gap: 8,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <SvgIcon src={clockIcon} size={11.5} color={theme().textMuted} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: theme().textMuted }}>
                  {L("耗时", "Duration")}
                </Text>
              </View>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 15,
                  fontWeight: "600",
                  fontVariant: ["tabular-nums"],
                  color: theme().textPrimary,
                }}
              >
                {currentSession()?.lastDurationMs
                  ? formatDurationMs(currentSession()!.lastDurationMs!)
                  : "—"}
              </Text>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11,
                  fontVariant: ["tabular-nums"],
                  color: theme().textSecondary,
                }}
              >
                {usage()
                  ? L(`${usage()!.calls} 次调用`, `${usage()!.calls} calls`)
                  : "—"}
              </Text>
              <If when={Boolean(avgCallDurationText())}>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10.5,
                    fontVariant: ["tabular-nums"],
                    color: theme().textFaint,
                  }}
                >
                  {`· ${avgCallDurationText()}`}
                </Text>
              </If>
            </View>
          </View>
        </View>
      </View>
  );
}
