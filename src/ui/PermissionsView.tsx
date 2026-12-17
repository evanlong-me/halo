import { cleanup, Scroll, signal, Text, View } from "nsh";
import folderIcon from "../../assets/icons/folder.svg";
import refreshIcon from "../../assets/icons/refresh.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import { playSfx } from "../agent/sfx";
import { Native, type PermissionItem, type RuntimeIdentity } from "../native";
import {
  footerBarStyle,
  HairlineProgress,
  PageHeader,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  UIButton,
} from "./primitives";
import { TEXT_BASE, theme } from "./theme";

export interface PermissionsViewProps {
  permissions: () => PermissionItem[];
  onRefresh: () => Promise<void>;
  onBack: () => void;
}

function shortPermissionName(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, "").trim() || name;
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
      feedback.set({ ok: true, text: "全部权限已开启" });
      return;
    }
    if (pending.id !== lastGuidedId()) {
      lastGuidedId.set(pending.id);
      promptedIds.update((prev) => ({ ...prev, [pending.id]: true }));
      feedback.set({ ok: true, text: `请在系统弹窗中允许「${shortPermissionName(pending.name)}」` });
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
      feedback.set({ ok: true, text: "已暂停引导" });
      return;
    }
    busy.set(true);
    try {
      const current = props.permissions().filter((p) => p.category === "core");
      const firstPending = current.find((p) => p.status !== "granted");
      if (!firstPending) {
        feedback.set({ ok: true, text: "全部权限已开启" });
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
        feedback.set({ ok: true, text: `请在弹窗中允许「${shortPermissionName(pending.name)}」` });
      } else {
        autoGuide.set(false);
        lastGuidedId.set(null);
        feedback.set({ ok: true, text: "全部权限已开启" });
      }
    } catch {
      if (!disposed) feedback.set({ ok: false, text: "请求失败，请手动打开系统设置" });
    } finally {
      if (!disposed) busy.set(false);
    }
  };

  const requestOne = async (item: PermissionItem) => {
    busy.set(true);
    playSfx("confirm");
    const label = shortPermissionName(item.name);
    const alreadyPrompted = Boolean(promptedIds()[item.id]);
    try {
      if (item.status === "granted") {
        await Native.openSystemSettings(item.settingsUrl);
        if (!disposed) feedback.set({ ok: true, text: `已打开「${label}」设置` });
        return;
      }
      promptedIds.update((prev) => ({ ...prev, [item.id]: true }));
      await Native.requestPermission(item.id);
      if (disposed) return;
      await props.onRefresh();
      if (disposed) return;
      feedback.set({
        ok: true,
        text: alreadyPrompted ? `已打开「${label}」设置` : `请在弹窗中允许「${label}」`,
      });
    } catch {
      if (!disposed) feedback.set({ ok: false, text: "操作失败，请重试" });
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
      if (!disposed) feedback.set({ ok: true, text: "已复制应用路径" });
    } catch {
      if (!disposed) feedback.set({ ok: false, text: "复制失败" });
    }
  };

  const revealInFinder = async () => {
    try {
      await Native.revealAppInFinder();
      playSfx("confirm");
      if (!disposed) feedback.set({ ok: true, text: "已在访达中显示 Halo" });
    } catch {
      if (!disposed) feedback.set({ ok: false, text: "打开失败" });
    }
  };

  const coreItems = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => coreItems().length || 4;
  const coreGranted = () => coreItems().filter((p) => p.status === "granted").length;
  const allCoreReady = () => coreItems().length > 0 && coreGranted() === coreItems().length;

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <PageHeader
        title="系统权限"
        onBack={props.onBack}
        rightText={() => `${coreGranted()}/${coreTotal()}`}
        rightTextColor={() => (allCoreReady() ? theme().emerald : theme().textMuted)}
      />

      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
          <View style={{ gap: 8, paddingHorizontal: 2 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 12,
                  fontWeight: "500",
                  fontVariant: ["tabular-nums"],
                  color: theme().textPrimary,
                }}
              >
                {allCoreReady() ? "全部权限已就绪" : `已开启 ${coreGranted()}/${coreTotal()} 项`}
              </Text>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                自动同步
              </Text>
            </View>
            <HairlineProgress
              total={coreTotal()}
              filled={coreGranted()}
              color={allCoreReady() ? theme().emerald : theme().textPrimary}
            />
          </View>

          <View>
            <SettingsGroupHeader title="所需权限" icon={shieldIcon} />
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
                          <StatusDot color={statusDotColor(item().status)} size={4.5} />
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 12,
                              fontWeight: "500",
                              color: theme().textPrimary,
                            }}
                          >
                            {shortPermissionName(item().name)}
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
                          {item().detail}
                        </Text>
                      </View>
                      <UIButton
                        label={
                          granted()
                            ? "已开启"
                            : promptedIds()[item().id]
                              ? "打开设置"
                              : "去开启"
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
              <SettingsGroupHeader title="应用位置" icon={folderIcon} />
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
                      label="在访达中显示"
                      variant="secondary"
                      size="md"
                      onPress={() => void revealInFinder()}
                    />
                    <UIButton
                      label="复制路径"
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
            label="刷新"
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
          label={busy() ? "请稍候…" : autoGuide() ? "停止引导" : "一键授权"}
          variant={autoGuide() ? "secondary" : "primary"}
          size="md"
          disabled={() => busy()}
          onPress={() => void requestAllCore()}
        />
      </View>
    </View>
  );
}
