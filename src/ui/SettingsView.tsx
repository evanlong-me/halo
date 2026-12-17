import { Scroll, signal, Text, View } from "nsh";
import { Button, Input, Select } from "nsh/base";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import activityIcon from "../../assets/icons/activity.svg";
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
  pttCapturing,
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
  isVisionModel,
  PROVIDERS,
  PTT_HOTKEY_PRESETS,
  saveSettings,
  setActiveProviderId,
  setPttEnabled,
  setPttHotkey,
  setSoundEffectsEnabled,
  settings,
  updateActiveCredentials,
  type ProviderPreset,
} from "../llm/providers";
import { HairlineProgress, SectionTitle, StatusDot, SvgIcon } from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

export interface SettingsViewProps {
  focusSection?: () => "model" | "voice";
  onBack: () => void;
}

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

  const renderProviderTab = (p: () => ProviderPreset) => {
    const isSelected = () => settings().activeProviderId === p().id;
    const hasKey = () => Boolean(settings().providers[p().id]?.apiKey.trim());
    return (
      <Button
        onPress={() => selectProvider(p())}
        style={{
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: THEME.radiusControl,
          borderCurve: "continuous",
          backgroundColor: isSelected() ? theme().bgPillActive : "transparent",
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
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

      {/* Containerless full-bleed inspector body */}
      <Scroll style={{ flex: 1 }}>
        <View
          style={{
            flexDirection: props.focusSection?.() === "voice" ? "column-reverse" : "column",
          }}
        >
        <View>
        {/* Provider selectors */}
        <View
          style={{
            paddingBottom: 14,
            borderBottomWidth: 1,
            borderColor: theme().divider,
          }}
        >
          <SectionTitle text="海外主流厂家" />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 14 }}>
            <Each of={overseas()} key={(p) => p.id}>
              {(p) => renderProviderTab(p)}
            </Each>
          </View>

          <SectionTitle text="国内厂家 & 自定义" />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 14 }}>
            <Each of={domestic()} key={(p) => p.id}>
              {(p) => renderProviderTab(p)}
            </Each>
          </View>
        </View>

        {/* Active provider inline key-value rows */}
        <View style={{ borderBottomWidth: 1, borderColor: theme().divider }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 18,
              paddingVertical: 12,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 13,
                fontWeight: "600",
                color: theme().textPrimary,
              }}
            >
              {active().preset.name}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
              {active().preset.protocol}
            </Text>
          </View>

          {/* API Key inline row */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 18,
              paddingVertical: 12,
              gap: 12,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <View style={{ width: 92, flexDirection: "row", alignItems: "center", gap: 7 }}>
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

          {/* Model inline row + quick presets */}
          <View
            style={{
              paddingHorizontal: 18,
              paddingVertical: 12,
              gap: 10,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <View style={{ width: 92, flexDirection: "row", alignItems: "center", gap: 7 }}>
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
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingLeft: 104 }}>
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
                          borderRadius: THEME.radiusControl,
                          borderCurve: "continuous",
                          backgroundColor: selected() ? theme().bgPillActive : "transparent",
                          ...TRANSITION_FAST,
                        }}
                        hoverStyle={{
                          backgroundColor: selected() ? theme().bgPillActive : theme().bgRowHover,
                        }}
                      >
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 11,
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

          {/* Realtime Model inline row (shown when provider supports WebSocket Realtime) */}
          <If when={Boolean(active().preset.realtimeProtocol)}>
            <View
              style={{
                paddingHorizontal: 18,
                paddingVertical: 12,
                gap: 10,
                borderBottomWidth: 1,
                borderColor: theme().dividerSoft,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View style={{ width: 92, flexDirection: "row", alignItems: "center", gap: 7 }}>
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
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingLeft: 104 }}>
                  <Each of={active().preset.realtimeModels ?? []} key={(m) => m}>
                    {(m) => {
                      const selected = () => active().creds.realtimeModel === m();
                      return (
                        <Button
                          onPress={() => updateActiveCredentials({ realtimeModel: m() })}
                          style={{
                            paddingHorizontal: 7,
                            paddingVertical: 3,
                            borderRadius: THEME.radiusControl,
                            borderCurve: "continuous",
                            backgroundColor: selected() ? theme().bgPillActive : "transparent",
                            ...TRANSITION_FAST,
                          }}
                          hoverStyle={{
                            backgroundColor: selected() ? theme().bgPillActive : theme().bgRowHover,
                          }}
                        >
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 11,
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

              {/* Hybrid Realtime Voice + Specialist Control Model toggle */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingTop: 4,
                  gap: 10,
                }}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>
                    实时 + 操控双模型协同
                  </Text>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 10.5,
                      color: theme().textFaint,
                      numberOfLines: 1,
                    }}
                  >
                    实时模型负责语音交互，复杂点击与操控自动交给 {active().creds.model || active().preset.defaultModel}
                  </Text>
                </View>
                <Button
                  onPress={() => {
                    void saveSettings({
                      ...settings(),
                      hybridRealtimeControl: !settings().hybridRealtimeControl,
                    });
                    playSfx("confirm");
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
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
                    color={settings().hybridRealtimeControl ? theme().emerald : theme().textMuted}
                    size={5}
                  />
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      color: settings().hybridRealtimeControl
                        ? theme().textPrimary
                        : theme().textMuted,
                    }}
                  >
                    {settings().hybridRealtimeControl ? "已开启" : "已关闭"}
                  </Text>
                </Button>
              </View>
            </View>
          </If>

          {/* Base URL inline row */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 18,
              paddingVertical: 12,
              gap: 12,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <View style={{ width: 92, flexDirection: "row", alignItems: "center", gap: 7 }}>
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

          {/* Vision toggle row */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 18,
              paddingVertical: 11,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <SvgIcon src={eyeIcon} size={12} color={theme().textMuted} />
              <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                视觉识图
              </Text>
            </View>
            <Button
              onPress={() =>
                updateActiveCredentials({ visionEnabled: !active().creds.visionEnabled })
              }
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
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
                color={active().creds.visionEnabled ? theme().emerald : theme().textMuted}
                size={5}
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11.5,
                  color: active().creds.visionEnabled ? theme().textPrimary : theme().textMuted,
                }}
              >
                {active().creds.visionEnabled ? "已开启" : "仅文本"}
              </Text>
            </Button>
          </View>
        </View>
        </View>

        {/* Local bilingual voice models (on-demand download, never auto-downloaded) */}
        <View style={{ borderBottomWidth: 1, borderColor: theme().divider }}>
          <SectionTitle text="本地语音模型（中英混合）" right="默认不自动下载" />

          {/* Qwen3-ASR 0.6B (STT) */}
          <View
            style={{
              paddingHorizontal: 18,
              paddingVertical: 12,
              gap: 8,
              borderTopWidth: 1,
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
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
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
                          ? theme().textPrimary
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
                        : `语音听写（听）· 约 ${formatBytes(voiceStatus().asr.totalBytes)}，下载后可用`}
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

          {/* Qwen3-TTS 1.7B CustomVoice 8-bit (TTS — identical description format as ASR; voice selector appears only after download) */}
          <View
            style={{
              paddingHorizontal: 18,
              paddingVertical: 12,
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
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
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
                          ? theme().textPrimary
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
                        : `语音朗读（说）· 约 ${formatBytes(voiceStatus().tts.totalBytes)}，下载后可用`}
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
                            paddingHorizontal: 10,
                            paddingVertical: 5,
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
                            {voiceStatus().voices.find((v) => v.id === settings().ttsVoice)
                              ?.label ?? settings().ttsVoice}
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
                      paddingHorizontal: 10,
                      paddingVertical: 5,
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
                      paddingVertical: 5,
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

          {/* Auto-speak reply toggle (gated on Qwen3-TTS being downloaded) */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 18,
              paddingVertical: 11,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <SvgIcon src={volumeIcon} size={12} color={theme().textMuted} />
              <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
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
                gap: 6,
                paddingHorizontal: 8,
                paddingVertical: 4,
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
                size={5}
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11.5,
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

          {/* Pro Voice Input Front-End: Noise Suppression, Echo Ducking & Speaker Voiceprint Lock */}
          <View
            style={{
              paddingHorizontal: 18,
              paddingVertical: 14,
              gap: 11,
              borderTopWidth: 1,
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
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                  <SvgIcon src={shieldIcon} size={12} color={theme().emerald} />
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 12,
                      fontWeight: "500",
                      color: theme().textPrimary,
                    }}
                  >
                    语音防打断与降噪前端
                  </Text>
                </View>
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                  6 层防护：95Hz–4.8kHz 语音带通 + 敲击脉冲拦截 + 回声避让 + 持续人声门控
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Button
                  onPress={() => {
                    const nextStrict = settings().voiceStrictness === "strict" ? "standard" : "strict";
                    void saveSettings({ ...settings(), voiceStrictness: nextStrict }).then(() =>
                      syncVoiceFrontEndConfig(),
                    );
                    playSfx("confirm");
                  }}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: theme().bgPillSubtle,
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: theme().bgPillActive }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textSecondary }}>
                    {settings().voiceStrictness === "strict" ? "严格模式" : "标准模式"}
                  </Text>
                </Button>
                <Button
                  onPress={() => {
                    const next = !settings().voiceNoiseSuppression;
                    void saveSettings({ ...settings(), voiceNoiseSuppression: next }).then(() =>
                      syncVoiceFrontEndConfig(),
                    );
                    playSfx("confirm");
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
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
                    color={settings().voiceNoiseSuppression ? theme().emerald : theme().textMuted}
                    size={5}
                  />
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      color: settings().voiceNoiseSuppression
                        ? theme().textPrimary
                        : theme().textMuted,
                    }}
                  >
                    {settings().voiceNoiseSuppression ? "已开启" : "已关闭"}
                  </Text>
                </Button>
              </View>
            </View>

            {/* Speaking Anti-Interrupt Mode row */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: THEME.radiusRow,
                borderCurve: "continuous",
                backgroundColor: theme().bgSubtleSurface,
                borderWidth: 0.5,
                borderColor: theme().divider,
                gap: 10,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "500", color: theme().textPrimary }}>
                  播报期间防误打断模式
                </Text>
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                  {settings().voiceSpeakingMuteMic
                    ? "播报免打断：Halo 说话期间静默收音，100% 杜绝杂音打断（按热键可随时打断）"
                    : "智能防误打断：3.2x 回声装甲 + 320ms 持续近场人声才允许打断"}
                </Text>
              </View>
              <Button
                onPress={() => {
                  const next = !settings().voiceSpeakingMuteMic;
                  void saveSettings({ ...settings(), voiceSpeakingMuteMic: next }).then(() =>
                    syncVoiceFrontEndConfig(),
                  );
                  playSfx("confirm");
                }}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: settings().voiceSpeakingMuteMic
                    ? theme().bgPillActive
                    : theme().bgPillSubtle,
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{ backgroundColor: theme().bgPillActive }}
              >
                <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: theme().textPrimary }}>
                  {settings().voiceSpeakingMuteMic ? "播报免打断" : "智能装甲"}
                </Text>
              </Button>
            </View>

            {/* Speaker Voiceprint Lock (声纹锁定) */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 12,
                paddingVertical: 9,
                borderRadius: THEME.radiusRow,
                borderCurve: "continuous",
                backgroundColor: theme().bgSubtleSurface,
                borderWidth: 0.5,
                borderColor: theme().divider,
                gap: 10,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <StatusDot
                    color={
                      voiceprintEnrolling()
                        ? theme().rose
                        : voiceprintStatus().enrolled && settings().voiceprintLockEnabled
                          ? theme().emerald
                          : theme().textMuted
                    }
                    size={5}
                  />
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11.5,
                      fontWeight: "500",
                      color: theme().textPrimary,
                    }}
                  >
                    声纹锁定（仅响应你的声音）
                  </Text>
                </View>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10.5,
                    color: theme().textFaint,
                    numberOfLines: 1,
                  }}
                >
                  {voiceprintEnrolling()
                    ? `正在录制（剩余 ${voiceprintCountdown()}s）请清晰朗读：「你好 Halo，请记住我的声音」`
                    : voiceprintStatus().enrolled
                      ? `本地已录入（${voiceprintStatus().voicedFrames} 帧人声${voiceprintStatus().f0MeanHz > 60 ? ` · ${Math.round(voiceprintStatus().f0MeanHz)}Hz` : ""}）· 声纹+基频双因子锁定`
                      : "未录入声纹 · 需先录制 4 秒本人声音，才能开启声纹锁定"}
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
                    paddingVertical: 5,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: voiceprintEnrolling()
                      ? theme().roseBg
                      : theme().bgPillSubtle,
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{
                    backgroundColor: voiceprintEnrolling()
                      ? theme().roseBgHover
                      : theme().bgPillActive,
                  }}
                >
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      fontWeight: "500",
                      color: voiceprintEnrolling() ? theme().rose : theme().textPrimary,
                    }}
                  >
                    {voiceprintEnrolling()
                      ? "停止录制"
                      : voiceprintStatus().enrolled
                        ? "重录声纹"
                        : "录制声纹"}
                  </Text>
                </Button>

                <If when={voiceprintStatus().enrolled && !voiceprintEnrolling()}>
                  <Button
                    onPress={() => void removeVoiceprint()}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 5,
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
          </View>

          {/* Global Push-to-Talk Hotkey customization (Clean 3-tier layout, Default: Right Option) */}
          <View
            style={{
              paddingHorizontal: 18,
              paddingVertical: 14,
              gap: 11,
              borderTopWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            {/* Row 1: Title + clean Enable/Disable switch */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <SvgIcon src={micIcon} size={12.5} color={theme().textMuted} />
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 12,
                    fontWeight: "500",
                    color: theme().textPrimary,
                  }}
                >
                  全局按住说话 (Push-to-Talk)
                </Text>
              </View>
              <Button
                onPress={() => {
                  const next = !settings().pttEnabled;
                  setPttEnabled(next);
                  playSfx("confirm");
                  if (next) void syncPttConfig();
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: settings().pttEnabled ? theme().bgPillSubtle : "transparent",
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{ backgroundColor: theme().bgPillActive }}
              >
                <StatusDot
                  color={
                    settings().pttEnabled
                      ? pttActive()
                        ? theme().emerald
                        : theme().amber
                      : theme().textMuted
                  }
                  size={5}
                />
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11,
                    color: settings().pttEnabled ? theme().textPrimary : theme().textMuted,
                  }}
                >
                  {!settings().pttEnabled
                    ? "已关闭"
                    : pttActive()
                      ? "已启用"
                      : "需辅助功能"}
                </Text>
              </Button>
            </View>

            {/* Row 2: Dedicated current hotkey card + custom record button */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 12,
                paddingVertical: 9,
                borderRadius: THEME.radiusRow,
                borderCurve: "continuous",
                backgroundColor: theme().bgSubtleSurface,
                borderWidth: 0.5,
                borderColor: theme().divider,
                gap: 10,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                  当前按键
                </Text>
                <View
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 3,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: theme().bgPillActive,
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
                    {settings().pttHotkey.label}
                  </Text>
                </View>
              </View>

              <Button
                onPress={() => {
                  if (pttCapturing()) {
                    void cancelPttKeyCapture();
                  } else {
                    void startPttKeyCapture((spec) => {
                      voiceNotice.set({ ok: true, text: `按住说话热键已设为：${spec.label}` });
                    });
                  }
                }}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: pttCapturing() ? theme().roseBg : theme().bgPillSubtle,
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{
                  backgroundColor: pttCapturing() ? theme().roseBgHover : theme().bgPillActive,
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11,
                    fontWeight: "500",
                    color: pttCapturing() ? theme().rose : theme().textPrimary,
                  }}
                >
                  {pttCapturing() ? "请按下按键（Esc 取消）…" : "录制自定义按键"}
                </Text>
              </Button>
            </View>

            {/* Row 3: Clean horizontal quick presets */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                预设
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, flex: 1 }}>
                <Each of={PTT_HOTKEY_PRESETS} key={(p) => p.label}>
                  {(p) => {
                    const isSel = () =>
                      settings().pttHotkey.mode === p().mode &&
                      settings().pttHotkey.keyCode === p().keyCode &&
                      settings().pttHotkey.modifiers === p().modifiers;
                    return (
                      <Button
                        onPress={() => {
                          setPttHotkey(p());
                          playSfx("confirm");
                          void syncPttConfig(p());
                        }}
                        style={{
                          paddingHorizontal: 9,
                          paddingVertical: 4,
                          borderRadius: THEME.radiusControl,
                          borderCurve: "continuous",
                          backgroundColor: isSel() ? theme().bgPillActive : theme().bgSubtleSurface,
                          ...TRANSITION_FAST,
                        }}
                        hoverStyle={{
                          backgroundColor: isSel() ? theme().bgPillActive : theme().bgRowHover,
                        }}
                      >
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 11,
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
          </View>
        </View>
        </View>

        {/* Agent behavior inline rows */}
        <View style={{ paddingBottom: 6 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 18,
              paddingVertical: 11,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <SvgIcon src={volumeIcon} size={12} color={theme().textMuted} />
              <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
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
                gap: 6,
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
                color={settings().soundEffectsEnabled ? theme().emerald : theme().textMuted}
                size={5}
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11.5,
                  color: settings().soundEffectsEnabled ? theme().textPrimary : theme().textMuted,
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
              paddingHorizontal: 18,
              paddingVertical: 11,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <SvgIcon src={shieldIcon} size={12} color={theme().textMuted} />
              <View style={{ gap: 1 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                  鼠标移动自动暂停
                </Text>
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                  默认关闭，移动鼠标不中断任务（仅按停止/退出键终止）
                </Text>
              </View>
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
                gap: 6,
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
                color={settings().mouseTakeoverGuard ? theme().emerald : theme().textMuted}
                size={5}
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11.5,
                  color: settings().mouseTakeoverGuard ? theme().textPrimary : theme().textMuted,
                }}
              >
                {settings().mouseTakeoverGuard ? "开启" : "关闭"}
              </Text>
            </Button>
          </View>
        </View>
      </Scroll>

      {/* Flush Raycast bottom Action Footer */}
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
