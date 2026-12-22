import { cleanup, signal, Text, View, type ImageAsset } from "nsh";
import { Button, TextView } from "nsh/base";
import activityIcon from "../../assets/icons/activity.svg";
import clockIcon from "../../assets/icons/clock.svg";
import copyIcon from "../../assets/icons/copy.svg";
import cpuIcon from "../../assets/icons/cpu.svg";
import eyeIcon from "../../assets/icons/eye.svg";
import keyboardIcon from "../../assets/icons/keyboard.svg";
import layersIcon from "../../assets/icons/layers.svg";
import linkIcon from "../../assets/icons/link.svg";
import mousePointerIcon from "../../assets/icons/mouse-pointer.svg";
import refreshIcon from "../../assets/icons/refresh.svg";
import scrollIcon from "../../assets/icons/scroll.svg";
import sparkIcon from "../../assets/icons/spark.svg";
import trashIcon from "../../assets/icons/trash.svg";
import typeTextIcon from "../../assets/icons/type-text.svg";
import volumeIcon from "../../assets/icons/volume.svg";
import zapIcon from "../../assets/icons/zap.svg";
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
import { prepareFeedbackDraft } from "../agent/feedback";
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
  Keycap,
  SectionTitle,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  SvgIcon,
  UIButton,
} from "./primitives";
import { TEXT_BASE, theme, TRANSITION_FAST } from "./theme";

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

export interface TokenBreakdown {
  totalTokens: number;
  inputTokens: number;
  uncachedInputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  cacheHitPercent: number;
  uncachedRatio: number;
  cachedRatio: number;
  outputRatio: number;
}

export function computeTokenBreakdown(usage: SessionTokenUsage): TokenBreakdown {
  const inputTokens = Math.max(0, Math.round(usage.inputTokens || 0));
  const outputTokens = Math.max(0, Math.round(usage.outputTokens || 0));
  const cachedTokens = Math.min(inputTokens, Math.max(0, Math.round(usage.cachedTokens || 0)));
  const uncachedInputTokens = Math.max(0, inputTokens - cachedTokens);
  const totalTokens = Math.max(Math.round(usage.totalTokens || 0), inputTokens + outputTokens);
  const denom = Math.max(1, uncachedInputTokens + cachedTokens + outputTokens);
  const cacheHitPercent =
    inputTokens > 0 && cachedTokens > 0
      ? Math.max(1, Math.min(100, Math.round((cachedTokens / inputTokens) * 100)))
      : 0;
  return {
    totalTokens,
    inputTokens,
    uncachedInputTokens,
    cachedTokens,
    outputTokens,
    cacheHitPercent,
    uncachedRatio: uncachedInputTokens / denom,
    cachedRatio: cachedTokens / denom,
    outputRatio: outputTokens / denom,
  };
}

export interface PresentedStep {
  kind: RecordedStep["kind"];
  primaryText: string;
  keycaps: string;
  isValueText: boolean;
  qualifier: string;
  appBadge: string;
}

