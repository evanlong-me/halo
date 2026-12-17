import { Image, Text, View, type ImageAsset } from "nsh";
import { Button } from "nsh/base";
import chevronLeftIcon from "../../assets/icons/chevron-left.svg";
import { playSfx } from "../agent/sfx";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

export function SectionTitle(props: { text: string; right?: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 18,
        paddingTop: 15,
        paddingBottom: 7,
      }}
    >
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 11,
          fontWeight: "600",
          color: theme().textMuted,
        }}
      >
        {props.text}
      </Text>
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
  const s = props.size ?? 5;
  return (
    <View
      style={{
        width: s,
        height: s,
        borderRadius: s / 2,
        backgroundColor: props.color,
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

export function HairlineProgress(props: { total: number; filled: number; color: string }) {
  const isContinuous = () => props.total > 16;
  const pct = () => {
    const safeTotal = Math.max(1, props.total);
    return Math.max(0, Math.min(100, (props.filled / safeTotal) * 100));
  };
  const indices = () => Array.from({ length: Math.max(1, Math.min(16, props.total)) }, (_, i) => i);

  return (
    <View>
      <If when={isContinuous()}>
        <View
          style={{
            flexDirection: "row",
            height: 3,
            borderRadius: 1.5,
            overflow: "hidden",
            backgroundColor: theme().progressTrack,
          }}
        >
          <If when={pct() > 0}>
            <View
              style={{
                flex: pct(),
                height: 3,
                borderRadius: 1.5,
                backgroundColor: props.color,
              }}
            />
          </If>
          <If when={pct() < 100}>
            <View style={{ flex: 100 - pct(), height: 3 }} />
          </If>
        </View>
      </If>
      <If when={!isContinuous()}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Each of={indices()} key={(i) => String(i)}>
            {(idx) => (
              <View
                style={{
                  flex: 1,
                  height: 2,
                  borderRadius: 1,
                  backgroundColor:
                    idx() < props.filled ? props.color : theme().progressTrack,
                }}
              />
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

export const settingsCardStyle = () => ({
  borderRadius: THEME.radiusRow + 3,
  borderCurve: "continuous" as const,
  backgroundColor: theme().bgCard,
  borderWidth: 0.5,
  borderColor: theme().divider,
  overflow: "hidden" as const,
});

export const inputBoxStyle = () => ({
  ...TEXT_BASE,
  fontSize: 11.5,
  color: theme().textPrimary,
  placeholderColor: theme().textFaint,
  caretColor: theme().textPrimary,
  backgroundColor: theme().bgPillSubtle,
  borderRadius: THEME.radiusControl,
  paddingHorizontal: 9,
  paddingVertical: 6,
});

export function SettingsGroupHeader(props: {
  title: string;
  right?: string;
  dotColor?: string;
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
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 11,
          fontWeight: "600",
          color: theme().textMuted,
        }}
      >
        {props.title}
      </Text>
      <If when={Boolean(props.right)}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <If when={Boolean(props.dotColor)}>
            <StatusDot color={props.dotColor ?? theme().textMuted} size={4.5} />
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

export function PillToggle(props: {
  enabled: () => boolean;
  onPress: () => void;
  onLabel?: string;
  offLabel?: string;
  disabled?: () => boolean;
  subtleWhenOn?: boolean;
}) {
  const isDisabled = () => Boolean(props.disabled?.());
  return (
    <Button
      disabled={isDisabled()}
      onPress={props.onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 8.5,
        paddingVertical: 4,
        borderRadius: THEME.radiusControl,
        borderCurve: "continuous",
        backgroundColor:
          props.enabled() && props.subtleWhenOn ? theme().bgPillSubtle : "transparent",
        borderWidth: props.enabled() && props.subtleWhenOn ? 0.5 : 0,
        borderColor: props.enabled() && props.subtleWhenOn ? theme().divider : "transparent",
        opacity: isDisabled() ? 0.58 : 1,
        ...TRANSITION_FAST,
      }}
      hoverStyle={{ backgroundColor: isDisabled() ? "transparent" : theme().bgRowHover }}
    >
      <StatusDot color={props.enabled() ? theme().emerald : theme().textMuted} size={4.5} />
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 11,
          fontWeight: props.enabled() ? "500" : "400",
          color: props.enabled() ? theme().textPrimary : theme().textMuted,
        }}
      >
        {props.enabled() ? (props.onLabel ?? "已开启") : (props.offLabel ?? "已关闭")}
      </Text>
    </Button>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  badge?: () => string;
}

export function SegmentedControl<T extends string>(props: {
  options: SegmentedOption<T>[];
  value: () => T;
  onChange: (value: T) => void;
  accentColor?: () => string;
  accentSoft?: () => string;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        padding: 3,
        borderRadius: THEME.radiusRow + 2,
        borderCurve: "continuous",
        backgroundColor: theme().bgSubtleSurface,
        borderWidth: 0.5,
        borderColor: theme().divider,
        gap: 3,
      }}
    >
      <Each of={props.options} key={(o) => o.value}>
        {(opt) => {
          const selected = () => props.value() === opt().value;
          const badgeText = () => opt().badge?.() ?? "";
          return (
            <Button
              onPress={() => {
                if (!selected()) {
                  playSfx("confirm");
                  props.onChange(opt().value);
                }
              }}
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 5.5,
                borderRadius: THEME.radiusControl,
                borderCurve: "continuous",
                backgroundColor: selected()
                  ? (props.accentSoft ? props.accentSoft() : theme().bgPillActive)
                  : "transparent",
                borderWidth: 0.5,
                borderColor: selected()
                  ? (props.accentColor ? props.accentColor() : theme().borderWindow)
                  : "transparent",
                ...TRANSITION_FAST,
              }}
              hoverStyle={{
                backgroundColor: selected()
                  ? (props.accentSoft ? props.accentSoft() : theme().bgPillActive)
                  : theme().bgRowHover,
              }}
            >
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 11.5,
                  fontWeight: selected() ? "600" : "400",
                  color: selected() ? theme().textPrimary : theme().textSecondary,
                }}
              >
                {opt().label}
              </Text>
              <If when={Boolean(badgeText())}>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 10,
                    fontVariant: ["tabular-nums"],
                    color: selected()
                      ? (props.accentColor ? props.accentColor() : theme().textSecondary)
                      : theme().textFaint,
                  }}
                >
                  {badgeText()}
                </Text>
              </If>
            </Button>
          );
        }}
      </Each>
    </View>
  );
}

