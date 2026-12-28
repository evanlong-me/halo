import { cleanup, effect, Image, signal, Text, View, type ImageAsset } from "nsh";
import { Button } from "nsh/base";
import { chevronLeftIcon } from "../icons";
import { playSfx } from "../../agent/voice/sfx";
import { splitHotkeyTokens } from "../../llm/providers";
import { TEXT_BASE, TEXT_KBD, THEME, theme, TRANSITION_FAST, TRANSITION_SMOOTH } from "../theme";
import { StatusDot } from "./Feedback";
import { SvgIcon } from "./Layout";

export type UIButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type UIButtonSize = "sm" | "md" | "input";

export function UIButton(props: {
  label: string;
  onPress: () => void;
  icon?: ImageAsset;
  iconColor?: () => string;
  variant?: UIButtonVariant;
  size?: UIButtonSize;
  disabled?: () => boolean;
  tone?: () => "default" | "amber" | "emerald" | "rose";
  flex?: number;
  minWidth?: number;
  alignSelf?: "auto" | "flex-start" | "flex-end" | "center" | "stretch";
  active?: () => boolean;
}) {
  const variant = () => props.variant ?? "secondary";
  const size = () => props.size ?? "md";
  const isDisabled = () => Boolean(props.disabled?.());
  const isActive = () => Boolean(props.active?.());
  const height = () =>
    size() === "sm"
      ? THEME.controlHeightSm
      : size() === "input"
        ? THEME.inputHeight
        : THEME.controlHeight;
  const padX = () => (size() === "sm" ? 9 : 11);
  const fontSize = () => (size() === "sm" ? 11 : 11.5);

  const bg = () => {
    const t = theme();
    if (variant() === "primary") return t.ctaBg;
    if (variant() === "danger") return t.roseBg;
    if (variant() === "ghost") return isActive() ? t.bgPillSubtle : "transparent";
    return isActive() ? t.bgPillActive : t.bgPillSubtle;
  };
  const hoverBg = () => {
    if (isDisabled()) return bg();
    const t = theme();
    if (variant() === "primary") return t.ctaBgHover;
    if (variant() === "danger") return t.roseBgHover;
    if (variant() === "ghost") return t.bgRowHover;
    return t.bgPillActive;
  };
  const textColor = () => {
    const t = theme();
    if (variant() === "primary") return t.ctaText;
    if (variant() === "danger") return t.rose;
    const tone = props.tone?.() ?? "default";
    if (tone === "amber") return t.amber;
    if (tone === "emerald") return t.emerald;
    if (tone === "rose") return t.rose;
    if (variant() === "ghost") return isActive() ? t.textPrimary : t.textSecondary;
    return t.textPrimary;
  };
  const borderColor = () => {
    const t = theme();
    if (variant() === "secondary") return isActive() ? t.borderWindow : t.dividerSoft;
    return "transparent";
  };

  return (
    <Button
      disabled={isDisabled()}
      onPress={props.onPress}
      style={{
        height: height(),
        paddingHorizontal: padX(),
        borderRadius: THEME.radiusControl,
        borderCurve: "continuous",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: props.icon ? 5 : 0,
        backgroundColor: bg(),
        borderWidth: variant() === "secondary" ? 0.5 : 0,
        borderColor: borderColor(),
        opacity: isDisabled() ? 0.45 : 1,
        flex: props.flex,
        minWidth: props.minWidth,
        alignSelf: props.alignSelf,
        flexShrink: 0,
        ...TRANSITION_FAST,
      }}
      hoverStyle={{ backgroundColor: hoverBg() }}
      activeStyle={{ opacity: isDisabled() ? 0.45 : 0.8 }}
    >
      <If when={Boolean(props.icon)}>
        <SvgIcon
          src={props.icon!}
          size={size() === "sm" ? 11 : 12}
          color={props.iconColor ? props.iconColor() : textColor()}
        />
      </If>
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: fontSize(),
          fontWeight: variant() === "primary" || isActive() ? "600" : "500",
          fontVariant: ["tabular-nums"],
          color: textColor(),
          numberOfLines: 1,
          transitionProperty: "color",
          transitionDuration: "140ms",
          transitionTimingFunction: "ease-out",
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

export function IconButton(props: {
  icon: ImageAsset;
  onPress: () => void;
  tooltip?: string;
  size?: "sm" | "md";
  danger?: boolean;
  color?: () => string;
  subtle?: boolean;
}) {
  const dim = () => (props.size === "sm" ? THEME.iconBtnSizeSm : THEME.iconBtnSize);
  return (
    <Button
      tooltip={props.tooltip}
      onPress={props.onPress}
      style={{
        width: dim(),
        height: dim(),
        borderRadius: THEME.radiusControl,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: props.subtle ? theme().bgPillSubtle : "transparent",
        flexShrink: 0,
        ...TRANSITION_FAST,
      }}
      hoverStyle={{ backgroundColor: props.danger ? theme().roseBg : theme().bgRowHover }}
      activeStyle={{ opacity: 0.76 }}
    >
      <SvgIcon
        src={props.icon}
        size={props.size === "sm" ? 11.5 : 12.5}
        color={props.color ? props.color() : theme().textMuted}
      />
    </Button>
  );
}

export function ChoiceChip(props: {
  label: string;
  selected: () => boolean;
  onPress: () => void;
  dotColor?: () => string | null;
}) {
  return (
    <Button
      onPress={props.onPress}
      style={{
        height: THEME.controlHeightSm,
        paddingHorizontal: 10,
        borderRadius: THEME.radiusControl,
        borderCurve: "continuous",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        backgroundColor: props.selected() ? theme().bgPillActive : "transparent",
        borderWidth: 0.5,
        borderColor: props.selected() ? theme().borderWindow : theme().dividerSoft,
        ...TRANSITION_SMOOTH,
      }}
      hoverStyle={{
        backgroundColor: props.selected() ? theme().bgPillActive : theme().bgRowHover,
      }}
      activeStyle={{ opacity: 0.82 }}
    >
      <If when={Boolean(props.dotColor?.())}>
        <StatusDot color={props.dotColor?.() ?? theme().emerald} size={3} />
      </If>
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 11,
          fontWeight: props.selected() ? "600" : "400",
          color: props.selected() ? theme().textPrimary : theme().textSecondary,
          numberOfLines: 1,
          transitionProperty: "color",
          transitionDuration: "150ms",
          transitionTimingFunction: "ease-out",
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}