function summarizeStepKindChips(steps: RecordedStep[]): Array<{ label: string; count: number }> {
  if (steps.length === 0) return [];
  const counts = new Map<string, number>();
  for (const s of steps) {
    const lbl = stepKindLabel(s.kind);
    counts.set(lbl, (counts.get(lbl) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([label, count]) => ({ label, count }));
}

function extractSessionApps(steps: RecordedStep[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of steps) {
    const app = (s.app ?? "").trim();
    if (!app) continue;
    const key = app.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(app);
  }
  return out;
}

function stepActionIcon(step: RecordedStep): ImageAsset {
  if (step.tool === "open_app") return zapIcon;
  switch (step.kind) {
    case "hotkey":
      return keyboardIcon;
    case "type":
      return typeTextIcon;
    case "open":
      return linkIcon;
    case "scroll":
      return scrollIcon;
    case "annotate":
      return eyeIcon;
    case "clipboard":
      return copyIcon;
    case "wait":
      return clockIcon;
    case "click":
    case "move":
    case "drag":
    default:
      return mousePointerIcon;
  }
}

function stepAccentColor(kind: RecordedStep["kind"]): string {
  const t = theme();
  switch (kind) {
    case "hotkey":
      return t.iconViolet;
    case "open":
      return t.amber;
    case "annotate":
      return t.emerald;
    case "click":
    case "drag":
    case "move":
      return t.textPrimary;
    default:
      return t.textSecondary;
  }
}

export function presentTrajectoryStep(step: RecordedStep): PresentedStep {
  const args = step.args ?? {};
  const rawApp = (step.app ?? "").trim();
  const rawLabel = (step.label ?? "").trim();

  if (step.tool === "keyboard_hotkey" || step.kind === "hotkey") {
    const rawKeys =
      Array.isArray(args.keys) && args.keys.length > 0
        ? args.keys.map((k) => String(k).toUpperCase()).join(" + ")
        : rawLabel.replace(/^快捷键\s*/i, "").trim();
    const formatted = formatHotkeySymbol(rawKeys);
    if (formatted) {
      return {
        kind: "hotkey",
        primaryText: "",
        keycaps: formatted,
        isValueText: false,
        qualifier: "",
        appBadge: rawApp,
      };
    }
    return {
      kind: "hotkey",
      primaryText: rawLabel || "快捷键",
      keycaps: "",
      isValueText: false,
      qualifier: "",
      appBadge: rawApp,
    };
  }

  if (step.tool === "keyboard_type" || step.kind === "type") {
    const typed = typeof args.text === "string" ? args.text : "";
    const cleanTyped =
      typed.length > 0
        ? typed.length > 72
          ? `${typed.slice(0, 72)}…`
          : typed
        : rawLabel.replace(/^输入\s*/i, "").replace(/^["“]|["”]$/g, "").trim() || rawLabel;
    return {
      kind: "type",
      primaryText: cleanTyped,
      keycaps: args.press_enter ? "↵" : "",
      isValueText: true,
      qualifier: "",
      appBadge: rawApp,
    };
  }

  if (step.tool === "open_url") {
    const url = typeof args.url === "string" ? args.url.trim() : "";
    return {
      kind: "open",
      primaryText: url || rawLabel.replace(/^打开链接\s*/i, "").trim() || rawLabel,
      keycaps: "",
      isValueText: true,
      qualifier: "",
      appBadge: rawApp,
    };
  }

  if (step.tool === "open_app") {
    const name =
      typeof args.name === "string" && args.name.trim()
        ? args.name.trim()
        : rawLabel.replace(/^打开应用\s*/i, "").trim();
    const redundantApp =
      rawApp.toLowerCase() === name.toLowerCase() ||
      (name.length > 0 && rawLabel.toLowerCase().includes(rawApp.toLowerCase()));
    return {
      kind: "open",
      primaryText: name ? `打开 ${name}` : rawLabel || "打开应用",
      keycaps: "",
      isValueText: false,
      qualifier: "",
      appBadge: redundantApp ? "" : rawApp,
    };
  }

  if (step.tool === "mouse_click" || step.kind === "click") {
    const mods = Array.isArray(args.modifiers)
      ? args.modifiers.map((m) => String(m).trim()).filter(Boolean)
      : [];
    const button = typeof args.button === "string" ? args.button : "left";
    const clicks = typeof args.clicks === "number" ? args.clicks : 1;
    let qualifier = "";
    if (button === "right" && !rawLabel.includes("右键")) qualifier = "右键";
    else if (button === "middle" && !rawLabel.includes("中键")) qualifier = "中键";
    else if (clicks === 2 && !rawLabel.includes("双击")) qualifier = "双击";
    else if (clicks >= 3 && !rawLabel.includes("三击")) qualifier = "三击";
    return {
      kind: "click",
      primaryText: rawLabel || "点击",
      keycaps: mods.length > 0 ? formatHotkeySymbol(mods.join(" + ")) : "",
      isValueText: false,
      qualifier,
      appBadge: rawApp,
    };
  }

  if (step.tool === "clipboard_write" || step.kind === "clipboard") {
    const text = typeof args.text === "string" ? args.text.trim() : "";
    return {
      kind: "clipboard",
      primaryText: text
        ? text.length > 64
          ? `${text.slice(0, 64)}…`
          : text
        : rawLabel || "写入剪贴板",
      keycaps: "",
      isValueText: Boolean(text),
      qualifier: "",
      appBadge: rawApp,
    };
  }

  if (step.tool === "annotate_screen" || step.kind === "annotate") {
    const target = typeof args.label === "string" ? args.label.trim() : "";
    return {
      kind: "annotate",
      primaryText: target ? `标注「${target}」` : rawLabel || "屏幕标注",
      keycaps: "",
      isValueText: false,
      qualifier: "",
      appBadge: rawApp,
    };
  }

  if (step.tool === "wait" || step.kind === "wait") {
    const rawMs =
      typeof args.ms === "number"
        ? args.ms
        : typeof args.seconds === "number"
          ? args.seconds * 1000
          : 0;
    return {
      kind: "wait",
      primaryText: rawMs > 0 ? `等待 ${formatDurationMs(rawMs)}` : rawLabel || "等待",
      keycaps: "",
      isValueText: false,
      qualifier: "",
      appBadge: "",
    };
  }

  return {
    kind: step.kind,
    primaryText: rawLabel || stepKindLabel(step.kind),
    keycaps: "",
    isValueText: false,
    qualifier: "",
    appBadge: rawApp,
  };
}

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
    preview() || (a().stepCount > 0 ? "已记录可执行轨迹，点击查看详情" : "暂无执行摘要");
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
  const sectionLabel = () => (props.reusableOnly ? "最近轨迹" : "任务轨迹");
  const summaryRight = () => {
    if (props.reusableOnly) {
      return `${reusableCount()} 条轨迹`;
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
              <UIButton
                label="反馈"
                icon={activityIcon}
                variant="ghost"
                size="md"
                onPress={() => {
                  const id = currentSession()?.id;
                  if (!id) return;
                  playSfx("confirm");
                  void prepareFeedbackDraft({ sessionId: id, source: "user_manual" });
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
                  Token 消耗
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
                    <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textMuted }}>估算</Text>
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
                      {`缓存命中 ${breakdown()?.cacheHitPercent ?? 0}%`}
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
                  {(breakdown()?.cachedTokens ?? 0) > 0 ? "新增输入" : "输入"}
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
                  <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>缓存读取</Text>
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
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>输出</Text>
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
                    含快速决策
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
                    {`${formatTokenCount(usage()?.decisionTokens ?? 0)}${(usage()?.decisionCalls ?? 0) > 0 ? ` (${usage()?.decisionCalls}次)` : ""}`}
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
                  操作步数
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
                {`${steps().length} 步`}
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
                无键鼠操作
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
                  耗时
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
                {usage() ? `${usage()!.calls} 次调用` : "—"}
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
      <If when={steps().length > 0 || agentStatus() === "running"}>
        <View>
          <SettingsGroupHeader
            title="操作轨迹"
            icon={activityIcon}
            right={
              steps().length > 0 && agentStatus() !== "running"
                ? `${steps().length} 步 · 可复现`
                : `${steps().length} 步`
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
