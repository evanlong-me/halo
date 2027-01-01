import { Text, View } from "nsh";
import { TextView } from "nsh/base";
import { L } from "../../i18n";
import { volumeIcon } from "../icons";
import { isLocalSpeechBusy, realtimeLiveActive } from "../../agent/live";
import {
  agentStatus,
  extractSpokenSummary,
  replayStage,
} from "../../agent/runtime";
import { activeAgent } from "../../agent/memory/sessions";
import {
  normalizeMarkdownForDisplay,
  outcomeSpeaking,
  stopVoiceAll,
  toggleSpeakOutcome,
  voiceStatus,
} from "../../agent/voice";
import { playSfx } from "../../agent/voice/sfx";
import { settingsCardStyle, StatusDot, SvgIcon, UIButton } from "../primitives";
import { TEXT_BASE, theme } from "../theme";

export function DetailOutcomeCard(props: { displayOutcome: () => string }) {
  const isSpeaking = () =>
    replayStage() === "speak" || outcomeSpeaking() || voiceStatus().speaking || isLocalSpeechBusy();

  return (
    <View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 4,
          marginBottom: 6,
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <If when={isSpeaking()}>
            <StatusDot color={theme().emerald} size={3.5} pulse />
          </If>
          <If when={!isSpeaking()}>
            <SvgIcon src={volumeIcon} size={11.5} color={theme().textMuted} />
          </If>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 11,
              fontWeight: "500",
              color: theme().textMuted,
            }}
          >
            {L("执行结果", "Outcome")}
          </Text>
        </View>
        <If when={Boolean(props.displayOutcome()) && agentStatus() !== "running"}>
          <UIButton
            label={isSpeaking() ? L("停止播报", "Stop") : L("播报", "Speak")}
            icon={volumeIcon}
            variant="secondary"
            size="sm"
            tone={() => (isSpeaking() ? "emerald" : "default")}
            onPress={() => {
              if (isSpeaking()) {
                if (!realtimeLiveActive()) playSfx("back");
                if (replayStage() === "speak") {
                  replayStage.set("idle");
                }
                stopVoiceAll();
                return;
              }
              const text = props.displayOutcome();
              if (!text) return;
              if (!realtimeLiveActive()) playSfx("confirm");
              const spoken = extractSpokenSummary(text) || text;
              void toggleSpeakOutcome(spoken, activeAgent()?.prompt ?? "");
            }}
          />
        </If>
      </View>
      <View
        style={{
          ...settingsCardStyle(),
          paddingHorizontal: 14,
          paddingVertical: 11,
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 10,
        }}
      >
        <View style={{ flex: 1 }}>
          <If when={Boolean(props.displayOutcome())}>
            <TextView
              markdown={normalizeMarkdownForDisplay(props.displayOutcome())}
              selectable
              links="open"
              options={{ streaming: agentStatus() === "running" }}
              codeBlockActions={[{ id: "copy" }]}
              onCodeBlockAction={() => playSfx("confirm")}
              styles={{
                root: {
                  ...TEXT_BASE,
                  fontSize: 12.5,
                  lineHeight: 19,
                  color: replayStage() === "speak" ? theme().emerald : theme().textBody,
                },
                paragraph: {
                  ...TEXT_BASE,
                  fontSize: 12.5,
                  lineHeight: 19,
                  marginBottom: 6,
                  color: replayStage() === "speak" ? theme().emerald : theme().textBody,
                },
                heading1: {
                  ...TEXT_BASE,
                  fontSize: 13.5,
                  fontWeight: "600",
                  marginTop: 6,
                  marginBottom: 4,
                  color: theme().textPrimary,
                },
                heading2: {
                  ...TEXT_BASE,
                  fontSize: 13,
                  fontWeight: "600",
                  marginTop: 6,
                  marginBottom: 4,
                  color: theme().textPrimary,
                },
                heading3: {
                  ...TEXT_BASE,
                  fontSize: 12.5,
                  fontWeight: "600",
                  marginTop: 6,
                  marginBottom: 3,
                  color: theme().textPrimary,
                },
                listItem: {
                  ...TEXT_BASE,
                  fontSize: 12.5,
                  lineHeight: 19,
                  marginBottom: 3,
                  color: replayStage() === "speak" ? theme().emerald : theme().textBody,
                },
              }}
            />
          </If>
          <If when={!props.displayOutcome()}>
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
              {agentStatus() === "running"
                ? L("等待执行完成…", "Waiting for completion…")
                : agentStatus() === "error"
                  ? L("任务未完成，暂无播报", "Task did not finish — no readout available")
                  : L("暂无播报内容", "No spoken summary")}
            </Text>
          </If>
        </View>
      </View>
    </View>
  );
}
