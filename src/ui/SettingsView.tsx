import { Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { testConnection } from "../llm/client";
import {
  getActiveProvider,
  isVisionModel,
  PROVIDERS,
  saveSettings,
  setActiveProviderId,
  settings,
  updateActiveCredentials,
  type ProviderPreset,
} from "../llm/providers";

export interface SettingsViewProps {
  onBack: () => void;
}

export function SettingsView(props: SettingsViewProps) {
  const testing = signal(false);
  const testResult = signal<{ ok: boolean; text: string } | null>(null);

  const overseas = () => PROVIDERS.filter((p) => p.region === "overseas");
  const domestic = () => PROVIDERS.filter((p) => p.region !== "overseas");

  const active = () => getActiveProvider();

  const selectProvider = (p: ProviderPreset) => {
    setActiveProviderId(p.id);
    testResult.set(null);
  };

  const runTest = async () => {
    testing.set(true);
    testResult.set(null);
    try {
      const { preset, creds } = active();
      const res = await testConnection(preset, creds);
      testResult.set({
        ok: res.ok,
        text: res.ok ? `连接成功 (${res.latencyMs}ms)` : res.message,
      });
    } finally {
      testing.set(false);
    }
  };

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
            模型与 BYOK 设置
          </Text>
        </View>
        <Text style={{ fontSize: 11, color: "#64748b" }}>本地加密存储</Text>
      </View>

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 14, gap: 14 }}>
        {/* Overseas providers */}
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 11, fontWeight: "600", color: "#94a3b8" }}>
            海外主流厂家
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Each of={overseas()} key={(p) => p.id}>
              {(p) => {
                const isSelected = () => settings().activeProviderId === p().id;
                const hasKey = () => Boolean(settings().providers[p().id]?.apiKey.trim());
                return (
                  <Button
                    onPress={() => selectProvider(p())}
                    style={{
                      paddingHorizontal: 11,
                      paddingVertical: 7,
                      borderRadius: 9,
                      borderWidth: 1,
                      borderColor: isSelected() ? "#3b82f6" : "rgba(255,255,255,0.1)",
                      backgroundColor: isSelected()
                        ? "rgba(59,130,246,0.2)"
                        : "rgba(255,255,255,0.04)",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <If when={hasKey()}>
                      <View
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 3,
                          backgroundColor: "#10b981",
                        }}
                      />
                    </If>
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: isSelected() ? "600" : "400",
                        color: isSelected() ? "#ffffff" : "#cbd5e1",
                      }}
                    >
                      {p().shortName}
                    </Text>
                  </Button>
                );
              }}
            </Each>
          </View>
        </View>

        {/* Domestic providers */}
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 11, fontWeight: "600", color: "#94a3b8" }}>
            国内主流厂家 & 自定义
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Each of={domestic()} key={(p) => p.id}>
              {(p) => {
                const isSelected = () => settings().activeProviderId === p().id;
                const hasKey = () => Boolean(settings().providers[p().id]?.apiKey.trim());
                return (
                  <Button
                    onPress={() => selectProvider(p())}
                    style={{
                      paddingHorizontal: 11,
                      paddingVertical: 7,
                      borderRadius: 9,
                      borderWidth: 1,
                      borderColor: isSelected() ? "#3b82f6" : "rgba(255,255,255,0.1)",
                      backgroundColor: isSelected()
                        ? "rgba(59,130,246,0.2)"
                        : "rgba(255,255,255,0.04)",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <If when={hasKey()}>
                      <View
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 3,
                          backgroundColor: "#10b981",
                        }}
                      />
                    </If>
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: isSelected() ? "600" : "400",
                        color: isSelected() ? "#ffffff" : "#cbd5e1",
                      }}
                    >
                      {p().shortName}
                    </Text>
                  </Button>
                );
              }}
            </Each>
          </View>
        </View>

        {/* Credentials card */}
        <View
          style={{
            padding: 12,
            borderRadius: 12,
            backgroundColor: "rgba(255,255,255,0.04)",
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.08)",
            gap: 10,
          }}
        >
          <Text style={{ fontSize: 13, fontWeight: "600", color: "#f1f5f9" }}>
            {active().preset.name}
          </Text>

          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 11, color: "#94a3b8" }}>API Key</Text>
            <Input
              masked
              value={active().creds.apiKey}
              onChange={({ value }) => updateActiveCredentials({ apiKey: value })}
              placeholder={active().preset.keyHint}
              style={{
                fontSize: 13,
                color: "#f8fafc",
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.12)",
                backgroundColor: "rgba(0,0,0,0.28)",
              }}
            />
          </View>

          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 11, color: "#94a3b8" }}>模型名称</Text>
            <Input
              value={active().creds.model}
              onChange={({ value }) => updateActiveCredentials({ model: value })}
              placeholder={active().preset.defaultModel || "输入模型 ID"}
              style={{
                fontSize: 13,
                color: "#f8fafc",
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.12)",
                backgroundColor: "rgba(0,0,0,0.28)",
              }}
            />
            <If when={active().preset.models.length > 0}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, marginTop: 2 }}>
                <Each of={active().preset.models} key={(m) => m}>
                  {(m) => (
                    <Button
                      onPress={() =>
                        updateActiveCredentials({
                          model: m(),
                          visionEnabled: isVisionModel(m()),
                        })
                      }
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        backgroundColor:
                          active().creds.model === m()
                            ? "rgba(59,130,246,0.28)"
                            : "rgba(255,255,255,0.06)",
                      }}
                    >
                      <Text style={{ fontSize: 11, color: "#cbd5e1" }}>{m()}</Text>
                    </Button>
                  )}
                </Each>
              </View>
            </If>
          </View>

          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 11, color: "#94a3b8" }}>Base URL</Text>
            <Input
              value={active().creds.baseUrl}
              onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
              placeholder={active().preset.defaultBaseUrl}
              style={{
                fontSize: 12,
                color: "#cbd5e1",
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.12)",
                backgroundColor: "rgba(0,0,0,0.28)",
              }}
            />
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingTop: 2,
            }}
          >
            <Text style={{ fontSize: 12, color: "#cbd5e1" }}>视觉识图 (截屏多模态)</Text>
            <Button
              onPress={() =>
                updateActiveCredentials({ visionEnabled: !active().creds.visionEnabled })
              }
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 999,
                backgroundColor: active().creds.visionEnabled
                  ? "rgba(16,185,129,0.22)"
                  : "rgba(255,255,255,0.08)",
              }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "600",
                  color: active().creds.visionEnabled ? "#34d399" : "#94a3b8",
                }}
              >
                {active().creds.visionEnabled ? "已开启" : "仅 UI 树/文本"}
              </Text>
            </Button>
          </View>

          {/* Test connection */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 4 }}>
            <Button
              disabled={testing()}
              onPress={() => void runTest()}
              style={{
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 8,
                backgroundColor: "#2563eb",
                opacity: testing() ? 0.6 : 1,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "600", color: "#ffffff" }}>
                {testing() ? "测试中…" : "测试连接"}
              </Text>
            </Button>
            <If when={testResult() !== null}>
              <Text
                style={{
                  flex: 1,
                  fontSize: 11,
                  color: testResult()?.ok ? "#34d399" : "#f87171",
                }}
              >
                {testResult()?.text ?? ""}
              </Text>
            </If>
          </View>
        </View>

        {/* Agent behavior */}
        <View
          style={{
            padding: 12,
            borderRadius: 12,
            backgroundColor: "rgba(255,255,255,0.04)",
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.08)",
            gap: 10,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <Text style={{ fontSize: 12, color: "#cbd5e1" }}>移动鼠标自动暂停 (接管保护)</Text>
            <Button
              onPress={() =>
                void saveSettings({
                  ...settings(),
                  mouseTakeoverGuard: !settings().mouseTakeoverGuard,
                })
              }
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 999,
                backgroundColor: settings().mouseTakeoverGuard
                  ? "rgba(16,185,129,0.22)"
                  : "rgba(255,255,255,0.08)",
              }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "600",
                  color: settings().mouseTakeoverGuard ? "#34d399" : "#94a3b8",
                }}
              >
                {settings().mouseTakeoverGuard ? "开启" : "关闭"}
              </Text>
            </Button>
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <Text style={{ fontSize: 12, color: "#cbd5e1" }}>单次任务最大步数</Text>
            <View style={{ flexDirection: "row", gap: 6 }}>
              <Each of={[10, 20, 35]} key={(n) => String(n)}>
                {(n) => (
                  <Button
                    onPress={() => void saveSettings({ ...settings(), maxSteps: n() })}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 4,
                      borderRadius: 7,
                      backgroundColor:
                        settings().maxSteps === n()
                          ? "rgba(59,130,246,0.28)"
                          : "rgba(255,255,255,0.06)",
                    }}
                  >
                    <Text style={{ fontSize: 11, color: "#e2e8f0" }}>{String(n())}</Text>
                  </Button>
                )}
              </Each>
            </View>
          </View>
        </View>
      </Scroll>
    </View>
  );
}
