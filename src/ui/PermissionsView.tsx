import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import copyIcon from "../../assets/icons/copy.svg";
import refreshIcon from "../../assets/icons/refresh.svg";
import terminalIcon from "../../assets/icons/terminal.svg";
import { Native, type PermissionItem, type RuntimeIdentity } from "../native";
import { HairlineProgress, SectionTitle, StatusDot, SvgIcon } from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

export interface PermissionsViewProps {
  permissions: () => PermissionItem[];
  onRefresh: () => Promise<void>;
  onBack: () => void;
}

function statusMeta(status: PermissionItem["status"]): {
  dot: string;
  text: string;
} {
  if (status === "granted") {
    return { dot: theme().emerald, text: theme().emerald };
  }
  if (status === "denied") {
    return { dot: theme().amber, text: theme().amber };
  }
  return { dot: theme().textMuted, text: theme().textSecondary };
}

export function PermissionsView(props: PermissionsViewProps) {
  const busy = signal(false);
  const autoGuide = signal(false);
  const lastGuidedId = signal<string | null>(null);
  const identity = signal<RuntimeIdentity | null>(null);
  const feedback = signal<{ ok: boolean; text: string } | null>(null);

  void Native.runtimeIdentity().then((id) => identity.set(id)).catch(() => undefined);

  const advanceAutoGuideIfNeeded = async () => {
    if (!autoGuide() || busy()) return;
    const core = props.permissions().filter((p) => p.category === "core");
    const pending = core.find((p) => p.status !== "granted");
    if (!pending) {
      autoGuide.set(false);
      lastGuidedId.set(null);
      feedback.set({ ok: true, text: `全部核心权限已就绪（${core.length}/${core.length}）` });
      return;
    }
    if (pending.id !== lastGuidedId()) {
      lastGuidedId.set(pending.id);
      const granted = core.filter((p) => p.status === "granted").length;
      if (pending.id === "full_disk_access") {
        const path = identity()?.bundlePath ?? identity()?.executable ?? "";
        if (path) {
          void Native.clipboardWrite(path).catch(() => undefined);
        }
      }
      feedback.set({
        ok: true,
        text: `已自动跳至「${pending.name}」（${granted}/${core.length}）`,
      });
      await Native.requestPermission(pending.id).catch(() => undefined);
    }
  };

  const timer = setInterval(() => {
    void props.onRefresh().then(() => advanceAutoGuideIfNeeded());
  }, 1500);
  cleanup(() => clearInterval(timer));

  const requestAllCore = async () => {
    if (autoGuide()) {
      autoGuide.set(false);
      lastGuidedId.set(null);
      feedback.set({ ok: true, text: "已暂停自动连续引导" });
      return;
    }
    busy.set(true);
    feedback.set({ ok: true, text: "正在自动导入 Halo 至各权限列表…" });
    try {
      const list = await Native.requestAllCorePermissions();
      await props.onRefresh();
      const core = list.filter((p) => p.category === "core");
      const granted = core.filter((p) => p.status === "granted").length;
      const pending = core.find((p) => p.status !== "granted");
      if (pending) {
        autoGuide.set(true);
        lastGuidedId.set(pending.id);
        feedback.set({
          ok: true,
          text: `已导入并打开「${pending.name}」，开启后自动跳下一项（${granted}/${core.length}）`,
        });
      } else {
        autoGuide.set(false);
        lastGuidedId.set(null);
        feedback.set({
          ok: true,
          text: `核心权限已全部就绪（${granted}/${core.length}）`,
        });
      }
    } catch (err) {
      feedback.set({
        ok: false,
        text: `请求失败：${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      busy.set(false);
    }
  };

  const requestOne = async (item: PermissionItem) => {
    busy.set(true);
    try {
      await Native.requestPermission(item.id);
      await props.onRefresh();
      feedback.set({
        ok: true,
        text: `已打开「${item.name}」`,
      });
    } catch (err) {
      feedback.set({
        ok: false,
        text: `打开失败：${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      busy.set(false);
    }
  };

  const copyPath = async () => {
    const path = identity()?.bundlePath ?? identity()?.executable ?? "";
    if (!path) return;
    try {
      await Native.clipboardWrite(path);
      feedback.set({ ok: true, text: "已复制路径（Cmd+Shift+G 可粘贴）" });
    } catch (err) {
      feedback.set({
        ok: false,
        text: `复制失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const coreItems = () => props.permissions().filter((p) => p.category === "core");
  const extItems = () => props.permissions().filter((p) => p.category !== "core");
  const coreTotal = () => coreItems().length || 5;
  const coreGranted = () => coreItems().filter((p) => p.status === "granted").length;
  const allCoreReady = () => coreItems().length > 0 && coreGranted() === coreItems().length;

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      {/* Flush draggable Header */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 10,
          paddingVertical: 9,
          borderBottomWidth: 1,
          borderColor: theme().divider,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Button
            onPress={props.onBack}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              paddingHorizontal: 7,
              paddingVertical: 4,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <SvgIcon src={chevronLeftIcon} size={13} color={theme().textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>返回</Text>
          </Button>
          <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textFaint }}>/</Text>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 12.5,
              fontWeight: "600",
              color: theme().textPrimary,
            }}
          >
            macOS 权限中心
          </Text>
        </View>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 11,
            fontVariant: ["tabular-nums"],
            paddingRight: 6,
            color: allCoreReady() ? theme().emerald : theme().amber,
          }}
        >
          {`${coreGranted()}/${coreTotal()}`}
        </Text>
      </View>

      {/* Containerless full-bleed scroll body */}
      <Scroll style={{ flex: 1 }}>
        {/* Readiness progress strip */}
        <View
          style={{
            paddingHorizontal: 16,
            paddingVertical: 11,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: theme().divider,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "baseline",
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
              {`核心权限 ${coreGranted()}/${coreTotal()}`}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>自动同步</Text>
          </View>
          <HairlineProgress
            total={coreTotal()}
            filled={coreGranted()}
            color={allCoreReady() ? theme().emerald : theme().textPrimary}
          />
        </View>

        <If when={identity() !== null}>
          <View
            style={{
              paddingHorizontal: 16,
              paddingVertical: 10,
              gap: 4,
              borderBottomWidth: 1,
              borderColor: theme().divider,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <SvgIcon src={terminalIcon} size={11.5} color={theme().textMuted} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                  授权进程
                </Text>
              </View>
              <Button
                onPress={() => void copyPath()}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: "transparent",
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{ backgroundColor: theme().bgRowHover }}
              >
                <SvgIcon src={copyIcon} size={11} color={theme().textSecondary} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textSecondary }}>
                  复制路径
                </Text>
              </Button>
            </View>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                color: theme().textSecondary,
              }}
            >
              {identity()?.bundlePath ?? identity()?.executable ?? ""}
            </Text>
          </View>
        </If>

        {/* Core permissions — full-bleed hairline list */}
        <SectionTitle text="核心权限" />
        <View style={{ borderTopWidth: 1, borderColor: theme().dividerSoft }}>
          <Each of={coreItems()} key={(item) => item.id}>
            {(item) => {
              const meta = () => statusMeta(item().status);
              const granted = () => item().status === "granted";
              return (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                    gap: 12,
                  }}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <StatusDot color={meta().dot} size={5} />
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 12,
                          fontWeight: "500",
                          color: theme().textPrimary,
                        }}
                      >
                        {item().name}
                      </Text>
                    </View>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 10.5,
                        color: theme().textMuted,
                        paddingLeft: 13,
                      }}
                    >
                      {item().detail}
                    </Text>
                  </View>

                  <Button
                    onPress={() => void requestOne(item())}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 4,
                      borderRadius: THEME.radiusControl,
                      borderCurve: "continuous",
                      backgroundColor: granted() ? "transparent" : theme().bgPillSubtle,
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11,
                        fontWeight: "500",
                        color: granted() ? theme().emerald : theme().textPrimary,
                      }}
                    >
                      {granted() ? "已就绪" : item().canPrompt ? "授权" : "去开启"}
                    </Text>
                  </Button>
                </View>
              );
            }}
          </Each>
        </View>

        {/* Extended permissions — full-bleed hairline list */}
        <SectionTitle text="扩展权限" />
        <View style={{ borderTopWidth: 1, borderColor: theme().dividerSoft }}>
          <Each of={extItems()} key={(item) => item.id}>
            {(item) => {
              const meta = () => statusMeta(item().status);
              const granted = () => item().status === "granted";
              return (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 16,
                    paddingVertical: 9,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                    gap: 12,
                  }}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <StatusDot color={meta().dot} size={4.5} />
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        {item().name}
                      </Text>
                    </View>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 10.5,
                        color: theme().textMuted,
                        paddingLeft: 12.5,
                      }}
                    >
                      {item().detail}
                    </Text>
                  </View>

                  <Button
                    onPress={() => void requestOne(item())}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 4,
                      borderRadius: THEME.radiusControl,
                      borderCurve: "continuous",
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11,
                        color: granted() ? theme().emerald : theme().textSecondary,
                      }}
                    >
                      {granted() ? "已就绪" : "设置"}
                    </Text>
                  </Button>
                </View>
              );
            }}
          </Each>
        </View>
      </Scroll>

      {/* Flush Raycast bottom Action Footer */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 10,
          paddingVertical: 8,
          backgroundColor: theme().bgFooter,
          borderTopWidth: 1,
          borderColor: theme().divider,
          gap: 10,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Button
            disabled={busy()}
            onPress={() => void props.onRefresh()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <SvgIcon src={refreshIcon} size={11.5} color={theme().textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>刷新</Text>
          </Button>
          <If when={feedback() !== null}>
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 10.5,
                numberOfLines: 1,
                color: feedback()?.ok ? theme().textSecondary : theme().rose,
              }}
            >
              {feedback()?.text ?? ""}
            </Text>
          </If>
        </View>

        <Button
          disabled={busy()}
          onPress={() => void requestAllCore()}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 5,
            borderRadius: THEME.radiusRow,
            borderCurve: "continuous",
            backgroundColor: autoGuide() ? theme().bgPillActive : theme().ctaBg,
            opacity: busy() ? 0.6 : 1,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: autoGuide() ? theme().bgRowHover : theme().ctaBgHover }}
        >
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 11.5,
              fontWeight: "600",
              color: autoGuide() ? theme().textPrimary : theme().ctaText,
            }}
          >
            {busy()
              ? "导入中…"
              : autoGuide()
                ? "连续引导中 · 停止"
                : "一键拉满核心权限"}
          </Text>
        </Button>
      </View>
    </View>
  );
}
