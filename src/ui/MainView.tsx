import { Scroll, signal, Text, View, type ImageAsset } from "nsh";
import { Button, Input, TextView } from "nsh/base";
import activityIcon from "../../assets/icons/activity.svg";
import arrowUpIcon from "../../assets/icons/arrow-up.svg";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import eyeIcon from "../../assets/icons/eye.svg";
import folderIcon from "../../assets/icons/folder.svg";
import layersIcon from "../../assets/icons/layers.svg";
import micIcon from "../../assets/icons/mic.svg";
import refreshIcon from "../../assets/icons/refresh.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import slidersIcon from "../../assets/icons/sliders.svg";
import sparkIcon from "../../assets/icons/spark.svg";
import stopIcon from "../../assets/icons/stop.svg";
import terminalIcon from "../../assets/icons/terminal.svg";
import trashIcon from "../../assets/icons/trash.svg";
import volumeIcon from "../../assets/icons/volume.svg";
import pointerIcon from "../../assets/tray.svg";
import {
  agentStatus,
  agentStatusText,
  backToAgentsHome,
  openAgent,
  realtimeConnected,
  realtimeLiveActive,
  realtimeLiveMuted,
  realtimeLiveStatus,
  removeAgent,
  replayAgentSteps,
  resumeTask,
  startTask,
  stopRealtimeLiveCall,
  stopTask,
  timeline,
  toggleRealtimeLiveCall,
  toggleRealtimeMute,
  type TimelineItem,
} from "../agent/runner";
import { pttActive, pttPressed } from "../agent/ptt";
import { activeAgent, agents, formatRelativeTime } from "../agent/sessions";
import { playSfx } from "../agent/sfx";
import {
  isAsrReady,
  isTtsReady,
  speakTextIfReady,
  toggleVoiceInput,
  voiceNotice,
  voiceRecording,
  voiceStatus,
  voiceTranscribing,
} from "../agent/voice";
import {
  getActiveProvider,
  setAgentMode,
  setRealtimeVisionMode,
  settings,
  type AgentMode,
} from "../llm/providers";
import { closeRealtimeSession } from "../llm/realtime";
import type { PermissionItem } from "../native";
import { SectionTitle, StatusDot, SvgIcon, VerticalDivider } from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

export interface MainViewProps {
  permissions: () => PermissionItem[];
  shortcutLabel: () => string;
  onOpenPermissions: () => void;
  onOpenSettings: (section?: "model" | "voice") => void;
}

type TimelineBlock =
  | { kind: "item"; id: string; item: TimelineItem }
  | { kind: "tool_group"; id: string; items: TimelineItem[] };

const QUICK_PROMPTS: { label: string; hint: string; icon: ImageAsset }[] = [
  { label: "查看当前系统资源占用与最耗电应用", hint: "系统", icon: activityIcon },
  { label: "总结我当前屏幕上打开的内容", hint: "视觉", icon: eyeIcon },
  { label: "整理桌面上的截屏与临时文件", hint: "自动化", icon: folderIcon },
];

function groupTimeline(items: TimelineItem[]): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let toolBuf: TimelineItem[] = [];

  const flushTools = () => {
    if (toolBuf.length > 0) {
      blocks.push({
        kind: "tool_group",
        id: `tg_${toolBuf[0].id}`,
        items: toolBuf,
      });
      toolBuf = [];
    }
  };

  for (const item of items) {
    if (item.kind === "tool") {
      toolBuf.push(item);
    } else {
      flushTools();
      blocks.push({ kind: "item", id: item.id, item });
    }
  }
  flushTools();
  return blocks;
}

function nextAgentMode(cur: AgentMode): AgentMode {
  return cur === "control" ? "realtime" : "control";
}

function modeLabel(mode: AgentMode): string {
  return mode === "realtime" ? "实时" : "操控";
}

