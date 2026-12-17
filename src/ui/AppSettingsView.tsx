import { Scroll, Text, View, type ImageAsset } from "nsh";
import { Button, Select } from "nsh/base";
import activityIcon from "../../assets/icons/activity.svg";
import cpuIcon from "../../assets/icons/cpu.svg";
import downloadIcon from "../../assets/icons/download.svg";
import keyboardIcon from "../../assets/icons/keyboard.svg";
import micIcon from "../../assets/icons/mic.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import slidersIcon from "../../assets/icons/sliders.svg";
import trashIcon from "../../assets/icons/trash.svg";
import volumeIcon from "../../assets/icons/volume.svg";
import zapIcon from "../../assets/icons/zap.svg";
import pointerIcon from "../../assets/tray.svg";
import {
  cancelPttKeyCapture,
  pttActive,
  pttCapturingTarget,
  startPttKeyCapture,
  syncPttConfig,
} from "../agent/ptt";
import { playSfx, syncSfxEnabled } from "../agent/sfx";
import { getCurrentVersionSummary, updateState } from "../agent/updater";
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
  HairlineProgress,
  PageHeader,
  PillToggle,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  SvgIcon,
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

const MOUSE_SPEED_OPTIONS: Array<{
  value: MouseSpeed;
  title: string;
  meta: string;
  desc: string;
}> = [
  { value: "fast", title: "极速", meta: "推荐 · 85–190ms", desc: "响应最快，轨迹仍可见" },
  { value: "balanced", title: "流畅", meta: "约 1.35× 时长", desc: "速度与观感均衡" },
  { value: "cinematic", title: "演示", meta: "约 1.95× 时长", desc: "适合教学与录屏展示" },
];

