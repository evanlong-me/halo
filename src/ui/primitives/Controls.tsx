import { cleanup, effect, Image, signal, Text, View, type ImageAsset } from "nsh";
import { Button } from "nsh/base";
import { L } from "../../i18n";
import { chevronLeftIcon } from "../icons";
import { playSfx } from "../../agent/voice/sfx";
import { splitHotkeyTokens } from "../../llm/providers";
import { TEXT_BASE, TEXT_KBD, THEME, theme, TRANSITION_FAST, TRANSITION_SMOOTH } from "../theme";
import { StatusDot } from "./Feedback";
import { UIButton } from "./Buttons";

export function PillToggle(props: {
  enabled: () => boolean;
  onPress: () => void;
  onLabel?: string;
  offLabel?: string;
  disabled?: () => boolean;
  size?: "sm" | "md";
}) {
  const isDisabled = () => Boolean(props.disabled?.());
  const h = () => (props.size === "sm" ? THEME.controlHeightSm : THEME.controlHeight);
  return (
    <Button
      disabled={isDisabled()}
      onPress={props.onPress}
      style={{
        height: h(),
        paddingHorizontal: props.size === "sm" ? 8 : 10,
        borderRadius: THEME.radiusControl,
        borderCurve: "continuous",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        backgroundColor: props.enabled() ? theme().bgPillSubtle : "transparent",
        borderWidth: 0.5,
        borderColor: props.enabled() ? theme().divider : theme().dividerSoft,
        opacity: isDisabled() ? 0.5 : 1,
        flexShrink: 0,
        ...TRANSITION_FAST,
      }}
      hoverStyle={{ backgroundColor: isDisabled() ? "transparent" : theme().bgRowHover }}
      activeStyle={{ opacity: isDisabled() ? 0.5 : 0.82 }}
    >
      <StatusDot color={props.enabled() ? theme().emerald : theme().textFaint} size={3.5} />
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 11,
          fontWeight: props.enabled() ? "500" : "400",
          color: props.enabled() ? theme().textPrimary : theme().textMuted,
          numberOfLines: 1,
          transitionProperty: "color",
          transitionDuration: "150ms",
          transitionTimingFunction: "ease-out",
        }}
      >
        {props.enabled() ? (props.onLabel ?? L("已开启", "On")) : (props.offLabel ?? L("已关闭", "Off"))}
      </Text>
    </Button>
  );
}

export function Keycap(props: { label: string }) {
  const tokens = () => splitHotkeyTokens(props.label);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        flexShrink: 0,
      }}
    >
      <Each of={tokens()} key={(t, i) => `${i}_${t}`}>
        {(token) => {
          const isSingleChar = () => Array.from(token()).length <= 1;
          return (
            <View
              style={{
                height: THEME.keycapHeight,
                minWidth: THEME.keycapHeight,
                paddingHorizontal: isSingleChar() ? 4 : 5.5,
                borderRadius: 4,
                borderCurve: "continuous",
                backgroundColor: theme().bgKeycap,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  ...TEXT_KBD,
                  fontSize: 11.5,
                  fontWeight: "500",
                  color: theme().textKeycap,
                  numberOfLines: 1,
                }}
              >
                {token()}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  dotColor?: () => string | null;
}

export function SegmentedControl<T extends string>(props: {
  options: SegmentedOption<T>[];
  value: () => T;
  onChange: (value: T) => void;
  size?: "md" | "sm";
  pill?: boolean;
  width?: number;
  silent?: boolean;
}) {
  const innerWidth = signal(0);
  const canAnimate = signal(false);
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (readyTimer) clearTimeout(readyTimer);
  });

  const isSm = () => props.size === "sm";
  const height = () => (isSm() ? THEME.controlHeightSm : THEME.segmentHeight);
  const innerHeight = () => height() - 5;
  const outerRadius = () => (props.pill ? 999 : THEME.radiusControl);
  const innerRadius = () => (props.pill ? 999 : THEME.radiusControl - 2);

  const count = () => Math.max(1, props.options.length);
  const activeIndex = () => {
    const idx = props.options.findIndex((o) => o.value === props.value());
    return idx >= 0 ? idx : 0;
  };
  const thumbWidth = () => (innerWidth() > 0 ? innerWidth() / count() : 0);

  return (
    <View
      style={{
        height: height(),
        width: props.width,
        flexShrink: props.width ? 0 : undefined,
        flexDirection: "row",
        alignItems: "center",
        padding: 2,
        borderRadius: outerRadius(),
        borderCurve: "continuous",
        backgroundColor: theme().bgSubtleSurface,
        borderWidth: 0.5,
        borderColor: theme().divider,
      }}
    >
      <View
        onLayout={({ bounds }) => {
          const w = bounds.size.width;
          if (w > 0 && Math.abs(w - innerWidth()) > 0.5) {
            const firstMeasure = innerWidth() === 0;
            innerWidth.set(w);
            if (firstMeasure) {
              if (readyTimer) clearTimeout(readyTimer);
              readyTimer = setTimeout(() => canAnimate.set(true), 24);
            }
          }
        }}
        style={{
          flex: 1,
          height: innerHeight(),
          flexDirection: "row",
          alignItems: "center",
          position: "relative",
        }}
      >
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            width: thumbWidth(),
            borderRadius: innerRadius(),
            borderCurve: "continuous",
            backgroundColor: theme().bgPillActive,
            borderWidth: 0.5,
            borderColor: theme().borderWindow,
            opacity: thumbWidth() > 0 ? 1 : 0,
            pointerEvents: "none",
            transform: [{ translateX: activeIndex() * thumbWidth() }],
            transitionProperty: canAnimate() ? "transform" : "none",
            transitionDuration: "200ms",
            transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        />

        <Each of={props.options} key={(o) => o.value}>
          {(opt) => {
            const selected = () => props.value() === opt().value;
            const fallbackActive = () => selected() && thumbWidth() <= 0;
            return (
              <Button
                onPress={() => {
                  if (!selected()) {
                    if (!props.silent) playSfx("confirm");
                    props.onChange(opt().value);
                  }
                }}
                style={{
                  flex: 1,
                  height: innerHeight(),
                  paddingHorizontal: isSm() ? 10 : 12,
                  borderRadius: innerRadius(),
                  borderCurve: "continuous",
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  backgroundColor: fallbackActive() ? theme().bgPillActive : "transparent",
                  borderWidth: fallbackActive() ? 0.5 : 0,
                  borderColor: fallbackActive() ? theme().borderWindow : "transparent",
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: isSm() ? 10.5 : 11.5,
                    fontWeight: selected() ? "600" : "400",
                    color: selected() ? theme().textPrimary : theme().textMuted,
                    numberOfLines: 1,
                    transitionProperty: "color",
                    transitionDuration: "180ms",
                    transitionTimingFunction: "ease-out",
                  }}
                >
                  {opt().label}
                </Text>
                <If when={Boolean(opt().dotColor?.())}>
                  <StatusDot color={opt().dotColor?.() ?? theme().amber} size={3.5} />
                </If>
              </Button>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

/**
 * Smooth directional fade + slide wrapper for tab content panes and top-level view switches.
 * Triggers a light 200ms ease-out glide whenever `activeKey()` changes, while keeping initial
 * mount and test renders instantaneous (opacity 1, offset 0).
 */