export function MainView(props: MainViewProps) {
  const promptText = signal("");
  const expandedGroups = signal<Record<string, boolean>>({});
  const showPlaybook = signal(false);

  const active = () => getActiveProvider();
  const hasKey = () =>
    Boolean(active().creds.apiKey.trim()) || active().preset.id === "custom";

  const mode = () => settings().mode;
  const isRealtime = () => mode() === "realtime";
  const currentSession = () => activeAgent();

  const timelineBlocks = () => groupTimeline(timeline());

  const corePerms = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => corePerms().length || 4;
  const coreGranted = () => corePerms().filter((p) => p.status === "granted").length;
  const allCoreOk = () => corePerms().length > 0 && coreGranted() === corePerms().length;

  const cycleMode = () => {
    const next = nextAgentMode(mode());
    if (next !== "realtime") {
      void closeRealtimeSession();
      void stopRealtimeLiveCall();
    }
    setAgentMode(next);
    playSfx("confirm");
  };

  const toggleRealtimeVisionChannel = () => {
    const cur = settings().realtimeVisionMode;
    setRealtimeVisionMode(cur === "stream" ? "ui_tree" : "stream");
    playSfx("confirm");
  };

  const toggleToolGroup = (groupId: string) => {
    expandedGroups.update((prev) => ({
      ...prev,
      [groupId]: !prev[groupId],
    }));
  };

  const submitPrompt = (text?: string) => {
    const val = (text ?? promptText()).trim();
    if (!val) return;
    if (!text) promptText.set("");
    voiceNotice.set(null);
    void startTask(val);
  };

  const voiceSummaryText = () => {
    const st = voiceStatus();
    const asrOk = st.asr.status === "ready";
    const ttsOk = st.tts.status === "ready";
    if (asrOk && ttsOk) return `Qwen3-ASR · ${settings().ttsVoice || "Vivian"}`;
    if (st.asr.status === "downloading" || st.tts.status === "downloading") {
      return "语音模型下载中…";
    }
    if (asrOk) return "仅语音听写已就绪";
    if (ttsOk) return `仅朗读就绪 · ${settings().ttsVoice || "Vivian"}`;
    return "未下载（按需下载）";
  };

  const modeSummaryText = () => {
    if (isRealtime()) {
      const ch = settings().realtimeVisionMode === "stream" ? "1 FPS 画面流" : "零像素 UI 树";
      const rtModel = active().creds.realtimeModel || active().preset.defaultRealtimeModel;
      return rtModel ? `实时语音 · ${ch}` : `实时模式 · ${ch}`;
    }
    return "桌面操控 · 动态画圈引导";
  };

  const handleMicPress = () => {
    void toggleVoiceInput(
      (transcript) => {
        submitPrompt(transcript);
      },
      () => {
        props.onOpenSettings("voice");
      },
    );
  };

  const statusColor = () => {
    const st = agentStatus();
    if (st === "running") return theme().textPrimary;
    if (st === "paused") return theme().amber;
    if (st === "error") return theme().rose;
    return theme().emerald;
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      {/* Raycast-style flush top command bar */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 16,
          paddingVertical: 14,
          gap: 10,
          borderBottomWidth: 1,
          borderColor: theme().divider,
        }}
      >
        <If when={currentSession() !== null}>
          <Button
            onPress={() => {
              playSfx("back");
              showPlaybook.set(false);
              backToAgentsHome();
            }}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              paddingHorizontal: 7,
              paddingVertical: 4,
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
            <SvgIcon src={pointerIcon} size={17} color={theme().textPrimary} />
          </View>
        </If>

        <Input
          autoFocus
          value={promptText()}
          onChange={({ value }) => promptText.set(value)}
          onSubmit={() => submitPrompt()}
          submitBehavior="submit"
          placeholder={
            realtimeLiveActive()
              ? `${realtimeLiveStatus()}（直接说话即可，按 ${settings().pttHotkey.label} 可随时打断）…`
              : voiceRecording()
                ? pttPressed()
                  ? `按住说话中（松开 ${settings().pttHotkey.label} 发送）…`
                  : "正在聆听（中英混合），点击右侧麦克风结束…"
                : voiceTranscribing()
                  ? "正在本地识别语音…"
                  : isRealtime()
                    ? "点击右侧「实时通话」直接说话，或输入文字…"
                    : currentSession() !== null
                      ? "继续对话，回车发送…"
                      : `输入指令，或全局按住 ${settings().pttHotkey.label} 说话…`
          }
          style={{
            ...TEXT_BASE,
            flex: 1,
            fontSize: 14,
            fontWeight: "400",
            color: theme().textPrimary,
            placeholderColor: voiceRecording() ? theme().rose : theme().textMuted,
            caretColor: theme().textPrimary,
            paddingVertical: 2,
            backgroundColor: "transparent",
          }}
        />

        <If when={isRealtime()}>
          <Button
            onPress={() => void toggleRealtimeLiveCall()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 9,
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
              color={realtimeLiveActive() ? theme().rose : theme().emerald}
              size={5}
              pulse={realtimeLiveActive()}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                fontWeight: "500",
                color: realtimeLiveActive() ? theme().rose : theme().textPrimary,
              }}
            >
              {realtimeLiveActive() ? "结束通话" : "实时通话"}
            </Text>
          </Button>
        </If>

        <Button
          disabled={voiceTranscribing() || agentStatus() === "running" || realtimeLiveActive()}
          onPress={handleMicPress}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: voiceRecording() ? 9 : 7,
            paddingVertical: 5,
            borderRadius: THEME.radiusControl,
            borderCurve: "continuous",
            backgroundColor: voiceRecording() ? theme().roseBg : "transparent",
            opacity: voiceTranscribing() || agentStatus() === "running" ? 0.45 : 1,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{
            backgroundColor: voiceRecording()
              ? theme().roseBgHover
              : theme().bgRowHover,
          }}
        >
          <If when={voiceRecording()}>
            <StatusDot color={theme().rose} size={5} pulse />
          </If>
          <SvgIcon
            src={micIcon}
            size={13}
            color={
              voiceRecording()
                ? theme().rose
                : isAsrReady()
                  ? theme().textPrimary
                  : theme().textMuted
            }
          />
          <If when={voiceRecording()}>
            <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: theme().rose }}>
              完成
            </Text>
          </If>
        </Button>

        <Button
          onPress={() => {
            if (agentStatus() === "running") {
              stopTask();
            } else {
              submitPrompt();
            }
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: THEME.radiusControl,
            borderCurve: "continuous",
            backgroundColor:
              agentStatus() === "running"
                ? theme().roseBg
                : promptText().trim()
                  ? theme().ctaBg
                  : theme().bgPillSubtle,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{
            backgroundColor:
              agentStatus() === "running"
                ? theme().roseBgHover
                : promptText().trim()
                  ? theme().ctaBgHover
                  : theme().bgPillActive,
          }}
        >
          <SvgIcon
            src={agentStatus() === "running" ? stopIcon : arrowUpIcon}
            size={11}
            color={
              agentStatus() === "running"
                ? theme().rose
                : promptText().trim()
                  ? theme().ctaText
                  : theme().textSecondary
            }
          />
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 11.5,
              fontWeight: "500",
              color:
                agentStatus() === "running"
                  ? theme().rose
                  : promptText().trim()
                    ? theme().ctaText
                    : theme().textSecondary,
            }}
          >
            {agentStatus() === "running" ? "停止" : "发送"}
          </Text>
        </Button>
      </View>

      {/* Realtime Live Voice Control Strip (shown whenever in Realtime mode or live call active) */}
      <If when={isRealtime() || realtimeLiveActive()}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            paddingVertical: 9,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
            backgroundColor: theme().bgSubtleSurface,
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            <StatusDot
              color={realtimeLiveActive() ? theme().emerald : theme().textMuted}
              size={5}
              pulse={realtimeLiveActive()}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                numberOfLines: 1,
                color: realtimeLiveActive() ? theme().textPrimary : theme().textSecondary,
              }}
            >
              {realtimeLiveActive()
                ? realtimeLiveStatus()
                : `全双工实时说话 · ${active().creds.realtimeModel || active().preset.defaultRealtimeModel || active().preset.shortName}`}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Button
              onPress={toggleRealtimeVisionChannel}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 3,
                borderRadius: THEME.radiusControl,
                borderCurve: "continuous",
                backgroundColor: theme().bgPillSubtle,
                ...TRANSITION_FAST,
              }}
              hoverStyle={{ backgroundColor: theme().bgPillActive }}
            >
              <SvgIcon
                src={settings().realtimeVisionMode === "stream" ? eyeIcon : layersIcon}
                size={10.5}
                color={theme().textSecondary}
              />
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textPrimary }}>
                {settings().realtimeVisionMode === "stream" ? "画面流 1 FPS" : "零像素 UI 树"}
              </Text>
            </Button>

            <If when={realtimeLiveActive()}>
              <Button
                onPress={() => {
                  toggleRealtimeMute();
                  playSfx("confirm");
                }}
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: realtimeLiveMuted() ? theme().roseBg : theme().bgPillSubtle,
                  ...TRANSITION_FAST,
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10.5,
                    color: realtimeLiveMuted() ? theme().rose : theme().textSecondary,
                  }}
                >
                  {realtimeLiveMuted() ? "取消静音" : "静音"}
                </Text>
              </Button>
            </If>
          </View>
        </View>
      </If>

      {/* Main full-bleed content area */}
      <Scroll style={{ flex: 1 }}>
        {/* Launcher Home: Persistent Agent Trajectories + Quick Prompts + Config */}
        <If when={currentSession() === null}>
          <View style={{ paddingBottom: 14 }}>
            <If when={agents().length > 0}>
              <View
                style={{
                  paddingBottom: 10,
                  borderBottomWidth: 1,
                  borderColor: theme().dividerSoft,
                }}
              >
                <SectionTitle
                  text="Agent 轨迹"
                  right={`${agents().length} 个会话`}
                />
                <View style={{ paddingHorizontal: 10, gap: 3 }}>
                  <Each of={agents()} key={(a) => a.id}>
                    {(a) => (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 3,
                        }}
                      >
                        <Button
                          onPress={() => {
                            playSfx("confirm");
                            showPlaybook.set(false);
                            openAgent(a().id);
                          }}
                          style={{
                            flex: 1,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingHorizontal: 10,
                            paddingVertical: 9,
                            borderRadius: THEME.radiusRow,
                            borderCurve: "continuous",
                            gap: 10,
                            backgroundColor: "transparent",
                            ...TRANSITION_FAST,
                          }}
                          hoverStyle={{ backgroundColor: theme().bgRowHover }}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 9,
                              flex: 1,
                            }}
                          >
                            <SvgIcon src={layersIcon} size={13} color={theme().textMuted} />
                            <Text
                              style={{
                                ...TEXT_BASE,
                                flex: 1,
                                fontSize: 12.5,
                                numberOfLines: 1,
                                color: theme().textPrimary,
                              }}
                            >
                              {a().title}
                            </Text>
                          </View>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              fontVariant: ["tabular-nums"],
                              color: theme().textMuted,
                            }}
                          >
                            {`${a().stepCount} 步 · ${formatRelativeTime(a().updatedAt)}`}
                          </Text>
                        </Button>

                        <If when={a().stepCount > 0}>
                          <Button
                            onPress={() => void replayAgentSteps(a().id)}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 3,
                              paddingHorizontal: 7,
                              paddingVertical: 6,
                              borderRadius: THEME.radiusControl,
                              borderCurve: "continuous",
                              backgroundColor: "transparent",
                              ...TRANSITION_FAST,
                            }}
                            hoverStyle={{ backgroundColor: theme().bgRowHover }}
                          >
                            <SvgIcon src={refreshIcon} size={11} color={theme().textSecondary} />
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 10.5,
                                color: theme().textSecondary,
                              }}
                            >
                              复用
                            </Text>
                          </Button>
                        </If>

                        <Button
                          onPress={() => {
                            playSfx("back");
                            removeAgent(a().id);
                          }}
                          style={{
                            paddingHorizontal: 7,
                            paddingVertical: 7,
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
                    )}
                  </Each>
                </View>
              </View>
            </If>

            <SectionTitle
              text="极简 Mac 桌面操控助手"
              right={
                settings().pttEnabled
                  ? `按住 ${settings().pttHotkey.label} 说话 · ${props.shortcutLabel()}`
                  : `${props.shortcutLabel()} · Esc`
              }
            />

            <View style={{ paddingHorizontal: 10, gap: 3 }}>
              <Each of={QUICK_PROMPTS} key={(p) => p.label}>
                {(p) => (
                  <Button
                    onPress={() => submitPrompt(p().label)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 12,
                      paddingVertical: 11,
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

            {/* Full-bleed hairline divider + concise configuration rows */}
            <View
              style={{
                marginTop: 12,
                borderTopWidth: 1,
                borderColor: theme().dividerSoft,
              }}
            >
              <SectionTitle text="配置" />
              <View style={{ paddingHorizontal: 10, gap: 3 }}>
                <Button
                  onPress={() => props.onOpenSettings("model")}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 9,
                    borderRadius: THEME.radiusRow,
                    borderCurve: "continuous",
                    backgroundColor: "transparent",
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgRowHover }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <SvgIcon src={sparkIcon} size={13.5} color={theme().textMuted} />
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                      模型
                    </Text>
                  </View>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11.5,
                      color: hasKey() ? theme().textPrimary : theme().amber,
                    }}
                  >
                    {hasKey()
                      ? `${active().preset.shortName} · ${active().creds.model}`
                      : "未配置 API Key"}
                  </Text>
                </Button>

                <Button
                  onPress={cycleMode}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 9,
                    borderRadius: THEME.radiusRow,
                    borderCurve: "continuous",
                    backgroundColor: "transparent",
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgRowHover }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <SvgIcon
                      src={isRealtime() ? activityIcon : terminalIcon}
                      size={13.5}
                      color={isRealtime() ? theme().emerald : theme().textMuted}
                    />
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                      模式
                    </Text>
                  </View>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11.5,
                      color: isRealtime() ? theme().emerald : theme().textPrimary,
                    }}
                  >
                    {modeSummaryText()}
                  </Text>
                </Button>

                <Button
                  onPress={() => props.onOpenSettings("voice")}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 9,
                    borderRadius: THEME.radiusRow,
                    borderCurve: "continuous",
                    backgroundColor: "transparent",
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgRowHover }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <SvgIcon
                      src={micIcon}
                      size={13.5}
                      color={isAsrReady() || isTtsReady() ? theme().emerald : theme().textMuted}
                    />
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                      语音
                    </Text>
                  </View>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11.5,
                      color:
                        isAsrReady() && isTtsReady()
                          ? theme().emerald
                          : isAsrReady() || isTtsReady()
                            ? theme().textPrimary
                            : theme().textMuted,
                    }}
                  >
                    {settings().pttEnabled
                      ? `${settings().pttHotkey.label}${pttActive() ? " 就绪" : ""} · ${voiceSummaryText()}`
                      : voiceSummaryText()}
                  </Text>
                </Button>
              </View>
            </View>
          </View>
        </If>

        {/* Active Agent Trajectory View */}
        <If when={currentSession() !== null}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 16,
              paddingVertical: 10,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
              gap: 10,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
              <SvgIcon src={layersIcon} size={12} color={theme().textMuted} />
              <Text
                style={{
                  ...TEXT_BASE,
                  flex: 1,
                  fontSize: 11.5,
                  numberOfLines: 1,
                  color: theme().textSecondary,
                }}
              >
                {currentSession()?.title ?? ""}
              </Text>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Button
                onPress={() => showPlaybook.set(!showPlaybook())}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: showPlaybook() ? theme().bgPillActive : "transparent",
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{ backgroundColor: theme().bgRowHover }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10.5,
                    fontVariant: ["tabular-nums"],
                    color: showPlaybook() ? theme().textPrimary : theme().textMuted,
                  }}
                >
                  {(currentSession()?.compactedCount ?? 0) > 0
                    ? `${currentSession()?.stepCount ?? 0} 步操作 · 记忆 ${currentSession()?.compactedCount ?? 0}`
                    : `${currentSession()?.stepCount ?? 0} 步操作`}
                </Text>
              </Button>

              <If
                when={
                  (currentSession()?.recordedSteps.length ?? 0) > 0 &&
                  agentStatus() !== "running"
                }
              >
                <Button
                  onPress={() => {
                    const id = currentSession()?.id;
                    if (id) void replayAgentSteps(id);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: theme().bgPillSubtle,
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgPillActive }}
                >
                  <SvgIcon src={refreshIcon} size={10.5} color={theme().textPrimary} />
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 10.5,
                      fontWeight: "500",
                      color: theme().textPrimary,
                    }}
                  >
                    复用步骤
                  </Text>
                </Button>
              </If>
            </View>
          </View>

          {/* Expandable Learned Reusable Action Steps Playbook */}
          <If when={showPlaybook()}>
            <View
              style={{
                paddingHorizontal: 16,
                paddingVertical: 9,
                gap: 5,
                borderBottomWidth: 1,
                borderColor: theme().divider,
                backgroundColor: theme().bgSubtleSurface,
              }}
            >
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                {(currentSession()?.recordedSteps.length ?? 0) > 0
                  ? "已记录的鼠标操作与预览步骤（可点击「复用步骤」一键重放）："
                  : "当前会话尚未记录鼠标操作或预览步骤"}
              </Text>
              <Each of={currentSession()?.recordedSteps ?? []} key={(s) => s.id}>
                {(step, idx) => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 10.5,
                        fontVariant: ["tabular-nums"],
                        color: theme().textFaint,
                        width: 18,
                      }}
                    >
                      {`${idx() + 1}.`}
                    </Text>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        flex: 1,
                        fontSize: 11.5,
                        numberOfLines: 1,
                        color: theme().textSecondary,
                      }}
                    >
                      {step().label}
                    </Text>
                    <If when={typeof step().logicalX === "number"}>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10,
                          fontVariant: ["tabular-nums"],
                          color: theme().textFaint,
                        }}
                      >
                        {`${Math.round(step().logicalX ?? 0)},${Math.round(step().logicalY ?? 0)}`}
                      </Text>
                    </If>
                  </View>
                )}
              </Each>
            </View>
          </If>

          {/* Conversation timeline with collapsible tool execution phases */}
          <Each of={timelineBlocks()} key={(b) => b.id}>
            {(block) => {
              const isToolGroup = () => block().kind === "tool_group";
              const groupItems = () => {
                const b = block();
                return b.kind === "tool_group" ? b.items : [];
              };
              const isExpanded = () => Boolean(expandedGroups()[block().id]);
              const hasFailure = () => groupItems().some((t) => t.ok === false);
              const singleItem = () => {
                const b = block();
                return b.kind === "item" ? b.item : null;
              };

              return (
                <View>
                  {/* Collapsible Tool Execution Stage (between user & assistant turns) */}
                  <If when={isToolGroup()}>
                    <View
                      style={{
                        paddingHorizontal: 14,
                        paddingVertical: 5,
                        borderBottomWidth: 1,
                        borderColor: theme().dividerSoft,
                      }}
                    >
                      <Button
                        onPress={() => toggleToolGroup(block().id)}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 7,
                          paddingHorizontal: 4,
                          paddingVertical: 4,
                          borderRadius: THEME.radiusControl,
                          borderCurve: "continuous",
                          backgroundColor: "transparent",
                          ...TRANSITION_FAST,
                        }}
                        hoverStyle={{ backgroundColor: theme().bgRowHover }}
                      >
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 10.5,
                            color: theme().textFaint,
                            width: 10,
                          }}
                        >
                          {isExpanded() ? "▾" : "▸"}
                        </Text>
                        <StatusDot
                          color={hasFailure() ? theme().rose : theme().emerald}
                          size={4.5}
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
                          {`执行过程 · ${groupItems().length} 项 · ${groupItems()[groupItems().length - 1]?.title ?? ""}`}
                        </Text>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 10,
                            color: theme().textFaint,
                          }}
                        >
                          {isExpanded() ? "收起" : "展开"}
                        </Text>
                      </Button>

                      <If when={isExpanded()}>
                        <View
                          style={{
                            marginLeft: 10,
                            marginTop: 4,
                            marginBottom: 4,
                            paddingLeft: 12,
                            gap: 5,
                            borderLeftWidth: 1,
                            borderColor: theme().divider,
                          }}
                        >
                          <Each of={groupItems()} key={(t) => t.id}>
                            {(t) => (
                              <View style={{ gap: 2 }}>
                                <View
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 7,
                                  }}
                                >
                                  <StatusDot
                                    color={t().ok === false ? theme().rose : theme().emerald}
                                    size={4.5}
                                  />
                                  <Text
                                    style={{
                                      ...TEXT_BASE,
                                      flex: 1,
                                      fontSize: 11,
                                      color:
                                        t().ok === false ? theme().rose : theme().textSecondary,
                                    }}
                                  >
                                    {t().title}
                                  </Text>
                                </View>
                                <If when={Boolean(t().detail)}>
                                  <Text
                                    style={{
                                      ...TEXT_BASE,
                                      fontSize: 10.5,
                                      lineHeight: 15,
                                      paddingLeft: 12,
                                      color: theme().textMuted,
                                    }}
                                  >
                                    {t().detail ?? ""}
                                  </Text>
                                </If>
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>
                    </View>
                  </If>

                  {/* User / Assistant / System Turn */}
                  <If when={!isToolGroup() && singleItem() !== null}>
                    <View
                      style={{
                        paddingHorizontal: 16,
                        paddingVertical: 11,
                        borderBottomWidth: 1,
                        borderColor: theme().dividerSoft,
                        backgroundColor:
                          singleItem()?.kind === "system" && singleItem()?.ok === false
                            ? theme().roseSurface
                            : "transparent",
                      }}
                    >
                      <If when={singleItem()?.kind === "user"}>
                        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 12,
                              color: theme().textMuted,
                              paddingTop: 1,
                            }}
                          >
                            ›
                          </Text>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              flex: 1,
                              fontSize: 13,
                              lineHeight: 20,
                              fontWeight: "500",
                              color: theme().textPrimary,
                            }}
                          >
                            {singleItem()?.title ?? ""}
                          </Text>
                        </View>
                      </If>

                      <If when={singleItem()?.kind === "assistant"}>
                        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                          <View style={{ flex: 1 }}>
                            <TextView
                              markdown={singleItem()?.title ?? ""}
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
                                  color: theme().textBody,
                                },
                                paragraph: {
                                  ...TEXT_BASE,
                                  fontSize: 12.5,
                                  lineHeight: 19,
                                  color: theme().textBody,
                                },
                                heading1: {
                                  ...TEXT_BASE,
                                  fontSize: 14.5,
                                  fontWeight: "600",
                                  color: theme().textPrimary,
                                },
                                heading2: {
                                  ...TEXT_BASE,
                                  fontSize: 13.5,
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
                          </View>
                          <If when={isTtsReady()}>
                            <Button
                              onPress={() =>
                                void speakTextIfReady(singleItem()?.title ?? "", true)
                              }
                              style={{
                                paddingHorizontal: 6,
                                paddingVertical: 5,
                                borderRadius: THEME.radiusControl,
                                borderCurve: "continuous",
                                backgroundColor: "transparent",
                                ...TRANSITION_FAST,
                              }}
                              hoverStyle={{ backgroundColor: theme().bgRowHover }}
                            >
                              <SvgIcon src={volumeIcon} size={12} color={theme().textMuted} />
                            </Button>
                          </If>
                        </View>
                      </If>

                      <If when={singleItem()?.kind === "system"}>
                        <View style={{ gap: 2 }}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 12,
                              fontWeight: "500",
                              color: singleItem()?.ok === false ? theme().rose : theme().amber,
                            }}
                          >
                            {singleItem()?.title ?? ""}
                          </Text>
                          <If when={Boolean(singleItem()?.detail)}>
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 11,
                                lineHeight: 16,
                                color: theme().textSecondary,
                              }}
                            >
                              {singleItem()?.detail ?? ""}
                            </Text>
                          </If>
                        </View>
                      </If>
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </If>
      </Scroll>

      {/* Active run / pause inline strip */}
      <If when={agentStatus() === "running" || agentStatus() === "paused"}>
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
              color={agentStatus() === "paused" ? theme().amber : theme().textPrimary}
              size={5}
              pulse
            />
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 11.5,
                numberOfLines: 1,
                color: theme().textSecondary,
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
          </View>
        </View>
      </If>

      {/* Raycast signature flush bottom Action Footer Bar */}
      <View
        desktop={{ windowDrag: true }}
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
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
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

          <Button
            onPress={cycleMode}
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
            <StatusDot
              color={isRealtime() ? theme().emerald : theme().dotActive}
              size={5}
              pulse={isRealtime() && realtimeConnected()}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11.5,
                fontWeight: "500",
                color: isRealtime() ? theme().emerald : theme().textPrimary,
              }}
            >
              {modeLabel(mode())}
            </Text>
          </Button>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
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
            onPress={() => props.onOpenSettings("model")}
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
            <SvgIcon src={slidersIcon} size={11.5} color={theme().textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>设置</Text>
          </Button>
        </View>
      </View>
    </View>
  );
}
