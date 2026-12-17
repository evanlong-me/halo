import { Scroll, signal, Text, View, type ImageAsset } from "nsh";
import { Button, Input, Select } from "nsh/base";
import activityIcon from "../../assets/icons/activity.svg";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import downloadIcon from "../../assets/icons/download.svg";
import eyeIcon from "../../assets/icons/eye.svg";
import keyIcon from "../../assets/icons/key.svg";
import linkIcon from "../../assets/icons/link.svg";
import micIcon from "../../assets/icons/mic.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import sparkIcon from "../../assets/icons/spark.svg";
import trashIcon from "../../assets/icons/trash.svg";
import volumeIcon from "../../assets/icons/volume.svg";
import {
  cancelPttKeyCapture,
  pttActive,
  pttCapturingTarget,
  startPttKeyCapture,
  syncPttConfig,
} from "../agent/ptt";
import { playSfx, syncSfxEnabled } from "../agent/sfx";
import {
  TTS_PREVIEW_INSTRUCT,
  TTS_PREVIEW_STORY,
  cancelVoiceDownload,
  deleteVoiceModel,
  downloadVoiceModel,
  formatBytes,
  formatSpeed,
  isTtsReady,
  refreshVoiceStatus,
  refreshVoiceprintStatus,
  removeVoiceprint,
  speakTextIfReady,
  syncVoiceFrontEndConfig,
  toggleVoiceprintEnrollment,
  voiceNotice,
  voiceStatus,
  voiceprintCountdown,
  voiceprintEnrolling,
  voiceprintStatus,
} from "../agent/voice";
import { testConnection, warmUpProviderTls } from "../llm/client";
import {
  getActiveProvider,
  isSameHotkey,
  isVisionModel,
  LIVE_TOGGLE_HOTKEY_PRESETS,
  PROVIDERS,
  PTT_HOTKEY_PRESETS,
  saveSettings,
  setActiveProviderId,
  setLiveToggleEnabled,
  setLiveToggleHotkey,
  setPttEnabled,
  setPttHotkey,
  setSoundEffectsEnabled,
  settings,
  updateActiveCredentials,
  type ProviderPreset,
} from "../llm/providers";
import type { PttHotkeyConfig, VoiceHotkeyTarget } from "../native";
import { HairlineProgress, StatusDot, SvgIcon } from "./primitives";
import {
  MemoryCompanionSettingsSection,
  SkillsAndMcpSettingsSection,
  UpdateSettingsSection,
  WebSearchSettingsSection,
} from "./AssistantSettingsSections";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

export interface SettingsViewProps {
  focusSection?: () => "model" | "voice" | "assistant" | "update";
  onBack: () => void;
}

function GroupHeader(props: {
  title: string;
  right?: string;
  dotColor?: string;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 4,
        paddingBottom: 6,
      }}
    >
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 11,
          fontWeight: "600",
          color: theme().textMuted,
        }}
      >
        {props.title}
      </Text>
      <If when={Boolean(props.right)}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <If when={Boolean(props.dotColor)}>
            <StatusDot color={props.dotColor ?? theme().textMuted} size={4.5} />
          </If>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 10.5,
              color: theme().textFaint,
            }}
          >
            {props.right ?? ""}
          </Text>
        </View>
      </If>
    </View>
  );
}

const cardStyle = () => ({
  borderRadius: THEME.radiusRow + 3,
  borderCurve: "continuous" as const,
  backgroundColor: theme().bgSubtleSurface,
  borderWidth: 0.5,
  borderColor: theme().divider,
  overflow: "hidden" as const,
});

