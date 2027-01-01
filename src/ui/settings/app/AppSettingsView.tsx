import { chevronsUpDownIcon, downloadIcon, globeIcon, keyboardIcon, shieldIcon, slidersIcon, trashIcon, volumeIcon } from "../../icons";
import { Scroll, Text, View } from "nsh";
import { Select } from "nsh/base";
import { isAvailable as desktopAvailable } from "nsh/desktop";
import { appLanguage, L, type AppLanguage } from "../../../i18n";
import {
  cancelPttKeyCapture,
  pttCapturingTarget,
  pttTapActive,
  startPttKeyCapture,
  syncPttConfig,
} from "../../../agent/voice/ptt";
import { playSfx, syncSfxEnabled } from "../../../agent/voice/sfx";
import { getCurrentVersionSummary } from "../../../agent/system/updater";
import {
  cancelVoiceDownload,
  deleteVoiceModel,
  downloadRequiredVoiceModels,
  downloadVoiceModel,
  formatBytes,
  formatSpeed,
  getVoiceDialectProfile,
  getVoiceReadinessSummary,
  isLocalVoiceReady,
  isTtsReady,
  LOCAL_VOICE_MODEL_META,
  previewingVoiceId,
  previewLocalVoice,
  refreshVoiceStatus,
  stopVoiceAll,
  voiceNotice,
  voiceStatus,
} from "../../../agent/voice";
import {
  DEFAULT_LIVE_TOGGLE_HOTKEY,
  DEFAULT_PTT_HOTKEY,
  DEFAULT_STOP_BACK_HOTKEY,
  DEFAULT_WINDOW_TOGGLE_HOTKEY,
  formatHotkeySymbol,
  isSameHotkey,
  isVoiceInteractionMode,
  setInteractionMode,
  setLanguage,
  setLiveToggleEnabled,
  setLiveToggleHotkey,
  setLocalAsrEngine,
  setLocalTtsVoice,
  setMouseTakeoverGuard,
  setPttEnabled,
  setPttHotkey,
  setSoundEffectsEnabled,
  setStopBackHotkey,
  setWindowToggleHotkey,
  settings,
} from "../../../llm/providers";
import type { LocalModelId, PermissionItem, PttHotkeyConfig, VoiceHotkeyTarget, VoiceModelState } from "../../../native";
import { NetworkSettingsSection, UpdateSettingsSection, WebDavSettingsSection } from "./index";
import {
  ChoiceChip,
  DownloadProgressBar,
  footerBarStyle,
  IconButton,
  Keycap,
  PageHeader,
  PillToggle,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
  SmoothTabTransition,
  StatusDot,
  SvgIcon,
  UIButton,
} from "../../primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "../../theme";
import { createOfflineVoiceRenderers } from "./AudioSection";
import { renderHotkeySlot } from "./HotkeySlotRow";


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
  const voiceReadiness = () => getVoiceReadinessSummary();

  const { renderOfflinePacksSection, renderSoundAndVoiceSection } = createOfflineVoiceRenderers(voiceReadiness);

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <PageHeader
        title={L("软件设置", "Settings")}
        onBack={props.onBack}
        switchLabel={L("Agent 设置", "Agent Settings")}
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
            { value: "controls", label: L("操控", "Controls") },
            {
              value: "audio",
              label: L("语音", "Voice"),
              dotColor: () =>
                isLocalVoiceReady()
                  ? null
                  : voiceReadiness().hasError
                    ? theme().rose
                    : theme().amber,
            },
            { value: "system", label: L("系统", "System") },
          ]}
        />
      </View>

      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 14 }}>
          <SmoothTabTransition<AppSettingsTab>
            activeKey={props.activeTab}
            order={["controls", "audio", "system"]}
            gap={16}
          >
          {/* Tab 1: Controls */}
          <If when={props.activeTab() === "controls"}>
            <View style={{ gap: 16 }}>
              <View>
                <SettingsGroupHeader
                  title={L("快捷键", "Shortcuts")}
                  icon={keyboardIcon}
                  right={L("按 Esc 取消录制", "Press Esc to cancel")}
                  dotColor={pttCapturingTarget() ? theme().amber : undefined}
                />
                <View style={settingsCardStyle()}>
                  {renderHotkeySlot({
                    target: "live_toggle",
                    title: L("实时对话", "Live Voice"),
                    enabled: () => settings().liveToggleEnabled,
                    onToggleEnabled: () => {
                      const next = !settings().liveToggleEnabled;
                      setLiveToggleEnabled(next);
                      playSfx("confirm");
                      void syncPttConfig({ liveToggleEnabled: next });
                    },
                    current: () => settings().liveToggleHotkey,
                    defaultSpec: DEFAULT_LIVE_TOGGLE_HOTKEY,
                    borderedBottom: true,
                  })}
                  {renderHotkeySlot({
                    target: "ptt",
                    title: L("按住说话", "Push to Talk"),
                    enabled: () => settings().pttEnabled,
                    onToggleEnabled: () => {
                      const next = !settings().pttEnabled;
                      setPttEnabled(next);
                      playSfx("confirm");
                      void syncPttConfig({ pttEnabled: next });
                    },
                    current: () => settings().pttHotkey,
                    defaultSpec: DEFAULT_PTT_HOTKEY,
                    borderedBottom: true,
                  })}
                  {renderHotkeySlot({
                    target: "window_toggle",
                    title: L("显示或隐藏窗口", "Show / Hide Window"),
                    keyLabel: () => props.shortcutLabel() || settings().windowToggleHotkey.label,
                    current: () => settings().windowToggleHotkey,
                    defaultSpec: DEFAULT_WINDOW_TOGGLE_HOTKEY,
                    borderedBottom: true,
                  })}
                  {renderHotkeySlot({
                    target: "stop_back",
                    title: L("停止或返回", "Stop / Back"),
                    current: () => settings().stopBackHotkey,
                    defaultSpec: DEFAULT_STOP_BACK_HOTKEY,
                    borderedBottom: !isLocalVoiceReady() || (desktopAvailable && !pttTapActive()),
                  })}
                  <If when={desktopAvailable && !pttTapActive()}>
                    <View
                      style={{
                        minHeight: 46,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingHorizontal: 14,
                        gap: 10,
                        backgroundColor: theme().bgSubtleSurface,
                        borderBottomWidth: !isLocalVoiceReady() ? 1 : 0,
                        borderColor: theme().dividerSoft,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                        <StatusDot color={theme().amber} size={3.5} />
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 11,
                            color: theme().textMuted,
                            numberOfLines: 1,
                          }}
                        >
                          {L(
                            "全局快捷键未生效 · 请检查「辅助功能」权限",
                            "Global shortcuts inactive · check Accessibility permission",
                          )}
                        </Text>
                      </View>
                      <UIButton
                        label={L("去开启", "Grant")}
                        variant="ghost"
                        size="md"
                        tone={() => "amber"}
                        onPress={() => {
                          playSfx("confirm");
                          props.onOpenPermissions();
                        }}
                      />
                    </View>
                  </If>
                  <If when={!isLocalVoiceReady()}>
                    <View
                      style={{
                        minHeight: 46,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingHorizontal: 14,
                        gap: 10,
                        backgroundColor: theme().bgSubtleSurface,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                        <StatusDot
                          color={voiceReadiness().hasError ? theme().rose : theme().amber}
                          size={3.5}
                          pulse={voiceReadiness().downloading}
                        />
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 11,
                            color: theme().textMuted,
                            numberOfLines: 1,
                          }}
                        >
                          {voiceReadiness().downloading
                            ? L(
                                `离线语音包下载中 ${Math.round(voiceReadiness().progress * 100)}%`,
                                `Downloading voice packs ${Math.round(voiceReadiness().progress * 100)}%`,
                              )
                            : L(
                                "按住说话与实时对话需离线语音包",
                                "Push to Talk & Live Voice require offline voice packs",
                              )}
                        </Text>
                      </View>
                      <UIButton
                        label={voiceReadiness().actionLabel}
                        variant="ghost"
                        size="md"
                        tone={() => (voiceReadiness().hasError ? "rose" : "amber")}
                        onPress={() => {
                          playSfx("confirm");
                          props.onChangeTab("audio");
                        }}
                      />
                    </View>
                  </If>
                </View>
              </View>

              <View>
                <SettingsGroupHeader title={L("桌面协同", "Desktop Control")} icon={slidersIcon} />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      minHeight: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 8,
                      gap: 10,
                    }}
                  >
                    <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        {L("手动接管自动暂停", "Pause on Manual Takeover")}
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                        {L(
                          "任务中移动鼠标即暂停 · 保留当前进度",
                          "Pause when you move the mouse · keeps progress",
                        )}
                      </Text>
                    </View>
                    <PillToggle
                      enabled={() => settings().mouseTakeoverGuard}
                      onPress={() => {
                        const next = !settings().mouseTakeoverGuard;
                        setMouseTakeoverGuard(next);
                        playSfx("confirm");
                      }}
                    />
                  </View>
                </View>
              </View>
            </View>
          </If>

          {/* Tab 2: Audio & Voice — surface required offline packs at the top until ready */}
          <If when={props.activeTab() === "audio"}>
            <View style={{ gap: 16 }}>
              <If when={!isLocalVoiceReady()}>
                <View style={{ gap: 16 }}>
                  {renderOfflinePacksSection()}
                  {renderSoundAndVoiceSection()}
                </View>
              </If>
              <If when={isLocalVoiceReady()}>
                <View style={{ gap: 16 }}>
                  {renderSoundAndVoiceSection()}
                  {renderOfflinePacksSection()}
                </View>
              </If>
            </View>
          </If>

          {/* Tab 3: System */}
          <If when={props.activeTab() === "system"}>
            <View style={{ gap: 16 }}>
              <View>
                <SettingsGroupHeader title={L("界面语言", "Language")} icon={globeIcon} />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      minHeight: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 8,
                      gap: 10,
                    }}
                  >
                    <View style={{ gap: 2, flex: 1, minWidth: 0 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        {L("显示语言", "Display Language")}
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                        {L(
                          "跟随系统或手动切换中英文界面",
                          "Follow macOS or switch between Chinese and English",
                        )}
                      </Text>
                    </View>
                    <SegmentedControl<AppLanguage>
                      size="sm"
                      width={204}
                      value={appLanguage}
                      onChange={(next) => {
                        setLanguage(next);
                        playSfx("confirm");
                      }}
                      options={[
                        { value: "system", label: L("跟随系统", "System") },
                        { value: "zh-CN", label: "中文" },
                        { value: "en", label: "English" },
                      ]}
                    />
                  </View>
                </View>
              </View>

              <NetworkSettingsSection />

              <WebDavSettingsSection />

              <UpdateSettingsSection />

              <View>
                <SettingsGroupHeader title={L("权限", "Permissions")} icon={shieldIcon} />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      minHeight: 46,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 8,
                      gap: 10,
                    }}
                  >
                    <View style={{ gap: 2 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, fontWeight: "500", color: theme().textPrimary }}>
                        {L("系统权限", "System Permissions")}
                      </Text>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          fontVariant: ["tabular-nums"],
                          color: theme().textMuted,
                        }}
                      >
                        {L(
                          `已开启 ${coreGranted()}/${coreTotal()}`,
                          `${coreGranted()}/${coreTotal()} granted`,
                        )}
                      </Text>
                    </View>
                    <UIButton
                      label={L("管理权限", "Manage")}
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
            </View>
          </If>
          </SmoothTabTransition>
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
