import { Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  cancelPendingFeedbackDraft,
  feedbackNotice,
  feedbackSubmitting,
  pendingFeedbackDraft,
  submitPendingFeedbackDraft,
  updatePendingFeedbackDraft,
  type FeedbackCategory,
} from "../agent/feedback";
import { playSfx } from "../agent/sfx";
import { ChoiceChip, inputBoxStyle, PillToggle, StatusDot, UIButton } from "./primitives";
import { TEXT_BASE, theme } from "./theme";

const CATEGORY_OPTIONS: Array<{ id: FeedbackCategory; label: string }> = [
  { id: "bug", label: "功能异常" },
  { id: "gui_accuracy", label: "点击/识别" },
  { id: "voice", label: "语音/ASR" },
  { id: "model", label: "模型回复" },
  { id: "performance", label: "卡顿耗时" },
  { id: "other", label: "其他" },
];

function formatKb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function FeedbackDraftCard() {
  const draft = () => pendingFeedbackDraft();
  const notice = () => feedbackNotice();

  return (
    <View>
      <If when={draft() !== null}>
        <View
          style={{
            paddingHorizontal: 16,
            paddingVertical: 12,
            gap: 8,
            backgroundColor: theme().bgSubtleSurface,
            borderTopWidth: 1,
            borderColor: theme().divider,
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
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
              <StatusDot color={theme().emerald} size={3.5} />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 12,
                  fontWeight: "600",
                  color: theme().textPrimary,
                  numberOfLines: 1,
                }}
              >
                {draft()?.source === "agent_prefilled"
                  ? "Halo 已预填问题反馈（请确认后提交）"
                  : "提交问题反馈"}
              </Text>
            </View>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10,
                color: theme().textFaint,
                fontVariant: ["tabular-nums"],
              }}
            >
              {`macOS ${draft()?.environment.osVersion ?? ""} · v${draft()?.environment.appVersion ?? ""}`}
            </Text>
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            <Each of={CATEGORY_OPTIONS} key={(c) => c.id}>
              {(cat) => (
                <ChoiceChip
                  label={cat().label}
                  selected={() => draft()?.category === cat().id}
                  onPress={() => updatePendingFeedbackDraft({ category: cat().id })}
                />
              )}
            </Each>
          </View>

          <Input
            value={draft()?.title ?? ""}
            onChange={({ value }) => updatePendingFeedbackDraft({ title: value })}
            placeholder="问题简述（标题）…"
            style={{ ...inputBoxStyle(), fontSize: 12 }}
          />

          <Input
            value={draft()?.description ?? ""}
            onChange={({ value }) => updatePendingFeedbackDraft({ description: value })}
            placeholder="补充复现步骤或现象描述（已自动脱敏）…"
            style={{ ...inputBoxStyle(), fontSize: 11.5 }}
          />

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
              <PillToggle
                enabled={() => Boolean(draft()?.includeLogs)}
                onPress={() =>
                  updatePendingFeedbackDraft({ includeLogs: !(draft()?.includeLogs ?? true) })
                }
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 10.5,
                  color: theme().textMuted,
                  numberOfLines: 1,
                }}
              >
                {draft()?.includeLogs
                  ? `附带脱敏日志 ${draft()?.logEntries.length ?? 0} 条 · 约 ${formatKb(draft()?.estimatedBytes ?? 0)}`
                  : "不附带日志（仅上报描述与环境摘要）"}
              </Text>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <UIButton
                label="取消"
                variant="secondary"
                size="sm"
                disabled={() => feedbackSubmitting()}
                onPress={() => {
                  playSfx("back");
                  cancelPendingFeedbackDraft();
                }}
              />
              <UIButton
                label={feedbackSubmitting() ? "提交中…" : "确认提交"}
                variant="primary"
                size="sm"
                disabled={() => feedbackSubmitting()}
                onPress={() => {
                  playSfx("confirm");
                  void submitPendingFeedbackDraft();
                }}
              />
            </View>
          </View>
        </View>
      </If>

      <If when={notice() !== null && draft() === null}>
        <View
          style={{
            minHeight: 34,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            paddingVertical: 6,
            backgroundColor: theme().bgSubtleSurface,
            borderTopWidth: 1,
            borderColor: theme().divider,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
            <StatusDot
              color={notice()?.ok ? theme().emerald : theme().rose}
              size={3.5}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                color: notice()?.ok ? theme().textPrimary : theme().rose,
                numberOfLines: 1,
              }}
            >
              {notice()?.text ?? ""}
            </Text>
          </View>
          <UIButton
            label="关闭"
            variant="ghost"
            size="sm"
            onPress={() => feedbackNotice.set(null)}
          />
        </View>
      </If>
    </View>
  );
}
