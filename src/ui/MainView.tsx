import { Scroll, signal, Text, View, type ImageAsset } from "nsh";
import { Button, Input } from "nsh/base";
import activityIcon from "../../assets/icons/activity.svg";
import arrowUpIcon from "../../assets/icons/arrow-up.svg";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import eyeIcon from "../../assets/icons/eye.svg";
import folderIcon from "../../assets/icons/folder.svg";
import layersIcon from "../../assets/icons/layers.svg";
import micIcon from "../../assets/icons/mic.svg";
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
  removeAgent,
  resumeTask,
  startTask,
  stopTask,
  timeline,
} from "../agent/runner";
import { activeAgent, agents, formatRelativeTime } from "../agent/sessions";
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
import { getActiveProvider, setAgentMode, settings } from "../llm/providers";
import type { PermissionItem } from "../native";
import { SectionTitle, StatusDot, SvgIcon, VerticalDivider } from "./primitives";
import { TEXT_BASE, THEME, TRANSITION_FAST } from "./theme";

export interface MainViewProps {
  permissions: () => PermissionItem[];
  shortcutLabel: () => string;
  onOpenPermissions: () => void;
  onOpenSettings: (section?: "model" | "voice") => void;
}

const QUICK_PROMPTS: { label: string; hint: string; icon: ImageAsset }[] = [
  { label: "查看当前系统资源占用与最耗电应用", hint: "系统", icon: activityIcon },
  { label: "总结我当前屏幕上打开的内容", hint: "视觉", icon: eyeIcon },
  { label: "整理桌面上的截屏与临时文件", hint: "自动化", icon: folderIcon },
];

