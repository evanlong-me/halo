import { chevronsUpDownIcon, downloadIcon, keyboardIcon, shieldIcon, slidersIcon, trashIcon, volumeIcon } from "../../icons";
import { Scroll, Text, View } from "nsh";
import { Select } from "nsh/base";
import {
  cancelPttKeyCapture,
  pttCapturingTarget,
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
import { NetworkSettingsSection, UpdateSettingsSection } from "./index";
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
import { createOfflineVoiceRenderers } from "./AudioSettingsSections";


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
  const canOneClickDownloadRequired = () => {
    const st = voiceStatus();
    const asrIdle = st.asr.status === "not_downloaded" || st.asr.status === "error";
    const ttsIdle = st.tts.status === "not_downloaded" || st.tts.status === "error";
    return !isLocalVoiceReady() && (asrIdle || ttsIdle);
  };

  const { renderOfflinePacksSection, renderSoundAndVoiceSection } = createOfflineVoiceRenderers(voiceReadiness);

  const hotkeyTargetName = (tgt: VoiceHotkeyTarget): string => {
    switch (tgt) {
      case "live_toggle":
        return "实时对话";
      case "window_toggle":
        return "显示或隐藏窗口";
      case "stop_back":
        return "停止或返回";
      default:
        return "按住说话";
    }
  };

  const resetHotkeyToDefault = (target: VoiceHotkeyTarget) => {
    playSfx("back");
    if (target === "live_toggle") {
      setLiveToggleHotkey({ ...DEFAULT_LIVE_TOGGLE_HOTKEY });
      void syncPttConfig({ liveToggleHotkey: DEFAULT_LIVE_TOGGLE_HOTKEY });
      voiceNotice.set({ ok: true, text: `实时对话已恢复为 ${DEFAULT_LIVE_TOGGLE_HOTKEY.label}` });
    } else if (target === "window_toggle") {
      setWindowToggleHotkey({ ...DEFAULT_WINDOW_TOGGLE_HOTKEY });
      voiceNotice.set({
        ok: true,
        text: `显示或隐藏窗口已恢复为 ${DEFAULT_WINDOW_TOGGLE_HOTKEY.label}`,
      });
    } else if (target === "stop_back") {
      setStopBackHotkey({ ...DEFAULT_STOP_BACK_HOTKEY });
      void syncPttConfig({ stopBackHotkey: DEFAULT_STOP_BACK_HOTKEY, stopBackEnabled: false });
      voiceNotice.set({ ok: true, text: `停止或返回已恢复为 ${DEFAULT_STOP_BACK_HOTKEY.label}` });
    } else {
      setPttHotkey({ ...DEFAULT_PTT_HOTKEY });
      void syncPttConfig({ pttHotkey: DEFAULT_PTT_HOTKEY });
      voiceNotice.set({ ok: true, text: `按住说话已恢复为 ${DEFAULT_PTT_HOTKEY.label}` });
    }
  };

  const toggleCaptureForTarget = (target: VoiceHotkeyTarget) => {
    if (pttCapturingTarget() === target) {
      void cancelPttKeyCapture();
      return;
    }
    void startPttKeyCapture(target, (spec, tgt) => {
      voiceNotice.set({
        ok: true,
        text: `${hotkeyTargetName(tgt)}已设为 ${formatHotkeySymbol(spec.label)}`,
      });
    });
  };

  const renderHotkeySlot = (opts: {
    target: VoiceHotkeyTarget;
    title: string;
    enabled?: () => boolean;
    onToggleEnabled?: () => void;
    keyLabel?: () => string;
    current: () => PttHotkeyConfig;
    defaultSpec: PttHotkeyConfig;
    borderedBottom?: boolean;
  }) => {
    const isCapturing = () => pttCapturingTarget() === opts.target;
    const isCustomized = () => !isSameHotkey(opts.current(), opts.defaultSpec);
    const isEnabled = () => (opts.enabled ? opts.enabled() : true);
    const displayKey = () => (opts.keyLabel ? opts.keyLabel() : opts.current().label);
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
          opacity: isEnabled() ? 1 : 0.6,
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
          <Keycap label={displayKey()} />
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <If when={isCustomized() && !isCapturing()}>
            <UIButton
              label="恢复默认"
              variant="ghost"
              size="md"
              onPress={() => resetHotkeyToDefault(opts.target)}
            />
          </If>
          <UIButton
            label={isCapturing() ? "请按键…" : "自定义按键"}
            variant="secondary"
            size="md"
            minWidth={84}
            active={isCapturing}
            tone={() => (isCapturing() ? "amber" : "default")}
            onPress={() => toggleCaptureForTarget(opts.target)}
          />
          <If when={Boolean(opts.enabled && opts.onToggleEnabled)}>
            <PillToggle
              enabled={() => (opts.enabled ? opts.enabled() : true)}
              onPress={() => opts.onToggleEnabled?.()}
              onLabel="开启"
              offLabel="关闭"
            />
          </If>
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
            {
              value: "audio",
              label: "语音",
              dotColor: () =>
                isLocalVoiceReady()
                  ? null
                  : voiceReadiness().hasError
                    ? theme().rose
                    : theme().amber,
            },
            { value: "system", label: "系统" },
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
                  title="快捷键"
                  icon={keyboardIcon}
                  right="按 Esc 取消录制"
                  dotColor={pttCapturingTarget() ? theme().amber : undefined}
                />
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
                    defaultSpec: DEFAULT_LIVE_TOGGLE_HOTKEY,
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
                    defaultSpec: DEFAULT_PTT_HOTKEY,
                    borderedBottom: true,
                  })}
                  {renderHotkeySlot({
                    target: "window_toggle",
                    title: "显示或隐藏窗口",
                    keyLabel: () => props.shortcutLabel() || settings().windowToggleHotkey.label,
                    current: () => settings().windowToggleHotkey,
                    defaultSpec: DEFAULT_WINDOW_TOGGLE_HOTKEY,
                    borderedBottom: true,
                  })}
                  {renderHotkeySlot({
                    target: "stop_back",
                    title: "停止或返回",
                    current: () => settings().stopBackHotkey,
                    defaultSpec: DEFAULT_STOP_BACK_HOTKEY,
                    borderedBottom: !isLocalVoiceReady(),
                  })}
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
                            ? `离线语音包下载中 ${Math.round(voiceReadiness().progress * 100)}%`
                            : "按住说话与实时对话需离线语音包"}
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
                <SettingsGroupHeader title="桌面协同" icon={slidersIcon} />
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
                        手动接管自动暂停
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                        任务中移动鼠标即暂停 · 保留当前进度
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
              <NetworkSettingsSection />

              <UpdateSettingsSection />

              <View>
                <SettingsGroupHeader title="权限" icon={shieldIcon} />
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
