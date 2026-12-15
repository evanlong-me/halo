import { Image, Text, View, type ImageAsset } from "nsh";
import { TEXT_BASE, THEME } from "./theme";

export function SectionTitle(props: { text: string; right?: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 16,
        paddingTop: 12,
        paddingBottom: 6,
      }}
    >
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 11,
          fontWeight: "500",
          color: THEME.textMuted,
        }}
      >
        {props.text}
      </Text>
      <If when={Boolean(props.right)}>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 10.5,
            color: THEME.textFaint,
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
        backgroundColor: THEME.divider,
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
        tintColor: props.color ?? THEME.textSecondary,
        objectFit: "contain",
      }}
    />
  );
}

export function HairlineProgress(props: { total: number; filled: number; color: string }) {
  const indices = () => Array.from({ length: Math.max(1, props.total) }, (_, i) => i);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Each of={indices()} key={(i) => String(i)}>
        {(idx) => (
          <View
            style={{
              flex: 1,
              height: 2,
              borderRadius: 1,
              backgroundColor:
                idx() < props.filled ? props.color : "rgba(255, 255, 255, 0.10)",
            }}
          />
        )}
      </Each>
    </View>
  );
}
