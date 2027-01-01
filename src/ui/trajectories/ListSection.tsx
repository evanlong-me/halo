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

import { HOME_TRAJECTORY_LIMIT } from "./presenter";
import { TrajectorySessionCard } from "./SessionCard";

export interface TrajectoryListSectionProps {
  maxItems?: number;
  reusableOnly?: boolean;
  onOpenAll?: () => void;
  onOpenDetail?: (id: string) => void;
}

export function TrajectoryListSection(props: TrajectoryListSectionProps = {}) {
  const totalTokens = () => getTotalHistoryTokens();
  const reusableCount = () => agents().filter((a) => a.stepCount > 0).length;
  const visibleAgents = () => {
    const limit = typeof props.maxItems === "number" ? props.maxItems : agents().length;
    if (props.reusableOnly) {
      return selectHomeReusableWorkflows(agents(), limit);
    }
    return typeof props.maxItems === "number" ? agents().slice(0, props.maxItems) : agents();
  };
  const sectionLabel = () =>
    props.reusableOnly ? L("最近轨迹", "Recent Trajectories") : L("任务轨迹", "Trajectories");
  const summaryRight = () => {
    if (props.reusableOnly) {
      return L(`${reusableCount()} 条轨迹`, `${reusableCount()} trajectories`);
    }
    return totalTokens() > 0
      ? L(
          `${agents().length} 条 · 累计 ${formatTokenCount(totalTokens())} tok`,
          `${agents().length} items · ${formatTokenCount(totalTokens())} tok`,
        )
      : L(`${agents().length} 条`, `${agents().length} items`);
  };

  return (
    <View
      style={
        props.reusableOnly
          ? {
              marginTop: 8,
              paddingBottom: 4,
              borderTopWidth: 1,
              borderColor: theme().dividerSoft,
            }
          : {
              paddingBottom: 12,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }
      }
    >
      <If when={Boolean(props.onOpenAll)}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 18,
            paddingTop: 12,
            paddingBottom: 6,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <SvgIcon src={clockIcon} size={11.5} color={theme().textMuted} />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                fontWeight: "500",
                color: theme().textMuted,
              }}
            >
              {sectionLabel()}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                fontVariant: ["tabular-nums"],
                color: theme().textFaint,
              }}
            >
              {summaryRight()}
            </Text>
            <Button
              onPress={() => {
                playSfx("confirm");
                props.onOpenAll?.();
              }}
              style={{
                height: 20,
                paddingHorizontal: 6,
                borderRadius: 5,
                borderCurve: "continuous",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: "transparent",
                ...TRANSITION_FAST,
              }}
              hoverStyle={{ backgroundColor: theme().bgRowHover }}
              activeStyle={{ opacity: 0.78 }}
            >
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 10.5,
                  fontWeight: "500",
                  color: theme().textSecondary,
                }}
              >
                {L("查看更多", "View all")}
              </Text>
            </Button>
          </View>
        </View>
      </If>

      <If when={!props.onOpenAll}>
        <SectionTitle text={L("任务轨迹", "Trajectories")} icon={clockIcon} right={summaryRight()} />
      </If>

      <View style={{ paddingHorizontal: 14, gap: 6 }}>
        <Each of={visibleAgents()} key={(a) => a.id}>
          {(a) => (
            <TrajectorySessionCard
              session={a}
              onOpen={(id) => (props.onOpenDetail ? props.onOpenDetail(id) : openAgent(id))}
              onReplay={(id) => void replayAgentSteps(id)}
              onDelete={(id) => removeAgent(id)}
            />
          )}
        </Each>
      </View>
    </View>
  );
}
