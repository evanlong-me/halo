import { Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import eyeIcon from "../../assets/icons/eye.svg";
import keyIcon from "../../assets/icons/key.svg";
import layersIcon from "../../assets/icons/layers.svg";
import linkIcon from "../../assets/icons/link.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import sparkIcon from "../../assets/icons/spark.svg";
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
import { SectionTitle, StatusDot, SvgIcon } from "./primitives";
import { TEXT_BASE, THEME, TRANSITION_FAST } from "./theme";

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

  const renderProviderTab = (p: () => ProviderPreset) => {
    const isSelected = () => settings().activeProviderId === p().id;
    const hasKey = () => Boolean(settings().providers[p().id]?.apiKey.trim());
    return (
      <Button
        onPress={() => selectProvider(p())}
        style={{
          paddingHorizontal: 9,
          paddingVertical: 5,
          borderRadius: THEME.radiusControl,
          borderCurve: "continuous",
          backgroundColor: isSelected() ? THEME.bgPillActive : "transparent",
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          ...TRANSITION_FAST,
        }}
        hoverStyle={{
          backgroundColor: isSelected() ? THEME.bgPillActive : THEME.bgRowHover,
        }}
      >
        <If when={hasKey()}>
          <StatusDot color={THEME.emerald} size={4.5} />
        </If>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 11.5,
            fontWeight: isSelected() ? "500" : "400",
            color: isSelected() ? THEME.textPrimary : THEME.textSecondary,
          }}
        >
          {p().shortName}
        </Text>
      </Button>
    );
  };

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
              paddingHorizontal: 7,
              paddingVertical: 4,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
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
            模型与 BYOK 设置
          </Text>
        </View>
        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: THEME.textMuted, paddingRight: 6 }}>
          本地存储
        </Text>
      </View>

      {/* Containerless full-bleed inspector body */}
      <Scroll style={{ flex: 1 }}>
        {/* Provider selectors */}
        <View
          style={{
            paddingBottom: 11,
            borderBottomWidth: 1,
            borderColor: THEME.divider,
          }}
        >
          <SectionTitle text="海外主流厂家" />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 3, paddingHorizontal: 10 }}>
            <Each of={overseas()} key={(p) => p.id}>
              {(p) => renderProviderTab(p)}
            </Each>
          </View>

          <SectionTitle text="国内厂家 & 自定义" />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 3, paddingHorizontal: 10 }}>
            <Each of={domestic()} key={(p) => p.id}>
              {(p) => renderProviderTab(p)}
            </Each>
          </View>
        </View>

        {/* Active provider inline key-value rows */}
        <View style={{ borderBottomWidth: 1, borderColor: THEME.divider }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 16,
              paddingVertical: 10,
              borderBottomWidth: 1,
              borderColor: THEME.dividerSoft,
            }}
          >
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 13,
                fontWeight: "600",
                color: THEME.textPrimary,
              }}
            >
              {active().preset.name}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 11, color: THEME.textMuted }}>
              {active().preset.protocol}
            </Text>
          </View>

          {/* API Key inline row */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 16,
              paddingVertical: 10,
              gap: 10,
              borderBottomWidth: 1,
              borderColor: THEME.dividerSoft,
            }}
          >
            <View style={{ width: 92, flexDirection: "row", alignItems: "center", gap: 7 }}>
              <SvgIcon src={keyIcon} size={12} color={THEME.textMuted} />
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textMuted }}>API Key</Text>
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
                color: THEME.textPrimary,
                placeholderColor: THEME.textFaint,
                caretColor: THEME.textPrimary,
                paddingVertical: 2,
                backgroundColor: "transparent",
              }}
            />
          </View>

          {/* Model inline row + quick presets */}
          <View
            style={{
              paddingHorizontal: 16,
              paddingVertical: 10,
              gap: 8,
              borderBottomWidth: 1,
              borderColor: THEME.dividerSoft,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ width: 92, flexDirection: "row", alignItems: "center", gap: 7 }}>
                <SvgIcon src={sparkIcon} size={12} color={THEME.textMuted} />
                <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textMuted }}>模型</Text>
              </View>
              <Input
                value={active().creds.model}
                onChange={({ value }) => updateActiveCredentials({ model: value })}
                placeholder={active().preset.defaultModel || "模型 ID"}
                style={{
                  ...TEXT_BASE,
                  flex: 1,
                  fontSize: 12,
                  color: THEME.textPrimary,
                  placeholderColor: THEME.textFaint,
                  caretColor: THEME.textPrimary,
                  paddingVertical: 2,
                  backgroundColor: "transparent",
                }}
              />
            </View>

            <If when={active().preset.models.length > 0}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, paddingLeft: 102 }}>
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
                          paddingHorizontal: 7,
                          paddingVertical: 3,
                          borderRadius: THEME.radiusControl,
                          borderCurve: "continuous",
                          backgroundColor: selected() ? THEME.bgPillActive : "transparent",
                          ...TRANSITION_FAST,
                        }}
                        hoverStyle={{
                          backgroundColor: selected() ? THEME.bgPillActive : THEME.bgRowHover,
                        }}
                      >
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 11,
                            color: selected() ? THEME.textPrimary : THEME.textMuted,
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

          {/* Base URL inline row */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 16,
              paddingVertical: 10,
              gap: 10,
              borderBottomWidth: 1,
              borderColor: THEME.dividerSoft,
            }}
          >
            <View style={{ width: 92, flexDirection: "row", alignItems: "center", gap: 7 }}>
              <SvgIcon src={linkIcon} size={12} color={THEME.textMuted} />
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textMuted }}>Base URL</Text>
            </View>
            <Input
              value={active().creds.baseUrl}
              onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
              placeholder={active().preset.defaultBaseUrl}
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 11.5,
                color: THEME.textSecondary,
                placeholderColor: THEME.textFaint,
                caretColor: THEME.textPrimary,
                paddingVertical: 2,
                backgroundColor: "transparent",
              }}
            />
          </View>

          {/* Vision toggle row */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 16,
              paddingVertical: 9,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <SvgIcon src={eyeIcon} size={12} color={THEME.textMuted} />
              <Text style={{ ...TEXT_BASE, fontSize: 12, color: THEME.textSecondary }}>
                视觉识图
              </Text>
            </View>
            <Button
              onPress={() =>
                updateActiveCredentials({ visionEnabled: !active().creds.visionEnabled })
              }
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: THEME.radiusControl,
                borderCurve: "continuous",
                backgroundColor: "transparent",
                ...TRANSITION_FAST,
              }}
              hoverStyle={{ backgroundColor: THEME.bgRowHover }}
            >
              <StatusDot
                color={active().creds.visionEnabled ? THEME.emerald : THEME.textMuted}
                size={5}
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11.5,
                  color: active().creds.visionEnabled ? THEME.textPrimary : THEME.textMuted,
                }}
              >
                {active().creds.visionEnabled ? "已开启" : "仅文本"}
              </Text>
            </Button>
          </View>
        </View>

        {/* Agent behavior inline rows */}
        <View>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 16,
              paddingVertical: 9,
              borderBottomWidth: 1,
              borderColor: THEME.dividerSoft,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <SvgIcon src={shieldIcon} size={12} color={THEME.textMuted} />
              <Text style={{ ...TEXT_BASE, fontSize: 12, color: THEME.textSecondary }}>
                鼠标接管保护
              </Text>
            </View>
            <Button
              onPress={() =>
                void saveSettings({
                  ...settings(),
                  mouseTakeoverGuard: !settings().mouseTakeoverGuard,
                })
              }
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: THEME.radiusControl,
                borderCurve: "continuous",
                backgroundColor: "transparent",
                ...TRANSITION_FAST,
              }}
              hoverStyle={{ backgroundColor: THEME.bgRowHover }}
            >
              <StatusDot
                color={settings().mouseTakeoverGuard ? THEME.emerald : THEME.textMuted}
                size={5}
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11.5,
                  color: settings().mouseTakeoverGuard ? THEME.textPrimary : THEME.textMuted,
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
              paddingHorizontal: 16,
              paddingVertical: 9,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <SvgIcon src={layersIcon} size={12} color={THEME.textMuted} />
              <Text style={{ ...TEXT_BASE, fontSize: 12, color: THEME.textSecondary }}>
                最大步数
              </Text>
            </View>
            <View style={{ flexDirection: "row", gap: 3 }}>
              <Each of={[10, 20, 35]} key={(n) => String(n)}>
                {(n) => {
                  const activeStep = () => settings().maxSteps === n();
                  return (
                    <Button
                      onPress={() => void saveSettings({ ...settings(), maxSteps: n() })}
                      style={{
                        paddingHorizontal: 9,
                        paddingVertical: 4,
                        borderRadius: THEME.radiusControl,
                        borderCurve: "continuous",
                        backgroundColor: activeStep() ? THEME.bgPillActive : "transparent",
                        ...TRANSITION_FAST,
                      }}
                      hoverStyle={{
                        backgroundColor: activeStep() ? THEME.bgPillActive : THEME.bgRowHover,
                      }}
                    >
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 11.5,
                          fontVariant: ["tabular-nums"],
                          color: activeStep() ? THEME.textPrimary : THEME.textMuted,
                        }}
                      >
                        {String(n())}
                      </Text>
                    </Button>
                  );
                }}
              </Each>
            </View>
          </View>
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
          backgroundColor: THEME.bgFooter,
          borderTopWidth: 1,
          borderColor: THEME.divider,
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
                ? THEME.emerald
                : THEME.rose
              : THEME.textMuted,
          }}
        >
          {testResult()?.text ?? "自动保存"}
        </Text>

        <Button
          disabled={testing()}
          onPress={() => void runTest()}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 5,
            borderRadius: THEME.radiusRow,
            borderCurve: "continuous",
            backgroundColor: THEME.ctaBg,
            opacity: testing() ? 0.6 : 1,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: THEME.ctaBgHover }}
        >
          <Text style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "600", color: THEME.ctaText }}>
            {testing() ? "测试中…" : "测试连接"}
          </Text>
        </Button>
      </View>
    </View>
  );
}