export function MainView(props: MainViewProps) {
  const promptText = signal("");

  const active = () => getActiveProvider();
  const hasKey = () =>
    Boolean(active().creds.apiKey.trim()) || active().preset.id === "custom";

  const isGuide = () => settings().mode === "guide";
  const currentSession = () => activeAgent();

  const corePerms = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => corePerms().length || 5;
  const coreGranted = () => corePerms().filter((p) => p.status === "granted").length;
  const allCoreOk = () => corePerms().length > 0 && coreGranted() === corePerms().length;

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
    if (asrOk && ttsOk) return "Qwen3-ASR · Paradee-zh 已就绪";
    if (st.asr.status === "downloading" || st.tts.status === "downloading") {
      return "语音模型下载中…";
    }
    if (asrOk) return "仅语音听写已就绪";
    if (ttsOk) return "仅双语朗读已就绪";
    return "未下载（按需下载）";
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
    if (st === "running") return THEME.textPrimary;
    if (st === "paused") return THEME.amber;
    if (st === "error") return THEME.rose;
    return THEME.emerald;
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      {/* Raycast-style flush top command bar */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 14,
          paddingVertical: 12,
          gap: 10,
          borderBottomWidth: 1,
          borderColor: THEME.divider,
        }}
      >
        <If when={currentSession() !== null}>
          <Button
            onPress={backToAgentsHome}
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
            hoverStyle={{ backgroundColor: THEME.bgRowHover }}
          >
            <SvgIcon src={chevronLeftIcon} size={13} color={THEME.textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textSecondary }}>列表</Text>
          </Button>
        </If>

        <If when={currentSession() === null}>
          <View style={{ paddingLeft: 2 }}>
            <SvgIcon src={pointerIcon} size={17} color={THEME.textPrimary} />
          </View>
        </If>

        <Input
          autoFocus
          value={promptText()}
          onChange={({ value }) => promptText.set(value)}
          onSubmit={() => submitPrompt()}
          submitBehavior="submit"
          placeholder={
            voiceRecording()
              ? "正在聆听（中英混合），点击右侧麦克风结束…"
              : voiceTranscribing()
                ? "正在本地识别语音…"
                : currentSession() !== null
                  ? "继续对话，回车发送…"
                  : "输入或语音指令，启动新 Agent…"
          }
          style={{
            ...TEXT_BASE,
            flex: 1,
            fontSize: 14,
            fontWeight: "400",
            color: THEME.textPrimary,
            placeholderColor: voiceRecording() ? THEME.rose : THEME.textMuted,
            caretColor: THEME.textPrimary,
            paddingVertical: 2,
            backgroundColor: "transparent",
          }}
        />

        <Button
          disabled={voiceTranscribing() || agentStatus() === "running"}
          onPress={handleMicPress}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: voiceRecording() ? 9 : 7,
            paddingVertical: 5,
            borderRadius: THEME.radiusControl,
            borderCurve: "continuous",
            backgroundColor: voiceRecording() ? THEME.roseBg : "transparent",
            opacity: voiceTranscribing() || agentStatus() === "running" ? 0.45 : 1,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{
            backgroundColor: voiceRecording()
              ? "rgba(248, 113, 113, 0.24)"
              : THEME.bgRowHover,
          }}
        >
          <If when={voiceRecording()}>
            <StatusDot color={THEME.rose} size={5} pulse />
          </If>
          <SvgIcon
            src={micIcon}
            size={13}
            color={
              voiceRecording()
                ? THEME.rose
                : isAsrReady()
                  ? THEME.textPrimary
                  : THEME.textMuted
            }
          />
          <If when={voiceRecording()}>
            <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: THEME.rose }}>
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
                ? THEME.roseBg
                : promptText().trim()
                  ? THEME.ctaBg
                  : THEME.bgPillSubtle,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{
            backgroundColor:
              agentStatus() === "running"
                ? "rgba(248, 113, 113, 0.24)"
                : promptText().trim()
                  ? THEME.ctaBgHover
                  : THEME.bgPillActive,
          }}
        >
          <SvgIcon
            src={agentStatus() === "running" ? stopIcon : arrowUpIcon}
            size={11}
            color={
              agentStatus() === "running"
                ? THEME.rose
                : promptText().trim()
                  ? THEME.ctaText
                  : THEME.textSecondary
            }
          />
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 11.5,
              fontWeight: "500",
              color:
                agentStatus() === "running"
                  ? THEME.rose
                  : promptText().trim()
                    ? THEME.ctaText
                    : THEME.textSecondary,
            }}
          >
            {agentStatus() === "running" ? "停止" : "发送"}
          </Text>
        </Button>
      </View>

      {/* Main full-bleed content area */}
      <Scroll style={{ flex: 1 }}>
        {/* Launcher Home: Persistent Agent Trajectories + Quick Prompts + Config */}
        <If when={currentSession() === null}>
          <View style={{ paddingBottom: 10 }}>
            <If when={agents().length > 0}>
              <View
                style={{
                  paddingBottom: 8,
                  borderBottomWidth: 1,
                  borderColor: THEME.dividerSoft,
                }}
              >
                <SectionTitle
                  text="Agent 轨迹"
                  right={`${agents().length} 个会话`}
                />
                <View style={{ paddingHorizontal: 8, gap: 2 }}>
                  <Each of={agents()} key={(a) => a.id}>
                    {(a) => (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                        }}
                      >
                        <Button
                          onPress={() => openAgent(a().id)}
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
                          hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 9,
                              flex: 1,
                            }}
                          >
                            <SvgIcon src={layersIcon} size={13} color={THEME.textMuted} />
                            <Text
                              style={{
                                ...TEXT_BASE,
                                flex: 1,
                                fontSize: 12.5,
                                numberOfLines: 1,
                                color: THEME.textPrimary,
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
                              color: THEME.textMuted,
                            }}
                          >
                            {`${a().stepCount} 步 · ${formatRelativeTime(a().updatedAt)}`}
                          </Text>
                        </Button>

                        <Button
                          onPress={() => removeAgent(a().id)}
                          style={{
                            paddingHorizontal: 7,
                            paddingVertical: 7,
                            borderRadius: THEME.radiusControl,
                            borderCurve: "continuous",
                            backgroundColor: "transparent",
                            ...TRANSITION_FAST,
                          }}
                          hoverStyle={{ backgroundColor: THEME.roseBg }}
                        >
                          <SvgIcon src={trashIcon} size={11.5} color={THEME.textFaint} />
                        </Button>
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            </If>

            <SectionTitle
              text="极简 Mac 桌面操控助手"
              right={`${props.shortcutLabel()} · Esc`}
            />

            <View style={{ paddingHorizontal: 8, gap: 2 }}>
              <Each of={QUICK_PROMPTS} key={(p) => p.label}>
                {(p) => (
                  <Button
                    onPress={() => submitPrompt(p().label)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 10,
                      paddingVertical: 10,
                      borderRadius: THEME.radiusRow,
                      borderCurve: "continuous",
                      gap: 10,
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                      <SvgIcon src={p().icon} size={13.5} color={THEME.textMuted} />
                      <Text
                        style={{
                          ...TEXT_BASE,
                          flex: 1,
                          fontSize: 12.5,
                          color: THEME.textPrimary,
                        }}
                      >
                        {p().label}
                      </Text>
                    </View>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11,
                        color: THEME.textMuted,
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
                marginTop: 8,
                borderTopWidth: 1,
                borderColor: THEME.dividerSoft,
              }}
            >
              <SectionTitle text="配置" />
              <View style={{ paddingHorizontal: 8, gap: 2 }}>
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
                  hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <SvgIcon src={sparkIcon} size={13.5} color={THEME.textMuted} />
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: THEME.textSecondary }}>
                      模型
                    </Text>
                  </View>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11.5,
                      color: hasKey() ? THEME.textPrimary : THEME.amber,
                    }}
                  >
                    {hasKey()
                      ? `${active().preset.shortName} · ${active().creds.model}`
                      : "未配置 API Key"}
                  </Text>
                </Button>

                <Button
                  onPress={() => setAgentMode(isGuide() ? "control" : "guide")}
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
                  hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <SvgIcon
                      src={isGuide() ? eyeIcon : terminalIcon}
                      size={13.5}
                      color={THEME.textMuted}
                    />
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: THEME.textSecondary }}>
                      模式
                    </Text>
                  </View>
                  <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textPrimary }}>
                    {isGuide() ? "仅视觉观察与标注" : "模拟鼠标与系统自动化"}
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
                  hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <SvgIcon
                      src={micIcon}
                      size={13.5}
                      color={isAsrReady() || isTtsReady() ? THEME.emerald : THEME.textMuted}
                    />
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: THEME.textSecondary }}>
                      语音
                    </Text>
                  </View>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11.5,
                      color:
                        isAsrReady() && isTtsReady()
                          ? THEME.emerald
                          : isAsrReady() || isTtsReady()
                            ? THEME.textPrimary
                            : THEME.textMuted,
                    }}
                  >
                    {voiceSummaryText()}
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
              paddingVertical: 8,
              borderBottomWidth: 1,
              borderColor: THEME.dividerSoft,
              gap: 10,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
              <SvgIcon src={layersIcon} size={12} color={THEME.textMuted} />
              <Text
                style={{
                  ...TEXT_BASE,
                  flex: 1,
                  fontSize: 11.5,
                  numberOfLines: 1,
                  color: THEME.textSecondary,
                }}
              >
                {currentSession()?.title ?? ""}
              </Text>
            </View>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                fontVariant: ["tabular-nums"],
                color: THEME.textMuted,
              }}
            >
              {(currentSession()?.compactedCount ?? 0) > 0
                ? `${currentSession()?.stepCount ?? 0} 步 · 已压缩 ${currentSession()?.compactedCount ?? 0} 条记忆`
                : `${currentSession()?.stepCount ?? 0} 步`}
            </Text>
          </View>

          <Each of={timeline()} key={(item) => item.id}>
            {(item) => {
              const kind = () => item().kind;
              return (
                <View
                  style={{
                    paddingHorizontal: 16,
                    paddingVertical: kind() === "tool" ? 6 : 11,
                    borderBottomWidth: kind() === "tool" ? 0 : 1,
                    borderColor: THEME.dividerSoft,
                    backgroundColor:
                      kind() === "system" && item().ok === false
                        ? "rgba(248, 113, 113, 0.08)"
                        : "transparent",
                  }}
                >
                  <If when={kind() === "user"}>
                    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 12,
                          color: THEME.textMuted,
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
                          color: THEME.textPrimary,
                        }}
                      >
                        {item().title}
                      </Text>
                    </View>
                  </If>

                  <If when={kind() === "assistant"}>
                    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          flex: 1,
                          fontSize: 12.5,
                          lineHeight: 20,
                          color: "#D4D4D8",
                        }}
                      >
                        {item().title}
                      </Text>
                      <If when={isTtsReady()}>
                        <Button
                          onPress={() => void speakTextIfReady(item().title, true)}
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 5,
                            borderRadius: THEME.radiusControl,
                            borderCurve: "continuous",
                            backgroundColor: "transparent",
                            ...TRANSITION_FAST,
                          }}
                          hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                        >
                          <SvgIcon src={volumeIcon} size={12} color={THEME.textMuted} />
                        </Button>
                      </If>
                    </View>
                  </If>

                  <If when={kind() === "tool"}>
                    <View style={{ gap: 2 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <StatusDot
                          color={item().ok === false ? THEME.rose : THEME.emerald}
                          size={5}
                        />
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 11.5,
                            color: item().ok === false ? THEME.rose : THEME.textMuted,
                          }}
                        >
                          {item().title}
                        </Text>
                      </View>
                      <If when={Boolean(item().detail)}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 11,
                            lineHeight: 16,
                            paddingLeft: 13,
                            color: THEME.textMuted,
                          }}
                        >
                          {item().detail ?? ""}
                        </Text>
                      </If>
                    </View>
                  </If>

                  <If when={kind() === "system"}>
                    <View style={{ gap: 2 }}>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 12,
                          fontWeight: "500",
                          color: item().ok === false ? THEME.rose : THEME.amber,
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
                            color: THEME.textSecondary,
                          }}
                        >
                          {item().detail ?? ""}
                        </Text>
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
            borderColor: THEME.divider,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
            <StatusDot
              color={agentStatus() === "paused" ? THEME.amber : THEME.textPrimary}
              size={5}
              pulse
            />
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 11.5,
                numberOfLines: 1,
                color: THEME.textSecondary,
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
                  backgroundColor: THEME.ctaBg,
                }}
              >
                <Text
                  style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "600", color: THEME.ctaText }}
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
                backgroundColor: THEME.roseBg,
              }}
            >
              <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: THEME.rose }}>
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
          paddingHorizontal: 10,
          paddingVertical: 8,
          backgroundColor: THEME.bgFooter,
          borderTopWidth: 1,
          borderColor: THEME.divider,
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
                color: THEME.textPrimary,
              }}
            >
              Halo
            </Text>
          </View>

          <VerticalDivider />

          <Button
            onPress={() => setAgentMode(isGuide() ? "control" : "guide")}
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
            hoverStyle={{ backgroundColor: THEME.bgRowHover }}
          >
            <StatusDot color={isGuide() ? THEME.dotGuide : THEME.dotActive} size={5} />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11.5,
                fontWeight: "500",
                color: THEME.textPrimary,
              }}
            >
              {isGuide() ? "引导" : "接管"}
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
            hoverStyle={{ backgroundColor: THEME.bgRowHover }}
          >
            <SvgIcon
              src={shieldIcon}
              size={11.5}
              color={allCoreOk() ? THEME.emerald : THEME.amber}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11.5,
                fontVariant: ["tabular-nums"],
                color: allCoreOk() ? THEME.textSecondary : THEME.amber,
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
            hoverStyle={{ backgroundColor: THEME.bgRowHover }}
          >
            <SvgIcon src={slidersIcon} size={11.5} color={THEME.textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textSecondary }}>设置</Text>
          </Button>
        </View>
      </View>
    </View>
  );
}
