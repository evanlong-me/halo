import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Native, type PermissionItem, type RuntimeIdentity } from "../native";

export interface PermissionsViewProps {
  permissions: () => PermissionItem[];
  onRefresh: () => Promise<void>;
  onBack: () => void;
}

function statusMeta(status: PermissionItem["status"]): { label: string; dot: string; text: string } {
  if (status === "granted") {
    return { label: "已授权", dot: "#10b981", text: "#34d399" };
  }
  if (status === "denied") {
    return { label: "未授权", dot: "#f59e0b", text: "#fbbf24" };
  }
  return { label: "按需授权", dot: "#64748b", text: "#94a3b8" };
}

export function PermissionsView(props: PermissionsViewProps) {
  const busy = signal(false);
  const identity = signal<RuntimeIdentity | null>(null);
  const feedback = signal<{ ok: boolean; text: string } | null>(null);

  void Native.runtimeIdentity().then((id) => identity.set(id)).catch(() => undefined);

  // Poll every 2s while PermissionsView is open so toggling in System Settings updates live.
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
          ? `已触发系统授权并打开「${pending.name}」设置页（核心 ${granted}/${core.length}）`
          : `核心权限已全部就绪（${granted}/${core.length}），已打开系统设置供确认`,
      });
    } catch (err) {
      feedback.set({
        ok: false,
        text: `请求权限失败：${err instanceof Error ? err.message : String(err)}`,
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
  const coreGranted = () => coreItems().filter((p) => p.status === "granted").length;

  return (
    <View style={{ flex: 1, backgroundColor: "rgba(14, 17, 23, 0.92)" }}>
      {/* Header */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: 1,
          borderColor: "rgba(255,255,255,0.08)",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Button
            onPress={props.onBack}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 8,
              backgroundColor: "rgba(255,255,255,0.07)",
            }}
          >
            <Text style={{ fontSize: 12, color: "#e2e8f0" }}>← 返回</Text>
          </Button>
          <Text style={{ fontSize: 14, fontWeight: "600", color: "#f8fafc" }}>
            macOS 权限中心
          </Text>
        </View>
        <Text style={{ fontSize: 12, color: coreGranted() >= 5 ? "#34d399" : "#fbbf24" }}>
          核心 {coreGranted()}/{coreItems().length}
        </Text>
      </View>

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 14, gap: 12 }}>
        {/* Action bar */}
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button
            disabled={busy()}
            onPress={() => void requestAllCore()}
            style={{
              flex: 1,
              paddingVertical: 9,
              borderRadius: 10,
              alignItems: "center",
              backgroundColor: "#2563eb",
              opacity: busy() ? 0.6 : 1,
            }}
          >
            <Text style={{ fontSize: 13, fontWeight: "600", color: "#ffffff" }}>
              {busy() ? "正在请求…" : "一键拉满核心权限"}
            </Text>
          </Button>
          <Button
            disabled={busy()}
            onPress={() => void props.onRefresh()}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 9,
              borderRadius: 10,
              alignItems: "center",
              backgroundColor: "rgba(255,255,255,0.08)",
            }}
          >
            <Text style={{ fontSize: 13, color: "#e2e8f0" }}>刷新</Text>
          </Button>
        </View>

        <If when={feedback() !== null}>
          <View
            style={{
              padding: 10,
              borderRadius: 10,
              backgroundColor: feedback()?.ok
                ? "rgba(59,130,246,0.14)"
                : "rgba(239,68,68,0.14)",
              borderWidth: 1,
              borderColor: feedback()?.ok
                ? "rgba(59,130,246,0.3)"
                : "rgba(239,68,68,0.3)",
            }}
          >
            <Text style={{ fontSize: 12, color: feedback()?.ok ? "#93c5fd" : "#fca5a5" }}>
              {feedback()?.text ?? ""}
            </Text>
          </View>
        </If>

        <If when={identity() !== null}>
          <View
            style={{
              padding: 10,
              borderRadius: 10,
              backgroundColor: "rgba(255,255,255,0.04)",
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.06)",
              gap: 6,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text style={{ fontSize: 11, color: "#94a3b8" }}>
                当前授权目标进程（在系统设置中勾选此项）：
              </Text>
              <Button
                onPress={() => void copyPath()}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: 6,
                  backgroundColor: "rgba(255,255,255,0.08)",
                }}
              >
                <Text style={{ fontSize: 11, color: "#93c5fd" }}>复制路径</Text>
              </Button>
            </View>
            <Text style={{ fontSize: 11, color: "#cbd5e1" }}>
              {identity()?.bundlePath ?? identity()?.executable ?? ""}
            </Text>
          </View>
        </If>

        {/* Core permissions */}
        <Text style={{ fontSize: 11, fontWeight: "600", color: "#94a3b8", marginTop: 2 }}>
          核心控制权限（建议全部开启）
        </Text>
        <View style={{ gap: 8 }}>
          <Each of={coreItems()} key={(item) => item.id}>
            {(item) => {
              const meta = () => statusMeta(item().status);
              return (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: 10,
                    borderRadius: 10,
                    backgroundColor: "rgba(255,255,255,0.045)",
                    borderWidth: 1,
                    borderColor: "rgba(255,255,255,0.07)",
                    gap: 10,
                  }}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 4,
                          backgroundColor: meta().dot,
                        }}
                      />
                      <Text style={{ fontSize: 13, fontWeight: "500", color: "#f1f5f9" }}>
                        {item().name}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 11, color: "#94a3b8" }}>{item().detail}</Text>
                  </View>
                  <Button
                    onPress={() => void requestOne(item())}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 8,
                      backgroundColor:
                        item().status === "granted"
                          ? "rgba(16,185,129,0.14)"
                          : "rgba(59,130,246,0.22)",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: "600",
                        color: item().status === "granted" ? "#34d399" : "#93c5fd",
                      }}
                    >
                      {item().status === "granted" ? "已就绪" : item().canPrompt ? "授权" : "去开启"}
                    </Text>
                  </Button>
                </View>
              );
            }}
          </Each>
        </View>

        {/* Extended permissions */}
        <Text style={{ fontSize: 11, fontWeight: "600", color: "#94a3b8", marginTop: 4 }}>
          扩展系统权限（文件 / 音视频 / 个人数据）
        </Text>
        <View style={{ gap: 8 }}>
          <Each of={extItems()} key={(item) => item.id}>
            {(item) => {
              const meta = () => statusMeta(item().status);
              return (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: 10,
                    borderRadius: 10,
                    backgroundColor: "rgba(255,255,255,0.035)",
                    borderWidth: 1,
                    borderColor: "rgba(255,255,255,0.06)",
                    gap: 10,
                  }}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 4,
                          backgroundColor: meta().dot,
                        }}
                      />
                      <Text style={{ fontSize: 13, fontWeight: "500", color: "#e2e8f0" }}>
                        {item().name}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 11, color: "#64748b" }}>{item().detail}</Text>
                  </View>
                  <Button
                    onPress={() => void requestOne(item())}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 8,
                      backgroundColor: "rgba(255,255,255,0.08)",
                    }}
                  >
                    <Text style={{ fontSize: 11, color: meta().text }}>
                      {item().status === "granted" ? "已就绪" : "打开设置"}
                    </Text>
                  </Button>
                </View>
              );
            }}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}
