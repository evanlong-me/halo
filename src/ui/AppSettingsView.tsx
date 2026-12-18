import { Scroll, Text, View } from "nsh";
import { Select } from "nsh/base";
import keyboardIcon from "../../assets/icons/keyboard.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import slidersIcon from "../../assets/icons/sliders.svg";
import volumeIcon from "../../assets/icons/volume.svg";
import {
  cancelPttKeyCapture,
  pttCapturingTarget,
  startPttKeyCapture,
  syncPttConfig,
} from "../agent/ptt";
import { playSfx, syncSfxEnabled } from "../agent/sfx";
import { getCurrentVersionSummary } from "../agent/updater";
import { voiceNotice } from "../agent/voice";
import {
  formatHotkeySymbol,
  REALTIME_VOICE_OPTIONS,
  saveSettings,
  setLiveToggleEnabled,
  setPttEnabled,
  setRealtimeVoice,
  setSoundEffectsEnabled,
  settings,
} from "../llm/providers";
import type { PermissionItem, PttHotkeyConfig, VoiceHotkeyTarget } from "../native";
import { UpdateSettingsSection } from "./AssistantSettingsSections";
import {
  footerBarStyle,
  Keycap,
  PageHeader,
  PillToggle,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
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
                <SettingsGroupHeader title="行为" icon={slidersIcon} />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      minHeight: 44,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      gap: 12,
                    }}
                  >
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                      移动鼠标自动暂停
                    </Text>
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
                        实时音色
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                        按住说话与实时对话共用
                      </Text>
                    </View>
                    <Select
                      value={settings().realtimeVoice}
                      items={REALTIME_VOICE_OPTIONS.map((v) => ({
                        value: v.id,
                        title: `${v.label} · ${v.note}`,
                      }))}
                      onChange={({ value }) => {
                        if (value) {
                          playSfx("confirm");
                          setRealtimeVoice(value);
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
                            {REALTIME_VOICE_OPTIONS.find((v) => v.id === settings().realtimeVoice)
                              ?.label ?? settings().realtimeVoice}
                          </Text>
                          <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textMuted }}>
                            ▾
                          </Text>
                        </View>
                      }
                    />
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
