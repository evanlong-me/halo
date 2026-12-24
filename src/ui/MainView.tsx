import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import clockIcon from "../../assets/icons/clock.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import slidersIcon from "../../assets/icons/sliders.svg";
import sparkIcon from "../../assets/icons/spark.svg";
import volumeIcon from "../../assets/icons/volume.svg";
import zapIcon from "../../assets/icons/zap.svg";
import pointerIcon from "../../assets/tray.svg";
import { recentMemoryHint } from "../agent/memory";
import {
  acceptAmbientCard,
  ambientCard,
  dismissAmbientCard,
  pullSuggestions,
} from "../agent/proactive";
import { pttPressed } from "../agent/ptt";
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
} from "../agent/runner";
import { activeAgent, agents } from "../agent/sessions";
import { playSfx } from "../agent/sfx";
import { lastSkillLoadedHint } from "../agent/skills";
import {
  applyPreparedUpdateNow,
  downloadAndPrepareUpdate,
  openManualDownloadPage,
  openUpdatePrompt,
  updateState,
} from "../agent/updater";
import {
  getVoiceDialectProfile,
  getVoiceReadinessSummary,
  isLocalVoiceReady,
  outcomeSpeaking,
  stopVoiceAll,
  toggleSpeakOutcome,
  voiceNotice,
  voiceStatus,
} from "../agent/voice";
import {
  formatHotkeySymbol,
  getControlProvider,
  hasCredentialsAuth,
  isVoiceInteractionMode,
  setInteractionMode,
  settings,
  type InteractionMode,
} from "../llm/providers";
import type { PermissionItem } from "../native";
import type { AgentSettingsTab } from "./AgentSettingsView";
import type { AppSettingsTab } from "./AppSettingsView";
import {
  DownloadProgressBar,
  footerBarStyle,
  HairlineProgress,
  Keycap,
  SectionTitle,
  settingsCardStyle,
  StatusDot,
  SvgIcon,
  UIButton,
  VerticalDivider,
} from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";
import {
  HOME_TRAJECTORY_LIMIT,
  TrajectoryDetailView,
  TrajectoryListSection,
} from "./TrajectoryViews";

export interface MainViewProps {
  permissions: () => PermissionItem[];
  shortcutLabel: () => string;
  onOpenTrajectories: () => void;
  onOpenPermissions: () => void;
  onOpenAgentSettings: (tab?: AgentSettingsTab) => void;
  onOpenAppSettings: (tab?: AppSettingsTab) => void;
}

export interface HeaderStatusInput {
  realtimeLiveConnecting: boolean;
  realtimeLiveActive: boolean;
  realtimeLiveStatus: string;
  realtimeLiveMuted: boolean;
  realtimeSessionMode?: "idle" | "live" | "ptt";
  realtimePttHolding?: boolean;
  realtimePttStandby?: boolean;
  pttPressed: boolean;
  pttHotkeyLabel: string;
  agentStatus: "idle" | "running" | "paused" | "error";
  agentStatusText: string;
  voiceNotice: { ok: boolean; text: string } | null;
  recentMemoryHint: string | null;
  lastSkillLoadedHint: string | null;
  hasCurrentSession: boolean;
}

export interface ResolvedHeaderStatus {
  primary: string;
  detail: string;
  dotTone: "none" | "emerald" | "amber" | "rose" | "primary";
  pulse: boolean;
  detailTone: "default" | "amber" | "rose";
  showShortcuts: boolean;
}

