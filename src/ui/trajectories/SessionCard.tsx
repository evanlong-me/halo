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

export interface TrajectorySessionCardProps {
  session: () => AgentSession;
  onOpen: (id: string) => void;
  onReplay: (id: string) => void;
  onDelete: (id: string) => void;
}

export function TrajectorySessionCard(props: TrajectorySessionCardProps) {
  const a = props.session;
  const usage = () => getCloudSessionTokenUsage(a().tokenUsage);
  const preview = () => a().lastOutcome.slice(0, 140).trim().replace(/\s+/g, " ");
  const hasPreview = () => Boolean(preview());
  const previewOrPlaceholder = () =>
    preview() ||
    (a().stepCount > 0
      ? L("已记录可执行轨迹，点击查看详情", "Replayable trajectory recorded · Click to inspect steps")
      : L("暂无执行摘要", "No summary yet"));
  const isBusy = () => agentStatus() === "running";

  return (
    <View
      style={{
        ...settingsCardStyle(),
        height: 76,
        minHeight: 76,
        maxHeight: 76,
        flexDirection: "row",
        alignItems: "stretch",
      }}
    >
      <Button
        onPress={() => {
          playSfx("confirm");
          props.onOpen(a().id);
        }}
        style={{
          flex: 1,
          minWidth: 0,
          paddingHorizontal: 13,
          paddingVertical: 9,
          gap: 3,
          justifyContent: "space-between",
          borderRadius: 0,
          backgroundColor: "transparent",
          ...TRANSITION_FAST,
        }}
        hoverStyle={{ backgroundColor: theme().bgCardHover }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 18 }}>
          <Text
            style={{
              ...TEXT_BASE,
              flex: 1,
              fontSize: 12.5,
              fontWeight: "500",
              numberOfLines: 1,
              color: theme().textPrimary,
            }}
          >
            {a().title}
          </Text>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 10.5,
              fontVariant: ["tabular-nums"],
              color: theme().textFaint,
              flexShrink: 0,
            }}
          >
            {formatRelativeTime(a().updatedAt)}
          </Text>
        </View>

        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 11,
            height: 16,
            lineHeight: 16,
            numberOfLines: 1,
            color: hasPreview() ? theme().textSecondary : theme().textFaint,
          }}
        >
          {previewOrPlaceholder()}
        </Text>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "nowrap",
            overflow: "hidden",
            height: 16,
            gap: 8,
            paddingTop: 1,
          }}
        >
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 10.5,
              fontVariant: ["tabular-nums"],
              color: theme().textMuted,
            }}
          >
            {a().stepCount > 0
              ? L(`${a().stepCount} 步`, `${a().stepCount} steps`)
              : sessionModeLabel(a())}
          </Text>
          <If when={typeof a().lastDurationMs === "number" && (a().lastDurationMs ?? 0) > 0}>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                fontVariant: ["tabular-nums"],
                color: theme().textMuted,
              }}
            >
              {formatDurationMs(a().lastDurationMs ?? 0)}
            </Text>
          </If>
          <If when={Boolean(usage())}>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                fontWeight: "500",
                fontVariant: ["tabular-nums"],
                color: theme().textSecondary,
              }}
            >
              {usage() ? formatTokenBadge(usage()!) : ""}
            </Text>
          </If>
          <If when={typeof a().replayCount === "number" && (a().replayCount ?? 0) > 0}>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                fontVariant: ["tabular-nums"],
                color: theme().textFaint,
              }}
            >
              {L(`已复用 ${a().replayCount} 次`, `Replayed ${a().replayCount}×`)}
            </Text>
          </If>
        </View>
      </Button>

      <View
        style={{
          width: 0.5,
          alignSelf: "stretch",
          backgroundColor: theme().divider,
        }}
      />

      <View
        style={{
          width: 38,
          flexDirection: "column",
          alignSelf: "stretch",
          flexShrink: 0,
        }}
      >
        <Button
          tooltip={L("一键复用", "Replay")}
          accessibilityLabel={L("复用", "Replay")}
          disabled={isBusy()}
          onPress={() => props.onReplay(a().id)}
          style={{
            flex: 1,
            minHeight: 28,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 0,
            backgroundColor: "transparent",
            opacity: isBusy() ? 0.45 : 1,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{
            backgroundColor: isBusy() ? "transparent" : theme().bgCardHover,
          }}
          activeStyle={{ opacity: isBusy() ? 0.45 : 0.78 }}
        >
          <SvgIcon src={refreshIcon} size={12.5} color={theme().textSecondary} />
        </Button>

        <View
          style={{
            height: 0.5,
            alignSelf: "stretch",
            backgroundColor: theme().divider,
          }}
        />

        <Button
          tooltip={L("删除", "Delete")}
          accessibilityLabel={L("删除", "Delete")}
          onPress={() => {
            playSfx("back");
            props.onDelete(a().id);
          }}
          style={{
            flex: 1,
            minHeight: 28,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 0,
            backgroundColor: "transparent",
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: theme().roseBg }}
          activeStyle={{ opacity: 0.78 }}
        >
          <SvgIcon src={trashIcon} size={12.5} color={theme().textMuted} />
        </Button>
      </View>
    </View>
  );
}