export function SettingsView(props: SettingsViewProps) {
  const testing = signal(false);
  const testResult = signal<{ ok: boolean; text: string } | null>(null);

  void refreshVoiceStatus();
  void refreshVoiceprintStatus();

  const overseas = () => PROVIDERS.filter((p) => p.region === "overseas");
  const domestic = () => PROVIDERS.filter((p) => p.region !== "overseas");

  const active = () => getActiveProvider();

  const selectProvider = (p: ProviderPreset) => {
    setActiveProviderId(p.id);
    const { preset, creds } = getActiveProvider();
    warmUpProviderTls(preset, creds, settings().mode === "realtime");
    testResult.set(null);
    playSfx("confirm");
  };

  const runTest = async () => {
    testing.set(true);
    testResult.set(null);
    playSfx("send");
    try {
      const { preset, creds } = active();
      const res = await testConnection(preset, creds);
      playSfx(res.ok ? "done" : "error");
      testResult.set({
        ok: res.ok,
        text: res.ok ? `连接成功 (${res.latencyMs}ms)` : res.message,
      });
    } finally {
      testing.set(false);
    }
  };

  const applyPresetHotkey = (target: VoiceHotkeyTarget, preset: PttHotkeyConfig) => {
    const other = target === "live_toggle" ? settings().pttHotkey : settings().liveToggleHotkey;
    if (isSameHotkey(preset, other)) {
      playSfx("error");
      voiceNotice.set({
        ok: false,
        text: `按键「${preset.label}」已被另一项语音快捷键占用`,
      });
      return;
    }
    if (target === "live_toggle") {
      setLiveToggleHotkey(preset);
      void syncPttConfig({ liveToggleHotkey: preset });
      voiceNotice.set({ ok: true, text: `实时对话开关已设为：${preset.label}` });
    } else {
      setPttHotkey(preset);
      void syncPttConfig({ pttHotkey: preset });
      voiceNotice.set({ ok: true, text: `按住说话已设为：${preset.label}` });
    }
    playSfx("confirm");
  };

  const renderHotkeySlot = (opts: {
    target: VoiceHotkeyTarget;
    icon: ImageAsset;
    iconColor: () => string;
    title: string;
    modeTag: string;
    captureLabel: string;
    enabled: () => boolean;
    onToggleEnabled: () => void;
    current: () => PttHotkeyConfig;
    presets: PttHotkeyConfig[];
    borderedBottom?: boolean;
  }) => {
    const isCapturingThis = () => pttCapturingTarget() === opts.target;
    return (
      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 12,
          gap: 10,
          borderBottomWidth: opts.borderedBottom ? 1 : 0,
          borderColor: theme().dividerSoft,
          opacity: opts.enabled() ? 1 : 0.65,
        }}
      >
        {/* Top line: Title + Interaction tag + Enable toggle */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
            <SvgIcon src={opts.icon} size={13} color={opts.iconColor()} />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 12.5,
                fontWeight: "600",
                color: theme().textPrimary,
              }}
            >
              {opts.title}
            </Text>
            <View
              style={{
                paddingHorizontal: 6,
                paddingVertical: 2,
                borderRadius: 5,
                borderCurve: "continuous",
                backgroundColor: theme().bgPillSubtle,
              }}
            >
              <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textMuted }}>
                {opts.modeTag}
              </Text>
            </View>
          </View>

          <Button
            onPress={opts.onToggleEnabled}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 8,
              paddingVertical: 3.5,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: opts.enabled() ? theme().bgPillSubtle : "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgPillActive }}
          >
            <StatusDot
              color={opts.enabled() ? theme().emerald : theme().textMuted}
              size={4.5}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                color: opts.enabled() ? theme().textPrimary : theme().textMuted,
              }}
            >
              {opts.enabled() ? "已启用" : "已关闭"}
            </Text>
          </Button>
        </View>

        {/* Middle line: Tactile Keycap + Interactive Recorder */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
            <View
              style={{
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: THEME.radiusControl,
                borderCurve: "continuous",
                backgroundColor: theme().bgPillActive,
                borderWidth: 0.5,
                borderColor: theme().borderWindow,
              }}
            >
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11.5,
                  fontWeight: "600",
                  color: theme().textPrimary,
                }}
              >
                {opts.current().label}
              </Text>
            </View>
          </View>

          <Button
            onPress={() => {
              if (isCapturingThis()) {
                void cancelPttKeyCapture();
              } else {
                void startPttKeyCapture(opts.target, (spec, tgt) => {
                  const label = tgt === "live_toggle" ? "实时对话开关" : "按住说话";
                  voiceNotice.set({ ok: true, text: `${label}已设为：${spec.label}` });
                });
              }
            }}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 4.5,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: isCapturingThis() ? theme().bgPillActive : theme().bgPillSubtle,
              borderWidth: isCapturingThis() ? 0.5 : 0,
              borderColor: isCapturingThis() ? theme().amber : "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgPillActive }}
          >
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                fontWeight: "500",
                color: isCapturingThis() ? theme().amber : theme().textPrimary,
              }}
            >
              {isCapturingThis() ? "请按下按键（Esc 取消）…" : opts.captureLabel}
            </Text>
          </Button>
        </View>

        {/* Bottom line: Compact quick presets */}
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
          <Each of={opts.presets} key={(p) => p.label}>
            {(p) => {
              const isSel = () => isSameHotkey(opts.current(), p());
              return (
                <Button
                  onPress={() => applyPresetHotkey(opts.target, p())}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 6,
                    borderCurve: "continuous",
                    backgroundColor: isSel() ? theme().bgPillActive : "transparent",
                    borderWidth: 0.5,
                    borderColor: isSel() ? theme().borderWindow : theme().dividerSoft,
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{
                    backgroundColor: isSel() ? theme().bgPillActive : theme().bgRowHover,
                  }}
                >
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 10.5,
                      fontWeight: isSel() ? "500" : "400",
                      color: isSel() ? theme().textPrimary : theme().textSecondary,
                    }}
                  >
                    {p().label}
                  </Text>
                </Button>
              );
            }}
          </Each>
        </View>
      </View>
    );
  };

  const renderProviderTab = (p: () => ProviderPreset) => {
    const isSelected = () => settings().activeProviderId === p().id;
    const hasKey = () => Boolean(settings().providers[p().id]?.apiKey.trim());
    return (
      <Button
        onPress={() => selectProvider(p())}
        style={{
          paddingHorizontal: 9,
          paddingVertical: 5,
          borderRadius: THEME.radiusControl,
          borderCurve: "continuous",
          backgroundColor: isSelected() ? theme().bgPillActive : "transparent",
          borderWidth: 0.5,
          borderColor: isSelected() ? theme().borderWindow : "transparent",
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          ...TRANSITION_FAST,
        }}
        hoverStyle={{
          backgroundColor: isSelected() ? theme().bgPillActive : theme().bgRowHover,
        }}
      >
        <If when={hasKey()}>
          <StatusDot color={theme().emerald} size={4.5} />
        </If>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 11.5,
            fontWeight: isSelected() ? "500" : "400",
            color: isSelected() ? theme().textPrimary : theme().textSecondary,
          }}
        >
          {p().shortName}
        </Text>
      </Button>
    );
  };

  const renderVoiceAndModelsSection = () => (
    <View>
      <GroupHeader title="语音与声纹" right="本地语音模型（中英混合）" />
      <View style={cardStyle()}>
        {/* Owner Voiceprint Lock */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 11,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
            <StatusDot
              color={
                voiceprintEnrolling()
                  ? theme().emerald
                  : voiceprintStatus().enrolled && settings().voiceprintLockEnabled
                    ? theme().emerald
                    : theme().textMuted
              }
              size={5}
              pulse={voiceprintEnrolling()}
            />
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
              {voiceprintEnrolling() ? `声纹录入中（${voiceprintCountdown()}s）` : "声纹锁定"}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <If when={voiceprintStatus().enrolled && !voiceprintEnrolling()}>
              <Button
                onPress={() => {
                  const next = !settings().voiceprintLockEnabled;
                  void saveSettings({ ...settings(), voiceprintLockEnabled: next }).then(() =>
                    syncVoiceFrontEndConfig(),
                  );
                  playSfx("confirm");
                }}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: settings().voiceprintLockEnabled
                    ? theme().bgPillActive
                    : "transparent",
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{ backgroundColor: theme().bgPillActive }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11,
                    color: settings().voiceprintLockEnabled
                      ? theme().textPrimary
                      : theme().textMuted,
                  }}
                >
                  {settings().voiceprintLockEnabled ? "已锁定" : "未锁定"}
                </Text>
              </Button>
            </If>

            <Button
              onPress={() => void toggleVoiceprintEnrollment()}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 4.5,
                borderRadius: THEME.radiusControl,
                borderCurve: "continuous",
                backgroundColor: voiceprintEnrolling()
                  ? theme().bgPillActive
                  : theme().bgPillSubtle,
                ...TRANSITION_FAST,
              }}
              hoverStyle={{ backgroundColor: theme().bgPillActive }}
            >
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11,
                  fontWeight: "500",
                  color: voiceprintEnrolling() ? theme().emerald : theme().textPrimary,
                }}
              >
                {voiceprintEnrolling()
                  ? "完成"
                  : voiceprintStatus().enrolled
                    ? "重录"
                    : "录制声纹"}
              </Text>
            </Button>

            <If when={voiceprintStatus().enrolled && !voiceprintEnrolling()}>
              <Button
                onPress={() => void removeVoiceprint()}
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 4.5,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: "transparent",
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{ backgroundColor: theme().roseBg }}
              >
                <SvgIcon src={trashIcon} size={11} color={theme().textMuted} />
              </Button>
            </If>
          </View>
        </View>

        {/* Auto-speak reply toggle */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 11,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <SvgIcon src={volumeIcon} size={12} color={theme().textMuted} />
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
              自动语音回复
            </Text>
          </View>
          <Button
            disabled={!isTtsReady()}
            onPress={() =>
              void saveSettings({
                ...settings(),
                voiceAutoSpeak: !settings().voiceAutoSpeak,
              })
            }
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 8,
              paddingVertical: 3.5,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              opacity: isTtsReady() ? 1 : 0.6,
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: isTtsReady() ? theme().bgRowHover : "transparent" }}
          >
            <StatusDot
              color={
                isTtsReady() && settings().voiceAutoSpeak ? theme().emerald : theme().textMuted
              }
              size={4.5}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                color:
                  isTtsReady() && settings().voiceAutoSpeak
                    ? theme().textPrimary
                    : theme().textMuted,
              }}
            >
              {!isTtsReady()
                ? "需先下载 Qwen3-TTS"
                : settings().voiceAutoSpeak
                  ? "已开启"
                  : "已关闭"}
            </Text>
          </Button>
        </View>

        {/* Qwen3-ASR 0.6B */}
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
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
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <SvgIcon src={micIcon} size={12} color={theme().textMuted} />
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 12,
                    fontWeight: "500",
                    color: theme().textPrimary,
                  }}
                >
                  Qwen3-ASR 0.6B
                </Text>
                <StatusDot
                  color={
                    voiceStatus().asr.status === "ready"
                      ? theme().emerald
                      : voiceStatus().asr.status === "downloading"
                        ? theme().amber
                        : voiceStatus().asr.status === "error"
                          ? theme().rose
                          : theme().textMuted
                  }
                  size={4.5}
                  pulse={voiceStatus().asr.status === "downloading"}
                />
              </View>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                {voiceStatus().asr.status === "downloading"
                  ? voiceStatus().asr.currentFile.startsWith("正在")
                    ? voiceStatus().asr.currentFile
                    : [
                        `下载中 ${Math.round(voiceStatus().asr.progress * 100)}%`,
                        formatSpeed(voiceStatus().asr.speedBytesPerSec),
                        voiceStatus().asr.sourceLabel,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                  : voiceStatus().asr.status === "ready"
                    ? `语音听写已就绪 · ${formatBytes(voiceStatus().asr.downloadedBytes)}`
                    : voiceStatus().asr.status === "error"
                      ? voiceStatus().asr.error || "下载失败，请重试"
                      : `语音听写 · 约 ${formatBytes(voiceStatus().asr.totalBytes)}`}
              </Text>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <If
                when={
                  voiceStatus().asr.status === "not_downloaded" ||
                  voiceStatus().asr.status === "error"
                }
              >
                <Button
                  onPress={() => void downloadVoiceModel("asr")}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: theme().bgPillSubtle,
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgPillActive }}
                >
                  <SvgIcon src={downloadIcon} size={11} color={theme().textPrimary} />
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      fontWeight: "500",
                      color: theme().textPrimary,
                    }}
                  >
                    下载
                  </Text>
                </Button>
              </If>
              <If when={voiceStatus().asr.status === "downloading"}>
                <Button
                  onPress={() => void cancelVoiceDownload("asr")}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: theme().roseBg,
                    ...TRANSITION_FAST,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().rose }}>取消</Text>
                </Button>
              </If>
              <If when={voiceStatus().asr.status === "ready"}>
                <Button
                  onPress={() => void deleteVoiceModel("asr")}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: "transparent",
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().roseBg }}
                >
                  <SvgIcon src={trashIcon} size={11} color={theme().textMuted} />
                  <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>删除</Text>
                </Button>
              </If>
            </View>
          </View>

          <If when={voiceStatus().asr.status === "downloading"}>
            <HairlineProgress
              total={100}
              filled={Math.max(2, Math.round(voiceStatus().asr.progress * 100))}
              color={theme().textPrimary}
            />
          </If>
        </View>

        {/* Qwen3-TTS 1.7B CustomVoice 8-bit */}
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 8,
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
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <SvgIcon src={volumeIcon} size={12} color={theme().textMuted} />
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 12,
                    fontWeight: "500",
                    color: theme().textPrimary,
                  }}
                >
                  Qwen3-TTS 1.7B CustomVoice 8-bit
                </Text>
                <StatusDot
                  color={
                    voiceStatus().tts.status === "ready"
                      ? theme().emerald
                      : voiceStatus().tts.status === "downloading"
                        ? theme().amber
                        : voiceStatus().tts.status === "error"
                          ? theme().rose
                          : theme().textMuted
                  }
                  size={4.5}
                  pulse={voiceStatus().tts.status === "downloading"}
                />
              </View>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                {voiceStatus().tts.status === "downloading"
                  ? voiceStatus().tts.currentFile.startsWith("正在")
                    ? voiceStatus().tts.currentFile
                    : [
                        `下载中 ${Math.round(voiceStatus().tts.progress * 100)}%`,
                        formatSpeed(voiceStatus().tts.speedBytesPerSec),
                        voiceStatus().tts.sourceLabel,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                  : voiceStatus().tts.status === "ready"
                    ? `语音朗读已就绪 · ${formatBytes(voiceStatus().tts.downloadedBytes)}`
                    : voiceStatus().tts.status === "error"
                      ? voiceStatus().tts.error || "下载失败，请重试"
                      : `语音朗读 · 约 ${formatBytes(voiceStatus().tts.totalBytes)}`}
              </Text>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <If
                when={
                  voiceStatus().tts.status === "not_downloaded" ||
                  voiceStatus().tts.status === "error"
                }
              >
                <Button
                  onPress={() => void downloadVoiceModel("tts")}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: theme().bgPillSubtle,
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgPillActive }}
                >
                  <SvgIcon src={downloadIcon} size={11} color={theme().textPrimary} />
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      fontWeight: "500",
                      color: theme().textPrimary,
                    }}
                  >
                    下载
                  </Text>
                </Button>
              </If>
              <If when={voiceStatus().tts.status === "downloading"}>
                <Button
                  onPress={() => void cancelVoiceDownload("tts")}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: theme().roseBg,
                    ...TRANSITION_FAST,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().rose }}>取消</Text>
                </Button>
              </If>
              <If when={voiceStatus().tts.status === "ready"}>
                <If when={voiceStatus().voices.length > 0}>
                  <Select
                    value={settings().ttsVoice}
                    items={voiceStatus().voices.map((v) => ({
                      value: v.id,
                      title: `${v.label} · ${v.note}`,
                    }))}
                    onChange={({ value }) => {
                      if (value) {
                        playSfx("confirm");
                        void saveSettings({ ...settings(), ttsVoice: value });
                      }
                    }}
                    align="end"
                    offset={6}
                    popupStyle={{
                      backgroundColor: theme().bgPopup,
                      borderRadius: THEME.radiusRow,
                      borderCurve: "continuous",
                      borderWidth: 0.5,
                      borderColor: theme().borderWindow,
                      padding: 6,
                      width: 224,
                      minWidth: 224,
                    }}
                    itemStyle={{
                      ...TEXT_BASE,
                      fontSize: 12,
                      numberOfLines: 1,
                      color: theme().textPrimary,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: THEME.radiusControl,
                      borderCurve: "continuous",
                    }}
                    trigger={
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 5,
                          paddingHorizontal: 9,
                          paddingVertical: 4.5,
                          borderRadius: THEME.radiusControl,
                          borderCurve: "continuous",
                          backgroundColor: theme().bgPillSubtle,
                        }}
                      >
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 11,
                            numberOfLines: 1,
                            color: theme().textPrimary,
                          }}
                        >
                          {voiceStatus().voices.find((v) => v.id === settings().ttsVoice)?.label ??
                            settings().ttsVoice}
                        </Text>
                        <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textMuted }}>
                          ▾
                        </Text>
                      </View>
                    }
                  />
                </If>
                <Button
                  onPress={() =>
                    void speakTextIfReady(
                      TTS_PREVIEW_STORY,
                      true,
                      undefined,
                      TTS_PREVIEW_INSTRUCT,
                    )
                  }
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4.5,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: theme().bgPillSubtle,
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgPillActive }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textPrimary }}>
                    试听
                  </Text>
                </Button>
                <Button
                  onPress={() => void deleteVoiceModel("tts")}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 7,
                    paddingVertical: 4.5,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: "transparent",
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().roseBg }}
                >
                  <SvgIcon src={trashIcon} size={11} color={theme().textMuted} />
                </Button>
              </If>
            </View>
          </View>

          <If when={voiceStatus().tts.status === "downloading"}>
            <HairlineProgress
              total={100}
              filled={Math.max(2, Math.round(voiceStatus().tts.progress * 100))}
              color={theme().textPrimary}
            />
          </If>
        </View>
      </View>
    </View>
  );

  const renderModelSection = () => (
    <View>
      <GroupHeader title="模型与服务商" right={active().preset.protocol} />
      <View style={cardStyle()}>
        {/* Provider Selector Grid */}
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ gap: 5 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
              海外主流厂家
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
              <Each of={overseas()} key={(p) => p.id}>
                {(p) => renderProviderTab(p)}
              </Each>
            </View>
          </View>

          <View style={{ gap: 5 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
              国内厂家 & 自定义
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
              <Each of={domestic()} key={(p) => p.id}>
                {(p) => renderProviderTab(p)}
              </Each>
            </View>
          </View>
        </View>

        {/* Active Provider Header */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 12.5,
              fontWeight: "600",
              color: theme().textPrimary,
            }}
          >
            {active().preset.name}
          </Text>
          <If when={Boolean(active().preset.realtimeProtocol)}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <StatusDot color={theme().emerald} size={4.5} />
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                支持实时对话
              </Text>
            </View>
          </If>
        </View>

        {/* API Key */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 14,
            paddingVertical: 10,
            gap: 10,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ width: 82, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <SvgIcon src={keyIcon} size={12} color={theme().textMuted} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>API Key</Text>
          </View>
          <Input
            masked
            value={active().creds.apiKey}
            onChange={({ value }) => updateActiveCredentials({ apiKey: value })}
            placeholder={active().preset.keyHint}
            style={{
              ...TEXT_BASE,
              flex: 1,
              fontSize: 12,
              color: theme().textPrimary,
              placeholderColor: theme().textFaint,
              caretColor: theme().textPrimary,
              paddingVertical: 2,
              backgroundColor: "transparent",
            }}
          />
        </View>

        {/* Model + Presets */}
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 10,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ width: 82, flexDirection: "row", alignItems: "center", gap: 6 }}>
              <SvgIcon src={sparkIcon} size={12} color={theme().textMuted} />
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>模型</Text>
            </View>
            <Input
              value={active().creds.model}
              onChange={({ value }) => updateActiveCredentials({ model: value })}
              placeholder={active().preset.defaultModel || "模型 ID"}
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 12,
                color: theme().textPrimary,
                placeholderColor: theme().textFaint,
                caretColor: theme().textPrimary,
                paddingVertical: 2,
                backgroundColor: "transparent",
              }}
            />
          </View>

          <If when={active().preset.models.length > 0}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, paddingLeft: 92 }}>
              <Each of={active().preset.models} key={(m) => m}>
                {(m) => {
                  const selected = () => active().creds.model === m();
                  return (
                    <Button
                      onPress={() =>
                        updateActiveCredentials({
                          model: m(),
                          visionEnabled: isVisionModel(m()),
                        })
                      }
                      style={{
                        paddingHorizontal: 7,
                        paddingVertical: 3,
                        borderRadius: 6,
                        borderCurve: "continuous",
                        backgroundColor: selected() ? theme().bgPillActive : "transparent",
                        borderWidth: 0.5,
                        borderColor: selected() ? theme().borderWindow : theme().dividerSoft,
                        ...TRANSITION_FAST,
                      }}
                      hoverStyle={{
                        backgroundColor: selected() ? theme().bgPillActive : theme().bgRowHover,
                      }}
                    >
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          color: selected() ? theme().textPrimary : theme().textMuted,
                        }}
                      >
                        {m()}
                      </Text>
                    </Button>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>

        {/* Realtime Model + Presets */}
        <If when={Boolean(active().preset.realtimeProtocol)}>
          <View
            style={{
              paddingHorizontal: 14,
              paddingVertical: 10,
              gap: 8,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ width: 82, flexDirection: "row", alignItems: "center", gap: 6 }}>
                <SvgIcon src={activityIcon} size={12} color={theme().emerald} />
                <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                  实时模型
                </Text>
              </View>
              <Input
                value={active().creds.realtimeModel}
                onChange={({ value }) => updateActiveCredentials({ realtimeModel: value })}
                placeholder={active().preset.defaultRealtimeModel || "实时模型 ID"}
                style={{
                  ...TEXT_BASE,
                  flex: 1,
                  fontSize: 12,
                  color: theme().textPrimary,
                  placeholderColor: theme().textFaint,
                  caretColor: theme().textPrimary,
                  paddingVertical: 2,
                  backgroundColor: "transparent",
                }}
              />
            </View>

            <If when={(active().preset.realtimeModels?.length ?? 0) > 0}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, paddingLeft: 92 }}>
                <Each of={active().preset.realtimeModels ?? []} key={(m) => m}>
                  {(m) => {
                    const selected = () => active().creds.realtimeModel === m();
                    return (
                      <Button
                        onPress={() => updateActiveCredentials({ realtimeModel: m() })}
                        style={{
                          paddingHorizontal: 7,
                          paddingVertical: 3,
                          borderRadius: 6,
                          borderCurve: "continuous",
                          backgroundColor: selected() ? theme().bgPillActive : "transparent",
                          borderWidth: 0.5,
                          borderColor: selected() ? theme().borderWindow : theme().dividerSoft,
                          ...TRANSITION_FAST,
                        }}
                        hoverStyle={{
                          backgroundColor: selected() ? theme().bgPillActive : theme().bgRowHover,
                        }}
                      >
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 10.5,
                            color: selected() ? theme().textPrimary : theme().textMuted,
                          }}
                        >
                          {m()}
                        </Text>
                      </Button>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
        </If>

        {/* Base URL */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 14,
            paddingVertical: 10,
            gap: 10,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ width: 82, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <SvgIcon src={linkIcon} size={12} color={theme().textMuted} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>Base URL</Text>
          </View>
          <Input
            value={active().creds.baseUrl}
            onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
            placeholder={active().preset.defaultBaseUrl}
            style={{
              ...TEXT_BASE,
              flex: 1,
              fontSize: 11.5,
              color: theme().textSecondary,
              placeholderColor: theme().textFaint,
              caretColor: theme().textPrimary,
              paddingVertical: 2,
              backgroundColor: "transparent",
            }}
          />
        </View>

        {/* Vision toggle */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <SvgIcon src={eyeIcon} size={12} color={theme().textMuted} />
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>视觉识图</Text>
          </View>
          <Button
            onPress={() =>
              updateActiveCredentials({ visionEnabled: !active().creds.visionEnabled })
            }
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 8,
              paddingVertical: 3.5,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <StatusDot
              color={active().creds.visionEnabled ? theme().emerald : theme().textMuted}
              size={4.5}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                color: active().creds.visionEnabled ? theme().textPrimary : theme().textMuted,
              }}
            >
              {active().creds.visionEnabled ? "已开启" : "仅文本"}
            </Text>
          </Button>
        </View>
      </View>
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      {/* Flush draggable Header */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 11,
          borderBottomWidth: 1,
          borderColor: theme().divider,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Button
            onPress={() => {
              playSfx("back");
              props.onBack();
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
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>返回</Text>
          </Button>
          <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textFaint }}>/</Text>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 12.5,
              fontWeight: "600",
              color: theme().textPrimary,
            }}
          >
            设置
          </Text>
        </View>
        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted, paddingRight: 6 }}>
          本地存储
        </Text>
      </View>

      {/* Clean Grouped Frosted Card Layout */}
      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
          {/* Section 1: Unified Dual Voice Hotkeys */}
          <View>
            <GroupHeader
              title="语音快捷键"
              right={pttActive() ? "全局监听已就绪" : "需辅助功能权限"}
              dotColor={pttActive() ? theme().emerald : theme().amber}
            />
            <View style={cardStyle()}>
              {renderHotkeySlot({
                target: "live_toggle",
                icon: activityIcon,
                iconColor: () => theme().emerald,
                title: "实时对话开关",
                modeTag: "按一下开 / 关",
                captureLabel: "录制按键",
                enabled: () => settings().liveToggleEnabled,
                onToggleEnabled: () => {
                  const next = !settings().liveToggleEnabled;
                  setLiveToggleEnabled(next);
                  playSfx("confirm");
                  void syncPttConfig({ liveToggleEnabled: next });
                },
                current: () => settings().liveToggleHotkey,
                presets: LIVE_TOGGLE_HOTKEY_PRESETS,
                borderedBottom: true,
              })}
              {renderHotkeySlot({
                target: "ptt",
                icon: micIcon,
                iconColor: () => theme().textSecondary,
                title: "按住说话",
                modeTag: "按住说 / 松开发送",
                captureLabel: "录制自定义按键",
                enabled: () => settings().pttEnabled,
                onToggleEnabled: () => {
                  const next = !settings().pttEnabled;
                  setPttEnabled(next);
                  playSfx("confirm");
                  void syncPttConfig({ pttEnabled: next });
                },
                current: () => settings().pttHotkey,
                presets: PTT_HOTKEY_PRESETS,
                borderedBottom: false,
              })}
            </View>
          </View>

          {/* Auto-Update Section prioritized at top when opened via "检查更新…" */}
          <If when={props.focusSection?.() === "update"}>
            <UpdateSettingsSection />
          </If>

          {/* Assistant Intelligence (Memory, Search, Skills, MCP) prioritized when opened via assistant pill */}
          <If when={props.focusSection?.() === "assistant"}>
            <View style={{ gap: 16 }}>
              <MemoryCompanionSettingsSection />
              <WebSearchSettingsSection />
              <SkillsAndMcpSettingsSection />
            </View>
          </If>

          {/* Sections 2 & 3: Voice & Models (reordered cleanly when focusSection === "voice") */}
          <View
            style={{
              flexDirection: props.focusSection?.() === "voice" ? "column-reverse" : "column",
              gap: 16,
            }}
          >
            {renderModelSection()}
            {renderVoiceAndModelsSection()}
          </View>

          {/* Assistant Intelligence & Auto-Update (standard placement) */}
          <If when={props.focusSection?.() !== "assistant"}>
            <View style={{ gap: 16 }}>
              <WebSearchSettingsSection />
              <MemoryCompanionSettingsSection />
              <SkillsAndMcpSettingsSection />
            </View>
          </If>

          <If when={props.focusSection?.() !== "update"}>
            <UpdateSettingsSection />
          </If>

          {/* Section 4: General Preferences */}
          <View>
            <GroupHeader title="通用" />
            <View style={cardStyle()}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingVertical: 11,
                  borderBottomWidth: 1,
                  borderColor: theme().dividerSoft,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                  <SvgIcon src={volumeIcon} size={12} color={theme().textMuted} />
                  <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                    交互与操作音效
                  </Text>
                </View>
                <Button
                  onPress={() => {
                    const next = !settings().soundEffectsEnabled;
                    setSoundEffectsEnabled(next);
                    syncSfxEnabled(next);
                    if (next) playSfx("confirm");
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 3.5,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: "transparent",
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgRowHover }}
                >
                  <StatusDot
                    color={settings().soundEffectsEnabled ? theme().emerald : theme().textMuted}
                    size={4.5}
                  />
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      color: settings().soundEffectsEnabled
                        ? theme().textPrimary
                        : theme().textMuted,
                    }}
                  >
                    {settings().soundEffectsEnabled ? "已开启" : "已关闭"}
                  </Text>
                </Button>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingVertical: 11,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                  <SvgIcon src={shieldIcon} size={12} color={theme().textMuted} />
                  <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                    鼠标移动自动暂停
                  </Text>
                </View>
                <Button
                  onPress={() => {
                    void saveSettings({
                      ...settings(),
                      mouseTakeoverGuard: !settings().mouseTakeoverGuard,
                    });
                    playSfx("confirm");
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 3.5,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: "transparent",
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgRowHover }}
                >
                  <StatusDot
                    color={settings().mouseTakeoverGuard ? theme().emerald : theme().textMuted}
                    size={4.5}
                  />
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      color: settings().mouseTakeoverGuard
                        ? theme().textPrimary
                        : theme().textMuted,
                    }}
                  >
                    {settings().mouseTakeoverGuard ? "开启" : "关闭"}
                  </Text>
                </Button>
              </View>
            </View>
          </View>
        </View>
      </Scroll>

      {/* Flush Bottom Action Footer */}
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
          gap: 12,
        }}
      >
        <Text
          style={{
            ...TEXT_BASE,
            flex: 1,
            fontSize: 11,
            paddingLeft: 6,
            numberOfLines: 1,
            color: testResult()
              ? testResult()?.ok
                ? theme().emerald
                : theme().rose
              : voiceNotice()
                ? voiceNotice()?.ok
                  ? theme().emerald
                  : theme().amber
                : theme().textMuted,
          }}
        >
          {testResult()?.text ?? voiceNotice()?.text ?? "自动保存"}
        </Text>

        <Button
          disabled={testing()}
          onPress={() => void runTest()}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 5,
            borderRadius: THEME.radiusRow,
            borderCurve: "continuous",
            backgroundColor: theme().ctaBg,
            opacity: testing() ? 0.6 : 1,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: theme().ctaBgHover }}
        >
          <Text style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "600", color: theme().ctaText }}>
            {testing() ? "测试中…" : "测试连接"}
          </Text>
        </Button>
      </View>
    </View>
  );
}