export function resolveMainHeaderStatus(input: HeaderStatusInput): ResolvedHeaderStatus {
  const modeTitle = input.realtimeSessionMode === "ptt" ? "按住对话" : "实时对话";
  if (input.realtimePttHolding) {
    return {
      primary: "聆听中…",
      detail: input.pttPressed ? `松开 ${formatHotkeySymbol(input.pttHotkeyLabel)} 发送` : "",
      dotTone: "emerald",
      pulse: true,
      detailTone: "default",
      showShortcuts: false,
    };
  }
  if (input.realtimeLiveConnecting) {
    return {
      primary: modeTitle,
      detail: "连接中…",
      dotTone: "amber",
      pulse: true,
      detailTone: "default",
      showShortcuts: false,
    };
  }
  if (input.realtimeLiveActive && !(input.realtimeSessionMode === "ptt" && input.realtimePttStandby)) {
    const liveText =
      input.realtimeLiveStatus.trim() || (input.realtimeLiveMuted ? "已静音" : "对话中");
    const muted = input.realtimeLiveMuted || liveText === "已静音";
    const paused = !muted && liveText.startsWith("已暂停");
    if (paused) {
      return {
        primary: "已暂停",
        detail: liveText,
        dotTone: "amber",
        pulse: false,
        detailTone: "amber",
        showShortcuts: false,
      };
    }
    const busyThinking =
      !muted && liveText !== "对话中" && liveText !== "聆听中…" && liveText !== "说话中…";
    return {
      primary: modeTitle,
      detail: liveText,
      dotTone: muted || busyThinking ? "amber" : "emerald",
      pulse: !muted,
      detailTone: muted ? "amber" : "default",
      showShortcuts: false,
    };
  }
  if (input.agentStatus === "running") {
    const txt = input.agentStatusText.trim();
    return {
      primary: "执行中",
      detail: txt && txt !== "执行中" && txt !== "执行中…" ? txt : "",
      dotTone: "primary",
      pulse: true,
      detailTone: "default",
      showShortcuts: false,
    };
  }
  if (input.agentStatus === "paused") {
    const txt = input.agentStatusText.trim();
    return {
      primary: "已暂停",
      detail: txt && txt !== "已暂停" ? txt : "",
      dotTone: "amber",
      pulse: false,
      detailTone: "amber",
      showShortcuts: false,
    };
  }
  if (input.agentStatus === "error") {
    return {
      primary: "未能完成",
      detail: input.voiceNotice?.text?.trim() ?? "",
      dotTone: "rose",
      pulse: false,
      detailTone: "rose",
      showShortcuts: false,
    };
  }
  const idleDetail =
    input.voiceNotice?.text?.trim() ||
    input.recentMemoryHint?.trim() ||
    (input.hasCurrentSession ? input.lastSkillLoadedHint?.trim() || "" : "");
  return {
    primary: input.hasCurrentSession ? "任务详情" : "Halo",
    detail: idleDetail,
    dotTone: "none",
    pulse: false,
    detailTone: input.voiceNotice && !input.voiceNotice.ok ? "amber" : "default",
    showShortcuts: idleDetail.length === 0,
  };
}

