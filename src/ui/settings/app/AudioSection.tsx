import { chevronsUpDownIcon, volumeIcon } from "../../icons";
import { Text, View } from "nsh";
import { Select } from "nsh/base";
import { playSfx, syncSfxEnabled } from "../../../agent/voice/sfx";
import {
  getVoiceDialectProfile,
  getVoiceReadinessSummary,
  isFastSenseVoiceReady,
  isQwenAsrReady,
  isTtsReady,
  previewingVoiceId,
  previewLocalVoice,
  stopVoiceAll,
  voiceStatus,
} from "../../../agent/voice";
import {
  isVoiceInteractionMode,
  setInteractionMode,
  setLocalAsrEngine,
  setLocalTtsVoice,
  setSoundEffectsEnabled,
  settings,
} from "../../../llm/providers";
import {
  PillToggle,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
  SvgIcon,
  UIButton,
} from "../../primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "../../theme";
import { createOfflinePacksSection } from "./OfflineVoicePacksSection";

export function createOfflineVoiceRenderers(
  voiceReadiness: () => ReturnType<typeof getVoiceReadinessSummary>,
) {
  const renderOfflinePacksSection = createOfflinePacksSection(voiceReadiness);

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
                ? isQwenAsrReady()
                  ? "1.75 GB · 方言与中英混说高精度"
                  : isFastSenseVoiceReady()
                    ? "尚未下载 Qwen3 离线包 · 当前自动回退 SenseVoice"
                    : "1.75 GB · 需在下方下载多语言高精度识别包"
                : isFastSenseVoiceReady()
                  ? "228 MB · 30–80 ms 极速流式识别"
                  : isQwenAsrReady()
                    ? "尚未下载 SenseVoice 离线包 · 当前自动回退 Qwen3"
                    : "228 MB · 需在下方下载极速流式识别包"}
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
