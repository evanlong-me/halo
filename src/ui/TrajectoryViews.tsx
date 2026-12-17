import { Text, View, type ImageAsset } from "nsh";
import { Button, TextView } from "nsh/base";
import activityIcon from "../../assets/icons/activity.svg";
import clockIcon from "../../assets/icons/clock.svg";
import copyIcon from "../../assets/icons/copy.svg";
import cpuIcon from "../../assets/icons/cpu.svg";
import eyeIcon from "../../assets/icons/eye.svg";
import folderIcon from "../../assets/icons/folder.svg";
import keyboardIcon from "../../assets/icons/keyboard.svg";
import micIcon from "../../assets/icons/mic.svg";
import refreshIcon from "../../assets/icons/refresh.svg";
import sparkIcon from "../../assets/icons/spark.svg";
import trashIcon from "../../assets/icons/trash.svg";
import volumeIcon from "../../assets/icons/volume.svg";
import pointerIcon from "../../assets/tray.svg";
import {
  activeReplayStepIndex,
  agentStatus,
  completedReplaySteps,
  liveTaskPlan,
  liveTimeline,
  openAgent,
  removeAgent,
  replayAgentSteps,
  replayStage,
  resolveReplaySpokenOutcome,
} from "../agent/runner";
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
import { speakTextIfReady } from "../agent/voice";
import {
  HairlineProgress,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  SvgIcon,
} from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

interface StepKindMeta {
  label: string;
  color: string;
  soft: string;
  icon: ImageAsset;
}

function stepKindMeta(kind: RecordedStep["kind"]): StepKindMeta {
  const t = theme();
  switch (kind) {
    case "click":
      return { label: "点击", color: t.accent, soft: t.accentSoft, icon: pointerIcon };
    case "move":
      return { label: "移动", color: t.accent, soft: t.accentSoft, icon: pointerIcon };
    case "drag":
      return { label: "拖拽", color: t.amber, soft: t.amberSoft, icon: pointerIcon };
    case "scroll":
      return { label: "滚动", color: t.sky, soft: t.skySoft, icon: activityIcon };
    case "type":
      return { label: "输入", color: t.sky, soft: t.skySoft, icon: keyboardIcon };
    case "hotkey":
      return { label: "热键", color: t.violet, soft: t.violetSoft, icon: keyboardIcon };
    case "open":
      return { label: "打开", color: t.emerald, soft: t.emeraldSoft, icon: folderIcon };
    case "annotate":
      return { label: "圈注", color: t.accent, soft: t.accentSoft, icon: eyeIcon };
    case "clipboard":
      return { label: "剪贴板", color: t.sky, soft: t.skySoft, icon: copyIcon };
    case "wait":
    default:
      return { label: "等待", color: t.textMuted, soft: t.bgPillSubtle, icon: clockIcon };
  }
}

function sessionTone(session: AgentSession): {
  color: string;
  soft: string;
  label: string;
  icon: ImageAsset;
} {
  const t = theme();
  if (session.mode === "realtime") {
    return { color: t.violet, soft: t.violetSoft, label: "实时语音", icon: micIcon };
  }
  if (session.stepCount > 0) {
    return { color: t.accent, soft: t.accentSoft, label: "桌面操控", icon: pointerIcon };
  }
  return { color: t.emerald, soft: t.emeraldSoft, label: "对话问答", icon: sparkIcon };
}

function tokenTier(usage: SessionTokenUsage): { color: string; soft: string } {
  const t = theme();
  if (usage.totalTokens < 8_000) {
    return { color: t.emerald, soft: t.emeraldSoft };
  }
  if (usage.totalTokens <= 30_000) {
    return { color: t.amber, soft: t.amberSoft };
  }
  return { color: t.accent, soft: t.accentSoft };
}

function formatTokenBadge(usage: SessionTokenUsage): string {
  return `${usage.estimated ? "~" : ""}${formatTokenCount(usage.totalTokens)} tok`;
}

