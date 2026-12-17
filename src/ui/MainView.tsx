import { Scroll, Text, View, type ImageAsset } from "nsh";
import { Button } from "nsh/base";
import activityIcon from "../../assets/icons/activity.svg";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import cpuIcon from "../../assets/icons/cpu.svg";
import eyeIcon from "../../assets/icons/eye.svg";
import folderIcon from "../../assets/icons/folder.svg";
import micIcon from "../../assets/icons/mic.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import slidersIcon from "../../assets/icons/sliders.svg";
import sparkIcon from "../../assets/icons/spark.svg";
import stopIcon from "../../assets/icons/stop.svg";
import pointerIcon from "../../assets/tray.svg";
import {
  agentStatus,
  agentStatusText,
  backToAgentsHome,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLiveStatus,
  realtimeLiveTranscript,
  resumeTask,
  retryLastTask,
  startTask,
  steerTask,
  stopTask,
  toggleRealtimeLiveCall,
  toggleRealtimeMute,
} from "../agent/runner";
import { pttPressed } from "../agent/ptt";
import { buildCompanionGreeting, recentMemoryHint } from "../agent/memory";
import { activeAgent, agents } from "../agent/sessions";
import { playSfx } from "../agent/sfx";
import { lastSkillLoadedHint } from "../agent/skills";
import {
  applyPreparedUpdateNow,
  downloadAndPrepareUpdate,
  updateState,
} from "../agent/updater";
import {
  toggleVoiceprintEnrollment,
  voiceNotice,
  voiceRecording,
  voiceTranscribing,
  voiceprintCountdown,
  voiceprintEnrolling,
  voiceprintStatus,
} from "../agent/voice";
import { getActiveProvider, settings } from "../llm/providers";
import type { PermissionItem } from "../native";
import type { AgentSettingsTab } from "./AgentSettingsView";
import type { AppSettingsTab } from "./AppSettingsView";
import { SectionTitle, StatusDot, SvgIcon, VerticalDivider } from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";
import { TrajectoryDetailView, TrajectoryListSection } from "./TrajectoryViews";

export interface MainViewProps {
  permissions: () => PermissionItem[];
  shortcutLabel: () => string;
  onOpenPermissions: () => void;
  onOpenAgentSettings: (tab?: AgentSettingsTab) => void;
  onOpenAppSettings: (tab?: AppSettingsTab) => void;
}

const QUICK_PROMPTS: { label: string; hint: string; icon: ImageAsset }[] = [
  { label: "查看当前系统资源占用与最耗电应用", hint: "系统", icon: activityIcon },
  { label: "总结我当前屏幕上打开的内容", hint: "视觉", icon: eyeIcon },
  { label: "整理桌面上的截屏与临时文件", hint: "自动化", icon: folderIcon },
];

