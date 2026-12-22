/**
 * Dedicated settings controls for Halo's unified cloud Decision Model slot (`decision`).
 * Extracted from `AgentSettingsView.tsx` to keep model slot UI modular and maintainable.
 */

import { signal, Text, View } from "nsh";
import { playSfx } from "../agent/sfx";
import { testDecisionConnection } from "../llm/decision-client";
import {
  describeDecisionAdapterMode,
  getDecisionProvider,
  setDecisionSlotEnabled,
  setDecisionSlotOptions,
} from "../llm/providers";
import { ChoiceChip, PillToggle, UIButton } from "./primitives";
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
  const probing = signal(false);
  const probeStatus = signal<{ ok: boolean; text: string } | null>(null);

  const runDecisionProbe = async () => {
    const target = dec();
    probing.set(true);
    probeStatus.set(null);
    playSfx("send");
    try {
      const res = await testDecisionConnection(target.preset, target.creds, target.model);
      playSfx(res.ok ? "done" : "error");
      probeStatus.set({
        ok: res.ok,
        text: res.ok
          ? `${target.preset.shortName} · ${res.latencyMs}ms · ${res.message}`
          : res.message,
      });
    } finally {
      probing.set(false);
    }
  };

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
      {/* Row 1: Protocol badge + inline test button + enable switch */}
      <View
        style={{
          minHeight: 26,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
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
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <If when={dec().enabled}>
            <UIButton
              label={probing() ? "测速中…" : "测速"}
              variant="secondary"
              size="sm"
              disabled={() => probing()}
              onPress={() => void runDecisionProbe()}
            />
          </If>
          <PillToggle
            size="sm"
            enabled={() => dec().enabled}
            onLabel="已启用"
            offLabel="未启用"
            onPress={() => {
              probeStatus.set(null);
              setDecisionSlotEnabled(!dec().enabled);
              playSfx("confirm");
            }}
          />
        </View>
      </View>

      <If when={Boolean(probeStatus())}>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 10.5,
            numberOfLines: 2,
            color: probeStatus()?.ok ? theme().emerald : theme().rose,
          }}
        >
          {probeStatus()?.text ?? ""}
        </Text>
      </If>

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
