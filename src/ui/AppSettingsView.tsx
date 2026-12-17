import { Scroll, Text, View } from "nsh";
import { Select } from "nsh/base";
import downloadIcon from "../../assets/icons/download.svg";
import keyboardIcon from "../../assets/icons/keyboard.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import slidersIcon from "../../assets/icons/sliders.svg";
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
import { getCurrentVersionSummary } from "../agent/updater";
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
import {
  formatHotkeySymbol,
  isSameHotkey,
  LIVE_TOGGLE_HOTKEY_PRESETS,
  PTT_HOTKEY_PRESETS,
  saveSettings,
  setKeyboardUseActiveIme,
  setLiveToggleEnabled,
  setLiveToggleHotkey,
  setMouseSpeed,
  setPttEnabled,
  setPttHotkey,
  setSoundEffectsEnabled,
  settings,
  type MouseSpeed,
} from "../llm/providers";
import type { PermissionItem, PttHotkeyConfig, VoiceHotkeyTarget } from "../native";
import { UpdateSettingsSection } from "./AssistantSettingsSections";
import {
  ChoiceChip,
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

const SPEED_OPTIONS: Array<{ value: MouseSpeed; label: string }> = [
  { value: "fast", label: "极速" },
  { value: "balanced", label: "流畅" },
  { value: "cinematic", label: "演示" },
];

export function AppSettingsView(props: AppSettingsViewProps) {
  void refreshVoiceStatus();
  void refreshVoiceprintStatus();

  const corePerms = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => corePerms().length || 4;
  const coreGranted = () => corePerms().filter((p) => p.status === "granted").length;

  const applyPresetHotkey = (target: VoiceHotkeyTarget, preset: PttHotkeyConfig) => {
    const sym = formatHotkeySymbol(preset.label);
    const other = target === "live_toggle" ? settings().pttHotkey : settings().liveToggleHotkey;
    if (isSameHotkey(preset, other)) {
      playSfx("error");
      voiceNotice.set({ ok: false, text: `「${sym}」已被另一项快捷键占用` });
      return;
    }
    const normalized = { ...preset, label: sym };
    if (target === "live_toggle") {
      setLiveToggleHotkey(normalized);
      void syncPttConfig({ liveToggleHotkey: normalized });
      voiceNotice.set({ ok: true, text: `实时对话已设为 ${sym}` });
    } else {
      setPttHotkey(normalized);
      void syncPttConfig({ pttHotkey: normalized });
      voiceNotice.set({ ok: true, text: `按住说话已设为 ${sym}` });
    }
    playSfx("confirm");
  };

  const renderHotkeySlot = (opts: {
    target: VoiceHotkeyTarget;
    title: string;
    hint: string;
    enabled: () => boolean;
    onToggleEnabled: () => void;
    current: () => PttHotkeyConfig;
    presets: PttHotkeyConfig[];
    borderedBottom?: boolean;
  }) => {
    const isCapturing = () => pttCapturingTarget() === opts.target;
    return (
      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 11,
          gap: 9,
          borderBottomWidth: opts.borderedBottom ? 1 : 0,
          borderColor: theme().dividerSoft,
          opacity: opts.enabled() ? 1 : 0.6,
          transitionProperty: "opacity",
          transitionDuration: "180ms",
          transitionTimingFunction: "ease-out",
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
            <Text style={{ ...TEXT_BASE, fontSize: 12, fontWeight: "500", color: theme().textPrimary }}>
              {opts.title}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
              {opts.hint}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Keycap label={opts.current().label} />
            <UIButton
              label={isCapturing() ? "请按键…" : "录制按键"}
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

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Each of={opts.presets} key={(p) => p.label}>
            {(p) => (
              <ChoiceChip
                label={formatHotkeySymbol(p().label)}
                selected={() => isSameHotkey(opts.current(), p())}
                onPress={() => applyPresetHotkey(opts.target, p())}
              />
            )}
          </Each>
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
                <SettingsGroupHeader title="鼠标与输入" icon={slidersIcon} />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      minHeight: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      gap: 12,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        操作速度
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                        移动与拖拽均保持可见
                      </Text>
                    </View>
                    <View style={{ width: 176 }}>
                      <SegmentedControl<MouseSpeed>
                        options={SPEED_OPTIONS}
                        value={() => settings().mouseSpeed}
                        onChange={(val) => setMouseSpeed(val)}
                      />
                    </View>
                  </View>

                  <View
                    style={{
                      minHeight: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      gap: 12,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        跟随当前输入法打字
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                        使用系统当前输入法敲击，选词异常时自动纠正
                      </Text>
                    </View>
                    <PillToggle
                      enabled={() => settings().keyboardUseActiveIme}
                      onPress={() => {
                        setKeyboardUseActiveIme(!settings().keyboardUseActiveIme);
                        playSfx("confirm");
                      }}
                    />
                  </View>

                  <View
                    style={{
                      minHeight: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      gap: 12,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        独立模拟光标
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                        操作后自动还原真实鼠标；打字期间请保持目标窗口在前台
                      </Text>
                    </View>
                    <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                      已开启
                    </Text>
                  </View>

                  <View
                    style={{
                      minHeight: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      gap: 12,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        移动鼠标自动暂停
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                        晃动鼠标时立即暂停，方便手动接管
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
                <SettingsGroupHeader
                  title="语音快捷键"
                  icon={keyboardIcon}
                  right={pttActive() ? "已就绪" : "需开启权限"}
                  dotColor={pttActive() ? theme().emerald : theme().amber}
                />
                <View style={settingsCardStyle()}>
                  {renderHotkeySlot({
                    target: "live_toggle",
                    title: "实时对话",
                    hint: "按一下开始或结束",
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
                    title: "按住说话",
                    hint: "按住开口，松开发送",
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
            </View>
          </If>

          {/* Tab 2: Audio & Voice */}
          <If when={props.activeTab() === "audio"}>
            <View style={{ gap: 16 }}>
              <View>
                <SettingsGroupHeader title="声音" icon={volumeIcon} />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      minHeight: 44,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                      操作音效
                    </Text>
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

                  <View
                    style={{
                      minHeight: 44,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                      gap: 10,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
                      <StatusDot
                        color={
                          voiceprintEnrolling() ||
                          (voiceprintStatus().enrolled && settings().voiceprintLockEnabled)
                            ? theme().emerald
                            : theme().textFaint
                        }
                        size={4.5}
                        pulse={voiceprintEnrolling()}
                      />
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        {voiceprintEnrolling()
                          ? `正在录入声纹（${voiceprintCountdown()}s）`
                          : "声纹锁定"}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <If when={voiceprintStatus().enrolled && !voiceprintEnrolling()}>
                        <PillToggle
                          enabled={() => settings().voiceprintLockEnabled}
                          onPress={() => {
                            const next = !settings().voiceprintLockEnabled;
                            void saveSettings({ ...settings(), voiceprintLockEnabled: next }).then(
                              () => syncVoiceFrontEndConfig(),
                            );
                            playSfx("confirm");
                          }}
                          onLabel="已锁定"
                          offLabel="未锁定"
                        />
                      </If>
                      <UIButton
                        label={
                          voiceprintEnrolling()
                            ? "完成"
                            : voiceprintStatus().enrolled
                              ? "重录"
                              : "录制声纹"
                        }
                        variant="secondary"
                        size="md"
                        tone={() => (voiceprintEnrolling() ? "emerald" : "default")}
                        onPress={() => void toggleVoiceprintEnrollment()}
                      />
                      <If when={voiceprintStatus().enrolled && !voiceprintEnrolling()}>
                        <IconButton
                          icon={trashIcon}
                          danger
                          onPress={() => void removeVoiceprint()}
                        />
                      </If>
                    </View>
                  </View>

                  <View
                    style={{
                      minHeight: 44,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                    }}
                  >
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                      自动朗读结果
                    </Text>
                    <PillToggle
                      disabled={() => !isTtsReady()}
                      enabled={() => isTtsReady() && settings().voiceAutoSpeak}
                      onPress={() =>
                        void saveSettings({
                          ...settings(),
                          voiceAutoSpeak: !settings().voiceAutoSpeak,
                        })
                      }
                      onLabel="已开启"
                      offLabel={isTtsReady() ? "已关闭" : "需先下载"}
                    />
                  </View>
                </View>
              </View>

              <View>
                <SettingsGroupHeader title="离线语音包" icon={downloadIcon} right="中英双语" />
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
                            语音听写
                          </Text>
                        </View>
                        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                          {voiceStatus().asr.status === "downloading"
                            ? voiceStatus().asr.currentFile.startsWith("正在")
                              ? voiceStatus().asr.currentFile
                              : [
                                  `下载中 ${Math.round(voiceStatus().asr.progress * 100)}%`,
                                  formatSpeed(voiceStatus().asr.speedBytesPerSec),
                                ]
                                  .filter(Boolean)
                                  .join(" · ")
                            : voiceStatus().asr.status === "ready"
                              ? `已就绪 · ${formatBytes(voiceStatus().asr.downloadedBytes)}`
                              : voiceStatus().asr.status === "error"
                                ? "下载失败，请重试"
                                : `离线识别 · 约 ${formatBytes(voiceStatus().asr.totalBytes)}`}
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
                      <HairlineProgress
                        total={100}
                        filled={Math.max(2, Math.round(voiceStatus().asr.progress * 100))}
                      />
                    </If>
                  </View>

                  {/* Text-to-Speech */}
                  <View style={{ paddingHorizontal: 14, paddingVertical: 11, gap: 8 }}>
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
                            语音朗读
                          </Text>
                        </View>
                        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                          {voiceStatus().tts.status === "downloading"
                            ? voiceStatus().tts.currentFile.startsWith("正在")
                              ? voiceStatus().tts.currentFile
                              : [
                                  `下载中 ${Math.round(voiceStatus().tts.progress * 100)}%`,
                                  formatSpeed(voiceStatus().tts.speedBytesPerSec),
                                ]
                                  .filter(Boolean)
                                  .join(" · ")
                            : voiceStatus().tts.status === "ready"
                              ? `已就绪 · ${formatBytes(voiceStatus().tts.downloadedBytes)}`
                              : voiceStatus().tts.status === "error"
                                ? "下载失败，请重试"
                                : `离线播报 · 约 ${formatBytes(voiceStatus().tts.totalBytes)}`}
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
                                width: 210,
                                minWidth: 210,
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
                                    {voiceStatus().voices.find(
                                      (v) => v.id === settings().ttsVoice,
                                    )?.label ?? settings().ttsVoice}
                                  </Text>
                                  <Text
                                    style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textMuted }}
                                  >
                                    ▾
                                  </Text>
                                </View>
                              }
                            />
                          </If>
                          <UIButton
                            label="试听"
                            variant="secondary"
                            size="md"
                            onPress={() =>
                              void speakTextIfReady(
                                TTS_PREVIEW_STORY,
                                true,
                                undefined,
                                TTS_PREVIEW_INSTRUCT,
                              )
                            }
                          />
                          <IconButton
                            icon={trashIcon}
                            danger
                            onPress={() => void deleteVoiceModel("tts")}
                          />
                        </If>
                      </View>
                    </View>
                    <If when={voiceStatus().tts.status === "downloading"}>
                      <HairlineProgress
                        total={100}
                        filled={Math.max(2, Math.round(voiceStatus().tts.progress * 100))}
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
          {voiceNotice()?.text ?? "修改自动保存"}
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
