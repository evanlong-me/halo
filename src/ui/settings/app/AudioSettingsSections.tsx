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

export function createOfflineVoiceRenderers(voiceReadiness: () => ReturnType<typeof getVoiceReadinessSummary>) {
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
                  ? "下载识别与播报包，开启语音模式"
                  : "下载极速识别包 · 开启按住说话"}
              </Text>
              <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                {`本地运行 · 约 ${formatBytes(voiceReadiness().missingBytes)}`}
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
                : "需先下载语音播报包"}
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
                  <SvgIcon src={chevronsUpDownIcon} size={11.5} color={theme().textMuted} />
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
                ? "1.75 GB · 方言与中英混说高精度"
                : "228 MB · 30–80 ms 极速流式识别"}
            </Text>
          </View>
          <SegmentedControl<"sensevoice" | "qwen">
            size="md"
            width={220}
            value={() => (settings().localAsrEngine === "qwen" ? "qwen" : "sensevoice")}
            onChange={(engine) => {
              setLocalAsrEngine(engine);
            }}
            options={[
              { value: "sensevoice", label: "SenseVoice 极速" },
              { value: "qwen", label: "Qwen3 多语言" },
            ]}
          />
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
                ? "边说边做 · 等待播报自然衔接"
                : "极速执行 · 跳过语音播报"}
            </Text>
          </View>
          <SegmentedControl<"execution" | "voice">
            size="md"
            width={172}
            value={() => (isVoiceInteractionMode() ? "voice" : "execution")}
            onChange={(mode) => {
              setInteractionMode(mode);
              if (mode === "execution") {
                stopVoiceAll();
              }
            }}
            options={[
              { value: "execution", label: "执行模式" },
              { value: "voice", label: "语音模式" },
            ]}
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
              确认与状态切换轻提示音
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

  return { renderOfflinePacksSection, renderSoundAndVoiceSection };
}
