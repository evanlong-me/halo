import { effect, Image, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import haloMark from "../../assets/halo-mark.png";
import {
  closeFeedbackWindow,
  feedbackNotice,
  feedbackRaiseSeq,
  feedbackSubmittedReceipt,
  feedbackSubmitting,
  feedbackWindowOpen,
  pendingFeedbackDraft,
  submitPendingFeedbackDraft,
  updatePendingFeedbackDraft,
  type FeedbackCategory,
} from "../agent/feedback";
import { playSfx } from "../agent/sfx";
import { Native } from "../native";
import { ChoiceChip, inputBoxStyle, PillToggle, StatusDot, UIButton } from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_APPEARANCE } from "./theme";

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

export function FeedbackPromptWindow() {
  const draft = () => pendingFeedbackDraft();
  const receipt = () => feedbackSubmittedReceipt();
  const notice = () => feedbackNotice();
  const isOpen = () => feedbackWindowOpen() && (draft() !== null || receipt() !== null);

  // Reliably center, raise, and focus the floating feedback dialog above all macOS windows.
  effect(() => {
    const seq = feedbackRaiseSeq();
    if (!isOpen()) return;
    void seq;
    const raise = () => {
      const win = Window.get("feedback-prompt");
      if (!win) return;
      win.center();
      win.show();
      win.focus();
      void Native.ensureWindowsShareable().catch(() => undefined);
    };
    raise();
    const timer = setTimeout(raise, 45);
    return () => clearTimeout(timer);
  });

  const headline = () => {
    if (receipt() && !draft()) {
      return receipt()?.submittedBy === "agent" ? "Halo 已代为提交反馈" : "反馈已提交";
    }
    if (feedbackSubmitting()) return "正在提交反馈";
    return draft()?.source === "agent_prefilled" ? "Halo 已整理问题反馈" : "问题反馈";
  };

  const statusDotColor = () => {
    if (receipt() && !draft()) return theme().emerald;
    if (feedbackSubmitting()) return theme().amber;
    if (notice() && !notice()?.ok) return theme().rose;
    return theme().dotActive;
  };

  const envBadge = () => {
    const d = draft();
    if (!d) return "已收悉";
    const osText = d.environment.osVersion ? `macOS ${d.environment.osVersion}` : "macOS";
    const verText = d.environment.appVersion ? `v${d.environment.appVersion}` : "";
    return verText ? `${osText} · ${verText}` : osText;
  };

  return (
    <Window
      id="feedback-prompt"
      title="Halo 问题反馈"
      open={isOpen()}
      kind="dialog"
      frame="none"
      transparent
      shadow
      level="floating"
      workspaces="all"
      backdrop="none"
      defaultSize={{ width: 432, height: 468 }}
      minSize={{ width: 404, height: 420 }}
      defaultPosition="center"
      resizable={false}
      movable
      activate
      closeOnBlur={false}
      closeOnEscape={!feedbackSubmitting()}
      onOpenChange={({ open }) => {
        if (!open && feedbackWindowOpen() && !feedbackSubmitting()) {
          closeFeedbackWindow();
        }
      }}
    >
      <View
        macos={{
          backdrop: {
            material: "hudWindow",
            blending: "behindWindow",
            state: "active",
          },
        }}
        style={{
          flex: 1,
          borderRadius: THEME.radiusWindow,
          borderCurve: "continuous",
          overflow: "hidden",
          backgroundColor: theme().bgWindow,
          borderWidth: 0.5,
          borderColor: theme().borderWindow,
          ...TRANSITION_APPEARANCE,
        }}
      >
        {/* Minimalist Draggable Header (matches UpdatePromptWindow aesthetic) */}
        <View
          desktop={{ windowDrag: true }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 18,
            paddingTop: 16,
            paddingBottom: 12,
            gap: 12,
          }}
        >
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 9,
              borderCurve: "continuous",
              overflow: "hidden",
              borderWidth: 0.5,
              borderColor: theme().borderWindow,
              backgroundColor: "#141518",
              flexShrink: 0,
            }}
          >
            <Image
              src={haloMark}
              style={{
                width: 36,
                height: 36,
                borderRadius: 9,
                borderCurve: "continuous",
                objectFit: "cover",
              }}
            />
          </View>

          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 14,
                  fontWeight: "600",
                  color: theme().textPrimary,
                  numberOfLines: 1,
                }}
              >
                {headline()}
              </Text>
              <StatusDot color={statusDotColor()} size={3.5} />
            </View>

            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 6,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgPillSubtle,
                  borderWidth: 0.5,
                  borderColor: theme().dividerSoft,
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10.5,
                    fontVariant: ["tabular-nums"],
                    color: theme().textSecondary,
                    numberOfLines: 1,
                  }}
                >
                  {envBadge()}
                </Text>
              </View>
            </View>
          </View>
        </View>

        {/* Editable Draft Body */}
        <If when={draft() !== null}>
          <View style={{ flex: 1, paddingHorizontal: 18, paddingBottom: 14, gap: 10 }}>
            {/* Category Pills */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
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

            {/* Title Field */}
            <View style={{ gap: 4 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                标题
              </Text>
              <Input
                value={draft()?.title ?? ""}
                onChange={({ value }) => updatePendingFeedbackDraft({ title: value })}
                placeholder="一句话概括遇到的问题…"
                style={{ ...inputBoxStyle(), fontSize: 12.5 }}
              />
            </View>

            {/* Multiline Description Field */}
            <View style={{ flex: 1, gap: 4, minHeight: 118 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                详细描述（支持直接编辑修改）
              </Text>
              <Input
                multiline
                value={draft()?.description ?? ""}
                onChange={({ value }) => updatePendingFeedbackDraft({ description: value })}
                placeholder="补充现象、复现步骤或期望效果…"
                style={{
                  ...inputBoxStyle(),
                  flex: 1,
                  minHeight: 104,
                  fontSize: 12,
                  lineHeight: 18,
                  paddingVertical: 8,
                }}
              />
            </View>

            {/* Optional Contact Field */}
            <Input
              value={draft()?.contact ?? ""}
              onChange={({ value }) => updatePendingFeedbackDraft({ contact: value })}
              placeholder="联系方式（选填，邮箱或微信，方便跟进）"
              style={{ ...inputBoxStyle(), fontSize: 11.5 }}
            />

            {/* Redacted Logs Toggle Card */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 11,
                paddingVertical: 8,
                borderRadius: THEME.radiusCard,
                borderCurve: "continuous",
                backgroundColor: theme().bgCard,
                borderWidth: 0.5,
                borderColor: theme().dividerSoft,
                gap: 10,
              }}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11.5,
                    fontWeight: "500",
                    color: theme().textPrimary,
                    numberOfLines: 1,
                  }}
                >
                  {draft()?.includeLogs ? "附带自动脱敏诊断日志" : "仅提交文字与环境摘要"}
                </Text>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10.5,
                    color: theme().textMuted,
                    fontVariant: ["tabular-nums"],
                    numberOfLines: 1,
                  }}
                >
                  {draft()?.includeLogs
                    ? `共 ${draft()?.logEntries.length ?? 0} 条日志 · 约 ${formatKb(draft()?.estimatedBytes ?? 0)}（已自动脱敏）`
                    : "不会上传本地运行日志"}
                </Text>
              </View>
              <PillToggle
                enabled={() => Boolean(draft()?.includeLogs)}
                onPress={() =>
                  updatePendingFeedbackDraft({ includeLogs: !(draft()?.includeLogs ?? true) })
                }
              />
            </View>

            {/* Inline Error Banner (keeps user edits intact) */}
            <If when={Boolean(notice() && !notice()?.ok)}>
              <View
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: THEME.radiusRow,
                  borderCurve: "continuous",
                  backgroundColor: theme().roseSurface,
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11,
                    lineHeight: 16,
                    color: theme().rose,
                  }}
                >
                  {notice()?.text ?? ""}
                </Text>
              </View>
            </If>
          </View>

          {/* Footer Action Bar */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 18,
              paddingVertical: 12,
              borderTopWidth: 0.5,
              borderColor: theme().dividerSoft,
              gap: 10,
            }}
          >
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                color: theme().textFaint,
                flex: 1,
                numberOfLines: 1,
              }}
            >
              也可授权 Halo 直接代为提交
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
              <UIButton
                label="取消"
                variant="secondary"
                size="sm"
                disabled={() => feedbackSubmitting()}
                onPress={() => {
                  playSfx("back");
                  closeFeedbackWindow();
                }}
              />
              <UIButton
                label={feedbackSubmitting() ? "提交中…" : "一键提交"}
                variant="primary"
                size="sm"
                disabled={() => feedbackSubmitting()}
                onPress={() => {
                  playSfx("confirm");
                  void submitPendingFeedbackDraft({ submittedBy: "user" });
                }}
              />
            </View>
          </View>
        </If>

        {/* Minimalist Submitted Confirmation View */}
        <If when={draft() === null && receipt() !== null}>
          <View
            style={{
              flex: 1,
              paddingHorizontal: 18,
              paddingBottom: 16,
              justifyContent: "space-between",
            }}
          >
            <View
              style={{
                flex: 1,
                justifyContent: "center",
                alignItems: "center",
                gap: 12,
                borderRadius: THEME.radiusCard,
                borderCurve: "continuous",
                backgroundColor: theme().bgCard,
                borderWidth: 0.5,
                borderColor: theme().dividerSoft,
                paddingHorizontal: 20,
                paddingVertical: 24,
              }}
            >
              <StatusDot color={theme().emerald} size={7} />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 15,
                  fontWeight: "600",
                  color: theme().textPrimary,
                }}
              >
                {receipt()?.submittedBy === "agent" ? "Halo 已代你提交反馈" : "感谢反馈，已收到你的工单"}
              </Text>
              <View
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: 8,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgPillSubtle,
                  borderWidth: 0.5,
                  borderColor: theme().dividerSoft,
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 12,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                    color: theme().textSecondary,
                  }}
                >
                  {receipt()?.ticketId ?? ""}
                </Text>
              </View>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11.5,
                  color: theme().textMuted,
                  textAlign: "center",
                  numberOfLines: 2,
                }}
              >
                {receipt()?.title ?? ""}
              </Text>
            </View>

            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                paddingTop: 12,
              }}
            >
              <UIButton
                label="完成"
                variant="primary"
                size="sm"
                onPress={() => {
                  playSfx("confirm");
                  closeFeedbackWindow();
                }}
              />
            </View>
          </View>
        </If>
      </View>
    </Window>
  );
}
