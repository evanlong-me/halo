import { folderIcon, refreshIcon, shieldIcon } from "../icons";
import { cleanup, Scroll, signal, Text, View } from "nsh";
import { L } from "../../i18n";
import { playSfx } from "../../agent/voice/sfx";
import { Native, type PermissionItem, type RuntimeIdentity } from "../../native";
import {
  footerBarStyle,
  HairlineProgress,
  PageHeader,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  UIButton,
} from "../primitives";
import { TEXT_BASE, theme } from "../theme";

export interface PermissionsViewProps {
  permissions: () => PermissionItem[];
  onRefresh: () => Promise<void>;
  onBack: () => void;
}

function shortPermissionName(name: string, id?: string): string {
  switch (id) {
    case "accessibility":
      return L("辅助功能", "Accessibility");
    case "screen_recording":
      return L("屏幕录制", "Screen Recording");
    case "microphone":
      return L("麦克风", "Microphone");
    case "automation":
      return L("自动化", "Automation");
    default:
      return name.replace(/\s*\([^)]*\)\s*$/, "").trim() || name;
  }
}

function permissionPurpose(id: string, fallback: string): string {
  switch (id) {
    case "accessibility":
      return L("操作鼠标、键盘与全局快捷键", "Mouse, keyboard, and global hotkeys");
    case "screen_recording":
      return L("识别当前屏幕内容", "Real-time screen perception");
    case "microphone":
      return L("按住说话与实时对话", "Push to Talk and live voice calls");
    case "automation":
      return L("识别并切换当前应用", "Inspect and switch active macOS apps");
    default:
      return fallback;
  }
}

function statusDotColor(status: PermissionItem["status"]): string {
  if (status === "granted") return theme().emerald;
  if (status === "denied") return theme().amber;
  return theme().textFaint;
}

