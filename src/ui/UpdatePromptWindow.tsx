import { effect, Image, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import haloMark from "../../assets/halo-mark.png";
import { playSfx } from "../agent/sfx";
import {
  applyPreparedUpdateNow,
  cancelActiveDownload,
  checkForHaloUpdates,
  dismissUpdatePromptLater,
  downloadAndPrepareUpdate,
  formatUpdateVersionLabel,
  getCurrentVersionSummary,
  openManualDownloadPage,
  skipCurrentUpdateVersion,
  updatePromptOpen,
  updateState,
} from "../agent/updater";
import { DownloadProgressBar, UIButton } from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_APPEARANCE } from "./theme";

export function UpdatePromptWindow() {
  const st = () => updateState();
  const currentVer = () => getCurrentVersionSummary();
  const targetLabel = () => formatUpdateVersionLabel(st().version, st().build) || "新版本";

  // Ensure macOS accessory app reliably raises and focuses the dialog when opened by background push.
  effect(() => {
    if (!updatePromptOpen()) return;
    const raise = () => {
      const win = Window.get("update-prompt");
      if (!win) return;
      win.center();
      win.show();
      win.focus();
    };
    raise();
    const timer = setTimeout(raise, 45);
    return () => clearTimeout(timer);
  });

  const headline = () => {
    switch (st().status) {
      case "ready":
        return "新版本已就绪";
      case "downloading":
        return "正在下载更新";
      case "installing":
        return "正在重启安装";
      case "error":
        return "更新失败";
      default:
        return "发现新版本";
    }
  };

  const statusDotColor = () => {
    switch (st().status) {
      case "ready":
        return theme().emerald;
      case "downloading":
      case "installing":
        return theme().amber;
      case "error":
        return theme().rose;
      default:
        return theme().dotActive;
    }
  };

  return (
    <Window
      id="update-prompt"
      title="Halo 更新"
      open={updatePromptOpen()}
      kind="dialog"
      frame="none"
      transparent
      shadow
      level="floating"
      workspaces="all"
      backdrop="none"
      defaultSize={{ width: 396, height: 244 }}
      minSize={{ width: 372, height: 224 }}
      defaultPosition="center"
      resizable={false}
      movable
      activate
      closeOnBlur={false}
      closeOnEscape={st().status !== "installing"}
      onOpenChange={({ open }) => {
        if (!open && updatePromptOpen() && st().status !== "installing") {
          dismissUpdatePromptLater();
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
        {/* Polished Header: Continuous-curvature Squircle Logo + Two-line Title & Version Pill */}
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
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: statusDotColor(),
                  flexShrink: 0,
                }}
              />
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
                  {`${currentVer().displayVersion} → ${targetLabel()}`}
                </Text>
              </View>
            </View>
          </View>
        </View>

        {/* Release Notes Card + optional Download Progress / Error */}
        <View style={{ flex: 1, paddingHorizontal: 18, paddingBottom: 14, gap: 10 }}>
          <View
            style={{
              flex: 1,
              borderRadius: THEME.radiusCard,
              borderCurve: "continuous",
              backgroundColor: theme().bgCard,
              borderWidth: 0.5,
              borderColor: theme().dividerSoft,
              paddingHorizontal: 12,
              paddingVertical: 10,
            }}
          >
            <Scroll style={{ flex: 1 }}>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 12,
                  lineHeight: 19,
                  color: theme().textBody,
                }}
              >
                {st().notes?.trim() || "包含体验优化与稳定性修复，重启即可生效。"}
              </Text>
            </Scroll>
          </View>

          <If when={st().status === "downloading"}>
            <View style={{ gap: 6 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                {st().message}
              </Text>
              <DownloadProgressBar
                progress={st().progress}
                color={theme().emerald}
                indeterminate={st().progress <= 0}
              />
            </View>
          </If>

          <If when={st().status === "error"}>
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
                  numberOfLines: 2,
                }}
              >
                {st().message}
              </Text>
            </View>
          </If>
        </View>

        {/* Balanced Action Footer */}
        <View
          style={{
            height: 50,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            backgroundColor: theme().bgFooter,
            borderTopWidth: 0.5,
            borderColor: theme().dividerSoft,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <If when={st().status === "ready" || st().status === "available"}>
              <UIButton
                label="跳过"
                variant="ghost"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  void skipCurrentUpdateVersion();
                }}
              />
            </If>
            <If when={st().status === "downloading"}>
              <UIButton
                label="取消"
                variant="danger"
                size="sm"
                onPress={() => {
                  playSfx("stop");
                  cancelActiveDownload();
                }}
              />
            </If>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <If when={st().status === "ready"}>
              <UIButton
                label="稍后"
                variant="secondary"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  dismissUpdatePromptLater();
                }}
              />
              <UIButton
                label="立即重启安装"
                variant="primary"
                size="sm"
                onPress={() => {
                  playSfx("confirm");
                  void applyPreparedUpdateNow();
                }}
              />
            </If>

            <If when={st().status === "available" && st().canInstall}>
              <UIButton
                label="稍后"
                variant="secondary"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  dismissUpdatePromptLater();
                }}
              />
              <UIButton
                label="立即更新"
                variant="primary"
                size="sm"
                onPress={() => {
                  playSfx("confirm");
                  void downloadAndPrepareUpdate({
                    restartImmediately: false,
                    openPromptWhenReady: true,
                    silent: false,
                  });
                }}
              />
            </If>

            <If when={st().status === "available" && !st().canInstall}>
              <UIButton
                label="稍后"
                variant="secondary"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  dismissUpdatePromptLater();
                }}
              />
              <UIButton
                label="前往下载"
                variant="primary"
                size="sm"
                onPress={() => {
                  playSfx("confirm");
                  void openManualDownloadPage();
                }}
              />
            </If>

            <If when={st().status === "downloading"}>
              <UIButton
                label="后台下载"
                variant="secondary"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  updatePromptOpen.set(false);
                }}
              />
            </If>

            <If when={st().status === "installing"}>
              <UIButton
                label="正在重启…"
                variant="primary"
                size="sm"
                disabled={() => true}
                onPress={() => undefined}
              />
            </If>

            <If when={st().status === "error"}>
              <UIButton
                label="关闭"
                variant="secondary"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  updatePromptOpen.set(false);
                }}
              />
              <UIButton
                label="重试"
                variant="primary"
                size="sm"
                onPress={() => {
                  playSfx("confirm");
                  if (st().track) {
                    void downloadAndPrepareUpdate({
                      restartImmediately: false,
                      openPromptWhenReady: true,
                      silent: false,
                    });
                  } else {
                    void checkForHaloUpdates({ quiet: false, reason: "manual" });
                  }
                }}
              />
            </If>
          </View>
        </View>
      </View>
    </Window>
  );
}
