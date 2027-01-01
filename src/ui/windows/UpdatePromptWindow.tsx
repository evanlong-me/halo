import { haloMark } from "../icons";
import { effect, Image, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { L } from "../../i18n";
import { playSfx } from "../../agent/voice/sfx";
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
} from "../../agent/system/updater";
import { DownloadProgressBar, StatusDot, UIButton } from "../primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_APPEARANCE } from "../theme";

export function UpdatePromptWindow() {
  const st = () => updateState();
  const currentVer = () => getCurrentVersionSummary();
  const targetLabel = () =>
    formatUpdateVersionLabel(st().version, st().build) || L("新版本", "New version");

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
        return L("新版本已就绪", "Update Ready");
      case "downloading":
        return L("正在下载更新", "Downloading Update");
      case "installing":
        return L("正在重启安装", "Restarting to Install");
      case "error":
        return L("更新失败", "Update Failed");
      default:
        return L("发现新版本", "Update Available");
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
      title={L("Halo 更新", "Halo Update")}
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
                {st().notes?.trim() ||
                  L(
                    "包含体验优化与稳定性修复，重启即可生效。",
                    "Includes performance improvements and stability fixes. Restart to apply.",
                  )}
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
                label={L("跳过", "Skip")}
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
                label={L("取消", "Cancel")}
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
                label={L("稍后", "Later")}
                variant="secondary"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  dismissUpdatePromptLater();
                }}
              />
              <UIButton
                label={L("立即重启安装", "Restart & Install")}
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
                label={L("稍后", "Later")}
                variant="secondary"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  dismissUpdatePromptLater();
                }}
              />
              <UIButton
                label={L("立即更新", "Update Now")}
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
                label={L("稍后", "Later")}
                variant="secondary"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  dismissUpdatePromptLater();
                }}
              />
              <UIButton
                label={L("前往下载", "Download")}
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
                label={L("后台下载", "Background")}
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
                label={L("正在重启…", "Restarting…")}
                variant="primary"
                size="sm"
                disabled={() => true}
                onPress={() => undefined}
              />
            </If>

            <If when={st().status === "error"}>
              <UIButton
                label={L("关闭", "Close")}
                variant="secondary"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  updatePromptOpen.set(false);
                }}
              />
              <UIButton
                label={L("重试", "Retry")}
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
