import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import copyIcon from "../../assets/icons/copy.svg";
import refreshIcon from "../../assets/icons/refresh.svg";
import { Native, type PermissionItem, type RuntimeIdentity } from "../native";
import { HairlineProgress, SectionTitle, StatusDot, SvgIcon } from "./primitives";
import { TEXT_BASE, THEME, TRANSITION_FAST } from "./theme";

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
    return { dot: THEME.emerald, text: THEME.emerald };
  }
  if (status === "denied") {
    return { dot: THEME.amber, text: THEME.amber };
  }
  return { dot: THEME.textMuted, text: THEME.textSecondary };
}

export function PermissionsView(props: PermissionsViewProps) {
  const busy = signal(false);
  const identity = signal<RuntimeIdentity | null>(null);
  const feedback = signal<{ ok: boolean; text: string } | null>(null);

  void Native.runtimeIdentity().then((id) => identity.set(id)).catch(() => undefined);

  const timer = setInterval(() => {
    void props.onRefresh();
  }, 2000);
  cleanup(() => clearInterval(timer));

  const requestAllCore = async () => {
    busy.set(true);
    feedback.set({ ok: true, text: "正在触发系统授权并打开系统设置…" });
    try {
      const list = await Native.requestAllCorePermissions();
      await props.onRefresh();
      const core = list.filter((p) => p.category === "core");
      const granted = core.filter((p) => p.status === "granted").length;
      const pending = core.find((p) => p.status !== "granted");
      feedback.set({
        ok: true,
        text: pending
          ? `已打开「${pending.name}」设置页（核心 ${granted}/${core.length}）`
          : `核心权限已全部就绪（${granted}/${core.length}）`,
      });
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
        text: `已打开「${item.name}」授权 / 系统设置`,
      });
    } catch (err) {
      feedback.set({
        ok: false,
        text: `打开「${item.name}」失败：${err instanceof Error ? err.message : String(err)}`,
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
      feedback.set({ ok: true, text: "已复制进程路径，可在系统设置 + 号中 Cmd+Shift+G 粘贴" });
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
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderColor: THEME.divider,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Button
            onPress={props.onBack}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              paddingHorizontal: 6,
              paddingVertical: 4,
              borderRadius: 6,
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: THEME.bgRowHover }}
          >
            <SvgIcon src={chevronLeftIcon} size={13} color={THEME.textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textSecondary }}>返回</Text>
          </Button>
          <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textFaint }}>/</Text>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 12.5,
              fontWeight: "600",
              color: THEME.textPrimary,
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
            color: allCoreReady() ? THEME.emerald : THEME.amber,
          }}
        >
          {`核心 ${coreGranted()}/${coreTotal()}`}
        </Text>
      </View>

      {/* Containerless full-bleed scroll body */}
      <Scroll style={{ flex: 1 }}>
        {/* Readiness progress strip */}
        <View
          style={{
            paddingHorizontal: 16,
            paddingVertical: 12,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: THEME.divider,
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
                fontSize: 12.5,
                fontWeight: "500",
                fontVariant: ["tabular-nums"],
                color: THEME.textPrimary,
              }}
            >
              {`${coreGranted()} / ${coreTotal()} 核心权限已就绪`}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: THEME.textMuted }}>
              每 2 秒自动同步
            </Text>
          </View>
          <HairlineProgress
            total={coreTotal()}
            filled={coreGranted()}
            color={allCoreReady() ? THEME.emerald : THEME.textPrimary}
          />
        </View>

        <If when={identity() !== null}>
          <View
            style={{
              paddingHorizontal: 16,
              paddingVertical: 10,
              gap: 4,
              borderBottomWidth: 1,
              borderColor: THEME.divider,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text style={{ ...TEXT_BASE, fontSize: 11, color: THEME.textMuted }}>
                当前授权目标进程
              </Text>
              <Button
                onPress={() => void copyPath()}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                  borderRadius: 5,
                  backgroundColor: "transparent",
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{ backgroundColor: THEME.bgRowHover }}
              >
                <SvgIcon src={copyIcon} size={11} color={THEME.textSecondary} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: THEME.textSecondary }}>
                  复制路径
                </Text>
              </Button>
            </View>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                color: THEME.textSecondary,
              }}
            >
              {identity()?.bundlePath ?? identity()?.executable ?? ""}
            </Text>
          </View>
        </If>

        {/* Core permissions — full-bleed hairline list */}
        <SectionTitle text="核心控制权限（建议全部开启）" />
        <View style={{ borderTopWidth: 1, borderColor: THEME.dividerSoft }}>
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
                    borderColor: THEME.dividerSoft,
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
                          color: THEME.textPrimary,
                        }}
                      >
                        {item().name}
                      </Text>
                    </View>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 10.5,
                        color: THEME.textMuted,
                        paddingLeft: 13,
                      }}
                    >
                      {item().detail}
                    </Text>
                  </View>

                  <Button
                    onPress={() => void requestOne(item())}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderRadius: 5,
                      backgroundColor: granted() ? "transparent" : THEME.bgPillSubtle,
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                  >
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11,
                        fontWeight: "500",
                        color: granted() ? THEME.emerald : THEME.textPrimary,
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
        <SectionTitle text="扩展系统权限（文件 / 音视频 / 个人数据）" />
        <View style={{ borderTopWidth: 1, borderColor: THEME.dividerSoft }}>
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
                    borderColor: THEME.dividerSoft,
                    gap: 12,
                  }}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <StatusDot color={meta().dot} size={4.5} />
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: THEME.textPrimary }}>
                        {item().name}
                      </Text>
                    </View>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 10.5,
                        color: THEME.textMuted,
                        paddingLeft: 12.5,
                      }}
                    >
                      {item().detail}
                    </Text>
                  </View>

                  <Button
                    onPress={() => void requestOne(item())}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderRadius: 5,
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                  >
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11,
                        color: granted() ? THEME.emerald : THEME.textSecondary,
                      }}
                    >
                      {granted() ? "已就绪" : "打开设置"}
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
          paddingHorizontal: 14,
          paddingVertical: 8,
          backgroundColor: THEME.bgFooter,
          borderTopWidth: 1,
          borderColor: THEME.divider,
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
              paddingHorizontal: 7,
              paddingVertical: 4,
              borderRadius: 5,
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: THEME.bgRowHover }}
          >
            <SvgIcon src={refreshIcon} size={11.5} color={THEME.textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textSecondary }}>刷新</Text>
          </Button>
          <If when={feedback() !== null}>
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 10.5,
                numberOfLines: 1,
                color: feedback()?.ok ? THEME.textSecondary : THEME.rose,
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
            borderRadius: 6,
            borderCurve: "continuous",
            backgroundColor: THEME.ctaBg,
            opacity: busy() ? 0.6 : 1,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: THEME.ctaBgHover }}
        >
          <Text style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "600", color: THEME.ctaText }}>
            {busy() ? "正在请求…" : "一键拉满核心权限"}
          </Text>
        </Button>
      </View>
    </View>
  );
}