export function MainView(props: MainViewProps) {
  const active = () => getActiveProvider();
  const hasKey = () =>
    Boolean(active().creds.apiKey.trim()) || active().preset.id === "custom";
  const supportsRealtime = () => Boolean(active().preset.realtimeProtocol);
  const controlModelName = () =>
    (active().creds.model || active().preset.defaultModel || "").trim();
  const realtimeModelName = () =>
    (active().creds.realtimeModel || active().preset.defaultRealtimeModel || "").trim();
  const currentSession = () => activeAgent();

  const corePerms = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => corePerms().length || 4;
  const coreGranted = () => corePerms().filter((p) => p.status === "granted").length;
  const allCoreOk = () => corePerms().length > 0 && coreGranted() === corePerms().length;

  const submitVoicePrompt = (text: string) => {
    const val = text.trim();
    if (!val) return;
    voiceNotice.set(null);
    if (agentStatus() === "running" || agentStatus() === "paused") {
      steerTask(val);
      return;
    }
    void startTask(val);
  };

  const voiceHeadline = () => {
    if (voiceprintEnrolling()) {
      const sec = voiceprintCountdown();
      return sec > 0 ? `声纹录入中（${sec}s）` : "声纹录入中…";
    }
    if (realtimeLiveConnecting()) return "连接中…";
    if (realtimeLiveActive()) return "实时对话中";
    if (voiceRecording()) return "聆听中…";
    if (voiceTranscribing()) return "语音识别中…";
    if (agentStatus() === "running") return "执行中…";
    if (agentStatus() === "paused") return "已暂停";
    if (agentStatus() === "error") return "执行中断";
    if (currentSession()) return "继续对话";
    return buildCompanionGreeting().headline;
  };

  const voiceSubline = () => {
    if (voiceprintEnrolling()) {
      return "请朗读：「你好 Halo，记住我的声音」";
    }
    if (realtimeLiveActive()) {
      const tr = realtimeLiveTranscript().trim();
      if (tr) return `“${tr}”`;
      return realtimeLiveStatus();
    }
    if (voiceRecording()) {
      return pttPressed() ? `松开 ${settings().pttHotkey.label} 发送` : "";
    }
    if (voiceTranscribing()) return "正在理解你的指令";
    if (voiceNotice()?.text) return voiceNotice()!.text;
    if (agentStatus() === "running") return agentStatusText();
    if (recentMemoryHint()) return recentMemoryHint()!;
    if (lastSkillLoadedHint() && currentSession()) return lastSkillLoadedHint()!;
    if (!currentSession()) return buildCompanionGreeting().subline;
    return "";
  };

  const headlineColor = () => {
    if (voiceTranscribing() || realtimeLiveConnecting()) return theme().amber;
    if (voiceRecording() || realtimeLiveActive() || voiceprintEnrolling()) return theme().emerald;
    if (agentStatus() === "error") return theme().rose;
    return theme().textPrimary;
  };

  const statusColor = () => {
    if (voiceTranscribing() || realtimeLiveConnecting()) return theme().amber;
    if (voiceRecording() || realtimeLiveActive() || voiceprintEnrolling()) return theme().emerald;
    const st = agentStatus();
    if (st === "running") return theme().textPrimary;
    if (st === "paused") return theme().amber;
    if (st === "error") return theme().rose;
    return theme().emerald;
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      {/* Voice-First Top Stage (pure pointer emblem, zero box background, calm status colors) */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 16,
          paddingVertical: 14,
          gap: 11,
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
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              paddingHorizontal: 7,
              paddingVertical: 5,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <SvgIcon src={chevronLeftIcon} size={13} color={theme().textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>列表</Text>
          </Button>
        </If>

        <If when={currentSession() === null}>
          <View style={{ paddingLeft: 2 }}>
            <SvgIcon
              src={pointerIcon}
              size={18}
              color={
                voiceTranscribing() || realtimeLiveConnecting()
                  ? theme().amber
                  : voiceRecording() || realtimeLiveActive() || voiceprintEnrolling()
                    ? theme().emerald
                    : theme().textPrimary
              }
            />
          </View>
        </If>

        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <StatusDot
              color={statusColor()}
              size={5}
              pulse={
                voiceprintEnrolling() ||
                voiceRecording() ||
                voiceTranscribing() ||
                realtimeLiveActive() ||
                realtimeLiveConnecting() ||
                agentStatus() === "running"
              }
            />
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 13.5,
                fontWeight: "600",
                numberOfLines: 1,
                color: headlineColor(),
              }}
            >
              {voiceHeadline()}
            </Text>
          </View>
          <If when={Boolean(voiceSubline())}>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                numberOfLines: 1,
                color:
                  voiceTranscribing() || realtimeLiveConnecting()
                    ? theme().amber
                    : voiceNotice() && !voiceNotice()?.ok
                      ? theme().amber
                      : theme().textMuted,
              }}
            >
              {voiceSubline()}
            </Text>
          </If>
        </View>

        {/* Right Status Action (active states only) or Two Minimalist Shortcut Hints (idle) */}
        <If when={voiceprintEnrolling()}>
          <Button
            onPress={() => void toggleVoiceprintEnrollment()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 11,
              paddingVertical: 6,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: theme().bgPillActive,
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <StatusDot color={theme().emerald} size={5} pulse />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "500", color: theme().textPrimary }}>
              完成
            </Text>
          </Button>
        </If>

        <If when={!voiceprintEnrolling() && agentStatus() === "running"}>
          <Button
            onPress={stopTask}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 11,
              paddingVertical: 6,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: theme().roseBg,
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().roseBgHover }}
          >
            <SvgIcon src={stopIcon} size={11} color={theme().rose} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "500", color: theme().rose }}>
              停止
            </Text>
          </Button>
        </If>

        <If
          when={
            !voiceprintEnrolling() &&
            agentStatus() !== "running" &&
            (realtimeLiveActive() || realtimeLiveConnecting())
          }
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <If when={realtimeLiveActive()}>
              <Button
                onPress={() => {
                  toggleRealtimeMute();
                  playSfx("confirm");
                }}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: realtimeLiveMuted() ? theme().roseBg : theme().bgPillSubtle,
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{
                  backgroundColor: realtimeLiveMuted() ? theme().roseBgHover : theme().bgPillActive,
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11,
                    fontWeight: "500",
                    color: realtimeLiveMuted() ? theme().rose : theme().textSecondary,
                  }}
                >
                  {realtimeLiveMuted() ? "取消静音" : "静音"}
                </Text>
              </Button>
            </If>

            <Button
              onPress={() => void toggleRealtimeLiveCall()}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: THEME.radiusControl,
                borderCurve: "continuous",
                backgroundColor: realtimeLiveActive() ? theme().roseBg : theme().bgPillSubtle,
                ...TRANSITION_FAST,
              }}
              hoverStyle={{
                backgroundColor: realtimeLiveActive() ? theme().roseBgHover : theme().bgPillActive,
              }}
            >
              <StatusDot
                color={realtimeLiveActive() ? theme().rose : theme().amber}
                size={5}
                pulse
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11,
                  fontWeight: "500",
                  color: realtimeLiveActive() ? theme().rose : theme().amber,
                }}
              >
                {realtimeLiveConnecting() ? "连接中…" : "结束"}
              </Text>
            </Button>
          </View>
        </If>

        <If
          when={
            !voiceprintEnrolling() &&
            agentStatus() !== "running" &&
            !realtimeLiveActive() &&
            !realtimeLiveConnecting()
          }
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <If when={settings().pttEnabled}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                  按住说话
                </Text>
                <View
                  style={{
                    paddingHorizontal: 6,
                    paddingVertical: 2.5,
                    borderRadius: 5,
                    borderCurve: "continuous",
                    backgroundColor: theme().bgSubtleSurface,
                    borderWidth: 0.5,
                    borderColor: theme().divider,
                  }}
                >
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 10.5,
                      fontWeight: "500",
                      color: theme().textSecondary,
                    }}
                  >
                    {settings().pttHotkey.label}
                  </Text>
                </View>
              </View>
            </If>

            <If when={settings().pttEnabled && settings().liveToggleEnabled && supportsRealtime()}>
              <VerticalDivider height={11} />
            </If>

            <If when={settings().liveToggleEnabled && supportsRealtime()}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                  实时对话
                </Text>
                <View
                  style={{
                    paddingHorizontal: 6,
                    paddingVertical: 2.5,
                    borderRadius: 5,
                    borderCurve: "continuous",
                    backgroundColor: theme().bgSubtleSurface,
                    borderWidth: 0.5,
                    borderColor: theme().divider,
                  }}
                >
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 10.5,
                      fontWeight: "500",
                      color: theme().textSecondary,
                    }}
                  >
                    {settings().liveToggleHotkey.label}
                  </Text>
                </View>
              </View>
            </If>
          </View>
        </If>
      </View>

      {/* Main full-bleed content area */}
      <Scroll style={{ flex: 1 }}>
        {/* Launcher Home: Persistent Agent Trajectories + Quick Prompts + Config */}
        <If when={currentSession() === null}>
          <View style={{ paddingBottom: 14 }}>
            <If when={agents().length > 0}>
              <TrajectoryListSection />
            </If>

            <SectionTitle
              text="快捷指令"
              right={
                settings().pttEnabled
                  ? `按住 ${settings().pttHotkey.label} 说话`
                  : props.shortcutLabel()
              }
            />

            <View style={{ paddingHorizontal: 10, gap: 3 }}>
              <Each of={QUICK_PROMPTS} key={(p) => p.label}>
                {(p) => (
                  <Button
                    onPress={() => submitVoicePrompt(p().label)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      borderRadius: THEME.radiusRow,
                      borderCurve: "continuous",
                      gap: 12,
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                      <SvgIcon src={p().icon} size={13.5} color={theme().textMuted} />
                      <Text
                        style={{
                          ...TEXT_BASE,
                          flex: 1,
                          fontSize: 12.5,
                          color: theme().textPrimary,
                        }}
                      >
                        {p().label}
                      </Text>
                    </View>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11,
                        color: theme().textMuted,
                      }}
                    >
                      {p().hint}
                    </Text>
                  </Button>
                )}
              </Each>
            </View>

            {/* Concise setup / permission reminders (only shown when action is needed) */}
            <If when={!hasKey() || (corePerms().length > 0 && !allCoreOk()) || (!voiceprintStatus().enrolled && !voiceprintEnrolling())}>
              <View
                style={{
                  marginTop: 10,
                  paddingTop: 8,
                  paddingHorizontal: 10,
                  gap: 3,
                  borderTopWidth: 1,
                  borderColor: theme().dividerSoft,
                }}
              >
                <If when={!voiceprintStatus().enrolled && !voiceprintEnrolling()}>
                  <Button
                    onPress={() => void toggleVoiceprintEnrollment()}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: THEME.radiusRow,
                      borderCurve: "continuous",
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <SvgIcon src={micIcon} size={13} color={theme().textSecondary} />
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                        录入声纹
                      </Text>
                    </View>
                    <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                      去录入
                    </Text>
                  </Button>
                </If>
                <If when={corePerms().length > 0 && !allCoreOk()}>
                  <Button
                    onPress={props.onOpenPermissions}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: THEME.radiusRow,
                      borderCurve: "continuous",
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <SvgIcon src={shieldIcon} size={13} color={theme().amber} />
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().amber }}>
                        {`请开启 Mac 权限（${coreGranted()}/${coreTotal()}）`}
                      </Text>
                    </View>
                    <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                      去开启
                    </Text>
                  </Button>
                </If>
                <If when={!hasKey()}>
                  <Button
                    onPress={() => props.onOpenAgentSettings("model")}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: THEME.radiusRow,
                      borderCurve: "continuous",
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <SvgIcon src={sparkIcon} size={13} color={theme().amber} />
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().amber }}>
                        尚未配置模型 API Key
                      </Text>
                    </View>
                    <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                      去设置
                    </Text>
                  </Button>
                </If>
              </View>
            </If>
          </View>
        </If>

        {/* Active Task Trajectory View (Hero + Telemetry -> Connected Timeline -> Voice Broadcast) */}
        <If when={currentSession() !== null}>
          <TrajectoryDetailView />
        </If>
      </Scroll>

      {/* Non-intrusive Auto-Update Strip (only visible when a new hot package or shell update is ready/available) */}
      <If
        when={
          updateState().status === "available" ||
          updateState().status === "downloading" ||
          updateState().status === "ready"
        }
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            paddingVertical: 7,
            backgroundColor: theme().bgSubtleSurface,
            borderTopWidth: 1,
            borderColor: theme().divider,
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
            <StatusDot
              color={theme().emerald}
              size={5}
              pulse={updateState().status === "downloading"}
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
          <If when={updateState().status === "available"}>
            <Button
              onPress={() => {
                playSfx("confirm");
                void downloadAndPrepareUpdate(true);
              }}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 3.5,
                borderRadius: THEME.radiusControl,
                borderCurve: "continuous",
                backgroundColor: theme().ctaBg,
              }}
            >
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, fontWeight: "600", color: theme().ctaText }}>
                立即更新
              </Text>
            </Button>
          </If>
          <If when={updateState().status === "ready"}>
            <Button
              onPress={() => {
                playSfx("confirm");
                void applyPreparedUpdateNow();
              }}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 3.5,
                borderRadius: THEME.radiusControl,
                borderCurve: "continuous",
                backgroundColor: theme().ctaBg,
              }}
            >
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, fontWeight: "600", color: theme().ctaText }}>
                重启生效
              </Text>
            </Button>
          </If>
        </View>
      </If>

      {/* Active run / pause / error inline strip */}
      <If when={agentStatus() === "running" || agentStatus() === "paused" || agentStatus() === "error"}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            paddingVertical: 8,
            borderTopWidth: 1,
            borderColor: theme().divider,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
            <StatusDot
              color={
                agentStatus() === "error"
                  ? theme().rose
                  : agentStatus() === "paused"
                    ? theme().amber
                    : theme().textPrimary
              }
              size={5}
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
              <Button
                onPress={() => void resumeTask()}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: theme().ctaBg,
                }}
              >
                <Text
                  style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "600", color: theme().ctaText }}
                >
                  继续
                </Text>
              </Button>
            </If>
            <If when={agentStatus() === "error"}>
              <Button
                onPress={() => void retryLastTask()}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: theme().ctaBg,
                }}
              >
                <Text
                  style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "600", color: theme().ctaText }}
                >
                  重试
                </Text>
              </Button>
            </If>
            <If when={agentStatus() !== "error"}>
              <Button
                onPress={stopTask}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: theme().roseBg,
                }}
              >
                <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: theme().rose }}>
                  停止
                </Text>
              </Button>
            </If>
          </View>
        </View>
      </If>

      {/* Raycast signature flush bottom Action Footer Bar */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 10,
          backgroundColor: theme().bgFooter,
          borderTopWidth: 1,
          borderColor: theme().divider,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingLeft: 6, flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <StatusDot
              color={statusColor()}
              size={5}
              pulse={agentStatus() === "running" || agentStatus() === "paused"}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 12,
                fontWeight: "600",
                color: theme().textPrimary,
              }}
            >
              Halo
            </Text>
          </View>

          <VerticalDivider />

          <Text
            style={{
              ...TEXT_BASE,
              flex: 1,
              fontSize: 11,
              numberOfLines: 1,
              color: theme().textMuted,
            }}
          >
            {supportsRealtime() && settings().hybridRealtimeControl
              ? `${realtimeModelName()} · ${controlModelName()}`
              : controlModelName()}
          </Text>
        </View>

        <View desktop={{ windowDrag: true }} style={{ width: 12, height: 22 }} />

        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
          <Button
            onPress={() => props.onOpenAgentSettings("model")}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4.5,
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <SvgIcon src={cpuIcon} size={11.5} color={theme().violet} />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11.5,
                color: theme().textSecondary,
              }}
            >
              Agent
            </Text>
          </Button>

          <VerticalDivider />

          <Button
            onPress={props.onOpenPermissions}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <SvgIcon
              src={shieldIcon}
              size={11.5}
              color={allCoreOk() ? theme().emerald : theme().amber}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11.5,
                fontVariant: ["tabular-nums"],
                color: allCoreOk() ? theme().textSecondary : theme().amber,
              }}
            >
              {`权限 ${coreGranted()}/${coreTotal()}`}
            </Text>
          </Button>

          <VerticalDivider />

          <Button
            onPress={() => props.onOpenAppSettings("controls")}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4.5,
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <SvgIcon src={slidersIcon} size={11.5} color={theme().accent} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>
              软件设置
            </Text>
          </Button>
        </View>
      </View>
    </View>
  );
}
