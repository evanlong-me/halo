import { cleanup, signal, Text, View } from "nsh";
import { Button, TextView } from "nsh/base";
import activityIcon from "../../assets/icons/activity.svg";
import clockIcon from "../../assets/icons/clock.svg";
import copyIcon from "../../assets/icons/copy.svg";
import layersIcon from "../../assets/icons/layers.svg";
import refreshIcon from "../../assets/icons/refresh.svg";
import trashIcon from "../../assets/icons/trash.svg";
import volumeIcon from "../../assets/icons/volume.svg";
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
} from "../agent/runner";
import { Native } from "../native";
import {
  activeAgent,
  agents,
  formatDurationMs,
  formatRelativeTime,
  formatTokenCount,
  getTotalHistoryTokens,
  type AgentSession,
  type RecordedStep,
  type SessionTokenUsage,
} from "../agent/sessions";
import { playSfx } from "../agent/sfx";
import {
  normalizeMarkdownForDisplay,
  outcomeSpeaking,
  toggleSpeakOutcome,
  voiceStatus,
} from "../agent/voice";
import { formatHotkeySymbol } from "../llm/providers";
import {
  HairlineProgress,
  IconButton,
  Keycap,
  SectionTitle,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  SvgIcon,
  UIButton,
  VerticalDivider,
} from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST, TRANSITION_SMOOTH } from "./theme";

function stepKindLabel(kind: RecordedStep["kind"]): string {
  switch (kind) {
    case "click":
      return "点击";
    case "move":
      return "移动";
    case "drag":
      return "拖拽";
    case "scroll":
      return "滚动";
    case "type":
      return "输入";
    case "hotkey":
      return "快捷键";
    case "open":
      return "打开";
    case "annotate":
      return "标注";
    case "clipboard":
      return "剪贴板";
    case "wait":
    default:
      return "等待";
  }
}

export const HOME_TRAJECTORY_LIMIT = 3;

export function sessionModeLabel(session: AgentSession): string {
  if (session.mode === "realtime") return "实时协作";
  if (session.stepCount > 0) return "桌面流程";
  return "深度执行";
}

export function formatTokenBadge(usage: SessionTokenUsage): string {
  return `${usage.estimated ? "~" : ""}${formatTokenCount(usage.totalTokens)} tok`;
}

