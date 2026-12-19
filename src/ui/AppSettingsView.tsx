import { Scroll, Text, View } from "nsh";
import { Select } from "nsh/base";
import downloadIcon from "../../assets/icons/download.svg";
import keyboardIcon from "../../assets/icons/keyboard.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import slidersIcon from "../../assets/icons/sliders.svg";
import trashIcon from "../../assets/icons/trash.svg";
import volumeIcon from "../../assets/icons/volume.svg";
import {
  accountState,
  formatOfflineGraceRemaining,
  refreshAccountHeartbeat,
  signOutDesktopAccount,
} from "../agent/account";
import {
  cancelPttKeyCapture,
  pttCapturingTarget,
  startPttKeyCapture,
  syncPttConfig,
} from "../agent/ptt";
import { playSfx, syncSfxEnabled } from "../agent/sfx";
import { getCurrentVersionSummary } from "../agent/updater";
import {
  cancelVoiceDownload,
  deleteVoiceModel,
  downloadVoiceModel,
  formatBytes,
  formatSpeed,
  getVoiceDialectProfile,
  isTtsReady,
  previewingVoiceId,
  previewLocalVoice,
  refreshVoiceStatus,
  voiceNotice,
  voiceStatus,
} from "../agent/voice";
import {
  formatHotkeySymbol,
  saveSettings,
  setAutoSpeakOutcome,
  setLiveToggleEnabled,
  setLocalTtsVoice,
  setPttEnabled,
  setSoundEffectsEnabled,
  settings,
} from "../llm/providers";
import type { PermissionItem, PttHotkeyConfig, VoiceHotkeyTarget } from "../native";
import { UpdateSettingsSection } from "./AssistantSettingsSections";
import {
  footerBarStyle,
  HairlineProgress,
  IconButton,
  Keycap,
  PageHeader,
  PillToggle,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  UIButton,
} from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

export type AppSettingsTab = "controls" | "audio" | "system";

export interface AppSettingsViewProps {
  activeTab: () => AppSettingsTab;
  onChangeTab: (tab: AppSettingsTab) => void;
  permissions: () => PermissionItem[];
  shortcutLabel: () => string;
  onOpenPermissions: () => void;
  onSwitchToAgentSettings: () => void;
  onBack: () => void;
}

