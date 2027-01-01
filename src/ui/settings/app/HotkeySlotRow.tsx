import { Text, View } from "nsh";
import { L } from "../../../i18n";
import {
  cancelPttKeyCapture,
  pttCapturingTarget,
  startPttKeyCapture,
  syncPttConfig,
} from "../../../agent/voice/ptt";
import { playSfx } from "../../../agent/voice/sfx";
import { voiceNotice } from "../../../agent/voice";
import {
  DEFAULT_LIVE_TOGGLE_HOTKEY,
  DEFAULT_PTT_HOTKEY,
  DEFAULT_STOP_BACK_HOTKEY,
  DEFAULT_WINDOW_TOGGLE_HOTKEY,
  formatHotkeySymbol,
  isSameHotkey,
  setLiveToggleHotkey,
  setPttHotkey,
  setStopBackHotkey,
  setWindowToggleHotkey,
} from "../../../llm/providers";
import type { PttHotkeyConfig, VoiceHotkeyTarget } from "../../../native";
import { Keycap, PillToggle, UIButton } from "../../primitives";
import { TEXT_BASE, theme } from "../../theme";

function hotkeyTargetName(tgt: VoiceHotkeyTarget): string {
  switch (tgt) {
    case "live_toggle":
      return L("实时对话", "Live Voice");
    case "window_toggle":
      return L("显示或隐藏窗口", "Show / Hide Window");
    case "stop_back":
      return L("停止或返回", "Stop / Back");
    default:
      return L("按住说话", "Push to Talk");
  }
}

function resetHotkeyToDefault(target: VoiceHotkeyTarget) {
  playSfx("back");
  if (target === "live_toggle") {
    setLiveToggleHotkey({ ...DEFAULT_LIVE_TOGGLE_HOTKEY });
    void syncPttConfig({ liveToggleHotkey: DEFAULT_LIVE_TOGGLE_HOTKEY });
    voiceNotice.set({
      ok: true,
      text: L(
        `实时对话已恢复为 ${DEFAULT_LIVE_TOGGLE_HOTKEY.label}`,
        `Live Voice reset to ${formatHotkeySymbol(DEFAULT_LIVE_TOGGLE_HOTKEY.label)}`,
      ),
    });
  } else if (target === "window_toggle") {
    setWindowToggleHotkey({ ...DEFAULT_WINDOW_TOGGLE_HOTKEY });
    voiceNotice.set({
      ok: true,
      text: L(
        `显示或隐藏窗口已恢复为 ${DEFAULT_WINDOW_TOGGLE_HOTKEY.label}`,
        `Show / Hide Window reset to ${formatHotkeySymbol(DEFAULT_WINDOW_TOGGLE_HOTKEY.label)}`,
      ),
    });
  } else if (target === "stop_back") {
    setStopBackHotkey({ ...DEFAULT_STOP_BACK_HOTKEY });
    void syncPttConfig({ stopBackHotkey: DEFAULT_STOP_BACK_HOTKEY, stopBackEnabled: true });
    voiceNotice.set({
      ok: true,
      text: L(
        `停止或返回已恢复为 ${DEFAULT_STOP_BACK_HOTKEY.label}`,
        `Stop / Back reset to ${formatHotkeySymbol(DEFAULT_STOP_BACK_HOTKEY.label)}`,
      ),
    });
  } else {
    setPttHotkey({ ...DEFAULT_PTT_HOTKEY });
    void syncPttConfig({ pttHotkey: DEFAULT_PTT_HOTKEY });
    voiceNotice.set({
      ok: true,
      text: L(
        `按住说话已恢复为 ${DEFAULT_PTT_HOTKEY.label}`,
        `Push to Talk reset to ${formatHotkeySymbol(DEFAULT_PTT_HOTKEY.label)}`,
      ),
    });
  }
}

async function toggleCaptureForTarget(target: VoiceHotkeyTarget) {
  if (pttCapturingTarget() === target) {
    void cancelPttKeyCapture();
    return;
  }
  const ok = await startPttKeyCapture(target, (spec, tgt) => {
    voiceNotice.set({
      ok: true,
      text: L(
        `${hotkeyTargetName(tgt)}已设为 ${formatHotkeySymbol(spec.label)}`,
        `${hotkeyTargetName(tgt)} set to ${formatHotkeySymbol(spec.label)}`,
      ),
    });
  });
  if (!ok) {
    playSfx("error");
    voiceNotice.set({
      ok: false,
      text: L(
        "无法开始录制：请先在「系统权限」开启辅助功能权限",
        "Cannot record hotkey: grant Accessibility permission first",
      ),
    });
  }
}

export function renderHotkeySlot(opts: {
  target: VoiceHotkeyTarget;
  title: string;
  enabled?: () => boolean;
  onToggleEnabled?: () => void;
  keyLabel?: () => string;
  current: () => PttHotkeyConfig;
  defaultSpec: PttHotkeyConfig;
  borderedBottom?: boolean;
}) {
  const isCapturing = () => pttCapturingTarget() === opts.target;
  const isCustomized = () => !isSameHotkey(opts.current(), opts.defaultSpec);
  const isEnabled = () => (opts.enabled ? opts.enabled() : true);
  const displayKey = () => (opts.keyLabel ? opts.keyLabel() : opts.current().label);
  return (
    <View
      style={{
        minHeight: 46,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 14,
        gap: 10,
        borderBottomWidth: opts.borderedBottom ? 1 : 0,
        borderColor: theme().dividerSoft,
        opacity: isEnabled() ? 1 : 0.6,
        transitionProperty: "opacity",
        transitionDuration: "180ms",
        transitionTimingFunction: "ease-out",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 12,
            fontWeight: "500",
            color: theme().textPrimary,
          }}
        >
          {opts.title}
        </Text>
        <Keycap label={displayKey()} />
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
        <If when={isCustomized() && !isCapturing()}>
          <UIButton
            label={L("恢复默认", "Reset")}
            variant="ghost"
            size="md"
            onPress={() => resetHotkeyToDefault(opts.target)}
          />
        </If>
        <UIButton
          label={isCapturing() ? L("请按键…", "Press key…") : L("自定义按键", "Record")}
          variant="secondary"
          size="md"
          minWidth={84}
          active={isCapturing}
          tone={() => (isCapturing() ? "amber" : "default")}
          onPress={() => toggleCaptureForTarget(opts.target)}
        />
        <If when={Boolean(opts.enabled && opts.onToggleEnabled)}>
          <PillToggle
            enabled={() => (opts.enabled ? opts.enabled() : true)}
            onPress={() => opts.onToggleEnabled?.()}
            onLabel={L("开启", "On")}
            offLabel={L("关闭", "Off")}
          />
        </If>
      </View>
    </View>
  );
}
