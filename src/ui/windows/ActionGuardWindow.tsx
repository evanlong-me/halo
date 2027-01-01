import { effect, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { L } from "../../i18n";
import { realtimeLiveActive } from "../../agent/live";
import { pendingActionGuard, resolveActionGuard } from "../../agent/runtime";
import { playSfx } from "../../agent/voice/sfx";
import { Native } from "../../native";
import { StatusDot, UIButton } from "../primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_APPEARANCE } from "../theme";

/**
 * Standalone always-on-top floating confirmation window for high-risk Agent actions (Action Guard).
 * Pops directly to the front of the active macOS Space so critical confirmations are never buried
 * inside the hidden or background main window, and works seamlessly alongside semantic voice approval.
 */
export function ActionGuardWindow() {
  const guard = () => pendingActionGuard();

  // Reliably raise and focus the floating dialog above all Spaces on macOS accessory apps.
  effect(() => {
    const active = guard();
    if (!active) return;
    const raise = () => {
      const win = Window.get("action-guard");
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

  return (
    <Window
      id="action-guard"
      title={L("高风险操作确认", "Confirm Action")}
      open={guard() !== null}
      kind="dialog"
      frame="none"
      transparent
      shadow
      level="floating"
      workspaces="all"
      backdrop="none"
      defaultSize={{ width: 424, height: 224 }}
      minSize={{ width: 384, height: 204 }}
      defaultPosition="center"
      resizable={false}
      movable
      activate
      closeOnBlur={false}
      closeOnEscape
      onOpenChange={({ open }) => {
        if (!open && pendingActionGuard() !== null) {
          playSfx("stop");
          resolveActionGuard(false);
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
        {/* Header */}
        <View
          desktop={{ windowDrag: true }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 18,
            paddingTop: 16,
            paddingBottom: 10,
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
            <StatusDot color={theme().amber} size={4} pulse />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 13.5,
                fontWeight: "600",
                color: theme().textPrimary,
                numberOfLines: 1,
              }}
            >
              {guard()?.title ?? L("高风险操作，确认执行？", "Confirm this high-risk action?")}
            </Text>
          </View>
          <If when={Boolean(guard()?.toolName)}>
            <View
              style={{
                paddingHorizontal: 7,
                paddingVertical: 2.5,
                borderRadius: 6,
                borderCurve: "continuous",
                backgroundColor: theme().bgSubtleSurface,
                borderWidth: 0.5,
                borderColor: theme().dividerSoft,
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 10,
                  fontWeight: "500",
                  color: theme().textMuted,
                  numberOfLines: 1,
                }}
              >
                {guard()?.toolName ?? ""}
              </Text>
            </View>
          </If>
        </View>

        {/* Command / Action Detail */}
        <View style={{ flex: 1, paddingHorizontal: 18, paddingBottom: 12, minHeight: 0 }}>
          <View
            style={{
              flex: 1,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: theme().bgSubtleSurface,
              borderWidth: 0.5,
              borderColor: theme().dividerSoft,
              paddingHorizontal: 12,
              paddingVertical: 9,
            }}
          >
            <Scroll style={{ flex: 1 }}>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11.5,
                  lineHeight: 17,
                  color: theme().textBody,
                }}
              >
                {guard()?.detail ?? ""}
              </Text>
            </Scroll>
          </View>
        </View>

        {/* Footer: Semantic Voice Hint + Approve / Reject Actions */}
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
              flex: 1,
              fontSize: 11,
              color: theme().textFaint,
              numberOfLines: 1,
            }}
          >
            {realtimeLiveActive()
              ? L(
                  "可直接语音表达同意或拒绝，或点击确认",
                  "Approve or reject by voice, or click below",
                )
              : L(
                  "请核对上方操作内容后决定是否放行",
                  "Review the action details above before continuing",
                )}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <UIButton
              label={L("拒绝", "Deny")}
              variant="danger"
              size="md"
              onPress={() => {
                playSfx("stop");
                resolveActionGuard(false);
              }}
            />
            <UIButton
              label={L("允许执行", "Allow")}
              variant="primary"
              size="md"
              onPress={() => {
                playSfx("confirm");
                resolveActionGuard(true);
              }}
            />
          </View>
        </View>
      </View>
    </Window>
  );
}
