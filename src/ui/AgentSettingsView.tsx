import { Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import activityIcon from "../../assets/icons/activity.svg";
import cpuIcon from "../../assets/icons/cpu.svg";
import eyeIcon from "../../assets/icons/eye.svg";
import keyIcon from "../../assets/icons/key.svg";
import linkIcon from "../../assets/icons/link.svg";
import slidersIcon from "../../assets/icons/sliders.svg";
import sparkIcon from "../../assets/icons/spark.svg";
import { getActiveMcpToolRoutes } from "../agent/mcp";
import { memories } from "../agent/memory";
import { playSfx } from "../agent/sfx";
import { getEnabledSkills } from "../agent/skills";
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
  PageHeader,
  PillToggle,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  SvgIcon,
} from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

export type AgentSettingsTab = "model" | "memory" | "capabilities";

export interface AgentSettingsViewProps {
  activeTab: () => AgentSettingsTab;
  onChangeTab: (tab: AgentSettingsTab) => void;
  onBack: () => void;
  onSwitchToAppSettings: () => void;
}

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

  const renderProviderTab = (p: () => ProviderPreset) => {
    const isSelected = () => settings().activeProviderId === p().id;
    const hasKey = () => Boolean(settings().providers[p().id]?.apiKey.trim());
    return (
      <Button
        onPress={() => selectProvider(p())}
        style={{
          paddingHorizontal: 9.5,
          paddingVertical: 5,
          borderRadius: THEME.radiusControl,
          borderCurve: "continuous",
          backgroundColor: isSelected() ? theme().violetSoft : "transparent",
          borderWidth: 0.5,
          borderColor: isSelected() ? theme().violet : theme().dividerSoft,
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          ...TRANSITION_FAST,
        }}
        hoverStyle={{
          backgroundColor: isSelected() ? theme().violetSoft : theme().bgRowHover,
        }}
      >
        <If when={hasKey()}>
          <StatusDot color={theme().emerald} size={4.5} />
        </If>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 11.5,
            fontWeight: isSelected() ? "600" : "400",
            color: isSelected() ? theme().textPrimary : theme().textSecondary,
          }}
        >
          {p().shortName}
        </Text>
      </Button>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <PageHeader
        title="Agent 设置"
        subtitle="模型 · 记忆 · 能力"
        icon={cpuIcon}
        iconColor={() => theme().violet}
        iconBg={() => theme().violetSoft}
        onBack={props.onBack}
        switchLabel="软件设置"
        switchIcon={slidersIcon}
        onSwitch={props.onSwitchToAppSettings}
      />

      {/* Segmented Navigation Strip */}
      <View
        style={{
          paddingHorizontal: 14,
          paddingTop: 10,
          paddingBottom: 10,
          borderBottomWidth: 1,
          borderColor: theme().dividerSoft,
        }}
      >
        <SegmentedControl<AgentSettingsTab>
          value={props.activeTab}
          onChange={props.onChangeTab}
          accentColor={() => theme().violet}
          accentSoft={() => theme().violetSoft}
          options={[
            {
              value: "model",
              label: "模型",
              badge: () => active().preset.shortName,
            },
            {
              value: "memory",
              label: "记忆",
              badge: () => (memories().length > 0 ? String(memories().length) : ""),
            },
            {
              value: "capabilities",
              label: "能力",
              badge: () => {
                const count = getEnabledSkills().length + getActiveMcpToolRoutes().length;
                return count > 0 ? String(count) : "";
              },
            },
          ]}
        />
      </View>

      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
          {/* Tab 1: Model & Providers */}
          <If when={props.activeTab() === "model"}>
            <View>
              <SettingsGroupHeader title="模型与服务商" right={active().preset.protocol} />
              <View style={settingsCardStyle()}>
                {/* Provider Selector Grid */}
                <View
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    gap: 10,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <View style={{ gap: 5 }}>
                    <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                      海外主流厂家
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                      <Each of={overseas()} key={(p) => p.id}>
                        {(p) => renderProviderTab(p)}
                      </Each>
                    </View>
                  </View>

                  <View style={{ gap: 5 }}>
                    <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                      国内厂家 & 自定义
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                      <Each of={domestic()} key={(p) => p.id}>
                        {(p) => renderProviderTab(p)}
                      </Each>
                    </View>
                  </View>
                </View>

                {/* Active Provider Header */}
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                    backgroundImage: `linear-gradient(135deg, ${theme().violetSoft}, transparent 60%)`,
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
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        paddingHorizontal: 7,
                        paddingVertical: 2.5,
                        borderRadius: 5,
                        borderCurve: "continuous",
                        backgroundColor: theme().emeraldSoft,
                      }}
                    >
                      <StatusDot color={theme().emerald} size={4.5} />
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().emerald }}>
                        支持实时对话
                      </Text>
                    </View>
                  </If>
                </View>

                {/* API Key */}
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    gap: 10,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <View style={{ width: 84, flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <SvgIcon src={keyIcon} size={12} color={theme().textMuted} />
                    <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                      API Key
                    </Text>
                  </View>
                  <Input
                    masked
                    value={active().creds.apiKey}
                    onChange={({ value }) => updateActiveCredentials({ apiKey: value })}
                    placeholder={active().preset.keyHint}
                    style={{
                      ...TEXT_BASE,
                      flex: 1,
                      fontSize: 12,
                      color: theme().textPrimary,
                      placeholderColor: theme().textFaint,
                      caretColor: theme().textPrimary,
                      paddingVertical: 2,
                      backgroundColor: "transparent",
                    }}
                  />
                </View>

                {/* Control Model + Presets */}
                <View
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    gap: 8,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <View style={{ width: 84, flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <SvgIcon src={sparkIcon} size={12} color={theme().textMuted} />
                      <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                        控制模型
                      </Text>
                    </View>
                    <Input
                      value={active().creds.model}
                      onChange={({ value }) => updateActiveCredentials({ model: value })}
                      placeholder={active().preset.defaultModel || "模型 ID"}
                      style={{
                        ...TEXT_BASE,
                        flex: 1,
                        fontSize: 12,
                        color: theme().textPrimary,
                        placeholderColor: theme().textFaint,
                        caretColor: theme().textPrimary,
                        paddingVertical: 2,
                        backgroundColor: "transparent",
                      }}
                    />
                  </View>

                  <If when={active().preset.models.length > 0}>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, paddingLeft: 94 }}>
                      <Each of={active().preset.models} key={(m) => m}>
                        {(m) => {
                          const selected = () => active().creds.model === m();
                          return (
                            <Button
                              onPress={() =>
                                updateActiveCredentials({
                                  model: m(),
                                  visionEnabled: isVisionModel(m()),
                                })
                              }
                              style={{
                                paddingHorizontal: 7.5,
                                paddingVertical: 3,
                                borderRadius: 6,
                                borderCurve: "continuous",
                                backgroundColor: selected() ? theme().bgPillActive : "transparent",
                                borderWidth: 0.5,
                                borderColor: selected() ? theme().borderWindow : theme().dividerSoft,
                                ...TRANSITION_FAST,
                              }}
                              hoverStyle={{
                                backgroundColor: selected()
                                  ? theme().bgPillActive
                                  : theme().bgRowHover,
                              }}
                            >
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 10.5,
                                  color: selected() ? theme().textPrimary : theme().textMuted,
                                }}
                              >
                                {m()}
                              </Text>
                            </Button>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>

                {/* Realtime Model + Presets */}
                <If when={Boolean(active().preset.realtimeProtocol)}>
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      gap: 8,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                      <View style={{ width: 84, flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <SvgIcon src={activityIcon} size={12} color={theme().emerald} />
                        <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                          实时模型
                        </Text>
                      </View>
                      <Input
                        value={active().creds.realtimeModel}
                        onChange={({ value }) => updateActiveCredentials({ realtimeModel: value })}
                        placeholder={active().preset.defaultRealtimeModel || "实时模型 ID"}
                        style={{
                          ...TEXT_BASE,
                          flex: 1,
                          fontSize: 12,
                          color: theme().textPrimary,
                          placeholderColor: theme().textFaint,
                          caretColor: theme().textPrimary,
                          paddingVertical: 2,
                          backgroundColor: "transparent",
                        }}
                      />
                    </View>

                    <If when={(active().preset.realtimeModels?.length ?? 0) > 0}>
                      <View
                        style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, paddingLeft: 94 }}
                      >
                        <Each of={active().preset.realtimeModels ?? []} key={(m) => m}>
                          {(m) => {
                            const selected = () => active().creds.realtimeModel === m();
                            return (
                              <Button
                                onPress={() => updateActiveCredentials({ realtimeModel: m() })}
                                style={{
                                  paddingHorizontal: 7.5,
                                  paddingVertical: 3,
                                  borderRadius: 6,
                                  borderCurve: "continuous",
                                  backgroundColor: selected()
                                    ? theme().bgPillActive
                                    : "transparent",
                                  borderWidth: 0.5,
                                  borderColor: selected()
                                    ? theme().borderWindow
                                    : theme().dividerSoft,
                                  ...TRANSITION_FAST,
                                }}
                                hoverStyle={{
                                  backgroundColor: selected()
                                    ? theme().bgPillActive
                                    : theme().bgRowHover,
                                }}
                              >
                                <Text
                                  style={{
                                    ...TEXT_BASE,
                                    fontSize: 10.5,
                                    color: selected() ? theme().textPrimary : theme().textMuted,
                                  }}
                                >
                                  {m()}
                                </Text>
                              </Button>
                            );
                          }}
                        </Each>
                      </View>
                    </If>
                  </View>
                </If>

                {/* Base URL */}
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    gap: 10,
                    borderBottomWidth: 1,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <View style={{ width: 84, flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <SvgIcon src={linkIcon} size={12} color={theme().textMuted} />
                    <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                      Base URL
                    </Text>
                  </View>
                  <Input
                    value={active().creds.baseUrl}
                    onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
                    placeholder={active().preset.defaultBaseUrl}
                    style={{
                      ...TEXT_BASE,
                      flex: 1,
                      fontSize: 11.5,
                      color: theme().textSecondary,
                      placeholderColor: theme().textFaint,
                      caretColor: theme().textPrimary,
                      paddingVertical: 2,
                      backgroundColor: "transparent",
                    }}
                  />
                </View>

                {/* Vision toggle */}
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    borderBottomWidth: active().preset.realtimeProtocol ? 1 : 0,
                    borderColor: theme().dividerSoft,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                    <SvgIcon src={eyeIcon} size={12} color={theme().textMuted} />
                    <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                      视觉识图
                    </Text>
                  </View>
                  <PillToggle
                    enabled={() => active().creds.visionEnabled}
                    onPress={() => {
                      playSfx("confirm");
                      updateActiveCredentials({ visionEnabled: !active().creds.visionEnabled });
                    }}
                    onLabel="已开启"
                    offLabel="仅文本"
                  />
                </View>

                {/* Hybrid realtime control delegation toggle */}
                <If when={Boolean(active().preset.realtimeProtocol)}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      gap: 12,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                        <SvgIcon src={cpuIcon} size={12} color={theme().violet} />
                        <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                          实时语音协同控制
                        </Text>
                      </View>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 10.5,
                          lineHeight: 15,
                          color: theme().textMuted,
                          paddingLeft: 19,
                        }}
                      >
                        通话期间自动将点击、拖拽与多步操作委派给高精度控制模型，减少误点。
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

          {/* Tab 2: Memory & Companion */}
          <If when={props.activeTab() === "memory"}>
            <MemoryCompanionSettingsSection />
          </If>

          {/* Tab 3: Search, Skills & MCP */}
          <If when={props.activeTab() === "capabilities"}>
            <View style={{ gap: 16 }}>
              <WebSearchSettingsSection />
              <SkillsAndMcpSettingsSection />
            </View>
          </If>
        </View>
      </Scroll>

      {/* Flush Bottom Action Footer */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 10,
          backgroundColor: theme().bgFooter,
          borderTopWidth: 1,
          borderColor: theme().divider,
          gap: 12,
        }}
      >
        <Text
          style={{
            ...TEXT_BASE,
            flex: 1,
            fontSize: 11,
            paddingLeft: 6,
            numberOfLines: 1,
            color: testResult()
              ? testResult()?.ok
                ? theme().emerald
                : theme().rose
              : theme().textMuted,
          }}
        >
          {testResult()?.text ?? "自动保存 · 本地存储"}
        </Text>

        <Button
          disabled={testing()}
          onPress={() => void runTest()}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 5,
            borderRadius: THEME.radiusRow,
            borderCurve: "continuous",
            backgroundColor: theme().ctaBg,
            opacity: testing() ? 0.6 : 1,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: theme().ctaBgHover }}
        >
          <Text style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "600", color: theme().ctaText }}>
            {testing() ? "测试中…" : "测试连接"}
          </Text>
        </Button>
      </View>
    </View>
  );
}