export function AppSettingsView(props: AppSettingsViewProps) {
  void refreshVoiceStatus();
  void refreshVoiceprintStatus();

  const corePerms = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => corePerms().length || 4;
  const coreGranted = () => corePerms().filter((p) => p.status === "granted").length;
  const allCoreOk = () => corePerms().length > 0 && coreGranted() === corePerms().length;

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

          <PillToggle
            enabled={opts.enabled}
            onPress={opts.onToggleEnabled}
            onLabel="已启用"
            offLabel="已关闭"
            subtleWhenOn
          />
        </View>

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
              backgroundColor: isCapturingThis() ? theme().amberSoft : theme().bgPillSubtle,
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

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <PageHeader
        title="软件设置"
        subtitle="操控 · 语音 · 系统"
        icon={slidersIcon}
        iconColor={() => theme().accent}
        iconBg={() => theme().accentSoft}
        onBack={props.onBack}
        switchLabel="Agent 设置"
        switchIcon={cpuIcon}
        onSwitch={props.onSwitchToAgentSettings}
      />

      {/* Segmented Navigation Strip */}
      <View
        style={{
          paddingHorizontal: 14,
          paddingTop: 10,
          paddingBottom: 10,
          borderBottomWidth: 1,
          borderColor: theme().dividerSoft,
        }}
      >
        <SegmentedControl<AppSettingsTab>
          value={props.activeTab}
          onChange={props.onChangeTab}
          accentColor={() => theme().accent}
          accentSoft={() => theme().accentSoft}
          options={[
            { value: "controls", label: "操控与快捷键" },
            { value: "audio", label: "语音与音效" },
            {
              value: "system",
              label: "更新与系统",
              badge: () =>
                updateState().status === "ready" || updateState().status === "available"
                  ? "新"
                  : "",
            },
          ]}
        />
      </View>

      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
          {/* Tab 1: Controls & Hotkeys */}
          <If when={props.activeTab() === "controls"}>
            <View style={{ gap: 16 }}>
              <View>
                <SettingsGroupHeader
                  title="模拟鼠标与输入法"
                  right="120Hz 可见轨迹"
                  dotColor={theme().accent}
                />
                <View style={settingsCardStyle()}>
                  {/* Mouse Execution Speed */}
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      gap: 9,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                      <SvgIcon src={zapIcon} size={12.5} color={theme().accent} />
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 12,
                          fontWeight: "600",
                          color: theme().textPrimary,
                        }}
                      >
                        模拟鼠标执行速度
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", gap: 7 }}>
                      <Each of={MOUSE_SPEED_OPTIONS} key={(o) => o.value}>
                        {(opt) => {
                          const selected = () => settings().mouseSpeed === opt().value;
                          return (
                            <Button
                              onPress={() => {
                                if (!selected()) {
                                  setMouseSpeed(opt().value);
                                  playSfx("confirm");
                                }
                              }}
                              style={{
                                flex: 1,
                                paddingHorizontal: 10,
                                paddingVertical: 8,
                                borderRadius: THEME.radiusRow,
                                borderCurve: "continuous",
                                backgroundColor: selected()
                                  ? theme().accentSoft
                                  : theme().bgSubtleSurface,
                                borderWidth: 0.5,
                                borderColor: selected() ? theme().accentBorder : theme().divider,
                                gap: 3,
                                ...TRANSITION_FAST,
                              }}
                              hoverStyle={{
                                backgroundColor: selected()
                                  ? theme().accentSoft
                                  : theme().bgRowHover,
                              }}
                            >
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 12,
                                  fontWeight: "600",
                                  color: selected() ? theme().textPrimary : theme().textSecondary,
                                }}
                              >
                                {opt().title}
                              </Text>
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 10,
                                  fontVariant: ["tabular-nums"],
                                  color: selected() ? theme().accent : theme().textFaint,
                                }}
                              >
                                {opt().meta}
                              </Text>
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 10,
                                  color: theme().textMuted,
                                }}
                              >
                                {opt().desc}
                              </Text>
                            </Button>
                          );
                        }}
                      </Each>
                    </View>
                  </View>

                  {/* Active IME Typing */}
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      gap: 12,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2.5 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                        <SvgIcon src={keyboardIcon} size={12.5} color={theme().sky} />
                        <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                          跟随当前系统输入法打字
                        </Text>
                      </View>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          lineHeight: 15,
                          color: theme().textMuted,
                          paddingLeft: 19,
                        }}
                      >
                        调用系统当前输入法（如拼音）逐键敲击并在虚拟光标旁显示输入法徽标；自动校验防重码，异常时回退精确字符输入。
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

                  {/* Real Mouse Isolation Indicator */}
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      gap: 12,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2.5 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                        <SvgIcon src={pointerIcon} size={12} color={theme().emerald} />
                        <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                          真实鼠标状态隔离
                        </Text>
                      </View>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          lineHeight: 15,
                          color: theme().textMuted,
                          paddingLeft: 19,
                        }}
                      >
                        支持左/右/中键、拖拽与修饰键组合；采用私有事件源并瞬时解耦归位，避免真实指针残留编辑态光标（受 macOS 单焦点窗口限制，打字期间请保持目标窗口在前台）。
                      </Text>
                    </View>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        paddingHorizontal: 8,
                        paddingVertical: 3.5,
                        borderRadius: THEME.radiusControl,
                        borderCurve: "continuous",
                        backgroundColor: theme().emeraldSoft,
                      }}
                    >
                      <StatusDot color={theme().emerald} size={4.5} />
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          fontWeight: "500",
                          color: theme().emerald,
                        }}
                      >
                        已启用
                      </Text>
                    </View>
                  </View>

                  {/* Human Takeover Guard */}
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      gap: 12,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                        <SvgIcon src={shieldIcon} size={12} color={theme().textMuted} />
                        <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                          鼠标移动自动暂停
                        </Text>
                      </View>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          color: theme().textMuted,
                          paddingLeft: 19,
                        }}
                      >
                        大幅移动实体鼠标时自动暂停当前操控，方便人工接管。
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
                      onLabel="开启"
                      offLabel="关闭"
                    />
                  </View>
                </View>
              </View>

              {/* Unified Dual Voice Hotkeys */}
              <View>
                <SettingsGroupHeader
                  title="语音快捷键"
                  right={pttActive() ? "全局监听已就绪" : "需辅助功能权限"}
                  dotColor={pttActive() ? theme().emerald : theme().amber}
                />
                <View style={settingsCardStyle()}>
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
            </View>
          </If>

          {/* Tab 2: Voice & Sound Effects */}
          <If when={props.activeTab() === "audio"}>
            <View style={{ gap: 16 }}>
              <View>
                <SettingsGroupHeader title="交互反馈" />
                <View style={settingsCardStyle()}>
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
                      <SvgIcon src={volumeIcon} size={12} color={theme().textMuted} />
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        交互与操作音效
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
                <SettingsGroupHeader title="语音与声纹" right="本地语音模型（中英混合）" />
                <View style={settingsCardStyle()}>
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
                        {voiceprintEnrolling()
                          ? `声纹录入中（${voiceprintCountdown()}s）`
                          : "声纹锁定"}
                      </Text>
                    </View>

                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <If when={voiceprintStatus().enrolled && !voiceprintEnrolling()}>
                        <Button
                          onPress={() => {
                            const next = !settings().voiceprintLockEnabled;
                            void saveSettings({ ...settings(), voiceprintLockEnabled: next }).then(
                              () => syncVoiceFrontEndConfig(),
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
                      offLabel={isTtsReady() ? "已关闭" : "需先下载 Qwen3-TTS"}
                    />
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
                            <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().rose }}>
                              取消
                            </Text>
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
                            <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                              删除
                            </Text>
                          </Button>
                        </If>
                      </View>
                    </View>

                    <If when={voiceStatus().asr.status === "downloading"}>
                      <HairlineProgress
                        total={100}
                        filled={Math.max(2, Math.round(voiceStatus().asr.progress * 100))}
                        color={theme().accent}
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
                            <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().rose }}>
                              取消
                            </Text>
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
                                    {voiceStatus().voices.find(
                                      (v) => v.id === settings().ttsVoice,
                                    )?.label ?? settings().ttsVoice}
                                  </Text>
                                  <Text
                                    style={{
                                      ...TEXT_BASE,
                                      fontSize: 9.5,
                                      color: theme().textMuted,
                                    }}
                                  >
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
                        color={theme().accent}
                      />
                    </If>
                  </View>
                </View>
              </View>
            </View>
          </If>

          {/* Tab 3: Updates & System */}
          <If when={props.activeTab() === "system"}>
            <View style={{ gap: 16 }}>
              <UpdateSettingsSection />

              <View>
                <SettingsGroupHeader title="系统权限" />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      gap: 10,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                      <SvgIcon
                        src={shieldIcon}
                        size={13}
                        color={allCoreOk() ? theme().emerald : theme().amber}
                      />
                      <View style={{ gap: 2 }}>
                        <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                          macOS 权限中心
                        </Text>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 10.5,
                            fontVariant: ["tabular-nums"],
                            color: theme().textMuted,
                          }}
                        >
                          {`核心权限已授予 ${coreGranted()}/${coreTotal()}`}
                        </Text>
                      </View>
                    </View>
                    <Button
                      onPress={() => {
                        playSfx("confirm");
                        props.onOpenPermissions();
                      }}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 4.5,
                        borderRadius: THEME.radiusControl,
                        borderCurve: "continuous",
                        backgroundColor: theme().bgPillSubtle,
                        ...TRANSITION_FAST,
                      }}
                      hoverStyle={{ backgroundColor: theme().bgPillActive }}
                    >
                      <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textPrimary }}>
                        管理权限
                      </Text>
                    </Button>
                  </View>
                </View>
              </View>

              <View>
                <SettingsGroupHeader title="快捷键速查" />
                <View style={settingsCardStyle()}>
                  <Each
                    of={[
                      { id: "toggle", label: "显示 / 隐藏主面板", keys: () => props.shortcutLabel() },
                      { id: "ptt", label: "按住说话", keys: () => settings().pttHotkey.label },
                      { id: "live", label: "实时对话开关", keys: () => settings().liveToggleHotkey.label },
                      { id: "esc", label: "取消录制 / 停止 / 返回", keys: () => "Esc" },
                    ]}
                    key={(r) => r.id}
                  >
                    {(row, idx) => (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingHorizontal: 14,
                          paddingVertical: 9.5,
                          borderBottomWidth: idx() < 3 ? 1 : 0,
                          borderColor: theme().dividerSoft,
                        }}
                      >
                        <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>
                          {row().label}
                        </Text>
                        <View
                          style={{
                            paddingHorizontal: 7.5,
                            paddingVertical: 2.5,
                            borderRadius: 5,
                            borderCurve: "continuous",
                            backgroundColor: theme().bgPillSubtle,
                            borderWidth: 0.5,
                            borderColor: theme().divider,
                          }}
                        >
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              fontWeight: "500",
                              color: theme().textPrimary,
                            }}
                          >
                            {row().keys()}
                          </Text>
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            </View>
          </If>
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
            color: voiceNotice()
              ? voiceNotice()?.ok
                ? theme().emerald
                : theme().amber
              : theme().textMuted,
          }}
        >
          {voiceNotice()?.text ?? "自动保存"}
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