export function PageHeader(props: {
  title: string;
  subtitle?: string;
  icon?: ImageAsset;
  iconColor?: () => string;
  iconBg?: () => string;
  onBack: () => void;
  switchLabel?: string;
  switchIcon?: ImageAsset;
  onSwitch?: () => void;
  rightText?: () => string;
  rightTextColor?: () => string;
}) {
  return (
    <View
      desktop={{ windowDrag: true }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 12,
        paddingVertical: 10,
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
          hoverStyle={{ backgroundColor: theme().bgRowHover }}
        >
          <SvgIcon src={chevronLeftIcon} size={13} color={theme().textSecondary} />
          <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>返回</Text>
        </Button>
        <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textFaint }}>/</Text>
        <If when={Boolean(props.icon)}>
          <View
            style={{
              width: 22,
              height: 22,
              borderRadius: 6,
              borderCurve: "continuous",
              backgroundColor: props.iconBg ? props.iconBg() : theme().bgPillSubtle,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <SvgIcon
              src={props.icon!}
              size={12}
              color={props.iconColor ? props.iconColor() : theme().textPrimary}
            />
          </View>
        </If>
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
        <If when={Boolean(props.subtitle)}>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 10.5,
              color: theme().textFaint,
              numberOfLines: 1,
            }}
          >
            {props.subtitle ?? ""}
          </Text>
        </If>
      </View>

      <If when={Boolean(props.switchLabel && props.onSwitch)}>
        <Button
          onPress={() => {
            playSfx("confirm");
            props.onSwitch?.();
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 9,
            paddingVertical: 4.5,
            borderRadius: THEME.radiusControl,
            borderCurve: "continuous",
            backgroundColor: theme().bgPillSubtle,
            borderWidth: 0.5,
            borderColor: theme().divider,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: theme().bgPillActive }}
        >
          <If when={Boolean(props.switchIcon)}>
            <SvgIcon src={props.switchIcon!} size={11} color={theme().textSecondary} />
          </If>
          <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: theme().textSecondary }}>
            {props.switchLabel ?? ""}
          </Text>
        </Button>
      </If>

      <If when={!props.switchLabel && Boolean(props.rightText)}>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 11,
            fontVariant: ["tabular-nums"],
            paddingRight: 6,
            color: props.rightTextColor ? props.rightTextColor() : theme().textMuted,
          }}
        >
          {props.rightText?.() ?? ""}
        </Text>
      </If>
    </View>
  );
}
