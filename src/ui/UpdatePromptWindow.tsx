import { Image, Scroll, Text, View } from "nsh";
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
import { HairlineProgress, StatusDot, UIButton } from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_APPEARANCE } from "./theme";

function formatSizeMb(bytes: number): string {
  if (bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UpdatePromptWindow() {
  const st = () => updateState();
  const currentVer = () => getCurrentVersionSummary();
  const targetLabel = () => formatUpdateVersionLabel(st().version, st().build) || "新版本";

  const headline = () => {
    switch (st().status) {
      case "ready":
        return "Halo 新版本已准备就绪";
      case "downloading":
        return "正在下载 Halo 更新";
      case "installing":
        return "正在应用更新并重启 Halo";
      case "error":
        return "更新遇到一点问题";
      default:
        return "发现 Halo 新版本";
    }
  };

  const trackBadge = () => {
    if (st().track === "package") return "极速热更新 · 保留所有系统权限";
    if (st().track === "shell") return "完整版本更新 · 含原生能力升级";
    return "版本更新";
  };

  const dotColor = () => {
    const s = st().status;
    if (s === "ready") return theme().emerald;
    if (s === "error") return theme().rose;
    if (s === "downloading" || s === "installing") return theme().amber;
    return theme().textPrimary;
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
      defaultSize={{ width: 432, height: 304 }}
      minSize={{ width: 400, height: 260 }}
      defaultPosition="center"
      resizable={false}
      movable
      activate
      closeOnBlur={false}
      closeOnEscape={st().status !== "installing"}
      onOpenChange={({ open }) => {
        if (!open && st().status !== "installing") {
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
        {/* Top Draggable Header */}
        <View
          desktop={{ windowDrag: true }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            paddingHorizontal: 18,
            paddingTop: 16,
            paddingBottom: 12,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              borderCurve: "continuous",
              backgroundColor: theme().bgPillSubtle,
              borderWidth: 0.5,
              borderColor: theme().divider,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Image
              src={haloMark}
              style={{ width: 24, height: 24, objectFit: "contain" }}
            />
          </View>

          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <StatusDot
                color={dotColor()}
                size={5.5}
                pulse={st().status === "downloading" || st().status === "installing"}
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 13.5,
                  fontWeight: "600",
                  color: theme().textPrimary,
                  numberOfLines: 1,
                }}
              >
                {headline()}
              </Text>
            </View>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                fontVariant: ["tabular-nums"],
                color: theme().textMuted,
                numberOfLines: 1,
              }}
            >
              {`${currentVer().displayVersion}  →  ${targetLabel()}  ·  ${trackBadge()}`}
            </Text>
          </View>
        </View>

        {/* Body: Release Notes + Progress */}
        <View style={{ flex: 1, paddingHorizontal: 18, paddingVertical: 12, gap: 10 }}>
          <View
            style={{
              flex: 1,
              borderRadius: THEME.radiusCard,
              borderCurve: "continuous",
              backgroundColor: theme().bgCard,
              borderWidth: 0.5,
              borderColor: theme().divider,
              overflow: "hidden",
            }}
          >
            <Scroll style={{ flex: 1 }}>
              <View style={{ paddingHorizontal: 12, paddingVertical: 10, gap: 6 }}>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10.5,
                    fontWeight: "600",
                    color: theme().textMuted,
                  }}
                >
                  更新说明
                </Text>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 12,
                    lineHeight: 18,
                    color: theme().textBody,
                  }}
                >
                  {st().notes?.trim() || "包含功能优化与稳定性改进，推荐及时更新。"}
                </Text>
              </View>
            </Scroll>
          </View>

          <If when={st().status === "downloading"}>
            <View style={{ gap: 6 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textSecondary }}>
                  {st().message}
                </Text>
                <If when={st().totalBytes > 0}>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 10.5,
                      fontVariant: ["tabular-nums"],
                      color: theme().textFaint,
                    }}
                  >
                    {`${formatSizeMb(st().receivedBytes)} / ${formatSizeMb(st().totalBytes)}`}
                  </Text>
                </If>
              </View>
              <HairlineProgress
                total={100}
                filled={Math.max(2, Math.round(st().progress * 100))}
                color={theme().emerald}
              />
            </View>
          </If>

          <If when={st().status === "ready" || st().status === "installing" || st().status === "error"}>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11,
                color: st().status === "error" ? theme().rose : theme().textMuted,
                numberOfLines: 2,
              }}
            >
              {st().status === "error"
                ? st().message
                : st().detail || st().message}
            </Text>
          </If>
        </View>

        {/* Footer Actions */}
        <View
          style={{
            height: 50,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            backgroundColor: theme().bgFooter,
            borderTopWidth: 1,
            borderColor: theme().divider,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <If when={st().status === "ready" || st().status === "available"}>
              <UIButton
                label="跳过此版本"
                variant="ghost"
                size="md"
                onPress={() => {
                  playSfx("back");
                  void skipCurrentUpdateVersion();
                }}
              />
            </If>
            <If when={st().status === "downloading"}>
              <UIButton
                label="取消下载"
                variant="danger"
                size="md"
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
                label="稍后提醒"
                variant="secondary"
                size="md"
                onPress={() => {
                  playSfx("back");
                  dismissUpdatePromptLater();
                }}
              />
              <UIButton
                label="立即重启并安装"
                variant="primary"
                size="md"
                onPress={() => {
                  playSfx("confirm");
                  void applyPreparedUpdateNow();
                }}
              />
            </If>

            <If when={st().status === "available" && st().canInstall}>
              <UIButton
                label="稍后提醒"
                variant="secondary"
                size="md"
                onPress={() => {
                  playSfx("back");
                  dismissUpdatePromptLater();
                }}
              />
              <UIButton
                label="立即下载并安装"
                variant="primary"
                size="md"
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
                label="稍后提醒"
                variant="secondary"
                size="md"
                onPress={() => {
                  playSfx("back");
                  dismissUpdatePromptLater();
                }}
              />
              <UIButton
                label="前往下载安装包"
                variant="primary"
                size="md"
                onPress={() => {
                  playSfx("confirm");
                  void openManualDownloadPage();
                }}
              />
            </If>

            <If when={st().status === "downloading"}>
              <UIButton
                label="转入后台下载"
                variant="secondary"
                size="md"
                onPress={() => {
                  playSfx("back");
                  updatePromptOpen.set(false);
                }}
              />
            </If>

            <If when={st().status === "installing"}>
              <UIButton
                label="正在重启应用…"
                variant="primary"
                size="md"
                disabled={() => true}
                onPress={() => undefined}
              />
            </If>

            <If when={st().status === "error"}>
              <UIButton
                label="关闭"
                variant="secondary"
                size="md"
                onPress={() => {
                  playSfx("back");
                  updatePromptOpen.set(false);
                }}
              />
              <UIButton
                label="重试"
                variant="primary"
                size="md"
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
