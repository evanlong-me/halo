/**
 * Dedicated settings controls for Halo's unified cloud Decision Model slot (`decision`).
 * Extracted from `AgentSettingsView.tsx` to keep model slot UI modular and maintainable.
 */

import { Text, View } from "nsh";
import { playSfx } from "../agent/sfx";
import {
  describeDecisionAdapterMode,
  getDecisionProvider,
  setDecisionSlotEnabled,
  setDecisionSlotOptions,
} from "../llm/providers";
import { ChoiceChip, PillToggle } from "./primitives";
import { TEXT_BASE, theme } from "./theme";

const CONFIDENCE_PRESETS: Array<{ value: number; label: string }> = [
  { value: 0.7, label: "敏捷 70%" },
  { value: 0.78, label: "均衡 78%" },
  { value: 0.88, label: "稳健 88%" },
];

const TIMEOUT_PRESETS: Array<{ value: number; label: string }> = [
  { value: 450, label: "450ms" },
  { value: 650, label: "650ms" },
  { value: 1000, label: "1000ms" },
];

export function DecisionSlotControls() {
  const dec = () => getDecisionProvider();

  return (
    <View
      style={{
        paddingHorizontal: 14,
        paddingVertical: 7,
        gap: 6,
        borderBottomWidth: 1,
        borderColor: theme().dividerSoft,
        backgroundColor: theme().bgCard,
      }}
    >
      {/* Row 1: Enable switch + protocol badge */}
      <View
        style={{
          minHeight: 26,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <Text
          style={{
            ...TEXT_BASE,
            flex: 1,
            minWidth: 0,
            fontSize: 10.5,
            numberOfLines: 1,
            color: theme().textFaint,
          }}
        >
          {dec().enabled
            ? describeDecisionAdapterMode(dec().adapterMode)
            : "关闭时自动使用主力模型兜底"}
        </Text>
        <PillToggle
          size="sm"
          enabled={() => dec().enabled}
          onLabel="已启用"
          offLabel="未启用"
          onPress={() => {
            setDecisionSlotEnabled(!dec().enabled);
            playSfx("confirm");
          }}
        />
      </View>

      {/* Row 2: Confidence threshold + hard timeout (shown only when enabled) */}
      <If when={dec().enabled}>
        <View style={{ gap: 6 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
              放行置信度
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
              <Each of={CONFIDENCE_PRESETS} key={(opt) => String(opt.value)}>
                {(opt) => (
                  <ChoiceChip
                    label={opt().label}
                    selected={() => Math.abs(dec().minConfidence - opt().value) < 0.02}
                    onPress={() => {
                      setDecisionSlotOptions({ minConfidence: opt().value });
                      playSfx("confirm");
                    }}
                  />
                )}
              </Each>
            </View>
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
              决策超时上限
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
              <Each of={TIMEOUT_PRESETS} key={(opt) => String(opt.value)}>
                {(opt) => (
                  <ChoiceChip
                    label={opt().label}
                    selected={() => dec().timeoutMs === opt().value}
                    onPress={() => {
                      setDecisionSlotOptions({ timeoutMs: opt().value });
                      playSfx("confirm");
                    }}
                  />
                )}
              </Each>
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
