import { cleanup, effect, Image, signal, Text, View, type ImageAsset } from "nsh";
import { Button } from "nsh/base";
import { L } from "../../i18n";
import { chevronLeftIcon } from "../icons";
import { playSfx } from "../../agent/voice/sfx";
import { splitHotkeyTokens } from "../../llm/providers";
import { TEXT_BASE, TEXT_KBD, THEME, theme, TRANSITION_FAST, TRANSITION_SMOOTH } from "../theme";
import { StatusDot } from "./Feedback";
import { UIButton } from "./Buttons";

export function SectionTitle(props: { text: string; right?: string; icon?: ImageAsset }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 18,
        paddingTop: 14,
        paddingBottom: 6,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <If when={Boolean(props.icon)}>
          <SvgIcon src={props.icon!} size={11.5} color={theme().textMuted} />
        </If>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 11,
            fontWeight: "500",
            color: theme().textMuted,
          }}
        >
          {props.text}
        </Text>
      </View>
      <If when={Boolean(props.right)}>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 10.5,
            fontVariant: ["tabular-nums"],
            color: theme().textFaint,
          }}
        >
          {props.right ?? ""}
        </Text>
      </If>
    </View>
  );
}


export function VerticalDivider(props: { height?: number }) {
  return (
    <View
      style={{
        width: 1,
        height: props.height ?? 12,
        backgroundColor: theme().divider,
      }}
    />
  );
}

export function SvgIcon(props: { src: ImageAsset; size?: number; color?: string }) {
  const sz = props.size ?? 13;
  return (
    <Image
      src={props.src}
      style={{
        width: sz,
        height: sz,
        tintColor: props.color ?? theme().textSecondary,
        objectFit: "contain",
      }}
    />
  );
}


export const settingsCardStyle = () => ({
  borderRadius: THEME.radiusCard,
  borderCurve: "continuous" as const,
  backgroundColor: theme().bgCard,
  borderWidth: 0.5,
  borderColor: theme().divider,
  overflow: "hidden" as const,
});

export const inputBoxStyle = () => ({
  ...TEXT_BASE,
  height: THEME.inputHeight,
  fontSize: 12,
  color: theme().textPrimary,
  placeholderColor: theme().textFaint,
  caretColor: theme().textPrimary,
  backgroundColor: theme().bgPillSubtle,
  borderRadius: THEME.radiusControl,
  borderWidth: 0.5,
  borderColor: theme().dividerSoft,
  paddingHorizontal: 10,
  paddingVertical: 0,
});

export const footerBarStyle = () => ({
  height: THEME.footerHeight,
  flexDirection: "row" as const,
  alignItems: "center" as const,
  justifyContent: "space-between" as const,
  paddingHorizontal: 14,
  backgroundColor: theme().bgFooter,
  borderTopWidth: 1,
  borderColor: theme().divider,
  gap: 10,
});

export function SettingsGroupHeader(props: {
  title: string;
  right?: string;
  dotColor?: string;
  icon?: ImageAsset;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 4,
        paddingBottom: 6,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <If when={Boolean(props.icon)}>
          <SvgIcon src={props.icon!} size={11.5} color={theme().textMuted} />
        </If>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 11,
            fontWeight: "500",
            color: theme().textMuted,
          }}
        >
          {props.title}
        </Text>
      </View>
      <If when={Boolean(props.right)}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <If when={Boolean(props.dotColor)}>
            <StatusDot color={props.dotColor ?? theme().textMuted} size={3.5} />
          </If>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 10.5,
              fontVariant: ["tabular-nums"],
              color: theme().textFaint,
            }}
          >
            {props.right ?? ""}
          </Text>
        </View>
      </If>
    </View>
  );
}


export function SmoothTabTransition<T extends string>(props: {
  activeKey: () => T;
  order?: readonly T[];
  distance?: number;
  flex?: number;
  gap?: number;
  children?: Parameters<typeof View>[0]["children"];
}) {
  const opacity = signal(1);
  const offsetX = signal(0);
  const animating = signal(false);
  let initialized = false;
  let lastKey: T | null = null;
  let frameTimer: ReturnType<typeof setTimeout> | null = null;

  cleanup(() => {
    if (frameTimer) clearTimeout(frameTimer);
  });

  effect(() => {
    const next = props.activeKey();
    if (!initialized) {
      initialized = true;
      lastKey = next;
      return;
    }
    if (next === lastKey) return;
    const prev = lastKey;
    lastKey = next;

    const order = props.order;
    const prevIdx = order && prev ? order.indexOf(prev) : -1;
    const nextIdx = order ? order.indexOf(next) : -1;
    const dir = prevIdx >= 0 && nextIdx >= 0 ? (nextIdx >= prevIdx ? 1 : -1) : 1;
    const dist = props.distance ?? 10;

    if (frameTimer) clearTimeout(frameTimer);
    animating.set(false);
    offsetX.set(dir * dist);
    opacity.set(0.35);
    frameTimer = setTimeout(() => {
      frameTimer = null;
      animating.set(true);
      offsetX.set(0);
      opacity.set(1);
    }, 16);
  });

  return (
    <View
      style={{
        flex: props.flex,
        gap: props.gap,
        opacity: opacity(),
        transform: [{ translateX: offsetX() }],
        transitionProperty: animating() ? "opacity, transform" : "none",
        transitionDuration: "200ms",
        transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
      }}
    >
      {props.children}
    </View>
  );
}

export function PageHeader(props: {
  title: string;
  onBack: () => void;
  switchLabel?: string;
  onSwitch?: () => void;
  rightText?: () => string;
  rightTextColor?: () => string;
}) {
  return (
    <View
      desktop={{ windowDrag: true }}
      style={{
        height: THEME.headerHeight,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 12,
        borderBottomWidth: 1,
        borderColor: theme().divider,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
        <Button
          onPress={() => {
            playSfx("back");
            props.onBack();
          }}
          style={{
            height: THEME.controlHeight,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 3,
            paddingHorizontal: 8,
            borderRadius: THEME.radiusControl,
            borderCurve: "continuous",
            backgroundColor: "transparent",
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: theme().bgRowHover }}
        >
          <SvgIcon src={chevronLeftIcon} size={13} color={theme().textSecondary} />
          <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>{L("返回", "Back")}</Text>
        </Button>
        <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textFaint }}>/</Text>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 12.5,
            fontWeight: "600",
            color: theme().textPrimary,
          }}
        >
          {props.title}
        </Text>
      </View>

      <If when={Boolean(props.switchLabel && props.onSwitch)}>
        <UIButton
          label={props.switchLabel ?? ""}
          variant="secondary"
          size="md"
          onPress={() => {
            playSfx("confirm");
            props.onSwitch?.();
          }}
        />
      </If>

      <If when={!props.switchLabel && Boolean(props.rightText)}>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 11,
            fontVariant: ["tabular-nums"],
            paddingRight: 4,
            color: props.rightTextColor ? props.rightTextColor() : theme().textMuted,
          }}
        >
          {props.rightText?.() ?? ""}
        </Text>
      </If>
    </View>
  );
}
