/**
 * Dedicated settings controls for Halo's optional cloud Decision Model slot (`decision`).
 * Keeps everyday defaults clean (collapsible advanced tuning) while exposing real latency
 * testing, confidence presets, and timeout bounds.
 */

import { signal, Text, View } from "nsh";
import { playSfx } from "../agent/sfx";
import { testDecisionConnection } from "../llm/decision-client";
import {
  describeDecisionAdapterMode,
  getDecisionProvider,
  setDecisionSlotOptions,
} from "../llm/providers";
import { ChoiceChip, UIButton } from "./primitives";
import { TEXT_BASE, theme } from "./theme";

const CONFIDENCE_PRESETS: Array<{ value: number; label: string }> = [
  { value: 0.7, label: "更快" },
  { value: 0.78, label: "均衡" },
  { value: 0.88, label: "更稳" },
];

const TIMEOUT_PRESETS: Array<{ value: number; label: string }> = [
  { value: 450, label: "450ms" },
  { value: 650, label: "650ms" },
  { value: 1000, label: "1 秒" },
];

export function DecisionSlotControls() {
  const dec = () => getDecisionProvider();
  const probing = signal(false);
  const showAdvanced = signal(false);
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
        paddingVertical: 8,
        gap: 7,
        borderTopWidth: 1,
        borderColor: theme().dividerSoft,
        backgroundColor: theme().bgSubtleSurface,
      }}
    >
      {/* Row 1: Plain-language status + quick latency probe + collapsible advanced tuning */}
      <View
        style={{
          minHeight: 24,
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
            color: theme().textMuted,
          }}
        >
          {describeDecisionAdapterMode(dec().adapterMode)}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <UIButton
            label={probing() ? "测速中…" : "测速"}
            variant="secondary"
            size="sm"
            disabled={() => probing()}
            onPress={() => void runDecisionProbe()}
          />
          <UIButton
            label={showAdvanced() ? "收起微调" : "参数微调"}
            variant="ghost"
            size="sm"
            onPress={() => {
              showAdvanced.set(!showAdvanced());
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

      {/* Row 2: Optional advanced tuning (collapsed by default for clean first impression) */}
      <If when={showAdvanced()}>
        <View
          style={{
            gap: 7,
            paddingTop: 6,
            borderTopWidth: 0.5,
            borderColor: theme().dividerSoft,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
              判断风格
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
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
              最长等待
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