export function AppSettingsView(props: AppSettingsViewProps) {
  void refreshVoiceStatus();
  const corePerms = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => corePerms().length || 4;
  const coreGranted = () => corePerms().filter((p) => p.status === "granted").length;

  const renderHotkeySlot = (opts: {
    target: VoiceHotkeyTarget;
    title: string;
    enabled: () => boolean;
    onToggleEnabled: () => void;
    current: () => PttHotkeyConfig;
    borderedBottom?: boolean;
  }) => {
    const isCapturing = () => pttCapturingTarget() === opts.target;
    return (
      <View
        style={{
          minHeight: 46,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 14,
          gap: 10,
          borderBottomWidth: opts.borderedBottom ? 1 : 0,
          borderColor: theme().dividerSoft,
          opacity: opts.enabled() ? 1 : 0.6,
          transitionProperty: "opacity",
          transitionDuration: "180ms",
          transitionTimingFunction: "ease-out",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 12,
              fontWeight: "500",
              color: theme().textPrimary,
            }}
          >
            {opts.title}
          </Text>
          <Keycap label={opts.current().label} />
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <UIButton
            label={isCapturing() ? "请按键…" : "自定义按键"}
            variant="secondary"
            size="md"
            active={isCapturing}
            tone={() => (isCapturing() ? "amber" : "default")}
            onPress={() => {
              if (isCapturing()) {
                void cancelPttKeyCapture();
              } else {
                void startPttKeyCapture(opts.target, (spec, tgt) => {
                  const name = tgt === "live_toggle" ? "实时对话" : "按住说话";
                  voiceNotice.set({
                    ok: true,
                    text: `${name}已设为 ${formatHotkeySymbol(spec.label)}`,
                  });
                });
              }
            }}
          />
          <PillToggle
            enabled={opts.enabled}
            onPress={opts.onToggleEnabled}
            onLabel="开启"
            offLabel="关闭"
          />
        </View>
      </View>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <PageHeader
        title="软件设置"
        onBack={props.onBack}
        switchLabel="Agent 设置"
        onSwitch={props.onSwitchToAgentSettings}
      />

      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 9,
          borderBottomWidth: 1,
          borderColor: theme().dividerSoft,
        }}
      >
        <SegmentedControl<AppSettingsTab>
          value={props.activeTab}
          onChange={props.onChangeTab}
          options={[
            { value: "controls", label: "操控" },
            { value: "audio", label: "语音" },
            { value: "system", label: "系统" },
          ]}
        />
      </View>

      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
          {/* Tab 1: Controls */}
          <If when={props.activeTab() === "controls"}>
            <View style={{ gap: 16 }}>
              <View>
                <SettingsGroupHeader title="操控行为" icon={slidersIcon} />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      minHeight: 46,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 6,
                      gap: 12,
                    }}
                  >
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        移动鼠标自动暂停
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                        你手动移动鼠标时，Halo 会自动停下当前操作
                      </Text>
                    </View>
                    <PillToggle
                      enabled={() => settings().mouseTakeoverGuard}
                      onPress={() => {
                        void saveSettings({
                          ...settings(),
                          mouseTakeoverGuard: !settings().mouseTakeoverGuard,
                        });
                        playSfx("confirm");
                      }}
                    />
                  </View>
                </View>
              </View>

              <View>
                <SettingsGroupHeader title="语音快捷键" icon={keyboardIcon} />
                <View style={settingsCardStyle()}>
                  {renderHotkeySlot({
                    target: "live_toggle",
                    title: "实时对话",
                    enabled: () => settings().liveToggleEnabled,
                    onToggleEnabled: () => {
                      const next = !settings().liveToggleEnabled;
                      setLiveToggleEnabled(next);
                      playSfx("confirm");
                      void syncPttConfig({ liveToggleEnabled: next });
                    },
                    current: () => settings().liveToggleHotkey,
                    borderedBottom: true,
                  })}
                  {renderHotkeySlot({
                    target: "ptt",
                    title: "按住说话",
                    enabled: () => settings().pttEnabled,
                    onToggleEnabled: () => {
                      const next = !settings().pttEnabled;
                      setPttEnabled(next);
                      playSfx("confirm");
                      void syncPttConfig({ pttEnabled: next });
                    },
                    current: () => settings().pttHotkey,
                    borderedBottom: false,
                  })}
                </View>
              </View>
            </View>
          </If>

          {/* Tab 2: Audio & Voice */}
          <If when={props.activeTab() === "audio"}>
            <View style={{ gap: 16 }}>
              <View>
                <SettingsGroupHeader title="声音与音色" icon={volumeIcon} />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      minHeight: 50,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      gap: 8,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        语音音色
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                        {isTtsReady()
                          ? getVoiceDialectProfile(settings().localTtsVoice).dialectLabel
                          : "请先下载下方「语音播报」"}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Select
                        value={settings().localTtsVoice}
                        items={(voiceStatus().voices.length > 0
                          ? voiceStatus().voices
                          : [
                              { id: "Vivian", label: "Vivian", note: "明亮普通话 · 女声" },
                              { id: "Eric", label: "Eric", note: "成都四川话 · 男声" },
                              { id: "Dylan", label: "Dylan", note: "北京话 · 男声" },
                              { id: "Serena", label: "Serena", note: "温柔普通话 · 女声" },
                              { id: "Uncle_Fu", label: "Uncle Fu", note: "沉稳普通话 · 男声" },
                            ]
                        ).map((v) => ({
                          value: v.id,
                          title: `${v.label} · ${v.note}`,
                        }))}
                        onChange={({ value }) => {
                          if (value) {
                            playSfx("confirm");
                            setLocalTtsVoice(value);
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
                              height: THEME.controlHeight,
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: 5,
                              paddingHorizontal: 10,
                              borderRadius: THEME.radiusControl,
                              borderCurve: "continuous",
                              backgroundColor: theme().bgPillSubtle,
                              borderWidth: 0.5,
                              borderColor: theme().dividerSoft,
                              ...TRANSITION_FAST,
                            }}
                            hoverStyle={{ backgroundColor: theme().bgPillActive }}
                          >
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 11.5,
                                numberOfLines: 1,
                                color: theme().textPrimary,
                              }}
                            >
                              {getVoiceDialectProfile(settings().localTtsVoice).label}
                            </Text>
                            <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textMuted }}>
                              ▾
                            </Text>
                          </View>
                        }
                      />
                      <UIButton
                        label={
                          previewingVoiceId() === settings().localTtsVoice && voiceStatus().speaking
                            ? "停止"
                            : "试听"
                        }
                        variant="secondary"
                        size="sm"
                        disabled={() => !isTtsReady()}
                        onPress={() => void previewLocalVoice(settings().localTtsVoice)}
                      />
                    </View>
                  </View>

                  <View
                    style={{
                      minHeight: 46,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ gap: 1 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        自动朗读结果
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                        任务完成后自动用当前音色播报摘要
                      </Text>
                    </View>
                    <PillToggle
                      enabled={() => settings().autoSpeakOutcome}
                      onPress={() => {
                        const next = !settings().autoSpeakOutcome;
                        setAutoSpeakOutcome(next);
                        playSfx("confirm");
                      }}
                    />
                  </View>

                  <View
                    style={{
                      minHeight: 46,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                    }}
                  >
                    <View style={{ gap: 1 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        操作音效
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                        按键确认与状态切换时播放轻提示音
                      </Text>
                    </View>
                    <PillToggle
                      enabled={() => settings().soundEffectsEnabled}
                      onPress={() => {
                        const next = !settings().soundEffectsEnabled;
                        setSoundEffectsEnabled(next);
                        syncSfxEnabled(next);
                        if (next) playSfx("confirm");
                      }}
                    />
                  </View>
                </View>
              </View>

              <View>
                <SettingsGroupHeader title="离线能力包" icon={downloadIcon} right="下载后可离线使用" />
                <View style={settingsCardStyle()}>
                  {/* Speech-to-Text */}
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
                          <StatusDot
                            color={
                              voiceStatus().asr.status === "ready"
                                ? theme().emerald
                                : voiceStatus().asr.status === "downloading"
                                  ? theme().amber
                                  : voiceStatus().asr.status === "error"
                                    ? theme().rose
                                    : theme().textFaint
                            }
                            size={4.5}
                            pulse={voiceStatus().asr.status === "downloading"}
                          />
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 12,
                              fontWeight: "500",
                              color: theme().textPrimary,
                            }}
                          >
                            语音识别
                          </Text>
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
                              ? `已就绪 · ${formatBytes(voiceStatus().asr.downloadedBytes)}`
                              : voiceStatus().asr.status === "error"
                                ? voiceStatus().asr.error || "下载失败，请重试"
                                : `支持普通话、22 种方言与中英混说 · 约 ${formatBytes(voiceStatus().asr.totalBytes)}`}
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <If
                          when={
                            voiceStatus().asr.status === "not_downloaded" ||
                            voiceStatus().asr.status === "error"
                          }
                        >
                          <UIButton
                            label="下载"
                            variant="secondary"
                            size="md"
                            onPress={() => void downloadVoiceModel("asr")}
                          />
                        </If>
                        <If when={voiceStatus().asr.status === "downloading"}>
                          <UIButton
                            label="取消"
                            variant="danger"
                            size="md"
                            onPress={() => void cancelVoiceDownload("asr")}
                          />
                        </If>
                        <If when={voiceStatus().asr.status === "ready"}>
                          <IconButton
                            icon={trashIcon}
                            danger
                            onPress={() => void deleteVoiceModel("asr")}
                          />
                        </If>
                      </View>
                    </View>
                    <If when={voiceStatus().asr.status === "downloading"}>
                      <HairlineProgress total={100} filled={Math.round(voiceStatus().asr.progress * 100)} />
                    </If>
                  </View>

                  {/* Text-to-Speech */}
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
                          <StatusDot
                            color={
                              voiceStatus().tts.status === "ready"
                                ? theme().emerald
                                : voiceStatus().tts.status === "downloading"
                                  ? theme().amber
                                  : voiceStatus().tts.status === "error"
                                    ? theme().rose
                                    : theme().textFaint
                            }
                            size={4.5}
                            pulse={voiceStatus().tts.status === "downloading"}
                          />
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 12,
                              fontWeight: "500",
                              color: theme().textPrimary,
                            }}
                          >
                            语音播报
                          </Text>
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
                              ? `已就绪 · ${formatBytes(voiceStatus().tts.downloadedBytes)}`
                              : voiceStatus().tts.status === "error"
                                ? voiceStatus().tts.error || "下载失败，请重试"
                                : `自然口语发声，支持普通话与方言 · 约 ${formatBytes(voiceStatus().tts.totalBytes)}`}
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <If
                          when={
                            voiceStatus().tts.status === "not_downloaded" ||
                            voiceStatus().tts.status === "error"
                          }
                        >
                          <UIButton
                            label="下载"
                            variant="secondary"
                            size="md"
                            onPress={() => void downloadVoiceModel("tts")}
                          />
                        </If>
                        <If when={voiceStatus().tts.status === "downloading"}>
                          <UIButton
                            label="取消"
                            variant="danger"
                            size="md"
                            onPress={() => void cancelVoiceDownload("tts")}
                          />
                        </If>
                        <If when={voiceStatus().tts.status === "ready"}>
                          <IconButton
                            icon={trashIcon}
                            danger
                            onPress={() => void deleteVoiceModel("tts")}
                          />
                        </If>
                      </View>
                    </View>
                    <If when={voiceStatus().tts.status === "downloading"}>
                      <HairlineProgress total={100} filled={Math.round(voiceStatus().tts.progress * 100)} />
                    </If>
                  </View>

                  {/* Smart Dialogue Pacing & Understanding */}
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
                          <StatusDot
                            color={
                              voiceStatus().systemOne?.status === "ready"
                                ? theme().emerald
                                : voiceStatus().systemOne?.status === "downloading"
                                  ? theme().amber
                                  : voiceStatus().systemOne?.status === "error"
                                    ? theme().rose
                                    : theme().textFaint
                            }
                            size={4.5}
                            pulse={voiceStatus().systemOne?.status === "downloading"}
                          />
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 12,
                              fontWeight: "500",
                              color: theme().textPrimary,
                            }}
                          >
                            智能对话节奏
                          </Text>
                        </View>
                        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                          {voiceStatus().systemOne?.status === "downloading"
                            ? voiceStatus().systemOne?.currentFile.startsWith("正在")
                              ? voiceStatus().systemOne?.currentFile
                              : [
                                  `下载中 ${Math.round((voiceStatus().systemOne?.progress ?? 0) * 100)}%`,
                                  formatSpeed(voiceStatus().systemOne?.speedBytesPerSec ?? 0),
                                  voiceStatus().systemOne?.sourceLabel,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")
                            : voiceStatus().systemOne?.status === "ready"
                              ? `已就绪 · ${formatBytes(voiceStatus().systemOne?.downloadedBytes ?? 0)}`
                              : voiceStatus().systemOne?.status === "error"
                                ? voiceStatus().systemOne?.error || "下载失败，请重试"
                                : `更准判断先说还是先做、打断与换题（可选） · 约 ${formatBytes(voiceStatus().systemOne?.totalBytes ?? 408_128_126)}`}
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <If
                          when={
                            !voiceStatus().systemOne ||
                            voiceStatus().systemOne?.status === "not_downloaded" ||
                            voiceStatus().systemOne?.status === "error"
                          }
                        >
                          <UIButton
                            label="下载"
                            variant="secondary"
                            size="md"
                            onPress={() => void downloadVoiceModel("system_one")}
                          />
                        </If>
                        <If when={voiceStatus().systemOne?.status === "downloading"}>
                          <UIButton
                            label="取消"
                            variant="danger"
                            size="md"
                            onPress={() => void cancelVoiceDownload("system_one")}
                          />
                        </If>
                        <If when={voiceStatus().systemOne?.status === "ready"}>
                          <IconButton
                            icon={trashIcon}
                            danger
                            onPress={() => void deleteVoiceModel("system_one")}
                          />
                        </If>
                      </View>
                    </View>
                    <If when={voiceStatus().systemOne?.status === "downloading"}>
                      <HairlineProgress
                        total={100}
                        filled={Math.round((voiceStatus().systemOne?.progress ?? 0) * 100)}
                      />
                    </If>
                  </View>
                </View>
              </View>
            </View>
          </If>

          {/* Tab 3: System */}
          <If when={props.activeTab() === "system"}>
            <View style={{ gap: 16 }}>
              <If when={Boolean(accountState().account)}>
                <View>
                  <SettingsGroupHeader
                    title="内测账号与设备"
                    icon={shieldIcon}
                    dotColor={theme().emerald}
                    right={
                      accountState().account
                        ? `#${String(accountState().account!.position).padStart(3, "0")}`
                        : ""
                    }
                  />
                  <View style={settingsCardStyle()}>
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
                        <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 12,
                              fontWeight: "500",
                              color: theme().textPrimary,
                            }}
                          >
                            {accountState().account?.maskedEmail ?? ""}
                          </Text>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              color: theme().textMuted,
                            }}
                          >
                            {`已绑定设备：${accountState().account?.deviceName ?? "Mac"} · 严格单机锁定`}
                          </Text>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              color: theme().textFaint,
                            }}
                          >
                            {accountState().account
                              ? formatOfflineGraceRemaining(accountState().account!.licenseExpiresAt)
                              : ""}
                          </Text>
                        </View>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                          <UIButton
                            label="刷新状态"
                            variant="secondary"
                            size="sm"
                            onPress={() => {
                              playSfx("confirm");
                              void refreshAccountHeartbeat({ silent: false });
                            }}
                          />
                          <UIButton
                            label="退出登录"
                            variant="ghost"
                            size="sm"
                            onPress={() => {
                              playSfx("back");
                              void signOutDesktopAccount();
                            }}
                          />
                        </View>
                      </View>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10,
                          color: theme().textFaint,
                        }}
                      >
                        退出登录不会解除本机硬件绑定；如需换机请联系管理员后台重置。
                      </Text>
                    </View>
                  </View>
                </View>
              </If>

              <UpdateSettingsSection />

              <View>
                <SettingsGroupHeader title="权限" icon={shieldIcon} />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      minHeight: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      gap: 10,
                    }}
                  >
                    <View style={{ gap: 2 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        系统权限
                      </Text>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          fontVariant: ["tabular-nums"],
                          color: theme().textMuted,
                        }}
                      >
                        {`已开启 ${coreGranted()}/${coreTotal()}`}
                      </Text>
                    </View>
                    <UIButton
                      label="管理权限"
                      variant="secondary"
                      size="md"
                      onPress={() => {
                        playSfx("confirm");
                        props.onOpenPermissions();
                      }}
                    />
                  </View>
                </View>
              </View>

              <View>
                <SettingsGroupHeader title="快捷键" icon={keyboardIcon} />
                <View style={settingsCardStyle()}>
                  <Each
                    of={[
                      { id: "toggle", label: "显示或隐藏窗口", keys: () => props.shortcutLabel() },
                      { id: "ptt", label: "按住说话", keys: () => settings().pttHotkey.label },
                      { id: "live", label: "实时对话", keys: () => settings().liveToggleHotkey.label },
                      { id: "esc", label: "停止或返回", keys: () => "Esc" },
                    ]}
                    key={(r) => r.id}
                  >
                    {(row, idx) => (
                      <View
                        style={{
                          height: 40,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingHorizontal: 14,
                          borderBottomWidth: idx() < 3 ? 1 : 0,
                          borderColor: theme().dividerSoft,
                        }}
                      >
                        <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>
                          {row().label}
                        </Text>
                        <Keycap label={row().keys()} />
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            </View>
          </If>
        </View>
      </Scroll>

      <View style={footerBarStyle()}>
        <Text
          style={{
            ...TEXT_BASE,
            flex: 1,
            fontSize: 11,
            paddingLeft: 4,
            numberOfLines: 1,
            color: voiceNotice()
              ? voiceNotice()?.ok
                ? theme().emerald
                : theme().amber
              : theme().textMuted,
          }}
        >
          {voiceNotice()?.text ?? ""}
        </Text>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 10.5,
            fontVariant: ["tabular-nums"],
            color: theme().textFaint,
            paddingRight: 4,
          }}
        >
          {getCurrentVersionSummary().displayVersion}
        </Text>
      </View>
    </View>
  );
}