export function PermissionsView(props: PermissionsViewProps) {
  const busy = signal(false);
  const autoGuide = signal(false);
  const lastGuidedId = signal<string | null>(null);
  const promptedIds = signal<Record<string, boolean>>({});
  const identity = signal<RuntimeIdentity | null>(null);
  const feedback = signal<{ ok: boolean; text: string } | null>(null);
  let disposed = false;

  void Native.runtimeIdentity()
    .then((id) => {
      if (!disposed) identity.set(id);
    })
    .catch(() => undefined);

  const advanceAutoGuideIfNeeded = async () => {
    if (disposed || !autoGuide() || busy()) return;
    const core = props.permissions().filter((p) => p.category === "core");
    const pending = core.find((p) => p.status !== "granted");
    if (!pending) {
      autoGuide.set(false);
      lastGuidedId.set(null);
      playSfx("done");
      feedback.set({ ok: true, text: L("全部权限已开启", "All permissions granted") });
      return;
    }
    if (pending.id !== lastGuidedId()) {
      lastGuidedId.set(pending.id);
      promptedIds.update((prev) => ({ ...prev, [pending.id]: true }));
      const label = shortPermissionName(pending.name, pending.id);
      feedback.set({
        ok: true,
        text: L(
          `请在系统弹窗中允许「${label}」`,
          `Please allow "${label}" in the system prompt`,
        ),
      });
      await Native.requestPermission(pending.id).catch(() => undefined);
    }
  };

  let pollInFlight = false;
  const timer = setInterval(() => {
    if (disposed || pollInFlight) return;
    pollInFlight = true;
    void props
      .onRefresh()
      .then(() => {
        if (!disposed) return advanceAutoGuideIfNeeded();
      })
      .finally(() => {
        pollInFlight = false;
      });
  }, 1500);
  cleanup(() => {
    disposed = true;
    clearInterval(timer);
  });

  const requestAllCore = async () => {
    if (autoGuide()) {
      autoGuide.set(false);
      lastGuidedId.set(null);
      feedback.set({ ok: true, text: L("已暂停引导", "Guided setup paused") });
      return;
    }
    busy.set(true);
    try {
      const current = props.permissions().filter((p) => p.category === "core");
      const firstPending = current.find((p) => p.status !== "granted");
      if (!firstPending) {
        feedback.set({ ok: true, text: L("全部权限已开启", "All permissions granted") });
        return;
      }
      promptedIds.update((prev) => ({ ...prev, [firstPending.id]: true }));
      await Native.requestAllCorePermissions();
      if (disposed) return;
      await props.onRefresh();
      if (disposed) return;
      const refreshed = props.permissions().filter((p) => p.category === "core");
      const pending = refreshed.find((p) => p.status !== "granted");
      if (pending) {
        autoGuide.set(true);
        lastGuidedId.set(pending.id);
        const label = shortPermissionName(pending.name, pending.id);
        feedback.set({
          ok: true,
          text: L(
            `请在弹窗中允许「${label}」`,
            `Please allow "${label}" in the prompt`,
          ),
        });
      } else {
        autoGuide.set(false);
        lastGuidedId.set(null);
        feedback.set({ ok: true, text: L("全部权限已开启", "All permissions granted") });
      }
    } catch {
      if (!disposed) {
        feedback.set({
          ok: false,
          text: L("请求失败，请手动打开系统设置", "Request failed — open System Settings manually"),
        });
      }
    } finally {
      if (!disposed) busy.set(false);
    }
  };

  const requestOne = async (item: PermissionItem) => {
    busy.set(true);
    playSfx("confirm");
    const label = shortPermissionName(item.name, item.id);
    const alreadyPrompted = Boolean(promptedIds()[item.id]);
    try {
      if (item.status === "granted") {
        await Native.openSystemSettings(item.settingsUrl);
        if (!disposed) {
          feedback.set({
            ok: true,
            text: L(`已打开「${label}」设置`, `Opened ${label} settings`),
          });
        }
        return;
      }
      promptedIds.update((prev) => ({ ...prev, [item.id]: true }));
      await Native.requestPermission(item.id);
      if (disposed) return;
      await props.onRefresh();
      if (disposed) return;
      feedback.set({
        ok: true,
        text: alreadyPrompted
          ? L(`已打开「${label}」设置`, `Opened ${label} settings`)
          : L(`请在弹窗中允许「${label}」`, `Please allow "${label}" in the prompt`),
      });
    } catch {
      if (!disposed) feedback.set({ ok: false, text: L("操作失败，请重试", "Action failed, please retry") });
    } finally {
      if (!disposed) busy.set(false);
    }
  };

  const copyPath = async () => {
    const path = identity()?.bundlePath ?? identity()?.executable ?? "";
    if (!path) return;
    try {
      await Native.clipboardWrite(path);
      playSfx("confirm");
      if (!disposed) feedback.set({ ok: true, text: L("已复制应用路径", "App path copied") });
    } catch {
      if (!disposed) feedback.set({ ok: false, text: L("复制失败", "Copy failed") });
    }
  };

  const revealInFinder = async () => {
    try {
      await Native.revealAppInFinder();
      playSfx("confirm");
      if (!disposed) feedback.set({ ok: true, text: L("已在访达中显示 Halo", "Revealed Halo in Finder") });
    } catch {
      if (!disposed) feedback.set({ ok: false, text: L("打开失败", "Failed to open Finder") });
    }
  };

  const coreItems = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => coreItems().length || 4;
  const coreGranted = () => coreItems().filter((p) => p.status === "granted").length;
  const allCoreReady = () => coreItems().length > 0 && coreGranted() === coreItems().length;

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <PageHeader
        title={L("系统权限", "Permissions")}
        onBack={props.onBack}
        rightText={() => `${coreGranted()}/${coreTotal()}`}
        rightTextColor={() => (allCoreReady() ? theme().emerald : theme().textMuted)}
      />

      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
          <View style={{ gap: 8, paddingHorizontal: 2 }}>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 12,
                fontWeight: "500",
                fontVariant: ["tabular-nums"],
                color: theme().textPrimary,
              }}
            >
              {allCoreReady()
                ? L("全部权限已就绪", "All permissions ready")
                : L(
                    `已开启 ${coreGranted()}/${coreTotal()} 项`,
                    `${coreGranted()}/${coreTotal()} granted`,
                  )}
            </Text>
            <HairlineProgress
              total={coreTotal()}
              filled={coreGranted()}
              color={allCoreReady() ? theme().emerald : theme().textPrimary}
            />
          </View>

          <View>
            <SettingsGroupHeader title={L("所需权限", "Required Permissions")} icon={shieldIcon} />
            <View style={settingsCardStyle()}>
              <Each of={coreItems()} key={(item) => item.id}>
                {(item, idx) => {
                  const granted = () => item().status === "granted";
                  return (
                    <View
                      style={{
                        minHeight: 50,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        borderBottomWidth: idx() < coreItems().length - 1 ? 1 : 0,
                        borderColor: theme().dividerSoft,
                        gap: 12,
                      }}
                    >
                      <View style={{ flex: 1, gap: 2 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                          <StatusDot color={statusDotColor(item().status)} size={3.5} />
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 12,
                              fontWeight: "500",
                              color: theme().textPrimary,
                            }}
                          >
                            {shortPermissionName(item().name, item().id)}
                          </Text>
                        </View>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 10.5,
                            color: theme().textMuted,
                            paddingLeft: 12,
                            numberOfLines: 1,
                          }}
                        >
                          {permissionPurpose(item().id, item().detail)}
                        </Text>
                      </View>
                      <UIButton
                        label={
                          granted()
                            ? L("已开启", "Granted")
                            : promptedIds()[item().id]
                              ? L("打开设置", "Open Settings")
                              : L("去开启", "Grant")
                        }
                        variant={granted() ? "ghost" : "secondary"}
                        size="md"
                        tone={() => (granted() ? "emerald" : "default")}
                        onPress={() => void requestOne(item())}
                      />
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          <If when={identity() !== null}>
            <View>
              <SettingsGroupHeader title={L("应用位置", "App Location")} icon={folderIcon} />
              <View style={settingsCardStyle()}>
                <View
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    gap: 8,
                  }}
                >
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      color: theme().textSecondary,
                      numberOfLines: 1,
                    }}
                  >
                    {identity()?.bundlePath ?? identity()?.executable ?? ""}
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <UIButton
                      label={L("在访达中显示", "Reveal in Finder")}
                      variant="secondary"
                      size="md"
                      onPress={() => void revealInFinder()}
                    />
                    <UIButton
                      label={L("复制路径", "Copy Path")}
                      variant="secondary"
                      size="md"
                      onPress={() => void copyPath()}
                    />
                  </View>
                </View>
              </View>
            </View>
          </If>
        </View>
      </Scroll>

      <View style={footerBarStyle()}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <UIButton
            label={L("刷新", "Refresh")}
            icon={refreshIcon}
            variant="ghost"
            size="md"
            disabled={() => busy()}
            onPress={() => void props.onRefresh()}
          />
          <If when={feedback() !== null}>
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 11,
                numberOfLines: 1,
                color: feedback()?.ok ? theme().textSecondary : theme().rose,
              }}
            >
              {feedback()?.text ?? ""}
            </Text>
          </If>
        </View>
        <UIButton
          label={
            busy()
              ? L("请稍候…", "Please wait…")
              : autoGuide()
                ? L("停止引导", "Pause Guide")
                : L("一键授权", "Grant All")
          }
          variant={autoGuide() ? "secondary" : "primary"}
          size="md"
          disabled={() => busy()}
          onPress={() => void requestAllCore()}
        />
      </View>
    </View>
  );
}
