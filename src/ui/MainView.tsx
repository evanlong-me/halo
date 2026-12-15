import { Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import {
  agentStatus,
  agentStatusText,
  clearTimeline,
  resumeTask,
  startTask,
  stopTask,
  timeline,
} from "../agent/runner";
import { getActiveProvider, setAgentMode, settings } from "../llm/providers";
import type { PermissionItem } from "../native";

export interface MainViewProps {
  permissions: () => PermissionItem[];
  shortcutLabel: () => string;
  onOpenPermissions: () => void;
  onOpenSettings: () => void;
}

const QUICK_PROMPTS = [
  "查看当前系统资源占用与最耗电应用",
  "总结我当前屏幕上打开的内容",
  "整理桌面上的截屏与临时文件",
];

export function MainView(props: MainViewProps) {
  const promptText = signal("");

  const active = () => getActiveProvider();
  const hasKey = () =>
    Boolean(active().creds.apiKey.trim()) || active().preset.id === "custom";

  const corePerms = () => props.permissions().filter((p) => p.category === "core");
  const coreGranted = () => corePerms().filter((p) => p.status === "granted").length;
  const allCoreOk = () => corePerms().length > 0 && coreGranted() === corePerms().length;

  const submitPrompt = (text?: string) => {
    const val = (text ?? promptText()).trim();
    if (!val) return;
    if (!text) promptText.set("");
    void startTask(val);
  };

  const statusColor = () => {
    const st = agentStatus();
    if (st === "running") return "#3b82f6";
    if (st === "paused") return "#f59e0b";
    if (st === "error") return "#ef4444";
    return "#10b981";
  };

  return (
    <View style={{ flex: 1, backgroundColor: "rgba(16, 20, 28, 0.96)" }}>
      {/* Top draggable HUD header */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 11,
          borderBottomWidth: 1,
          borderColor: "rgba(255,255,255,0.08)",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: statusColor(),
            }}
          />
          <Text style={{ fontSize: 14, fontWeight: "700", color: "#f8fafc" }}>Halo</Text>
          <Button
            onPress={props.onOpenSettings}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 7,
              backgroundColor: hasKey()
                ? "rgba(255,255,255,0.07)"
                : "rgba(245,158,11,0.18)",
            }}
          >
            <Text style={{ fontSize: 11, color: hasKey() ? "#cbd5e1" : "#fbbf24" }}>
              {hasKey()
                ? `${active().preset.shortName} · ${active().creds.model}`
                : "未配置 API Key"}
            </Text>
          </Button>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Button
            onPress={props.onOpenPermissions}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 7,
              backgroundColor: allCoreOk()
                ? "rgba(16,185,129,0.14)"
                : "rgba(245,158,11,0.16)",
            }}
          >
            <Text
              style={{
                fontSize: 11,
                fontWeight: "600",
                color: allCoreOk() ? "#34d399" : "#fbbf24",
              }}
            >
              权限 {coreGranted()}/{corePerms().length || 5}
            </Text>
          </Button>
          <If when={timeline().length > 0 && agentStatus() !== "running"}>
            <Button
              onPress={clearTimeline}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 7,
                backgroundColor: "rgba(255,255,255,0.06)",
              }}
            >
              <Text style={{ fontSize: 11, color: "#94a3b8" }}>清空</Text>
            </Button>
          </If>
          <Button
            onPress={props.onOpenSettings}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 7,
              backgroundColor: "rgba(255,255,255,0.06)",
            }}
          >
            <Text style={{ fontSize: 11, color: "#cbd5e1" }}>设置</Text>
          </Button>
        </View>
      </View>

      {/* Timeline / Empty state */}
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 14, gap: 10 }}>
        <If when={timeline().length === 0}>
          <View style={{ paddingTop: 42, alignItems: "center", gap: 14 }}>
            <View
              style={{
                width: 44,
                height: 44,
                borderRadius: 22,
                borderWidth: 2,
                borderColor: "rgba(96, 165, 250, 0.55)",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: "rgba(59, 130, 246, 0.12)",
              }}
            >
              <View
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 6,
                  backgroundColor: "#60a5fa",
                }}
              />
            </View>
            <View style={{ alignItems: "center", gap: 4 }}>
              <Text style={{ fontSize: 15, fontWeight: "600", color: "#f1f5f9" }}>
                极简 Mac 桌面操控助手
              </Text>
              <Text style={{ fontSize: 12, color: "#94a3b8" }}>
                {`快捷键 ${props.shortcutLabel()} 呼出 · Esc 随时中断`}
              </Text>
            </View>

            <View style={{ width: "100%", gap: 7, marginTop: 10 }}>
              <Each of={QUICK_PROMPTS} key={(p) => p}>
                {(p) => (
                  <Button
                    onPress={() => submitPrompt(p())}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 9,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: "rgba(255,255,255,0.08)",
                      backgroundColor: "rgba(255,255,255,0.035)",
                    }}
                  >
                    <Text style={{ fontSize: 12, color: "#cbd5e1" }}>{p()}</Text>
                  </Button>
                )}
              </Each>
            </View>
          </View>
        </If>

        <Each of={timeline()} key={(item) => item.id}>
          {(item) => {
            const kind = () => item().kind;
            return (
              <View
                style={{
                  alignItems: kind() === "user" ? "flex-end" : "flex-start",
                }}
              >
                <If when={kind() === "user"}>
                  <View
                    style={{
                      maxWidth: "85%",
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 12,
                      backgroundColor: "#2563eb",
                    }}
                  >
                    <Text style={{ fontSize: 13, color: "#ffffff" }}>
                      {item().title}
                    </Text>
                  </View>
                </If>

                <If when={kind() === "assistant"}>
                  <View
                    style={{
                      maxWidth: "95%",
                      paddingHorizontal: 12,
                      paddingVertical: 9,
                      borderRadius: 12,
                      backgroundColor: "rgba(255,255,255,0.06)",
                      borderWidth: 1,
                      borderColor: "rgba(255,255,255,0.08)",
                    }}
                  >
                    <Text style={{ fontSize: 13, lineHeight: 19, color: "#f1f5f9" }}>
                      {item().title}
                    </Text>
                  </View>
                </If>

                <If when={kind() === "tool"}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingHorizontal: 9,
                      paddingVertical: 5,
                      borderRadius: 8,
                      backgroundColor: "rgba(255,255,255,0.03)",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: "700",
                        color: item().ok === false ? "#f87171" : "#34d399",
                      }}
                    >
                      {item().ok === false ? "✗" : "✓"}
                    </Text>
                    <Text style={{ fontSize: 11, color: "#94a3b8" }}>{item().title}</Text>
                  </View>
                </If>

                <If when={kind() === "system"}>
                  <View
                    style={{
                      width: "100%",
                      padding: 10,
                      borderRadius: 10,
                      backgroundColor:
                        item().ok === false
                          ? "rgba(239,68,68,0.12)"
                          : "rgba(245,158,11,0.12)",
                      borderWidth: 1,
                      borderColor:
                        item().ok === false
                          ? "rgba(239,68,68,0.25)"
                          : "rgba(245,158,11,0.25)",
                      gap: 2,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: "600", color: "#f8fafc" }}>
                      {item().title}
                    </Text>
                    <If when={Boolean(item().detail)}>
                      <Text style={{ fontSize: 11, color: "#cbd5e1" }}>
                        {item().detail ?? ""}
                      </Text>
                    </If>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
      </Scroll>

      {/* Active run / pause strip */}
      <If when={agentStatus() === "running" || agentStatus() === "paused"}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 8,
            backgroundColor: "rgba(30, 41, 59, 0.85)",
            borderTopWidth: 1,
            borderColor: "rgba(255,255,255,0.08)",
          }}
        >
          <Text style={{ fontSize: 12, color: "#e2e8f0" }}>{agentStatusText()}</Text>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <If when={agentStatus() === "paused"}>
              <Button
                onPress={() => void resumeTask()}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 7,
                  backgroundColor: "#2563eb",
                }}
              >
                <Text style={{ fontSize: 11, fontWeight: "600", color: "#ffffff" }}>继续</Text>
              </Button>
            </If>
            <Button
              onPress={stopTask}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 7,
                backgroundColor: "rgba(239,68,68,0.24)",
              }}
            >
              <Text style={{ fontSize: 11, fontWeight: "600", color: "#fca5a5" }}>停止</Text>
            </Button>
          </View>
        </View>
      </If>

      {/* Composer */}
      <View
        style={{
          padding: 12,
          borderTopWidth: 1,
          borderColor: "rgba(255,255,255,0.08)",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Button
            onPress={() => setAgentMode(settings().mode === "control" ? "guide" : "control")}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 9,
              backgroundColor:
                settings().mode === "control"
                  ? "rgba(59,130,246,0.2)"
                  : "rgba(16,185,129,0.2)",
              borderWidth: 1,
              borderColor:
                settings().mode === "control"
                  ? "rgba(59,130,246,0.35)"
                  : "rgba(16,185,129,0.35)",
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: "600",
                color: settings().mode === "control" ? "#93c5fd" : "#6ee7b7",
              }}
            >
              {settings().mode === "control" ? "接管" : "引导"}
            </Text>
          </Button>

          <Input
            value={promptText()}
            onChange={({ value }) => promptText.set(value)}
            onSubmit={() => submitPrompt()}
            submitBehavior="submit"
            placeholder="输入指令，按回车执行…"
            style={{
              flex: 1,
              fontSize: 13,
              color: "#f8fafc",
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.12)",
              backgroundColor: "rgba(0,0,0,0.32)",
            }}
          />

          <Button
            onPress={() => {
              if (agentStatus() === "running") {
                stopTask();
              } else {
                submitPrompt();
              }
            }}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 10,
              backgroundColor: agentStatus() === "running" ? "#dc2626" : "#2563eb",
            }}
          >
            <Text style={{ fontSize: 13, fontWeight: "600", color: "#ffffff" }}>
              {agentStatus() === "running" ? "停止" : "发送"}
            </Text>
          </Button>
        </View>
      </View>
    </View>
  );
}
