import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import slidersIcon from "../../assets/icons/sliders.svg";
import sparkIcon from "../../assets/icons/spark.svg";
import zapIcon from "../../assets/icons/zap.svg";
import pointerIcon from "../../assets/tray.svg";
import { recentMemoryHint } from "../agent/memory";
import { pttPressed } from "../agent/ptt";
import {
  agentStatus,
  agentStatusText,
  backToAgentsHome,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLiveStatus,
  resumeTask,
  retryLastTask,
  startTask,
  steerTask,
  stopTask,
  toggleRealtimeLiveCall,
  toggleRealtimeMute,
} from "../agent/runner";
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
  voiceprintEnrolling,
  voiceprintHeardSpeech,
  voiceprintStatus,
} from "../agent/voice";
import { formatHotkeySymbol, getActiveProvider, settings } from "../llm/providers";
import type { PermissionItem } from "../native";
import type { AgentSettingsTab } from "./AgentSettingsView";
import type { AppSettingsTab } from "./AppSettingsView";
import {
  footerBarStyle,
  Keycap,
  SectionTitle,
  StatusDot,
  SvgIcon,
  UIButton,
  VerticalDivider,
} from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";
import { TrajectoryDetailView, TrajectoryListSection } from "./TrajectoryViews";

export interface MainViewProps {
  permissions: () => PermissionItem[];
  shortcutLabel: () => string;
  onOpenPermissions: () => void;
  onOpenAgentSettings: (tab?: AgentSettingsTab) => void;
  onOpenAppSettings: (tab?: AppSettingsTab) => void;
}

const QUICK_PROMPTS: { label: string; hint: string }[] = [
  { label: "查看当前系统资源占用与最耗电应用", hint: "系统" },
  { label: "总结我当前屏幕上打开的内容", hint: "总结" },
  { label: "整理桌面上的截屏与临时文件", hint: "整理" },
];

export interface HeaderStatusInput {
  voiceprintEnrolling: boolean;
  voiceprintHeardSpeech: boolean;
  realtimeLiveConnecting: boolean;
  realtimeLiveActive: boolean;
  realtimeLiveStatus: string;
  realtimeLiveMuted: boolean;
  voiceRecording: boolean;
  pttPressed: boolean;
  pttHotkeyLabel: string;
  voiceTranscribing: boolean;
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
}