function summarizeStepKinds(steps: RecordedStep[]): string {
  if (steps.length === 0) return "纯问答 / 无键鼠动作";
  const counts = new Map<string, number>();
  for (const s of steps) {
    const lbl = stepKindMeta(s.kind).label;
    counts.set(lbl, (counts.get(lbl) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([lbl, n]) => `${lbl} ${n}`)
    .join(" · ");
}

function formatStepCoords(step: RecordedStep): string {
  if (typeof step.logicalX !== "number" || typeof step.logicalY !== "number") return "";
  if (typeof step.logicalX2 === "number" && typeof step.logicalY2 === "number") {
    return `(${step.logicalX},${step.logicalY}) → (${step.logicalX2},${step.logicalY2})`;
  }
  return `(${step.logicalX}, ${step.logicalY})`;
}

function formatStepDetail(step: RecordedStep): {
  mode: "none" | "keys" | "typed" | "url";
  text: string;
} {
  const args = step.args ?? {};
  if (step.tool === "keyboard_hotkey" && Array.isArray(args.keys) && args.keys.length > 0) {
    return { mode: "keys", text: args.keys.map((k) => String(k).toUpperCase()).join(" + ") };
  }
  if (step.tool === "keyboard_type" && typeof args.text === "string" && args.text.length > 0) {
    const trimmed = args.text.length > 68 ? `${args.text.slice(0, 68)}…` : args.text;
    return { mode: "typed", text: args.press_enter ? `${trimmed} ↵` : trimmed };
  }
  if (step.tool === "open_url" && typeof args.url === "string" && args.url.trim().length > 0) {
    return { mode: "url", text: args.url.trim() };
  }
  return { mode: "none", text: "" };
}

export function TrajectoryListSection() {
  const totalTokens = () => getTotalHistoryTokens();

  return (
    <View
      style={{
        paddingBottom: 12,
        borderBottomWidth: 1,
        borderColor: theme().dividerSoft,
      }}
    >
      {/* Header with cumulative history token badge */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingTop: 14,
          paddingBottom: 8,
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 11,
              fontWeight: "600",
              color: theme().textMuted,
            }}
          >
            任务轨迹
          </Text>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 10.5,
              fontVariant: ["tabular-nums"],
              color: theme().textFaint,
            }}
          >
            {`${agents().length} 条`}
          </Text>
        </View>

        <If when={totalTokens() > 0}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4.5,
              paddingHorizontal: 7.5,
              paddingVertical: 2.5,
              borderRadius: 6,
              borderCurve: "continuous",
              backgroundColor: theme().bgPillSubtle,
              borderWidth: 0.5,
              borderColor: theme().dividerSoft,
            }}
          >
            <SvgIcon src={cpuIcon} size={10} color={theme().textMuted} />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10,
                fontVariant: ["tabular-nums"],
                color: theme().textSecondary,
              }}
            >
              {`累计 ${formatTokenCount(totalTokens())} tok`}
            </Text>
          </View>
        </If>
      </View>

      {/* Card Stack */}
      <View style={{ paddingHorizontal: 12, gap: 7 }}>
        <Each of={agents()} key={(a) => a.id}>
          {(a) => {
            const tone = () => sessionTone(a());
            const usage = () => a().tokenUsage;
            const preview = () => {
              const out = a().lastOutcome.trim().replace(/\s+/g, " ");
              if (out) return out;
              if (a().prompt && a().prompt !== a().title) return a().prompt;
              return "";
            };
            const visibleBeads = () => a().recordedSteps.slice(0, 10);
            const overflowBeads = () => Math.max(0, a().recordedSteps.length - 10);
            const isBusy = () => agentStatus() === "running";

            return (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "stretch",
                  borderRadius: THEME.radiusRow + 3,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgCard,
                  borderWidth: 0.5,
                  borderColor: theme().divider,
                  overflow: "hidden",
                }}
              >
                {/* Signature Left Color Rail */}
                <View style={{ width: 3, backgroundColor: tone().color }} />

                {/* Main Clickable Card Body */}
                <Button
                  onPress={() => {
                    playSfx("confirm");
                    openAgent(a().id);
                  }}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    paddingHorizontal: 11,
                    paddingVertical: 9.5,
                    gap: 5.5,
                    backgroundColor: "transparent",
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgCardHover }}
                >
                  {/* Row 1: Mode Emblem + Title + Relative Time */}
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View
                      style={{
                        width: 21,
                        height: 21,
                        borderRadius: 6,
                        borderCurve: "continuous",
                        backgroundColor: tone().soft,
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <SvgIcon src={tone().icon} size={11} color={tone().color} />
                    </View>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        flex: 1,
                        fontSize: 12.5,
                        fontWeight: "600",
                        numberOfLines: 1,
                        color: theme().textPrimary,
                      }}
                    >
                      {a().title}
                    </Text>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 10,
                        fontVariant: ["tabular-nums"],
                        color: theme().textFaint,
                        flexShrink: 0,
                      }}
                    >
                      {formatRelativeTime(a().updatedAt)}
                    </Text>
                  </View>

                  {/* Row 2: 1-line Outcome Preview */}
                  <If when={Boolean(preview())}>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        paddingLeft: 29,
                        fontSize: 11,
                        numberOfLines: 1,
                        color: theme().textSecondary,
                      }}
                    >
                      {preview()}
                    </Text>
                  </If>

                  {/* Row 3: Step Bead Strip + Duration + Token Badge */}
                  <View
                    style={{
                      paddingLeft: 29,
                      flexDirection: "row",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 7,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      <If when={visibleBeads().length > 0}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 2.5 }}>
                          <Each of={visibleBeads()} key={(st) => st.id}>
                            {(st) => (
                              <View
                                style={{
                                  width: 5,
                                  height: 5,
                                  borderRadius: 2.5,
                                  backgroundColor: stepKindMeta(st().kind).color,
                                }}
                              />
                            )}
                          </Each>
                          <If when={overflowBeads() > 0}>
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 9,
                                fontVariant: ["tabular-nums"],
                                color: theme().textFaint,
                              }}
                            >
                              {`+${overflowBeads()}`}
                            </Text>
                          </If>
                        </View>
                      </If>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10,
                          fontVariant: ["tabular-nums"],
                          color: theme().textMuted,
                        }}
                      >
                        {a().stepCount > 0 ? `${a().stepCount} 步` : tone().label}
                      </Text>
                    </View>

                    <If when={typeof a().lastDurationMs === "number" && (a().lastDurationMs ?? 0) > 0}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                        <SvgIcon src={clockIcon} size={9.5} color={theme().textFaint} />
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 10,
                            fontVariant: ["tabular-nums"],
                            color: theme().textMuted,
                          }}
                        >
                          {formatDurationMs(a().lastDurationMs ?? 0)}
                        </Text>
                      </View>
                    </If>

                    <If when={Boolean(usage())}>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 3.5,
                          paddingHorizontal: 6,
                          paddingVertical: 1.5,
                          borderRadius: 5,
                          borderCurve: "continuous",
                          backgroundColor: usage() ? tokenTier(usage()!).soft : theme().bgPillSubtle,
                        }}
                      >
                        <SvgIcon
                          src={cpuIcon}
                          size={9.5}
                          color={usage() ? tokenTier(usage()!).color : theme().textMuted}
                        />
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 10,
                            fontWeight: "600",
                            fontVariant: ["tabular-nums"],
                            color: usage() ? tokenTier(usage()!).color : theme().textMuted,
                          }}
                        >
                          {usage() ? formatTokenBadge(usage()!) : ""}
                        </Text>
                      </View>
                    </If>
                  </View>
                </Button>

                {/* Right Action Column */}
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 2,
                    paddingLeft: 5,
                    paddingRight: 7,
                    borderLeftWidth: 0.5,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <Button
                    disabled={isBusy()}
                    onPress={() => void replayAgentSteps(a().id)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 3.5,
                      paddingHorizontal: 7.5,
                      paddingVertical: 5.5,
                      borderRadius: THEME.radiusControl,
                      borderCurve: "continuous",
                      backgroundColor: "transparent",
                      opacity: isBusy() ? 0.38 : 1,
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: isBusy() ? "transparent" : theme().bgRowHover }}
                  >
                    <SvgIcon src={refreshIcon} size={11} color={theme().textSecondary} />
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 10.5,
                        fontWeight: "500",
                        color: theme().textSecondary,
                      }}
                    >
                      复用
                    </Text>
                  </Button>

                  <Button
                    onPress={() => {
                      playSfx("back");
                      removeAgent(a().id);
                    }}
                    style={{
                      paddingHorizontal: 6.5,
                      paddingVertical: 6.5,
                      borderRadius: THEME.radiusControl,
                      borderCurve: "continuous",
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().roseBg }}
                  >
                    <SvgIcon src={trashIcon} size={11.5} color={theme().textFaint} />
                  </Button>
                </View>
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

