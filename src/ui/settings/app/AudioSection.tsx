import { chevronsUpDownIcon, volumeIcon } from "../../icons";
import { Text, View } from "nsh";
import { Select } from "nsh/base";
import { L } from "../../../i18n";
import { playSfx, syncSfxEnabled } from "../../../agent/voice/sfx";
import {
  getVoiceDialectLabel,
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
      <SettingsGroupHeader title={L("声音与音色", "Sound & Voice")} icon={volumeIcon} />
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
              {L("语音音色", "Voice")}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              {isTtsReady()
                ? getVoiceDialectProfile(settings().localTtsVoice).dialectLabel
                : L("需先下载语音播报包", "Requires TTS voice pack")}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Select
              value={settings().localTtsVoice}
              items={(voiceStatus().voices.length > 0
                ? voiceStatus().voices
                : [
                    { id: "Vivian", label: "Vivian", note: getVoiceDialectLabel("Vivian") },
                    { id: "Eric", label: "Eric", note: getVoiceDialectLabel("Eric") },
                    { id: "Dylan", label: "Dylan", note: getVoiceDialectLabel("Dylan") },
                    { id: "Serena", label: "Serena", note: getVoiceDialectLabel("Serena") },
                    { id: "Uncle_Fu", label: "Uncle Fu", note: getVoiceDialectLabel("Uncle_Fu") },
                  ]
              ).map((v) => ({
                value: v.id,
                title: `${v.label} · ${getVoiceDialectLabel(v.id)}`,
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
                  ? L("停止", "Stop")
                  : L("试听", "Preview")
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
              {L("语音识别引擎", "Speech Recognition Engine")}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              {settings().localAsrEngine === "qwen"
                ? isQwenAsrReady()
                  ? L(
                      "1.75 GB · 方言与中英混说高精度",
                      "1.75 GB · high-accuracy multilingual & dialects",
                    )
                  : isFastSenseVoiceReady()
                    ? L(
                        "尚未下载 Qwen3 离线包 · 当前自动回退 SenseVoice",
                        "Qwen3 pack missing · falling back to SenseVoice",
                      )
                    : L(
                        "1.75 GB · 需在下方下载多语言高精度识别包",
                        "1.75 GB · download the multilingual ASR pack below",
                      )
                : isFastSenseVoiceReady()
                  ? L(
                      "228 MB · 30–80 ms 极速流式识别",
                      "228 MB · 30–80 ms fast streaming ASR",
                    )
                  : isQwenAsrReady()
                    ? L(
                        "尚未下载 SenseVoice 离线包 · 当前自动回退 Qwen3",
                        "SenseVoice pack missing · falling back to Qwen3",
                      )
                    : L(
                        "228 MB · 需在下方下载极速流式识别包",
                        "228 MB · download the Fast Streaming ASR pack below",
                      )}
            </Text>
          </View>
          <SegmentedControl<"sensevoice" | "qwen">
            size="md"
            width={264}
            value={() => (settings().localAsrEngine === "qwen" ? "qwen" : "sensevoice")}
            onChange={(engine) => {
              setLocalAsrEngine(engine);
            }}
            options={[
              { value: "sensevoice", label: L("SenseVoice 极速", "SenseVoice Fast") },
              { value: "qwen", label: L("Qwen3 多语言", "Qwen3 Multi") },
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
              {L("交互模式", "Interaction Mode")}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              {isVoiceInteractionMode()
                ? L("边说边做 · 等待播报自然衔接", "Narrate as it acts with natural speech pacing")
                : L("极速执行 · 跳过语音播报", "Fast execution without spoken replies")}
            </Text>
          </View>
          <SegmentedControl<"execution" | "voice">
            size="md"
            width={192}
            value={() => (isVoiceInteractionMode() ? "voice" : "execution")}
            onChange={(mode) => {
              setInteractionMode(mode);
              if (mode === "execution") {
                stopVoiceAll();
              }
            }}
            options={[
              { value: "execution", label: L("执行模式", "Run Mode") },
              { value: "voice", label: L("语音模式", "Voice Mode") },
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
              {L("操作音效", "Sound Effects")}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              {L("确认与状态切换轻提示音", "Subtle chimes for actions and state changes")}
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