export function resolveMainHeaderStatus(input: HeaderStatusInput): ResolvedHeaderStatus {
  if (input.voiceprintEnrolling) {
    return {
      primary: "录入声纹",
      detail: input.voiceprintHeardSpeech
        ? "聆听中，说完自动结束"
        : "请说「你好 Halo，记住我的声音」",
      dotTone: "emerald",
      pulse: true,
      detailTone: "default",
    };
  }
  if (input.realtimeLiveConnecting) {
    return {
      primary: "实时对话",
      detail: "连接中…",
      dotTone: "amber",
      pulse: true,
      detailTone: "default",
    };
  }
  if (input.realtimeLiveActive) {
    const liveText =
      input.realtimeLiveStatus.trim() || (input.realtimeLiveMuted ? "已静音" : "聆听中…");
    const muted = input.realtimeLiveMuted || liveText === "已静音";
    const busyThinking = !muted && liveText !== "聆听中…" && liveText !== "说话中…";
    return {
      primary: "实时对话",
      detail: liveText,
      dotTone: muted || busyThinking ? "amber" : "emerald",
      pulse: !muted,
      detailTone: muted ? "amber" : "default",
    };
  }
  if (input.voiceRecording) {
    return {
      primary: "聆听中…",
      detail: input.pttPressed ? `松开 ${formatHotkeySymbol(input.pttHotkeyLabel)} 发送` : "",
      dotTone: "emerald",
      pulse: true,
      detailTone: "default",
    };
  }
  if (input.voiceTranscribing) {
    return {
      primary: "识别中…",
      detail: "正在理解你的指令",
      dotTone: "amber",
      pulse: true,
      detailTone: "default",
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
    };
  }
  if (input.agentStatus === "error") {
    return {
      primary: "未能完成",
      detail: input.voiceNotice?.text?.trim() ?? "",
      dotTone: "rose",
      pulse: false,
      detailTone: "rose",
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
  };
}

export function MainView(props: MainViewProps) {
  const active = () => getActiveProvider();
  const hasKey = () =>
    Boolean(active().creds.apiKey.trim()) || active().preset.id === "custom";
  const supportsRealtime = () => Boolean(active().preset.realtimeProtocol);
  const controlModelName = () =>
    (active().creds.model || active().preset.defaultModel || active().preset.shortName).trim();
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

  const headerStatus = () => {
    const resolved = resolveMainHeaderStatus({
      voiceprintEnrolling: voiceprintEnrolling(),
      voiceprintHeardSpeech: voiceprintHeardSpeech(),
      realtimeLiveConnecting: realtimeLiveConnecting(),
      realtimeLiveActive: realtimeLiveActive(),
      realtimeLiveStatus: realtimeLiveStatus(),
      realtimeLiveMuted: realtimeLiveMuted(),
      voiceRecording: voiceRecording(),
      pttPressed: pttPressed(),
      pttHotkeyLabel: settings().pttHotkey.label,
      voiceTranscribing: voiceTranscribing(),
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
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>列表</Text>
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
              size={5}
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

        <If when={voiceprintEnrolling()}>
          <UIButton
            label="完成"
            variant="secondary"
            size="md"
            tone={() => "emerald"}
            onPress={() => void toggleVoiceprintEnrollment()}
          />
        </If>

        <If when={!voiceprintEnrolling() && agentStatus() === "running"}>
          <UIButton label="停止" variant="danger" size="md" onPress={stopTask} />
        </If>

        <If
          when={
            !voiceprintEnrolling() &&
            agentStatus() !== "running" &&
            (realtimeLiveActive() || realtimeLiveConnecting())
          }
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <If when={realtimeLiveActive()}>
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
              onPress={() => void toggleRealtimeLiveCall()}
            />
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
                <Keycap label={settings().pttHotkey.label} />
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
            <If when={agents().length > 0}>
              <TrajectoryListSection />
            </If>

            <SectionTitle text="快捷指令" icon={zapIcon} />

            <View style={{ paddingHorizontal: 10, gap: 2 }}>
              <Each of={QUICK_PROMPTS} key={(p) => p.label}>
                {(p) => (
                  <Button
                    onPress={() => submitVoicePrompt(p().label)}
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

            <If
              when={
                !hasKey() ||
                (corePerms().length > 0 && !allCoreOk()) ||
                (!voiceprintStatus().enrolled && !voiceprintEnrolling())
              }
            >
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
                <If when={!voiceprintStatus().enrolled && !voiceprintEnrolling()}>
                  <Button
                    onPress={() => void toggleVoiceprintEnrollment()}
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
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                      录入声纹
                    </Text>
                    <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textFaint }}>
                      去录入
                    </Text>
                  </Button>
                </If>
                <If when={corePerms().length > 0 && !allCoreOk()}>
                  <Button
                    onPress={props.onOpenPermissions}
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
                      <StatusDot color={theme().amber} size={4.5} />
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                        {`还有 ${coreTotal() - coreGranted()} 项权限未开启`}
                      </Text>
                    </View>
                    <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textFaint }}>
                      去开启
                    </Text>
                  </Button>
                </If>
                <If when={!hasKey()}>
                  <Button
                    onPress={() => props.onOpenAgentSettings("model")}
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
                      <StatusDot color={theme().amber} size={4.5} />
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                        尚未配置模型密钥
                      </Text>
                    </View>
                    <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textFaint }}>
                      去设置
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
          updateState().status === "ready"
        }
      >
        <View
          style={{
            height: 38,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            backgroundColor: theme().bgSubtleSurface,
            borderTopWidth: 1,
            borderColor: theme().divider,
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
            <StatusDot
              color={theme().emerald}
              size={4.5}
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
            <UIButton
              label="立即更新"
              variant="primary"
              size="sm"
              onPress={() => {
                playSfx("confirm");
                void downloadAndPrepareUpdate(true);
              }}
            />
          </If>
          <If when={updateState().status === "ready"}>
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
              size={4.5}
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
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingLeft: 2,
            flex: 1,
            minWidth: 0,
          }}
        >
          <StatusDot
            color={hasKey() ? theme().emerald : theme().amber}
            size={5}
            pulse={agentStatus() === "running"}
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
            {controlModelName()}
          </Text>
        </View>

        <View desktop={{ windowDrag: true }} style={{ width: 10, height: 22 }} />

        <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
          <UIButton
            label="Agent"
            icon={sparkIcon}
            iconColor={() => theme().iconViolet}
            variant="ghost"
            size="md"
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
            variant="ghost"
            size="md"
            onPress={() => props.onOpenAppSettings("controls")}
          />
        </View>
      </View>
    </View>
  );
}