export function TrajectoryDetailView() {
  const currentSession = () => activeAgent();
  const latestLiveOutcome = () => {
    const items = liveTimeline();
    return [...items].reverse().find((i) => i.kind === "assistant")?.title ?? "";
  };
  const liveSystemAlerts = () => liveTimeline().filter((i) => i.kind === "system");
  const liveToolLogs = () => liveTimeline().filter((i) => i.kind === "tool");

  const tone = () => {
    const s = currentSession();
    return s
      ? sessionTone(s)
      : { color: theme().accent, soft: theme().accentSoft, label: "桌面操控", icon: pointerIcon };
  };
  const usage = () => currentSession()?.tokenUsage;
  const steps = () => currentSession()?.recordedSteps ?? [];
  const donePlanCount = () =>
    liveTaskPlan().filter((s) => s.status === "done" || s.status === "skipped").length;

  const inputFlex = () => {
    const u = usage();
    if (!u || u.inputTokens + u.outputTokens <= 0) return 1;
    return Math.max(4, Math.round((u.inputTokens / (u.inputTokens + u.outputTokens)) * 100));
  };
  const outputFlex = () => {
    const u = usage();
    if (!u || u.inputTokens + u.outputTokens <= 0) return 0;
    return Math.max(4, 100 - inputFlex());
  };

  return (
    <View style={{ paddingHorizontal: 14, paddingVertical: 13, gap: 15 }}>
      {/* 1. Hero Intent Card + 3-Column Telemetry Strip */}
      <View
        style={{
          flexDirection: "row",
          borderRadius: THEME.radiusRow + 4,
          borderCurve: "continuous",
          backgroundColor: theme().bgCard,
          borderWidth: 0.5,
          borderColor: theme().divider,
          overflow: "hidden",
        }}
      >
        <View style={{ width: 3.5, backgroundColor: tone().color }} />
        <View
          style={{
            flex: 1,
            paddingHorizontal: 13,
            paddingVertical: 12,
            gap: 10,
            backgroundImage: `linear-gradient(135deg, ${tone().soft}, transparent 58%)`,
          }}
        >
          {/* Meta row + Primary CTA */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, flex: 1 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4.5,
                  paddingHorizontal: 7,
                  paddingVertical: 2.5,
                  borderRadius: 5,
                  borderCurve: "continuous",
                  backgroundColor: tone().soft,
                }}
              >
                <If when={replayStage() === "intent"}>
                  <StatusDot color={theme().emerald} size={4.5} pulse />
                </If>
                <If when={replayStage() !== "intent"}>
                  <SvgIcon src={tone().icon} size={10} color={tone().color} />
                </If>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10,
                    fontWeight: "600",
                    color: tone().color,
                  }}
                >
                  {tone().label}
                </Text>
              </View>

              <If when={Boolean(usage()?.model)}>
                <View
                  style={{
                    paddingHorizontal: 6.5,
                    paddingVertical: 2.5,
                    borderRadius: 5,
                    borderCurve: "continuous",
                    backgroundColor: theme().bgPillSubtle,
                    borderWidth: 0.5,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 10,
                      numberOfLines: 1,
                      color: theme().textSecondary,
                    }}
                  >
                    {usage()?.model ?? ""}
                  </Text>
                </View>
              </If>

              <If when={Boolean(currentSession())}>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10,
                    fontVariant: ["tabular-nums"],
                    color: theme().textFaint,
                  }}
                >
                  {currentSession() ? formatRelativeTime(currentSession()!.updatedAt) : ""}
                </Text>
              </If>
            </View>

            <If when={agentStatus() !== "running"}>
              <Button
                onPress={() => {
                  const id = currentSession()?.id;
                  if (id) void replayAgentSteps(id);
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4.5,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: theme().ctaBg,
                  flexShrink: 0,
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{ backgroundColor: theme().ctaBgHover }}
              >
                <SvgIcon src={refreshIcon} size={11} color={theme().ctaText} />
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11,
                    fontWeight: "600",
                    color: theme().ctaText,
                  }}
                >
                  一键复用
                </Text>
              </Button>
            </If>
          </View>

          {/* Full Prompt */}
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

          {/* 3-Column Telemetry Bar */}
          <View style={{ flexDirection: "row", gap: 7 }}>
            {/* Token Usage Tile */}
            <View
              style={{
                flex: 1.45,
                paddingHorizontal: 9.5,
                paddingVertical: 8,
                borderRadius: THEME.radiusRow,
                borderCurve: "continuous",
                backgroundColor: theme().bgSubtleSurface,
                borderWidth: 0.5,
                borderColor: theme().dividerSoft,
                gap: 4,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <SvgIcon
                    src={cpuIcon}
                    size={10}
                    color={usage() ? tokenTier(usage()!).color : theme().textMuted}
                  />
                  <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textMuted }}>
                    Token 消耗
                  </Text>
                </View>
                <If when={Boolean(usage()?.estimated)}>
                  <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textFaint }}>估算</Text>
                </If>
              </View>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 14.5,
                  fontWeight: "700",
                  fontVariant: ["tabular-nums"],
                  color: usage() ? tokenTier(usage()!).color : theme().textMuted,
                }}
              >
                {usage() ? formatTokenBadge(usage()!) : "暂无记录"}
              </Text>
              <If when={Boolean(usage())}>
                <View style={{ gap: 3 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      height: 3,
                      borderRadius: 1.5,
                      overflow: "hidden",
                      backgroundColor: theme().progressTrack,
                      gap: 1.5,
                    }}
                  >
                    <View style={{ flex: inputFlex(), backgroundColor: theme().sky }} />
                    <If when={outputFlex() > 0}>
                      <View style={{ flex: outputFlex(), backgroundColor: theme().violet }} />
                    </If>
                  </View>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 9.5,
                      fontVariant: ["tabular-nums"],
                      numberOfLines: 1,
                      color: theme().textFaint,
                    }}
                  >
                    {usage()
                      ? `入 ${formatTokenCount(usage()!.inputTokens)} · 出 ${formatTokenCount(usage()!.outputTokens)}${usage()!.cachedTokens > 0 ? ` · 缓存 ${formatTokenCount(usage()!.cachedTokens)}` : ""}`
                      : ""}
                  </Text>
                </View>
              </If>
              <If when={!usage()}>
                <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textFaint }}>
                  执行后自动统计
                </Text>
              </If>
            </View>

            {/* Step Count Tile */}
            <View
              style={{
                flex: 1,
                paddingHorizontal: 9.5,
                paddingVertical: 8,
                borderRadius: THEME.radiusRow,
                borderCurve: "continuous",
                backgroundColor: theme().bgSubtleSurface,
                borderWidth: 0.5,
                borderColor: theme().dividerSoft,
                gap: 4,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <SvgIcon src={pointerIcon} size={9.5} color={theme().textMuted} />
                <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textMuted }}>
                  操作步数
                </Text>
              </View>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 14.5,
                  fontWeight: "700",
                  fontVariant: ["tabular-nums"],
                  color: theme().textPrimary,
                }}
              >
                {`${steps().length} 步`}
              </Text>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 9.5,
                  numberOfLines: 1,
                  color: theme().textFaint,
                }}
              >
                {summarizeStepKinds(steps())}
              </Text>
            </View>

            {/* Duration Tile */}
            <View
              style={{
                flex: 0.9,
                paddingHorizontal: 9.5,
                paddingVertical: 8,
                borderRadius: THEME.radiusRow,
                borderCurve: "continuous",
                backgroundColor: theme().bgSubtleSurface,
                borderWidth: 0.5,
                borderColor: theme().dividerSoft,
                gap: 4,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <SvgIcon src={clockIcon} size={9.5} color={theme().textMuted} />
                <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textMuted }}>
                  执行耗时
                </Text>
              </View>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 14.5,
                  fontWeight: "700",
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
                  fontSize: 9.5,
                  fontVariant: ["tabular-nums"],
                  numberOfLines: 1,
                  color: theme().textFaint,
                }}
              >
                {usage() ? `${usage()!.calls} 次请求` : "等待统计"}
              </Text>
            </View>
          </View>
        </View>
      </View>

      {/* 2. Live Multi-Step Plan Checklist */}
      <If when={liveTaskPlan().length > 0}>
        <View>
          <SettingsGroupHeader
            title="执行计划"
            right={`${donePlanCount()}/${liveTaskPlan().length}`}
          />
          <View style={{ ...settingsCardStyle(), paddingHorizontal: 12, paddingVertical: 10, gap: 7 }}>
            <HairlineProgress
              total={liveTaskPlan().length}
              filled={donePlanCount()}
              color={theme().emerald}
            />
            <View style={{ gap: 5, paddingTop: 2 }}>
              <Each of={liveTaskPlan()} key={(s, i) => `${i}_${s.title}`}>
                {(step, idx) => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <If when={step().status === "in_progress"}>
                      <StatusDot color={theme().emerald} size={5} pulse />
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
                          width: 16,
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
                        fontWeight: step().status === "in_progress" ? "500" : "400",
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

      {/* 3. Vertical Connected Trajectory Timeline */}
      <View>
        <SettingsGroupHeader title="操作轨迹" right={`${steps().length} 步`} />
        <If when={steps().length > 0}>
          <View>
            <Each of={steps()} key={(s) => s.id}>
              {(step, idx) => {
                const meta = () => stepKindMeta(step().kind);
                const isActive = () => activeReplayStepIndex() === idx();
                const isDone = () =>
                  replayStage() !== "idle" && !isActive() && idx() < completedReplaySteps();
                const isLast = () => idx() === steps().length - 1;
                const coords = () => formatStepCoords(step());
                const detail = () => formatStepDetail(step());

                return (
                  <View style={{ flexDirection: "row", alignItems: "stretch", gap: 9 }}>
                    {/* Left Node + Connector Rail */}
                    <View style={{ width: 24, alignItems: "center" }}>
                      <View
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 7,
                          borderCurve: "continuous",
                          backgroundColor: isActive()
                            ? theme().emeraldSoft
                            : isDone()
                              ? theme().emeraldSoft
                              : meta().soft,
                          borderWidth: isActive() ? 1 : 0.5,
                          borderColor: isActive() ? theme().emerald : theme().divider,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <If when={isActive()}>
                          <StatusDot color={theme().emerald} size={5.5} pulse />
                        </If>
                        <If when={!isActive()}>
                          <SvgIcon
                            src={meta().icon}
                            size={11}
                            color={isDone() ? theme().emerald : meta().color}
                          />
                        </If>
                      </View>
                      <If when={!isLast()}>
                        <View
                          style={{
                            width: 1.5,
                            flex: 1,
                            minHeight: 10,
                            backgroundColor: isDone() ? theme().emerald : theme().divider,
                            marginVertical: 2,
                            borderRadius: 1,
                          }}
                        />
                      </If>
                    </View>

                    {/* Right Step Card */}
                    <View
                      style={{
                        flex: 1,
                        marginBottom: isLast() ? 0 : 7,
                        paddingHorizontal: 11,
                        paddingVertical: 8.5,
                        borderRadius: THEME.radiusRow + 1,
                        borderCurve: "continuous",
                        backgroundColor: isActive() ? theme().emeraldSoft : theme().bgCard,
                        borderWidth: isActive() ? 0.75 : 0.5,
                        borderColor: isActive() ? theme().emerald : theme().divider,
                        gap: 4.5,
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
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flex: 1 }}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10,
                              fontVariant: ["tabular-nums"],
                              color: theme().textFaint,
                            }}
                          >
                            {`#${idx() + 1}`}
                          </Text>
                          <View
                            style={{
                              paddingHorizontal: 5.5,
                              paddingVertical: 1.5,
                              borderRadius: 4.5,
                              borderCurve: "continuous",
                              backgroundColor: meta().soft,
                            }}
                          >
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 9.5,
                                fontWeight: "600",
                                color: meta().color,
                              }}
                            >
                              {meta().label}
                            </Text>
                          </View>
                          <If when={Boolean(step().app)}>
                            <View
                              style={{
                                paddingHorizontal: 5.5,
                                paddingVertical: 1.5,
                                borderRadius: 4.5,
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
                                  numberOfLines: 1,
                                  color: theme().textSecondary,
                                }}
                              >
                                {step().app ?? ""}
                              </Text>
                            </View>
                          </If>
                        </View>
                        <If when={Boolean(coords())}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 9.5,
                              fontVariant: ["tabular-nums"],
                              color: theme().textFaint,
                            }}
                          >
                            {coords()}
                          </Text>
                        </If>
                      </View>

                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 12,
                          fontWeight: isActive() ? "600" : "500",
                          lineHeight: 17,
                          color: isActive()
                            ? theme().emerald
                            : isDone()
                              ? theme().textSecondary
                              : theme().textPrimary,
                        }}
                      >
                        {step().label}
                      </Text>

                      <If when={detail().mode === "keys"}>
                        <View style={{ flexDirection: "row" }}>
                          <View
                            style={{
                              paddingHorizontal: 7,
                              paddingVertical: 2,
                              borderRadius: 5,
                              borderCurve: "continuous",
                              backgroundColor: theme().bgPillActive,
                              borderWidth: 0.5,
                              borderColor: theme().borderWindow,
                            }}
                          >
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 10,
                                fontWeight: "600",
                                color: theme().textPrimary,
                              }}
                            >
                              {detail().text}
                            </Text>
                          </View>
                        </View>
                      </If>

                      <If when={detail().mode === "typed"}>
                        <View
                          style={{
                            paddingHorizontal: 7.5,
                            paddingVertical: 3.5,
                            borderRadius: 5.5,
                            borderCurve: "continuous",
                            backgroundColor: theme().bgSubtleSurface,
                            borderWidth: 0.5,
                            borderColor: theme().dividerSoft,
                          }}
                        >
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              numberOfLines: 2,
                              color: theme().textSecondary,
                            }}
                          >
                            {detail().text}
                          </Text>
                        </View>
                      </If>

                      <If when={detail().mode === "url"}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 10,
                            numberOfLines: 1,
                            color: theme().sky,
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
          <View
            style={{
              ...settingsCardStyle(),
              flexDirection: "row",
              alignItems: "center",
              gap: 9,
              paddingHorizontal: 13,
              paddingVertical: 12,
            }}
          >
            <SvgIcon src={pointerIcon} size={13} color={theme().textFaint} />
            <Text style={{ ...TEXT_BASE, flex: 1, fontSize: 11.5, color: theme().textMuted }}>
              {agentStatus() === "running"
                ? "正在执行并记录桌面操作轨迹…"
                : "暂无键鼠轨迹，点击「一键复用」将按原需求重新执行并播报"}
            </Text>
          </View>
        </If>
      </View>

      {/* 4. Live System Alerts */}
      <If when={liveSystemAlerts().length > 0}>
        <View style={{ ...settingsCardStyle(), gap: 0 }}>
          <Each of={liveSystemAlerts()} key={(item) => item.id}>
            {(item, idx) => (
              <View
                style={{
                  paddingHorizontal: 13,
                  paddingVertical: 9,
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

      {/* 5. Live Tool Activity (only while running) */}
      <If when={agentStatus() === "running" && liveToolLogs().length > 0}>
        <View style={{ ...settingsCardStyle(), paddingHorizontal: 12, paddingVertical: 8, gap: 4.5 }}>
          <Each of={liveToolLogs().slice(-4)} key={(t) => t.id}>
            {(t) => (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                <StatusDot
                  color={t().ok === false ? theme().rose : theme().emerald}
                  size={4.5}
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

      {/* 6. Voice Broadcast Outcome Card */}
      <View>
        <SettingsGroupHeader
          title="语音播报"
          right={replayStage() === "speak" ? "播报中…" : undefined}
          dotColor={replayStage() === "speak" ? theme().emerald : undefined}
        />
        <View
          style={{
            ...settingsCardStyle(),
            paddingHorizontal: 13,
            paddingVertical: 11,
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 8,
          }}
        >
          <If when={replayStage() === "speak"}>
            <View style={{ paddingTop: 6 }}>
              <StatusDot color={theme().emerald} size={5} pulse />
            </View>
          </If>
          <View style={{ flex: 1 }}>
            <If
              when={Boolean(
                latestLiveOutcome() || (agentStatus() !== "running" && currentSession()),
              )}
            >
              <TextView
                markdown={
                  latestLiveOutcome() ||
                  (currentSession()
                    ? resolveReplaySpokenOutcome(
                        currentSession()!,
                        currentSession()!.recordedSteps.length,
                      )
                    : "")
                }
                selectable
                links="open"
                options={{ streaming: true }}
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
                    color: replayStage() === "speak" ? theme().emerald : theme().textBody,
                  },
                  heading1: {
                    ...TEXT_BASE,
                    fontSize: 14,
                    fontWeight: "600",
                    color: theme().textPrimary,
                  },
                  heading2: {
                    ...TEXT_BASE,
                    fontSize: 13,
                    fontWeight: "600",
                    color: theme().textPrimary,
                  },
                  heading3: {
                    ...TEXT_BASE,
                    fontSize: 12.5,
                    fontWeight: "600",
                    color: theme().textPrimary,
                  },
                }}
              />
            </If>
            <If when={!latestLiveOutcome() && agentStatus() === "running"}>
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                等待执行完成并语音播报…
              </Text>
            </If>
          </View>
          <Button
            onPress={() => {
              const s = currentSession();
              const spoken =
                latestLiveOutcome() ||
                (s ? resolveReplaySpokenOutcome(s, s.recordedSteps.length) : "");
              if (spoken) {
                void speakTextIfReady(
                  spoken,
                  true,
                  undefined,
                  undefined,
                  s?.prompt || s?.title || "",
                  true,
                );
              }
            }}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 6,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: theme().bgPillSubtle,
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgPillActive }}
          >
            <SvgIcon
              src={volumeIcon}
              size={12}
              color={replayStage() === "speak" ? theme().emerald : theme().textSecondary}
            />
          </Button>
        </View>
      </View>
    </View>
  );
}
