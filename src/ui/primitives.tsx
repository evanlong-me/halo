import { cleanup, effect, Image, signal, Text, View, type ImageAsset } from "nsh";
import { Button } from "nsh/base";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import { playSfx } from "../agent/sfx";
import { splitHotkeyTokens } from "../llm/providers";
import { TEXT_BASE, TEXT_KBD, THEME, theme, TRANSITION_FAST, TRANSITION_SMOOTH } from "./theme";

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

export function StatusDot(props: { color: string; size?: number; pulse?: boolean }) {
  const s = props.size ?? 3.5;
  return (
    <View
      style={{
        width: s,
        height: s,
        borderRadius: s / 2,
        backgroundColor: props.color,
        flexShrink: 0,
        transitionProperty: "background-color, opacity",
        transitionDuration: "180ms",
        transitionTimingFunction: "ease-out",
        animationName: props.pulse ? "pulse" : "none",
        animationDuration: "1800ms",
        animationIterationCount: "infinite",
      }}
    />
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

export function DownloadProgressBar(props: {
  progress: number;
  compact?: boolean;
  showPercent?: boolean;
  indeterminate?: boolean;
}) {
  const clamped = () => Math.max(0, Math.min(1, Number.isFinite(props.progress) ? props.progress : 0));
  const pct = () => Math.round(clamped() * 100);
  const trackH = () => (props.compact ? 1.5 : 2);
  const isWaiting = () => Boolean(props.indeterminate && clamped() <= 0);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: props.compact ? 8 : 10 }}>
      <View
        style={{
          flex: 1,
          height: trackH(),
          borderRadius: 999,
          overflow: "hidden",
          position: "relative",
          backgroundColor: theme().progressTrack,
        }}
      >
        <If when={!isWaiting()}>
          <View
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              right: 0,
              borderRadius: 999,
              backgroundColor: theme().progressFill,
              transformOrigin: "left center",
              transform: [{ scaleX: clamped() }],
              opacity: clamped() > 0 ? 0.94 : 0,
              ...TRANSITION_SMOOTH,
            }}
          />
        </If>
        <If when={isWaiting()}>
          <View
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              width: "32%",
              borderRadius: 999,
              backgroundColor: theme().progressFill,
              opacity: 0.65,
              animationName: "pulse",
              animationDuration: "1300ms",
              animationIterationCount: "infinite",
            }}
          />
        </If>
      </View>
      <If when={props.showPercent !== false}>
        <Text
          style={{
            ...TEXT_BASE,
            width: props.compact ? 26 : 30,
            textAlign: "right",
            fontSize: props.compact ? 10 : 10.5,
            fontWeight: "400",
            fontVariant: ["tabular-nums"],
            color: theme().textMuted,
            flexShrink: 0,
          }}
        >
          {isWaiting() ? "…" : `${pct()}%`}
        </Text>
      </If>
    </View>
  );
}

export function HairlineProgress(props: { total: number; filled: number; color?: string }) {
  const isContinuous = () => props.total > 16;
  const fillColor = () => props.color ?? theme().textPrimary;
  const ratio = () => {
    const safeTotal = Math.max(1, props.total);
    return Math.max(0, Math.min(1, props.filled / safeTotal));
  };
  const indices = () => Array.from({ length: Math.max(1, Math.min(16, props.total)) }, (_, i) => i);

  return (
    <View>
      <If when={isContinuous()}>
        <View
          style={{
            height: 2.5,
            borderRadius: 1.5,
            overflow: "hidden",
            position: "relative",
            backgroundColor: theme().progressTrack,
          }}
        >
          <View
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              right: 0,
              borderRadius: 1.5,
              backgroundColor: fillColor(),
              transformOrigin: "left center",
              transform: [{ scaleX: ratio() }],
              opacity: ratio() > 0 ? 1 : 0,
              ...TRANSITION_SMOOTH,
            }}
          />
        </View>
      </If>
      <If when={!isContinuous()}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Each of={indices()} key={(i) => String(i)}>
            {(idx) => {
              const lit = () => idx() < props.filled;
              return (
                <View
                  style={{
                    flex: 1,
                    height: 2.5,
                    borderRadius: 1.5,
                    overflow: "hidden",
                    position: "relative",
                    backgroundColor: theme().progressTrack,
                  }}
                >
                  <View
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: 0,
                      right: 0,
                      borderRadius: 1.5,
                      backgroundColor: fillColor(),
                      transformOrigin: "left center",
                      transform: [{ scaleX: lit() ? 1 : 0 }],
                      opacity: lit() ? 1 : 0,
                      ...TRANSITION_SMOOTH,
                    }}
                  />
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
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
        {props.enabled() ? (props.onLabel ?? "已开启") : (props.offLabel ?? "已关闭")}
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
  const height = () => (isSm() ? 26 : THEME.segmentHeight);
  const innerHeight = () => height() - 5;
  const outerRadius = () => (props.pill ? 999 : isSm() ? THEME.radiusControl + 1 : THEME.radiusRow + 1);
  const innerRadius = () => (props.pill ? 999 : isSm() ? THEME.radiusControl - 1 : THEME.radiusControl);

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
                  paddingHorizontal: isSm() ? 7 : 8,
                  borderRadius: innerRadius(),
                  borderCurve: "continuous",
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  backgroundColor: fallbackActive() ? theme().bgPillActive : "transparent",
                  borderWidth: fallbackActive() ? 0.5 : 0,
                  borderColor: fallbackActive() ? theme().borderWindow : "transparent",
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{
                  backgroundColor: selected() ? "transparent" : theme().bgRowHover,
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
          <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>返回</Text>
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
