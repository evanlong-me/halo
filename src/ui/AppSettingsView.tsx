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
  signOutDesktopAccount,
} from "../agent/account";
import { prepareFeedbackDraft } from "../agent/feedback";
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
} from "../agent/voice";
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
} from "../llm/providers";
import type { LocalModelId, PermissionItem, PttHotkeyConfig, VoiceHotkeyTarget, VoiceModelState } from "../native";
import { NetworkSettingsSection, UpdateSettingsSection } from "./AssistantSettingsSections";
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
  const voiceReadiness = () => getVoiceReadinessSummary();
  const canOneClickDownloadRequired = () => {
    const st = voiceStatus();
    const asrIdle = st.asr.status === "not_downloaded" || st.asr.status === "error";
    const ttsIdle = st.tts.status === "not_downloaded" || st.tts.status === "error";
    return !isLocalVoiceReady() && (asrIdle || ttsIdle);
  };

  const renderOfflineModelRow = (opts: {
    id: LocalModelId;
    state: () => VoiceModelState;
    fallbackTotalBytes: number;
    borderedBottom?: boolean;
  }) => {
    const meta = LOCAL_VOICE_MODEL_META[opts.id];
    const st = opts.state;
    const isDownloading = () => st().status === "downloading";
    const isReady = () => st().status === "ready";
    const isError = () => st().status === "error";
    const isIndeterminate = () =>
      isDownloading() && (st().progress <= 0 || st().currentFile.startsWith("正在"));

    const detailLine = () => {
      const s = st();
      if (s.status === "downloading") {
        if (s.currentFile.startsWith("正在")) return s.currentFile;
        return [formatSpeed(s.speedBytesPerSec), s.sourceLabel].filter(Boolean).join(" · ") || "正在拉取模型文件…";
      }
      if (s.status === "ready") {
        return `已就绪 · ${formatBytes(s.downloadedBytes)}`;
      }
      if (s.status === "error") {
        return s.error || "下载失败，请重试";
      }
      return `${meta.summary} · 约 ${formatBytes(s.totalBytes || opts.fallbackTotalBytes)}`;
    };

    return (
      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 11,
          gap: 8,
          borderBottomWidth: opts.borderedBottom ? 1 : 0,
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
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <StatusDot
                color={
                  isReady()
                    ? theme().emerald
                    : isDownloading()
                      ? theme().amber
                      : isError()
                        ? theme().rose
                        : meta.required
                          ? theme().amber
                          : theme().textFaint
                }
                size={3.5}
                pulse={isDownloading()}
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 12,
                  fontWeight: "500",
                  color: theme().textPrimary,
                }}
              >
                {meta.title}
              </Text>
              <View
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                  borderRadius: 5,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgPillSubtle,
                  borderWidth: 0.5,
                  borderColor: theme().dividerSoft,
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10,
                    color: theme().textSecondary,
                    numberOfLines: 1,
                  }}
                >
                  {meta.modelTag}
                </Text>
              </View>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 10,
                  color: meta.required && !isReady() ? theme().amber : theme().textFaint,
                }}
              >
                {meta.badgeLabel}
              </Text>
            </View>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                color: isError() ? theme().rose : theme().textMuted,
                numberOfLines: 1,
              }}
            >
              {detailLine()}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <If when={!isReady() && !isDownloading()}>
              <UIButton
                label={isError() ? "重试" : "下载"}
                variant={meta.required && !isError() ? "primary" : "secondary"}
                size="md"
                onPress={() => {
                  playSfx("confirm");
                  void downloadVoiceModel(opts.id);
                }}
              />
            </If>
            <If when={isDownloading()}>
              <UIButton
                label="取消"
                variant="danger"
                size="md"
                onPress={() => {
                  playSfx("stop");
                  void cancelVoiceDownload(opts.id);
                }}
              />
            </If>
            <If when={isReady()}>
              <IconButton
                icon={trashIcon}
                danger
                tooltip="删除离线包"
                onPress={() => {
                  playSfx("back");
                  void deleteVoiceModel(opts.id);
                }}
              />
            </If>
          </View>
        </View>
        <If when={isDownloading()}>
          <DownloadProgressBar
            progress={st().progress}
            indeterminate={isIndeterminate()}
          />
        </If>
      </View>
    );
  };

  const renderOfflinePacksSection = () => (
    <View>
      <SettingsGroupHeader
        title="离线语音包（按需可选）"
        icon={downloadIcon}
        dotColor={
          isLocalVoiceReady()
            ? theme().emerald
            : voiceReadiness().hasError
              ? theme().rose
              : theme().textFaint
        }
        right={
          isLocalVoiceReady()
            ? isVoiceInteractionMode()
              ? "语音模式已就绪"
              : "语音输入已就绪"
            : "可选下载"
        }
      />
      <View style={settingsCardStyle()}>
        <If when={canOneClickDownloadRequired()}>
          <View
            style={{
              minHeight: 46,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              paddingVertical: 8,
              gap: 10,
              backgroundColor: theme().bgSubtleSurface,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "500", color: theme().textPrimary }}>
                {isVoiceInteractionMode()
                  ? "下载极速识别与语音播报即可开启完整语音模式"
                  : "下载 228 MB 极速流式识别即可按住说话（其余均为可选）"}
              </Text>
              <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                {`本地运行零隐私外传 · 预计约 ${formatBytes(voiceReadiness().missingBytes)}`}
              </Text>
            </View>
            <UIButton
              label={isVoiceInteractionMode() ? "一键下载" : "下载极速识别"}
              variant="primary"
              size="md"
              onPress={() => {
                playSfx("confirm");
                void downloadRequiredVoiceModels();
              }}
            />
          </View>
        </If>

        {renderOfflineModelRow({
          id: "asr_fast",
          state: () =>
            voiceStatus().asrFast ?? {
              id: "asr_fast",
              name: "极速流式识别",
              status: "not_downloaded",
              downloadedBytes: 0,
              totalBytes: 239_315_000,
              progress: 0,
              speedBytesPerSec: 0,
              sourceLabel: "",
              currentFile: "",
              error: null,
            },
          fallbackTotalBytes: 239_315_000,
          borderedBottom: true,
        })}
        {renderOfflineModelRow({
          id: "asr",
          state: () => voiceStatus().asr,
          fallbackTotalBytes: 1_880_546_725,
          borderedBottom: true,
        })}
        {renderOfflineModelRow({
          id: "tts",
          state: () => voiceStatus().tts,
          fallbackTotalBytes: 3_080_141_659,
          borderedBottom: false,
        })}
      </View>
    </View>
  );

  const renderSoundAndVoiceSection = () => (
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
            paddingVertical: 7,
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
                : "需先下载 Qwen3-TTS-1.7B-8bit"}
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
              size="md"
              disabled={() => !isTtsReady()}
              onPress={() => void previewLocalVoice(settings().localTtsVoice)}
            />
          </View>
        </View>

        <View
          style={{
            minHeight: 50,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 8,
            gap: 10,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ gap: 1, flex: 1, minWidth: 0 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
              语音识别引擎
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              {settings().localAsrEngine === "qwen"
                ? "Qwen3-ASR（1.75 GB）：多方言与专业英文高精度"
                : "SenseVoice 极速（228 MB）：30–80ms 边说边转（未下载时自动回退 Qwen3）"}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <ChoiceChip
              label="SenseVoice 极速"
              selected={() => settings().localAsrEngine !== "qwen"}
              onPress={() => {
                setLocalAsrEngine("sensevoice");
                playSfx("confirm");
              }}
            />
            <ChoiceChip
              label="Qwen3 多语言"
              selected={() => settings().localAsrEngine === "qwen"}
              onPress={() => {
                setLocalAsrEngine("qwen");
                playSfx("confirm");
              }}
            />
          </View>
        </View>

        <View
          style={{
            minHeight: 50,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 8,
            gap: 10,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ gap: 1, flex: 1, minWidth: 0 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
              交互模式
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              {isVoiceInteractionMode()
                ? "语音模式：边说边做、等待语音播报自然衔接"
                : "执行模式（默认）：极速执行，不等待语音播报"}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <ChoiceChip
              label="执行模式"
              selected={() => !isVoiceInteractionMode()}
              onPress={() => {
                setInteractionMode("execution");
                stopVoiceAll();
                playSfx("confirm");
              }}
            />
            <ChoiceChip
              label="语音模式"
              selected={() => isVoiceInteractionMode()}
              onPress={() => {
                setInteractionMode("voice");
                playSfx("confirm");
              }}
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
  );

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
        <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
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
                            : "实时对话与按住说话需先下载离线语音包"}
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
                        执行长任务时移动鼠标自动暂停并保留当前进度，避免抢光标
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
                            {`已绑定 · ${accountState().account?.deviceName ?? "当前 Mac"}`}
                          </Text>
                        </View>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                          <UIButton
                            label="退出登录"
                            variant="ghost"
                            size="md"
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

              <View>
                <SettingsGroupHeader title="问题反馈" icon={slidersIcon} />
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
                      <Text style={{ ...TEXT_BASE, fontSize: 12, fontWeight: "500", color: theme().textPrimary }}>
                        直接提交问题反馈
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                        也可在对话中直接让 Halo 反馈问题，自动附带脱敏日志
                      </Text>
                    </View>
                    <UIButton
                      label="反馈问题"
                      variant="secondary"
                      size="md"
                      onPress={() => {
                        playSfx("confirm");
                        void prepareFeedbackDraft({ source: "user_manual" });
                      }}
                    />
                  </View>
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
