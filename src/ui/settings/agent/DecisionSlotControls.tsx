/**
 * Dedicated settings controls for Halo's optional cloud Decision Model slot (`decision`).
 * Keeps everyday defaults clean (collapsible advanced tuning) while exposing real latency
 * testing, confidence presets, and timeout bounds.
 */

import { signal, Text, View } from "nsh";
import { L } from "../../../i18n";
import { playSfx } from "../../../agent/voice/sfx";
import { testDecisionConnection } from "../../../llm/decision/client";
import {
  describeDecisionAdapterMode,
  getDecisionProvider,
  setDecisionSlotOptions,
} from "../../../llm/providers";
import { SegmentedControl, UIButton } from "../../primitives";
import { TEXT_BASE, theme } from "../../theme";

const CONFIDENCE_PRESETS: Array<{ value: number; label: string }> = [
  { value: 0.7, label: "更快" },
  { value: 0.78, label: "均衡" },
  { value: 0.88, label: "更稳" },
];

const TIMEOUT_PRESETS: Array<{ value: number; label: string }> = [
  { value: 450, label: "450 ms" },
  { value: 650, label: "650 ms" },
  { value: 1000, label: "1 s" },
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
            label={probing() ? L("测速中…", "Testing…") : L("测速", "Test")}
            variant="secondary"
            size="sm"
            disabled={() => probing()}
            onPress={() => void runDecisionProbe()}
          />
          <UIButton
            label={showAdvanced() ? L("收起微调", "Hide Tuning") : L("参数微调", "Tune")}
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
              {L("判断风格", "Confidence")}
            </Text>
            <SegmentedControl<string>
              size="md"
              width={220}
              value={() => {
                const match = CONFIDENCE_PRESETS.find(
                  (opt) => Math.abs(dec().minConfidence - opt.value) < 0.02,
                );
                return String(match?.value ?? 0.78);
              }}
              onChange={(val) => {
                setDecisionSlotOptions({ minConfidence: Number(val) });
              }}
              options={[
                { value: "0.7", label: L("更快", "Faster") },
                { value: "0.78", label: L("均衡", "Balanced") },
                { value: "0.88", label: L("更稳", "Safer") },
              ]}
            />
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
              {L("最长等待", "Timeout")}
            </Text>
            <SegmentedControl<string>
              size="md"
              width={220}
              value={() => String(dec().timeoutMs)}
              onChange={(val) => {
                setDecisionSlotOptions({ timeoutMs: Number(val) });
              }}
              options={TIMEOUT_PRESETS.map((opt) => ({
                value: String(opt.value),
                label: opt.label,
              }))}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