function summarizeStepKinds(steps: RecordedStep[]): string {
  if (steps.length === 0) return "无键鼠操作";
  const counts = new Map<string, number>();
  for (const s of steps) {
    const lbl = stepKindLabel(s.kind);
    counts.set(lbl, (counts.get(lbl) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([lbl, n]) => `${lbl} ${n}`)
    .join(" · ");
}

function formatStepDetail(step: RecordedStep): {
  mode: "none" | "keys" | "typed" | "url";
  text: string;
} {
  const args = step.args ?? {};
  if (step.tool === "keyboard_hotkey" && Array.isArray(args.keys) && args.keys.length > 0) {
    return {
      mode: "keys",
      text: formatHotkeySymbol(args.keys.map((k) => String(k).toUpperCase()).join(" + ")),
    };
  }
  if (step.tool === "keyboard_type" && typeof args.text === "string" && args.text.length > 0) {
    const trimmed = args.text.length > 64 ? `${args.text.slice(0, 64)}…` : args.text;
    return { mode: "typed", text: args.press_enter ? `${trimmed} ↵` : trimmed };
  }
  if (step.tool === "open_url" && typeof args.url === "string" && args.url.trim().length > 0) {
    return { mode: "url", text: args.url.trim() };
  }
  return { mode: "none", text: "" };
}

export interface TrajectorySessionCardProps {
  session: () => AgentSession;
  onOpen: (id: string) => void;
  onReplay: (id: string) => void;
  onDelete: (id: string) => void;
}

export function TrajectorySessionCard(props: TrajectorySessionCardProps) {
  const a = props.session;
  const usage = () => a().tokenUsage;
  const preview = () => a().lastOutcome.slice(0, 140).trim().replace(/\s+/g, " ");
  const isBusy = () => agentStatus() === "running";

  return (
    <View
      style={{
        ...settingsCardStyle(),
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
          paddingVertical: 10,
          gap: 4,
          borderRadius: 0,
          backgroundColor: "transparent",
          ...TRANSITION_FAST,
        }}
        hoverStyle={{ backgroundColor: theme().bgCardHover }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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

        <If when={Boolean(preview())}>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 11,
              numberOfLines: 1,
              color: theme().textSecondary,
            }}
          >
            {preview()}
          </Text>
        </If>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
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
            {a().stepCount > 0 ? `${a().stepCount} 步` : sessionModeLabel(a())}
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
              {`已复用 ${a().replayCount} 次`}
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
          tooltip="一键复用"
          accessibilityLabel="复用"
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
          tooltip="删除"
          accessibilityLabel="删除"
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

export interface TrajectoryListSectionProps {
  maxItems?: number;
  reusableOnly?: boolean;
  onOpenAll?: () => void;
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
  const sectionLabel = () => (props.reusableOnly ? "常用流程" : "任务轨迹");
  const summaryRight = () => {
    if (props.reusableOnly) {
      return `${reusableCount()} 个流程`;
    }
    return totalTokens() > 0
      ? `${agents().length} 条 · 累计 ${formatTokenCount(totalTokens())} tok`
      : `${agents().length} 条`;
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
                查看更多
              </Text>
            </Button>
          </View>
        </View>
      </If>

      <If when={!props.onOpenAll}>
        <SectionTitle text="任务轨迹" icon={clockIcon} right={summaryRight()} />
      </If>

      <View style={{ paddingHorizontal: 14, gap: 6 }}>
        <Each of={visibleAgents()} key={(a) => a.id}>
          {(a) => (
            <TrajectorySessionCard
              session={a}
              onOpen={(id) => openAgent(id)}
              onReplay={(id) => void replayAgentSteps(id)}
              onDelete={(id) => removeAgent(id)}
            />
          )}
        </Each>
      </View>
    </View>
  );
}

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

  const usage = () => currentSession()?.tokenUsage;
  const steps = () => currentSession()?.recordedSteps ?? [];
  const donePlanCount = () =>
    liveTaskPlan().filter((s) => s.status === "done" || s.status === "skipped").length;

  const inputRatio = () => {
    const u = usage();
    if (!u || u.inputTokens + u.outputTokens <= 0) return 0;
    return Math.max(0.04, Math.min(1, u.inputTokens / (u.inputTokens + u.outputTokens)));
  };
  const hasOutputTokens = () => {
    const u = usage();
    return Boolean(u && u.outputTokens > 0);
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
    <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
      {/* Summary Card */}
      <View
        style={{
          ...settingsCardStyle(),
          paddingHorizontal: 14,
          paddingVertical: 12,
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
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            <If when={replayStage() === "intent"}>
              <StatusDot color={theme().emerald} size={4.5} pulse />
            </If>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                fontVariant: ["tabular-nums"],
                color: theme().textMuted,
                numberOfLines: 1,
              }}
            >
              {currentSession()
                ? [
                    sessionModeLabel(currentSession()!),
                    formatRelativeTime(currentSession()!.updatedAt),
                    usage()?.model ?? "",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : ""}
            </Text>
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
            fontSize: 13.5,
            fontWeight: "600",
            lineHeight: 20,
            color: replayStage() === "intent" ? theme().emerald : theme().textPrimary,
          }}
        >
          {currentSession()?.prompt || currentSession()?.title || ""}
        </Text>

        {/* Clean 3-column inline telemetry */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            paddingTop: 10,
            borderTopWidth: 0.5,
            borderColor: theme().dividerSoft,
            gap: 12,
          }}
        >
          <View style={{ flex: 1.4, gap: 3 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textMuted }}>Token 消耗</Text>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 14,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
                color: theme().textPrimary,
              }}
            >
              {usage() ? formatTokenBadge(usage()!) : "暂无"}
            </Text>
            <If when={Boolean(usage())}>
              <View style={{ gap: 3, paddingTop: 1 }}>
                <View
                  style={{
                    height: 2.5,
                    borderRadius: 1.5,
                    overflow: "hidden",
                    position: "relative",
                    backgroundColor: theme().progressTrack,
                  }}
                >
                  <View
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: 0,
                      right: 0,
                      borderRadius: 1.5,
                      backgroundColor: theme().textMuted,
                      opacity: hasOutputTokens() ? 0.55 : 0,
                      transitionProperty: "opacity",
                      transitionDuration: "200ms",
                      transitionTimingFunction: "ease-out",
                    }}
                  />
                  <View
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: 0,
                      right: 0,
                      borderRadius: 1.5,
                      backgroundColor: theme().textPrimary,
                      transformOrigin: "left center",
                      transform: [{ scaleX: inputRatio() }],
                      ...TRANSITION_SMOOTH,
                    }}
                  />
                </View>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10,
                    fontVariant: ["tabular-nums"],
                    numberOfLines: 1,
                    color: theme().textFaint,
                  }}
                >
                  {usage()
                    ? `输入 ${formatTokenCount(usage()!.inputTokens)} · 输出 ${formatTokenCount(usage()!.outputTokens)}${usage()!.cachedTokens > 0 ? ` · 缓存 ${formatTokenCount(usage()!.cachedTokens)}` : ""}`
                    : ""}
                </Text>
              </View>
            </If>
          </View>

          <VerticalDivider height={38} />

          <View style={{ flex: 1, gap: 3 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textMuted }}>操作步数</Text>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 14,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
                color: theme().textPrimary,
              }}
            >
              {`${steps().length} 步`}
            </Text>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10,
                numberOfLines: 1,
                color: theme().textFaint,
              }}
            >
              {summarizeStepKinds(steps())}
            </Text>
          </View>

          <VerticalDivider height={38} />

          <View style={{ flex: 0.9, gap: 3 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textMuted }}>耗时</Text>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 14,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
                color: theme().textPrimary,
              }}
            >
              {currentSession()?.lastDurationMs
                ? formatDurationMs(currentSession()!.lastDurationMs!)
                : "—"}
            </Text>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10,
                fontVariant: ["tabular-nums"],
                numberOfLines: 1,
                color: theme().textFaint,
              }}
            >
              {usage() ? `${usage()!.calls} 次调用` : "—"}
            </Text>
          </View>
        </View>
      </View>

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
                      <StatusDot color={theme().emerald} size={4.5} pulse />
                    </If>
                    <If when={step().status === "done"}>
                      <StatusDot color={theme().emerald} size={4.5} />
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

      {/* Monochrome Connected Step Timeline (shown when desktop steps exist or while running) */}
      <If when={steps().length > 0 || agentStatus() === "running"}>
        <View>
          <SettingsGroupHeader title="操作轨迹" icon={activityIcon} right={`${steps().length} 步`} />
          <If when={steps().length > 0}>
            <View style={settingsCardStyle()}>
              <Each of={steps()} key={(s) => s.id}>
                {(step, idx) => {
                  const isActive = () => activeReplayStepIndex() === idx();
                  const isDone = () =>
                    replayStage() !== "idle" && !isActive() && idx() < completedReplaySteps();
                  const isLast = () => idx() === steps().length - 1;
                  const detail = () => formatStepDetail(step());
                  const metaText = () =>
                    [stepKindLabel(step().kind), step().app ?? ""].filter(Boolean).join(" · ");

                  return (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "stretch",
                        paddingHorizontal: 14,
                        paddingVertical: 9,
                        gap: 10,
                        borderBottomWidth: isLast() ? 0 : 0.5,
                        borderColor: theme().dividerSoft,
                      }}
                    >
                      <View style={{ width: 18, alignItems: "center", paddingTop: 2 }}>
                        <If when={isActive()}>
                          <StatusDot color={theme().emerald} size={5.5} pulse />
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

                      <View style={{ flex: 1, gap: 4 }}>
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 10,
                          }}
                        >
                          <Text
                            style={{
                              ...TEXT_BASE,
                              flex: 1,
                              fontSize: 12,
                              fontWeight: isActive() ? "600" : "400",
                              color: isActive()
                                ? theme().emerald
                                : isDone()
                                  ? theme().textSecondary
                                  : theme().textPrimary,
                            }}
                          >
                            {step().label}
                          </Text>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              color: theme().textFaint,
                              flexShrink: 0,
                            }}
                          >
                            {metaText()}
                          </Text>
                        </View>

                        <If when={detail().mode === "keys"}>
                          <View style={{ flexDirection: "row" }}>
                            <Keycap label={detail().text} />
                          </View>
                        </If>

                        <If when={detail().mode === "typed" || detail().mode === "url"}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              numberOfLines: detail().mode === "url" ? 1 : 2,
                              color: theme().textMuted,
                            }}
                          >
                            {detail().text}
                          </Text>
                        </If>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
          <If when={steps().length === 0}>
            <View style={{ ...settingsCardStyle(), paddingHorizontal: 14, paddingVertical: 11 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                正在执行并记录步骤…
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
                  size={4}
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
              <StatusDot color={theme().emerald} size={4.5} pulse />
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
