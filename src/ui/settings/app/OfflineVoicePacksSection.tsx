import { downloadIcon, trashIcon } from "../../icons";
import { Text, View } from "nsh";
import { playSfx } from "../../../agent/voice/sfx";
import {
  canDownloadRequiredVoiceModels,
  cancelVoiceDownload,
  deleteVoiceModel,
  downloadRequiredVoiceModels,
  downloadVoiceModel,
  formatBytes,
  formatSpeed,
  getVoiceReadinessSummary,
  isLocalVoiceReady,
  LOCAL_VOICE_MODEL_META,
  voiceStatus,
} from "../../../agent/voice";
import { isVoiceInteractionMode, settings } from "../../../llm/providers";
import type { LocalModelId, VoiceModelState } from "../../../native";
import {
  DownloadProgressBar,
  IconButton,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  UIButton,
} from "../../primitives";
import { TEXT_BASE, theme } from "../../theme";

export function createOfflinePacksSection(
  voiceReadiness: () => ReturnType<typeof getVoiceReadinessSummary>,
) {
  const canOneClickDownloadRequired = () => canDownloadRequiredVoiceModels(voiceStatus());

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
        return (
          [formatSpeed(s.speedBytesPerSec), s.sourceLabel].filter(Boolean).join(" · ") ||
          "正在拉取模型文件…"
        );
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
          <DownloadProgressBar progress={st().progress} indeterminate={isIndeterminate()} />
        </If>
      </View>
    );
  };

  return () => (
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
              <Text
                style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "500", color: theme().textPrimary }}
              >
                {isVoiceInteractionMode()
                  ? "下载识别与播报包，开启语音模式"
                  : settings().localAsrEngine === "qwen"
                    ? "下载 Qwen3 多语言识别包 · 开启按住说话"
                    : "下载极速识别包 · 开启按住说话"}
              </Text>
              <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                {`本地运行 · 约 ${formatBytes(voiceReadiness().missingBytes)}`}
              </Text>
            </View>
            <UIButton
              label={
                isVoiceInteractionMode()
                  ? "一键下载"
                  : settings().localAsrEngine === "qwen"
                    ? "下载 Qwen3 识别"
                    : "下载极速识别"
              }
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
}