export function MainView(props: MainViewProps) {
  const controlSlot = () => getControlProvider();
  const hasControlKey = () => hasCredentialsAuth(controlSlot().preset, controlSlot().creds);
  const hasKey = () => hasControlKey();
  const footerModelSummary = () => {
    const modelName = controlSlot().model || controlSlot().preset.shortName;
    if (!isVoiceInteractionMode()) {
      return `${modelName} · 执行模式`;
    }
    const voicePart = isLocalVoiceReady()
      ? getVoiceDialectProfile(settings().localTtsVoice).label
      : "未下载语音包";
    return `${modelName} · 语音 · ${voicePart}`;
  };
  const switchInteractionMode = (nextMode: InteractionMode) => {
    if (settings().interactionMode === nextMode) return;
    setInteractionMode(nextMode);
    if (nextMode === "execution") {
      stopVoiceAll();
      voiceNotice.set(null);
    } else if (!isLocalVoiceReady()) {
      voiceNotice.set({
        ok: false,
        text: "语音模式需下载离线语音包，可前往软件设置下载",
      });
    } else {
      voiceNotice.set(null);
    }
    playSfx("confirm");
  };
  const currentSession = () => activeAgent();

  const corePerms = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => corePerms().length || 4;
  const coreGranted = () => corePerms().filter((p) => p.status === "granted").length;
  const permsLoaded = () => corePerms().length > 0;
  const allCoreOk = () => !permsLoaded() || coreGranted() === corePerms().length;
  const voiceReadiness = () => getVoiceReadinessSummary();
  const bothVoiceHotkeysDisabled = () => !settings().liveToggleEnabled && !settings().pttEnabled;
  const setupStepPermsDone = () => allCoreOk();
  const setupStepKeyDone = () => hasKey();
  const setupStepVoiceDone = () => voiceReadiness().ready;
  const setupCompletedCount = () =>
    (setupStepPermsDone() ? 1 : 0) +
    (setupStepKeyDone() ? 1 : 0) +
    (setupStepVoiceDone() ? 1 : 0);
  const needsOnboarding = () => setupCompletedCount() < 3;
  const nextOnboardingStep = (): "perms" | "key" | "voice" | null => {
    if (!setupStepPermsDone()) return "perms";
    if (!setupStepKeyDone()) return "key";
    if (!setupStepVoiceDone()) return "voice";
    return null;
  };

  const executionFeatureTags = (): string[] => {
    const items = liveTimeline();
    const tags: string[] = [];
    const add = (label: string) => {
      if (!tags.includes(label)) tags.push(label);
    };
    for (const item of items) {
      const t = item.title;
      if (item.kind === "assistant" && t.trim()) add("文字");
      if (item.kind === "tool") {
        if (/(?:circle|圈|标注)/.test(t)) add("画圈");
        if (/(?:line|underline|arrow|highlight|box|划线|画线|下划线|箭头|高亮)/.test(t)) add("画线");
        if (/(?:勾勒|笔触|轻笔|重笔)/.test(t)) add("4D 笔触");
        if (/(?:写字)/.test(t)) add("屏幕文字");
      }
    }
    return tags.slice(0, 4);
  };

  const submitVoicePrompt = (text: string) => {
    const val = text.trim();
    if (!val) return;
    voiceNotice.set(null);
    if (realtimeLiveActive() && injectRealtimeTextTurn(val)) {
      return;
    }
    if (agentStatus() === "running" || agentStatus() === "paused") {
      steerTask(val);
      return;
    }
    void startTask(val, { forceNewTask: true });
  };

  const headerStatus = () => {
    const resolved = resolveMainHeaderStatus({
      realtimeLiveConnecting: realtimeLiveConnecting(),
      realtimeLiveActive: realtimeLiveActive(),
      realtimeLiveStatus: realtimeLiveStatus(),
      realtimeLiveMuted: realtimeLiveMuted(),
      realtimeSessionMode: realtimeSessionMode(),
      realtimePttHolding: realtimePttHolding(),
      realtimePttStandby: realtimePttStandby(),
      pttPressed: pttPressed(),
      pttHotkeyLabel: settings().pttHotkey.label,
      agentStatus: agentStatus(),
      agentStatusText: agentStatusText(),
      voiceNotice: voiceNotice(),
      recentMemoryHint: recentMemoryHint(),
      lastSkillLoadedHint: lastSkillLoadedHint(),
      hasCurrentSession: currentSession() !== null,
    });
    const dotColor =
      resolved.dotTone === "none"
        ? null
        : resolved.dotTone === "emerald"
          ? theme().emerald
          : resolved.dotTone === "amber"
            ? theme().amber
            : resolved.dotTone === "rose"
              ? theme().rose
              : theme().textPrimary;
    return { ...resolved, dotColor };
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      {/* Top Stage */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          height: THEME.headerHeight + 4,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 16,
          gap: 8,
          borderBottomWidth: 1,
          borderColor: theme().divider,
        }}
      >
        <If when={currentSession() !== null}>
          <Button
            onPress={() => {
              playSfx("back");
              backToAgentsHome();
            }}
            style={{
              height: THEME.controlHeight,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 3,
              paddingHorizontal: 8,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              flexShrink: 0,
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <SvgIcon src={chevronLeftIcon} size={13} color={theme().textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>返回</Text>
          </Button>
        </If>

        <If when={currentSession() === null}>
          <SvgIcon src={pointerIcon} size={17} color={theme().textPrimary} />
        </If>

        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          }}
        >
          <If when={Boolean(headerStatus().dotColor)}>
            <StatusDot
              color={headerStatus().dotColor ?? theme().emerald}
              size={3.5}
              pulse={headerStatus().pulse}
            />
          </If>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: headerStatus().primary === "Halo" ? 14 : 13,
              fontWeight: "600",
              numberOfLines: 1,
              flexShrink: 0,
              color: theme().textPrimary,
            }}
          >
            {headerStatus().primary}
          </Text>
          <If when={Boolean(headerStatus().detail)}>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11.5,
                color: theme().textFaint,
                flexShrink: 0,
              }}
            >
              ·
            </Text>
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                minWidth: 0,
                fontSize: 11.5,
                numberOfLines: 1,
                color:
                  headerStatus().detailTone === "rose"
                    ? theme().rose
                    : headerStatus().detailTone === "amber"
                      ? theme().amber
                      : theme().textMuted,
              }}
            >
              {headerStatus().detail}
            </Text>
          </If>
        </View>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            padding: 2,
            borderRadius: 999,
            borderCurve: "continuous",
            backgroundColor: theme().bgSubtleSurface,
            borderWidth: 0.5,
            borderColor: theme().divider,
            flexShrink: 0,
            gap: 2,
          }}
        >
          <Button
            onPress={() => switchInteractionMode("execution")}
            style={{
              height: 22,
              paddingHorizontal: 8,
              borderRadius: 999,
              borderCurve: "continuous",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: !isVoiceInteractionMode() ? theme().bgPillActive : "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{
              backgroundColor: !isVoiceInteractionMode()
                ? theme().bgPillActive
                : theme().bgRowHover,
            }}
          >
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                fontWeight: !isVoiceInteractionMode() ? "600" : "400",
                color: !isVoiceInteractionMode() ? theme().textPrimary : theme().textMuted,
              }}
            >
              执行
            </Text>
          </Button>
          <Button
            onPress={() => switchInteractionMode("voice")}
            style={{
              height: 22,
              paddingHorizontal: 8,
              borderRadius: 999,
              borderCurve: "continuous",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: isVoiceInteractionMode() ? theme().bgPillActive : "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{
              backgroundColor: isVoiceInteractionMode()
                ? theme().bgPillActive
                : theme().bgRowHover,
            }}
          >
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                fontWeight: isVoiceInteractionMode() ? "600" : "400",
                color: isVoiceInteractionMode() ? theme().textPrimary : theme().textMuted,
              }}
            >
              语音
            </Text>
          </Button>
        </View>

        <If when={agentStatus() === "running"}>
          <UIButton label="停止" variant="danger" size="md" onPress={stopTask} />
        </If>

        <If
          when={
            agentStatus() !== "running" &&
            (realtimeLiveConnecting() ||
              (realtimeLiveActive() && !(realtimeSessionMode() === "ptt" && realtimePttStandby())))
          }
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <If when={realtimeLiveActive() && realtimeActionRunning()}>
              <UIButton
                label="停操作"
                variant="danger"
                size="md"
                onPress={() => stopRealtimeActionOnly()}
              />
            </If>
            <If when={realtimeLiveActive() && realtimeSessionMode() === "live"}>
              <UIButton
                label={realtimeLiveMuted() ? "取消静音" : "静音"}
                variant={realtimeLiveMuted() ? "danger" : "secondary"}
                size="md"
                onPress={() => {
                  toggleRealtimeMute();
                  playSfx("confirm");
                }}
              />
            </If>
            <UIButton
              label={realtimeLiveConnecting() ? "取消" : "结束"}
              variant={realtimeLiveActive() ? "danger" : "secondary"}
              size="md"
              onPress={() => void stopRealtimeLiveCall()}
            />
          </View>
        </If>

        <If when={headerStatus().showShortcuts}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 0 }}>
            <If when={settings().pttEnabled}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                  按住说话
                </Text>
                <Keycap label={settings().pttHotkey.label} />
              </View>
            </If>

            <If when={settings().pttEnabled && settings().liveToggleEnabled}>
              <VerticalDivider height={11} />
            </If>

            <If when={settings().liveToggleEnabled}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                  实时对话
                </Text>
                <Keycap label={settings().liveToggleHotkey.label} />
              </View>
            </If>
          </View>
        </If>
      </View>

      {/* Main Content */}
      <Scroll style={{ flex: 1 }}>
        <If when={currentSession() === null}>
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
                    说「没事了 / 拜拜」自动结束对话 · 遇到问题可直接跟 Halo 说「提交反馈」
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
            <If when={needsOnboarding()}>
              <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 4 }}>
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingTop: 11,
                      paddingBottom: 9,
                      gap: 7,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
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
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 12,
                          fontWeight: "600",
                          color: theme().textPrimary,
                        }}
                      >
                        开始前准备
                      </Text>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          fontVariant: ["tabular-nums"],
                          color: theme().textMuted,
                        }}
                      >
                        {`${setupCompletedCount()}/3`}
                      </Text>
                    </View>
                    <HairlineProgress
                      total={3}
                      filled={setupCompletedCount()}
                      color={theme().emerald}
                    />
                  </View>

                  {/* Step 1: System Permissions */}
                  <View
                    style={{
                      minHeight: 42,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 7,
                      gap: 10,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                      <StatusDot
                        color={setupStepPermsDone() ? theme().emerald : theme().amber}
                        size={3.5}
                      />
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 12,
                            color: setupStepPermsDone() ? theme().textMuted : theme().textPrimary,
                            numberOfLines: 1,
                          }}
                        >
                          {setupStepPermsDone()
                            ? "系统权限已开启"
                            : `开启系统权限（还差 ${coreTotal() - coreGranted()} 项）`}
                        </Text>
                      </View>
                    </View>
                    <If when={!setupStepPermsDone()}>
                      <UIButton
                        label="去开启"
                        variant={nextOnboardingStep() === "perms" ? "primary" : "secondary"}
                        size="sm"
                        onPress={() => {
                          playSfx("confirm");
                          props.onOpenPermissions();
                        }}
                      />
                    </If>
                    <If when={setupStepPermsDone()}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().emerald }}>
                        已就绪
                      </Text>
                    </If>
                  </View>

                  {/* Step 2: Model API Key */}
                  <View
                    style={{
                      minHeight: 42,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 7,
                      gap: 10,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                      <StatusDot
                        color={setupStepKeyDone() ? theme().emerald : theme().amber}
                        size={3.5}
                      />
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 12,
                            color: setupStepKeyDone() ? theme().textMuted : theme().textPrimary,
                            numberOfLines: 1,
                          }}
                        >
                          {setupStepKeyDone()
                            ? `已配置主力模型 · ${controlSlot().preset.shortName}`
                            : "配置主力模型密钥"}
                        </Text>
                      </View>
                    </View>
                    <If when={!setupStepKeyDone()}>
                      <UIButton
                        label="去设置"
                        variant={nextOnboardingStep() === "key" ? "primary" : "secondary"}
                        size="sm"
                        onPress={() => {
                          playSfx("confirm");
                          props.onOpenAgentSettings("model");
                        }}
                      />
                    </If>
                    <If when={setupStepKeyDone()}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().emerald }}>
                        已就绪
                      </Text>
                    </If>
                  </View>

                  {/* Step 3: Offline Voice Packs */}
                  <View
                    style={{
                      minHeight: 42,
                      paddingHorizontal: 14,
                      paddingVertical: 7,
                      justifyContent: "center",
                      gap: 6,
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
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                        <StatusDot
                          color={
                            setupStepVoiceDone()
                              ? theme().emerald
                              : voiceReadiness().hasError
                                ? theme().rose
                                : theme().amber
                          }
                          size={3.5}
                          pulse={voiceReadiness().downloading}
                        />
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 12,
                            color: setupStepVoiceDone()
                              ? theme().textMuted
                              : voiceReadiness().hasError
                                ? theme().rose
                                : theme().textPrimary,
                            numberOfLines: 1,
                          }}
                        >
                          {setupStepVoiceDone()
                            ? "离线语音包已就绪"
                            : voiceReadiness().headline}
                        </Text>
                      </View>
                      <If when={!setupStepVoiceDone()}>
                        <UIButton
                          label={voiceReadiness().actionLabel}
                          variant={
                            nextOnboardingStep() === "voice" && !voiceReadiness().downloading
                              ? "primary"
                              : "secondary"
                          }
                          size="sm"
                          onPress={() => {
                            playSfx("confirm");
                            props.onOpenAppSettings("audio");
                          }}
                        />
                      </If>
                      <If when={setupStepVoiceDone()}>
                        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().emerald }}>
                          已就绪
                        </Text>
                      </If>
                    </View>
                    <If when={voiceReadiness().downloading}>
                      <DownloadProgressBar
                        progress={voiceReadiness().progress}
                        indeterminate={voiceReadiness().indeterminate}
                        compact
                      />
                    </If>
                  </View>
                </View>
              </View>
            </If>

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
        </If>

        <If when={currentSession() !== null}>
          <TrajectoryDetailView />
        </If>
      </Scroll>

      {/* Auto-Update Strip */}
      <If
        when={
          updateState().status === "available" ||
          updateState().status === "downloading" ||
          updateState().status === "ready" ||
          updateState().status === "installing"
        }
      >
        <View
          style={{
            minHeight: 38,
            paddingHorizontal: 16,
            paddingVertical: updateState().status === "downloading" ? 7 : 0,
            backgroundColor: theme().bgSubtleSurface,
            borderTopWidth: 1,
            borderColor: theme().divider,
            justifyContent: "center",
            gap: 6,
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
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
              <StatusDot
                color={
                  updateState().status === "ready"
                    ? theme().emerald
                    : updateState().status === "downloading" || updateState().status === "installing"
                      ? theme().amber
                      : theme().emerald
                }
                size={3.5}
                pulse={
                  updateState().status === "downloading" || updateState().status === "installing"
                }
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  flex: 1,
                  fontSize: 11,
                  numberOfLines: 1,
                  color: theme().textSecondary,
                }}
              >
                {updateState().message}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <If when={updateState().status === "available"}>
                <UIButton
                  label="查看详情"
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    playSfx("confirm");
                    openUpdatePrompt();
                  }}
                />
                <UIButton
                  label={updateState().canInstall ? "立即更新" : "前往下载"}
                  variant="primary"
                  size="sm"
                  onPress={() => {
                    playSfx("confirm");
                    if (updateState().canInstall) {
                      void downloadAndPrepareUpdate({
                        restartImmediately: false,
                        openPromptWhenReady: true,
                        silent: false,
                      });
                    } else {
                      void openManualDownloadPage();
                    }
                  }}
                />
              </If>
              <If when={updateState().status === "downloading"}>
                <UIButton
                  label="查看进度"
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    playSfx("confirm");
                    openUpdatePrompt();
                  }}
                />
              </If>
              <If when={updateState().status === "ready"}>
                <UIButton
                  label="更新详情"
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    playSfx("confirm");
                    openUpdatePrompt();
                  }}
                />
                <UIButton
                  label="重启生效"
                  variant="primary"
                  size="sm"
                  onPress={() => {
                    playSfx("confirm");
                    void applyPreparedUpdateNow();
                  }}
                />
              </If>
            </View>
          </View>
          <If when={updateState().status === "downloading"}>
            <DownloadProgressBar
              progress={updateState().progress}
              indeterminate={updateState().progress <= 0}
              compact
            />
          </If>
        </View>
      </If>

      {/* Active run / pause / error strip */}
      <If when={agentStatus() === "running" || agentStatus() === "paused" || agentStatus() === "error"}>
        <View
          style={{
            height: 40,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            borderTopWidth: 1,
            borderColor: theme().divider,
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
            <StatusDot
              color={
                agentStatus() === "error"
                  ? theme().rose
                  : agentStatus() === "paused"
                    ? theme().amber
                    : theme().textPrimary
              }
              size={3.5}
              pulse={agentStatus() !== "error"}
            />
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 11.5,
                numberOfLines: 1,
                color: agentStatus() === "error" ? theme().rose : theme().textSecondary,
              }}
            >
              {agentStatusText()}
            </Text>
          </View>

          <View style={{ flexDirection: "row", gap: 6 }}>
            <If when={agentStatus() === "paused"}>
              <UIButton
                label="继续"
                variant="primary"
                size="sm"
                onPress={() => void resumeTask()}
              />
            </If>
            <If when={agentStatus() === "error"}>
              <UIButton
                label="重试"
                variant="primary"
                size="sm"
                onPress={() => void retryLastTask()}
              />
            </If>
            <If when={agentStatus() !== "error"}>
              <UIButton label="停止" variant="danger" size="sm" onPress={stopTask} />
            </If>
          </View>
        </View>
      </If>

      {/* Bottom Footer */}
      <View style={footerBarStyle()}>
        <Button
          onPress={() => {
            playSfx("confirm");
            if (!hasKey()) {
              props.onOpenAgentSettings("model");
            } else if (!isLocalVoiceReady()) {
              props.onOpenAppSettings("audio");
            } else {
              props.onOpenAgentSettings("model");
            }
          }}
          style={{
            height: THEME.controlHeight,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 6,
            marginLeft: -4,
            borderRadius: THEME.radiusControl,
            borderCurve: "continuous",
            backgroundColor: "transparent",
            flex: 1,
            minWidth: 0,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: theme().bgRowHover }}
        >
          <StatusDot
            color={
              hasKey() && (!isVoiceInteractionMode() || isLocalVoiceReady())
                ? theme().emerald
                : theme().amber
            }
            size={3.5}
            pulse={agentStatus() === "running" || voiceReadiness().downloading}
          />
          <Text
            style={{
              ...TEXT_BASE,
              flex: 1,
              fontSize: 11,
              numberOfLines: 1,
              color: theme().textMuted,
            }}
          >
            {footerModelSummary()}
          </Text>
        </Button>

        <View desktop={{ windowDrag: true }} style={{ width: 6, height: 22 }} />

        <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
          <UIButton
            label="轨迹"
            icon={clockIcon}
            variant="ghost"
            size="md"
            onPress={props.onOpenTrajectories}
          />
          <VerticalDivider />
          <UIButton
            label="Agent"
            icon={sparkIcon}
            iconColor={() => (hasKey() ? theme().iconViolet : theme().amber)}
            variant="ghost"
            size="md"
            tone={() => (hasKey() ? "default" : "amber")}
            onPress={() => props.onOpenAgentSettings("model")}
          />
          <VerticalDivider />
          <UIButton
            label={`权限 ${coreGranted()}/${coreTotal()}`}
            icon={shieldIcon}
            iconColor={() =>
              allCoreOk() || corePerms().length === 0 ? theme().emerald : theme().amber
            }
            variant="ghost"
            size="md"
            tone={() => (allCoreOk() || corePerms().length === 0 ? "default" : "amber")}
            onPress={props.onOpenPermissions}
          />
          <VerticalDivider />
          <UIButton
            label="软件设置"
            icon={slidersIcon}
            iconColor={() => (isLocalVoiceReady() ? theme().textSecondary : theme().amber)}
            variant="ghost"
            size="md"
            tone={() => (isLocalVoiceReady() ? "default" : "amber")}
            onPress={() => props.onOpenAppSettings(isLocalVoiceReady() ? "controls" : "audio")}
          />
        </View>
      </View>
    </View>
  );
}
