import { Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import cpuIcon from "../../assets/icons/cpu.svg";
import { playSfx } from "../agent/sfx";
import { testConnection, warmUpProviderTls } from "../llm/client";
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
import {
  MemoryCompanionSettingsSection,
  SkillsAndMcpSettingsSection,
  WebSearchSettingsSection,
} from "./AssistantSettingsSections";
import {
  ChoiceChip,
  footerBarStyle,
  PageHeader,
  PillToggle,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
  UIButton,
} from "./primitives";
import { TEXT_BASE, THEME, theme } from "./theme";

export type AgentSettingsTab = "model" | "memory" | "capabilities";

export interface AgentSettingsViewProps {
  activeTab: () => AgentSettingsTab;
  onChangeTab: (tab: AgentSettingsTab) => void;
  onBack: () => void;
  onSwitchToAppSettings: () => void;
}

const inlineInputStyle = () => ({
  ...TEXT_BASE,
  flex: 1,
  height: THEME.controlHeight,
  fontSize: 12,
  color: theme().textPrimary,
  placeholderColor: theme().textFaint,
  caretColor: theme().textPrimary,
  paddingVertical: 0,
  backgroundColor: "transparent",
});

export function AgentSettingsView(props: AgentSettingsViewProps) {
  const testing = signal(false);
  const testResult = signal<{ ok: boolean; text: string } | null>(null);

  const overseas = () => PROVIDERS.filter((p) => p.region === "overseas");
  const domestic = () => PROVIDERS.filter((p) => p.region !== "overseas");
  const active = () => getActiveProvider();

  const selectProvider = (p: ProviderPreset) => {
    setActiveProviderId(p.id);
    const { preset, creds } = getActiveProvider();
    warmUpProviderTls(preset, creds, Boolean(preset.realtimeProtocol));
    testResult.set(null);
    playSfx("confirm");
  };

  const runTest = async () => {
    testing.set(true);
    testResult.set(null);
    playSfx("send");
    try {
      const { preset, creds } = active();
      const res = await testConnection(preset, creds);
      playSfx(res.ok ? "done" : "error");
      testResult.set({
        ok: res.ok,
        text: res.ok ? `连接成功 (${res.latencyMs}ms)` : res.message,
      });
    } finally {
      testing.set(false);
    }
  };

  const renderProviderChip = (p: () => ProviderPreset) => (
    <ChoiceChip
      label={p().shortName}
      selected={() => settings().activeProviderId === p().id}
      dotColor={() => (settings().providers[p().id]?.apiKey.trim() ? theme().emerald : null)}
      onPress={() => selectProvider(p())}
    />
  );

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <PageHeader
        title="Agent 设置"
        onBack={props.onBack}
        switchLabel="软件设置"
        onSwitch={props.onSwitchToAppSettings}
      />

      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 9,
          borderBottomWidth: 1,
          borderColor: theme().dividerSoft,
        }}
      >
        <SegmentedControl<AgentSettingsTab>
          value={props.activeTab}
          onChange={props.onChangeTab}
          options={[
            { value: "model", label: "模型" },
            { value: "memory", label: "记忆" },
            { value: "capabilities", label: "能力" },
          ]}
        />
      </View>

      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
          <If when={props.activeTab() === "model"}>
            <View>
              <SettingsGroupHeader title="模型与服务" icon={cpuIcon} />
              <View style={settingsCardStyle()}>
                {/* Provider Selector */}
                <View
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    gap: 10,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <View style={{ gap: 6 }}>
                    <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                      海外
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Each of={overseas()} key={(p) => p.id}>
                        {(p) => renderProviderChip(p)}
                      </Each>
                    </View>
                  </View>

                  <View style={{ gap: 6 }}>
                    <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                      国内与自定义
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Each of={domestic()} key={(p) => p.id}>
                        {(p) => renderProviderChip(p)}
                      </Each>
                    </View>
                  </View>
                </View>

                {/* Active Provider */}
                <View
                  style={{
                    height: 40,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 14,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 12.5,
                      fontWeight: "600",
                      color: theme().textPrimary,
                    }}
                  >
                    {active().preset.name}
                  </Text>
                  <If when={Boolean(active().preset.realtimeProtocol)}>
                    <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                      支持实时对话
                    </Text>
                  </If>
                </View>

                {/* API Key */}
                <View
                  style={{
                    minHeight: 42,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 14,
                    gap: 10,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}>
                    API 密钥
                  </Text>
                  <Input
                    masked
                    value={active().creds.apiKey}
                    onChange={({ value }) => updateActiveCredentials({ apiKey: value })}
                    placeholder={active().preset.keyHint}
                    style={inlineInputStyle()}
                  />
                </View>

                {/* Control Model */}
                <View
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 9,
                    gap: 7,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <Text style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}>
                      常用模型
                    </Text>
                    <Input
                      value={active().creds.model}
                      onChange={({ value }) => updateActiveCredentials({ model: value })}
                      placeholder={active().preset.defaultModel || "输入模型名称"}
                      style={inlineInputStyle()}
                    />
                  </View>

                  <If when={active().preset.models.length > 0}>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingLeft: 78 }}>
                      <Each of={active().preset.models} key={(m) => m}>
                        {(m) => (
                          <ChoiceChip
                            label={m()}
                            selected={() => active().creds.model === m()}
                            onPress={() =>
                              updateActiveCredentials({
                                model: m(),
                                visionEnabled: isVisionModel(m()),
                              })
                            }
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                </View>

                {/* Realtime Model */}
                <If when={Boolean(active().preset.realtimeProtocol)}>
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 9,
                      gap: 7,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                      <Text
                        style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}
                      >
                        语音模型
                      </Text>
                      <Input
                        value={active().creds.realtimeModel}
                        onChange={({ value }) => updateActiveCredentials({ realtimeModel: value })}
                        placeholder={active().preset.defaultRealtimeModel || "输入语音模型"}
                        style={inlineInputStyle()}
                      />
                    </View>

                    <If when={(active().preset.realtimeModels?.length ?? 0) > 0}>
                      <View
                        style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingLeft: 78 }}
                      >
                        <Each of={active().preset.realtimeModels ?? []} key={(m) => m}>
                          {(m) => (
                            <ChoiceChip
                              label={m()}
                              selected={() => active().creds.realtimeModel === m()}
                              onPress={() => updateActiveCredentials({ realtimeModel: m() })}
                            />
                          )}
                        </Each>
                      </View>
                    </If>
                  </View>
                </If>

                {/* Endpoint */}
                <View
                  style={{
                    minHeight: 42,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 14,
                    gap: 10,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}>
                    接口地址
                  </Text>
                  <Input
                    value={active().creds.baseUrl}
                    onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
                    placeholder={active().preset.defaultBaseUrl}
                    style={{ ...inlineInputStyle(), fontSize: 11.5, color: theme().textSecondary }}
                  />
                </View>

                {/* Vision Toggle */}
                <View
                  style={{
                    minHeight: 44,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 14,
                    borderBottomWidth: active().preset.realtimeProtocol ? 1 : 0,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                    屏幕识图
                  </Text>
                  <PillToggle
                    enabled={() => active().creds.visionEnabled}
                    onPress={() => {
                      playSfx("confirm");
                      updateActiveCredentials({ visionEnabled: !active().creds.visionEnabled });
                    }}
                  />
                </View>

                {/* Hybrid realtime control delegation */}
                <If when={Boolean(active().preset.realtimeProtocol)}>
                  <View
                    style={{
                      minHeight: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      gap: 12,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                        通话时协同操作
                      </Text>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                        需要点击或填表时，自动交由常用模型执行
                      </Text>
                    </View>
                    <PillToggle
                      enabled={() => settings().hybridRealtimeControl}
                      onPress={() => {
                        playSfx("confirm");
                        void saveSettings({
                          ...settings(),
                          hybridRealtimeControl: !settings().hybridRealtimeControl,
                        });
                      }}
                    />
                  </View>
                </If>
              </View>
            </View>
          </If>

          <If when={props.activeTab() === "memory"}>
            <MemoryCompanionSettingsSection />
          </If>

          <If when={props.activeTab() === "capabilities"}>
            <View style={{ gap: 16 }}>
              <WebSearchSettingsSection />
              <SkillsAndMcpSettingsSection />
            </View>
          </If>
        </View>
      </Scroll>

      <View style={footerBarStyle()}>
        <Text
          style={{
            ...TEXT_BASE,
            flex: 1,
            fontSize: 11,
            paddingLeft: 4,
            numberOfLines: 1,
            color: testResult()
              ? testResult()?.ok
                ? theme().emerald
                : theme().rose
              : theme().textMuted,
          }}
        >
          {testResult()?.text ?? "修改自动保存，仅存本机"}
        </Text>
        <UIButton
          label={testing() ? "测试中…" : "测试连接"}
          variant="primary"
          size="md"
          disabled={() => testing()}
          onPress={() => void runTest()}
        />
      </View>
    </View>
  );
}
